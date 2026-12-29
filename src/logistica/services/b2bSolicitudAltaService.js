'use strict';

/**
 * Servicio de Pre-Alta Comercial Validada con CUIT (Portal B2B)
 * y Aprobación en 1 Clic desde /pages/prospectos.html.
 *
 * Reglas de negocio confirmadas (Opción 1):
 * - CUIT (11 dígitos, Módulo 11) obligatorio y Tipo de negocio obligatorio.
 * - Lista de precios sugerida por defecto: Lista 5 (Dietetica) — regla INTERNA.
 *   NUNCA exponer "Lista Dietética" ni "Lista 5" en respuestas/UI hacia el solicitante.
 * - Aviso interno a WhatsApp operativo (221 661-5746) protegido en Lab por despacharMensajeWhatsappSeguro().
 * - Aprobación en 1 clic crea vínculo limpio bunker_clientes <-> public.clientes (lomas_soft_id),
 *   asigna lista en bunker_cliente_listas_precios, deja listo whatsapp_facturas para login OTP,
 *   marca el prospecto como CONVERTIDO y devuelve contactos + plantilla para el Modal Omnicanal Previo
 *   (cero envíos automáticos al cliente sin confirmación humana).
 */

const crypto = require('crypto');
const { pool: defaultPool } = require('../config/database');
const ClientesBunkerModel = require('../models/clientesBunkerModel');
const ProspectosModel = require('../models/prospectosModel');
const { consultarPadron } = require('./arcaService');
const {
    despacharMensajeWhatsappSeguro,
    extraerContactosWhatsappAutorizados,
    esEntornoLaboratorioRuntime
} = require('./b2bWhatsappAuthService');
const {
    normalizarTelefonoCanonicoAR,
    sanitizarEmailReal,
    parsearListaJsonContactos,
    sincronizarEstadoContactosCliente
} = require('../../shared/whatsappPermisosService');
const {
    sincronizarListasClienteEnNube,
    sincronizarTodoElDirectorioB2B
} = require('./b2bDirectorySyncService');
const { getPortalB2BUrl } = require('../../shared/portalUrlHelper');

const LISTA_PRECIOS_DEFAULT_ID = 5; // Dietetica (regla interna)
const WHATSAPP_OPERATIVO_INTERNO = '5492216615746';
const EMAIL_OPERATIVO_INTERNO = 'miserrano75@gmail.com';

function esAlertaWaPersonalActiva() {
    return String(process.env.WEB_CONTACTO_ALERTA_WA_PERSONAL || '').trim().toLowerCase() === 'true';
}

function esAlertaEmailInternoActiva() {
    return String(process.env.WEB_CONTACTO_ALERTA_EMAIL || 'true').trim().toLowerCase() !== 'false';
}

function detectarHoneypotAltaB2B(payload = {}) {
    const campos = ['lamda_hp_b2b_9k', 'lamda_hp_x9k2', 'empresa_url_honeypot', 'website'];
    for (const campo of campos) {
        if (String(payload[campo] || '').trim()) {
            return { disparado: true, campo };
        }
    }
    return { disparado: false, campo: null };
}

function escHtmlB2B(raw) {
    return String(raw || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

const TIPOS_NEGOCIO_VALIDOS = [
    'Dietética',
    'Panadería / Pastelería',
    'Heladería',
    'Autoservicio / Supermercado',
    'Gastronomía',
    'Elaborador',
    'Otro'
];

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_REQ = 6;
const LOOKUP_RATE_LIMIT_MAX_REQ = 20;
const _ipRateLimitMap = new Map();
const _ipLookupRateLimitMap = new Map();

let _esquemaAsegurado = false;
let _promesaEsquema = null;

function crearHttpError(statusCode, message, extra = {}) {
    const err = new Error(message);
    err.statusCode = statusCode;
    Object.assign(err, extra);
    return err;
}

/**
 * Asegura de forma idempotente columnas fiscales en bunker_prospectos
 * y la tabla de intentos de login fallidos por no ser cliente.
 */
async function asegurarEsquemaSolicitudesAltaB2B(dbPool = defaultPool) {
    if (_esquemaAsegurado) return;
    if (_promesaEsquema) return _promesaEsquema;

    _promesaEsquema = (async () => {
        await dbPool.query(`
            ALTER TABLE public.bunker_prospectos
                ADD COLUMN IF NOT EXISTS cuit_cuil VARCHAR(20),
                ADD COLUMN IF NOT EXISTS dni VARCHAR(20),
                ADD COLUMN IF NOT EXISTS tipo_documento VARCHAR(20),
                ADD COLUMN IF NOT EXISTS razon_social VARCHAR(255),
                ADD COLUMN IF NOT EXISTS condicion_iva VARCHAR(120),
                ADD COLUMN IF NOT EXISTS entre_calles VARCHAR(140),
                ADD COLUMN IF NOT EXISTS horario_recepcion_desde VARCHAR(10),
                ADD COLUMN IF NOT EXISTS horario_recepcion_hasta VARCHAR(10),
                ADD COLUMN IF NOT EXISTS instrucciones_entrega TEXT;

            CREATE INDEX IF NOT EXISTS idx_bunker_prospectos_cuit_cuil
                ON public.bunker_prospectos (cuit_cuil)
                WHERE cuit_cuil IS NOT NULL AND activo = TRUE;

            CREATE INDEX IF NOT EXISTS idx_bunker_prospectos_dni
                ON public.bunker_prospectos (dni)
                WHERE dni IS NOT NULL AND activo = TRUE;

            CREATE TABLE IF NOT EXISTS public.portal_b2b_intentos_no_cliente (
                id BIGSERIAL PRIMARY KEY,
                identificador_normalizado TEXT NOT NULL,
                tipo_identificador VARCHAR(30) NOT NULL,
                ip_origen TEXT,
                user_agent TEXT,
                origen_url TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );

            CREATE INDEX IF NOT EXISTS idx_portal_b2b_intentos_no_cli_created
                ON public.portal_b2b_intentos_no_cliente (created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_portal_b2b_intentos_no_cli_ident
                ON public.portal_b2b_intentos_no_cliente (identificador_normalizado, created_at DESC);
        `);
        _esquemaAsegurado = true;
    })().catch((err) => {
        _promesaEsquema = null;
        throw err;
    });

    return _promesaEsquema;
}

/**
 * Valida un CUIT/CUIL argentino (11 dígitos + dígito verificador Módulo 11).
 */
function validarCuitArgentino(raw) {
    const cuit = String(raw || '').replace(/\D/g, '').trim();
    if (cuit.length !== 11) {
        return { valido: false, cuit, formateado: '' };
    }
    if (/^(\d)\1{10}$/.test(cuit)) {
        return { valido: false, cuit, formateado: '' };
    }
    const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
    let suma = 0;
    for (let i = 0; i < 10; i++) {
        suma += parseInt(cuit[i], 10) * pesos[i];
    }
    const resto = suma % 11;
    let dvCalculado = 11 - resto;
    if (dvCalculado === 11) dvCalculado = 0;
    if (dvCalculado === 10) dvCalculado = 9;
    const dvReal = parseInt(cuit[10], 10);
    const formateado = `${cuit.slice(0, 2)}-${cuit.slice(2, 10)}-${cuit.slice(10)}`;
    return {
        valido: dvCalculado === dvReal,
        cuit,
        formateado
    };
}

/**
 * Valida un documento fiscal flexible para el alta mayorista:
 * - CUIT / CUIL de 11 dígitos con dígito verificador Módulo 11.
 * - DNI de 7 u 8 dígitos (para comercios en apertura que aún no tramitaron CUIT).
 */
function validarDocumentoFiscalAlta(raw) {
    const d = String(raw || '').replace(/\D/g, '').trim();
    if (d.length === 11) {
        const cuitCheck = validarCuitArgentino(d);
        if (!cuitCheck.valido) {
            return {
                valido: false,
                tipo: 'CUIT',
                numero: d,
                cuit: null,
                dni: null,
                formateado: '',
                mensaje: 'Ingresá un número de CUIT o CUIL válido de 11 dígitos.'
            };
        }
        return {
            valido: true,
            tipo: 'CUIT',
            numero: d,
            cuit: d,
            dni: null,
            formateado: cuitCheck.formateado,
            mensaje: ''
        };
    }
    if ((d.length === 7 || d.length === 8) && !/^0+$/.test(d) && !/^(\d)\1+$/.test(d)) {
        const formateado = d.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        return {
            valido: true,
            tipo: 'DNI',
            numero: d,
            cuit: null,
            dni: d,
            formateado,
            mensaje: ''
        };
    }
    return {
        valido: false,
        tipo: 'INVALIDO',
        numero: d,
        cuit: null,
        dni: null,
        formateado: '',
        mensaje: 'Ingresá un CUIT/CUIL válido (11 dígitos) o un DNI válido (7 a 8 dígitos).'
    };
}

function sanitizarHoraRecepcionAlta(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s);
    return m ? `${m[1]}:${m[2]}` : null;
}

function sanitizarCoordAr(raw, min, max) {
    if (raw === null || raw === undefined || raw === '') return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min || n > max) return null;
    return Number(n.toFixed(7));
}

function normalizarTipoNegocio(raw) {
    const clean = String(raw || '').trim();
    if (!clean) return '';
    const lower = clean.toLowerCase();
    const encontrado = TIPOS_NEGOCIO_VALIDOS.find(t => t.toLowerCase() === lower);
    if (encontrado) return encontrado;
    if (lower.includes('diet')) return 'Dietética';
    if (lower.includes('panad') || lower.includes('pastel')) return 'Panadería / Pastelería';
    if (lower.includes('helad')) return 'Heladería';
    if (lower.includes('autoserv') || lower.includes('super')) return 'Autoservicio / Supermercado';
    if (lower.includes('gastron') || lower.includes('restaur') || lower.includes('cafe')) return 'Gastronomía';
    if (lower.includes('elabor')) return 'Elaborador';
    if (lower.includes('otro')) return 'Otro';
    return '';
}

function clasificarIdentificadorLogin(identificadorRaw) {
    const clean = String(identificadorRaw || '').trim();
    if (!clean) return { valido: false, tipo: 'DESCONOCIDO', normalizado: '' };

    if (/^cb[-_\s]?\d+$/i.test(clean)) {
        const num = parseInt(clean.replace(/\D/g, ''), 10);
        return { valido: true, tipo: 'CODIGO_CB', normalizado: `CB-${String(num).padStart(4, '0')}` };
    }
    if (/^prosp[-_\s]?\d+$/i.test(clean)) {
        return { valido: false, tipo: 'PROSPECTO', normalizado: clean.toUpperCase() };
    }
    if (/^[a-z]{2,12}[-_\s]?\d+/i.test(clean)) {
        return { valido: false, tipo: 'CODIGO_EXTERNO', normalizado: clean.toUpperCase() };
    }
    if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean)) {
        return { valido: true, tipo: 'EMAIL', normalizado: clean.toLowerCase() };
    }
    // Solo extraer dígitos cuando la entrada es puramente numérica/formato telefónico/CUIT (sin letras)
    if (!/^[0-9.\-\s+()]+$/.test(clean)) {
        return { valido: false, tipo: 'DESCONOCIDO', normalizado: '' };
    }
    const digits = clean.replace(/\D/g, '');
    if (digits.length === 11) {
        const valCuit = validarCuitArgentino(digits);
        if (valCuit.valido) {
            return { valido: true, tipo: 'CUIT', normalizado: valCuit.cuit };
        }
    }
    if ((digits.length === 7 || digits.length === 8) && !/^0+$/.test(digits) && !/^(\d)\1+$/.test(digits)) {
        return { valido: true, tipo: 'DNI', normalizado: digits };
    }
    if (digits.length >= 8 && digits.length <= 15) {
        const telCanon = normalizarTelefonoCanonicoAR(digits);
        if (telCanon && telCanon.length >= 10) {
            return { valido: true, tipo: 'TELEFONO', normalizado: telCanon };
        }
    }
    return { valido: false, tipo: 'DESCONOCIDO', normalizado: '' };
}

function limpiarIp(ipRaw) {
    const first = String(ipRaw || '').split(',')[0].trim();
    return first.slice(0, 80) || 'unknown';
}

function verificarRateLimitEnMapa(mapa, ip, maxReq) {
    const ahora = Date.now();
    if (mapa.size > 500) {
        for (const [k, arr] of mapa.entries()) {
            const vig = arr.filter(ts => ahora - ts < RATE_LIMIT_WINDOW_MS);
            if (vig.length === 0) mapa.delete(k);
            else mapa.set(k, vig);
        }
    }
    const prev = (mapa.get(ip) || []).filter(ts => ahora - ts < RATE_LIMIT_WINDOW_MS);
    if (prev.length >= maxReq) {
        const retrySec = Math.max(10, Math.ceil((RATE_LIMIT_WINDOW_MS - (ahora - prev[0])) / 1000));
        return { permitido: false, retryAfterSeconds: retrySec };
    }
    prev.push(ahora);
    mapa.set(ip, prev);
    return { permitido: true, retryAfterSeconds: 0 };
}

function verificarRateLimitIp(ip) {
    return verificarRateLimitEnMapa(_ipRateLimitMap, ip, RATE_LIMIT_MAX_REQ);
}

function _resetRateLimitParaTests() {
    _ipRateLimitMap.clear();
    _ipLookupRateLimitMap.clear();
}

/**
 * Consulta pública de CUIT dedicada al alta de Portal B2B (desacoplada del modo Próximamente de Pool).
 * - Privacidad estricta: si el CUIT ya es cliente B2B, NO expone razón social, nombre ni código.
 * - En Laboratorio NO contacta WSAA/ARCA externo (retorna arca: null).
 */
async function consultarCuitParaAltaB2B({
    dbPool = defaultPool,
    cuit,
    ipOrigen = ''
}) {
    const ipLimpia = limpiarIp(ipOrigen);
    const rl = verificarRateLimitEnMapa(_ipLookupRateLimitMap, ipLimpia, LOOKUP_RATE_LIMIT_MAX_REQ);
    if (!rl.permitido) {
        throw crearHttpError(
            429,
            'Realizaste demasiadas consultas seguidas. Esperá unos minutos e intentá nuevamente.',
            { retryAfterSeconds: rl.retryAfterSeconds }
        );
    }

    const docCheck = validarDocumentoFiscalAlta(cuit);
    if (!docCheck.valido) {
        throw crearHttpError(400, docCheck.mensaje || 'Ingresá un CUIT/CUIL válido (11 dígitos) o un DNI válido (7 a 8 dígitos).');
    }

    const resExiste = docCheck.tipo === 'DNI'
        ? await dbPool.query(
            `SELECT 1
             FROM public.bunker_clientes
             WHERE UPPER(COALESCE(codigo_bunker_cliente, '')) NOT LIKE 'CB-NODO-%'
               AND REGEXP_REPLACE(COALESCE(dni, ''), '[^0-9]', '', 'g') = $1
             LIMIT 1`,
            [docCheck.numero]
        )
        : await dbPool.query(
            `SELECT 1
             FROM public.bunker_clientes
             WHERE UPPER(COALESCE(codigo_bunker_cliente, '')) NOT LIKE 'CB-NODO-%'
               AND REGEXP_REPLACE(COALESCE(cuit_cuil, ''), '[^0-9]', '', 'g') = $1
             LIMIT 1`,
            [docCheck.numero]
        );
    if (resExiste.rowCount > 0) {
        return {
            success: true,
            es_cliente_b2b_existente: true
        };
    }

    if (docCheck.tipo === 'DNI') {
        return {
            success: true,
            es_cliente_b2b_existente: false,
            arca: null,
            tipo_documento: 'DNI'
        };
    }

    let arca = null;
    if (!esEntornoLaboratorioRuntime()) {
        try {
            arca = await consultarPadron(docCheck.numero);
        } catch (err) {
            console.warn('[B2B-ALTA] Aviso consultarPadron lookup-cuit:', err.message);
        }
    }

    const rsArca = arca ? (arca.razon_social || arca.razonSocial || '') : '';
    const ivaArca = arca ? (arca.condicion_iva || arca.condicionIva || '') : '';
    const domArca = arca ? (arca.domicilio_fiscal || arca.domicilio || '') : '';
    return {
        success: true,
        es_cliente_b2b_existente: false,
        arca: rsArca ? {
            razon_social: String(rsArca).trim(),
            condicion_iva: String(ivaArca).trim(),
            domicilio_fiscal: String(domArca).trim()
        } : null
    };
}

async function registrarTelemetriaSupabaseSiProd(supabaseAdmin, { tipoAcceso, clienteId = null, dispositivo = '' }) {
    if (!supabaseAdmin || esEntornoLaboratorioRuntime()) return;
    try {
        await supabaseAdmin.from('telemetria_accesos').insert({
            tipo_acceso: String(tipoAcceso || '').slice(0, 120),
            cliente_id: clienteId ? String(clienteId).slice(0, 80) : null,
            dispositivo: String(dispositivo || '').slice(0, 240)
        });
    } catch (err) {
        console.warn('[B2B-ALTA] Aviso telemetría Supabase:', err.message);
    }
}

/**
 * Registra de manera silenciosa e idempotente intentos de login en el Portal B2B
 * con formato válido pero sin cuenta asociada. Nunca lanza excepción.
 */
async function registrarIntentoLoginNoCliente({
    dbPool = defaultPool,
    supabaseAdmin = null,
    identificador,
    ipOrigen = '',
    userAgent = '',
    origenUrl = ''
}) {
    const info = clasificarIdentificadorLogin(identificador);
    if (!info.valido) return { registrado: false, info };

    try {
        await asegurarEsquemaSolicitudesAltaB2B(dbPool);
        await dbPool.query(
            `INSERT INTO public.portal_b2b_intentos_no_cliente
                (identificador_normalizado, tipo_identificador, ip_origen, user_agent, origen_url)
             VALUES ($1, $2, $3, $4, $5)`,
            [
                info.normalizado,
                info.tipo,
                limpiarIp(ipOrigen),
                String(userAgent || '').slice(0, 280),
                String(origenUrl || '').slice(0, 280)
            ]
        );
        await registrarTelemetriaSupabaseSiProd(supabaseAdmin, {
            tipoAcceso: 'INTENTO_LOGIN_NO_CLIENTE',
            clienteId: null,
            dispositivo: `${info.tipo}:${info.normalizado}`
        });
        return { registrado: true, info };
    } catch (err) {
        console.warn('[B2B-ALTA] No se pudo registrar intento no-cliente:', err.message);
        return { registrado: false, info };
    }
}

/**
 * Procesa una solicitud pública de alta mayorista desde portal.lamdaser.com.
 */
async function recibirSolicitudAltaProspecto({
    dbPool = defaultPool,
    supabaseAdmin = null,
    payload = {},
    ipOrigen = '',
    userAgent = ''
}) {
    await asegurarEsquemaSolicitudesAltaB2B(dbPool);

    // 1. Honeypot anti-spam (responde éxito falso silencioso sin guardar)
    const hp = detectarHoneypotAltaB2B(payload);
    if (hp.disparado) {
        console.warn('[B2B-ALTA] Honeypot disparado:', { campo: hp.campo, ip: limpiarIp(ipOrigen) });
        return {
            success: true,
            codigo_prospecto: 'PROSP-OK',
            mensaje: 'Recibimos tu solicitud. Estamos verificando los datos para habilitar tu acceso mayorista al Portal B2B.'
        };
    }

    // 2. Rate limit por IP (6 req / 15 min)
    const ipLimpia = limpiarIp(ipOrigen);
    const rl = verificarRateLimitIp(ipLimpia);
    if (!rl.permitido) {
        throw crearHttpError(
            429,
            'Recibimos varias solicitudes seguidas desde tu conexión. Esperá unos minutos e intentá nuevamente.',
            { retryAfterSeconds: rl.retryAfterSeconds }
        );
    }

    // 3. Validaciones obligatorias (CUIT/CUIL o DNI mínimo)
    const docRaw = payload.cuit || payload.documento || payload.cuit_cuil || payload.dni || '';
    const docCheck = validarDocumentoFiscalAlta(docRaw);
    if (!docCheck.valido) {
        throw crearHttpError(400, docCheck.mensaje || 'Ingresá un CUIT/CUIL válido (11 dígitos) o un DNI válido (7 a 8 dígitos).');
    }
    const esDocDni = docCheck.tipo === 'DNI';
    const docEtiqueta = esDocDni ? `DNI ${docCheck.formateado}` : `CUIT/CUIL ${docCheck.formateado}`;

    const tipoNegocio = normalizarTipoNegocio(payload.tipo_negocio || payload.rubro || '');
    if (!tipoNegocio) {
        throw crearHttpError(400, 'Seleccioná el tipo de negocio de tu comercio.');
    }

    const nombreFantasia = String(payload.nombre_fantasia || payload.comercio || '').trim();
    if (nombreFantasia.length < 2) {
        throw crearHttpError(400, 'Ingresá el nombre de tu comercio o emprendimiento.');
    }

    const contactoNombre = String(payload.contacto_nombre || payload.nombre_contacto || '').trim();
    if (contactoNombre.length < 2) {
        throw crearHttpError(400, 'Ingresá el nombre de la persona de contacto.');
    }

    const telCanon = normalizarTelefonoCanonicoAR(payload.telefono_whatsapp || payload.telefono || '');
    if (!telCanon || telCanon.length < 10) {
        throw crearHttpError(400, 'Ingresá un número de WhatsApp válido con código de área.');
    }

    const localidad = String(payload.localidad || '').trim();
    if (localidad.length < 2) {
        throw crearHttpError(400, 'Ingresá la localidad de tu comercio.');
    }

    const emailClean = sanitizarEmailReal(payload.email || '');
    const notasUsuario = String(payload.notas || '').trim().slice(0, 500);

    // Campos opcionales de ubicación en mapa y ventana horaria de recepción
    const latNum = sanitizarCoordAr(payload.latitud, -56, -21);
    const lngNum = sanitizarCoordAr(payload.longitud, -76, -53);
    const hasCoords = latNum !== null && lngNum !== null;
    const direccionEntregaRaw = String(payload.direccion_entrega || payload.direccion || '').trim().slice(0, 240);
    const entreCalles = String(payload.entre_calles || '').trim().slice(0, 130);
    const horarioDesde = sanitizarHoraRecepcionAlta(payload.horario_recepcion_desde || payload.horario_desde || '');
    const horarioHasta = sanitizarHoraRecepcionAlta(payload.horario_recepcion_hasta || payload.horario_hasta || '');
    const instruccionesEntrega = String(payload.instrucciones_entrega || payload.referencias_entrega || '').trim().slice(0, 400);

    // 4. Detección inteligente: si el CUIT/DNI ya existe en bunker_clientes (excluye CB-NODO-%),
    //    NO duplicamos prospecto y ofrecemos vincular el WhatsApp.
    const resExisteCli = esDocDni
        ? await dbPool.query(
            `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social
             FROM public.bunker_clientes
             WHERE UPPER(COALESCE(codigo_bunker_cliente, '')) NOT LIKE 'CB-NODO-%'
               AND REGEXP_REPLACE(COALESCE(dni, ''), '[^0-9]', '', 'g') = $1
             LIMIT 1`,
            [docCheck.numero]
        )
        : await dbPool.query(
            `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social
             FROM public.bunker_clientes
             WHERE UPPER(COALESCE(codigo_bunker_cliente, '')) NOT LIKE 'CB-NODO-%'
               AND REGEXP_REPLACE(COALESCE(cuit_cuil, ''), '[^0-9]', '', 'g') = $1
             LIMIT 1`,
            [docCheck.numero]
        );
    if (resExisteCli.rowCount > 0) {
        return {
            success: true,
            ya_es_cliente: true,
            code: 'CUIT_YA_EXISTE',
            mensaje: `Este ${esDocDni ? 'DNI' : 'CUIT/CUIL'} ya figura registrado como cliente mayorista en LAMDA. Escribinos por WhatsApp para vincular tu número de celular a la cuenta existente.`,
            whatsapp_contacto_texto: `Hola LAMDA, necesito habilitar mi celular en Portal lamdaser.com para la cuenta con ${docEtiqueta} (${contactoNombre}).`
        };
    }

    // 5. Consulta de padrón ARCA (solo lectura para CUIT 11 dígitos; en Laboratorio NO se contacta WSAA externo)
    let razonSocial = String(payload.razon_social || '').trim().slice(0, 250);
    let condicionIva = String(payload.condicion_iva || '').trim().slice(0, 110);
    let domicilioFiscal = String(payload.domicilio_fiscal || '').trim().slice(0, 250);

    if (!esDocDni && !esEntornoLaboratorioRuntime()) {
        try {
            const arca = await consultarPadron(docCheck.numero);
            const rsArca = arca ? (arca.razon_social || arca.razonSocial || '') : '';
            const ivaArca = arca ? (arca.condicion_iva || arca.condicionIva || '') : '';
            const domArca = arca ? (arca.domicilio_fiscal || arca.domicilio || '') : '';
            if (rsArca) razonSocial = String(rsArca).trim().slice(0, 250);
            if (ivaArca) condicionIva = String(ivaArca).trim().slice(0, 110);
            if (domArca) domicilioFiscal = String(domArca).trim().slice(0, 250);
        } catch (arcaErr) {
            console.warn('[B2B-ALTA] Fallback padrón ARCA no disponible:', arcaErr.message);
        }
    }
    if (esDocDni && !condicionIva) {
        condicionIva = 'Consumidor Final';
    }

    // Componer dirección del local / entrega priorizando lo indicado por el usuario
    let direccionFinal = '';
    if (direccionEntregaRaw) {
        direccionFinal = direccionEntregaRaw;
        if (entreCalles && !direccionFinal.toLowerCase().includes(entreCalles.toLowerCase())) {
            direccionFinal = `${direccionFinal} e/ ${entreCalles}`;
        }
        direccionFinal = direccionFinal.slice(0, 250);
    } else if (domicilioFiscal) {
        direccionFinal = domicilioFiscal.slice(0, 250);
    }

    // 6. Obtener nombre interno de Lista 5 solo para el aviso operativo interno
    let listaDefaultNombre = 'Dietetica';
    try {
        const resLista = await dbPool.query(
            `SELECT nombre FROM public.bunker_listas_precios WHERE id = $1 LIMIT 1`,
            [LISTA_PRECIOS_DEFAULT_ID]
        );
        if (resLista.rows[0]?.nombre) listaDefaultNombre = String(resLista.rows[0].nombre).trim();
    } catch (_) {}

    // 7. Upsert idempotente en bunker_prospectos (enriquece prospectos previos de WhatsApp/Web sin duplicar)
    const ultimos10 = telCanon.slice(-10);
    const resExistProsp = esDocDni
        ? await dbPool.query(
            `SELECT *
             FROM public.bunker_prospectos
             WHERE activo = TRUE
               AND estado <> 'CONVERTIDO'
               AND (
                   REGEXP_REPLACE(COALESCE(dni, ''), '[^0-9]', '', 'g') = $1
                   OR RIGHT(REGEXP_REPLACE(COALESCE(telefono_whatsapp, ''), '[^0-9]', '', 'g'), 10) = $2
               )
             ORDER BY updated_at DESC
             LIMIT 1`,
            [docCheck.numero, ultimos10]
        )
        : await dbPool.query(
            `SELECT *
             FROM public.bunker_prospectos
             WHERE activo = TRUE
               AND estado <> 'CONVERTIDO'
               AND (
                   REGEXP_REPLACE(COALESCE(cuit_cuil, ''), '[^0-9]', '', 'g') = $1
                   OR RIGHT(REGEXP_REPLACE(COALESCE(telefono_whatsapp, ''), '[^0-9]', '', 'g'), 10) = $2
               )
             ORDER BY updated_at DESC
             LIMIT 1`,
            [docCheck.numero, ultimos10]
        );

    const horarioResumen = (horarioDesde || horarioHasta)
        ? `${horarioDesde || '--:--'} a ${horarioHasta || '--:--'}`
        : '';

    const resumenSolicitud = [
        `[Solicitud Portal B2B]`,
        docEtiqueta,
        razonSocial ? `Razón Social: ${razonSocial}` : null,
        condicionIva ? `IVA: ${condicionIva}` : null,
        `Rubro: ${tipoNegocio}`,
        direccionFinal ? `Dir: ${direccionFinal}` : null,
        hasCoords ? `Mapa: ${latNum.toFixed(5)}, ${lngNum.toFixed(5)}` : null,
        horarioResumen ? `Horario recepción: ${horarioResumen}` : null,
        instruccionesEntrega ? `Ref. entrega: ${instruccionesEntrega}` : null,
        domicilioFiscal && domicilioFiscal !== direccionFinal ? `Dom. Fiscal: ${domicilioFiscal}` : null,
        notasUsuario ? `Nota cliente: ${notasUsuario}` : null
    ].filter(Boolean).join(' · ');

    let prospectoRow = null;
    let yaExistiaSolicitud = false;

    if (resExistProsp.rowCount > 0) {
        yaExistiaSolicitud = true;
        const prev = resExistProsp.rows[0];
        const notasPrev = String(prev.notas || '').trim();
        const notasFinal = notasPrev.includes(docCheck.formateado)
            ? notasPrev
            : [notasPrev, resumenSolicitud].filter(Boolean).join('\n');

        const upd = await dbPool.query(
            `UPDATE public.bunker_prospectos
             SET nombre_fantasia = $1,
                 rubro = $2,
                 localidad = $3,
                 direccion = COALESCE(NULLIF(TRIM($4), ''), direccion),
                 entre_calles = COALESCE(NULLIF(TRIM($5), ''), entre_calles),
                 latitud = COALESCE($6::double precision, latitud),
                 longitud = COALESCE($7::double precision, longitud),
                 horario_recepcion_desde = COALESCE($8, horario_recepcion_desde),
                 horario_recepcion_hasta = COALESCE($9, horario_recepcion_hasta),
                 instrucciones_entrega = COALESCE(NULLIF(TRIM($10), ''), instrucciones_entrega),
                 contacto_nombre = $11,
                 telefono_whatsapp = $12,
                 email = COALESCE(NULLIF(TRIM($13), ''), email),
                 cuit_cuil = COALESCE($14, cuit_cuil),
                 dni = COALESCE($15, dni),
                 tipo_documento = $16,
                 razon_social = COALESCE(NULLIF(TRIM($17), ''), razon_social),
                 condicion_iva = COALESCE(NULLIF(TRIM($18), ''), condicion_iva),
                 lista_precios_sugerida_id = COALESCE(lista_precios_sugerida_id, $19),
                 notas = $20,
                 origen_contacto = 'PORTAL_B2B_SOLICITUD',
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $21
             RETURNING *`,
            [
                nombreFantasia,
                tipoNegocio,
                localidad,
                direccionFinal || null,
                entreCalles || null,
                hasCoords ? latNum : null,
                hasCoords ? lngNum : null,
                horarioDesde,
                horarioHasta,
                instruccionesEntrega || null,
                contactoNombre,
                telCanon,
                emailClean,
                docCheck.cuit,
                docCheck.dni,
                docCheck.tipo,
                razonSocial,
                condicionIva,
                LISTA_PRECIOS_DEFAULT_ID,
                notasFinal,
                prev.id
            ]
        );
        prospectoRow = upd.rows[0];
    } else {
        const codigoProspecto = await ProspectosModel.generarSiguienteCodigo();
        const ins = await dbPool.query(
            `INSERT INTO public.bunker_prospectos (
                codigo_prospecto, origen_contacto, nombre_fantasia, rubro,
                direccion, entre_calles, localidad, zona, latitud, longitud,
                horario_recepcion_desde, horario_recepcion_hasta, instrucciones_entrega,
                contacto_nombre, contacto_rol,
                telefono_whatsapp, email, estado, notas,
                lista_precios_sugerida_id, creado_por,
                cuit_cuil, dni, tipo_documento, razon_social, condicion_iva, activo
            ) VALUES (
                $1, 'PORTAL_B2B_SOLICITUD', $2, $3,
                $4, $5, $6, $6, $7, $8,
                $9, $10, $11,
                $12, 'TITULAR',
                $13, $14, 'CONTACTO_INICIAL', $15,
                $16, 'portal_b2b_web',
                $17, $18, $19, $20, $21, TRUE
            ) RETURNING *`,
            [
                codigoProspecto,
                nombreFantasia,
                tipoNegocio,
                direccionFinal || null,
                entreCalles || null,
                localidad,
                hasCoords ? latNum : null,
                hasCoords ? lngNum : null,
                horarioDesde,
                horarioHasta,
                instruccionesEntrega || null,
                contactoNombre,
                telCanon,
                emailClean || null,
                resumenSolicitud,
                LISTA_PRECIOS_DEFAULT_ID,
                docCheck.cuit,
                docCheck.dni,
                docCheck.tipo,
                razonSocial || null,
                condicionIva || null
            ]
        );
        prospectoRow = ins.rows[0];
    }

    // 8. Telemetría en Producción
    await registrarTelemetriaSupabaseSiProd(supabaseAdmin, {
        tipoAcceso: 'SOLICITUD_ALTA_PORTAL_B2B',
        clienteId: prospectoRow.codigo_prospecto,
        dispositivo: `${tipoNegocio} | ${localidad} | ${docCheck.tipo}:${docCheck.numero}`
    });

    // 9. Notificaciones internas: WhatsApp personal APAGADO por defecto (evita invadir celular),
    //    Email a miserrano75@gmail.com ACTIVO por defecto como respaldo de auditoría.
    const alertaWaActiva = esAlertaWaPersonalActiva();
    const alertaEmailActiva = esAlertaEmailInternoActiva();

    let waOk = false;
    let waSim = false;
    if (alertaWaActiva) {
        const textoAlertaInterna = [
            `🌐 *Nueva solicitud de alta Portal B2B* (${prospectoRow.codigo_prospecto}${yaExistiaSolicitud ? ' · actualizada' : ''})`,
            `• Comercio: ${nombreFantasia}`,
            `• Contacto: ${contactoNombre}`,
            `• Documento: ${docEtiqueta}`,
            razonSocial ? `• Razón Social: ${razonSocial}` : null,
            condicionIva ? `• Cond. IVA: ${condicionIva}` : null,
            `• Rubro: ${tipoNegocio}`,
            `• Localidad: ${localidad}`,
            direccionFinal ? `• Dirección: ${direccionFinal}` : null,
            hasCoords ? `• Mapa: ${latNum.toFixed(5)}, ${lngNum.toFixed(5)}` : null,
            horarioResumen ? `• Horario: ${horarioResumen}` : null,
            `• WhatsApp: ${telCanon}`,
            emailClean ? `• Email: ${emailClean}` : null,
            `• Lista sugerida por defecto: Lista ${LISTA_PRECIOS_DEFAULT_ID} (${listaDefaultNombre})`,
            `Revisar y aprobar en /pages/prospectos.html`
        ].filter(Boolean).join('\n');

        try {
            const waRes = await despacharMensajeWhatsappSeguro({
                telefonoCanonico: WHATSAPP_OPERATIVO_INTERNO,
                mensajeTexto: textoAlertaInterna
            });
            waOk = Boolean(waRes.ok);
            waSim = Boolean(waRes.simulated);
        } catch (waErr) {
            console.warn('[B2B-ALTA] No se pudo enviar alerta interna WA:', waErr.message);
            waOk = false;
            waSim = esEntornoLaboratorioRuntime();
        }
    }

    let emailOk = false;
    let emailSim = false;
    if (alertaEmailActiva) {
        try {
            const { enviarEmail } = require('../../facturacion/services/emailService');
            const htmlEmail = `
            <div style="font-family:Segoe UI,Arial,sans-serif;max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
                <div style="background:#82467E;color:#ffffff;padding:16px 22px;">
                    <div style="font-size:12px;opacity:.88;letter-spacing:.04em;text-transform:uppercase;">Solicitud Alta Portal B2B · ${escHtmlB2B(prospectoRow.codigo_prospecto)}${yaExistiaSolicitud ? ' · Actualizada' : ''}</div>
                    <div style="font-size:18px;font-weight:700;margin-top:4px;">${escHtmlB2B(nombreFantasia)}</div>
                </div>
                <div style="padding:20px 22px;color:#1e293b;font-size:14px;line-height:1.6;">
                    <table style="width:100%;border-collapse:collapse;font-size:13.5px;margin-bottom:14px;">
                        <tr><td style="padding:5px 0;color:#64748b;width:160px;">Contacto:</td><td style="padding:5px 0;font-weight:700;">${escHtmlB2B(contactoNombre)}</td></tr>
                        <tr><td style="padding:5px 0;color:#64748b;">Documento:</td><td style="padding:5px 0;font-weight:700;">${escHtmlB2B(docEtiqueta)}</td></tr>
                        ${razonSocial ? `<tr><td style="padding:5px 0;color:#64748b;">Razón Social:</td><td style="padding:5px 0;">${escHtmlB2B(razonSocial)}</td></tr>` : ''}
                        ${condicionIva ? `<tr><td style="padding:5px 0;color:#64748b;">Condición IVA:</td><td style="padding:5px 0;">${escHtmlB2B(condicionIva)}</td></tr>` : ''}
                        <tr><td style="padding:5px 0;color:#64748b;">Rubro:</td><td style="padding:5px 0;">${escHtmlB2B(tipoNegocio)}</td></tr>
                        <tr><td style="padding:5px 0;color:#64748b;">Localidad:</td><td style="padding:5px 0;">${escHtmlB2B(localidad)}</td></tr>
                        ${direccionFinal ? `<tr><td style="padding:5px 0;color:#64748b;">Dirección:</td><td style="padding:5px 0;">${escHtmlB2B(direccionFinal)}</td></tr>` : ''}
                        ${hasCoords ? `<tr><td style="padding:5px 0;color:#64748b;">Pin Mapa:</td><td style="padding:5px 0;">${escHtmlB2B(`${latNum.toFixed(5)}, ${lngNum.toFixed(5)}`)}</td></tr>` : ''}
                        ${horarioResumen ? `<tr><td style="padding:5px 0;color:#64748b;">Horario recepción:</td><td style="padding:5px 0;">${escHtmlB2B(horarioResumen)}</td></tr>` : ''}
                        ${instruccionesEntrega ? `<tr><td style="padding:5px 0;color:#64748b;">Referencias:</td><td style="padding:5px 0;">${escHtmlB2B(instruccionesEntrega)}</td></tr>` : ''}
                        <tr><td style="padding:5px 0;color:#64748b;">WhatsApp:</td><td style="padding:5px 0;">+${escHtmlB2B(telCanon)}</td></tr>
                        ${emailClean ? `<tr><td style="padding:5px 0;color:#64748b;">Email:</td><td style="padding:5px 0;">${escHtmlB2B(emailClean)}</td></tr>` : ''}
                        <tr><td style="padding:5px 0;color:#64748b;">Lista sugerida (interna):</td><td style="padding:5px 0;font-weight:700;color:#0f766e;">Lista ${LISTA_PRECIOS_DEFAULT_ID} (${escHtmlB2B(listaDefaultNombre)})</td></tr>
                    </table>
                    <p style="margin:12px 0 0;font-size:13px;color:#475569;">Podés revisarla y aprobarla desde la <strong>Pizarra Principal</strong> o en <code>/pages/prospectos.html</code>.</p>
                </div>
            </div>`;
            const mailRes = await enviarEmail({
                to: EMAIL_OPERATIVO_INTERNO,
                subject: `[Alta Portal B2B ${prospectoRow.codigo_prospecto}] ${nombreFantasia} (${docEtiqueta})`,
                htmlBody: htmlEmail,
                fromName: 'LAMDA · Solicitud Alta B2B',
                replyTo: emailClean || null
            });
            emailOk = Boolean(mailRes?.success || mailRes?.simulated);
            emailSim = Boolean(mailRes?.simulated);
        } catch (mailErr) {
            console.warn('[B2B-ALTA] No se pudo enviar email interno de auditoría:', mailErr.message);
            emailOk = false;
            emailSim = esEntornoLaboratorioRuntime();
        }
    }

    // IMPORTANTE: Respuesta pública SIN mencionar "Lista Dietética" ni "Lista 5"
    return {
        success: true,
        codigo_prospecto: prospectoRow.codigo_prospecto,
        tipo_documento: docCheck.tipo,
        ya_existia_solicitud: yaExistiaSolicitud,
        razon_social_padron: razonSocial || '',
        condicion_iva_padron: condicionIva || '',
        mapa_guardado: hasCoords,
        horario_guardado: Boolean(horarioResumen),
        mensaje: 'Recibimos tu solicitud. Estamos verificando los datos para habilitar tu acceso mayorista al Portal B2B.',
        alerta_interna: {
            ok: Boolean(emailOk || waOk),
            wa_desactivado: !alertaWaActiva,
            wa_ok: Boolean(waOk),
            wa_simulated: Boolean(waSim),
            email_ok: Boolean(emailOk),
            email_simulated: Boolean(emailSim),
            simulated: Boolean(emailSim || waSim)
        },
        whatsapp_contacto_texto: `Hola LAMDA, solicite el alta mayorista en Portal lamdaser.com (${prospectoRow.codigo_prospecto} · ${docEtiqueta} · ${nombreFantasia}).`
    };
}

/**
 * Calcula el próximo lomas_soft_id numérico limpio sin colisionar con public.clientes ni bunker_clientes.
 */
async function calcularSiguienteLomasSoftId(dbPool = defaultPool) {
    const res = await dbPool.query(`
        SELECT GREATEST(
            COALESCE((SELECT MAX(cliente_id) FROM public.clientes), 0),
            COALESCE((
                SELECT MAX(lomas_soft_id::bigint)
                FROM public.bunker_clientes
                WHERE lomas_soft_id ~ '^[0-9]+$' AND LENGTH(lomas_soft_id) < 10
            ), 0)
        ) AS max_id
    `);
    const maxId = parseInt(res.rows[0]?.max_id || 0, 10);
    return String(maxId + 1).padStart(4, '0');
}

function extraerContactosClienteParaModal(clienteRow) {
    const telefonos = extraerContactosWhatsappAutorizados(clienteRow.whatsapp_facturas).map(c => ({
        numero: c.telefono_canonico,
        nombre: c.nombre || clienteRow.cliente_nombre || '',
        cargo: c.cargo || '',
        mascara: c.mascara
    }));
    const emails = [];
    const seenMail = new Set();
    const agregarMail = (email, nombre = '', cargo = '') => {
        const clean = sanitizarEmailReal(email);
        if (!clean || seenMail.has(clean)) return;
        seenMail.add(clean);
        emails.push({ email: clean, nombre: String(nombre || '').trim(), cargo: String(cargo || '').trim() });
    };
    agregarMail(clienteRow.email_portal, clienteRow.email_portal_nombre, 'Portal B2B');
    const listaMail = parsearListaJsonContactos(clienteRow.email_facturas, 'email');
    for (const m of listaMail) {
        if (m && m.email) agregarMail(m.email, m.nombre, m.cargo);
    }
    return { telefonos, emails };
}

/**
 * Aprobación en 1 clic desde /pages/prospectos.html.
 * Crea bunker_clientes + espejo public.clientes (lomas_soft_id), asigna lista de precios,
 * prepara whatsapp_facturas para login OTP, marca el prospecto como CONVERTIDO y devuelve
 * contactos + plantilla para el Modal Omnicanal Previo (NO envía mensajes al cliente automáticamente).
 */
async function aprobarYHabilitarPortalProspecto({
    dbPool = defaultPool,
    prospectoId,
    listaPrecioId = null,
    usuarioAprobador = 'sistema'
}) {
    await asegurarEsquemaSolicitudesAltaB2B(dbPool);

    const idNum = parseInt(prospectoId, 10);
    if (!Number.isFinite(idNum) || idNum <= 0) {
        throw crearHttpError(400, 'ID de prospecto inválido.');
    }

    const resProsp = await dbPool.query(
        `SELECT * FROM public.bunker_prospectos WHERE id = $1 AND activo = TRUE LIMIT 1`,
        [idNum]
    );
    if (resProsp.rowCount === 0) {
        throw crearHttpError(404, 'Prospecto no encontrado.');
    }
    const prospecto = resProsp.rows[0];
    if (prospecto.estado === 'CONVERTIDO' && prospecto.convertido_cliente_id) {
        throw crearHttpError(409, 'Este prospecto ya fue aprobado y convertido a cliente.');
    }

    const targetListaId = parseInt(listaPrecioId || prospecto.lista_precios_sugerida_id || LISTA_PRECIOS_DEFAULT_ID, 10);
    const resLista = await dbPool.query(
        `SELECT id, nombre, activa FROM public.bunker_listas_precios WHERE id = $1 LIMIT 1`,
        [targetListaId]
    );
    if (resLista.rowCount === 0) {
        throw crearHttpError(400, `La lista de precios #${targetListaId} no existe.`);
    }
    const listaNombre = resLista.rows[0].nombre;

    // Verificar duplicado por CUIT o DNI en bunker_clientes
    const cuitDigits = String(prospecto.cuit_cuil || '').replace(/\D/g, '');
    const dniDigitsRaw = String(prospecto.dni || '').replace(/\D/g, '');
    const dniDigits = /^\d{7,8}$/.test(dniDigitsRaw) && !/^0+$/.test(dniDigitsRaw) ? dniDigitsRaw : '';

    if (cuitDigits.length === 11) {
        const resDup = await dbPool.query(
            `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social
             FROM public.bunker_clientes
             WHERE UPPER(COALESCE(codigo_bunker_cliente, '')) NOT LIKE 'CB-NODO-%'
               AND REGEXP_REPLACE(COALESCE(cuit_cuil, ''), '[^0-9]', '', 'g') = $1
             LIMIT 1`,
            [cuitDigits]
        );
        if (resDup.rowCount > 0) {
            const dup = resDup.rows[0];
            throw crearHttpError(
                409,
                `Ya existe el cliente ${dup.codigo_bunker_cliente} (${dup.razon_social || dup.cliente_nombre}) con el mismo CUIT. Podés vincular el prospecto desde su ficha sin duplicarlo.`
            );
        }
    } else if (dniDigits) {
        const resDupDni = await dbPool.query(
            `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social
             FROM public.bunker_clientes
             WHERE UPPER(COALESCE(codigo_bunker_cliente, '')) NOT LIKE 'CB-NODO-%'
               AND REGEXP_REPLACE(COALESCE(dni, ''), '[^0-9]', '', 'g') = $1
             LIMIT 1`,
            [dniDigits]
        );
        if (resDupDni.rowCount > 0) {
            const dup = resDupDni.rows[0];
            throw crearHttpError(
                409,
                `Ya existe el cliente ${dup.codigo_bunker_cliente} (${dup.razon_social || dup.cliente_nombre}) con el mismo DNI. Podés vincular el prospecto desde su ficha sin duplicarlo.`
            );
        }
    }

    const telCanon = normalizarTelefonoCanonicoAR(prospecto.telefono_whatsapp || '');
    const emailClean = sanitizarEmailReal(prospecto.email || '');
    const contactoNombre = String(prospecto.contacto_nombre || prospecto.nombre_fantasia || 'Contacto Portal').trim();

    const whatsappJson = telCanon ? JSON.stringify([{
        id: `wp_${crypto.createHash('sha256').update(telCanon).digest('hex').slice(0, 10)}`,
        numero: telCanon,
        nombre: contactoNombre,
        cargo: 'Titular / Portal B2B',
        default: true,
        default_factura: true,
        default_nc: true,
        default_recibo: true,
        default_efectivo: true,
        default_resumen: true,
        default_informe_precios: true,
        default_presupuesto: true,
        default_difusion: true,
        enviar_alerta: true,
        silenciado_global: false
    }]) : null;

    const emailJson = emailClean ? JSON.stringify([{
        email: emailClean,
        nombre: contactoNombre,
        cargo: 'Titular / Portal B2B',
        default_factura: true,
        default_resumen: true,
        default_informe_precios: true
    }]) : null;

    const lomasSoftId = await calcularSiguienteLomasSoftId(dbPool);
    const codigoBunker = await ClientesBunkerModel.generarSiguienteCodigo();

    const nuevoCliente = await ClientesBunkerModel.crear({
        codigo_bunker_cliente: codigoBunker,
        cliente_nombre: String(prospecto.nombre_fantasia || prospecto.razon_social || codigoBunker).trim(),
        razon_social: String(prospecto.razon_social || prospecto.nombre_fantasia || codigoBunker).trim(),
        lomas_soft_id: lomasSoftId,
        cuit_cuil: cuitDigits.length === 11 ? cuitDigits : null,
        dni: dniDigits || null,
        condicion_iva: String(prospecto.condicion_iva || (cuitDigits.length === 11 ? 'Responsable Inscripto' : 'Consumidor Final')).trim(),
        domicilio_fiscal: prospecto.direccion || null,
        whatsapp_facturas: whatsappJson,
        email_facturas: emailJson,
        canal_envio_preferido: whatsappJson ? 'whatsapp' : (emailJson ? 'email' : 'whatsapp'),
        email_portal: emailClean || null,
        email_portal_nombre: contactoNombre || null,
        email_portal_cargo: 'Titular / Portal B2B',
        preferencia_facturacion: 'PREGUNTAR',
        ver_stock: false
    });

    // Asignar lista de precios elegida en bunker_cliente_listas_precios
    await dbPool.query(
        `INSERT INTO public.bunker_cliente_listas_precios (bunker_cliente_id, bunker_lista_precio_id)
         SELECT $1, $2
         WHERE NOT EXISTS (
             SELECT 1 FROM public.bunker_cliente_listas_precios
             WHERE bunker_cliente_id = $1 AND bunker_lista_precio_id = $2
         )`,
        [nuevoCliente.id, targetListaId]
    );

    // Crear automáticamente el Punto de Entrega en clientes_domicilios si el prospecto marcó mapa, dirección u horario
    let domicilioCreadoId = null;
    try {
        const latNum = sanitizarCoordAr(prospecto.latitud, -56, -21);
        const lngNum = sanitizarCoordAr(prospecto.longitud, -76, -53);
        const hasCoords = latNum !== null && lngNum !== null;
        const dirBase = String(prospecto.direccion || '').trim();
        const entreStr = String(prospecto.entre_calles || '').trim();
        const horDesde = sanitizarHoraRecepcionAlta(prospecto.horario_recepcion_desde);
        const horHasta = sanitizarHoraRecepcionAlta(prospecto.horario_recepcion_hasta);
        if (hasCoords || dirBase || horDesde || horHasta) {
            const DomiciliosModel = require('../models/domiciliosModel');
            let dirFinalDom = dirBase || (hasCoords ? `Punto mapa (${latNum.toFixed(5)}, ${lngNum.toFixed(5)})` : String(prospecto.localidad || 'Local Comercial').trim());
            if (entreStr && dirBase && !dirFinalDom.toLowerCase().includes(entreStr.toLowerCase())) {
                dirFinalDom = `${dirFinalDom} e/ ${entreStr}`;
            }
            const domCreado = await DomiciliosModel.crear({
                id_cliente: lomasSoftId,
                bunker_cliente_id: nuevoCliente.id,
                alias: String(prospecto.nombre_fantasia || 'Local Comercial').slice(0, 80),
                tipo_lugar: 'COMERCIO',
                direccion: dirFinalDom.slice(0, 250),
                localidad: String(prospecto.localidad || 'La Plata').trim(),
                provincia: 'Buenos Aires',
                latitud: hasCoords ? latNum : null,
                longitud: hasCoords ? lngNum : null,
                coordenadas_validadas: hasCoords,
                es_predeterminado: true,
                telefono_contacto: telCanon || null,
                instrucciones_entrega: prospecto.instrucciones_entrega || null,
                horario_atencion_desde: horDesde,
                horario_atencion_hasta: horHasta,
                origen_carga: 'PORTAL_B2B_ALTA',
                verificado_por_cliente: hasCoords,
                fecha_verificacion_cliente: hasCoords ? new Date() : null
            });
            domicilioCreadoId = domCreado?.id || null;
        }
    } catch (domErr) {
        console.warn('[B2B-ALTA] Aviso creando domicilio automático desde prospecto:', domErr.message);
    }

    // Auto-vincular hilo previo de CRM WhatsApp si existe para el mismo teléfono
    if (telCanon && telCanon.length >= 10) {
        try {
            const ult10 = telCanon.slice(-10);
            await dbPool.query(
                `UPDATE public.crm_whatsapp_chats
                 SET bunker_cliente_id = $1,
                     codigo_bunker_cliente = $2,
                     cliente_nombre = $3,
                     es_cliente_bunker = TRUE,
                     categoria_contacto = 'CLIENTE_B2B',
                     updated_at = CURRENT_TIMESTAMP
                 WHERE bunker_cliente_id IS NULL
                   AND (
                       RIGHT(REGEXP_REPLACE(COALESCE(telefono_normalizado, ''), '[^0-9]', '', 'g'), 10) = $4
                       OR RIGHT(REGEXP_REPLACE(COALESCE(ultimos_digitos, ''), '[^0-9]', '', 'g'), 10) = $4
                   )`,
                [nuevoCliente.id, nuevoCliente.codigo_bunker_cliente, nuevoCliente.cliente_nombre, ult10]
            );
        } catch (crmErr) {
            console.warn('[B2B-ALTA] Aviso vinculando hilo CRM WhatsApp:', crmErr.message);
        }
    }

    // Sincronizar permisos de contacto
    try {
        await sincronizarEstadoContactosCliente(dbPool, nuevoCliente);
    } catch (permErr) {
        console.warn('[B2B-ALTA] Aviso sincronizando permisos de contacto:', permErr.message);
    }

    // Marcar prospecto como CONVERTIDO
    const notaAprob = `[Aprobado Portal B2B por ${usuarioAprobador} -> ${nuevoCliente.codigo_bunker_cliente} / Lista ${targetListaId} (${listaNombre})${domicilioCreadoId ? ` / Domicilio #${domicilioCreadoId}` : ''}]`;
    const notasFinal = [String(prospecto.notas || '').trim(), notaAprob].filter(Boolean).join('\n');

    const resProspUpd = await dbPool.query(
        `UPDATE public.bunker_prospectos
         SET estado = 'CONVERTIDO',
             convertido_cliente_id = $1,
             cliente_activo_id = $1,
             cliente_domicilio_id = COALESCE($5, cliente_domicilio_id),
             convertido_at = CURRENT_TIMESTAMP,
             lista_precios_sugerida_id = $2,
             notas = $3,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $4
         RETURNING *`,
        [nuevoCliente.id, targetListaId, notasFinal, idNum, domicilioCreadoId]
    );

    // Retro-vincular órdenes huérfanas de Pool Mayorista si el prospecto tenía reservas previas
    try {
        const PoolOla1 = require('./poolOla1Service');
        await PoolOla1.vincularOrdenesPoolDeProspectoACliente(dbPool, {
            prospectoId: idNum,
            cuit: cuitDigits,
            bunkerClienteId: nuevoCliente.id,
            usuarioNombre: usuarioAprobador
        });
    } catch (poolVincErr) {
        console.warn('[B2B-ALTA] Aviso retro-vinculando órdenes Pool:', poolVincErr.message);
    }

    // En Producción, sincronizar Supabase en background (NO en Laboratorio)
    if (!esEntornoLaboratorioRuntime()) {
        sincronizarListasClienteEnNube(nuevoCliente.codigo_bunker_cliente, dbPool).catch(() => {});
        sincronizarTodoElDirectorioB2B().catch(() => {});
    }

    const portalUrl = getPortalB2BUrl();
    const contactosDisponibles = extraerContactosClienteParaModal(nuevoCliente);

    // Plantilla de bienvenida para el Modal Omnicanal (SIN exponer nombres internos de lista)
    const docAccesoLabel = cuitDigits.length === 11 ? 'CUIT' : (dniDigits ? 'DNI' : 'código de cliente');
    const plantillaBienvenida = {
        asunto: `Tu acceso mayorista al Portal B2B de LAMDA ya está habilitado`,
        mensaje_texto: [
            `Hola ${contactoNombre}, ¡bienvenido/a a LAMDA!`,
            ``,
            `Ya habilitamos tu cuenta mayorista para *${nuevoCliente.cliente_nombre}* (Código de cliente: *${nuevoCliente.codigo_bunker_cliente}*).`,
            ``,
            `Para ingresar a ver el catálogo, precios actualizados y armar tus pedidos:`,
            `1. Entrá a ${portalUrl}`,
            `2. Ingresá tu número de WhatsApp o tu ${docAccesoLabel}`,
            `3. Vas a recibir un código directo en tu celular para entrar sin contraseña.`,
            ``,
            `Cualquier consulta, respondemos por este mismo medio.`,
            `Equipo LAMDA · La Plata`
        ].join('\n')
    };

    return {
        success: true,
        cliente: {
            id: nuevoCliente.id,
            codigo_bunker_cliente: nuevoCliente.codigo_bunker_cliente,
            lomas_soft_id: nuevoCliente.lomas_soft_id,
            cliente_nombre: nuevoCliente.cliente_nombre,
            razon_social: nuevoCliente.razon_social,
            cuit_cuil: nuevoCliente.cuit_cuil,
            dni: nuevoCliente.dni || null,
            condicion_iva: nuevoCliente.condicion_iva,
            lista_precio_id: targetListaId,
            lista_precio_nombre: listaNombre,
            domicilio_creado_id: domicilioCreadoId
        },
        domicilio_creado_id: domicilioCreadoId,
        prospecto: resProspUpd.rows[0],
        contactos_disponibles: contactosDisponibles,
        plantilla_bienvenida: plantillaBienvenida
    };
}

function textoPlanoAHtmlBasico(texto) {
    const escaped = String(texto || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    const withBold = escaped.replace(/\*([^*\n]+)\*/g, '<strong>$1</strong>');
    const withLinks = withBold.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#0f766e;">$1</a>');
    return `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.55;color:#0f172a;white-space:normal;">${withLinks.replace(/\n/g, '<br>')}</div>`;
}

/**
 * Despacho omnicanal (WhatsApp :3004 y/o Email SMTP) desde el Modal Omnicanal Previo Obligatorio.
 * Ambos canales respetan los blindajes de Modo Laboratorio.
 */
async function enviarBienvenidaOmnicanal({
    dbPool = defaultPool,
    prospectoId,
    canales = {},
    telefonos = [],
    emails = [],
    asunto = '',
    mensajeTexto = ''
}) {
    const idNum = parseInt(prospectoId, 10);
    if (!Number.isFinite(idNum) || idNum <= 0) {
        throw crearHttpError(400, 'ID de prospecto inválido.');
    }
    const mensajeLimpio = String(mensajeTexto || '').trim();
    if (!mensajeLimpio) {
        throw crearHttpError(400, 'El cuerpo del mensaje es obligatorio.');
    }

    const usarWa = Boolean(canales.whatsapp);
    const usarEmail = Boolean(canales.email);
    if (!usarWa && !usarEmail) {
        throw crearHttpError(400, 'Seleccioná al menos un canal de envío (WhatsApp o Email).');
    }

    const resProsp = await dbPool.query(
        `SELECT p.id, p.codigo_prospecto, p.nombre_fantasia, p.convertido_cliente_id
         FROM public.bunker_prospectos p
         WHERE p.id = $1 AND p.activo = TRUE
         LIMIT 1`,
        [idNum]
    );
    if (resProsp.rowCount === 0) {
        throw crearHttpError(404, 'Prospecto no encontrado.');
    }

    const resultados = {
        whatsapp: { solicitado: usarWa, ok: false, simulated: false, envios: [] },
        email: { solicitado: usarEmail, ok: false, simulated: false, envios: [] }
    };

    if (usarWa) {
        const telsUnicos = Array.from(new Set(
            (Array.isArray(telefonos) ? telefonos : [telefonos])
                .map(normalizarTelefonoCanonicoAR)
                .filter(Boolean)
        ));
        if (telsUnicos.length === 0) {
            throw crearHttpError(400, 'Seleccioná o ingresá al menos un teléfono válido para WhatsApp.');
        }
        let algunoOk = false;
        let algunoSim = false;
        for (const tel of telsUnicos) {
            try {
                const r = await despacharMensajeWhatsappSeguro({
                    telefonoCanonico: tel,
                    mensajeTexto: mensajeLimpio
                });
                resultados.whatsapp.envios.push({ destino: tel, ok: Boolean(r.ok), simulated: Boolean(r.simulated) });
                if (r.ok) algunoOk = true;
                if (r.simulated) algunoSim = true;
            } catch (e) {
                resultados.whatsapp.envios.push({ destino: tel, ok: false, error: e.message });
            }
        }
        resultados.whatsapp.ok = algunoOk;
        resultados.whatsapp.simulated = algunoSim;
    }

    if (usarEmail) {
        const mailsUnicos = Array.from(new Set(
            (Array.isArray(emails) ? emails : [emails])
                .map(sanitizarEmailReal)
                .filter(Boolean)
        ));
        if (mailsUnicos.length === 0) {
            throw crearHttpError(400, 'Seleccioná o ingresá al menos un correo electrónico válido.');
        }
        const asuntoFinal = String(asunto || 'Tu acceso mayorista al Portal B2B de LAMDA').trim();
        try {
            const { enviarEmail } = require('../../facturacion/services/emailService');
            const mailRes = await enviarEmail({
                to: mailsUnicos.join(', '),
                subject: asuntoFinal,
                htmlBody: textoPlanoAHtmlBasico(mensajeLimpio),
                fromName: 'LAMDA · Acceso Portal B2B'
            });
            resultados.email.ok = Boolean(mailRes && mailRes.success);
            resultados.email.simulated = Boolean(mailRes && mailRes.simulated);
            resultados.email.envios = mailsUnicos.map(m => ({
                destino: m,
                ok: Boolean(mailRes && mailRes.success),
                simulated: Boolean(mailRes && mailRes.simulated)
            }));
        } catch (e) {
            resultados.email.ok = false;
            resultados.email.error = e.message;
            resultados.email.envios = mailsUnicos.map(m => ({ destino: m, ok: false, error: e.message }));
        }
    }

    const okGeneral = (!usarWa || resultados.whatsapp.ok) && (!usarEmail || resultados.email.ok);
    return {
        success: okGeneral,
        simulated: Boolean(resultados.whatsapp.simulated || resultados.email.simulated),
        resultados
    };
}

module.exports = {
    LISTA_PRECIOS_DEFAULT_ID,
    WHATSAPP_OPERATIVO_INTERNO,
    TIPOS_NEGOCIO_VALIDOS,
    asegurarEsquemaSolicitudesAltaB2B,
    validarCuitArgentino,
    validarDocumentoFiscalAlta,
    normalizarTipoNegocio,
    clasificarIdentificadorLogin,
    consultarCuitParaAltaB2B,
    registrarIntentoLoginNoCliente,
    recibirSolicitudAltaProspecto,
    aprobarYHabilitarPortalProspecto,
    enviarBienvenidaOmnicanal,
    calcularSiguienteLomasSoftId,
    _resetRateLimitParaTests
};
