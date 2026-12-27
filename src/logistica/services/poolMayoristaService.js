'use strict';

/**
 * Servicio Central del Módulo "Pool Mayorista B2B" (Multi-Actor).
 * Fuente de verdad única en PostgreSQL LAMDA (:3005).
 */

const crypto = require('crypto');
const { pool, ejecutarTransaccion } = require('../config/database');
const { normalizarTelefonoCanonicoAR } = require('./portalB2BAccesoService');
const {
    crearTokenAcceso,
    esModoLaboratorioPool
} = require('./poolAuthService');
const PoolV2 = require('./poolMayoristaV2Service');
const PoolOla1 = require('./poolOla1Service');

const ESTADOS_CAMPANA_ANTES_COBRO = new Set([
    'BORRADOR',
    'EN_CARGA_PRODUCTOR',
    'EN_COTIZACION_FLETE',
    'EN_REVISION_LAMDA',
    'PUBLICADA',
    'CUPO_ALCANZADO_ABIERTA',
    'EN_DECISION_CORTE',
    'CANCELADA_SIN_CUPO',
    'CANCELADA_ADMINISTRATIVA'
]);

const ESTADOS_CAMPANA_COBRO_Y_POSTERIORES = new Set([
    'PUBLICADA_PREVENTA',
    'CUPO_CONFIRMADO_INTEGRANDO_SENAS',
    'DESPACHO_GARANTIZADO_AUTORIZADO',
    'CERRADA_PREVENTA_EN_TRANSITO',
    'EN_TRANSITO',
    'CONFIRMADA_EN_COBRO',
    'LISTA_PARA_DESPACHO',
    'EN_TRANSITO_ORIGEN',
    'EN_DEPOSITO_LAMDA',
    'EN_REPARTO_LOCAL',
    'FINALIZADA_PENDIENTE_LIQUIDACION',
    'CERRADA_LIQUIDADA'
]);

const ESTADOS_ORDEN_INACTIVOS = new Set([
    'CANCELADA_POR_CLIENTE',
    'CANCELADA_POOL_NO_COMPLETADO',
    'CANCELADA_FALTA_DE_PAGO'
]);

function crearErrorHttp(statusCode, message, extra = {}) {
    const err = new Error(message);
    err.statusCode = statusCode;
    Object.assign(err, extra);
    return err;
}

function round2(n) {
    const num = Number(n);
    if (!Number.isFinite(num)) return 0;
    return Math.round((num + Number.EPSILON) * 100) / 100;
}

function slugify(str = '') {
    return String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64) || `pool-${Date.now()}`;
}

function limpiarCuit(cuitRaw = '') {
    return String(cuitRaw || '').replace(/\D/g, '');
}

/**
 * Inserta un registro inmutable en public.pool_eventos_auditoria.
 */
async function registrarEventoAuditoria(db, {
    campanaId = null,
    compulsaId = null,
    ordenId = null,
    envioTroncalId = null,
    actorTipo = 'SISTEMA',
    actorId = null,
    actorNombre = 'Sistema LAMDA',
    tipoEvento,
    entidadAfectada = 'CAMPANA',
    estadoAnterior = null,
    estadoNuevo = null,
    visibleCliente = false,
    tituloVisibleCliente = null,
    payload = {},
    archivoId = null,
    ipOrigen = null,
    userAgent = null
}) {
    const res = await db.query(
        `INSERT INTO public.pool_eventos_auditoria (
            campana_id, compulsa_id, orden_id, envio_troncal_id, actor_tipo, actor_id, actor_nombre,
            tipo_evento, entidad_afectada, estado_anterior, estado_nuevo,
            visible_cliente, titulo_visible_cliente, payload, archivo_id, ip_origen, user_agent
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16,$17)
        RETURNING *`,
        [
            campanaId ? Number(campanaId) : null,
            compulsaId ? Number(compulsaId) : null,
            ordenId ? Number(ordenId) : null,
            envioTroncalId ? Number(envioTroncalId) : null,
            String(actorTipo),
            actorId !== null && actorId !== undefined ? String(actorId) : null,
            String(actorNombre || 'Sistema').slice(0, 140),
            String(tipoEvento),
            String(entidadAfectada),
            estadoAnterior ? String(estadoAnterior) : null,
            estadoNuevo ? String(estadoNuevo) : null,
            Boolean(visibleCliente),
            tituloVisibleCliente ? String(tituloVisibleCliente).slice(0, 180) : null,
            JSON.stringify(payload && typeof payload === 'object' ? payload : {}),
            archivoId ? Number(archivoId) : null,
            ipOrigen ? String(ipOrigen).slice(0, 80) : null,
            userAgent ? String(userAgent).slice(0, 200) : null
        ]
    );
    return res.rows[0];
}

/**
 * Constructor determinístico de Precio Plano puesto en La Plata.
 * El cliente ve: Neto/kg + Neto/caja + IVA explícito y Total Final/caja.
 */
function calcularPrecioPlano({
    precioProductorNetoCaja,
    pesoNetoCajaKg,
    alicuotaIvaProducto = 21,
    fleteTotalNeto = 0,
    cupoMinimoCajas,
    cupoMaximoCajas = null,
    pagadorFlete = 'PRODUCTOR',
    comisionTipo = 'PORCENTAJE',
    comisionValor = 0
}) {
    const baseCaja = Number(precioProductorNetoCaja || 0);
    const pesoKg = Number(pesoNetoCajaKg || 0);
    const cupoMin = parseInt(cupoMinimoCajas, 10) || 0;
    const cupoMax = cupoMaximoCajas ? parseInt(cupoMaximoCajas, 10) : null;
    const ivaPct = Number(alicuotaIvaProducto);
    const fleteNeto = Number(fleteTotalNeto || 0);
    const comVal = Number(comisionValor || 0);

    if (baseCaja <= 0) throw crearErrorHttp(400, 'El precio neto salida de planta debe ser mayor a 0.');
    if (pesoKg <= 0) throw crearErrorHttp(400, 'El peso neto por caja debe ser mayor a 0.');
    if (cupoMin <= 0) throw crearErrorHttp(400, 'El cupo mínimo de cajas debe ser mayor a 0.');
    if (![0, 10.5, 21].includes(ivaPct)) throw crearErrorHttp(400, 'La alícuota de IVA debe ser 0%, 10,5% o 21%.');
    if (fleteNeto < 0 || comVal < 0) throw crearErrorHttp(400, 'Flete y comisión no pueden ser negativos.');

    const fleteProrrateadoCaja = round2(fleteNeto / cupoMin);

    let comisionNetaCaja = 0;
    if (comisionTipo === 'PORCENTAJE') {
        comisionNetaCaja = round2((baseCaja * comVal) / 100);
    } else if (comisionTipo === 'MONTO_POR_CAJA') {
        comisionNetaCaja = round2(comVal);
    } else if (comisionTipo === 'MONTO_POR_KG') {
        comisionNetaCaja = round2(comVal * pesoKg);
    } else {
        throw crearErrorHttp(400, `Tipo de comisión inválido: ${comisionTipo}`);
    }

    const precioPlanoNetoCaja = round2(baseCaja + fleteProrrateadoCaja + comisionNetaCaja);
    const precioPlanoNetoKg = round2(precioPlanoNetoCaja / pesoKg);
    const precioPlanoFinalCaja = round2(precioPlanoNetoCaja * (1 + ivaPct / 100));
    const precioPlanoFinalKg = round2(precioPlanoFinalCaja / pesoKg);
    const ivaMontoCaja = round2(precioPlanoFinalCaja - precioPlanoNetoCaja);

    return {
        pagador_flete: pagadorFlete === 'LAMDA_CON_RECUPERO' ? 'LAMDA_CON_RECUPERO' : 'PRODUCTOR',
        precio_productor_neto_caja: round2(baseCaja),
        precio_productor_neto_kg: round2(baseCaja / pesoKg),
        alicuota_iva_producto: ivaPct,
        flete_total_neto: round2(fleteNeto),
        flete_prorrateado_por_caja: fleteProrrateadoCaja,
        comision_tipo: comisionTipo,
        comision_valor: comVal,
        comision_neta_por_caja: comisionNetaCaja,
        precio_plano_neto_caja: precioPlanoNetoCaja,
        precio_plano_neto_kg: precioPlanoNetoKg,
        iva_monto_caja: ivaMontoCaja,
        precio_plano_final_caja: precioPlanoFinalCaja,
        precio_plano_final_kg: precioPlanoFinalKg,
        proyeccion_cupo_minimo: {
            cajas: cupoMin,
            kilos: round2(cupoMin * pesoKg),
            recaudado_bruto_pool: round2(cupoMin * precioPlanoFinalCaja),
            comision_neta_lamda_total: round2(cupoMin * comisionNetaCaja),
            flete_recaudado_neto: round2(cupoMin * fleteProrrateadoCaja),
            diferencia_flete_neta: round2((cupoMin * fleteProrrateadoCaja) - fleteNeto)
        },
        proyeccion_cupo_maximo: cupoMax ? {
            cajas: cupoMax,
            kilos: round2(cupoMax * pesoKg),
            recaudado_bruto_pool: round2(cupoMax * precioPlanoFinalCaja),
            comision_neta_lamda_total: round2(cupoMax * comisionNetaCaja),
            flete_recaudado_neto: round2(cupoMax * fleteProrrateadoCaja),
            diferencia_flete_neta: round2((cupoMax * fleteProrrateadoCaja) - fleteNeto)
        } : null
    };
}

/**
 * Evalúa vencimiento de fecha de corte on-read / before-write para mantener determinismo.
 */
async function evaluarVencimientoCorteSiAplica(db, campanaId) {
    const res = await db.query(
        `SELECT id, estado, cupo_minimo_cajas, cajas_reservadas_activas, fecha_corte_efectiva
         FROM public.pool_campanas
         WHERE id = $1
         LIMIT 1`,
        [Number(campanaId)]
    );
    if (res.rowCount === 0) return null;
    const c = res.rows[0];
    if (!c.fecha_corte_efectiva) return c;
    const vencida = new Date(c.fecha_corte_efectiva).getTime() <= Date.now();
    if (!vencida) return c;

    if (c.estado === 'PUBLICADA' && Number(c.cajas_reservadas_activas) < Number(c.cupo_minimo_cajas)) {
        const upd = await db.query(
            `UPDATE public.pool_campanas
             SET estado = 'EN_DECISION_CORTE', updated_at = NOW()
             WHERE id = $1 AND estado = 'PUBLICADA'
             RETURNING *`,
            [c.id]
        );
        if (upd.rowCount > 0) {
            await registrarEventoAuditoria(db, {
                campanaId: c.id,
                actorTipo: 'SISTEMA',
                actorNombre: 'Motor de Corte Pool',
                tipoEvento: 'CORTE_VENCIDO_SIN_CUPO',
                entidadAfectada: 'CAMPANA',
                estadoAnterior: 'PUBLICADA',
                estadoNuevo: 'EN_DECISION_CORTE',
                payload: {
                    cajas_reservadas: c.cajas_reservadas_activas,
                    cupo_minimo: c.cupo_minimo_cajas
                }
            });
            return upd.rows[0];
        }
    }
    return c;
}

const REGEX_CODIGO_PRUEBA_AUTO = /^(P-OLA2-|PROD-V2TEST-|PROD-O3-|PROD-ESP-|PROD-OLA1TEST|PROD-OLA4-|TEST-)/i;

async function listarProductores(db, { incluirPruebas = false } = {}) {
    const res = await db.query(
        `SELECT * FROM public.pool_productores
         WHERE activo = TRUE
           AND ($1::boolean = TRUE OR (
               COALESCE(es_prueba_automatizada, FALSE) = FALSE
               AND UPPER(COALESCE(codigo, '')) !~ '^(P-OLA2-|PROD-V2TEST-|PROD-O3-|PROD-ESP-|PROD-OLA1TEST|PROD-OLA4-|TEST-)'
           ))
         ORDER BY id DESC`,
        [Boolean(incluirPruebas)]
    );
    return res.rows;
}

async function crearProductor(db, data = {}) {
    const cuit = limpiarCuit(data.cuit);
    if (cuit.length !== 11) throw crearErrorHttp(400, 'CUIT de productor inválido (debe tener 11 dígitos).');
    if (!String(data.razon_social || '').trim() || !String(data.nombre_marca || '').trim()) {
        throw crearErrorHttp(400, 'Razón social y nombre de marca son obligatorios.');
    }
    const codigo = String(data.codigo || `PROD-${cuit.slice(-4)}`).trim().toUpperCase();
    const esPruebaAuto = Boolean(
        data.es_prueba_automatizada === true
        || REGEX_CODIGO_PRUEBA_AUTO.test(codigo)
        || /^Test Ola/i.test(String(data.nombre_marca || ''))
    );
    const res = await db.query(
        `INSERT INTO public.pool_productores (
            codigo, razon_social, nombre_marca, cuit, condicion_iva, provincia, localidad,
            direccion_planta, contacto_nombre, telefono_whatsapp, email,
            banco_nombre, cbu, alias_bancario, titular_cuenta, bunker_cliente_facturacion_id,
            es_prueba_automatizada, planta_lat, planta_lng, planta_referencia_acceso, planta_horario_retiro_default
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
        ON CONFLICT (cuit) DO UPDATE SET
            razon_social = EXCLUDED.razon_social,
            nombre_marca = EXCLUDED.nombre_marca,
            condicion_iva = EXCLUDED.condicion_iva,
            provincia = EXCLUDED.provincia,
            localidad = EXCLUDED.localidad,
            direccion_planta = EXCLUDED.direccion_planta,
            contacto_nombre = EXCLUDED.contacto_nombre,
            telefono_whatsapp = EXCLUDED.telefono_whatsapp,
            email = EXCLUDED.email,
            banco_nombre = COALESCE(NULLIF(EXCLUDED.banco_nombre, ''), pool_productores.banco_nombre),
            cbu = COALESCE(NULLIF(EXCLUDED.cbu, ''), pool_productores.cbu),
            alias_bancario = COALESCE(NULLIF(EXCLUDED.alias_bancario, ''), pool_productores.alias_bancario),
            titular_cuenta = COALESCE(NULLIF(EXCLUDED.titular_cuenta, ''), pool_productores.titular_cuenta),
            es_prueba_automatizada = EXCLUDED.es_prueba_automatizada,
            planta_lat = COALESCE(EXCLUDED.planta_lat, pool_productores.planta_lat),
            planta_lng = COALESCE(EXCLUDED.planta_lng, pool_productores.planta_lng),
            planta_referencia_acceso = COALESCE(NULLIF(EXCLUDED.planta_referencia_acceso, ''), pool_productores.planta_referencia_acceso),
            planta_horario_retiro_default = COALESCE(NULLIF(EXCLUDED.planta_horario_retiro_default, ''), pool_productores.planta_horario_retiro_default),
            updated_at = NOW()
        RETURNING *`,
        [
            codigo,
            String(data.razon_social).trim(),
            String(data.nombre_marca).trim(),
            cuit,
            String(data.condicion_iva || 'Responsable Inscripto').trim(),
            data.provincia ? String(data.provincia).trim() : null,
            data.localidad ? String(data.localidad).trim() : null,
            data.direccion_planta ? String(data.direccion_planta).trim() : null,
            data.contacto_nombre ? String(data.contacto_nombre).trim() : null,
            data.telefono_whatsapp ? normalizarTelefonoCanonicoAR(data.telefono_whatsapp) || String(data.telefono_whatsapp).trim() : null,
            data.email ? String(data.email).trim().toLowerCase() : null,
            data.banco_nombre ? String(data.banco_nombre).trim() : null,
            data.cbu ? String(data.cbu).replace(/\s+/g, '') : null,
            data.alias_bancario ? String(data.alias_bancario).trim() : null,
            data.titular_cuenta ? String(data.titular_cuenta).trim() : null,
            data.bunker_cliente_facturacion_id ? Number(data.bunker_cliente_facturacion_id) : null,
            esPruebaAuto,
            data.planta_lat !== undefined && data.planta_lat !== null && data.planta_lat !== '' ? Number(data.planta_lat) : null,
            data.planta_lng !== undefined && data.planta_lng !== null && data.planta_lng !== '' ? Number(data.planta_lng) : null,
            data.planta_referencia_acceso ? String(data.planta_referencia_acceso).trim() : null,
            data.planta_horario_retiro_default ? String(data.planta_horario_retiro_default).trim() : 'Lunes a Viernes de 08:00 a 16:00 hs'
        ]
    );
    return res.rows[0];
}

async function listarTransportistas(db, { incluirPruebas = false } = {}) {
    const wherePrueba = incluirPruebas ? '' : 'AND COALESCE(es_prueba_automatizada, FALSE) = FALSE';
    const res = await db.query(
        `SELECT * FROM public.pool_transportistas
         WHERE activo = TRUE ${wherePrueba}
         ORDER BY tiene_aporte_pendiente DESC,
                  CASE rol_ruta
                      WHEN 'DIRECTO_A_LA_PLATA' THEN 1
                      WHEN 'MULTIRUTA_NACIONAL' THEN 2
                      WHEN 'TRONCAL_HASTA_CABECERA_CABA' THEN 3
                      WHEN 'ULTIMA_MILLA_CABA_LP' THEN 4
                      ELSE 5
                  END ASC,
                  nombre_comercial ASC`
    );
    const PoolCompulsa = require('./poolCompulsaTransporteService');
    const confMap = await PoolCompulsa.calcularConfiabilidadTransportistasMap(db, res.rows.map(r => r.id)).catch(() => new Map());
    return res.rows.map(r => ({
        ...r,
        confiabilidad: confMap.get(Number(r.id)) || null
    }));
}

async function crearTransportista(db, data = {}) {
    if (!String(data.nombre_comercial || data.razon_social || '').trim()) {
        throw crearErrorHttp(400, 'El nombre del transporte es obligatorio.');
    }
    const PoolRadar = require('./poolRadarTransportesService');
    const nombreCom = String(data.nombre_comercial || data.razon_social).trim();
    const razon = String(data.razon_social || nombreCom).trim();
    const esPruebaAuto = Boolean(data.es_prueba_automatizada);
    const root = PoolRadar.normalizarRaizNombreTransporte(nombreCom);

    if (!esPruebaAuto && !data.permitir_duplicado) {
        const dup = await PoolRadar.buscarTransporteExistentePorNombre(db, nombreCom);
        if (dup) {
            const telIn = data.telefono_whatsapp ? normalizarTelefonoCanonicoAR(data.telefono_whatsapp) || String(data.telefono_whatsapp).trim() : null;
            const emailIn = data.email ? String(data.email).trim().toLowerCase() : null;
            const upd = await db.query(
                `UPDATE public.pool_transportistas
                 SET telefono_whatsapp = COALESCE(NULLIF(telefono_whatsapp,''), $2),
                     email = COALESCE(NULLIF(email,''), $3),
                     zonas_cobertura = COALESCE(NULLIF(zonas_cobertura,''), $4),
                     telefono_fijo_comercial = COALESCE(NULLIF(telefono_fijo_comercial,''), $5),
                     sitio_web = COALESCE(NULLIF(sitio_web,''), $6),
                     deposito_origen_direccion = COALESCE(NULLIF(deposito_origen_direccion,''), $7),
                     updated_at = NOW()
                 WHERE id = $1 RETURNING *`,
                [
                    dup.id,
                    telIn,
                    emailIn,
                    data.zonas_cobertura ? String(data.zonas_cobertura).trim() : null,
                    data.telefono_fijo_comercial ? String(data.telefono_fijo_comercial).trim() : null,
                    data.sitio_web ? String(data.sitio_web).trim() : null,
                    data.deposito_origen_direccion ? String(data.deposito_origen_direccion).trim() : null
                ]
            );
            return upd.rows[0];
        }
    }

    const rolRuta = PoolRadar.ROLES_RUTA_VALIDOS.has(String(data.rol_ruta || '').toUpperCase())
        ? String(data.rol_ruta).toUpperCase()
        : 'POR_CONFIRMAR';
    const origenDato = PoolRadar.ORIGENES_DATO_VALIDOS.has(String(data.origen_dato || '').toUpperCase())
        ? String(data.origen_dato).toUpperCase()
        : 'MANUAL_LAMDA';
    const provs = Array.isArray(data.provincias_origen) ? data.provincias_origen : [];
    const locs = Array.isArray(data.localidades_origen) ? data.localidades_origen : [];
    const corr = data.corredor_codigo
        ? String(data.corredor_codigo).trim().toUpperCase()
        : PoolRadar.inferirCorredorCodigo(provs[0] || '', locs[0] || data.zonas_cobertura || '');

    const res = await db.query(
        `INSERT INTO public.pool_transportistas (
            razon_social, nombre_comercial, nombre_normalizado, cuit, contacto_nombre,
            telefono_whatsapp, telefono_fijo_comercial, email, sitio_web, fuente_publica_url,
            zonas_cobertura, corredor_codigo, provincias_origen, localidades_origen, rol_ruta,
            deposito_origen_direccion, horario_publico, frecuencia_habitual_texto,
            opera_retiro_planta_origen, opera_cabecera_intermedia, direccion_cabecera_intermedia,
            llega_puerta_la_plata, origen_dato, es_prueba_automatizada
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
        RETURNING *`,
        [
            razon,
            nombreCom,
            root,
            data.cuit ? limpiarCuit(data.cuit) : null,
            data.contacto_nombre ? String(data.contacto_nombre).trim() : null,
            data.telefono_whatsapp ? normalizarTelefonoCanonicoAR(data.telefono_whatsapp) || String(data.telefono_whatsapp).trim() : null,
            data.telefono_fijo_comercial ? String(data.telefono_fijo_comercial).trim() : null,
            data.email ? String(data.email).trim().toLowerCase() : null,
            data.sitio_web ? String(data.sitio_web).trim() : null,
            data.fuente_publica_url ? String(data.fuente_publica_url).trim() : (data.sitio_web ? String(data.sitio_web).trim() : null),
            data.zonas_cobertura ? String(data.zonas_cobertura).trim() : null,
            corr,
            JSON.stringify(provs),
            JSON.stringify(locs),
            rolRuta,
            data.deposito_origen_direccion ? String(data.deposito_origen_direccion).trim() : null,
            data.horario_publico ? String(data.horario_publico).trim() : null,
            data.frecuencia_habitual_texto ? String(data.frecuencia_habitual_texto).trim() : null,
            data.opera_retiro_planta_origen !== false,
            Boolean(data.opera_cabecera_intermedia || data.direccion_cabecera_intermedia),
            data.direccion_cabecera_intermedia ? String(data.direccion_cabecera_intermedia).trim() : null,
            Boolean(data.llega_puerta_la_plata),
            origenDato,
            esPruebaAuto
        ]
    );
    return res.rows[0];
}

async function crearCampana(db, data = {}, usuario = {}) {
    if (!data.productor_id) throw crearErrorHttp(400, 'productor_id es requerido.');
    const prodRes = await db.query(`SELECT * FROM public.pool_productores WHERE id = $1 LIMIT 1`, [Number(data.productor_id)]);
    if (prodRes.rowCount === 0) throw crearErrorHttp(404, 'Productor no encontrado.');
    const prod = prodRes.rows[0];

    const codigo = String(data.codigo || `POOL-${new Date().getFullYear()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`).trim().toUpperCase();
    const baseSlug = slugify(data.slug || `${prod.nombre_marca}-${data.producto_nombre || codigo}`);
    const slug = `${baseSlug}-${crypto.randomBytes(2).toString('hex')}`;

    const pesoNeto = Number(data.peso_neto_caja_kg || 10);
    const cupoMin = parseInt(data.cupo_minimo_cajas, 10) || 10;
    const cupoMax = data.cupo_maximo_cajas ? parseInt(data.cupo_maximo_cajas, 10) : null;
    const ivaPct = data.alicuota_iva_producto !== undefined ? Number(data.alicuota_iva_producto) : 21;
    const pagadorFlete = data.pagador_flete === 'LAMDA_CON_RECUPERO' ? 'LAMDA_CON_RECUPERO' : 'PRODUCTOR';

    return ejecutarTransaccion(async (client) => {
        const ins = await client.query(
            `INSERT INTO public.pool_campanas (
                codigo, slug, productor_id, estado, titulo_comercial, producto_nombre,
                calibre_categoria, cosecha, origen_texto, tipo_envase,
                peso_neto_caja_kg, peso_bruto_caja_kg, dimensiones_caja_cm, condiciones_estiba, notas_tecnicas,
                cupo_minimo_cajas, cupo_maximo_cajas, fecha_corte_sugerida, fecha_corte_efectiva,
                precio_productor_neto_caja, alicuota_iva_producto, pagador_flete,
                comision_tipo, comision_valor, created_by_usuario_id
            ) VALUES (
                $1,$2,$3,'BORRADOR',$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24
            ) RETURNING *`,
            [
                codigo,
                slug,
                prod.id,
                String(data.titulo_comercial || `${prod.nombre_marca} — ${data.producto_nombre || 'Lote Mayorista'}`).trim(),
                String(data.producto_nombre || 'Nuez Pecán Pelada').trim(),
                data.calibre_categoria || null,
                data.cosecha || null,
                data.origen_texto || [prod.localidad, prod.provincia].filter(Boolean).join(', ') || null,
                String(data.tipo_envase || `Caja lisa ${pesoNeto} kg`).trim(),
                pesoNeto,
                data.peso_bruto_caja_kg ? Number(data.peso_bruto_caja_kg) : round2(pesoNeto + 0.6),
                JSON.stringify(data.dimensiones_caja_cm || { largo: 40, ancho: 30, alto: 25 }),
                data.condiciones_estiba || 'Carga seca alimentaria, segregada de químicos.',
                data.notas_tecnicas || null,
                cupoMin,
                cupoMax,
                data.fecha_corte_sugerida || new Date(Date.now() + 7 * 86400000),
                data.fecha_corte_efectiva || data.fecha_corte_sugerida || new Date(Date.now() + 7 * 86400000),
                data.precio_productor_neto_caja ? Number(data.precio_productor_neto_caja) : null,
                ivaPct,
                pagadorFlete,
                data.comision_tipo || 'PORCENTAJE',
                Number(data.comision_valor || 0),
                usuario?.id ? Number(usuario.id) : null
            ]
        );
        const camp = ins.rows[0];
        await registrarEventoAuditoria(client, {
            campanaId: camp.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'CAMPANA_CREADA',
            entidadAfectada: 'CAMPANA',
            estadoNuevo: 'BORRADOR',
            payload: { codigo: camp.codigo, productor: prod.nombre_marca }
        });
        return camp;
    });
}

async function listarCampanasAdmin(db, opts = {}) {
    const incluirDescartadas = Boolean(opts.incluirDescartadas);
    const res = await db.query(
        `SELECT c.*,
                p.razon_social AS productor_razon_social,
                p.nombre_marca AS productor_marca,
                p.cuit AS productor_cuit,
                p.localidad AS productor_localidad,
                p.provincia AS productor_provincia,
                (SELECT COUNT(*)::int FROM public.pool_ordenes o
                 WHERE o.campana_id = c.id
                   AND o.estado NOT IN ('CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO')) AS total_ordenes_activas,
                (SELECT COUNT(*)::int FROM public.pool_ordenes o
                 WHERE o.campana_id = c.id
                   AND o.estado = 'COMPROBANTE_EN_REVISION') AS ordenes_esperando_validacion,
                (SELECT COUNT(*)::int FROM public.pool_ordenes o
                 WHERE o.campana_id = c.id
                   AND o.estado NOT IN ('CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO')
                   AND o.liberado_para_despacho = FALSE) AS ordenes_sin_liberar,
                (SELECT COUNT(*)::int FROM public.pool_ordenes o
                 WHERE o.campana_id = c.id AND o.cajas_cuarentena_qc > 0) AS ordenes_con_cuarentena,
                (SELECT COUNT(*)::int FROM public.pool_vistas_campana v
                 WHERE v.campana_id = c.id AND v.reservo = FALSE) AS interesados_sin_reservar
         FROM public.pool_campanas c
         INNER JOIN public.pool_productores p ON p.id = c.productor_id
         WHERE ($1::boolean = TRUE OR c.descartada_en_ensayo_at IS NULL)
         ORDER BY c.id DESC`,
        [incluirDescartadas]
    );
    return res.rows;
}

async function obtenerCampanaDetalle360(db, campanaId) {
    await evaluarVencimientoCorteSiAplica(db, campanaId);

    const campRes = await db.query(
        `SELECT c.*,
                p.codigo AS productor_codigo, p.razon_social AS productor_razon_social,
                p.nombre_marca AS productor_marca, p.cuit AS productor_cuit,
                p.condicion_iva AS productor_condicion_iva, p.provincia AS productor_provincia,
                p.localidad AS productor_localidad, p.direccion_planta AS productor_direccion_planta,
                p.contacto_nombre AS productor_contacto_nombre, p.telefono_whatsapp AS productor_whatsapp,
                p.email AS productor_email, p.banco_nombre AS productor_banco,
                p.cbu AS productor_cbu, p.alias_bancario AS productor_alias, p.titular_cuenta AS productor_titular,
                p.descripcion_institucional, p.planta_proceso_resumen, p.rne_numero, p.rnpa_resumen,
                p.certificaciones_badges, p.video_institucional_url, p.sitio_web_instagram, p.anos_trayectoria
         FROM public.pool_campanas c
         INNER JOIN public.pool_productores p ON p.id = c.productor_id
         WHERE c.id = $1
         LIMIT 1`,
        [Number(campanaId)]
    );
    if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
    const campana = campRes.rows[0];

    const [cotRes, envRes, ordRes, rotRes, archRes, tokRes, visRes, liqRes, evtRes, cuposRes, hitosRes, remRes, consultas, tramosFlete, vidrieraMap] = await Promise.all([
        db.query(
            `SELECT fc.*, t.nombre_comercial AS transportista_nombre, t.telefono_whatsapp AS transportista_whatsapp, t.email AS transportista_email,
                    a.archivo_uid AS evidencia_archivo_uid
             FROM public.pool_flete_cotizaciones fc
             LEFT JOIN public.pool_transportistas t ON t.id = fc.transportista_id
             LEFT JOIN public.pool_archivos a ON a.id = fc.evidencia_archivo_id
             WHERE fc.campana_id = $1
             ORDER BY fc.created_at DESC`,
            [campana.id]
        ),
        db.query(
            `SELECT et.*, a.archivo_uid AS remito_archivo_uid
             FROM public.pool_envios_troncales et
             LEFT JOIN public.pool_archivos a ON a.id = et.remito_archivo_id
             WHERE et.campana_id = $1 LIMIT 1`,
            [campana.id]
        ),
        db.query(
            `SELECT o.*,
                    ac.archivo_uid AS comprobante_archivo_uid,
                    al.archivo_uid AS liberado_evidencia_archivo_uid,
                    af.archivo_uid AS factura_productor_archivo_uid
             FROM public.pool_ordenes o
             LEFT JOIN public.pool_archivos ac ON ac.id = o.comprobante_archivo_id
             LEFT JOIN public.pool_archivos al ON al.id = o.liberado_evidencia_archivo_id
             LEFT JOIN public.pool_archivos af ON af.id = o.factura_productor_archivo_id
             WHERE o.campana_id = $1
             ORDER BY o.id ASC`,
            [campana.id]
        ),
        db.query(
            `SELECT * FROM public.pool_cajas_rotulos WHERE campana_id = $1 ORDER BY orden_id ASC NULLS LAST, numero_caja_en_orden ASC`,
            [campana.id]
        ),
        db.query(
            `SELECT * FROM public.pool_archivos WHERE campana_id = $1 AND activo = TRUE ORDER BY created_at DESC`,
            [campana.id]
        ),
        db.query(
            `SELECT id, token_prefix, rol, cotizacion_id, orden_id, productor_id, destinatario_label, destinatario_contacto,
                    activo, expires_at, revocado_at, ultimo_uso_at, cantidad_usos, created_at
             FROM public.pool_tokens_acceso
             WHERE campana_id = $1 OR productor_id = $2
             ORDER BY created_at DESC`,
            [campana.id, campana.productor_id]
        ),
        db.query(
            `SELECT * FROM public.pool_vistas_campana WHERE campana_id = $1 ORDER BY ultima_vista_at DESC`,
            [campana.id]
        ),
        db.query(
            `SELECT * FROM public.pool_liquidaciones WHERE campana_id = $1 LIMIT 1`,
            [campana.id]
        ),
        db.query(
            `SELECT e.*, a.archivo_uid
             FROM public.pool_eventos_auditoria e
             LEFT JOIN public.pool_archivos a ON a.id = e.archivo_id
             WHERE e.campana_id = $1
             ORDER BY e.created_at DESC, e.id DESC
             LIMIT 120`,
            [campana.id]
        ),
        db.query(
            `SELECT * FROM public.pool_campana_cupos WHERE campana_id = $1 ORDER BY numero_tramo ASC`,
            [campana.id]
        ),
        db.query(
            `SELECT hp.*, a.archivo_uid AS comprobante_archivo_uid
             FROM public.pool_orden_pagos hp
             LEFT JOIN public.pool_archivos a ON a.id = hp.comprobante_archivo_id
             WHERE hp.campana_id = $1
             ORDER BY hp.orden_id ASC, hp.numero_hito ASC`,
            [campana.id]
        ),
        db.query(
            `SELECT * FROM public.pool_remanente_derivaciones WHERE campana_id = $1 ORDER BY created_at DESC LIMIT 1`,
            [campana.id]
        ),
        PoolV2.listarConsultasCampana(db, campana.id, { incluirOcultas: true }),
        PoolOla1.listarTramosFleteCampana(db, campana.id),
        PoolOla1.obtenerMediaVidrieraPorProductores(db, [campana.productor_id])
    ]);

    const rotulosPorOrden = new Map();
    const rotulosSobrante = [];
    for (const r of rotRes.rows) {
        if (!r.orden_id) {
            rotulosSobrante.push(r);
            continue;
        }
        const oid = Number(r.orden_id);
        if (!rotulosPorOrden.has(oid)) rotulosPorOrden.set(oid, []);
        rotulosPorOrden.get(oid).push(r);
    }

    const hitosPorOrden = new Map();
    for (const h of hitosRes.rows) {
        const oid = Number(h.orden_id);
        if (!hitosPorOrden.has(oid)) hitosPorOrden.set(oid, []);
        hitosPorOrden.get(oid).push({
            ...h,
            comprobante_url: h.comprobante_archivo_uid ? `/api/public/pool/media/${h.comprobante_archivo_uid}` : null
        });
    }

    const ordenesConCajas = ordRes.rows.map(o => ({
        ...o,
        cajas_rotulos: rotulosPorOrden.get(Number(o.id)) || [],
        hitos_pago: hitosPorOrden.get(Number(o.id)) || []
    }));

    const PoolCompulsa = require('./poolCompulsaTransporteService');
    let compulsaFlete = null;
    const compulsaIdActiva = campana.compulsa_flete_activa_id
        ? Number(campana.compulsa_flete_activa_id)
        : (await db.query(`SELECT id FROM public.pool_flete_compulsas WHERE campana_id = $1 ORDER BY id DESC LIMIT 1`, [campana.id])).rows[0]?.id;
    if (compulsaIdActiva) {
        compulsaFlete = await PoolCompulsa.obtenerDetalleCompulsaComparativa(db, compulsaIdActiva).catch(() => null);
    }

    return {
        campana,
        vidriera_productor: PoolOla1.construirVidrieraPublicaDesdeRow(campana, vidrieraMap.get(Number(campana.productor_id)) || []),
        flete_tramos: tramosFlete,
        flete_tramos_resumen: PoolOla1.resumirTramosFlete(tramosFlete),
        compulsa_flete: compulsaFlete,
        cotizaciones_flete: cotRes.rows,
        envio_troncal: envRes.rows[0] || null,
        ordenes: ordenesConCajas,
        cajas_sobrante_rotulos: rotulosSobrante,
        cupos_tramos: cuposRes.rows,
        consultas,
        remanente_derivacion: remRes.rows[0] || null,
        archivos: archRes.rows.map(a => ({ ...a, url_publica: `/api/public/pool/media/${a.archivo_uid}` })),
        tokens: tokRes.rows,
        vistas_radar: visRes.rows,
        liquidacion: liqRes.rows[0] || null,
        eventos: evtRes.rows
    };
}

/**
 * Solicita flete a un transporte y genera token TRANSPORTE_COTIZACION.
 */
async function solicitarCotizacionFlete(db, campanaId, { transportistaId = null, nombreTransporte = '', destinoDireccion = 'Depósito LAMDA La Plata, Buenos Aires', notas = '', baseUrlOverride = '' }, usuario = {}) {
    const campRes = await db.query(
        `SELECT c.*, p.localidad, p.provincia, p.direccion_planta
         FROM public.pool_campanas c
         INNER JOIN public.pool_productores p ON p.id = c.productor_id
         WHERE c.id = $1 LIMIT 1`,
        [Number(campanaId)]
    );
    if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
    const camp = campRes.rows[0];

    let transpNombre = String(nombreTransporte || '').trim();
    let transpContacto = '';
    if (transportistaId) {
        const tRes = await db.query(`SELECT * FROM public.pool_transportistas WHERE id = $1 LIMIT 1`, [Number(transportistaId)]);
        if (tRes.rowCount === 0) throw crearErrorHttp(404, 'Transportista no encontrado.');
        transpNombre = tRes.rows[0].nombre_comercial;
        transpContacto = tRes.rows[0].telefono_whatsapp || tRes.rows[0].email || '';
    }
    if (!transpNombre) throw crearErrorHttp(400, 'Indicá el transportista o su nombre comercial.');

    const dims = camp.dimensiones_caja_cm || {};
    const volCajaM3 = ((Number(dims.largo || 40) * Number(dims.ancho || 30) * Number(dims.alto || 25)) / 1000000);
    const cajasEst = Number(camp.cupo_minimo_cajas || 10);
    const kilosEst = round2(cajasEst * Number(camp.peso_bruto_caja_kg || camp.peso_neto_caja_kg || 10));
    const volTotal = Math.round((cajasEst * volCajaM3) * 1000) / 1000;
    const origenDir = [camp.direccion_planta, camp.localidad, camp.provincia].filter(Boolean).join(', ') || camp.origen_texto || 'Origen Productor';

    return ejecutarTransaccion(async (client) => {
        const ins = await client.query(
            `INSERT INTO public.pool_flete_cotizaciones (
                campana_id, transportista_id, nombre_transporte_snapshot, estado, origen_carga,
                origen_direccion, destino_direccion, cajas_estimadas, kilos_totales_estimados,
                volumen_m3_estimado, condiciones_estiba, observaciones_transporte
            ) VALUES ($1,$2,$3,'SOLICITADA','LINK_TRANSPORTE',$4,$5,$6,$7,$8,$9,$10)
            RETURNING *`,
            [
                camp.id,
                transportistaId ? Number(transportistaId) : null,
                transpNombre,
                origenDir,
                String(destinoDireccion).trim(),
                cajasEst,
                kilosEst,
                volTotal,
                camp.condiciones_estiba || 'Carga seca alimentaria segregada de químicos',
                notas ? String(notas).trim() : null
            ]
        );
        const cot = ins.rows[0];

        if (['BORRADOR', 'EN_CARGA_PRODUCTOR'].includes(camp.estado)) {
            await client.query(`UPDATE public.pool_campanas SET estado = 'EN_COTIZACION_FLETE', updated_at = NOW() WHERE id = $1`, [camp.id]);
        }

        const tokenInfo = await crearTokenAcceso(client, {
            rol: 'TRANSPORTE_COTIZACION',
            campanaId: camp.id,
            cotizacionId: cot.id,
            baseUrlOverride,
            destinatarioLabel: transpNombre,
            destinatarioContacto: transpContacto,
            permisos: ['COTIZAR_FLETE', 'ACTUALIZAR_VIAJE'],
            createdByUsuarioId: usuario?.id
        });

        await registrarEventoAuditoria(client, {
            campanaId: camp.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'COTIZACION_FLETE_SOLICITADA',
            entidadAfectada: 'COTIZACION',
            estadoNuevo: 'SOLICITADA',
            payload: { cotizacion_id: cot.id, transporte: transpNombre, cajas_estimadas: cajasEst, kilos_estimados: kilosEst }
        });

        return { cotizacion: cot, acceso_transporte: tokenInfo };
    });
}

/**
 * Carga manual asistida de flete por operador LAMDA (cuando el expreso cotiza por teléfono o WhatsApp).
 */
async function cargarCotizacionFleteManualAsistida(db, campanaId, data = {}, archivoEvidenciaId = null, usuario = {}) {
    const campRes = await db.query(
        `SELECT c.*, p.localidad, p.provincia, p.direccion_planta
         FROM public.pool_campanas c
         INNER JOIN public.pool_productores p ON p.id = c.productor_id
         WHERE c.id = $1 LIMIT 1`,
        [Number(campanaId)]
    );
    if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
    const camp = campRes.rows[0];

    const montoNeto = Number(data.monto_neto);
    if (!Number.isFinite(montoNeto) || montoNeto <= 0) {
        throw crearErrorHttp(400, 'El monto neto de la cotización debe ser mayor a 0.');
    }
    const alicuotaIva = data.alicuota_iva !== undefined ? Number(data.alicuota_iva) : 21;
    const montoTotal = round2(montoNeto * (1 + alicuotaIva / 100));

    let transpNombre = String(data.nombre_transporte || '').trim();
    if (data.transportista_id && !transpNombre) {
        const tRes = await db.query(`SELECT nombre_comercial FROM public.pool_transportistas WHERE id = $1 LIMIT 1`, [Number(data.transportista_id)]);
        transpNombre = tRes.rows[0]?.nombre_comercial || 'Transporte';
    }
    if (!transpNombre) throw crearErrorHttp(400, 'Indicá el nombre del transporte.');

    const dims = camp.dimensiones_caja_cm || {};
    const volCajaM3 = ((Number(dims.largo || 40) * Number(dims.ancho || 30) * Number(dims.alto || 25)) / 1000000);
    const cajasEst = Number(camp.cupo_minimo_cajas || 10);
    const kilosEst = round2(cajasEst * Number(camp.peso_bruto_caja_kg || camp.peso_neto_caja_kg || 10));
    const volTotal = Math.round((cajasEst * volCajaM3) * 1000) / 1000;
    const origenDir = [camp.direccion_planta, camp.localidad, camp.provincia].filter(Boolean).join(', ') || camp.origen_texto || 'Origen Productor';

    return ejecutarTransaccion(async (client) => {
        const ins = await client.query(
            `INSERT INTO public.pool_flete_cotizaciones (
                campana_id, transportista_id, nombre_transporte_snapshot, estado, origen_carga,
                cargada_por_usuario_id, evidencia_archivo_id, nota_asistida,
                origen_direccion, destino_direccion, cajas_estimadas, kilos_totales_estimados,
                volumen_m3_estimado, condiciones_estiba, monto_neto, alicuota_iva, monto_total,
                incluye_seguro, plazo_transito_dias, validez_hasta, observaciones_transporte, cotizada_at
            ) VALUES ($1,$2,$3,'COTIZADA','MANUAL_ASISTIDA_LAMDA',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,NOW())
            RETURNING *`,
            [
                camp.id,
                data.transportista_id ? Number(data.transportista_id) : null,
                transpNombre,
                usuario?.id ? Number(usuario.id) : null,
                archivoEvidenciaId ? Number(archivoEvidenciaId) : null,
                data.nota_asistida ? String(data.nota_asistida).trim() : 'Cotización cargada asistida por operador LAMDA',
                origenDir,
                String(data.destino_direccion || 'Depósito LAMDA La Plata, Buenos Aires').trim(),
                cajasEst,
                kilosEst,
                volTotal,
                camp.condiciones_estiba || 'Carga seca alimentaria',
                round2(montoNeto),
                alicuotaIva,
                montoTotal,
                Boolean(data.incluye_seguro),
                data.plazo_transito_dias ? parseInt(data.plazo_transito_dias, 10) : null,
                data.validez_hasta || new Date(Date.now() + 7 * 86400000),
                data.observaciones || null
            ]
        );
        const cot = ins.rows[0];

        if (['BORRADOR', 'EN_CARGA_PRODUCTOR', 'EN_COTIZACION_FLETE'].includes(camp.estado)) {
            await client.query(`UPDATE public.pool_campanas SET estado = 'EN_REVISION_LAMDA', updated_at = NOW() WHERE id = $1`, [camp.id]);
        }

        await registrarEventoAuditoria(client, {
            campanaId: camp.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'COTIZACION_FLETE_MANUAL_CARGADA',
            entidadAfectada: 'COTIZACION',
            estadoNuevo: 'COTIZADA',
            archivoId: archivoEvidenciaId ? Number(archivoEvidenciaId) : null,
            payload: { cotizacion_id: cot.id, transporte: transpNombre, monto_neto: cot.monto_neto, nota: cot.nota_asistida }
        });

        return cot;
    });
}

async function aprobarCotizacionFlete(db, campanaId, cotizacionId, usuario = {}) {
    return ejecutarTransaccion(async (client) => {
        const campRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [Number(campanaId)]);
        if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
        const camp = campRes.rows[0];
        if (camp.snapshot_congelado_at) {
            throw crearErrorHttp(409, 'La campaña ya tiene snapshot congelado; no podés cambiar la cotización aprobada.');
        }

        const cotRes = await client.query(
            `SELECT * FROM public.pool_flete_cotizaciones WHERE id = $1 AND campana_id = $2 LIMIT 1`,
            [Number(cotizacionId), camp.id]
        );
        if (cotRes.rowCount === 0) throw crearErrorHttp(404, 'Cotización de flete no encontrada.');
        const cot = cotRes.rows[0];
        if (!cot.monto_neto || Number(cot.monto_neto) <= 0) {
            throw crearErrorHttp(400, 'La cotización seleccionada todavía no tiene importe cargado.');
        }

        await client.query(
            `UPDATE public.pool_flete_cotizaciones
             SET estado = CASE WHEN id = $2 THEN 'APROBADA' ELSE 'RECHAZADA' END,
                 aprobada_at = CASE WHEN id = $2 THEN NOW() ELSE NULL END,
                 aprobada_por_usuario_id = CASE WHEN id = $2 THEN $3::integer ELSE NULL::integer END,
                 updated_at = NOW()
             WHERE campana_id = $1 AND estado IN ('SOLICITADA','COTIZADA','APROBADA')`,
            [camp.id, cot.id, usuario?.id ? Number(usuario.id) : null]
        );

        const fleteProrrateado = round2(Number(cot.monto_neto) / Number(camp.cupo_minimo_cajas));
        const nextEstado = ['BORRADOR', 'EN_CARGA_PRODUCTOR', 'EN_COTIZACION_FLETE'].includes(camp.estado) ? 'EN_REVISION_LAMDA' : camp.estado;

        const updCamp = await client.query(
            `UPDATE public.pool_campanas
             SET cotizacion_flete_aprobada_id = $2,
                 flete_prorrateado_por_caja = $3,
                 estado = $4,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [camp.id, cot.id, fleteProrrateado, nextEstado]
        );

        await registrarEventoAuditoria(client, {
            campanaId: camp.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'COTIZACION_FLETE_APROBADA',
            entidadAfectada: 'COTIZACION',
            estadoAnterior: cot.estado,
            estadoNuevo: 'APROBADA',
            payload: { cotizacion_id: cot.id, transporte: cot.nombre_transporte_snapshot, monto_neto: cot.monto_neto, flete_prorrateado_por_caja: fleteProrrateado }
        });

        return updCamp.rows[0];
    });
}

async function guardarConstructorPrecioPlano(db, campanaId, payload = {}, usuario = {}) {
    return ejecutarTransaccion(async (client) => {
        const campRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [Number(campanaId)]);
        if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
        const camp = campRes.rows[0];
        if (camp.snapshot_congelado_at) {
            throw crearErrorHttp(409, 'La campaña ya tiene snapshot congelado. No se puede editar el Precio Plano.');
        }

        let fleteTotalNeto = payload.flete_total_neto !== undefined ? Number(payload.flete_total_neto) : null;
        if (fleteTotalNeto === null && camp.cotizacion_flete_aprobada_id) {
            const cRes = await client.query(`SELECT monto_neto FROM public.pool_flete_cotizaciones WHERE id = $1`, [camp.cotizacion_flete_aprobada_id]);
            fleteTotalNeto = Number(cRes.rows[0]?.monto_neto || 0);
        }

        const calc = calcularPrecioPlano({
            precioProductorNetoCaja: payload.precio_productor_neto_caja ?? camp.precio_productor_neto_caja,
            pesoNetoCajaKg: payload.peso_neto_caja_kg ?? camp.peso_neto_caja_kg,
            alicuotaIvaProducto: payload.alicuota_iva_producto ?? camp.alicuota_iva_producto,
            fleteTotalNeto: fleteTotalNeto ?? 0,
            cupoMinimoCajas: payload.cupo_minimo_cajas ?? camp.cupo_minimo_cajas,
            cupoMaximoCajas: payload.cupo_maximo_cajas !== undefined ? payload.cupo_maximo_cajas : camp.cupo_maximo_cajas,
            pagadorFlete: payload.pagador_flete ?? camp.pagador_flete,
            comisionTipo: payload.comision_tipo ?? camp.comision_tipo,
            comisionValor: payload.comision_valor ?? camp.comision_valor
        });

        const upd = await client.query(
            `UPDATE public.pool_campanas
             SET precio_productor_neto_caja = $2,
                 alicuota_iva_producto = $3,
                 cupo_minimo_cajas = $4,
                 cupo_maximo_cajas = $5,
                 fecha_corte_efectiva = COALESCE($6, fecha_corte_efectiva),
                 pagador_flete = $7,
                 flete_prorrateado_por_caja = $8,
                 comision_tipo = $9,
                 comision_valor = $10,
                 comision_neta_por_caja = $11,
                 precio_plano_neto_caja = $12,
                 precio_plano_neto_kg = $13,
                 precio_plano_final_caja = $14,
                 precio_plano_final_kg = $15,
                 estado = CASE WHEN estado IN ('BORRADOR','EN_CARGA_PRODUCTOR','EN_COTIZACION_FLETE') THEN 'EN_REVISION_LAMDA' ELSE estado END,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [
                camp.id,
                calc.precio_productor_neto_caja,
                calc.alicuota_iva_producto,
                parseInt(payload.cupo_minimo_cajas ?? camp.cupo_minimo_cajas, 10),
                payload.cupo_maximo_cajas !== undefined ? (payload.cupo_maximo_cajas ? parseInt(payload.cupo_maximo_cajas, 10) : null) : camp.cupo_maximo_cajas,
                payload.fecha_corte_efectiva || null,
                calc.pagador_flete,
                calc.flete_prorrateado_por_caja,
                calc.comision_tipo,
                calc.comision_valor,
                calc.comision_neta_por_caja,
                calc.precio_plano_neto_caja,
                calc.precio_plano_neto_kg,
                calc.precio_plano_final_caja,
                calc.precio_plano_final_kg
            ]
        );

        await registrarEventoAuditoria(client, {
            campanaId: camp.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'PRECIO_PLANO_CONFIGURADO',
            entidadAfectada: 'CAMPANA',
            payload: calc
        });

        return { campana: upd.rows[0], calculo: calc };
    });
}

async function publicarYCongelarCampana(db, campanaId, usuario = {}) {
    return ejecutarTransaccion(async (client) => {
        const campRes = await client.query(
            `SELECT c.*, p.razon_social, p.nombre_marca, p.cuit, p.condicion_iva, p.provincia, p.localidad, p.cbu, p.alias_bancario, p.banco_nombre, p.titular_cuenta
             FROM public.pool_campanas c
             INNER JOIN public.pool_productores p ON p.id = c.productor_id
             WHERE c.id = $1
             FOR UPDATE OF c`,
            [Number(campanaId)]
        );
        if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
        const c = campRes.rows[0];
        if (c.snapshot_congelado_at) {
            throw crearErrorHttp(409, 'Esta campaña ya fue publicada y congelada.');
        }

        if (!c.cuit || (!c.cbu && !c.alias_bancario)) {
            throw crearErrorHttp(400, 'El productor debe tener CUIT y CBU o Alias bancario cargados antes de publicar.');
        }
        if (!c.cotizacion_flete_aprobada_id && c.modo_contratacion_logistica === 'ASUME_PRODUCTOR_PUESTO_LAMDA') {
            const insCotPropia = await client.query(
                `INSERT INTO public.pool_flete_cotizaciones (
                    campana_id, nombre_transporte_snapshot, estado, origen_carga,
                    origen_direccion, destino_direccion, cajas_estimadas, kilos_totales_estimados,
                    monto_neto, alicuota_iva, monto_total, nota_asistida, cotizada_at, aprobada_at
                 ) VALUES ($1,$2,'APROBADA','MANUAL_ASISTIDA_LAMDA',$3,'Depósito LAMDA La Plata, Buenos Aires',$4,$5,0,21,0,$6,NOW(),NOW())
                 RETURNING id`,
                [
                    c.id,
                    c.notas_transporte_productor ? String(c.notas_transporte_productor).slice(0, 120) : 'Entrega propia del productor',
                    c.origen_texto || [c.localidad, c.provincia].filter(Boolean).join(', ') || 'Planta productor',
                    Number(c.cupo_maximo_cajas || c.cupo_minimo_cajas || 10),
                    round2(Number(c.cupo_maximo_cajas || c.cupo_minimo_cajas || 10) * Number(c.peso_bruto_caja_kg || c.peso_neto_caja_kg || 10)),
                    'Entrega propia puesta en Depósito LAMDA La Plata'
                ]
            );
            c.cotizacion_flete_aprobada_id = insCotPropia.rows[0].id;
            await client.query(`UPDATE public.pool_campanas SET cotizacion_flete_aprobada_id = $2 WHERE id = $1`, [c.id, c.cotizacion_flete_aprobada_id]);
        }
        if (!c.cotizacion_flete_aprobada_id) {
            throw crearErrorHttp(400, 'Debés aprobar una cotización de flete antes de publicar.');
        }
        if (!c.precio_plano_final_caja || Number(c.precio_plano_final_caja) <= 0) {
            throw crearErrorHttp(400, 'Debés calcular y guardar el Precio Plano antes de publicar.');
        }
        if (!c.fecha_corte_efectiva || new Date(c.fecha_corte_efectiva).getTime() <= Date.now()) {
            throw crearErrorHttp(400, 'La fecha de corte efectiva debe ser futura.');
        }

        const fotosRes = await client.query(
            `SELECT archivo_uid, categoria, nombre_original FROM public.pool_archivos
             WHERE campana_id = $1 AND activo = TRUE AND categoria IN ('FOTO_LOTE','CERTIFICADO_LOTE')
             ORDER BY created_at ASC`,
            [c.id]
        );
        if (fotosRes.rowCount === 0 && String(c.visibilidad_campana || 'GENERAL') !== 'ENSAYO_PRIVADO') {
            throw crearErrorHttp(400, 'Cargá al menos 1 foto real del lote antes de publicar y congelar el snapshot.');
        }

        const snapshotObj = {
            version: 1,
            congelado_at: new Date().toISOString(),
            codigo: c.codigo,
            slug: c.slug,
            titulo_comercial: c.titulo_comercial,
            producto_nombre: c.producto_nombre,
            calibre_categoria: c.calibre_categoria,
            cosecha: c.cosecha,
            origen_texto: c.origen_texto || [c.localidad, c.provincia].filter(Boolean).join(', '),
            tipo_envase: c.tipo_envase,
            peso_neto_caja_kg: Number(c.peso_neto_caja_kg),
            peso_bruto_caja_kg: c.peso_bruto_caja_kg ? Number(c.peso_bruto_caja_kg) : null,
            condiciones_estiba: c.condiciones_estiba,
            cupo_minimo_cajas: Number(c.cupo_minimo_cajas),
            cupo_maximo_cajas: c.cupo_maximo_cajas ? Number(c.cupo_maximo_cajas) : null,
            productor: {
                razon_social: c.razon_social,
                nombre_marca: c.nombre_marca,
                cuit: c.cuit,
                condicion_iva: c.condicion_iva,
                localidad: c.localidad,
                provincia: c.provincia
            },
            precio_plano: {
                neto_kg: Number(c.precio_plano_neto_kg),
                neto_caja: Number(c.precio_plano_neto_caja),
                alicuota_iva: Number(c.alicuota_iva_producto),
                final_caja: Number(c.precio_plano_final_caja),
                final_kg: Number(c.precio_plano_final_kg)
            },
            fotos: fotosRes.rows.map(f => ({
                archivo_uid: f.archivo_uid,
                categoria: f.categoria,
                url: `/api/public/pool/media/${f.archivo_uid}`
            }))
        };

        const snapshotStr = JSON.stringify(snapshotObj);
        const snapshotSha = crypto.createHash('sha256').update(snapshotStr).digest('hex');

        const upd = await client.query(
            `UPDATE public.pool_campanas
             SET estado = 'PUBLICADA',
                 snapshot_publicado_json = $2::jsonb,
                 snapshot_sha256 = $3,
                 snapshot_congelado_at = NOW(),
                 publicada_por_usuario_id = $4,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [c.id, snapshotStr, snapshotSha, usuario?.id ? Number(usuario.id) : null]
        );

        await registrarEventoAuditoria(client, {
            campanaId: c.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'CAMPANA_PUBLICADA_SNAPSHOT',
            entidadAfectada: 'CAMPANA',
            estadoAnterior: c.estado,
            estadoNuevo: 'PUBLICADA',
            payload: { snapshot_sha256: snapshotSha, precio_plano_final_caja: c.precio_plano_final_caja }
        });

        return upd.rows[0];
    });
}

/**
 * Reserva atómica de cajas con bloqueo FOR UPDATE sobre pool_campanas.
 * Maneja transición automática PUBLICADA -> CUPO_ALCANZADO_ABIERTA al llegar al mínimo.
 */
async function crearReservaOrden(db, {
    campanaSlugOrId,
    tipoComprador,
    bunkerClienteId = null,
    prospectoId = null,
    domicilioId = null,
    compradorRazonSocial,
    compradorNombreFantasia = '',
    compradorCuit,
    compradorCondicionIva = 'Monotributo',
    contactoNombre,
    contactoWhatsapp,
    contactoEmail = '',
    entregaDireccion,
    entregaLocalidad = 'La Plata',
    entregaLatitud = null,
    entregaLongitud = null,
    entregaHorarioNotas = '',
    cantidadCajas,
    modalidadPago = 'PAGO_ANTICIPADO_TOTAL',
    visitorKey = null,
    actorIp = null,
    actorUserAgent = null
}) {
    const qty = parseInt(cantidadCajas, 10);
    if (!Number.isInteger(qty) || qty <= 0) {
        throw crearErrorHttp(400, 'La cantidad de cajas debe ser un entero positivo.');
    }
    const modPagoNorm = String(modalidadPago || 'PAGO_ANTICIPADO_TOTAL').trim().toUpperCase();
    if (!['PAGO_ANTICIPADO_TOTAL', 'RESERVA_CON_SENA', 'RESERVA_PAGO_AL_ARRIBO'].includes(modPagoNorm)) {
        throw crearErrorHttp(400, `Modalidad de pago inválida: ${modPagoNorm}`);
    }
    const cuitClean = limpiarCuit(compradorCuit);
    if (cuitClean.length !== 11) {
        throw crearErrorHttp(400, 'CUIT inválido (se requieren 11 dígitos).');
    }
    const waCanon = normalizarTelefonoCanonicoAR(contactoWhatsapp) || String(contactoWhatsapp || '').trim();
    if (!waCanon || waCanon.length < 8) {
        throw crearErrorHttp(400, 'Número de WhatsApp de contacto inválido.');
    }
    if (!String(entregaDireccion || '').trim()) {
        throw crearErrorHttp(400, 'La dirección de entrega en La Plata es obligatoria.');
    }

    const resTx = await ejecutarTransaccion(async (client) => {
        const isNum = /^\d+$/.test(String(campanaSlugOrId));
        const campRes = await client.query(
            `SELECT * FROM public.pool_campanas
             WHERE ${isNum ? 'id = $1::bigint' : 'slug = $1'}
             FOR UPDATE`,
            [campanaSlugOrId]
        );
        if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña de Pool no encontrada.');
        const camp = campRes.rows[0];

        if (camp.pausada_por_lamda || camp.estado === 'PAUSADA_POR_LAMDA') {
            throw crearErrorHttp(409, `Esta publicación fue pausada preventivamente por LAMDA: ${camp.motivo_pausa_lamda || 'En verificación operativa'}`);
        }
        const ESTADOS_ACEPTAN_RESERVA = new Set([
            'PUBLICADA', 'CUPO_ALCANZADO_ABIERTA',
            'PUBLICADA_PREVENTA', 'CUPO_CONFIRMADO_INTEGRANDO_SENAS',
            'EN_TRANSITO', 'EN_TRANSITO_ORIGEN', 'CERRADA_PREVENTA_EN_TRANSITO'
        ]);
        if (!ESTADOS_ACEPTAN_RESERVA.has(camp.estado)) {
            throw crearErrorHttp(409, `La publicación no admite nuevas reservas en estado ${camp.estado}.`);
        }

        // Respetar escalones habilitados en la campaña
        if (modPagoNorm === 'PAGO_ANTICIPADO_TOTAL' && camp.habilitar_escalon_anticipo === false) {
            throw crearErrorHttp(409, 'La modalidad Pago Anticipado Total no está habilitada para este lote.');
        }
        if (modPagoNorm === 'RESERVA_CON_SENA' && camp.habilitar_escalon_sena === false) {
            throw crearErrorHttp(409, 'La modalidad Reserva con Seña no está habilitada para este lote.');
        }
        if (modPagoNorm === 'RESERVA_PAGO_AL_ARRIBO' && camp.habilitar_escalon_arribo === false) {
            throw crearErrorHttp(409, 'La modalidad Pago al Arribo no está habilitada para este lote.');
        }

        // Si el camión ya salió o expiró la fecha límite, bloquear pago anticipado total
        const camionYaEnRuta = ['EN_TRANSITO', 'EN_TRANSITO_ORIGEN', 'CERRADA_PREVENTA_EN_TRANSITO'].includes(camp.estado);
        const anticipadoVencido = camp.fecha_limite_pago_anticipado && new Date(camp.fecha_limite_pago_anticipado).getTime() <= Date.now();
        if (modPagoNorm === 'PAGO_ANTICIPADO_TOTAL' && (camionYaEnRuta || anticipadoVencido)) {
            throw crearErrorHttp(409, 'El escalón de Pago Anticipado Total cerró al despachar el lote. Elegí Reserva con Seña o Pago al Arribo.', {
                code: 'ANTICIPADO_CERRADO'
            });
        }
        if (camp.fecha_corte_efectiva && new Date(camp.fecha_corte_efectiva).getTime() <= Date.now() && !camionYaEnRuta) {
            throw crearErrorHttp(409, 'La fecha límite de reservas de este viaje ya venció.');
        }

        // Regla de 1 participación activa por comercio/campaña
        const existingRes = bunkerClienteId
            ? await client.query(
                `SELECT id, codigo_orden, estado, cantidad_cajas
                 FROM public.pool_ordenes
                 WHERE campana_id = $1
                   AND bunker_cliente_id = $2::integer
                   AND estado NOT IN ('CANCELADA_POR_CLIENTE', 'CANCELADA_POOL_NO_COMPLETADO', 'CANCELADA_FALTA_DE_PAGO')
                 ORDER BY id DESC LIMIT 1`,
                [camp.id, Number(bunkerClienteId)]
            )
            : await client.query(
                `SELECT id, codigo_orden, estado, cantidad_cajas
                 FROM public.pool_ordenes
                 WHERE campana_id = $1
                   AND comprador_cuit = $2
                   AND estado NOT IN ('CANCELADA_POR_CLIENTE', 'CANCELADA_POOL_NO_COMPLETADO', 'CANCELADA_FALTA_DE_PAGO')
                 ORDER BY id DESC LIMIT 1`,
                [camp.id, cuitClean]
            );
        if (existingRes.rowCount > 0) {
            const ex = existingRes.rows[0];
            throw crearErrorHttp(409, 'Ya registrás una participación activa en este envío. Podés consultarla en tu seguimiento.', {
                code: 'RESERVA_EXISTENTE',
                orden_existente_id: Number(ex.id),
                orden_existente_codigo: ex.codigo_orden
            });
        }

        const nuevoTotalCajas = Number(camp.cajas_reservadas_activas) + qty;
        if (camp.cupo_maximo_cajas !== null && camp.cupo_maximo_cajas !== undefined && nuevoTotalCajas > Number(camp.cupo_maximo_cajas)) {
            const disponibles = Math.max(0, Number(camp.cupo_maximo_cajas) - Number(camp.cajas_reservadas_activas));
            throw crearErrorHttp(409, `Cupo completo. Quedan únicamente ${disponibles} caja(s) disponibles.`, {
                code: 'CUPO_INSUFICIENTE',
                disponibles
            });
        }

        // Si es prospecto, reutilizar o registrar en bunker_prospectos con columnas fiscales estructuradas sin ensuciar bunker_clientes
        let finalProspectoId = prospectoId ? Number(prospectoId) : null;
        if (tipoComprador === 'PROSPECTO') {
            if (!finalProspectoId && cuitClean.length === 11) {
                const prospExist = await client.query(
                    `SELECT id FROM public.bunker_prospectos
                     WHERE activo = TRUE
                       AND regexp_replace(COALESCE(cuit_cuil,''), '[^0-9]', '', 'g') = $1
                     ORDER BY (CASE WHEN estado = 'CONVERTIDO' THEN 1 ELSE 0 END), id DESC
                     LIMIT 1`,
                    [cuitClean]
                );
                if (prospExist.rowCount > 0) {
                    finalProspectoId = Number(prospExist.rows[0].id);
                }
            }
            if (finalProspectoId) {
                await client.query(
                    `UPDATE public.bunker_prospectos
                     SET cuit_cuil = COALESCE(NULLIF(regexp_replace(COALESCE(cuit_cuil,''), '[^0-9]', '', 'g'), ''), $2),
                         razon_social = COALESCE(NULLIF(TRIM(COALESCE(razon_social,'')), ''), $3),
                         condicion_iva = COALESCE(NULLIF(TRIM(COALESCE(condicion_iva,'')), ''), $4),
                         nombre_fantasia = COALESCE(NULLIF(TRIM(COALESCE(nombre_fantasia,'')), ''), $5),
                         contacto_nombre = COALESCE(NULLIF(TRIM(COALESCE(contacto_nombre,'')), ''), $6),
                         telefono_whatsapp = COALESCE(NULLIF(TRIM(COALESCE(telefono_whatsapp,'')), ''), $7),
                         email = COALESCE(NULLIF(TRIM(COALESCE(email,'')), ''), $8),
                         direccion = COALESCE(NULLIF(TRIM(COALESCE(direccion,'')), ''), $9),
                         localidad = COALESCE(NULLIF(TRIM(COALESCE(localidad,'')), ''), $10),
                         latitud = COALESCE(latitud, $11),
                         longitud = COALESCE(longitud, $12),
                         updated_at = CURRENT_TIMESTAMP
                     WHERE id = $1`,
                    [
                        finalProspectoId,
                        cuitClean || null,
                        String(compradorRazonSocial).trim() || null,
                        String(compradorCondicionIva || 'Monotributo').trim() || null,
                        String(compradorNombreFantasia || compradorRazonSocial).trim() || null,
                        String(contactoNombre).trim() || null,
                        waCanon || null,
                        contactoEmail ? String(contactoEmail).trim().toLowerCase() : null,
                        String(entregaDireccion).trim() || null,
                        String(entregaLocalidad || 'La Plata').trim() || null,
                        entregaLatitud !== null && entregaLatitud !== undefined ? Number(entregaLatitud) : null,
                        entregaLongitud !== null && entregaLongitud !== undefined ? Number(entregaLongitud) : null
                    ]
                );
            } else {
                const codPros = `PPOOL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
                const insPros = await client.query(
                    `INSERT INTO public.bunker_prospectos (
                        codigo_prospecto, origen_contacto, nombre_fantasia, rubro, direccion, localidad,
                        latitud, longitud, contacto_nombre, telefono_whatsapp, email,
                        cuit_cuil, razon_social, condicion_iva,
                        estado, notas, en_pool_logistica, activo
                    ) VALUES ($1,'POOL_MAYORISTA',$2,'Dietética / Gastronomía',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'CONTACTO_POOL',$13,FALSE,TRUE)
                    RETURNING id`,
                    [
                        codPros,
                        String(compradorNombreFantasia || compradorRazonSocial).trim(),
                        String(entregaDireccion).trim(),
                        String(entregaLocalidad || 'La Plata').trim(),
                        entregaLatitud !== null && entregaLatitud !== undefined ? Number(entregaLatitud) : null,
                        entregaLongitud !== null && entregaLongitud !== undefined ? Number(entregaLongitud) : null,
                        String(contactoNombre).trim(),
                        waCanon,
                        contactoEmail ? String(contactoEmail).trim().toLowerCase() : null,
                        cuitClean || null,
                        String(compradorRazonSocial).trim() || null,
                        String(compradorCondicionIva || 'Monotributo').trim() || null,
                        `CUIT ${cuitClean} · Ingreso Pool ${camp.codigo}`
                    ]
                );
                finalProspectoId = insPros.rows[0].id;
            }
        }

        // Resolver precio, beneficios (preventa primeras cajas / escala volumen) y desglose fiscal (Modo A / B)
        const ivaPct = Number(camp.alicuota_iva_producto ?? 21);
        const calcBen = PoolOla1.calcularPrecioOrdenConBeneficios(camp, {
            modalidadPago: modPagoNorm,
            cantidadCajas: qty,
            cajasReservadasAntesDeEstaOrden: Number(camp.cajas_reservadas_activas || 0)
        });
        const escalonNombre = calcBen.escalon_precio_nombre;
        const pUnitNeto = calcBen.precio_unitario_neto;
        const pUnitFinal = calcBen.precio_unitario_final;
        const comisionCaja = calcBen.comision_neta_lamda_caja;

        const kilosTot = round2(qty * Number(camp.peso_neto_caja_kg));
        const totNeto = calcBen.total_neto;
        const totFinal = calcBen.total_final;
        const pctSena = modPagoNorm === 'RESERVA_CON_SENA' ? Number(camp.porcentaje_sena || 30) : (modPagoNorm === 'PAGO_ANTICIPADO_TOTAL' ? 100 : 0);
        const montoSena = modPagoNorm === 'RESERVA_CON_SENA'
            ? round2((totFinal * pctSena) / 100)
            : (modPagoNorm === 'PAGO_ANTICIPADO_TOTAL' ? totFinal : 0);
        const montoSaldo = round2(totFinal - montoSena);

        // Regla de activación de seña / pago: AL_COMPLETAR_CUPO (default Ola 1), CONTRA_GUIA_TRANSPORTE (Nivel 1), INMEDIATA_NIVEL_2 (Nivel 2)
        const nivelCobro = camp.nivel_confianza_cobro || 'NIVEL_1_CONTRA_GUIA';
        const reglaSena = camp.regla_activacion_sena || (nivelCobro === 'NIVEL_2_INMEDIATO' ? 'INMEDIATA_NIVEL_2' : 'CONTRA_GUIA_TRANSPORTE');
        const cupoGarantizadoYa = ['CUPO_CONFIRMADO_INTEGRANDO_SENAS', 'DESPACHO_GARANTIZADO_AUTORIZADO', 'CONFIRMADA_EN_COBRO'].includes(camp.estado)
            || (nuevoTotalCajas + Number(camp.cajas_garantizadas_absorcion_lamda || 0) >= Number(camp.cupo_minimo_cajas || 1));
        const esNivel2ODespachado = (reglaSena === 'INMEDIATA_NIVEL_2') || camionYaEnRuta;
        const habilitarAhoraPorRegla = (reglaSena === 'AL_COMPLETAR_CUPO') ? cupoGarantizadoYa : esNivel2ODespachado;
        const bloqueadoEsperandoCupo = (reglaSena === 'AL_COMPLETAR_CUPO') && !cupoGarantizadoYa;
        const dispararDesbloqueoCupo = (reglaSena === 'AL_COMPLETAR_CUPO')
            && !['CUPO_CONFIRMADO_INTEGRANDO_SENAS', 'DESPACHO_GARANTIZADO_AUTORIZADO', 'CONFIRMADA_EN_COBRO', 'EN_TRANSITO', 'EN_TRANSITO_ORIGEN', 'CERRADA_PREVENTA_EN_TRANSITO'].includes(camp.estado)
            && (nuevoTotalCajas + Number(camp.cajas_garantizadas_absorcion_lamda || 0) >= Number(camp.cupo_minimo_cajas || 1));

        const horasPago = parseInt(camp.plazo_horas_subir_comprobante || 48, 10);
        const venceInmediato = new Date(Date.now() + horasPago * 3600 * 1000);

        let estadoOrdenInit = 'RESERVADA';
        let estadoPagoInit = 'NO_EXIGIBLE';
        let habilitadaPagar = false;
        let habilitadaAt = null;
        let venceActual = null;

        if (modPagoNorm === 'PAGO_ANTICIPADO_TOTAL') {
            if (habilitarAhoraPorRegla) {
                estadoOrdenInit = 'PENDIENTE_PAGO';
                estadoPagoInit = 'PENDIENTE_COMPROBANTE';
                habilitadaPagar = true;
                habilitadaAt = new Date();
                venceActual = venceInmediato;
            } else {
                estadoOrdenInit = bloqueadoEsperandoCupo ? 'ESPERANDO_HABILITACION_PAGO' : 'ESPERANDO_CARGA_TRANSPORTE';
                estadoPagoInit = 'NO_EXIGIBLE';
                habilitadaPagar = false;
            }
        } else if (modPagoNorm === 'RESERVA_CON_SENA') {
            if (habilitarAhoraPorRegla) {
                estadoOrdenInit = 'PENDIENTE_SENA';
                estadoPagoInit = 'PENDIENTE_COMPROBANTE';
                habilitadaPagar = true;
                habilitadaAt = new Date();
                venceActual = venceInmediato;
            } else {
                estadoOrdenInit = bloqueadoEsperandoCupo ? 'ESPERANDO_HABILITACION_PAGO' : 'ESPERANDO_CARGA_TRANSPORTE';
                estadoPagoInit = 'NO_EXIGIBLE';
                habilitadaPagar = false;
            }
        } else {
            // RESERVA_PAGO_AL_ARRIBO: pago bloqueado hasta arribo a depósito LAMDA
            estadoOrdenInit = 'RESERVADA';
            estadoPagoInit = 'NO_EXIGIBLE';
            habilitadaPagar = false;
        }

        const seqCode = `PM-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

        const insOrd = await client.query(
            `INSERT INTO public.pool_ordenes (
                codigo_orden, campana_id, tipo_comprador, bunker_cliente_id, prospecto_id, domicilio_id,
                comprador_razon_social, comprador_nombre_fantasia, comprador_cuit, comprador_condicion_iva,
                contacto_nombre, contacto_whatsapp, contacto_email,
                entrega_direccion, entrega_localidad, entrega_latitud, entrega_longitud, entrega_horario_notas,
                cantidad_cajas, kilos_totales, precio_plano_unitario_neto, alicuota_iva, precio_plano_unitario_final,
                total_neto, total_final,
                cajas_con_beneficio_preventa, descuento_preventa_pct, descuento_volumen_pct, ahorro_beneficios_total,
                modo_facturacion_aplicado, monto_facturable_productor_neto, monto_facturable_productor_iva, monto_facturable_productor_final,
                monto_facturable_lamda_neto, monto_facturable_lamda_iva, monto_facturable_lamda_final,
                modalidad_pago, porcentaje_sena_aplicado, monto_sena_final, monto_saldo_final,
                escalon_precio_nombre, comision_neta_lamda_caja, vencimiento_pago_actual_at,
                habilitada_para_pagar, habilitada_para_pagar_at,
                estado, estado_pago, liberado_para_despacho, estado_logistico_lamda
            ) VALUES (
                $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,
                $26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,
                $37,$38,$39,$40,$41,$42,$43,$44,$45,$46,$47,FALSE,'BLOQUEADO_SIN_LIBERACION'
            ) RETURNING *`,
            [
                seqCode,
                camp.id,
                tipoComprador,
                bunkerClienteId ? Number(bunkerClienteId) : null,
                finalProspectoId,
                domicilioId ? Number(domicilioId) : null,
                String(compradorRazonSocial).trim(),
                compradorNombreFantasia ? String(compradorNombreFantasia).trim() : String(compradorRazonSocial).trim(),
                cuitClean,
                String(compradorCondicionIva || 'Monotributo').trim(),
                String(contactoNombre).trim(),
                waCanon,
                contactoEmail ? String(contactoEmail).trim().toLowerCase() : null,
                String(entregaDireccion).trim(),
                String(entregaLocalidad || 'La Plata').trim(),
                entregaLatitud !== null && entregaLatitud !== undefined ? Number(entregaLatitud) : null,
                entregaLongitud !== null && entregaLongitud !== undefined ? Number(entregaLongitud) : null,
                entregaHorarioNotas ? String(entregaHorarioNotas).trim() : null,
                qty,
                kilosTot,
                pUnitNeto,
                ivaPct,
                pUnitFinal,
                totNeto,
                totFinal,
                calcBen.cajas_con_beneficio_preventa,
                calcBen.descuento_preventa_pct,
                calcBen.descuento_volumen_pct,
                calcBen.ahorro_beneficios_total,
                calcBen.modo_facturacion_aplicado,
                calcBen.monto_facturable_productor_neto,
                calcBen.monto_facturable_productor_iva,
                calcBen.monto_facturable_productor_final,
                calcBen.monto_facturable_lamda_neto,
                calcBen.monto_facturable_lamda_iva,
                calcBen.monto_facturable_lamda_final,
                modPagoNorm,
                pctSena,
                montoSena,
                montoSaldo,
                escalonNombre,
                comisionCaja,
                venceActual,
                habilitadaPagar,
                habilitadaAt,
                estadoOrdenInit,
                estadoPagoInit
            ]
        );
        const orden = insOrd.rows[0];

        // Generar hitos de pago en pool_orden_pagos según la modalidad y regla de garantía
        const estadoHitoInicial = habilitarAhoraPorRegla
            ? 'EXIGIBLE'
            : (bloqueadoEsperandoCupo ? 'BLOQUEADO_ESPERANDO_CUPO' : 'BLOQUEADO_ESPERANDO_GUIA');
        const hitosCreados = [];
        if (modPagoNorm === 'PAGO_ANTICIPADO_TOTAL') {
            const h1 = await client.query(
                `INSERT INTO public.pool_orden_pagos (orden_id, campana_id, tipo_hito, numero_hito, monto_final, estado, exigible_desde, vence_at)
                 VALUES ($1,$2,'ANTICIPADO_100',1,$3,$4,$5,$6) RETURNING *`,
                [orden.id, camp.id, totFinal, estadoHitoInicial, habilitarAhoraPorRegla ? new Date() : null, habilitarAhoraPorRegla ? venceInmediato : null]
            );
            hitosCreados.push(h1.rows[0]);
        } else if (modPagoNorm === 'RESERVA_CON_SENA') {
            const h1 = await client.query(
                `INSERT INTO public.pool_orden_pagos (orden_id, campana_id, tipo_hito, numero_hito, monto_final, estado, exigible_desde, vence_at)
                 VALUES ($1,$2,'SENA',1,$3,$4,$5,$6) RETURNING *`,
                [orden.id, camp.id, montoSena, estadoHitoInicial, habilitarAhoraPorRegla ? new Date() : null, habilitarAhoraPorRegla ? venceInmediato : null]
            );
            const h2 = await client.query(
                `INSERT INTO public.pool_orden_pagos (orden_id, campana_id, tipo_hito, numero_hito, monto_final, estado)
                 VALUES ($1,$2,'SALDO_ARRIBO',2,$3,'BLOQUEADO_ESPERANDO_ARRIBO') RETURNING *`,
                [orden.id, camp.id, montoSaldo]
            );
            hitosCreados.push(h1.rows[0], h2.rows[0]);
        } else {
            const h1 = await client.query(
                `INSERT INTO public.pool_orden_pagos (orden_id, campana_id, tipo_hito, numero_hito, monto_final, estado)
                 VALUES ($1,$2,'PAGO_ARRIBO_100',1,$3,'BLOQUEADO_ESPERANDO_ARRIBO') RETURNING *`,
                [orden.id, camp.id, totFinal]
            );
            hitosCreados.push(h1.rows[0]);
        }

        // En V1 mantiene transición a CUPO_ALCANZADO_ABIERTA; en Ola 1 AL_COMPLETAR_CUPO dispara CUPO_CONFIRMADO_INTEGRANDO_SENAS
        const alcanzoMinimo = nuevoTotalCajas >= Number(camp.cupo_minimo_cajas);
        let nuevoEstadoCamp = (camp.estado === 'PUBLICADA' && alcanzoMinimo)
            ? 'CUPO_ALCANZADO_ABIERTA'
            : camp.estado;

        await client.query(
            `UPDATE public.pool_campanas
             SET cajas_reservadas_activas = $2,
                 estado = $3,
                 updated_at = NOW()
             WHERE id = $1`,
            [camp.id, nuevoTotalCajas, nuevoEstadoCamp]
        );

        if (dispararDesbloqueoCupo) {
            await PoolOla1.desbloquearHitosSenaAlCompletarCupo(client, camp.id, {
                motivo: `Cupo mínimo alcanzado (${nuevoTotalCajas}/${camp.cupo_minimo_cajas} cajas)`,
                actorTipo: 'SISTEMA',
                actorNombre: 'Motor de Garantías Pool LAMDA'
            });
            nuevoEstadoCamp = 'CUPO_CONFIRMADO_INTEGRANDO_SENAS';
        }

        const tokenTracking = await crearTokenAcceso(client, {
            rol: 'TRACKING_ORDEN',
            campanaId: camp.id,
            ordenId: orden.id,
            prospectoId: finalProspectoId,
            destinatarioLabel: orden.comprador_nombre_fantasia || orden.comprador_razon_social,
            destinatarioContacto: waCanon,
            permisos: ['VER_TRACKING', 'SUBIR_COMPROBANTE'],
            expiresDays: 90
        });

        await registrarEventoAuditoria(client, {
            campanaId: camp.id,
            ordenId: orden.id,
            actorTipo: tipoComprador === 'CLIENTE_B2B' ? 'CLIENTE_B2B' : 'PROSPECTO',
            actorId: bunkerClienteId || finalProspectoId || cuitClean,
            actorNombre: orden.comprador_nombre_fantasia || orden.comprador_razon_social,
            tipoEvento: 'RESERVA_REGISTRADA',
            entidadAfectada: 'ORDEN',
            estadoNuevo: estadoOrdenInit,
            visibleCliente: true,
            tituloVisibleCliente: `Compra confirmada (${escalonNombre}) por ${qty} caja(s) (${kilosTot} kg)`,
            payload: {
                cantidad_cajas: qty,
                total_final: totFinal,
                modalidad_pago: modPagoNorm,
                cajas_pool_acumuladas: nuevoTotalCajas
            },
            ipOrigen: actorIp,
            userAgent: actorUserAgent
        });

        if (visitorKey) {
            await client.query(
                `UPDATE public.pool_vistas_campana SET reservo = TRUE WHERE campana_id = $1 AND visitor_key = $2`,
                [camp.id, String(visitorKey)]
            );
        }

        return {
            orden: { ...orden, hitos_pago: hitosCreados },
            campana_estado: nuevoEstadoCamp,
            cajas_reservadas_activas: nuevoTotalCajas,
            tracking: tokenTracking
        };
    });

    return resTx;
}

async function cancelarOrdenPorCliente(db, ordenId, actorInfo = {}) {
    return ejecutarTransaccion(async (client) => {
        const ordRes = await client.query(`SELECT * FROM public.pool_ordenes WHERE id = $1 FOR UPDATE`, [Number(ordenId)]);
        if (ordRes.rowCount === 0) throw crearErrorHttp(404, 'Orden no encontrada.');
        const ord = ordRes.rows[0];
        if (!['RESERVADA', 'ESPERANDO_HABILITACION_PAGO', 'ESPERANDO_CARGA_TRANSPORTE'].includes(ord.estado)) {
            throw crearErrorHttp(409, 'Solo podés cancelar una reserva antes de que el pool pase a etapa de cobro.');
        }

        const campRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [ord.campana_id]);
        const camp = campRes.rows[0];
        if (!['PUBLICADA', 'CUPO_ALCANZADO_ABIERTA', 'PUBLICADA_PREVENTA', 'EN_DECISION_CORTE'].includes(camp.estado)) {
            throw crearErrorHttp(409, `No se puede cancelar la orden en el estado actual de la campaña (${camp.estado}).`);
        }

        await client.query(
            `UPDATE public.pool_ordenes SET estado = 'CANCELADA_POR_CLIENTE', updated_at = NOW() WHERE id = $1`,
            [ord.id]
        );

        const nuevoTotal = Math.max(0, Number(camp.cajas_reservadas_activas) - Number(ord.cantidad_cajas));
        const nuevoEstadoCamp = (camp.estado === 'CUPO_ALCANZADO_ABIERTA' && nuevoTotal < Number(camp.cupo_minimo_cajas))
            ? 'PUBLICADA'
            : camp.estado;

        await client.query(
            `UPDATE public.pool_campanas SET cajas_reservadas_activas = $2, estado = $3, updated_at = NOW() WHERE id = $1`,
            [camp.id, nuevoTotal, nuevoEstadoCamp]
        );

        await registrarEventoAuditoria(client, {
            campanaId: camp.id,
            ordenId: ord.id,
            actorTipo: actorInfo.actorTipo || 'CLIENTE_B2B',
            actorId: actorInfo.actorId,
            actorNombre: actorInfo.actorNombre || ord.comprador_razon_social,
            tipoEvento: 'RESERVA_CANCELADA_POR_CLIENTE',
            entidadAfectada: 'ORDEN',
            estadoAnterior: ord.estado,
            estadoNuevo: 'CANCELADA_POR_CLIENTE',
            visibleCliente: true,
            tituloVisibleCliente: 'Reserva cancelada antes del cierre del pool',
            payload: { cajas_devueltas: ord.cantidad_cajas }
        });

        return { ok: true, cajas_reservadas_activas: nuevoTotal, campana_estado: nuevoEstadoCamp };
    });
}

/**
 * Permite al comercio (B2B o Prospecto vía token) sumar o bajar cajas o actualizar entrega
 * sobre su participación activa mientras el lote siga abierto (RESERVADA).
 */
async function modificarReservaOrden(db, ordenId, {
    cantidadCajas,
    domicilioId = undefined,
    entregaDireccion = undefined,
    entregaLocalidad = undefined,
    entregaLatitud = undefined,
    entregaLongitud = undefined,
    actorTipo = 'CLIENTE_B2B',
    actorId = null,
    actorNombre = 'Cliente'
} = {}) {
    const qty = parseInt(cantidadCajas, 10);
    if (!Number.isInteger(qty) || qty <= 0) {
        throw crearErrorHttp(400, 'La cantidad de cajas debe ser un entero positivo.');
    }

    return ejecutarTransaccion(async (client) => {
        const ordRes = await client.query(`SELECT * FROM public.pool_ordenes WHERE id = $1 FOR UPDATE`, [Number(ordenId)]);
        if (ordRes.rowCount === 0) throw crearErrorHttp(404, 'Reserva no encontrada.');
        const ord = ordRes.rows[0];

        if (!['RESERVADA', 'ESPERANDO_HABILITACION_PAGO', 'ESPERANDO_CARGA_TRANSPORTE'].includes(ord.estado)) {
            throw crearErrorHttp(409, 'La reserva ya no puede modificarse porque el lote pasó a etapa de pago.');
        }

        const campRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [ord.campana_id]);
        if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
        const camp = campRes.rows[0];

        if (!['PUBLICADA', 'CUPO_ALCANZADO_ABIERTA', 'PUBLICADA_PREVENTA'].includes(camp.estado)) {
            throw crearErrorHttp(409, `Esta compra grupal ya cerró (${camp.estado}).`);
        }
        if (camp.fecha_corte_efectiva && new Date(camp.fecha_corte_efectiva).getTime() <= Date.now()) {
            throw crearErrorHttp(409, 'La fecha de corte de esta compra grupal ya venció.');
        }

        const cantAnterior = Number(ord.cantidad_cajas);
        const delta = qty - cantAnterior;
        const nuevoTotalCajas = Math.max(0, Number(camp.cajas_reservadas_activas) + delta);

        if (camp.cupo_maximo_cajas !== null && camp.cupo_maximo_cajas !== undefined && nuevoTotalCajas > Number(camp.cupo_maximo_cajas)) {
            const disponibles = Math.max(0, Number(camp.cupo_maximo_cajas) - Number(camp.cajas_reservadas_activas));
            throw crearErrorHttp(409, `Cupo máximo alcanzado. Quedan únicamente ${disponibles} caja(s) disponibles para sumar.`, {
                code: 'CUPO_INSUFICIENTE',
                disponibles
            });
        }

        const cajasAntes = Math.max(0, Number(camp.cajas_reservadas_activas || 0) - cantAnterior);
        const calcBen = PoolOla1.calcularPrecioOrdenConBeneficios(camp, {
            modalidadPago: ord.modalidad_pago || 'PAGO_ANTICIPADO_TOTAL',
            cantidadCajas: qty,
            cajasReservadasAntesDeEstaOrden: cajasAntes
        });

        const kilosTot = round2(qty * Number(camp.peso_neto_caja_kg));
        const totNeto = calcBen.total_neto;
        const totFinal = calcBen.total_final;
        const modPagoOrd = ord.modalidad_pago || 'PAGO_ANTICIPADO_TOTAL';
        const pctSenaOrd = Number(ord.porcentaje_sena_aplicado || (modPagoOrd === 'RESERVA_CON_SENA' ? Number(camp.porcentaje_sena || 30) : (modPagoOrd === 'PAGO_ANTICIPADO_TOTAL' ? 100 : 0)));
        const montoSena = modPagoOrd === 'RESERVA_CON_SENA'
            ? round2((totFinal * pctSenaOrd) / 100)
            : (modPagoOrd === 'PAGO_ANTICIPADO_TOTAL' ? totFinal : 0);
        const montoSaldo = round2(totFinal - montoSena);

        const dirFinal = entregaDireccion !== undefined && String(entregaDireccion).trim()
            ? String(entregaDireccion).trim()
            : ord.entrega_direccion;
        const locFinal = entregaLocalidad !== undefined && String(entregaLocalidad).trim()
            ? String(entregaLocalidad).trim()
            : ord.entrega_localidad;
        const domFinal = domicilioId !== undefined
            ? (domicilioId ? Number(domicilioId) : null)
            : ord.domicilio_id;
        const latFinal = entregaLatitud !== undefined ? entregaLatitud : ord.entrega_latitud;
        const lngFinal = entregaLongitud !== undefined ? entregaLongitud : ord.entrega_longitud;

        const updOrd = await client.query(
            `UPDATE public.pool_ordenes
             SET cantidad_cajas = $2,
                 kilos_totales = $3,
                 precio_plano_unitario_neto = $4,
                 precio_plano_unitario_final = $5,
                 total_neto = $6,
                 total_final = $7,
                 monto_sena_final = $8,
                 monto_saldo_final = $9,
                 cajas_con_beneficio_preventa = $10,
                 descuento_preventa_pct = $11,
                 descuento_volumen_pct = $12,
                 ahorro_beneficios_total = $13,
                 monto_facturable_productor_neto = $14,
                 monto_facturable_productor_iva = $15,
                 monto_facturable_productor_final = $16,
                 monto_facturable_lamda_neto = $17,
                 monto_facturable_lamda_iva = $18,
                 monto_facturable_lamda_final = $19,
                 domicilio_id = $20,
                 entrega_direccion = $21,
                 entrega_localidad = $22,
                 entrega_latitud = $23,
                 entrega_longitud = $24,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [
                ord.id, qty, kilosTot,
                calcBen.precio_unitario_neto, calcBen.precio_unitario_final,
                totNeto, totFinal, montoSena, montoSaldo,
                calcBen.cajas_con_beneficio_preventa, calcBen.descuento_preventa_pct,
                calcBen.descuento_volumen_pct, calcBen.ahorro_beneficios_total,
                calcBen.monto_facturable_productor_neto, calcBen.monto_facturable_productor_iva, calcBen.monto_facturable_productor_final,
                calcBen.monto_facturable_lamda_neto, calcBen.monto_facturable_lamda_iva, calcBen.monto_facturable_lamda_final,
                domFinal, dirFinal, locFinal, latFinal, lngFinal
            ]
        );

        // Recalcular hitos de pago en pool_orden_pagos (solo hitos aún no acreditados)
        await client.query(
            `UPDATE public.pool_orden_pagos
             SET monto_final = CASE
                 WHEN tipo_hito = 'SENA' THEN $2
                 WHEN tipo_hito = 'SALDO_ARRIBO' THEN $3
                 WHEN tipo_hito IN ('ANTICIPADO_100', 'PAGO_ARRIBO_100') THEN $4
                 ELSE monto_final
             END,
             updated_at = NOW()
             WHERE orden_id = $1
               AND estado IN ('BLOQUEADO_ESPERANDO_CUPO','BLOQUEADO_ESPERANDO_GUIA','BLOQUEADO_ESPERANDO_ARRIBO','EXIGIBLE','RECHAZADO')`,
            [ord.id, montoSena, montoSaldo, totFinal]
        );

        const alcanzoMinimo = nuevoTotalCajas >= Number(camp.cupo_minimo_cajas);
        const esV2 = camp.estado === 'PUBLICADA_PREVENTA';
        let nuevoEstadoCamp = esV2
            ? camp.estado
            : (alcanzoMinimo ? 'CUPO_ALCANZADO_ABIERTA' : 'PUBLICADA');

        await client.query(
            `UPDATE public.pool_campanas
             SET cajas_reservadas_activas = $2,
                 estado = $3,
                 updated_at = NOW()
             WHERE id = $1`,
            [camp.id, nuevoTotalCajas, nuevoEstadoCamp]
        );

        const reglaSena = camp.regla_activacion_sena || 'CONTRA_GUIA_TRANSPORTE';
        if (reglaSena === 'AL_COMPLETAR_CUPO' && (nuevoTotalCajas + Number(camp.cajas_garantizadas_absorcion_lamda || 0) >= Number(camp.cupo_minimo_cajas || 1))) {
            await PoolOla1.desbloquearHitosSenaAlCompletarCupo(client, camp.id, {
                motivo: `Cupo mínimo alcanzado tras actualizar reserva (${nuevoTotalCajas}/${camp.cupo_minimo_cajas} cajas)`,
                actorTipo: 'SISTEMA',
                actorNombre: 'Motor de Garantías Pool LAMDA'
            });
            nuevoEstadoCamp = 'CUPO_CONFIRMADO_INTEGRANDO_SENAS';
        }

        await registrarEventoAuditoria(client, {
            campanaId: camp.id,
            ordenId: ord.id,
            actorTipo,
            actorId: actorId || ord.bunker_cliente_id || ord.prospecto_id || ord.comprador_cuit,
            actorNombre: actorNombre || ord.comprador_nombre_fantasia || ord.comprador_razon_social,
            tipoEvento: 'RESERVA_MODIFICADA',
            entidadAfectada: 'ORDEN',
            estadoAnterior: ord.estado,
            estadoNuevo: ord.estado,
            visibleCliente: true,
            tituloVisibleCliente: `Reserva actualizada: ${cantAnterior} → ${qty} caja(s)`,
            payload: {
                cantidad_anterior: cantAnterior,
                cantidad_nueva: qty,
                total_final_anterior: Number(ord.total_final),
                total_final_nuevo: totFinal,
                cajas_pool_acumuladas: nuevoTotalCajas
            }
        });

        if (nuevoEstadoCamp !== camp.estado) {
            await registrarEventoAuditoria(client, {
                campanaId: camp.id,
                actorTipo: 'SISTEMA',
                actorNombre: 'Motor Pool LAMDA',
                tipoEvento: alcanzoMinimo ? 'CUPO_MINIMO_ALCANZADO' : 'CUPO_MINIMO_REABIERTO',
                entidadAfectada: 'CAMPANA',
                estadoAnterior: camp.estado,
                estadoNuevo: nuevoEstadoCamp,
                payload: { cajas_reservadas: nuevoTotalCajas, cupo_minimo: camp.cupo_minimo_cajas }
            });
        }

        return {
            orden: updOrd.rows[0],
            campana_estado: nuevoEstadoCamp,
            cajas_reservadas_activas: nuevoTotalCajas
        };
    });
}

/**
 * Cierre anticipado manual (CUPO_ALCANZADO_ABIERTA -> CONFIRMADA_EN_COBRO)
 * o cierre excepcional desde EN_DECISION_CORTE.
 */
async function cerrarRondaACobro(db, campanaId, { motivoExcepcion = '' } = {}, usuario = {}) {
    return ejecutarTransaccion(async (client) => {
        const campRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [Number(campanaId)]);
        if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
        const camp = campRes.rows[0];

        const esCupoAlcanzado = camp.estado === 'CUPO_ALCANZADO_ABIERTA';
        const esExcepcionCorte = camp.estado === 'EN_DECISION_CORTE' || (camp.estado === 'PUBLICADA' && Number(camp.cajas_reservadas_activas) >= Number(camp.cupo_minimo_cajas));
        if (!esCupoAlcanzado && !esExcepcionCorte) {
            throw crearErrorHttp(409, `No se puede pasar a cobro desde estado ${camp.estado} (cajas: ${camp.cajas_reservadas_activas}/${camp.cupo_minimo_cajas}).`);
        }
        if (camp.estado === 'EN_DECISION_CORTE' && String(motivoExcepcion || '').trim().length < 5) {
            throw crearErrorHttp(400, 'Indicá el motivo de cierre excepcional sin alcanzar el mínimo.');
        }

        const updCamp = await client.query(
            `UPDATE public.pool_campanas SET estado = 'CONFIRMADA_EN_COBRO', updated_at = NOW() WHERE id = $1 RETURNING *`,
            [camp.id]
        );

        // Crear registro inicial del envío troncal si no existe
        const cotRes = await client.query(
            `SELECT id, transportista_id FROM public.pool_flete_cotizaciones WHERE id = $1`,
            [camp.cotizacion_flete_aprobada_id]
        );
        if (cotRes.rowCount > 0) {
            await client.query(
                `INSERT INTO public.pool_envios_troncales (campana_id, cotizacion_aprobada_id, transportista_id, estado)
                 VALUES ($1,$2,$3,'PENDIENTE_RETIRO')
                 ON CONFLICT (campana_id) DO NOTHING`,
                [camp.id, cotRes.rows[0].id, cotRes.rows[0].transportista_id]
            );
        }

        const ordUpd = await client.query(
            `UPDATE public.pool_ordenes
             SET estado = 'PENDIENTE_PAGO', estado_pago = 'PENDIENTE_COMPROBANTE', updated_at = NOW()
             WHERE campana_id = $1 AND estado = 'RESERVADA'
             RETURNING id, codigo_orden, comprador_nombre_fantasia, comprador_razon_social`,
            [camp.id]
        );

        await registrarEventoAuditoria(client, {
            campanaId: camp.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'POOL_CONFIRMADO_EN_COBRO',
            entidadAfectada: 'CAMPANA',
            estadoAnterior: camp.estado,
            estadoNuevo: 'CONFIRMADA_EN_COBRO',
            payload: { ordenes_habilitadas: ordUpd.rowCount, motivo_excepcion: motivoExcepcion || null }
        });

        for (const o of ordUpd.rows) {
            await registrarEventoAuditoria(client, {
                campanaId: camp.id,
                ordenId: o.id,
                actorTipo: 'SISTEMA',
                actorNombre: 'Motor Pool LAMDA',
                tipoEvento: 'PAGO_HABILITADO',
                entidadAfectada: 'ORDEN',
                estadoAnterior: 'RESERVADA',
                estadoNuevo: 'PENDIENTE_PAGO',
                visibleCliente: true,
                tituloVisibleCliente: 'Pool confirmado — Datos bancarios del productor habilitados para transferir'
            });
        }

        return { campana: updCamp.rows[0], ordenes_habilitadas: ordUpd.rows };
    });
}

async function prorrogarCampana(db, campanaId, { nuevaFechaCorte, motivo = '' }, usuario = {}) {
    if (!nuevaFechaCorte || new Date(nuevaFechaCorte).getTime() <= Date.now()) {
        throw crearErrorHttp(400, 'La nueva fecha de corte debe ser futura.');
    }
    return ejecutarTransaccion(async (client) => {
        const campRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [Number(campanaId)]);
        if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
        const c = campRes.rows[0];
        if (!['PUBLICADA', 'CUPO_ALCANZADO_ABIERTA', 'EN_DECISION_CORTE'].includes(c.estado)) {
            throw crearErrorHttp(409, `No se puede prorrogar en estado ${c.estado}.`);
        }
        const nextEstado = Number(c.cajas_reservadas_activas) >= Number(c.cupo_minimo_cajas) ? 'CUPO_ALCANZADO_ABIERTA' : 'PUBLICADA';
        const upd = await client.query(
            `UPDATE public.pool_campanas
             SET fecha_corte_efectiva = $2,
                 cantidad_prorrogas = cantidad_prorrogas + 1,
                 estado = $3,
                 updated_at = NOW()
             WHERE id = $1 RETURNING *`,
            [c.id, new Date(nuevaFechaCorte), nextEstado]
        );
        await registrarEventoAuditoria(client, {
            campanaId: c.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'CAMPANA_PRORROGADA',
            entidadAfectada: 'CAMPANA',
            estadoAnterior: c.estado,
            estadoNuevo: nextEstado,
            visibleCliente: true,
            tituloVisibleCliente: `Ronda prorrogada hasta ${new Date(nuevaFechaCorte).toLocaleDateString('es-AR')}`,
            payload: { nueva_fecha_corte: nuevaFechaCorte, motivo }
        });
        return upd.rows[0];
    });
}

async function cancelarCampanaSinCupo(db, campanaId, { motivo = 'No alcanzó cupo mínimo', tipo = 'CANCELADA_SIN_CUPO' } = {}, usuario = {}) {
    const estadoFinal = tipo === 'CANCELADA_ADMINISTRATIVA' ? 'CANCELADA_ADMINISTRATIVA' : 'CANCELADA_SIN_CUPO';
    return ejecutarTransaccion(async (client) => {
        const campRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [Number(campanaId)]);
        if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
        const c = campRes.rows[0];

        const pagadas = await client.query(
            `SELECT COUNT(*)::int AS cnt FROM public.pool_ordenes WHERE campana_id = $1 AND liberado_para_despacho = TRUE`,
            [c.id]
        );
        if ((pagadas.rows[0]?.cnt || 0) > 0) {
            throw crearErrorHttp(409, 'Existen órdenes ya liberadas/acreditadas; no se puede cancelar automáticamente sin gestionar devoluciones.');
        }

        const upd = await client.query(
            `UPDATE public.pool_campanas SET estado = $2, cajas_reservadas_activas = 0, updated_at = NOW() WHERE id = $1 RETURNING *`,
            [c.id, estadoFinal]
        );
        const ordUpd = await client.query(
            `UPDATE public.pool_ordenes
             SET estado = 'CANCELADA_POOL_NO_COMPLETADO', updated_at = NOW()
             WHERE campana_id = $1 AND estado NOT IN ('CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO')
             RETURNING id`,
            [c.id]
        );
        await registrarEventoAuditoria(client, {
            campanaId: c.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'CAMPANA_CANCELADA',
            entidadAfectada: 'CAMPANA',
            estadoAnterior: c.estado,
            estadoNuevo: estadoFinal,
            payload: { motivo, ordenes_canceladas: ordUpd.rowCount }
        });
        for (const o of ordUpd.rows) {
            await registrarEventoAuditoria(client, {
                campanaId: c.id,
                ordenId: o.id,
                actorTipo: 'SISTEMA',
                actorNombre: 'Motor Pool LAMDA',
                tipoEvento: 'ORDEN_CANCELADA_SIN_CUPO',
                entidadAfectada: 'ORDEN',
                estadoNuevo: 'CANCELADA_POOL_NO_COMPLETADO',
                visibleCliente: true,
                tituloVisibleCliente: `Ronda cerrada sin completar cupo mínimo (${motivo}) — Sin cargo`
            });
        }
        return upd.rows[0];
    });
}

/**
 * Cancela por falta de pago una orden no liberada antes del despacho.
 * Libera las cajas reservadas y, si se solicita y la campaña aún está en cobro, reabre cupo.
 */
async function cancelarOrdenPorFaltaDePago(db, ordenId, {
    motivo = '',
    reabrirCupo = false,
    nuevaFechaCorteReapertura = null
} = {}, usuario = {}) {
    const motivoClean = String(motivo || '').trim();
    if (motivoClean.length < 5) {
        throw crearErrorHttp(400, 'Indicá el motivo de cancelación por falta de pago (mínimo 5 caracteres).');
    }

    return ejecutarTransaccion(async (client) => {
        const ordRes = await client.query(`SELECT * FROM public.pool_ordenes WHERE id = $1::bigint FOR UPDATE`, [Number(ordenId)]);
        if (ordRes.rowCount === 0) throw crearErrorHttp(404, 'Orden no encontrada.');
        const o = ordRes.rows[0];

        if (ESTADOS_ORDEN_INACTIVOS.has(o.estado)) {
            throw crearErrorHttp(409, `La orden ${o.codigo_orden} ya se encuentra en estado ${o.estado}.`);
        }
        if (o.liberado_para_despacho) {
            throw crearErrorHttp(409, `No se puede cancelar por falta de pago: la orden ${o.codigo_orden} ya fue liberada para despacho.`);
        }
        if (Number(o.cajas_entregadas || 0) > 0 || o.id_ruta_lamda) {
            throw crearErrorHttp(409, `La orden ${o.codigo_orden} ya tiene logística asignada o entregas registradas.`);
        }

        const campRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1::bigint FOR UPDATE`, [o.campana_id]);
        const c = campRes.rows[0];

        const ordUpd = await client.query(
            `UPDATE public.pool_ordenes
             SET estado = 'CANCELADA_FALTA_DE_PAGO',
                 estado_pago = 'RECHAZADO',
                 motivo_cancelacion = $2::text,
                 cancelada_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1::bigint
             RETURNING *`,
            [o.id, motivoClean]
        );

        const sumRes = await client.query(
            `SELECT COALESCE(SUM(cantidad_cajas), 0)::int AS activas
             FROM public.pool_ordenes
             WHERE campana_id = $1::bigint
               AND estado NOT IN ('CANCELADA_POR_CLIENTE', 'CANCELADA_POOL_NO_COMPLETADO', 'CANCELADA_FALTA_DE_PAGO')`,
            [c.id]
        );
        const nuevasActivas = Number(sumRes.rows[0]?.activas || 0);

        let nuevoEstadoCamp = c.estado;
        let nuevaFechaCorte = c.fecha_corte_efectiva;
        if (reabrirCupo && c.estado === 'CONFIRMADA_EN_COBRO') {
            nuevoEstadoCamp = nuevasActivas >= Number(c.cupo_minimo_cajas || 1) ? 'CUPO_ALCANZADO_ABIERTA' : 'PUBLICADA';
            if (nuevaFechaCorteReapertura) {
                nuevaFechaCorte = new Date(nuevaFechaCorteReapertura);
            } else if (!nuevaFechaCorte || new Date(nuevaFechaCorte).getTime() <= Date.now()) {
                nuevaFechaCorte = new Date(Date.now() + 48 * 3600 * 1000);
            }
        }

        const campUpd = await client.query(
            `UPDATE public.pool_campanas
             SET cajas_reservadas_activas = $2::int,
                 estado = $3::text,
                 fecha_corte_efectiva = $4::timestamptz,
                 updated_at = NOW()
             WHERE id = $1::bigint
             RETURNING *`,
            [c.id, nuevasActivas, nuevoEstadoCamp, nuevaFechaCorte]
        );

        await registrarEventoAuditoria(client, {
            campanaId: c.id,
            ordenId: o.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id || 1,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'ORDEN_CANCELADA_FALTA_DE_PAGO',
            entidadAfectada: 'ORDEN',
            estadoAnterior: o.estado,
            estadoNuevo: 'CANCELADA_FALTA_DE_PAGO',
            visibleCliente: true,
            tituloVisibleCliente: `Reserva caída por falta de acreditación de pago (${motivoClean})`,
            payload: {
                cajas_liberadas: Number(o.cantidad_cajas),
                nuevas_cajas_reservadas_activas: nuevasActivas,
                cupo_reabierto: Boolean(reabrirCupo && c.estado === 'CONFIRMADA_EN_COBRO'),
                motivo: motivoClean
            }
        });

        return {
            orden: ordUpd.rows[0],
            campana: campUpd.rows[0],
            cajas_liberadas: Number(o.cantidad_cajas)
        };
    });
}

/**
 * Reúne destinatarios omnicanal (WhatsApp y Email) de los compradores activos de una campaña.
 */
async function obtenerContactosReservantesCampana(db, campanaId) {
    const r = await db.query(
        `SELECT o.id AS orden_id, o.codigo_orden, o.comprador_razon_social,
                o.contacto_whatsapp, o.contacto_email,
                bc.whatsapp_facturas AS bc_wa, bc.email_facturas AS bc_email, bc.email_portal AS bc_email_portal
         FROM public.pool_ordenes o
         LEFT JOIN public.bunker_clientes bc ON bc.id = o.bunker_cliente_id
         WHERE o.campana_id = $1::bigint
           AND o.estado NOT IN ('CANCELADA_POR_CLIENTE', 'CANCELADA_POOL_NO_COMPLETADO', 'CANCELADA_FALTA_DE_PAGO')
         ORDER BY o.id ASC`,
        [Number(campanaId)]
    );

    const waSet = new Set();
    const emailSet = new Set();
    for (const row of r.rows) {
        [row.contacto_whatsapp, row.bc_wa]
            .filter(Boolean)
            .forEach(tel => {
                const s = String(tel).trim();
                if (s.replace(/\D/g, '').length >= 8) waSet.add(s);
            });
        [row.contacto_email, row.bc_email, row.bc_email_portal]
            .filter(Boolean)
            .forEach(em => {
                const s = String(em).trim();
                if (s.includes('@')) emailSet.add(s);
            });
    }
    return {
        ordenes_activas: r.rows.length,
        whatsapps: Array.from(waSet),
        emails: Array.from(emailSet)
    };
}

async function registrarComprobantePagoOrden(db, ordenId, { archivoId, referencia = '', actorTipo = 'CLIENTE_B2B', actorNombre = 'Cliente' }) {
    return ejecutarTransaccion(async (client) => {
        const ordRes = await client.query(`SELECT * FROM public.pool_ordenes WHERE id = $1 FOR UPDATE`, [Number(ordenId)]);
        if (ordRes.rowCount === 0) throw crearErrorHttp(404, 'Orden no encontrada.');
        const ord = ordRes.rows[0];
        if (!['PENDIENTE_PAGO', 'COMPROBANTE_EN_REVISION'].includes(ord.estado)) {
            throw crearErrorHttp(409, `La orden no admite carga de comprobante en estado ${ord.estado}.`);
        }

        const upd = await client.query(
            `UPDATE public.pool_ordenes
             SET estado = 'COMPROBANTE_EN_REVISION',
                 estado_pago = 'COMPROBANTE_SUBIDO',
                 comprobante_archivo_id = $2,
                 comprobante_referencia = $3,
                 comprobante_subido_at = NOW(),
                 motivo_rechazo_pago = NULL,
                 updated_at = NOW()
             WHERE id = $1 RETURNING *`,
            [ord.id, Number(archivoId), referencia ? String(referencia).trim() : null]
        );

        await registrarEventoAuditoria(client, {
            campanaId: ord.campana_id,
            ordenId: ord.id,
            actorTipo,
            actorNombre,
            tipoEvento: 'COMPROBANTE_PAGO_SUBIDO',
            entidadAfectada: 'ORDEN',
            estadoAnterior: ord.estado,
            estadoNuevo: 'COMPROBANTE_EN_REVISION',
            visibleCliente: true,
            tituloVisibleCliente: 'Comprobante de transferencia cargado — Esperando validación del productor',
            archivoId: Number(archivoId),
            payload: { referencia: referencia || null }
        });

        return upd.rows[0];
    });
}

/**
 * Validación de pago por el Productor (LIBERAR_PAGO | LIBERAR_CTA_CTE | RECHAZAR).
 */
async function validarPagoPorProductor(db, campanaId, ordenId, { accion, motivo = '', facturaNro = '' }, productorNombre = 'Productor') {
    const acc = String(accion || '').trim().toUpperCase();
    if (!['LIBERAR_PAGO', 'LIBERAR_CTA_CTE', 'RECHAZAR'].includes(acc)) {
        throw crearErrorHttp(400, 'Acción inválida (LIBERAR_PAGO, LIBERAR_CTA_CTE o RECHAZAR).');
    }
    if (acc === 'RECHAZAR' && String(motivo || '').trim().length < 5) {
        throw crearErrorHttp(400, 'Indicá el motivo de observación del comprobante.');
    }

    return ejecutarTransaccion(async (client) => {
        const ordRes = await client.query(
            `SELECT * FROM public.pool_ordenes WHERE id = $1 AND campana_id = $2 FOR UPDATE`,
            [Number(ordenId), Number(campanaId)]
        );
        if (ordRes.rowCount === 0) throw crearErrorHttp(404, 'Orden no encontrada para esta campaña.');
        const ord = ordRes.rows[0];

        if (acc === 'RECHAZAR') {
            const upd = await client.query(
                `UPDATE public.pool_ordenes
                 SET estado = 'PENDIENTE_PAGO',
                     estado_pago = 'RECHAZADO',
                     liberado_para_despacho = FALSE,
                     motivo_rechazo_pago = $2,
                     updated_at = NOW()
                 WHERE id = $1 RETURNING *`,
                [ord.id, String(motivo).trim()]
            );
            await registrarEventoAuditoria(client, {
                campanaId: ord.campana_id,
                ordenId: ord.id,
                actorTipo: 'PRODUCTOR',
                actorNombre: productorNombre,
                tipoEvento: 'COMPROBANTE_OBSERVADO_PRODUCTOR',
                entidadAfectada: 'ORDEN',
                estadoAnterior: ord.estado,
                estadoNuevo: 'PENDIENTE_PAGO',
                visibleCliente: true,
                tituloVisibleCliente: `Comprobante observado por productor: ${String(motivo).trim()}`,
                payload: { motivo }
            });
            return upd.rows[0];
        }

        const libTipo = acc === 'LIBERAR_CTA_CTE' ? 'CUENTA_CORRIENTE_PRODUCTOR' : 'PAGO_ACREDITADO';
        const estPago = acc === 'LIBERAR_CTA_CTE' ? 'CTA_CTE_AUTORIZADA' : 'ACREDITADO';

        const upd = await client.query(
            `UPDATE public.pool_ordenes
             SET estado = CASE WHEN estado IN ('RESERVADA','PENDIENTE_PAGO','COMPROBANTE_EN_REVISION') THEN 'PAGO_LIBERADO' ELSE estado END,
                 estado_pago = $2,
                 liberado_para_despacho = TRUE,
                 liberado_tipo = $3,
                 liberado_at = NOW(),
                 liberado_por_actor = 'PRODUCTOR',
                 liberado_motivo = COALESCE(NULLIF($4, ''), 'Validado por productor en panel'),
                 factura_productor_nro = COALESCE(NULLIF($5, ''), factura_productor_nro),
                 estado_logistico_lamda = CASE WHEN cajas_aprobadas_qc > 0 AND estado_logistico_lamda = 'BLOQUEADO_SIN_LIBERACION' THEN 'PENDIENTE_ASIGNAR' ELSE estado_logistico_lamda END,
                 updated_at = NOW()
             WHERE id = $1 RETURNING *`,
            [ord.id, estPago, libTipo, String(motivo || '').trim(), String(facturaNro || '').trim()]
        );

        await registrarEventoAuditoria(client, {
            campanaId: ord.campana_id,
            ordenId: ord.id,
            actorTipo: 'PRODUCTOR',
            actorNombre: productorNombre,
            tipoEvento: 'PAGO_LIBERADO_PRODUCTOR',
            entidadAfectada: 'ORDEN',
            estadoAnterior: ord.estado,
            estadoNuevo: upd.rows[0].estado,
            visibleCliente: true,
            tituloVisibleCliente: acc === 'LIBERAR_CTA_CTE'
                ? 'Cuenta corriente autorizada por productor — Liberado para despacho'
                : 'Pago acreditado por productor — Liberado para despacho',
            payload: { liberado_tipo: libTipo, factura_productor_nro: facturaNro || null }
        });

        return upd.rows[0];
    });
}

/**
 * Liberación asistida por operador LAMDA con motivo obligatorio y adjunto opcional.
 */
async function liberarOrdenAsistidoPorLamda(db, ordenId, { motivo = '', tipoConfirmacion = 'PAGO_ACREDITADO', archivoId = null }, usuario = {}) {
    const cleanMotivo = String(motivo || '').trim();
    if (cleanMotivo.length < 8) {
        throw crearErrorHttp(400, 'La liberación asistida requiere un motivo detallado (mínimo 8 caracteres).');
    }
    const estPago = tipoConfirmacion === 'CUENTA_CORRIENTE_PRODUCTOR' ? 'CTA_CTE_AUTORIZADA' : 'ACREDITADO';

    return ejecutarTransaccion(async (client) => {
        const ordRes = await client.query(`SELECT * FROM public.pool_ordenes WHERE id = $1 FOR UPDATE`, [Number(ordenId)]);
        if (ordRes.rowCount === 0) throw crearErrorHttp(404, 'Orden no encontrada.');
        const ord = ordRes.rows[0];
        if (ESTADOS_ORDEN_INACTIVOS.has(ord.estado)) {
            throw crearErrorHttp(409, 'No se puede liberar una orden cancelada.');
        }

        const upd = await client.query(
            `UPDATE public.pool_ordenes
             SET estado = CASE WHEN estado IN ('RESERVADA','PENDIENTE_PAGO','COMPROBANTE_EN_REVISION') THEN 'PAGO_LIBERADO' ELSE estado END,
                 estado_pago = $2,
                 liberado_para_despacho = TRUE,
                 liberado_tipo = 'LIBERACION_ASISTIDA_LAMDA',
                 liberado_at = NOW(),
                 liberado_por_actor = 'LAMDA_ASISTIDO',
                 liberado_motivo = $3,
                 liberado_evidencia_archivo_id = COALESCE($4, liberado_evidencia_archivo_id),
                 estado_logistico_lamda = CASE WHEN cajas_aprobadas_qc > 0 AND estado_logistico_lamda = 'BLOQUEADO_SIN_LIBERACION' THEN 'PENDIENTE_ASIGNAR' ELSE estado_logistico_lamda END,
                 updated_at = NOW()
             WHERE id = $1 RETURNING *`,
            [ord.id, estPago, cleanMotivo, archivoId ? Number(archivoId) : null]
        );

        await registrarEventoAuditoria(client, {
            campanaId: ord.campana_id,
            ordenId: ord.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'PAGO_LIBERADO_ASISTIDO_LAMDA',
            entidadAfectada: 'ORDEN',
            estadoAnterior: ord.estado,
            estadoNuevo: upd.rows[0].estado,
            visibleCliente: true,
            tituloVisibleCliente: 'Pago confirmado y liberado para despacho',
            archivoId: archivoId ? Number(archivoId) : null,
            payload: {
                liberado_por_actor: 'LAMDA_ASISTIDO',
                tipo_confirmacion: tipoConfirmacion,
                motivo: cleanMotivo
            }
        });

        return upd.rows[0];
    });
}

async function registrarEntregaATransportePorProductor(db, campanaId, { cajasDeclaradas = null, observaciones = '' }, productorNombre = 'Productor') {
    return ejecutarTransaccion(async (client) => {
        const campRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [Number(campanaId)]);
        if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
        const camp = campRes.rows[0];

        const envRes = await client.query(`SELECT * FROM public.pool_envios_troncales WHERE campana_id = $1 FOR UPDATE`, [camp.id]);
        if (envRes.rowCount === 0) throw crearErrorHttp(409, 'La campaña aún no tiene envío troncal habilitado (debe pasar a cobro primero).');
        const env = envRes.rows[0];

        const updEnv = await client.query(
            `UPDATE public.pool_envios_troncales
             SET estado = 'ENTREGADO_A_TRANSPORTE',
                 cajas_declaradas_origen = COALESCE($2, cajas_declaradas_origen),
                 fecha_entrega_origen = NOW(),
                 observaciones_recepcion = COALESCE(NULLIF($3, ''), observaciones_recepcion),
                 updated_at = NOW()
             WHERE id = $1 RETURNING *`,
            [env.id, cajasDeclaradas ? parseInt(cajasDeclaradas, 10) : camp.cajas_reservadas_activas, observaciones]
        );

        await client.query(
            `UPDATE public.pool_campanas SET estado = 'LISTA_PARA_DESPACHO', updated_at = NOW()
             WHERE id = $1 AND estado = 'CONFIRMADA_EN_COBRO'`,
            [camp.id]
        );

        await registrarEventoAuditoria(client, {
            campanaId: camp.id,
            envioTroncalId: env.id,
            actorTipo: 'PRODUCTOR',
            actorNombre: productorNombre,
            tipoEvento: 'LOTE_ENTREGADO_A_TRANSPORTE',
            entidadAfectada: 'ENVIO_TRONCAL',
            estadoAnterior: env.estado,
            estadoNuevo: 'ENTREGADO_A_TRANSPORTE',
            payload: { cajas_declaradas: updEnv.rows[0].cajas_declaradas_origen, observaciones }
        });

        return updEnv.rows[0];
    });
}

async function registrarAvanceTransporte(db, campanaId, { accion, numeroGuia = '', patente = '', choferNombre = '', choferTelefono = '', fechaEta = null, remitoArchivoId = null }, transpNombre = 'Transporte') {
    const acc = String(accion || '').trim().toUpperCase();
    if (!['EN_TRANSITO', 'ARRIBADO_DEPOSITO'].includes(acc)) {
        throw crearErrorHttp(400, 'Acción de transporte inválida (EN_TRANSITO o ARRIBADO_DEPOSITO).');
    }

    return ejecutarTransaccion(async (client) => {
        const campRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [Number(campanaId)]);
        if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
        const camp = campRes.rows[0];

        let envRes = await client.query(`SELECT * FROM public.pool_envios_troncales WHERE campana_id = $1 FOR UPDATE`, [Number(campanaId)]);
        if (envRes.rowCount === 0) {
            if (!camp.cotizacion_flete_aprobada_id) {
                throw crearErrorHttp(409, 'Todavía no hay cotización de flete aprobada para esta campaña.');
            }
            const cotR = await client.query(`SELECT id, transportista_id FROM public.pool_flete_cotizaciones WHERE id = $1`, [camp.cotizacion_flete_aprobada_id]);
            await client.query(
                `INSERT INTO public.pool_envios_troncales (campana_id, cotizacion_aprobada_id, transportista_id, estado)
                 VALUES ($1,$2,$3,'PENDIENTE_RETIRO') ON CONFLICT (campana_id) DO NOTHING`,
                [camp.id, camp.cotizacion_flete_aprobada_id, cotR.rows[0]?.transportista_id || null]
            );
            envRes = await client.query(`SELECT * FROM public.pool_envios_troncales WHERE campana_id = $1 FOR UPDATE`, [Number(campanaId)]);
        }
        const env = envRes.rows[0];

        const updEnv = await client.query(
            `UPDATE public.pool_envios_troncales
             SET estado = $2,
                 numero_guia_remito = COALESCE(NULLIF($3,''), numero_guia_remito),
                 patente_vehiculo = COALESCE(NULLIF($4,''), patente_vehiculo),
                 chofer_troncal_nombre = COALESCE(NULLIF($5,''), chofer_troncal_nombre),
                 chofer_troncal_telefono = COALESCE(NULLIF($6,''), chofer_troncal_telefono),
                 fecha_eta_deposito = COALESCE($7, fecha_eta_deposito),
                 remito_archivo_id = COALESCE($8, remito_archivo_id),
                 fecha_salida_transporte = CASE WHEN $2::text = 'EN_TRANSITO' AND fecha_salida_transporte IS NULL THEN NOW() ELSE fecha_salida_transporte END,
                 fecha_arribo_deposito = CASE WHEN $2::text = 'ARRIBADO_DEPOSITO' THEN NOW() ELSE fecha_arribo_deposito END,
                 updated_at = NOW()
             WHERE id = $1 RETURNING *`,
            [
                env.id,
                acc,
                String(numeroGuia || '').trim(),
                String(patente || '').trim().toUpperCase(),
                String(choferNombre || '').trim(),
                String(choferTelefono || '').trim(),
                fechaEta ? new Date(fechaEta) : null,
                remitoArchivoId ? Number(remitoArchivoId) : null
            ]
        );

        const nextCampEstado = acc === 'EN_TRANSITO' ? 'EN_TRANSITO_ORIGEN' : 'EN_DEPOSITO_LAMDA';
        await client.query(
            `UPDATE public.pool_campanas SET estado = $2, updated_at = NOW() WHERE id = $1`,
            [Number(campanaId), nextCampEstado]
        );

        if (acc === 'EN_TRANSITO') {
            await PoolV2.desbloquearHitosPagoAlConfirmarCarga(client, camp.id, {
                numeroGuia: updEnv.rows[0].numero_guia_remito,
                actorNombre: transpNombre
            });
            await client.query(
                `UPDATE public.pool_campanas SET estado = 'EN_TRANSITO_ORIGEN', updated_at = NOW() WHERE id = $1`,
                [Number(campanaId)]
            );
        } else {
            await PoolV2.desbloquearHitosPagoAlArriboDeposito(client, camp.id);
        }

        const nextOrdEstado = acc === 'EN_TRANSITO' ? 'EN_TRANSITO_HACIA_LP' : 'EN_DEPOSITO_LAMDA';
        const ordUpd = await client.query(
            `UPDATE public.pool_ordenes
             SET estado = $2, updated_at = NOW()
             WHERE campana_id = $1 AND liberado_para_despacho = TRUE AND estado IN ('PAGO_LIBERADO','EN_TRANSITO_HACIA_LP')
             RETURNING id`,
            [Number(campanaId), nextOrdEstado]
        );

        await registrarEventoAuditoria(client, {
            campanaId: Number(campanaId),
            envioTroncalId: env.id,
            actorTipo: 'TRANSPORTE',
            actorNombre: transpNombre,
            tipoEvento: acc === 'EN_TRANSITO' ? 'TRANSPORTE_EN_RUTA' : 'TRANSPORTE_ARRIBADO_DEPOSITO',
            entidadAfectada: 'ENVIO_TRONCAL',
            estadoAnterior: env.estado,
            estadoNuevo: acc,
            archivoId: remitoArchivoId ? Number(remitoArchivoId) : null,
            payload: { numero_guia_remito: updEnv.rows[0].numero_guia_remito, patente: updEnv.rows[0].patente_vehiculo, fecha_eta: fechaEta }
        });

        for (const o of ordUpd.rows) {
            await registrarEventoAuditoria(client, {
                campanaId: Number(campanaId),
                ordenId: o.id,
                envioTroncalId: env.id,
                actorTipo: 'TRANSPORTE',
                actorNombre: transpNombre,
                tipoEvento: acc === 'EN_TRANSITO' ? 'ORDEN_EN_TRANSITO_TRONCAL' : 'ORDEN_ARRIBADA_DEPOSITO_LP',
                entidadAfectada: 'ORDEN',
                estadoNuevo: nextOrdEstado,
                visibleCliente: true,
                tituloVisibleCliente: acc === 'EN_TRANSITO'
                    ? `En transporte hacia La Plata${updEnv.rows[0].numero_guia_remito ? ` (Guía ${updEnv.rows[0].numero_guia_remito})` : ''}`
                    : 'Arribado al depósito LAMDA La Plata — En recepción y control de calidad'
            });
        }

        return updEnv.rows[0];
    });
}

/**
 * Recepción física en galpón LAMDA La Plata.
 * Separa cajas vendidas en Pool (órdenes) vs cajas sobrantes no vendidas (SOBRANTE_COMPRAS_LAMDA),
 * desbloquea hitos de pago al arribo y genera rótulos Zebra individuales.
 */
async function registrarRecepcionDeposito(db, campanaId, { cajasRecibidas, montoFleteRealFinal = null, observaciones = '', fotoArchivoId = null }, usuario = {}) {
    return ejecutarTransaccion(async (client) => {
        const campRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [Number(campanaId)]);
        if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
        const camp = campRes.rows[0];

        const qtyRecibida = parseInt(cajasRecibidas, 10);
        if (!Number.isInteger(qtyRecibida) || qtyRecibida <= 0) {
            throw crearErrorHttp(400, 'La cantidad física de cajas recibidas debe ser mayor a 0.');
        }

        const cotRes = await client.query(`SELECT id, transportista_id FROM public.pool_flete_cotizaciones WHERE id = $1`, [camp.cotizacion_flete_aprobada_id]);
        if (cotRes.rowCount > 0) {
            await client.query(
                `INSERT INTO public.pool_envios_troncales (campana_id, cotizacion_aprobada_id, transportista_id, estado)
                 VALUES ($1,$2,$3,'ARRIBADO_DEPOSITO')
                 ON CONFLICT (campana_id) DO NOTHING`,
                [camp.id, cotRes.rows[0].id, cotRes.rows[0].transportista_id]
            );
        }

        const envUpd = await client.query(
            `UPDATE public.pool_envios_troncales
             SET estado = 'ARRIBADO_DEPOSITO',
                 cajas_recibidas_deposito = $2,
                 monto_flete_real_final = COALESCE($3, monto_flete_real_final),
                 fecha_arribo_deposito = COALESCE(fecha_arribo_deposito, NOW()),
                 usuario_recepcion_id = $4,
                 observaciones_recepcion = COALESCE(NULLIF($5,''), observaciones_recepcion),
                 updated_at = NOW()
             WHERE campana_id = $1
             RETURNING *`,
            [
                camp.id,
                qtyRecibida,
                montoFleteRealFinal !== null && montoFleteRealFinal !== undefined && montoFleteRealFinal !== '' ? Number(montoFleteRealFinal) : null,
                usuario?.id ? Number(usuario.id) : null,
                String(observaciones || '').trim()
            ]
        );

        const ordenesRes = await client.query(
            `SELECT id, codigo_orden, cantidad_cajas, estado, liberado_para_despacho
             FROM public.pool_ordenes
             WHERE campana_id = $1
               AND estado NOT IN ('CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO')
             ORDER BY id ASC`,
            [camp.id]
        );

        const cajasVendidasPool = ordenesRes.rows.reduce((acc, o) => acc + Number(o.cantidad_cajas || 0), 0);
        const cajasSobrantes = Math.max(0, qtyRecibida - cajasVendidasPool);

        await client.query(
            `UPDATE public.pool_campanas
             SET estado = 'EN_DEPOSITO_LAMDA',
                 cajas_recibidas_lamda = $2,
                 cajas_sobrantes_detectadas = $3,
                 updated_at = NOW()
             WHERE id = $1`,
            [camp.id, qtyRecibida, cajasSobrantes]
        );

        for (const o of ordenesRes.rows) {
            for (let n = 1; n <= Number(o.cantidad_cajas); n++) {
                const codRotulo = `${o.codigo_orden}-C${String(n).padStart(2, '0')}`;
                await client.query(
                    `INSERT INTO public.pool_cajas_rotulos (campana_id, orden_id, numero_caja_en_orden, codigo_rotulo, estado_qc, tipo_caja)
                     VALUES ($1,$2,$3,$4,'PENDIENTE','ORDEN_POOL')
                     ON CONFLICT (orden_id, numero_caja_en_orden) DO NOTHING`,
                    [camp.id, o.id, n, codRotulo]
                );
            }
            if (o.liberado_para_despacho && ['PAGO_LIBERADO', 'EN_TRANSITO_HACIA_LP'].includes(o.estado)) {
                await client.query(`UPDATE public.pool_ordenes SET estado = 'EN_DEPOSITO_LAMDA', updated_at = NOW() WHERE id = $1`, [o.id]);
                await registrarEventoAuditoria(client, {
                    campanaId: camp.id,
                    ordenId: o.id,
                    envioTroncalId: envUpd.rows[0]?.id || null,
                    actorTipo: 'LAMDA_DEPOSITO',
                    actorId: usuario?.id,
                    actorNombre: usuario?.usuario || 'Depósito LAMDA',
                    tipoEvento: 'RECEPCION_DEPOSITO_LP',
                    entidadAfectada: 'ORDEN',
                    estadoNuevo: 'EN_DEPOSITO_LAMDA',
                    visibleCliente: true,
                    tituloVisibleCliente: 'Recibido en depósito LAMDA La Plata — En control de calidad físico',
                    archivoId: fotoArchivoId ? Number(fotoArchivoId) : null
                });
            }
        }

        // Rótulos para cajas sobrantes no vendidas en el Pool (orden_id NULL -> Compras LAMDA)
        for (let s = 1; s <= cajasSobrantes; s++) {
            const codSob = `${camp.codigo}-SOB-C${String(s).padStart(2, '0')}`;
            await client.query(
                `INSERT INTO public.pool_cajas_rotulos (campana_id, orden_id, numero_caja_en_orden, codigo_rotulo, estado_qc, tipo_caja)
                 VALUES ($1,NULL,$2,$3,'PENDIENTE','SOBRANTE_COMPRAS_LAMDA')
                 ON CONFLICT (campana_id, numero_caja_en_orden) WHERE orden_id IS NULL DO NOTHING`,
                [camp.id, s, codSob]
            );
        }

        // Desbloquear hitos de pago al arribo (SALDO_ARRIBO y PAGO_ARRIBO_100)
        await PoolV2.desbloquearHitosPagoAlArriboDeposito(client, camp.id);

        await registrarEventoAuditoria(client, {
            campanaId: camp.id,
            envioTroncalId: envUpd.rows[0]?.id || null,
            actorTipo: 'LAMDA_DEPOSITO',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Depósito LAMDA',
            tipoEvento: 'LOTE_RECIBIDO_GALPON',
            entidadAfectada: 'ENVIO_TRONCAL',
            estadoNuevo: 'ARRIBADO_DEPOSITO',
            archivoId: fotoArchivoId ? Number(fotoArchivoId) : null,
            payload: {
                cajas_recibidas: qtyRecibida,
                cajas_pool_vendidas: cajasVendidasPool,
                cajas_sobrantes_detectadas: cajasSobrantes,
                monto_flete_real_final: montoFleteRealFinal,
                observaciones
            }
        });

        return {
            envio_troncal: envUpd.rows[0],
            ordenes_preparadas: ordenesRes.rowCount,
            cajas_vendidas_pool: cajasVendidasPool,
            cajas_sobrantes_detectadas: cajasSobrantes
        };
    });
}

/**
 * Control de calidad parcial por caja en una orden.
 * cajasDecision: [{ numero_caja_en_orden, estado_qc: 'APROBADA' | 'CUARENTENA', motivo_cuarentena }]
 */
async function registrarQcParcialOrden(db, ordenId, cajasDecision = [], usuario = {}) {
    if (!Array.isArray(cajasDecision) || cajasDecision.length === 0) {
        throw crearErrorHttp(400, 'Indicá la decisión de control de calidad para al menos 1 caja.');
    }

    return ejecutarTransaccion(async (client) => {
        const ordRes = await client.query(`SELECT * FROM public.pool_ordenes WHERE id = $1 FOR UPDATE`, [Number(ordenId)]);
        if (ordRes.rowCount === 0) throw crearErrorHttp(404, 'Orden no encontrada.');
        const ord = ordRes.rows[0];

        // Asegurar existencia de filas de cajas
        for (let n = 1; n <= Number(ord.cantidad_cajas); n++) {
            const codRotulo = `${ord.codigo_orden}-C${String(n).padStart(2, '0')}`;
            await client.query(
                `INSERT INTO public.pool_cajas_rotulos (campana_id, orden_id, numero_caja_en_orden, codigo_rotulo, estado_qc)
                 VALUES ($1,$2,$3,$4,'PENDIENTE')
                 ON CONFLICT (orden_id, numero_caja_en_orden) DO NOTHING`,
                [ord.campana_id, ord.id, n, codRotulo]
            );
        }

        for (const item of cajasDecision) {
            const num = parseInt(item.numero_caja_en_orden, 10);
            const est = String(item.estado_qc || '').trim().toUpperCase();
            if (!['APROBADA', 'CUARENTENA', 'REEMPLAZADA'].includes(est)) {
                throw crearErrorHttp(400, `Estado QC inválido para caja ${num}: ${est}`);
            }
            if (est === 'CUARENTENA' && !String(item.motivo_cuarentena || '').trim()) {
                throw crearErrorHttp(400, `Indicá el motivo de cuarentena para la caja ${num}.`);
            }
            await client.query(
                `UPDATE public.pool_cajas_rotulos
                 SET estado_qc = $3,
                     motivo_cuarentena = $4,
                     inspeccionado_por_usuario_id = $5,
                     inspeccionado_at = NOW(),
                     updated_at = NOW()
                 WHERE orden_id = $1 AND numero_caja_en_orden = $2 AND estado_qc <> 'ENTREGADA'`,
                [ord.id, num, est, item.motivo_cuarentena ? String(item.motivo_cuarentena).trim() : null, usuario?.id ? Number(usuario.id) : null]
            );
        }

        const countRes = await client.query(
            `SELECT
                COUNT(*) FILTER (WHERE estado_qc IN ('APROBADA','REEMPLAZADA','ENTREGADA'))::int AS aprobadas,
                COUNT(*) FILTER (WHERE estado_qc = 'CUARENTENA')::int AS cuarentena,
                STRING_AGG(DISTINCT motivo_cuarentena, ' · ') FILTER (WHERE estado_qc = 'CUARENTENA' AND motivo_cuarentena IS NOT NULL) AS motivos
             FROM public.pool_cajas_rotulos
             WHERE orden_id = $1`,
            [ord.id]
        );
        const aprobadas = Number(countRes.rows[0]?.aprobadas || 0);
        const cuarentena = Number(countRes.rows[0]?.cuarentena || 0);
        const motivosStr = countRes.rows[0]?.motivos || null;

        let estadoQcOrden = 'PENDIENTE';
        if (aprobadas === Number(ord.cantidad_cajas)) estadoQcOrden = 'APROBADA_TOTAL';
        else if (aprobadas > 0 && cuarentena > 0) estadoQcOrden = 'PARCIAL_CON_CUARENTENA';
        else if (aprobadas === 0 && cuarentena > 0) estadoQcOrden = 'CUARENTENA_TOTAL';

        const nuevoEstadoOrd = (aprobadas === 0 && cuarentena > 0)
            ? 'RETENIDA_CUARENTENA'
            : (ord.liberado_para_despacho ? 'EN_DEPOSITO_LAMDA' : ord.estado);

        const nuevoEstadoLogistico = !ord.liberado_para_despacho
            ? 'BLOQUEADO_SIN_LIBERACION'
            : (aprobadas > 0 ? 'PENDIENTE_ASIGNAR' : 'RETENIDO_CUARENTENA');

        const updOrd = await client.query(
            `UPDATE public.pool_ordenes
             SET cajas_aprobadas_qc = $2,
                 cajas_cuarentena_qc = $3,
                 estado_calidad_deposito = $4,
                 motivo_cuarentena = $5,
                 estado = $6,
                 estado_logistico_lamda = $7,
                 updated_at = NOW()
             WHERE id = $1 RETURNING *`,
            [ord.id, aprobadas, cuarentena, estadoQcOrden, motivosStr, nuevoEstadoOrd, nuevoEstadoLogistico]
        );

        // Actualizar resumen del envío troncal
        const totCampRes = await client.query(
            `SELECT COALESCE(SUM(cajas_aprobadas_qc),0)::int AS ok, COALESCE(SUM(cajas_cuarentena_qc),0)::int AS cuar
             FROM public.pool_ordenes WHERE campana_id = $1`,
            [ord.campana_id]
        );
        const totOk = totCampRes.rows[0]?.ok || 0;
        const totCuar = totCampRes.rows[0]?.cuar || 0;
        await client.query(
            `UPDATE public.pool_envios_troncales
             SET cajas_ok = $2::integer, cajas_cuarentena = $3::integer,
                 estado = CASE WHEN $3::integer > 0 THEN 'CONTROLADO_CON_NOVEDADES' ELSE 'CONTROLADO_OK' END,
                 fecha_control_calidad = NOW(),
                 updated_at = NOW()
             WHERE campana_id = $1`,
            [ord.campana_id, totOk, totCuar]
        );

        await registrarEventoAuditoria(client, {
            campanaId: ord.campana_id,
            ordenId: ord.id,
            actorTipo: 'LAMDA_DEPOSITO',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Depósito LAMDA',
            tipoEvento: 'QC_CAJAS_ACTUALIZADO',
            entidadAfectada: 'CAJA_QC',
            estadoNuevo: estadoQcOrden,
            visibleCliente: true,
            tituloVisibleCliente: cuarentena > 0
                ? `Control de calidad en depósito: ${aprobadas} caja(s) aprobadas · ${cuarentena} retenida(s) en cuarentena`
                : `Control de calidad aprobado en depósito (${aprobadas}/${ord.cantidad_cajas} cajas)`,
            payload: { aprobadas, cuarentena, motivos: motivosStr }
        });

        return updOrd.rows[0];
    });
}

/**
 * Entrega local MVP desde Torre de Control / Depósito (respeta el candado SQL).
 */
async function confirmarEntregaLocalMvp(db, ordenId, { cajasAEntregar = null, receptorNombre = '', receptorDni = '', observaciones = '' }, usuario = {}) {
    return ejecutarTransaccion(async (client) => {
        const ordRes = await client.query(`SELECT * FROM public.pool_ordenes WHERE id = $1 FOR UPDATE`, [Number(ordenId)]);
        if (ordRes.rowCount === 0) throw crearErrorHttp(404, 'Orden no encontrada.');
        const ord = ordRes.rows[0];

        if (!ord.bunker_cliente_id) {
            throw crearErrorHttp(409, 'BLOQUEADO: El comprador aún figura como pendiente de alta en Búnker Clientes. Formalizalo en 1 clic antes de liberar el reparto final.', {
                code: 'ALTA_BUNKER_PENDIENTE'
            });
        }
        if (!ord.liberado_para_despacho) {
            throw crearErrorHttp(409, 'BLOQUEADO: El productor aún no liberó el despacho de esta orden.');
        }
        const pendientesAprobadas = Number(ord.cajas_aprobadas_qc) - Number(ord.cajas_entregadas);
        if (pendientesAprobadas <= 0) {
            throw crearErrorHttp(409, 'No hay cajas aprobadas por QC pendientes de entrega en esta orden.');
        }
        const qtyEntregar = cajasAEntregar ? parseInt(cajasAEntregar, 10) : pendientesAprobadas;
        if (!Number.isInteger(qtyEntregar) || qtyEntregar <= 0 || qtyEntregar > pendientesAprobadas) {
            throw crearErrorHttp(400, `Cantidad a entregar inválida (disponibles aprobadas: ${pendientesAprobadas}).`);
        }

        // Marcar cajas aprobadas como ENTREGADA
        const cajasAprob = await client.query(
            `SELECT id FROM public.pool_cajas_rotulos
             WHERE orden_id = $1 AND estado_qc IN ('APROBADA','REEMPLAZADA')
             ORDER BY numero_caja_en_orden ASC
             LIMIT $2`,
            [ord.id, qtyEntregar]
        );
        if (cajasAprob.rowCount > 0) {
            await client.query(
                `UPDATE public.pool_cajas_rotulos SET estado_qc = 'ENTREGADA', updated_at = NOW() WHERE id = ANY($1::bigint[])`,
                [cajasAprob.rows.map(r => r.id)]
            );
        }

        const nuevasEntregadas = Number(ord.cajas_entregadas) + qtyEntregar;
        const esCompleta = nuevasEntregadas >= Number(ord.cantidad_cajas);
        const nuevoEstadoOrd = esCompleta ? 'ENTREGADA' : 'ENTREGADA_PARCIAL';
        const nuevoEstadoLog = esCompleta ? 'ENTREGADO' : 'ENTREGADO_PARCIAL';

        const updOrd = await client.query(
            `UPDATE public.pool_ordenes
             SET cajas_entregadas = $2,
                 estado = $3,
                 estado_logistico_lamda = $4,
                 receptor_nombre = COALESCE(NULLIF($5,''), receptor_nombre),
                 receptor_dni = COALESCE(NULLIF($6,''), receptor_dni),
                 observaciones_entrega = COALESCE(NULLIF($7,''), observaciones_entrega),
                 fecha_entrega_real = NOW(),
                 updated_at = NOW()
             WHERE id = $1 RETURNING *`,
            [ord.id, nuevasEntregadas, nuevoEstadoOrd, nuevoEstadoLog, receptorNombre, receptorDni, observaciones]
        );

        await registrarEventoAuditoria(client, {
            campanaId: ord.campana_id,
            ordenId: ord.id,
            actorTipo: 'LAMDA_CHOFER',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Reparto LAMDA',
            tipoEvento: 'ENTREGA_LOCAL_CONFIRMADA',
            entidadAfectada: 'ORDEN',
            estadoAnterior: ord.estado,
            estadoNuevo: nuevoEstadoOrd,
            visibleCliente: true,
            tituloVisibleCliente: esCompleta
                ? `Entregado en local (${nuevasEntregadas}/${ord.cantidad_cajas} cajas)${receptorNombre ? ` · Recibió: ${receptorNombre}` : ''}`
                : `Entrega parcial en local (${nuevasEntregadas}/${ord.cantidad_cajas} cajas entregadas)`,
            payload: { cajas_entregadas_ahora: qtyEntregar, cajas_entregadas_total: nuevasEntregadas, receptor_nombre: receptorNombre }
        });

        return updOrd.rows[0];
    });
}

/**
 * Calcula y concilia liquidación final incluyendo flete prorrateado recaudado vs flete real final.
 */
async function calcularYGuardarLiquidacion(db, campanaId, {
    montoFleteRealFinal = null,
    destinoDiferenciaFlete = 'PRODUCTOR',
    ajusteDiferenciaFleteLamda = null,
    observaciones = ''
} = {}, usuario = {}) {
    return ejecutarTransaccion(async (client) => {
        const campRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [Number(campanaId)]);
        if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
        const camp = campRes.rows[0];

        const cotRes = camp.cotizacion_flete_aprobada_id
            ? await client.query(`SELECT monto_neto FROM public.pool_flete_cotizaciones WHERE id = $1`, [camp.cotizacion_flete_aprobada_id])
            : { rows: [] };
        const envRes = await client.query(`SELECT monto_flete_real_final FROM public.pool_envios_troncales WHERE campana_id = $1`, [camp.id]);

        const ordRowsRes = await client.query(
            `SELECT cantidad_cajas, cajas_entregadas, cajas_cuarentena_qc, total_final,
                    modalidad_pago, comision_neta_lamda_caja
             FROM public.pool_ordenes
             WHERE campana_id = $1
               AND estado NOT IN ('CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO')`,
            [camp.id]
        );

        let cajasVendidas = 0;
        let cajasEntregadas = 0;
        let cajasCuarentena = 0;
        let montoBruto = 0;
        let comAnticipado = 0;
        let comSena = 0;
        let comArribo = 0;
        const detalleEscalones = {
            PAGO_ANTICIPADO_TOTAL: { cajas: 0, comision_neta: 0 },
            RESERVA_CON_SENA: { cajas: 0, comision_neta: 0 },
            RESERVA_PAGO_AL_ARRIBO: { cajas: 0, comision_neta: 0 }
        };

        for (const r of ordRowsRes.rows) {
            const cant = Number(r.cantidad_cajas || 0);
            const cuar = Number(r.cajas_cuarentena_qc || 0);
            const liqOrd = Math.max(0, cant - cuar);
            const comBox = (r.comision_neta_lamda_caja !== null && r.comision_neta_lamda_caja !== undefined)
                ? Number(r.comision_neta_lamda_caja)
                : Number(camp.comision_neta_por_caja || 0);
            const comOrd = round2(liqOrd * comBox);
            const mod = r.modalidad_pago || 'PAGO_ANTICIPADO_TOTAL';

            cajasVendidas += cant;
            cajasEntregadas += Number(r.cajas_entregadas || 0);
            cajasCuarentena += cuar;
            montoBruto = round2(montoBruto + Number(r.total_final || 0));

            if (mod === 'RESERVA_CON_SENA') comSena = round2(comSena + comOrd);
            else if (mod === 'RESERVA_PAGO_AL_ARRIBO') comArribo = round2(comArribo + comOrd);
            else comAnticipado = round2(comAnticipado + comOrd);

            if (!detalleEscalones[mod]) detalleEscalones[mod] = { cajas: 0, comision_neta: 0 };
            detalleEscalones[mod].cajas += liqOrd;
            detalleEscalones[mod].comision_neta = round2(detalleEscalones[mod].comision_neta + comOrd);
        }

        const cajasLiquidadas = Math.max(0, cajasVendidas - cajasCuarentena);
        const cajasSobrantesSinComision = Number(camp.cajas_sobrantes_detectadas || 0);

        const comisionNeta = round2(comAnticipado + comSena + comArribo);
        const ivaComision = round2(comisionNeta * 0.21);
        const comisionTotal = round2(comisionNeta + ivaComision);

        const fleteRecaudado = round2(cajasLiquidadas * Number(camp.flete_prorrateado_por_caja || 0));
        const fleteCotizado = round2(Number(cotRes.rows[0]?.monto_neto || 0));
        const fleteReal = (montoFleteRealFinal !== null && montoFleteRealFinal !== undefined && montoFleteRealFinal !== '')
            ? round2(Number(montoFleteRealFinal))
            : (envRes.rows[0]?.monto_flete_real_final ? round2(Number(envRes.rows[0].monto_flete_real_final)) : fleteCotizado);

        const difFlete = round2(fleteRecaudado - fleteReal);
        let ajusteLamda = 0;
        if (ajusteDiferenciaFleteLamda !== null && ajusteDiferenciaFleteLamda !== undefined && ajusteDiferenciaFleteLamda !== '') {
            ajusteLamda = round2(Number(ajusteDiferenciaFleteLamda));
        } else if (destinoDiferenciaFlete === 'LAMDA') {
            ajusteLamda = difFlete;
        } else if (destinoDiferenciaFlete === 'COMPARTIDO_50_50') {
            ajusteLamda = round2(difFlete / 2);
        }

        const recuperoFlete = camp.pagador_flete === 'LAMDA_CON_RECUPERO' ? fleteReal : 0;
        const totalFacturar = round2(comisionTotal + recuperoFlete + ajusteLamda);

        const up = await client.query(
            `INSERT INTO public.pool_liquidaciones (
                campana_id, cajas_vendidas_liquidadas, cajas_entregadas, cajas_cuarentena_excluidas,
                cajas_sobrantes_sin_comision, monto_bruto_pool,
                comision_neta_lamda, alicuota_iva_comision, iva_comision_lamda, comision_total_lamda,
                comision_anticipado_total, comision_sena_total, comision_arribo_total, detalle_escalones_json,
                pagador_flete, flete_prorrateado_recaudado, monto_flete_cotizado_aprobado, monto_flete_real_final,
                destino_diferencia_flete, ajuste_diferencia_flete_lamda, monto_recupero_flete, total_a_facturar_productor, observaciones
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,21.00,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17,$18,$19,$20,$21,$22)
            ON CONFLICT (campana_id) DO UPDATE SET
                cajas_vendidas_liquidadas = EXCLUDED.cajas_vendidas_liquidadas,
                cajas_entregadas = EXCLUDED.cajas_entregadas,
                cajas_cuarentena_excluidas = EXCLUDED.cajas_cuarentena_excluidas,
                cajas_sobrantes_sin_comision = EXCLUDED.cajas_sobrantes_sin_comision,
                monto_bruto_pool = EXCLUDED.monto_bruto_pool,
                comision_neta_lamda = EXCLUDED.comision_neta_lamda,
                iva_comision_lamda = EXCLUDED.iva_comision_lamda,
                comision_total_lamda = EXCLUDED.comision_total_lamda,
                comision_anticipado_total = EXCLUDED.comision_anticipado_total,
                comision_sena_total = EXCLUDED.comision_sena_total,
                comision_arribo_total = EXCLUDED.comision_arribo_total,
                detalle_escalones_json = EXCLUDED.detalle_escalones_json,
                pagador_flete = EXCLUDED.pagador_flete,
                flete_prorrateado_recaudado = EXCLUDED.flete_prorrateado_recaudado,
                monto_flete_cotizado_aprobado = EXCLUDED.monto_flete_cotizado_aprobado,
                monto_flete_real_final = EXCLUDED.monto_flete_real_final,
                destino_diferencia_flete = EXCLUDED.destino_diferencia_flete,
                ajuste_diferencia_flete_lamda = EXCLUDED.ajuste_diferencia_flete_lamda,
                monto_recupero_flete = EXCLUDED.monto_recupero_flete,
                total_a_facturar_productor = EXCLUDED.total_a_facturar_productor,
                observaciones = EXCLUDED.observaciones,
                updated_at = NOW()
            RETURNING *`,
            [
                camp.id, cajasLiquidadas, cajasEntregadas, cajasCuarentena,
                cajasSobrantesSinComision, montoBruto,
                comisionNeta, ivaComision, comisionTotal,
                comAnticipado, comSena, comArribo, JSON.stringify(detalleEscalones),
                camp.pagador_flete, fleteRecaudado, fleteCotizado, fleteReal,
                destinoDiferenciaFlete, ajusteLamda, recuperoFlete, totalFacturar,
                observaciones ? String(observaciones).trim() : null
            ]
        );

        await registrarEventoAuditoria(client, {
            campanaId: camp.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'LIQUIDACION_CALCULADA',
            entidadAfectada: 'LIQUIDACION',
            payload: up.rows[0]
        });

        return up.rows[0];
    });
}

/**
 * Proyección segura de campaña para clientes B2B / Prospectos (Austeridad V2).
 * NUNCA expone desglose interno (flete, comisión, base productor) ni CBU/Alias antes de pago habilitado.
 */
function sanitizarCampanaParaComprador(row, mediaItems = []) {
    const snap = (row.snapshot_publicado_json && typeof row.snapshot_publicado_json === 'object')
        ? row.snapshot_publicado_json
        : null;

    const cupoMin = Number(row.cupo_minimo_cajas || 1);
    const cupoMax = row.cupo_maximo_cajas ? Number(row.cupo_maximo_cajas) : null;
    const reservadas = Number(row.cajas_reservadas_activas || 0);
    const disponiblesHastaMax = cupoMax ? Math.max(0, cupoMax - reservadas) : null;

    const camionEnRuta = ['EN_TRANSITO', 'EN_TRANSITO_ORIGEN', 'CERRADA_PREVENTA_EN_TRANSITO', 'EN_DEPOSITO_LAMDA'].includes(row.estado);
    const antVencido = row.fecha_limite_pago_anticipado && new Date(row.fecha_limite_pago_anticipado).getTime() <= Date.now();
    const pagoAnticipadoHabilitado = !camionEnRuta && !antVencido && !row.pausada_por_lamda && (row.habilitar_escalon_anticipo !== false);
    const senaHabilitada = !row.pausada_por_lamda && (row.habilitar_escalon_sena !== false);
    const arriboHabilitado = !row.pausada_por_lamda && (row.habilitar_escalon_arribo !== false);

    const preventaCupo = Math.max(0, parseInt(row.preventa_primeras_cajas_cupo || 0, 10));
    const preventaDtoPct = Number(row.preventa_primeras_cajas_descuento_pct || 0);
    const preventaDisponibles = Math.max(0, preventaCupo - reservadas);
    const escalaVolumen = PoolOla1.normalizarEscalaVolumen(row.escala_volumen_json);
    const modoFacturacion = row.modo_facturacion_pool === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA'
        ? 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA'
        : 'MODO_A_FACTURA_UNICA_PRODUCTOR';
    const reglaSena = row.regla_activacion_sena || 'AL_COMPLETAR_CUPO';
    const dfJson = (row.desglose_fiscal_json && typeof row.desglose_fiscal_json === 'object') ? row.desglose_fiscal_json : {};

    const pAntFinalCaja = Number(row.precio_anticipado_final_caja || row.precio_plano_final_caja || 0);
    const pAntFinalKg = Number(row.precio_anticipado_final_kg || row.precio_plano_final_kg || 0);
    const pAntNetoCaja = Number(row.precio_anticipado_neto_caja || row.precio_plano_neto_caja || 0);
    const pAntNetoKg = Number(row.precio_plano_neto_kg || (pAntNetoCaja / Number(row.peso_neto_caja_kg || 1)));

    const pSenaFinalCaja = Number(row.precio_sena_final_caja || pAntFinalCaja);
    const pSenaFinalKg = Number(row.precio_sena_final_kg || pAntFinalKg);
    const pArriboFinalCaja = Number(row.precio_arribo_final_caja || pSenaFinalCaja);
    const pArriboFinalKg = Number(row.precio_arribo_final_kg || pSenaFinalKg);

    const normalizedMedia = (mediaItems.length > 0 ? mediaItems : (snap?.fotos || [])).map(m => ({
        archivo_uid: m.archivo_uid,
        categoria: m.categoria,
        mime_type: m.mime_type || null,
        duracion_segundos: m.duracion_segundos || null,
        nombre_original: m.nombre_original || null,
        url: m.url || `/api/public/pool/media/${m.archivo_uid}`
    }));

    const resSenaTexto = reglaSena === 'AL_COMPLETAR_CUPO'
        ? `Transferís recién cuando se completa el cupo mínimo (${cupoMin} cajas) y completás el saldo al llegar a La Plata.`
        : 'Congelás precio hoy y completás el saldo al llegar a La Plata';

    return {
        id: Number(row.id),
        codigo: row.codigo,
        slug: row.slug,
        estado: row.estado,
        visibilidad_campana: row.visibilidad_campana || 'GENERAL',
        es_ensayo: Boolean(row.es_ensayo),
        modo_facturacion_pool: modoFacturacion,
        regla_activacion_sena: reglaSena,
        titulo_comercial: snap?.titulo_comercial || row.titulo_comercial,
        producto_nombre: snap?.producto_nombre || row.producto_nombre,
        calibre_categoria: snap?.calibre_categoria || row.calibre_categoria,
        cosecha: snap?.cosecha || row.cosecha,
        origen_texto: snap?.origen_texto || row.origen_texto,
        tipo_envase: snap?.tipo_envase || row.tipo_envase,
        peso_neto_caja_kg: Number(snap?.peso_neto_caja_kg || row.peso_neto_caja_kg),
        condiciones_estiba: snap?.condiciones_estiba || row.condiciones_estiba,
        cupo_minimo_cajas: cupoMin,
        cupo_maximo_cajas: cupoMax,
        cajas_reservadas_activas: reservadas,
        cajas_garantizadas_absorcion_lamda: Number(row.cajas_garantizadas_absorcion_lamda || 0),
        disponibles_hasta_maximo: disponiblesHastaMax,
        porcentaje_cupo_minimo: Math.min(100, Math.round((reservadas / (cupoMax || cupoMin)) * 100)),
        porcentaje_cupo_activacion: Math.min(100, Math.round(((reservadas + Number(row.cajas_garantizadas_absorcion_lamda || 0)) / cupoMin) * 100)),
        fecha_corte_efectiva: row.fecha_corte_efectiva,
        fecha_salida_comprometida: row.fecha_salida_comprometida || null,
        fecha_llegada_estimada: row.fecha_llegada_estimada || row.fecha_corte_efectiva || null,
        fecha_limite_pago_anticipado: row.fecha_limite_pago_anticipado || null,
        pago_anticipado_habilitado: pagoAnticipadoHabilitado,
        porcentaje_sena: Number(row.porcentaje_sena || 30),
        nivel_confianza_cobro: row.nivel_confianza_cobro || 'NIVEL_1_CONTRA_GUIA',
        pausada_por_lamda: Boolean(row.pausada_por_lamda),
        motivo_pausa_lamda: row.motivo_pausa_lamda || null,
        preventa: {
            cupo_primeras_cajas: preventaCupo,
            descuento_pct: preventaDtoPct,
            cajas_disponibles: preventaDisponibles,
            activa: preventaCupo > 0 && preventaDtoPct > 0 && preventaDisponibles > 0
        },
        escala_volumen: escalaVolumen,
        precios_por_cantidad: Array.isArray(dfJson.tabla_precios_por_tramo)
            ? dfJson.tabla_precios_por_tramo.map(t => ({
                min_cajas: Number(t.min_cajas || 1),
                max_cajas: t.max_cajas !== null && t.max_cajas !== undefined ? Number(t.max_cajas) : null,
                label: t.label || `${t.min_cajas}+ cajas`,
                final_caja_anticipado: Number(t.cliente_final_caja_anticipado || 0),
                final_caja_sena: Number(t.cliente_final_caja_sena || 0),
                final_caja_arribo: Number(t.cliente_final_caja_arribo || 0),
                ahorro_vs_1_caja: Number(t.ahorro_vs_1_caja_sena || 0),
                ahorro_pct: Number(t.ahorro_pct_sena || 0)
            }))
            : [],
        desglose_fiscal_publico: {
            modo: modoFacturacion,
            alicuota_iva_producto: Number(row.alicuota_iva_producto ?? 21),
            resumen: modoFacturacion === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA'
                ? 'Precio único consolidado en La Plata: el productor factura la mercadería directa a tu CUIT y LAMDA factura la logística/QC (IVA 21%).'
                : 'Precio único consolidado puesto en La Plata: factura directa del productor a tu CUIT con entrega local incluida.',
            referencia_sena: dfJson.escalon_sena ? {
                factura_productor_final_caja: Number(dfJson.escalon_sena.factura_productor_final_caja || 0),
                factura_lamda_final_caja: Number(dfJson.escalon_sena.factura_lamda_comprador_final_caja || 0)
            } : null
        },
        plazos: {
            horas_subir_comprobante: Number(row.plazo_horas_subir_comprobante || 48),
            horas_saldo_arribo: Number(row.plazo_horas_pagar_saldo_arribo || 48),
            horas_pago_arribo: Number(row.plazo_horas_pago_al_arribo || 72)
        },
        productor: {
            id: Number(row.productor_id || 0) || null,
            nombre_marca: row.productor_marca || snap?.productor?.nombre_marca,
            razon_social: row.productor_razon_social || snap?.productor?.razon_social,
            localidad: row.productor_localidad || snap?.productor?.localidad,
            provincia: row.productor_provincia || snap?.productor?.provincia
        },
        // Mantenemos precio_plano por compatibilidad con componentes V1 y sumamos escalones V2
        precio_plano: {
            neto_kg: round2(pAntNetoKg),
            neto_caja: pAntNetoCaja,
            alicuota_iva: Number(row.alicuota_iva_producto),
            final_caja: pAntFinalCaja,
            final_kg: pAntFinalKg
        },
        escalones: [
            {
                key: 'PAGO_ANTICIPADO_TOTAL',
                titulo: 'Pago total anticipado (100%)',
                subtitulo: pagoAnticipadoHabilitado
                    ? (reglaSena === 'AL_COMPLETAR_CUPO' ? 'Mejor precio · Transferís al completarse el cupo' : 'Mejor precio · Transferencia al reservar')
                    : (row.habilitar_escalon_anticipo === false ? 'No disponible en este lote' : 'Cerrado al salir el camión'),
                habilitado: pagoAnticipadoHabilitado,
                porcentaje_ahora: 100,
                final_caja: pAntFinalCaja,
                final_kg: pAntFinalKg
            },
            {
                key: 'RESERVA_CON_SENA',
                titulo: `Reserva con seña (${Number(row.porcentaje_sena || 30)}%)`,
                subtitulo: senaHabilitada ? resSenaTexto : 'No disponible en este lote',
                habilitado: senaHabilitada,
                porcentaje_ahora: Number(row.porcentaje_sena || 30),
                final_caja: pSenaFinalCaja,
                final_kg: pSenaFinalKg
            },
            {
                key: 'RESERVA_PAGO_AL_ARRIBO',
                titulo: 'Reserva pago al arribo (100%)',
                subtitulo: arriboHabilitado ? 'Pagás recién cuando el camión descargue en LAMDA La Plata' : 'No disponible en este lote',
                habilitado: arriboHabilitado,
                porcentaje_ahora: 0,
                final_caja: pArriboFinalCaja,
                final_kg: pArriboFinalKg
            }
        ].filter(e => e.habilitado || e.key === 'PAGO_ANTICIPADO_TOTAL'),
        fotos: normalizedMedia.filter(m => m.categoria === 'FOTO_LOTE'),
        videos: normalizedMedia.filter(m => ['VIDEO_PLANTA', 'VIDEO_PRODUCTO'].includes(m.categoria)),
        audios: normalizedMedia.filter(m => m.categoria === 'AUDIO_PRODUCTOR'),
        certificados: normalizedMedia.filter(m => m.categoria === 'CERTIFICADO_LOTE'),
        snapshot_sha256: row.snapshot_sha256 || null
    };
}

/**
 * Construye el tracking de 7 etapas de una orden individual (V1 + Hitos V2).
 * Oculta estrictamente CBU/Alias si todavía no hay hito habilitado para pagar.
 */
async function obtenerTrackingOrdenPorId(db, ordenId) {
    const res = await db.query(
        `SELECT o.*,
                c.codigo AS campana_codigo, c.slug AS campana_slug, c.estado AS campana_estado,
                c.titulo_comercial, c.producto_nombre, c.tipo_envase, c.peso_neto_caja_kg,
                c.cupo_minimo_cajas, c.cupo_maximo_cajas, c.cajas_reservadas_activas, c.fecha_corte_efectiva,
                c.fecha_salida_comprometida, c.fecha_llegada_estimada, c.nivel_confianza_cobro,
                c.modo_facturacion_pool, c.fecha_retiro_confirmada, c.franja_retiro_confirmada,
                p.razon_social AS productor_razon_social, p.nombre_marca AS productor_marca,
                p.cuit AS productor_cuit, p.condicion_iva AS productor_condicion_iva,
                p.banco_nombre AS productor_banco, p.cbu AS productor_cbu, p.alias_bancario AS productor_alias, p.titular_cuenta AS productor_titular,
                et.estado AS envio_estado, et.numero_guia_remito, et.fecha_salida_transporte, et.fecha_eta_deposito, et.fecha_arribo_deposito,
                ac.archivo_uid AS comprobante_archivo_uid
         FROM public.pool_ordenes o
         INNER JOIN public.pool_campanas c ON c.id = o.campana_id
         INNER JOIN public.pool_productores p ON p.id = c.productor_id
         LEFT JOIN public.pool_envios_troncales et ON et.campana_id = c.id
         LEFT JOIN public.pool_archivos ac ON ac.id = o.comprobante_archivo_id
         WHERE o.id = $1 LIMIT 1`,
        [Number(ordenId)]
    );
    if (res.rowCount === 0) throw crearErrorHttp(404, 'Orden no encontrada.');
    const o = res.rows[0];

    await evaluarVencimientoCorteSiAplica(db, o.campana_id);

    const [evtRes, hitosRes] = await Promise.all([
        db.query(
            `SELECT id, actor_tipo, tipo_evento, estado_nuevo, titulo_visible_cliente, created_at
             FROM public.pool_eventos_auditoria
             WHERE orden_id = $1 AND visible_cliente = TRUE
             ORDER BY created_at ASC, id ASC`,
            [o.id]
        ),
        db.query(
            `SELECT hp.*, a.archivo_uid AS comprobante_archivo_uid
             FROM public.pool_orden_pagos hp
             LEFT JOIN public.pool_archivos a ON a.id = hp.comprobante_archivo_id
             WHERE hp.orden_id = $1
             ORDER BY hp.numero_hito ASC`,
            [o.id]
        )
    ]);

    const hitosPago = hitosRes.rows.map(h => ({
        ...h,
        comprobante_url: h.comprobante_archivo_uid ? `/api/public/pool/media/${h.comprobante_archivo_uid}` : null
    }));

    const tieneHitoExigibleOActivo = hitosPago.some(h => ['EXIGIBLE', 'COMPROBANTE_SUBIDO', 'PREAUDITADO_LAMDA', 'RECHAZADO', 'ACREDITADO', 'CTA_CTE_AUTORIZADA'].includes(h.estado));
    const puedeVerDatosPago = !ESTADOS_ORDEN_INACTIVOS.has(o.estado) && (
        Boolean(o.habilitada_para_pagar) ||
        tieneHitoExigibleOActivo ||
        (['CONFIRMADA_EN_COBRO', 'CUPO_CONFIRMADO_INTEGRANDO_SENAS', 'DESPACHO_GARANTIZADO_AUTORIZADO', 'LISTA_PARA_DESPACHO', 'EN_TRANSITO_ORIGEN', 'EN_DEPOSITO_LAMDA', 'EN_REPARTO_LOCAL', 'FINALIZADA_PENDIENTE_LIQUIDACION', 'CERRADA_LIQUIDADA'].includes(o.campana_estado)
         && o.modalidad_pago !== 'RESERVA_PAGO_AL_ARRIBO')
    );

    const hitoActualPagar = hitosPago.find(h => ['EXIGIBLE', 'RECHAZADO', 'COMPROBANTE_SUBIDO', 'PREAUDITADO_LAMDA'].includes(h.estado)) || hitosPago[0] || null;
    const montoTransferirHoy = hitoActualPagar ? Number(hitoActualPagar.monto_final) : Number(o.total_final);

    // Determinar paso activo 1..7
    let pasoActual = 1;
    if (['PENDIENTE_PAGO', 'PENDIENTE_SENA', 'PENDIENTE_PAGO_AL_ARRIBO', 'COMPROBANTE_EN_REVISION', 'ESPERANDO_CARGA_TRANSPORTE'].includes(o.estado)) pasoActual = 2;
    else if (o.estado === 'ESPERANDO_HABILITACION_PAGO') pasoActual = 1;
    else if (o.estado === 'PAGO_LIBERADO' || o.estado === 'SENA_ACREDITADA_PENDIENTE_SALDO') pasoActual = 3;
    else if (o.estado === 'EN_TRANSITO_HACIA_LP') pasoActual = 4;
    else if (o.estado === 'EN_DEPOSITO_LAMDA' || o.estado === 'RETENIDA_CUARENTENA') pasoActual = 5;
    else if (o.estado === 'EN_REPARTO_LOCAL' || o.estado_logistico_lamda === 'EN_CAMINO') pasoActual = 6;
    else if (o.estado === 'ENTREGADA' || o.estado === 'ENTREGADA_PARCIAL') pasoActual = 7;

    const etapas = [
        { paso: 1, key: 'RESERVA', titulo: 'Reserva registrada', completado: pasoActual > 1 || o.estado === 'RESERVADA', activo: pasoActual === 1 },
        { paso: 2, key: 'COBRO', titulo: 'Transferencia al productor', completado: pasoActual > 2, activo: pasoActual === 2 },
        { paso: 3, key: 'LIBERADO', titulo: 'Pago confirmado — Preparando despacho', completado: pasoActual > 3, activo: pasoActual === 3 },
        { paso: 4, key: 'TRANSITO', titulo: 'En viaje hacia La Plata', completado: pasoActual > 4, activo: pasoActual === 4 },
        { paso: 5, key: 'DEPOSITO', titulo: 'Recibido en depósito LAMDA', completado: pasoActual > 5, activo: pasoActual === 5 },
        { paso: 6, key: 'REPARTO', titulo: 'En reparto hacia tu local', completado: pasoActual > 6, activo: pasoActual === 6 },
        { paso: 7, key: 'ENTREGADO', titulo: 'Entregado en tu local', completado: pasoActual === 7, activo: pasoActual === 7 }
    ];

    return {
        orden: {
            id: Number(o.id),
            codigo_orden: o.codigo_orden,
            tipo_comprador: o.tipo_comprador,
            comprador_razon_social: o.comprador_razon_social,
            comprador_nombre_fantasia: o.comprador_nombre_fantasia,
            comprador_cuit: o.comprador_cuit,
            entrega_direccion: o.entrega_direccion,
            entrega_localidad: o.entrega_localidad,
            cantidad_cajas: Number(o.cantidad_cajas),
            kilos_totales: Number(o.kilos_totales),
            precio_plano_unitario_neto: Number(o.precio_plano_unitario_neto),
            alicuota_iva: Number(o.alicuota_iva),
            precio_plano_unitario_final: Number(o.precio_plano_unitario_final),
            ahorro_beneficios_total: Number(o.ahorro_beneficios_total || 0),
            cajas_con_beneficio_preventa: Number(o.cajas_con_beneficio_preventa || 0),
            descuento_preventa_pct: Number(o.descuento_preventa_pct || 0),
            descuento_volumen_pct: Number(o.descuento_volumen_pct || 0),
            modo_facturacion_aplicado: o.modo_facturacion_aplicado || 'MODO_A_FACTURA_UNICA_PRODUCTOR',
            monto_facturable_productor_final: Number(o.monto_facturable_productor_final || o.total_final),
            monto_facturable_lamda_final: Number(o.monto_facturable_lamda_final || 0),
            total_neto: Number(o.total_neto),
            total_final: Number(o.total_final),
            modalidad_pago: o.modalidad_pago || 'PAGO_ANTICIPADO_TOTAL',
            porcentaje_sena_aplicado: Number(o.porcentaje_sena_aplicado || 0),
            monto_sena_final: Number(o.monto_sena_final || 0),
            monto_saldo_final: Number(o.monto_saldo_final || 0),
            escalon_precio_nombre: o.escalon_precio_nombre || 'ANTICIPADO_TOTAL',
            habilitada_para_pagar: Boolean(o.habilitada_para_pagar),
            vencimiento_pago_actual_at: o.vencimiento_pago_actual_at || null,
            estado: o.estado,
            estado_pago: o.estado_pago,
            liberado_para_despacho: Boolean(o.liberado_para_despacho),
            liberado_tipo: o.liberado_tipo,
            cajas_aprobadas_qc: Number(o.cajas_aprobadas_qc || 0),
            cajas_cuarentena_qc: Number(o.cajas_cuarentena_qc || 0),
            cajas_entregadas: Number(o.cajas_entregadas || 0),
            estado_calidad_deposito: o.estado_calidad_deposito,
            motivo_cuarentena: o.motivo_cuarentena,
            motivo_rechazo_pago: o.motivo_rechazo_pago,
            comprobante_archivo_uid: o.comprobante_archivo_uid || null,
            comprobante_url: o.comprobante_archivo_uid ? `/api/public/pool/media/${o.comprobante_archivo_uid}` : null,
            comprobante_subido_at: o.comprobante_subido_at,
            estado_logistico_lamda: o.estado_logistico_lamda,
            receptor_nombre: o.receptor_nombre,
            receptor_dni: o.receptor_dni,
            observaciones_entrega: o.observaciones_entrega,
            foto_entrega_url: o.foto_entrega_url || null,
            fecha_entrega_real: o.fecha_entrega_real,
            created_at: o.created_at
        },
        hitos_pago: hitosPago,
        campana: {
            id: Number(o.campana_id),
            codigo: o.campana_codigo,
            slug: o.campana_slug,
            estado: o.campana_estado,
            titulo_comercial: o.titulo_comercial,
            producto_nombre: o.producto_nombre,
            tipo_envase: o.tipo_envase,
            peso_neto_caja_kg: Number(o.peso_neto_caja_kg),
            cupo_minimo_cajas: Number(o.cupo_minimo_cajas),
            cupo_maximo_cajas: o.cupo_maximo_cajas ? Number(o.cupo_maximo_cajas) : null,
            cajas_reservadas_activas: Number(o.cajas_reservadas_activas),
            disponibles_hasta_maximo: o.cupo_maximo_cajas ? Math.max(0, Number(o.cupo_maximo_cajas) - Number(o.cajas_reservadas_activas || 0)) : null,
            fecha_corte_efectiva: o.fecha_corte_efectiva,
            fecha_salida_comprometida: o.fecha_salida_comprometida,
            fecha_llegada_estimada: o.fecha_llegada_estimada,
            nivel_confianza_cobro: o.nivel_confianza_cobro,
            productor_marca: o.productor_marca
        },
        pago_productor: puedeVerDatosPago ? {
            habilitado: true,
            referencia_transferencia: o.codigo_orden,
            razon_social: o.productor_razon_social,
            cuit: o.productor_cuit,
            condicion_iva: o.productor_condicion_iva,
            banco_nombre: o.productor_banco,
            cbu: o.productor_cbu,
            alias_bancario: o.productor_alias,
            titular_cuenta: o.productor_titular,
            monto_exacto_transferir: montoTransferirHoy,
            hito_actual: hitoActualPagar ? { id: hitoActualPagar.id, tipo_hito: hitoActualPagar.tipo_hito, estado: hitoActualPagar.estado, vence_at: hitoActualPagar.vence_at } : null
        } : {
            habilitado: false,
            mensaje: o.estado === 'ESPERANDO_HABILITACION_PAGO'
                ? 'Garantía activa: no transferís nada todavía. Los datos bancarios se habilitan apenas se complete el cupo mínimo del lote.'
                : (o.estado === 'ESPERANDO_CARGA_TRANSPORTE'
                    ? 'Resguardo activo: el pago se habilita apenas el transporte retire la carga y emita la guía.'
                    : (o.modalidad_pago === 'RESERVA_PAGO_AL_ARRIBO'
                        ? 'Tu reserva quedó confirmada. Los datos bancarios se habilitan al arribo de la mercadería al depósito LAMDA La Plata.'
                        : 'Los datos bancarios del productor se habilitan automáticamente al confirmar el despacho.'))
        },
        pago_lamda: (o.modo_facturacion_pool === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA' && Number(o.monto_facturable_lamda_final || 0) > 0) ? {
            habilitado: puedeVerDatosPago,
            razon_social: 'LAMDA',
            cuit: process.env.COMPANY_CUIT || '23-24892174-9',
            banco_nombre: process.env.COMPANY_BANK || 'Banco Galicia',
            alias_bancario: process.env.COMPANY_ALIAS || 'LAMDA.SER.MARTIN',
            monto_facturable_lamda_final: Number(o.monto_facturable_lamda_final || 0),
            monto_facturable_productor_final: Number(o.monto_facturable_productor_final || 0)
        } : null,
        envio_troncal: o.envio_estado ? {
            estado: o.envio_estado,
            numero_guia_remito: o.numero_guia_remito,
            fecha_salida_transporte: o.fecha_salida_transporte,
            fecha_eta_deposito: o.fecha_eta_deposito,
            fecha_arribo_deposito: o.fecha_arribo_deposito
        } : null,
        paso_actual: pasoActual,
        etapas,
        timeline: evtRes.rows
    };
}

async function registrarVistaCampana(db, { campanaId, visitorKey, tipoVisitante = 'ANONIMO', bunkerClienteId = null, prospectoId = null, tokenAccesoId = null, labelVisitante = 'Visitante' }) {
    if (!visitorKey) return;
    await db.query(
        `INSERT INTO public.pool_vistas_campana (
            campana_id, visitor_key, tipo_visitante, bunker_cliente_id, prospecto_id, token_acceso_id, label_visitante
         ) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (campana_id, visitor_key) DO UPDATE SET
            ultima_vista_at = NOW(),
            cantidad_vistas = pool_vistas_campana.cantidad_vistas + 1,
            label_visitante = COALESCE(NULLIF(EXCLUDED.label_visitante, ''), pool_vistas_campana.label_visitante)`,
        [
            Number(campanaId),
            String(visitorKey).slice(0, 120),
            tipoVisitante,
            bunkerClienteId ? Number(bunkerClienteId) : null,
            prospectoId ? Number(prospectoId) : null,
            tokenAccesoId ? Number(tokenAccesoId) : null,
            String(labelVisitante || 'Visitante').slice(0, 140)
        ]
    );
}

module.exports = {
    ESTADOS_CAMPANA_ANTES_COBRO,
    ESTADOS_CAMPANA_COBRO_Y_POSTERIORES,
    ESTADOS_ORDEN_INACTIVOS,
    round2,
    limpiarCuit,
    registrarEventoAuditoria,
    calcularPrecioPlano,
    evaluarVencimientoCorteSiAplica,
    listarProductores,
    crearProductor,
    listarTransportistas,
    crearTransportista,
    crearCampana,
    listarCampanasAdmin,
    obtenerCampanaDetalle360,
    solicitarCotizacionFlete,
    cargarCotizacionFleteManualAsistida,
    aprobarCotizacionFlete,
    guardarConstructorPrecioPlano,
    publicarYCongelarCampana,
    crearReservaOrden,
    modificarReservaOrden,
    cancelarOrdenPorCliente,
    cerrarRondaACobro,
    prorrogarCampana,
    cancelarCampanaSinCupo,
    cancelarOrdenPorFaltaDePago,
    obtenerContactosReservantesCampana,
    registrarComprobantePagoOrden,
    validarPagoPorProductor,
    liberarOrdenAsistidoPorLamda,
    registrarEntregaATransportePorProductor,
    registrarAvanceTransporte,
    registrarRecepcionDeposito,
    registrarQcParcialOrden,
    confirmarEntregaLocalMvp,
    calcularYGuardarLiquidacion,
    sanitizarCampanaParaComprador,
    obtenerTrackingOrdenPorId,
    registrarVistaCampana
};
