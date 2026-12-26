'use strict';

/**
 * Pool Mayorista Ola 5:
 * - Normalización anti-duplicados de transportistas.
 * - Clasificación inteligente por corredor geográfico (Provincia / Localidad origen).
 * - Gobernanza de contactos aportados por el productor (APORTADO_POR_PRODUCTOR)
 *   sin pisar datos públicos oficiales hasta validación humana de LAMDA.
 * - Radar asistido de fuentes públicas (Gemini Google Search Grounding bajo
 *   iaCreditoMonitorService + OpenStreetMap Nominatim + respaldo curado regional)
 *   con aprobación humana previa antes de escribir en public.pool_transportistas.
 */

const { ejecutarTransaccion } = require('../config/database');
const {
    MODELO_GEMINI_OFICIAL,
    leerCredencialesGeminiEnCaliente,
    registrarEventoIaSistema
} = require('../../services/iaCreditoMonitorService');

const ROLES_RUTA_VALIDOS = new Set([
    'DIRECTO_A_LA_PLATA',
    'TRONCAL_HASTA_CABECERA_CABA',
    'ULTIMA_MILLA_CABA_LP',
    'MULTIRUTA_NACIONAL',
    'POR_CONFIRMAR'
]);

const ORIGENES_DATO_VALIDOS = new Set([
    'MANUAL_LAMDA',
    'CURADO_PUBLICO',
    'RADAR_IA_APROBADO',
    'APORTADO_POR_PRODUCTOR'
]);

function crearErrorHttp(statusCode, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
}

function quitarTildes(s) {
    return String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
}

function normalizarTextoSimple(s) {
    return quitarTildes(s)
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

function normalizarTelefonoSimple(raw) {
    const digits = String(raw || '').replace(/[^\d]/g, '');
    if (!digits) return '';
    if (digits.startsWith('549')) return digits;
    if (digits.startsWith('54') && digits.length >= 12) return `549${digits.slice(2)}`;
    if (digits.length === 10) return `549${digits}`;
    return digits;
}

function normalizarRaizNombreTransporte(nombre) {
    const sinParentesis = quitarTildes(String(nombre || '').toLowerCase())
        .replace(/\([^)]*\)/g, ' ');
    const limpio = sinParentesis
        .replace(/\b(transporte|transportes|expreso|expresos|logistica|cargas|carga|envios|encomiendas|fletes|comisionista|sucursal|suc|central|de|del|la|las|el|los|y|hijos|s\.?r\.?l\.?|s\.?a\.?s\.?|s\.?a\.?|sociedad)\b/gi, ' ')
        .replace(/[^a-z0-9]+/g, '');
    return limpio || quitarTildes(String(nombre || '').toLowerCase()).replace(/[^a-z0-9]+/g, '');
}

function inferirCorredorCodigo(provincia = '', localidad = '') {
    const p = normalizarTextoSimple(provincia);
    const l = normalizarTextoSimple(localidad);
    if (p.includes('entre rios') || p.includes('corrientes') || p.includes('misiones') || /gualeguay|parana|concordia|uruguay/.test(l)) {
        return 'LITORAL_ENTRE_RIOS';
    }
    if (p.includes('mendoza') || p.includes('san juan') || p.includes('san luis')) return 'CUYO';
    if (p.includes('cordoba')) return 'CENTRO_CORDOBA';
    if (p.includes('santa fe') || /rosario|rafaela/.test(l)) return 'SANTA_FE';
    if (p.includes('tucuman') || p.includes('salta') || p.includes('jujuy') || p.includes('santiago') || p.includes('catamarca') || p.includes('la rioja')) return 'NOA';
    if (p.includes('rio negro') || p.includes('neuquen') || p.includes('chubut') || p.includes('santa cruz') || p.includes('tierra del fuego')) return 'PATAGONIA';
    if (p.includes('caba') || p.includes('buenos aires') || l.includes('la plata') || l.includes('soldati')) return 'AMBA_CABA_LP';
    return 'NACIONAL';
}

function parseJsonArraySeguro(val) {
    if (Array.isArray(val)) return val.map(x => String(x || '').trim()).filter(Boolean);
    if (typeof val === 'string' && val.trim().startsWith('[')) {
        try {
            const parsed = JSON.parse(val);
            return Array.isArray(parsed) ? parsed.map(x => String(x || '').trim()).filter(Boolean) : [];
        } catch (_) {
            return [];
        }
    }
    return [];
}

/**
 * Busca si un nombre de transporte ya existe en el padrón maestro usando
 * la raíz normalizada (evita duplicados tipo "Mostto" vs "MOSTTO Logística y Transporte").
 */
async function buscarTransporteExistentePorNombre(db, nombre, { incluirPruebas = false } = {}) {
    const root = normalizarRaizNombreTransporte(nombre);
    if (!root) return null;

    const wherePrueba = incluirPruebas ? '' : 'AND COALESCE(es_prueba_automatizada, FALSE) = FALSE';
    const res = await db.query(
        `SELECT * FROM public.pool_transportistas WHERE activo = TRUE ${wherePrueba} ORDER BY id ASC`
    );

    // 1. Coincidencia exacta por nombre_normalizado o raíz
    for (const row of res.rows) {
        const rNorm = String(row.nombre_normalizado || '').trim().toLowerCase()
            || normalizarRaizNombreTransporte(row.nombre_comercial);
        if (rNorm && rNorm === root) return row;
        const rzNorm = normalizarRaizNombreTransporte(row.razon_social);
        if (rzNorm && rzNorm === root) return row;
    }

    // 2. Contención segura solo para raíces >= 5 caracteres (evita colisiones con siglas cortas como "lm")
    if (root.length >= 5) {
        for (const row of res.rows) {
            const rNorm = String(row.nombre_normalizado || '').trim().toLowerCase()
                || normalizarRaizNombreTransporte(row.nombre_comercial);
            if (rNorm.length >= 5 && (rNorm.includes(root) || root.includes(rNorm))) {
                return row;
            }
        }
    }
    return null;
}

/**
 * Separa el padrón de transportistas entre los relevantes para el corredor del
 * productor y el resto (para mostrarlos plegados bajo demanda).
 */
function clasificarTransportistasPorCorredor(transportistas = [], { provincia = '', localidad = '' } = {}) {
    const provNorm = normalizarTextoSimple(provincia);
    const locNorm = normalizarTextoSimple(localidad);
    const corrProd = inferirCorredorCodigo(provincia, localidad);

    const sugeridos = [];
    const otros = [];

    const prioridadRol = {
        DIRECTO_A_LA_PLATA: 1,
        MULTIRUTA_NACIONAL: 2,
        TRONCAL_HASTA_CABECERA_CABA: 3,
        ULTIMA_MILLA_CABA_LP: 4,
        POR_CONFIRMAR: 5
    };

    for (const t of (transportistas || [])) {
        if (t.es_prueba_automatizada) continue;
        const provs = parseJsonArraySeguro(t.provincias_origen).map(normalizarTextoSimple);
        const locs = parseJsonArraySeguro(t.localidades_origen).map(normalizarTextoSimple);
        const zonas = normalizarTextoSimple(t.zonas_cobertura || '');
        const corrT = String(t.corredor_codigo || '').trim().toUpperCase();

        let match = false;
        let motivoMatch = '';
        if (locNorm && (locs.some(l => l === locNorm || l.includes(locNorm) || locNorm.includes(l)) || zonas.includes(locNorm))) {
            match = true;
            motivoMatch = 'LOCALIDAD';
        } else if (provNorm && (provs.some(p => p === provNorm || p.includes(provNorm) || provNorm.includes(p)) || zonas.includes(provNorm))) {
            match = true;
            motivoMatch = 'PROVINCIA';
        } else if (corrProd && corrProd !== 'NACIONAL' && corrT && corrT === corrProd) {
            match = true;
            motivoMatch = 'CORREDOR';
        }

        if (match) {
            sugeridos.push({ ...t, match_corredor: motivoMatch });
        } else {
            otros.push(t);
        }
    }

    const ordenar = (a, b) => {
        const pa = prioridadRol[a.rol_ruta] || 9;
        const pb = prioridadRol[b.rol_ruta] || 9;
        if (pa !== pb) return pa - pb;
        return String(a.nombre_comercial || '').localeCompare(String(b.nombre_comercial || ''), 'es');
    };

    sugeridos.sort(ordenar);
    otros.sort(ordenar);

    return {
        corredor_detectado: corrProd,
        sugeridos_corredor: sugeridos,
        otros_disponibles: otros
    };
}

async function registrarEventoRadar(db, {
    campanaId = null,
    compulsaId = null,
    actorTipo = 'SISTEMA',
    actorId = null,
    actorNombre = 'Sistema LAMDA',
    tipoEvento,
    payload = {}
}) {
    await db.query(
        `INSERT INTO public.pool_eventos_auditoria (
            campana_id, compulsa_id, actor_tipo, actor_id, actor_nombre,
            tipo_evento, entidad_afectada, visible_cliente, payload
        ) VALUES ($1,$2,$3,$4,$5,$6,'TRANSPORTE',FALSE,$7::jsonb)`,
        [
            campanaId ? Number(campanaId) : null,
            compulsaId ? Number(compulsaId) : null,
            String(actorTipo || 'SISTEMA'),
            actorId !== null && actorId !== undefined ? String(actorId) : null,
            String(actorNombre || 'Sistema').slice(0, 140),
            String(tipoEvento),
            JSON.stringify(payload && typeof payload === 'object' ? payload : {})
        ]
    );
}

/**
 * Regla de gobernanza aprobada (Ola 5):
 * Cuando un productor aporta/edita un WhatsApp o email sobre un transporte existente:
 *  - NO sobrescribe nunca un teléfono/email oficial ya cargado hasta que LAMDA lo valide.
 *  - Si el campo oficial estaba vacío, lo completa marcando origen_dato = 'APORTADO_POR_PRODUCTOR'.
 *  - Siempre deja tiene_aporte_pendiente = TRUE + contacto_aportado_productor_json
 *    y registra auditoría CONTACTO_TRANSPORTE_APORTADO_PRODUCTOR.
 */
async function registrarAporteContactoProductor(db, {
    transportistaId,
    productorId = null,
    productorNombre = 'Productor',
    campanaId = null,
    compulsaId = null,
    telefonoWhatsapp = '',
    email = '',
    nota = ''
}) {
    const tId = Number(transportistaId);
    if (!tId) throw crearErrorHttp(400, 'transportista_id es obligatorio.');

    const telIn = telefonoWhatsapp ? normalizarTelefonoSimple(telefonoWhatsapp) : '';
    const emailIn = email ? String(email).trim().toLowerCase() : '';
    const notaIn = nota ? String(nota).trim().slice(0, 400) : '';

    if (!telIn && !emailIn && !notaIn) {
        throw crearErrorHttp(400, 'Ingresá al menos un WhatsApp, teléfono o correo para aportar.');
    }

    return ejecutarTransaccion(async (client) => {
        const res = await client.query(`SELECT * FROM public.pool_transportistas WHERE id = $1 FOR UPDATE`, [tId]);
        if (res.rowCount === 0) throw crearErrorHttp(404, 'Transporte no encontrado.');
        const t = res.rows[0];

        const telOficial = String(t.telefono_whatsapp || '').trim();
        const emailOficial = String(t.email || '').trim().toLowerCase();

        const telCambio = Boolean(telIn && telIn !== telOficial);
        const emailCambio = Boolean(emailIn && emailIn !== emailOficial);

        // Solo completar campo oficial directamente si estaba vacío
        const nuevoTelOficial = (!telOficial && telIn) ? telIn : t.telefono_whatsapp;
        const nuevoEmailOficial = (!emailOficial && emailIn) ? emailIn : t.email;
        const completoCampoVacio = (!telOficial && Boolean(telIn)) || (!emailOficial && Boolean(emailIn));

        const aporteObj = {
            telefono_whatsapp: telIn || null,
            telefono_whatsapp_oficial_previo: telOficial || null,
            email: emailIn || null,
            email_oficial_previo: emailOficial || null,
            origen_dato_previo: t.origen_dato || 'MANUAL_LAMDA',
            nota: notaIn || null,
            completo_campo_vacio: completoCampoVacio,
            productor_id: productorId ? Number(productorId) : null,
            productor_nombre: String(productorNombre || 'Productor').slice(0, 120),
            aportado_at: new Date().toISOString()
        };

        const hayPendiente = telCambio || emailCambio || Boolean(notaIn) || completoCampoVacio;
        const nuevoOrigen = completoCampoVacio ? 'APORTADO_POR_PRODUCTOR' : t.origen_dato;

        const upd = await client.query(
            `UPDATE public.pool_transportistas
             SET telefono_whatsapp = $2,
                 email = $3,
                 origen_dato = CASE WHEN $4 THEN 'APORTADO_POR_PRODUCTOR' ELSE origen_dato END,
                 contacto_aportado_productor_json = $5::jsonb,
                 tiene_aporte_pendiente = $6,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [
                t.id,
                nuevoTelOficial || null,
                nuevoEmailOficial || null,
                Boolean(completoCampoVacio),
                JSON.stringify(aporteObj),
                hayPendiente
            ]
        );

        await registrarEventoRadar(client, {
            campanaId,
            compulsaId,
            actorTipo: 'PRODUCTOR',
            actorId: productorId,
            actorNombre: productorNombre,
            tipoEvento: 'CONTACTO_TRANSPORTE_APORTADO_PRODUCTOR',
            payload: {
                transportista_id: t.id,
                nombre_comercial: t.nombre_comercial,
                telefono_aportado: telIn || null,
                email_aportado: emailIn || null,
                oficial_preservado: Boolean(telOficial && telCambio) || Boolean(emailOficial && emailCambio),
                completo_campo_vacio: completoCampoVacio,
                origen_dato_previo: t.origen_dato,
                origen_dato_nuevo: upd.rows[0].origen_dato,
                nuevo_origen_sugerido: nuevoOrigen
            }
        });

        return {
            transportista: upd.rows[0],
            contacto_aplicado_compulsa: {
                telefono_whatsapp: telIn || t.telefono_whatsapp || null,
                email: emailIn || t.email || null
            },
            oficial_preservado: Boolean(telOficial && telCambio) || Boolean(emailOficial && emailCambio),
            completo_campo_vacio: completoCampoVacio
        };
    });
}

async function resolverAporteContactoLamda(db, transportistaId, { accion = 'APROBAR', notas = '' } = {}, usuario = {}) {
    const tId = Number(transportistaId);
    const acc = String(accion || '').trim().toUpperCase();
    if (!['APROBAR', 'DESCARTAR'].includes(acc)) {
        throw crearErrorHttp(400, 'accion debe ser APROBAR o DESCARTAR.');
    }

    return ejecutarTransaccion(async (client) => {
        const res = await client.query(`SELECT * FROM public.pool_transportistas WHERE id = $1 FOR UPDATE`, [tId]);
        if (res.rowCount === 0) throw crearErrorHttp(404, 'Transporte no encontrado.');
        const t = res.rows[0];
        const aporte = t.contacto_aportado_productor_json || {};

        let upd;
        if (acc === 'APROBAR') {
            const telFinal = aporte.telefono_whatsapp ? normalizarTelefonoSimple(aporte.telefono_whatsapp) : t.telefono_whatsapp;
            const emailFinal = aporte.email ? String(aporte.email).trim().toLowerCase() : t.email;
            const origenAprobado = ['CURADO_PUBLICO', 'RADAR_IA_APROBADO'].includes(aporte.origen_dato_previo)
                ? aporte.origen_dato_previo
                : 'MANUAL_LAMDA';
            upd = await client.query(
                `UPDATE public.pool_transportistas
                 SET telefono_whatsapp = $2,
                     email = $3,
                     origen_dato = $5,
                     contacto_aportado_productor_json = NULL,
                     tiene_aporte_pendiente = FALSE,
                     notas_confiabilidad = CASE
                         WHEN $4 <> '' THEN TRIM(CONCAT(COALESCE(notas_confiabilidad, ''), E'\n', $4))
                         ELSE notas_confiabilidad
                     END,
                     updated_at = NOW()
                 WHERE id = $1 RETURNING *`,
                [t.id, telFinal || null, emailFinal || null, String(notas || '').trim(), origenAprobado]
            );
        } else {
            const restablecerVacios = Boolean(aporte.completo_campo_vacio);
            const telRest = restablecerVacios ? (aporte.telefono_whatsapp_oficial_previo || null) : t.telefono_whatsapp;
            const emailRest = restablecerVacios ? (aporte.email_oficial_previo || null) : t.email;
            const origenRest = restablecerVacios ? (aporte.origen_dato_previo || t.origen_dato) : t.origen_dato;
            upd = await client.query(
                `UPDATE public.pool_transportistas
                 SET telefono_whatsapp = $2,
                     email = $3,
                     origen_dato = $4,
                     contacto_aportado_productor_json = NULL,
                     tiene_aporte_pendiente = FALSE,
                     updated_at = NOW()
                 WHERE id = $1 RETURNING *`,
                [t.id, telRest, emailRest, origenRest]
            );
        }

        await registrarEventoRadar(client, {
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id || null,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: acc === 'APROBAR' ? 'CONTACTO_TRANSPORTE_APORTE_APROBADO' : 'CONTACTO_TRANSPORTE_APORTE_DESCARTADO',
            payload: { transportista_id: t.id, nombre_comercial: t.nombre_comercial, accion: acc, aporte_previo: aporte }
        });

        return upd.rows[0];
    });
}

// ============================================================================
// RADAR ASISTIDO DE FUENTES PÚBLICAS (Gemini Grounding + Nominatim + Respaldo)
// ============================================================================

function obtenerCatalogoRespaldoRegional({ provincia = '', localidad = '', tipoBusqueda = 'CORREDOR_ORIGEN' } = {}) {
    if (tipoBusqueda === 'TRAMO_2_CABA_LP') {
        return [
            {
                nombre_comercial: 'Vía Cargo (CTC / La Plata)',
                razon_social: 'Vía Cargo S.A.',
                corredor_codigo: 'AMBA_CABA_LP',
                provincias_origen: ['CABA', 'Buenos Aires'],
                localidades_origen: ['CABA', 'Villa Soldati', 'La Plata'],
                rol_ruta: 'ULTIMA_MILLA_CABA_LP',
                opera_retiro_planta_origen: true,
                opera_cabecera_intermedia: true,
                direccion_cabecera_intermedia: 'CTC Villa Soldati / Terminal Retiro',
                llega_puerta_la_plata: true,
                deposito_origen_direccion: 'Centro de Transferencia de Cargas Villa Soldati, CABA',
                telefono_fijo_comercial: '0810-222-7722',
                telefono_whatsapp: null,
                email: null,
                sitio_web: 'https://www.viacargo.com.ar',
                fuente_publica_url: 'https://www.viacargo.com.ar',
                horario_publico: 'Lun a Vie 08:00 a 18:00 hs',
                frecuencia_habitual_texto: 'Salidas diarias CABA ↔ La Plata (encomiendas y cargas)',
                fuente_radar: 'RESPALDO_CURADO_LAMDA'
            },
            {
                nombre_comercial: 'Transportes Cruz del Sur (Red CABA → La Plata)',
                razon_social: 'Transportes Cruz del Sur S.A.',
                corredor_codigo: 'NACIONAL',
                provincias_origen: ['CABA', 'Buenos Aires', 'Entre Ríos', 'Mendoza', 'San Juan'],
                localidades_origen: ['CABA', 'La Plata', 'Gualeguaychú'],
                rol_ruta: 'ULTIMA_MILLA_CABA_LP',
                opera_retiro_planta_origen: true,
                opera_cabecera_intermedia: true,
                direccion_cabecera_intermedia: 'Centro Operativo Buenos Aires',
                llega_puerta_la_plata: true,
                deposito_origen_direccion: 'Buenos Aires / GBA Sur',
                telefono_fijo_comercial: null,
                telefono_whatsapp: null,
                email: null,
                sitio_web: 'https://www.cruzdelsur.com',
                fuente_publica_url: 'https://www.cruzdelsur.com',
                horario_publico: null,
                frecuencia_habitual_texto: 'Distribución diaria de pallets CABA/GBA ↔ La Plata',
                fuente_radar: 'RESPALDO_CURADO_LAMDA'
            },
            {
                nombre_comercial: 'Andreani Logística B2B (CABA → La Plata)',
                razon_social: 'Andreani Logística S.A.',
                corredor_codigo: 'AMBA_CABA_LP',
                provincias_origen: ['CABA', 'Buenos Aires'],
                localidades_origen: ['CABA', 'La Plata'],
                rol_ruta: 'ULTIMA_MILLA_CABA_LP',
                opera_retiro_planta_origen: true,
                opera_cabecera_intermedia: true,
                direccion_cabecera_intermedia: 'Nodo Benavídez / CABA',
                llega_puerta_la_plata: true,
                deposito_origen_direccion: 'CABA / GBA',
                telefono_fijo_comercial: '0800-122-1111',
                telefono_whatsapp: null,
                email: null,
                sitio_web: 'https://www.andreani.com',
                fuente_publica_url: 'https://www.andreani.com',
                horario_publico: 'Lun a Vie 08:00 a 18:00 hs',
                frecuencia_habitual_texto: 'Frecuencia diaria con trazabilidad de bultos',
                fuente_radar: 'RESPALDO_CURADO_LAMDA'
            }
        ];
    }

    const corr = inferirCorredorCodigo(provincia, localidad);
    if (corr === 'LITORAL_ENTRE_RIOS') {
        return [
            {
                nombre_comercial: 'MOSTTO Logística y Transporte',
                razon_social: 'Central de Cargas Mostto Hijos S.R.L.',
                corredor_codigo: 'LITORAL_ENTRE_RIOS',
                provincias_origen: ['Entre Ríos'],
                localidades_origen: ['Gualeguaychú', 'Concepción del Uruguay', 'Paraná'],
                rol_ruta: 'DIRECTO_A_LA_PLATA',
                opera_retiro_planta_origen: true,
                opera_cabecera_intermedia: true,
                direccion_cabecera_intermedia: 'Centro Operativo CABA / GBA',
                llega_puerta_la_plata: true,
                deposito_origen_direccion: 'Parque Industrial Gualeguaychú (RN 14 Km 56, Parc. 10) y Bvd. Montana 1269',
                telefono_fijo_comercial: '03446-427444 / 03446-423909',
                telefono_whatsapp: null,
                email: 'mosttogchu@transportemostto.com.ar',
                sitio_web: 'https://mostto.ar',
                fuente_publica_url: 'https://mostto.ar',
                horario_publico: 'Lun a Vie 08:00 a 12:00 y 16:00 a 20:00 hs',
                frecuencia_habitual_texto: 'Salidas diarias Entre Ríos ↔ CABA / GBA',
                fuente_radar: 'RESPALDO_CURADO_LAMDA'
            },
            {
                nombre_comercial: 'Transportes Bogdan (La Cordial)',
                razon_social: 'Transportes Bogdan S.R.L.',
                corredor_codigo: 'LITORAL_ENTRE_RIOS',
                provincias_origen: ['Entre Ríos'],
                localidades_origen: ['Gualeguaychú', 'Gualeguay'],
                rol_ruta: 'TRONCAL_HASTA_CABECERA_CABA',
                opera_retiro_planta_origen: true,
                opera_cabecera_intermedia: true,
                direccion_cabecera_intermedia: 'CTC Villa Soldati (Pergamino 3751, Nave B, Mód. 43, CABA)',
                llega_puerta_la_plata: false,
                deposito_origen_direccion: 'Bvd. Montana 1120, Gualeguaychú',
                telefono_fijo_comercial: '03446-541270 / Central 03444-425847',
                telefono_whatsapp: '5493444502244',
                email: null,
                sitio_web: 'https://transportesbogdan.com.ar',
                fuente_publica_url: 'https://transportesbogdan.com.ar',
                horario_publico: 'Gualeguaychú: Lun-Vie 08-12 y 16-19 hs · CTC Soldati: Lun-Vie 08-16 hs',
                frecuencia_habitual_texto: 'Diaria Gualeguaychú → CTC Villa Soldati (CABA)',
                fuente_radar: 'RESPALDO_CURADO_LAMDA'
            },
            {
                nombre_comercial: 'Transportes Cruz del Sur (Suc. Gualeguaychú)',
                razon_social: 'Transportes Cruz del Sur S.A.',
                corredor_codigo: 'NACIONAL',
                provincias_origen: ['Entre Ríos', 'Mendoza', 'San Juan', 'Córdoba', 'Río Negro', 'Neuquén'],
                localidades_origen: ['Gualeguaychú'],
                rol_ruta: 'MULTIRUTA_NACIONAL',
                opera_retiro_planta_origen: true,
                opera_cabecera_intermedia: true,
                direccion_cabecera_intermedia: 'Centro Operativo Buenos Aires',
                llega_puerta_la_plata: true,
                deposito_origen_direccion: 'Bvd. Jurado 458, Gualeguaychú',
                telefono_fijo_comercial: null,
                telefono_whatsapp: null,
                email: null,
                sitio_web: 'https://www.cruzdelsur.com',
                fuente_publica_url: 'https://www.cruzdelsur.com',
                horario_publico: null,
                frecuencia_habitual_texto: 'Cargas generales y pallets a Buenos Aires y La Plata',
                fuente_radar: 'RESPALDO_CURADO_LAMDA'
            },
            {
                nombre_comercial: 'Expreso LM',
                razon_social: 'Expreso LM Logística',
                corredor_codigo: 'LITORAL_ENTRE_RIOS',
                provincias_origen: ['Entre Ríos'],
                localidades_origen: ['Gualeguaychú'],
                rol_ruta: 'TRONCAL_HASTA_CABECERA_CABA',
                opera_retiro_planta_origen: true,
                opera_cabecera_intermedia: true,
                direccion_cabecera_intermedia: 'Cabecera CABA',
                llega_puerta_la_plata: false,
                deposito_origen_direccion: 'Gral. Artigas y Lisandro de la Torre, Gualeguaychú',
                telefono_fijo_comercial: null,
                telefono_whatsapp: null,
                email: null,
                sitio_web: 'https://expresolm.com.ar',
                fuente_publica_url: 'https://expresolm.com.ar',
                horario_publico: null,
                frecuencia_habitual_texto: 'Cargas generales y pesadas Entre Ríos ↔ Buenos Aires',
                fuente_radar: 'RESPALDO_CURADO_LAMDA'
            },
            {
                nombre_comercial: 'Transporte Malucelli',
                razon_social: 'Transporte Malucelli',
                corredor_codigo: 'LITORAL_ENTRE_RIOS',
                provincias_origen: ['Entre Ríos'],
                localidades_origen: ['Gualeguaychú', 'Concepción del Uruguay'],
                rol_ruta: 'TRONCAL_HASTA_CABECERA_CABA',
                opera_retiro_planta_origen: true,
                opera_cabecera_intermedia: true,
                direccion_cabecera_intermedia: 'Cabecera CABA / GBA',
                llega_puerta_la_plata: false,
                deposito_origen_direccion: 'Gualeguaychú, Entre Ríos',
                telefono_fijo_comercial: null,
                telefono_whatsapp: null,
                email: null,
                sitio_web: null,
                fuente_publica_url: null,
                horario_publico: null,
                frecuencia_habitual_texto: 'Cargas y encomiendas corredor Ruta 14 ↔ Buenos Aires',
                fuente_radar: 'RESPALDO_CURADO_LAMDA'
            }
        ];
    }

    if (corr === 'CUYO') {
        return [
            {
                nombre_comercial: 'Expreso Gold',
                razon_social: 'Expreso Gold S.A.',
                corredor_codigo: 'CUYO',
                provincias_origen: ['Mendoza', 'San Juan'],
                localidades_origen: ['Mendoza', 'San Juan'],
                rol_ruta: 'MULTIRUTA_NACIONAL',
                opera_retiro_planta_origen: true,
                opera_cabecera_intermedia: true,
                direccion_cabecera_intermedia: 'Cabecera Buenos Aires',
                llega_puerta_la_plata: true,
                deposito_origen_direccion: 'Mendoza / San Juan',
                sitio_web: 'https://www.expresogold.com.ar',
                fuente_publica_url: 'https://www.expresogold.com.ar',
                frecuencia_habitual_texto: 'Salidas semanales Cuyo ↔ Buenos Aires',
                fuente_radar: 'RESPALDO_CURADO_LAMDA'
            },
            {
                nombre_comercial: 'Expreso Demonte',
                razon_social: 'Expreso Demonte S.A.',
                corredor_codigo: 'CUYO',
                provincias_origen: ['Mendoza', 'San Juan'],
                localidades_origen: ['Mendoza', 'San Juan', 'Pocito'],
                rol_ruta: 'TRONCAL_HASTA_CABECERA_CABA',
                opera_retiro_planta_origen: true,
                opera_cabecera_intermedia: true,
                direccion_cabecera_intermedia: 'CTC Villa Soldati, CABA',
                llega_puerta_la_plata: false,
                deposito_origen_direccion: 'San Juan / Mendoza',
                sitio_web: 'https://www.expresodemonte.com.ar',
                fuente_publica_url: 'https://www.expresodemonte.com.ar',
                frecuencia_habitual_texto: 'Corredor Cuyo ↔ CTC Villa Soldati',
                fuente_radar: 'RESPALDO_CURADO_LAMDA'
            }
        ];
    }

    return [];
}

async function consultarGeminiGroundingTransportes({ localidad, provincia, tipoBusqueda, destinoLocalidad }) {
    const creds = leerCredencialesGeminiEnCaliente();
    if (!creds.disponible) {
        return { candidatos: [], usado: false, motivo: 'GEMINI_NO_CONFIGURADO' };
    }

    const objetivo = tipoBusqueda === 'TRAMO_2_CABA_LP'
        ? `empresas de transporte de carga, expresos o logística que cubran el tramo corto desde CTC Villa Soldati / CABA hacia ${destinoLocalidad || 'La Plata'}, Buenos Aires, Argentina`
        : `empresas reales de transporte de carga general, expresos y logística con sucursal o cobertura desde ${localidad || ''}, ${provincia || ''}, Argentina hacia CABA / CTC Villa Soldati / ${destinoLocalidad || 'La Plata'}`;

    const prompt = [
        `Buscá información pública y verificable de ${objetivo}.`,
        `Devolvé ÚNICAMENTE un JSON válido (sin texto adicional ni markdown) con la forma:`,
        `{"candidatos":[{"nombre_comercial":"","razon_social":"","rol_ruta":"DIRECTO_A_LA_PLATA|TRONCAL_HASTA_CABECERA_CABA|ULTIMA_MILLA_CABA_LP|MULTIRUTA_NACIONAL|POR_CONFIRMAR","llega_puerta_la_plata":false,"direccion_cabecera_intermedia":"","deposito_origen_direccion":"","telefono_fijo_comercial":"","telefono_whatsapp":"","email":"","sitio_web":"","horario_publico":"","frecuencia_habitual_texto":"","fuente_publica_url":""}]}`,
        `Reglas: máximo 6 empresas reales; dejá en "" cualquier dato que no esté publicado con certeza (PROHIBIDO inventar teléfonos o correos).`
    ].join('\n');

    const modelo = creds.model || MODELO_GEMINI_OFICIAL;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelo)}:generateContent?key=${encodeURIComponent(creds.apiKey)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 18000);

    try {
        const resp = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
                contents: [{ role: 'user', parts: [{ text: prompt }] }],
                tools: [{ google_search: {} }],
                generationConfig: { temperature: 0.1 }
            })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            const errTxt = data?.error?.message || `HTTP ${resp.status}`;
            registrarEventoIaSistema({ modulo: 'PRODUCCION_LOTES', detalle: `Radar transportes (${localidad || tipoBusqueda})`, modelo, errorMsg: errTxt });
            return { candidatos: [], usado: false, motivo: errTxt };
        }
        registrarEventoIaSistema({
            modulo: 'PRODUCCION_LOTES',
            detalle: `Radar transportes (${tipoBusqueda === 'TRAMO_2_CABA_LP' ? 'CABA->LP' : (localidad || provincia)})`,
            rawResponseData: data,
            modelo
        });

        const parts = data?.candidates?.[0]?.content?.parts || [];
        const rawText = parts.map(p => p?.text || '').join('\n').trim();
        const jsonMatch = rawText.match(/\{[\s\S]*\}/);
        if (!jsonMatch) return { candidatos: [], usado: true, motivo: 'SIN_JSON' };
        const parsed = JSON.parse(jsonMatch[0]);
        const list = Array.isArray(parsed?.candidatos) ? parsed.candidatos : [];
        const corrDefault = tipoBusqueda === 'TRAMO_2_CABA_LP' ? 'AMBA_CABA_LP' : inferirCorredorCodigo(provincia, localidad);

        return {
            usado: true,
            modelo,
            candidatos: list
                .filter(c => String(c?.nombre_comercial || '').trim().length >= 3)
                .map(c => ({
                    nombre_comercial: String(c.nombre_comercial).trim(),
                    razon_social: String(c.razon_social || c.nombre_comercial).trim(),
                    corredor_codigo: corrDefault,
                    provincias_origen: tipoBusqueda === 'TRAMO_2_CABA_LP' ? ['CABA', 'Buenos Aires'] : (provincia ? [provincia] : []),
                    localidades_origen: tipoBusqueda === 'TRAMO_2_CABA_LP' ? ['CABA', 'Villa Soldati', 'La Plata'] : (localidad ? [localidad] : []),
                    rol_ruta: ROLES_RUTA_VALIDOS.has(String(c.rol_ruta || '').toUpperCase()) ? String(c.rol_ruta).toUpperCase() : 'POR_CONFIRMAR',
                    opera_retiro_planta_origen: true,
                    opera_cabecera_intermedia: Boolean(c.direccion_cabecera_intermedia),
                    direccion_cabecera_intermedia: String(c.direccion_cabecera_intermedia || '').trim() || null,
                    llega_puerta_la_plata: Boolean(c.llega_puerta_la_plata),
                    deposito_origen_direccion: String(c.deposito_origen_direccion || '').trim() || null,
                    telefono_fijo_comercial: String(c.telefono_fijo_comercial || '').trim() || null,
                    telefono_whatsapp: c.telefono_whatsapp ? normalizarTelefonoSimple(c.telefono_whatsapp) || null : null,
                    email: String(c.email || '').trim().toLowerCase() || null,
                    sitio_web: /^https?:\/\//i.test(String(c.sitio_web || '')) ? String(c.sitio_web).trim() : null,
                    fuente_publica_url: /^https?:\/\//i.test(String(c.fuente_publica_url || c.sitio_web || '')) ? String(c.fuente_publica_url || c.sitio_web).trim() : null,
                    horario_publico: String(c.horario_publico || '').trim() || null,
                    frecuencia_habitual_texto: String(c.frecuencia_habitual_texto || '').trim() || null,
                    fuente_radar: 'GEMINI_GROUNDING'
                }))
        };
    } catch (err) {
        return { candidatos: [], usado: false, motivo: err.message || 'ERROR_GEMINI' };
    } finally {
        clearTimeout(timer);
    }
}

async function consultarNominatimTransportes({ localidad, provincia, tipoBusqueda }) {
    const q = tipoBusqueda === 'TRAMO_2_CABA_LP'
        ? 'transporte cargas Villa Soldati CABA Argentina'
        : `expreso transporte cargas ${localidad || ''} ${provincia || ''} Argentina`.trim();
    const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=5&countrycodes=ar&q=${encodeURIComponent(q)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
        const resp = await fetch(url, {
            headers: { 'User-Agent': 'LAMDA-Logistica-Radar/1.0' },
            signal: controller.signal
        });
        if (!resp.ok) return [];
        const rows = await resp.json().catch(() => []);
        if (!Array.isArray(rows)) return [];
        const corrDefault = tipoBusqueda === 'TRAMO_2_CABA_LP' ? 'AMBA_CABA_LP' : inferirCorredorCodigo(provincia, localidad);
        return rows
            .filter(r => String(r?.name || '').trim().length >= 4 && /transporte|expreso|log|carga|via cargo|cruz|andreani/i.test(String(r?.name || '')))
            .map(r => ({
                nombre_comercial: String(r.name).trim(),
                razon_social: String(r.name).trim(),
                corredor_codigo: corrDefault,
                provincias_origen: tipoBusqueda === 'TRAMO_2_CABA_LP' ? ['CABA', 'Buenos Aires'] : (provincia ? [provincia] : []),
                localidades_origen: tipoBusqueda === 'TRAMO_2_CABA_LP' ? ['CABA', 'Villa Soldati'] : (localidad ? [localidad] : []),
                rol_ruta: tipoBusqueda === 'TRAMO_2_CABA_LP' ? 'ULTIMA_MILLA_CABA_LP' : 'POR_CONFIRMAR',
                opera_retiro_planta_origen: true,
                opera_cabecera_intermedia: false,
                direccion_cabecera_intermedia: null,
                llega_puerta_la_plata: tipoBusqueda === 'TRAMO_2_CABA_LP',
                deposito_origen_direccion: String(r.display_name || '').split(',').slice(0, 3).join(',').trim() || null,
                telefono_fijo_comercial: null,
                telefono_whatsapp: null,
                email: null,
                sitio_web: null,
                fuente_publica_url: `https://www.openstreetmap.org/${r.osm_type || 'node'}/${r.osm_id || ''}`,
                horario_publico: null,
                frecuencia_habitual_texto: null,
                fuente_radar: 'OPENSTREETMAP_NOMINATIM'
            }));
    } catch (_) {
        return [];
    } finally {
        clearTimeout(timer);
    }
}

async function relevarTransportesPublicosCorredor(db, {
    localidad = '',
    provincia = '',
    tipoBusqueda = 'CORREDOR_ORIGEN',
    destinoLocalidad = 'La Plata',
    usarIa = true
} = {}) {
    const tipoNorm = String(tipoBusqueda || '').toUpperCase() === 'TRAMO_2_CABA_LP' ? 'TRAMO_2_CABA_LP' : 'CORREDOR_ORIGEN';
    const locClean = String(localidad || (tipoNorm === 'TRAMO_2_CABA_LP' ? 'Villa Soldati' : '')).trim();
    const provClean = String(provincia || (tipoNorm === 'TRAMO_2_CABA_LP' ? 'CABA' : '')).trim();

    const [geminiRes, nomRows] = await Promise.all([
        usarIa
            ? consultarGeminiGroundingTransportes({ localidad: locClean, provincia: provClean, tipoBusqueda: tipoNorm, destinoLocalidad })
            : Promise.resolve({ candidatos: [], usado: false, motivo: 'DESHABILITADO' }),
        consultarNominatimTransportes({ localidad: locClean, provincia: provClean, tipoBusqueda: tipoNorm })
    ]);

    const respaldo = obtenerCatalogoRespaldoRegional({ provincia: provClean, localidad: locClean, tipoBusqueda: tipoNorm });

    // Merge deduplicado priorizando Gemini > Respaldo curado > Nominatim
    const mapa = new Map();
    const agregar = (c) => {
        const root = normalizarRaizNombreTransporte(c.nombre_comercial);
        if (!root) return;
        if (!mapa.has(root)) {
            mapa.set(root, { ...c, nombre_normalizado: root });
        } else {
            const ex = mapa.get(root);
            mapa.set(root, {
                ...ex,
                telefono_fijo_comercial: ex.telefono_fijo_comercial || c.telefono_fijo_comercial || null,
                telefono_whatsapp: ex.telefono_whatsapp || c.telefono_whatsapp || null,
                email: ex.email || c.email || null,
                sitio_web: ex.sitio_web || c.sitio_web || null,
                fuente_publica_url: ex.fuente_publica_url || c.fuente_publica_url || null,
                deposito_origen_direccion: ex.deposito_origen_direccion || c.deposito_origen_direccion || null,
                direccion_cabecera_intermedia: ex.direccion_cabecera_intermedia || c.direccion_cabecera_intermedia || null,
                horario_publico: ex.horario_publico || c.horario_publico || null,
                frecuencia_habitual_texto: ex.frecuencia_habitual_texto || c.frecuencia_habitual_texto || null
            });
        }
    };

    geminiRes.candidatos.forEach(agregar);
    respaldo.forEach(agregar);
    nomRows.forEach(agregar);

    const candidatos = [];
    for (const c of mapa.values()) {
        const existente = await buscarTransporteExistentePorNombre(db, c.nombre_comercial);
        candidatos.push({
            ...c,
            ya_existe: Boolean(existente),
            transportista_existente_id: existente ? Number(existente.id) : null,
            transportista_existente_nombre: existente ? existente.nombre_comercial : null
        });
    }

    return {
        tipo_busqueda: tipoNorm,
        corredor_codigo: tipoNorm === 'TRAMO_2_CABA_LP' ? 'AMBA_CABA_LP' : inferirCorredorCodigo(provClean, locClean),
        consulta: { localidad: locClean, provincia: provClean, destino_localidad: destinoLocalidad },
        fuentes_consultadas: {
            gemini_grounding: geminiRes.usado,
            gemini_motivo: geminiRes.motivo || 'OK',
            nominatim_count: nomRows.length,
            respaldo_count: respaldo.length
        },
        candidatos
    };
}

/**
 * Incorpora o enriquece en public.pool_transportistas únicamente los candidatos
 * aprobados manualmente por un operador humano en Torre LAMDA.
 */
async function incorporarCandidatosRadarAlPadron(db, { candidatos = [] } = {}, usuario = {}) {
    if (!Array.isArray(candidatos) || candidatos.length === 0) {
        throw crearErrorHttp(400, 'Seleccioná al menos un candidato para incorporar.');
    }

    return ejecutarTransaccion(async (client) => {
        const incorporados = [];
        const enriquecidos = [];

        for (const c of candidatos) {
            const nombreCom = String(c?.nombre_comercial || '').trim();
            if (!nombreCom) continue;
            const root = normalizarRaizNombreTransporte(nombreCom);
            const rolRuta = ROLES_RUTA_VALIDOS.has(String(c?.rol_ruta || '').toUpperCase())
                ? String(c.rol_ruta).toUpperCase()
                : 'POR_CONFIRMAR';
            const provs = parseJsonArraySeguro(c?.provincias_origen);
            const locs = parseJsonArraySeguro(c?.localidades_origen);
            const corr = String(c?.corredor_codigo || inferirCorredorCodigo(provs[0] || '', locs[0] || '')).trim().toUpperCase();
            const telWa = c?.telefono_whatsapp ? normalizarTelefonoSimple(c.telefono_whatsapp) : null;
            const emailClean = c?.email ? String(c.email).trim().toLowerCase() : null;
            const zonas = c?.zonas_cobertura
                ? String(c.zonas_cobertura).trim()
                : [locs.join(' / ') || provs.join(' / '), c?.llega_puerta_la_plata ? 'La Plata' : (c?.direccion_cabecera_intermedia || 'CABA')].filter(Boolean).join(' ↔ ');

            let existente = null;
            if (c?.transportista_existente_id) {
                const exR = await client.query(`SELECT * FROM public.pool_transportistas WHERE id = $1 LIMIT 1`, [Number(c.transportista_existente_id)]);
                if (exR.rowCount > 0) existente = exR.rows[0];
            }
            if (!existente) {
                existente = await buscarTransporteExistentePorNombre(client, nombreCom);
            }

            if (existente) {
                // Enriquece únicamente campos vacíos para no pisar datos validados ni aportes pendientes
                const exProvs = [...new Set([...parseJsonArraySeguro(existente.provincias_origen), ...provs])];
                const exLocs = [...new Set([...parseJsonArraySeguro(existente.localidades_origen), ...locs])];
                const upd = await client.query(
                    `UPDATE public.pool_transportistas
                     SET nombre_normalizado = COALESCE(NULLIF(nombre_normalizado,''), $2),
                         corredor_codigo = COALESCE(NULLIF(corredor_codigo,''), $3),
                         provincias_origen = $4::jsonb,
                         localidades_origen = $5::jsonb,
                         rol_ruta = CASE WHEN rol_ruta = 'POR_CONFIRMAR' THEN $6 ELSE rol_ruta END,
                         deposito_origen_direccion = COALESCE(NULLIF(deposito_origen_direccion,''), $7),
                         telefono_fijo_comercial = COALESCE(NULLIF(telefono_fijo_comercial,''), $8),
                         telefono_whatsapp = COALESCE(NULLIF(telefono_whatsapp,''), $9),
                         email = COALESCE(NULLIF(email,''), $10),
                         sitio_web = COALESCE(NULLIF(sitio_web,''), $11),
                         fuente_publica_url = COALESCE(NULLIF(fuente_publica_url,''), $12),
                         horario_publico = COALESCE(NULLIF(horario_publico,''), $13),
                         frecuencia_habitual_texto = COALESCE(NULLIF(frecuencia_habitual_texto,''), $14),
                         direccion_cabecera_intermedia = COALESCE(NULLIF(direccion_cabecera_intermedia,''), $15),
                         opera_cabecera_intermedia = COALESCE(opera_cabecera_intermedia, FALSE) OR $16,
                         llega_puerta_la_plata = COALESCE(llega_puerta_la_plata, FALSE) OR $17,
                         updated_at = NOW()
                     WHERE id = $1
                     RETURNING *`,
                    [
                        existente.id,
                        root,
                        corr,
                        JSON.stringify(exProvs),
                        JSON.stringify(exLocs),
                        rolRuta,
                        c?.deposito_origen_direccion || null,
                        c?.telefono_fijo_comercial || null,
                        telWa || null,
                        emailClean || null,
                        c?.sitio_web || null,
                        c?.fuente_publica_url || c?.sitio_web || null,
                        c?.horario_publico || null,
                        c?.frecuencia_habitual_texto || null,
                        c?.direccion_cabecera_intermedia || null,
                        Boolean(c?.opera_cabecera_intermedia || c?.direccion_cabecera_intermedia),
                        Boolean(c?.llega_puerta_la_plata)
                    ]
                );
                enriquecidos.push(upd.rows[0]);
            } else {
                const origenDato = ORIGENES_DATO_VALIDOS.has(String(c?.origen_dato || '').toUpperCase())
                    ? String(c.origen_dato).toUpperCase()
                    : 'RADAR_IA_APROBADO';
                const ins = await client.query(
                    `INSERT INTO public.pool_transportistas (
                        razon_social, nombre_comercial, nombre_normalizado, corredor_codigo,
                        provincias_origen, localidades_origen, rol_ruta,
                        opera_retiro_planta_origen, opera_cabecera_intermedia, direccion_cabecera_intermedia,
                        llega_puerta_la_plata, deposito_origen_direccion, telefono_fijo_comercial,
                        telefono_whatsapp, email, sitio_web, fuente_publica_url, horario_publico,
                        frecuencia_habitual_texto, zonas_cobertura, origen_dato,
                        calificacion_base_operativa, activo, es_prueba_automatizada
                    ) VALUES (
                        $1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,
                        $8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,4.50,TRUE,FALSE
                    ) RETURNING *`,
                    [
                        String(c?.razon_social || nombreCom).trim(),
                        nombreCom,
                        root,
                        corr,
                        JSON.stringify(provs),
                        JSON.stringify(locs),
                        rolRuta,
                        c?.opera_retiro_planta_origen !== false,
                        Boolean(c?.opera_cabecera_intermedia || c?.direccion_cabecera_intermedia),
                        c?.direccion_cabecera_intermedia || null,
                        Boolean(c?.llega_puerta_la_plata),
                        c?.deposito_origen_direccion || null,
                        c?.telefono_fijo_comercial || null,
                        telWa || null,
                        emailClean || null,
                        c?.sitio_web || null,
                        c?.fuente_publica_url || c?.sitio_web || null,
                        c?.horario_publico || null,
                        c?.frecuencia_habitual_texto || null,
                        zonas || null,
                        origenDato
                    ]
                );
                incorporados.push(ins.rows[0]);
            }
        }

        await registrarEventoRadar(client, {
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id || null,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'RADAR_TRANSPORTES_INCORPORADOS',
            payload: {
                incorporados_count: incorporados.length,
                enriquecidos_count: enriquecidos.length,
                nombres: [...incorporados, ...enriquecidos].map(x => x.nombre_comercial)
            }
        });

        return { incorporados, enriquecidos };
    });
}

module.exports = {
    ROLES_RUTA_VALIDOS,
    ORIGENES_DATO_VALIDOS,
    normalizarRaizNombreTransporte,
    normalizarTelefonoSimple,
    inferirCorredorCodigo,
    buscarTransporteExistentePorNombre,
    clasificarTransportistasPorCorredor,
    registrarAporteContactoProductor,
    resolverAporteContactoLamda,
    relevarTransportesPublicosCorredor,
    incorporarCandidatosRadarAlPadron
};
