'use strict';

/**
 * Pool Mayorista B2B V2 ("Cartelera de Salidas Confirmadas").
 * Encapsula Acuerdo Marco de productores, Portal Multi-Viaje, cálculo de 3 escalones,
 * ampliación de cupos/pallets, hitos de pago (Nivel 1 contra guía / Nivel 2 inmediato),
 * muro público ordenado de consultas multimedia, alertas de monitoreo y Kill-Switch.
 */

const crypto = require('crypto');
const { pool, ejecutarTransaccion } = require('../config/database');
const { normalizarTelefonoCanonicoAR } = require('./portalB2BAccesoService');
const { crearTokenAcceso } = require('./poolAuthService');
const PoolOla1 = require('./poolOla1Service');

const round2 = (n) => {
    const num = Number(n);
    return Number.isFinite(num) ? Math.round((num + Number.EPSILON) * 100) / 100 : 0;
};

function crearErrorHttp(statusCode, message, extra = {}) {
    const err = new Error(message);
    err.statusCode = statusCode;
    Object.assign(err, extra);
    return err;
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

async function registrarEventoV2(db, {
    campanaId,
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
    archivoId = null
}) {
    const res = await db.query(
        `INSERT INTO public.pool_eventos_auditoria (
            campana_id, orden_id, envio_troncal_id, actor_tipo, actor_id, actor_nombre,
            tipo_evento, entidad_afectada, estado_anterior, estado_nuevo,
            visible_cliente, titulo_visible_cliente, payload, archivo_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14)
         RETURNING *`,
        [
            Number(campanaId),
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
            archivoId ? Number(archivoId) : null
        ]
    );
    return res.rows[0];
}

// ============================================================================
// 1. MOTOR ECONÓMICO DE 3 ESCALONES + COMISIÓN SOBRE MERCADERÍA NETA
// ============================================================================

/**
 * Calcula los 3 escalones finales al comprador (100% Anticipado, Reserva con Seña, Pago al Arribo).
 * La comisión LAMDA se calcula como % sobre el neto mercadería de cada escalón
 * (excluyendo flete e IVA), con piso mínimo opcional (comision_minima_por_caja).
 */
function calcularEstructuraTresEscalones({
    precioProdAnticipadoNeto,
    precioProdSenaNeto = null,
    precioProdArriboNeto = null,
    recargoSenaPorcentaje = 4,
    recargoArriboPorcentaje = 8,
    pesoNetoCajaKg,
    alicuotaIvaProducto = 21,
    fleteTotalNeto = 0,
    cupoTotalCajas,
    comisionPorcentaje = 8,
    comisionMinimaPorCaja = 0
}) {
    const pesoKg = Number(pesoNetoCajaKg || 0);
    const cupo = parseInt(cupoTotalCajas, 10) || 0;
    const ivaPct = Number(alicuotaIvaProducto);
    const fleteTotal = Number(fleteTotalNeto || 0);
    const comPct = Number(comisionPorcentaje || 0);
    const comMin = Number(comisionMinimaPorCaja || 0);

    const pAnt = Number(precioProdAnticipadoNeto || 0);
    if (pAnt <= 0) throw crearErrorHttp(400, 'El precio neto por caja (pago anticipado) debe ser mayor a 0.');
    if (pesoKg <= 0) throw crearErrorHttp(400, 'El peso neto por caja en kg debe ser mayor a 0.');
    if (cupo <= 0) throw crearErrorHttp(400, 'La cantidad total comprometida de cajas debe ser mayor a 0.');
    if (![0, 10.5, 21].includes(ivaPct)) throw crearErrorHttp(400, 'La alícuota de IVA debe ser 0%, 10,5% o 21%.');
    if (fleteTotal < 0 || comPct < 0 || comMin < 0) throw crearErrorHttp(400, 'Flete y comisión no pueden ser negativos.');

    const pSena = precioProdSenaNeto && Number(precioProdSenaNeto) > 0
        ? round2(Number(precioProdSenaNeto))
        : round2(pAnt * (1 + Number(recargoSenaPorcentaje) / 100));
    const pArribo = precioProdArriboNeto && Number(precioProdArriboNeto) > 0
        ? round2(Number(precioProdArriboNeto))
        : round2(pAnt * (1 + Number(recargoArriboPorcentaje) / 100));

    if (pSena < pAnt) {
        throw crearErrorHttp(400, 'El escalón con Seña no puede ser menor al escalón Pago Anticipado.');
    }
    if (pArribo < pSena) {
        throw crearErrorHttp(400, 'El escalón Pago al Arribo no puede ser menor al escalón Reserva con Seña.');
    }

    // Flete 100% incluido en el precio al comprador (prorrateado por caja del viaje comprometido)
    const fletePorCaja = round2(fleteTotal / cupo);

    const calcEscalon = (prodNetoCaja) => {
        // Comisión sobre mercadería neta (sin flete ni IVA), con piso mínimo opcional
        const comPctCalc = round2((prodNetoCaja * comPct) / 100);
        const comisionNetaCaja = round2(Math.max(comPctCalc, comMin));
        const netoClienteCaja = round2(prodNetoCaja + fletePorCaja + comisionNetaCaja);
        const finalClienteCaja = round2(netoClienteCaja * (1 + ivaPct / 100));
        return {
            productor_neto_caja: prodNetoCaja,
            flete_prorrateado_caja: fletePorCaja,
            comision_neta_caja: comisionNetaCaja,
            cliente_neto_caja: netoClienteCaja,
            cliente_neto_kg: round2(netoClienteCaja / pesoKg),
            cliente_final_caja: finalClienteCaja,
            cliente_final_kg: round2(finalClienteCaja / pesoKg)
        };
    };

    return {
        peso_neto_caja_kg: pesoKg,
        alicuota_iva_producto: ivaPct,
        cupo_total_cajas: cupo,
        flete_total_neto: round2(fleteTotal),
        flete_prorrateado_por_caja: fletePorCaja,
        comision_porcentaje: comPct,
        comision_minima_por_caja: comMin,
        escalon_anticipado: calcEscalon(pAnt),
        escalon_sena: calcEscalon(pSena),
        escalon_arribo: calcEscalon(pArribo)
    };
}

// ============================================================================
// 2. ACUERDO MARCO Y PORTAL ÚNICO DEL PRODUCTOR (AUTÓNOMO)
// ============================================================================

async function actualizarAcuerdoMarcoProductor(db, productorId, payload = {}, usuario = {}) {
    const res = await db.query(
        `UPDATE public.pool_productores
         SET acuerdo_marco_vigente = COALESCE($2, acuerdo_marco_vigente),
             nivel_confianza_cobro = COALESCE($3, nivel_confianza_cobro),
             puede_publicar_autonomo = COALESCE($4, puede_publicar_autonomo),
             comision_default_porcentaje = COALESCE($5, comision_default_porcentaje),
             comision_minima_por_caja = COALESCE($6, comision_minima_por_caja),
             cupo_max_cajas_por_viaje = COALESCE($7, cupo_max_cajas_por_viaje),
             dias_recepcion_permitidos = COALESCE($8::jsonb, dias_recepcion_permitidos),
             porcentaje_sena_default = COALESCE($9, porcentaje_sena_default),
             plazo_horas_pago_default = COALESCE($10, plazo_horas_pago_default),
             plazo_horas_saldo_default = COALESCE($11, plazo_horas_saldo_default),
             plazo_horas_arribo_default = COALESCE($12, plazo_horas_arribo_default),
             proveedor_supabase_id = COALESCE($13::uuid, proveedor_supabase_id),
             motivo_suspension_acuerdo = $14,
             bloqueo_publicacion_hasta = $15,
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [
            Number(productorId),
            payload.acuerdo_marco_vigente !== undefined ? Boolean(payload.acuerdo_marco_vigente) : null,
            payload.nivel_confianza_cobro || null,
            payload.puede_publicar_autonomo !== undefined ? Boolean(payload.puede_publicar_autonomo) : null,
            payload.comision_default_porcentaje !== undefined ? Number(payload.comision_default_porcentaje) : null,
            payload.comision_minima_por_caja !== undefined ? Number(payload.comision_minima_por_caja) : null,
            payload.cupo_max_cajas_por_viaje !== undefined && payload.cupo_max_cajas_por_viaje !== null ? parseInt(payload.cupo_max_cajas_por_viaje, 10) : null,
            Array.isArray(payload.dias_recepcion_permitidos) ? JSON.stringify(payload.dias_recepcion_permitidos) : null,
            payload.porcentaje_sena_default !== undefined ? Number(payload.porcentaje_sena_default) : null,
            payload.plazo_horas_pago_default !== undefined ? parseInt(payload.plazo_horas_pago_default, 10) : null,
            payload.plazo_horas_saldo_default !== undefined ? parseInt(payload.plazo_horas_saldo_default, 10) : null,
            payload.plazo_horas_arribo_default !== undefined ? parseInt(payload.plazo_horas_arribo_default, 10) : null,
            payload.proveedor_supabase_id ? String(payload.proveedor_supabase_id).trim() : null,
            payload.motivo_suspension_acuerdo ? String(payload.motivo_suspension_acuerdo).trim() : null,
            payload.bloqueo_publicacion_hasta || null
        ]
    );
    if (res.rowCount === 0) throw crearErrorHttp(404, 'Productor no encontrado.');
    const prod = res.rows[0];

    // Propagar el Acuerdo en alguna campaña si tiene abierta, o registrar en última campaña si existe
    const campAny = await db.query(`SELECT id FROM public.pool_campanas WHERE productor_id = $1 ORDER BY id DESC LIMIT 1`, [prod.id]);
    if (campAny.rowCount > 0) {
        await registrarEventoV2(db, {
            campanaId: campAny.rows[0].id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'ACUERDO_MARCO_ACTUALIZADO',
            entidadAfectada: 'PRODUCTOR_ACUERDO',
            payload: {
                productor_id: prod.id,
                nivel_confianza_cobro: prod.nivel_confianza_cobro,
                comision_default_porcentaje: prod.comision_default_porcentaje,
                comision_minima_por_caja: prod.comision_minima_por_caja,
                acuerdo_marco_vigente: prod.acuerdo_marco_vigente,
                puede_publicar_autonomo: prod.puede_publicar_autonomo
            }
        });
    }
    return prod;
}

async function emitirPortalProductorToken(db, productorId, { baseUrlOverride = '', expiresDays = 180, usuario = {} } = {}) {
    const pRes = await db.query(`SELECT * FROM public.pool_productores WHERE id = $1 LIMIT 1`, [Number(productorId)]);
    if (pRes.rowCount === 0) throw crearErrorHttp(404, 'Productor no encontrado.');
    const prod = pRes.rows[0];

    const tok = await crearTokenAcceso(db, {
        rol: 'PRODUCTOR_PORTAL',
        productorId: prod.id,
        baseUrlOverride,
        destinatarioLabel: prod.nombre_marca || prod.razon_social,
        destinatarioContacto: prod.telefono_whatsapp || prod.email || '',
        permisos: ['PORTAL_PRODUCTOR_V2', 'PUBLICAR_VIAJE', 'RESPONDER_CONSULTAS', 'VALIDAR_PAGOS'],
        expiresDays,
        createdByUsuarioId: usuario?.id || null
    });
    return { productor: prod, token: tok };
}

/**
 * Construye toda la vista austera Multi-Viaje para el Portal Único del Productor.
 */
async function obtenerPortalProductorV2(db, productorId, { focusCampanaId = null } = {}) {
    const pRes = await db.query(`SELECT * FROM public.pool_productores WHERE id = $1 LIMIT 1`, [Number(productorId)]);
    if (pRes.rowCount === 0) throw crearErrorHttp(404, 'Productor no encontrado.');
    const prod = pRes.rows[0];

    const [campsRes, transpRes] = await Promise.all([
        db.query(
            `SELECT c.*,
                    (SELECT COUNT(*)::int FROM public.pool_consultas q
                     WHERE q.campana_id = c.id AND q.visible_publico = TRUE AND q.respondida_at IS NULL) AS consultas_sin_responder,
                    (SELECT COUNT(*)::int FROM public.pool_orden_pagos hp
                     WHERE hp.campana_id = c.id AND hp.estado = 'COMPROBANTE_SUBIDO') AS pagos_por_validar
             FROM public.pool_campanas c
             WHERE c.productor_id = $1
             ORDER BY c.id DESC`,
            [prod.id]
        ),
        db.query(`SELECT id, nombre_comercial, razon_social, telefono_whatsapp, email, zonas_cobertura,
                         opera_retiro_planta_origen, opera_cabecera_intermedia, direccion_cabecera_intermedia,
                         llega_puerta_la_plata, frecuencia_habitual_texto, calificacion_base_operativa
                  FROM public.pool_transportistas WHERE activo = TRUE ORDER BY nombre_comercial ASC`)
    ]);

    const campIds = campsRes.rows.map(c => Number(c.id));
    let cotizaciones = [];
    let ordenes = [];
    let hitosPago = [];
    let consultas = [];
    let archivos = [];
    let cupos = [];
    let envios = [];
    let tramosFlete = [];

    if (campIds.length > 0) {
        const [cotR, ordR, hitR, conR, arcR, cupR, envR, tramR] = await Promise.all([
            db.query(
                `SELECT fc.*, t.nombre_comercial AS transportista_nombre
                 FROM public.pool_flete_cotizaciones fc
                 LEFT JOIN public.pool_transportistas t ON t.id = fc.transportista_id
                 WHERE fc.campana_id = ANY($1::bigint[])
                 ORDER BY fc.created_at DESC`,
                [campIds]
            ),
            db.query(
                `SELECT o.*, ac.archivo_uid AS comprobante_archivo_uid
                 FROM public.pool_ordenes o
                 LEFT JOIN public.pool_archivos ac ON ac.id = o.comprobante_archivo_id
                 WHERE o.campana_id = ANY($1::bigint[])
                   AND o.estado NOT IN ('CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO')
                 ORDER BY o.id DESC`,
                [campIds]
            ),
            db.query(
                `SELECT hp.*, a.archivo_uid AS comprobante_archivo_uid,
                        o.codigo_orden, o.comprador_razon_social, o.comprador_nombre_fantasia, o.comprador_cuit, o.comprador_condicion_iva,
                        o.cantidad_cajas, o.modalidad_pago, o.factura_productor_nro,
                        o.monto_facturable_productor_final, o.monto_facturable_lamda_final
                 FROM public.pool_orden_pagos hp
                 JOIN public.pool_ordenes o ON o.id = hp.orden_id
                 LEFT JOIN public.pool_archivos a ON a.id = hp.comprobante_archivo_id
                 WHERE hp.campana_id = ANY($1::bigint[])
                 ORDER BY hp.orden_id DESC, hp.numero_hito ASC`,
                [campIds]
            ),
            listarConsultasPorCampanas(db, campIds, { incluirOcultas: false }),
            db.query(
                `SELECT * FROM public.pool_archivos
                 WHERE campana_id = ANY($1::bigint[]) AND activo = TRUE
                   AND categoria IN ('FOTO_LOTE','CERTIFICADO_LOTE','VIDEO_PLANTA','VIDEO_PRODUCTO','AUDIO_PRODUCTOR')
                 ORDER BY created_at DESC`,
                [campIds]
            ),
            db.query(
                `SELECT * FROM public.pool_campana_cupos WHERE campana_id = ANY($1::bigint[]) ORDER BY numero_tramo ASC`,
                [campIds]
            ),
            db.query(
                `SELECT et.*, a.archivo_uid AS remito_archivo_uid
                 FROM public.pool_envios_troncales et
                 LEFT JOIN public.pool_archivos a ON a.id = et.remito_archivo_id
                 WHERE et.campana_id = ANY($1::bigint[])`,
                [campIds]
            ),
            db.query(
                `SELECT * FROM public.pool_flete_tramos
                 WHERE campana_id = ANY($1::bigint[])
                 ORDER BY campana_id ASC, orden_tramo ASC`,
                [campIds]
            )
        ]);
        cotizaciones = cotR.rows;
        ordenes = ordR.rows;
        hitosPago = hitR.rows;
        consultas = conR;
        archivos = arcR.rows.map(a => ({ ...a, url_publica: `/api/public/pool/media/${a.archivo_uid}` }));
        cupos = cupR.rows;
        envios = envR.rows;
        tramosFlete = tramR.rows;
    }

    const vidrieraMap = await PoolOla1.obtenerMediaVidrieraPorProductores(db, [prod.id]);
    const vidrieraMedia = vidrieraMap.get(Number(prod.id)) || [];
    const vidriera = PoolOla1.construirVidrieraPublicaDesdeRow(prod, vidrieraMedia);

    const hitosPorOrden = new Map();
    for (const h of hitosPago) {
        const oid = Number(h.orden_id);
        if (!hitosPorOrden.has(oid)) hitosPorOrden.set(oid, []);
        hitosPorOrden.get(oid).push({
            ...h,
            comprobante_url: h.comprobante_archivo_uid ? `/api/public/pool/media/${h.comprobante_archivo_uid}` : null
        });
    }

    const PoolCompulsa = require('./poolCompulsaTransporteService');
    const confMap = await PoolCompulsa.calcularConfiabilidadTransportistasMap(db, transpRes.rows.map(t => t.id)).catch(() => new Map());
    const transportistasEnriquecidos = transpRes.rows.map(t => ({
        ...t,
        confiabilidad: confMap.get(Number(t.id)) || null
    }));

    const compulsasProd = await PoolCompulsa.listarCompulsas(db, { productorId: prod.id }).catch(() => []);
    const compulsaPorCampana = new Map();
    const compulsasIndependientes = [];
    for (const cp of compulsasProd) {
        if (cp.campana_id) {
            const cidKey = Number(cp.campana_id);
            if (!compulsaPorCampana.has(cidKey)) {
                const det = await PoolCompulsa.obtenerDetalleCompulsaComparativa(db, cp.id).catch(() => null);
                if (det) compulsaPorCampana.set(cidKey, det);
            }
        } else {
            compulsasIndependientes.push(cp);
        }
    }

    const viajes = campsRes.rows.map((c) => {
        const cid = Number(c.id);
        const ordViaje = ordenes.filter(o => Number(o.campana_id) === cid).map(o => ({
            ...o,
            comprobante_url: o.comprobante_archivo_uid ? `/api/public/pool/media/${o.comprobante_archivo_uid}` : null,
            hitos_pago: hitosPorOrden.get(Number(o.id)) || []
        }));
        const hitosViaje = hitosPago.filter(h => Number(h.campana_id) === cid).map(h => ({
            ...h,
            comprobante_url: h.comprobante_archivo_uid ? `/api/public/pool/media/${h.comprobante_archivo_uid}` : null
        }));
        return {
            ...c,
            envio_troncal: envios.find(e => Number(e.campana_id) === cid) || null,
            flete_tramos: tramosFlete.filter(t => Number(t.campana_id) === cid),
            compulsa_flete: compulsaPorCampana.get(cid) || null,
            cotizaciones_flete: cotizaciones.filter(q => Number(q.campana_id) === cid),
            ordenes: ordViaje,
            hitos_pago: hitosViaje,
            consultas: consultas.filter(q => Number(q.campana_id) === cid),
            archivos: archivos.filter(a => Number(a.campana_id) === cid),
            cupos_tramos: cupos.filter(k => Number(k.campana_id) === cid)
        };
    });

    const totales = {
        pagos_por_validar: hitosPago.filter(h => ['COMPROBANTE_SUBIDO', 'PREAUDITADO_LAMDA'].includes(h.estado)).length
            + ordenes.filter(o => o.estado === 'COMPROBANTE_EN_REVISION' && !(hitosPorOrden.get(Number(o.id)) || []).length).length,
        pagos_preauditados_lamda: hitosPago.filter(h => h.estado === 'PREAUDITADO_LAMDA').length,
        consultas_sin_responder: consultas.filter(q => !q.respondida_at).length,
        cajas_vendidas_activas: viajes.reduce((acc, v) => acc + Number(v.cajas_reservadas_activas || 0), 0),
        viajes_activos: viajes.filter(v => !['CERRADA_LIQUIDADA', 'CANCELADA_ADMINISTRATIVA', 'CANCELADA_SIN_CUPO'].includes(v.estado)).length
    };

    return {
        productor: prod,
        vidriera,
        vidriera_media: vidrieraMedia,
        focus_campana_id: focusCampanaId ? Number(focusCampanaId) : null,
        transportistas: transportistasEnriquecidos,
        compulsas_independientes: compulsasIndependientes,
        totales,
        viajes
    };
}

/**
 * Productor crea un borrador de envío autónomo sujeto a su Acuerdo Marco.
 */
async function crearBorradorViajeProductor(db, productorId, data = {}) {
    const pRes = await db.query(`SELECT * FROM public.pool_productores WHERE id = $1 LIMIT 1`, [Number(productorId)]);
    if (pRes.rowCount === 0) throw crearErrorHttp(404, 'Productor no encontrado.');
    const prod = pRes.rows[0];

    if (!prod.acuerdo_marco_vigente || !prod.puede_publicar_autonomo) {
        throw crearErrorHttp(403, 'Tu Acuerdo Marco actual requiere habilitación administrativa de LAMDA para publicar envíos.');
    }
    if (prod.bloqueo_publicacion_hasta && new Date(prod.bloqueo_publicacion_hasta).getTime() > Date.now()) {
        throw crearErrorHttp(403, `Publicación suspendida temporalmente: ${prod.motivo_suspension_acuerdo || 'Contactá a LAMDA'}`);
    }

    const totalCajas = parseInt(data.cupo_maximo_cajas || data.total_cajas || data.cupo_minimo_cajas, 10) || 10;
    if (prod.cupo_max_cajas_por_viaje && totalCajas > Number(prod.cupo_max_cajas_por_viaje)) {
        throw crearErrorHttp(400, `Tu Acuerdo Marco permite hasta ${prod.cupo_max_cajas_por_viaje} cajas iniciales por viaje.`);
    }

    const pesoNeto = Number(data.peso_neto_caja_kg || 10);
    const productoNombre = String(data.producto_nombre || '').trim();
    if (!productoNombre) throw crearErrorHttp(400, 'Indicá el nombre del producto.');
    const fechaSalida = data.fecha_salida_comprometida ? new Date(data.fecha_salida_comprometida) : new Date(Date.now() + 4 * 86400000);
    const fechaLlegada = data.fecha_llegada_estimada ? new Date(data.fecha_llegada_estimada) : new Date(fechaSalida.getTime() + 2 * 86400000);
    const fechaLimiteAnt = data.fecha_limite_pago_anticipado
        ? new Date(data.fecha_limite_pago_anticipado)
        : new Date(fechaSalida.getTime() - 12 * 3600 * 1000);

    const codigo = `POOL-${new Date().getFullYear()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const slug = `${slugify(`${prod.nombre_marca}-${productoNombre}`)}-${crypto.randomBytes(2).toString('hex')}`;

    const reglasValidas = new Set(['AL_COMPLETAR_CUPO', 'CONTRA_GUIA_TRANSPORTE', 'INMEDIATA_NIVEL_2']);
    const reglaRaw = String(data.regla_activacion_sena || '').trim().toUpperCase();
    const reglaSena = reglasValidas.has(reglaRaw)
        ? reglaRaw
        : ((prod.nivel_confianza_cobro === 'NIVEL_2_INMEDIATO') ? 'INMEDIATA_NIVEL_2' : 'CONTRA_GUIA_TRANSPORTE');
    const cupoMin = parseInt(data.cupo_minimo_cajas, 10) || 1;

    return ejecutarTransaccion(async (client) => {
        const ins = await client.query(
            `INSERT INTO public.pool_campanas (
                codigo, slug, productor_id, estado, titulo_comercial, producto_nombre,
                calibre_categoria, cosecha, origen_texto, tipo_envase,
                peso_neto_caja_kg, peso_bruto_caja_kg, condiciones_estiba, notas_tecnicas,
                cupo_minimo_cajas, cupo_maximo_cajas, fecha_corte_sugerida, fecha_corte_efectiva,
                fecha_salida_comprometida, fecha_llegada_estimada, fecha_limite_pago_anticipado,
                porcentaje_sena, plazo_horas_subir_comprobante, plazo_horas_pagar_saldo_arribo, plazo_horas_pago_al_arribo,
                permite_ampliacion_cupo, nivel_confianza_cobro, regla_activacion_sena,
                alicuota_iva_producto, pagador_flete, comision_tipo, comision_valor, comision_minima_por_caja
             ) VALUES (
                $1,$2,$3,'EN_COTIZACION_FLETE',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,
                $14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,'PRODUCTOR','PORCENTAJE',$29,$30
             ) RETURNING *`,
            [
                codigo,
                slug,
                prod.id,
                String(data.titulo_comercial || `${prod.nombre_marca} — ${productoNombre}`).trim(),
                productoNombre,
                data.calibre_categoria ? String(data.calibre_categoria).trim() : null,
                data.cosecha ? String(data.cosecha).trim() : String(new Date().getFullYear()),
                data.origen_texto ? String(data.origen_texto).trim() : [prod.localidad, prod.provincia].filter(Boolean).join(', '),
                String(data.tipo_envase || `Caja x ${pesoNeto} kg`).trim(),
                pesoNeto,
                round2(pesoNeto + 0.6),
                data.condiciones_estiba || 'Carga seca alimentaria.',
                data.notas_tecnicas ? String(data.notas_tecnicas).trim() : null,
                cupoMin,
                totalCajas,
                fechaLlegada,
                fechaLlegada,
                fechaSalida,
                fechaLlegada,
                fechaLimiteAnt,
                Number(data.porcentaje_sena || prod.porcentaje_sena_default || 30),
                parseInt(data.plazo_horas_subir_comprobante || prod.plazo_horas_pago_default || 48, 10),
                parseInt(data.plazo_horas_pagar_saldo_arribo || prod.plazo_horas_saldo_default || 48, 10),
                parseInt(data.plazo_horas_pago_al_arribo || prod.plazo_horas_arribo_default || 72, 10),
                data.permite_ampliacion_cupo !== false,
                prod.nivel_confianza_cobro || 'NIVEL_1_CONTRA_GUIA',
                reglaSena,
                data.alicuota_iva_producto !== undefined ? Number(data.alicuota_iva_producto) : 21,
                Number(prod.comision_default_porcentaje || 8),
                Number(prod.comision_minima_por_caja || 0)
            ]
        );
        const camp = ins.rows[0];

        await client.query(
            `INSERT INTO public.pool_campana_cupos (campana_id, numero_tramo, cantidad_cajas, descripcion_tramo, agregado_por_actor)
             VALUES ($1, 1, $2, 'Carga inicial comprometida', 'PRODUCTOR')`,
            [camp.id, totalCajas]
        );

        await registrarEventoV2(client, {
            campanaId: camp.id,
            actorTipo: 'PRODUCTOR',
            actorNombre: prod.nombre_marca,
            tipoEvento: 'VIAJE_BORRADOR_AUTONOMO_CREADO',
            entidadAfectada: 'CAMPANA',
            estadoNuevo: 'EN_COTIZACION_FLETE',
            payload: { codigo: camp.codigo, total_cajas: totalCajas, fecha_salida: fechaSalida }
        });

        return camp;
    });
}

/**
 * Productor cotiza/cierra el flete con transporte y publica directo como PUBLICADA_PREVENTA (sin peaje de LAMDA).
 */
async function publicarViajeAutonomoProductor(db, campanaId, productorId, payload = {}) {
    return ejecutarTransaccion(async (client) => {
        const campRes = await client.query(
            `SELECT c.*, p.razon_social, p.nombre_marca, p.cuit, p.condicion_iva, p.provincia, p.localidad,
                    p.cbu, p.alias_bancario, p.banco_nombre, p.titular_cuenta,
                    p.acuerdo_marco_vigente, p.puede_publicar_autonomo, p.nivel_confianza_cobro AS prod_nivel,
                    p.comision_default_porcentaje, p.comision_minima_por_caja AS prod_comision_min
             FROM public.pool_campanas c
             JOIN public.pool_productores p ON p.id = c.productor_id
             WHERE c.id = $1 AND c.productor_id = $2
             FOR UPDATE OF c`,
            [Number(campanaId), Number(productorId)]
        );
        if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Viaje no encontrado para este productor.');
        const c = campRes.rows[0];
        if (c.snapshot_congelado_at) throw crearErrorHttp(409, 'Este viaje ya fue publicado y congelado.');
        if (!c.acuerdo_marco_vigente || !c.puede_publicar_autonomo) {
            throw crearErrorHttp(403, 'Acuerdo Marco inactivo para publicación autónoma.');
        }
        if (!c.cuit || (!c.cbu && !c.alias_bancario)) {
            throw crearErrorHttp(400, 'El productor debe tener CUIT y CBU/Alias registrados en su Acuerdo Marco.');
        }

        // Resolver flete: puede elegir cotización ya cargada, o informar flete acordado con transporte
        let cotizacionId = payload.cotizacion_flete_id ? Number(payload.cotizacion_flete_id) : c.cotizacion_flete_aprobada_id;
        let fleteNeto = payload.flete_total_neto !== undefined ? Number(payload.flete_total_neto) : null;

        if (cotizacionId) {
            const cotR = await client.query(
                `SELECT * FROM public.pool_flete_cotizaciones WHERE id = $1 AND campana_id = $2 LIMIT 1`,
                [cotizacionId, c.id]
            );
            if (cotR.rowCount === 0) throw crearErrorHttp(404, 'Cotización de flete no encontrada.');
            if (fleteNeto === null) fleteNeto = Number(cotR.rows[0].monto_neto);
            await client.query(`UPDATE public.pool_flete_cotizaciones SET estado = 'RECHAZADA', updated_at = NOW() WHERE campana_id = $1 AND id <> $2 AND estado <> 'RECHAZADA'`, [c.id, cotizacionId]);
            await client.query(`UPDATE public.pool_flete_cotizaciones SET estado = 'APROBADA', updated_at = NOW() WHERE id = $1`, [cotizacionId]);
        } else if (fleteNeto !== null && fleteNeto >= 0) {
            const tNombre = String(payload.nombre_transporte_acordado || 'Transporte contratado por productor').trim();
            const cajasEst = parseInt(payload.cupo_maximo_cajas || c.cupo_maximo_cajas || 10, 10);
            const kgEst = round2(cajasEst * Number(c.peso_bruto_caja_kg || c.peso_neto_caja_kg || 10));
            const insCot = await client.query(
                `INSERT INTO public.pool_flete_cotizaciones (
                    campana_id, transportista_id, nombre_transporte_snapshot, estado, origen_carga,
                    origen_direccion, destino_direccion, cajas_estimadas, kilos_totales_estimados,
                    monto_neto, alicuota_iva, monto_total, nota_asistida, observaciones_transporte, cotizada_at, aprobada_at
                 ) VALUES ($1,$2,$3,'APROBADA','MANUAL_ASISTIDA_LAMDA',$4,'Depósito LAMDA La Plata, Buenos Aires',$5,$6,$7,21,$8,$9,$9,NOW(),NOW())
                 RETURNING id`,
                [
                    c.id,
                    payload.transportista_id ? Number(payload.transportista_id) : null,
                    tNombre,
                    c.origen_texto || [c.localidad, c.provincia].filter(Boolean).join(', ') || 'Planta productor',
                    cajasEst,
                    kgEst,
                    fleteNeto,
                    round2(fleteNeto * 1.21),
                    'Flete cerrado en previa del productor'
                ]
            );
            cotizacionId = insCot.rows[0].id;
        } else {
            throw crearErrorHttp(400, 'Seleccioná una cotización de flete o ingresá el costo total de flete acordado con tu transporte.');
        }

        const cupoTotal = parseInt(payload.cupo_maximo_cajas || c.cupo_maximo_cajas || 10, 10);
        const calc = calcularEstructuraTresEscalones({
            precioProdAnticipadoNeto: payload.precio_prod_anticipado_neto ?? payload.precio_productor_neto_caja ?? c.precio_prod_anticipado_neto ?? c.precio_productor_neto_caja,
            precioProdSenaNeto: payload.precio_prod_sena_neto ?? c.precio_prod_sena_neto,
            precioProdArriboNeto: payload.precio_prod_arribo_neto ?? c.precio_prod_arribo_neto,
            recargoSenaPorcentaje: payload.recargo_sena_porcentaje ?? 4,
            recargoArriboPorcentaje: payload.recargo_arribo_porcentaje ?? 8,
            pesoNetoCajaKg: payload.peso_neto_caja_kg ?? c.peso_neto_caja_kg,
            alicuotaIvaProducto: payload.alicuota_iva_producto ?? c.alicuota_iva_producto,
            fleteTotalNeto: fleteNeto,
            cupoTotalCajas: cupoTotal,
            comisionPorcentaje: Number(c.comision_default_porcentaje ?? 8),
            comisionMinimaPorCaja: Number(c.prod_comision_min ?? 0)
        });

        const pctSena = Number(payload.porcentaje_sena ?? c.porcentaje_sena ?? 30);
        const fechaSalida = payload.fecha_salida_comprometida ? new Date(payload.fecha_salida_comprometida) : (c.fecha_salida_comprometida || new Date(Date.now() + 4 * 86400000));
        const fechaLlegada = payload.fecha_llegada_estimada ? new Date(payload.fecha_llegada_estimada) : (c.fecha_llegada_estimada || new Date(fechaSalida.getTime() + 2 * 86400000));
        const fechaLimAnt = payload.fecha_limite_pago_anticipado
            ? new Date(payload.fecha_limite_pago_anticipado)
            : (c.fecha_limite_pago_anticipado || new Date(fechaSalida.getTime() - 12 * 3600 * 1000));

        const fotosRes = await client.query(
            `SELECT archivo_uid, categoria, mime_type, duracion_segundos FROM public.pool_archivos
             WHERE campana_id = $1 AND activo = TRUE AND categoria IN ('FOTO_LOTE','CERTIFICADO_LOTE','VIDEO_PLANTA','VIDEO_PRODUCTO','AUDIO_PRODUCTOR')
             ORDER BY created_at ASC`,
            [c.id]
        );

        const snapObj = {
            version: 2,
            congelado_at: new Date().toISOString(),
            codigo: c.codigo,
            slug: c.slug,
            titulo_comercial: c.titulo_comercial,
            producto_nombre: c.producto_nombre,
            peso_neto_caja_kg: calc.peso_neto_caja_kg,
            cupo_maximo_cajas: cupoTotal,
            fecha_salida_comprometida: fechaSalida.toISOString(),
            fecha_llegada_estimada: fechaLlegada.toISOString(),
            escalones_finales: {
                anticipado_final_caja: calc.escalon_anticipado.cliente_final_caja,
                sena_final_caja: calc.escalon_sena.cliente_final_caja,
                arribo_final_caja: calc.escalon_arribo.cliente_final_caja
            }
        };
        const snapStr = JSON.stringify(snapObj);
        const snapSha = crypto.createHash('sha256').update(snapStr).digest('hex');

        const upd = await client.query(
            `UPDATE public.pool_campanas
             SET estado = 'PUBLICADA_PREVENTA',
                 cotizacion_flete_aprobada_id = $2,
                 cupo_maximo_cajas = $3,
                 fecha_salida_comprometida = $4,
                 fecha_llegada_estimada = $5,
                 fecha_corte_efectiva = $5,
                 fecha_limite_pago_anticipado = $6,
                 porcentaje_sena = $7,
                 plazo_horas_subir_comprobante = COALESCE($8, plazo_horas_subir_comprobante),
                 plazo_horas_pagar_saldo_arribo = COALESCE($9, plazo_horas_pagar_saldo_arribo),
                 plazo_horas_pago_al_arribo = COALESCE($10, plazo_horas_pago_al_arribo),
                 nivel_confianza_cobro = $11,
                 flete_prorrateado_por_caja = $12,
                 comision_tipo = 'PORCENTAJE',
                 comision_valor = $13,
                 comision_minima_por_caja = $14,
                 precio_productor_neto_caja = $15,
                 precio_prod_anticipado_neto = $15,
                 precio_prod_sena_neto = $16,
                 precio_prod_arribo_neto = $17,
                 comision_neta_por_caja = $18,
                 comision_anticipado_neta_caja = $18,
                 comision_sena_neta_caja = $19,
                 comision_arribo_neta_caja = $20,
                 precio_plano_neto_caja = $21,
                 precio_plano_neto_kg = $22,
                 precio_plano_final_caja = $23,
                 precio_plano_final_kg = $24,
                 precio_anticipado_neto_caja = $21,
                 precio_anticipado_final_caja = $23,
                 precio_anticipado_final_kg = $24,
                 precio_sena_neto_caja = $25,
                 precio_sena_final_caja = $26,
                 precio_sena_final_kg = $27,
                 precio_arribo_neto_caja = $28,
                 precio_arribo_final_caja = $29,
                 precio_arribo_final_kg = $30,
                 snapshot_publicado_json = $31::jsonb,
                 snapshot_sha256 = $32,
                 snapshot_congelado_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [
                c.id,
                cotizacionId,
                cupoTotal,
                fechaSalida,
                fechaLlegada,
                fechaLimAnt,
                pctSena,
                payload.plazo_horas_subir_comprobante ? parseInt(payload.plazo_horas_subir_comprobante, 10) : null,
                payload.plazo_horas_pagar_saldo_arribo ? parseInt(payload.plazo_horas_pagar_saldo_arribo, 10) : null,
                payload.plazo_horas_pago_al_arribo ? parseInt(payload.plazo_horas_pago_al_arribo, 10) : null,
                c.prod_nivel || 'NIVEL_1_CONTRA_GUIA',
                calc.flete_prorrateado_por_caja,
                calc.comision_porcentaje,
                calc.comision_minima_por_caja,
                calc.escalon_anticipado.productor_neto_caja,
                calc.escalon_sena.productor_neto_caja,
                calc.escalon_arribo.productor_neto_caja,
                calc.escalon_anticipado.comision_neta_caja,
                calc.escalon_sena.comision_neta_caja,
                calc.escalon_arribo.comision_neta_caja,
                calc.escalon_anticipado.cliente_neto_caja,
                calc.escalon_anticipado.cliente_neto_kg,
                calc.escalon_anticipado.cliente_final_caja,
                calc.escalon_anticipado.cliente_final_kg,
                calc.escalon_sena.cliente_neto_caja,
                calc.escalon_sena.cliente_final_caja,
                calc.escalon_sena.cliente_final_kg,
                calc.escalon_arribo.cliente_neto_caja,
                calc.escalon_arribo.cliente_final_caja,
                calc.escalon_arribo.cliente_final_kg,
                snapStr,
                snapSha
            ]
        );

        // Asegurar envío troncal listo para tracking del camión cuando salga
        const cotRow = await client.query(`SELECT transportista_id FROM public.pool_flete_cotizaciones WHERE id = $1`, [cotizacionId]);
        await client.query(
            `INSERT INTO public.pool_envios_troncales (campana_id, cotizacion_aprobada_id, transportista_id, estado, fecha_eta_deposito)
             VALUES ($1,$2,$3,'PENDIENTE_RETIRO',$4)
             ON CONFLICT (campana_id) DO NOTHING`,
            [c.id, cotizacionId, cotRow.rows[0]?.transportista_id || null, fechaLlegada]
        );

        await registrarEventoV2(client, {
            campanaId: c.id,
            actorTipo: 'PRODUCTOR',
            actorNombre: c.nombre_marca,
            tipoEvento: 'VIAJE_PUBLICADO_AUTONOMO_V2',
            entidadAfectada: 'CAMPANA',
            estadoAnterior: c.estado,
            estadoNuevo: 'PUBLICADA_PREVENTA',
            payload: {
                cupo_maximo_cajas: cupoTotal,
                escalon_anticipado_final: calc.escalon_anticipado.cliente_final_caja,
                escalon_sena_final: calc.escalon_sena.cliente_final_caja,
                escalon_arribo_final: calc.escalon_arribo.cliente_final_caja,
                media_count: fotosRes.rowCount
            }
        });

        return { campana: upd.rows[0], calculo: calc };
    });
}

/**
 * Productor amplía el cupo disponible acoplando un 2do pallet o tramo al mismo viaje.
 */
async function ampliarCupoViajeProductor(db, campanaId, productorId = null, { cantidadCajasAdicionales, descripcionTramo = '2do pallet acoplado al mismo viaje', diferenciaFlete = 0 } = {}, actor = { tipo: 'PRODUCTOR', nombre: 'Productor' }) {
    const qtyAdd = parseInt(cantidadCajasAdicionales, 10);
    if (!Number.isInteger(qtyAdd) || qtyAdd <= 0) {
        throw crearErrorHttp(400, 'Indicá una cantidad positiva de cajas adicionales para ampliar el cupo.');
    }

    return ejecutarTransaccion(async (client) => {
        const campRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [Number(campanaId)]);
        if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Viaje no encontrado.');
        const camp = campRes.rows[0];
        if (productorId && Number(camp.productor_id) !== Number(productorId)) {
            throw crearErrorHttp(403, 'Este viaje no pertenece a tu cuenta de productor.');
        }
        if (camp.pausada_por_lamda) {
            throw crearErrorHttp(409, 'El viaje está pausado por LAMDA.');
        }
        if (!['PUBLICADA_PREVENTA', 'PUBLICADA', 'CUPO_ALCANZADO_ABIERTA', 'EN_TRANSITO', 'EN_TRANSITO_ORIGEN'].includes(camp.estado)) {
            throw crearErrorHttp(409, `No se puede ampliar cupo en estado ${camp.estado}.`);
        }

        const tramosRes = await client.query(
            `SELECT COALESCE(MAX(numero_tramo), 1)::int AS max_tramo FROM public.pool_campana_cupos WHERE campana_id = $1`,
            [camp.id]
        );
        const nextTramo = Number(tramosRes.rows[0].max_tramo || 1) + 1;
        const nuevoCupoMax = Number(camp.cupo_maximo_cajas || camp.cupo_minimo_cajas || 0) + qtyAdd;

        const insTramo = await client.query(
            `INSERT INTO public.pool_campana_cupos (campana_id, numero_tramo, cantidad_cajas, descripcion_tramo, agregado_por_actor, diferencia_flete_acordada)
             VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
            [camp.id, nextTramo, qtyAdd, String(descripcionTramo || `Ampliación #${nextTramo}`).trim(), actor.tipo || 'PRODUCTOR', round2(diferenciaFlete)]
        );

        const updCamp = await client.query(
            `UPDATE public.pool_campanas
             SET cupo_maximo_cajas = $2, updated_at = NOW()
             WHERE id = $1 RETURNING *`,
            [camp.id, nuevoCupoMax]
        );

        await registrarEventoV2(client, {
            campanaId: camp.id,
            actorTipo: actor.tipo || 'PRODUCTOR',
            actorNombre: actor.nombre || 'Productor',
            tipoEvento: 'CUPO_VIAJE_AMPLIADO',
            entidadAfectada: 'CUPO_VIAJE',
            estadoAnterior: String(camp.cupo_maximo_cajas),
            estadoNuevo: String(nuevoCupoMax),
            payload: { tramo: nextTramo, cajas_agregadas: qtyAdd, descripcion: descripcionTramo }
        });

        return { campana: updCamp.rows[0], tramo: insTramo.rows[0] };
    });
}

// ============================================================================
// 3. MONITOREO POR EXCEPCIÓN Y KILL-SWITCH LAMDA
// ============================================================================

async function pausarOReanudarCampanaLamda(db, campanaId, { pausar = true, motivo = '' } = {}, usuario = {}) {
    const cleanMotivo = String(motivo || '').trim();
    if (pausar && cleanMotivo.length < 5) {
        throw crearErrorHttp(400, 'Indicá el motivo operativo para pausar preventivamente esta publicación.');
    }

    return ejecutarTransaccion(async (client) => {
        const campRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [Number(campanaId)]);
        if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Viaje no encontrado.');
        const camp = campRes.rows[0];

        if (pausar) {
            if (camp.pausada_por_lamda) return camp;
            const upd = await client.query(
                `UPDATE public.pool_campanas
                 SET pausada_por_lamda = TRUE,
                     estado_anterior_pausa = estado,
                     estado = 'PAUSADA_POR_LAMDA',
                     motivo_pausa_lamda = $2,
                     pausada_at = NOW(),
                     pausada_por_usuario_id = $3,
                     updated_at = NOW()
                 WHERE id = $1 RETURNING *`,
                [camp.id, cleanMotivo, usuario?.id ? Number(usuario.id) : null]
            );
            await registrarEventoV2(client, {
                campanaId: camp.id,
                actorTipo: 'LAMDA_ADMIN',
                actorId: usuario?.id,
                actorNombre: usuario?.usuario || 'Operador LAMDA',
                tipoEvento: 'CAMPANA_PAUSADA_KILL_SWITCH',
                entidadAfectada: 'CAMPANA',
                estadoAnterior: camp.estado,
                estadoNuevo: 'PAUSADA_POR_LAMDA',
                payload: { motivo: cleanMotivo }
            });
            return upd.rows[0];
        }

        const estadoReanudar = camp.estado_anterior_pausa || 'PUBLICADA_PREVENTA';
        const upd = await client.query(
            `UPDATE public.pool_campanas
             SET pausada_por_lamda = FALSE,
                 estado = $2,
                 motivo_pausa_lamda = NULL,
                 estado_anterior_pausa = NULL,
                 updated_at = NOW()
             WHERE id = $1 RETURNING *`,
            [camp.id, estadoReanudar]
        );
        await registrarEventoV2(client, {
            campanaId: camp.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'CAMPANA_REANUDADA_LAMDA',
            entidadAfectada: 'CAMPANA',
            estadoAnterior: camp.estado,
            estadoNuevo: estadoReanudar
        });
        return upd.rows[0];
    });
}

async function listarAlertasMonitoreoLamda(db) {
    const [atrasos, sobrantesPend, pausadas, hitosVencidos, consultasSinResp] = await Promise.all([
        db.query(
            `SELECT id, codigo, titulo_comercial, fecha_salida_comprometida
             FROM public.pool_campanas
             WHERE estado IN ('PUBLICADA_PREVENTA','PUBLICADA','CUPO_ALCANZADO_ABIERTA')
               AND fecha_salida_comprometida IS NOT NULL
               AND fecha_salida_comprometida < NOW()`
        ),
        db.query(
            `SELECT id, codigo, titulo_comercial, cajas_sobrantes_detectadas
             FROM public.pool_campanas
             WHERE cajas_sobrantes_detectadas > 0 AND remanente_derivado_compras = FALSE`
        ),
        db.query(
            `SELECT id, codigo, titulo_comercial, motivo_pausa_lamda, pausada_at
             FROM public.pool_campanas
             WHERE pausada_por_lamda = TRUE`
        ),
        db.query(
            `SELECT hp.id, hp.orden_id, hp.campana_id, hp.tipo_hito, hp.monto_final, hp.vence_at,
                    o.codigo_orden, o.comprador_razon_social, c.codigo AS campana_codigo
             FROM public.pool_orden_pagos hp
             JOIN public.pool_ordenes o ON o.id = hp.orden_id
             JOIN public.pool_campanas c ON c.id = hp.campana_id
             WHERE hp.estado = 'EXIGIBLE' AND hp.vence_at IS NOT NULL AND hp.vence_at < NOW()`
        ),
        db.query(
            `SELECT q.id, q.campana_id, c.codigo AS campana_codigo, q.pregunta_texto, q.created_at
             FROM public.pool_consultas q
             JOIN public.pool_campanas c ON c.id = q.campana_id
             WHERE q.visible_publico = TRUE AND q.respondida_at IS NULL
               AND q.created_at < NOW() - INTERVAL '24 hours'`
        )
    ]);

    const alertas = [];
    for (const r of atrasos.rows) {
        alertas.push({
            severidad: 'ALTA',
            tipo: 'ATRASO_SALIDA_TRANSPORTE',
            campana_id: Number(r.id),
            codigo: r.codigo,
            mensaje: `${r.codigo} superó su fecha de salida comprometida sin confirmación de transporte.`
        });
    }
    for (const r of sobrantesPend.rows) {
        alertas.push({
            severidad: 'MEDIA',
            tipo: 'SOBRANTE_SIN_DERIVAR',
            campana_id: Number(r.id),
            codigo: r.codigo,
            mensaje: `${r.codigo} tiene ${r.cajas_sobrantes_detectadas} caja(s) sobrante(s) pendiente(s) de derivar a Compras LAMDA.`
        });
    }
    for (const r of pausadas.rows) {
        alertas.push({
            severidad: 'ALTA',
            tipo: 'PAUSADA_POR_LAMDA',
            campana_id: Number(r.id),
            codigo: r.codigo,
            mensaje: `${r.codigo} está pausada preventivamente: ${r.motivo_pausa_lamda || 'Sin detalle'}`
        });
    }
    for (const r of hitosVencidos.rows) {
        alertas.push({
            severidad: 'MEDIA',
            tipo: 'HITO_PAGO_VENCIDO',
            campana_id: Number(r.campana_id),
            codigo: r.campana_codigo,
            orden_id: Number(r.orden_id),
            mensaje: `${r.codigo_orden} (${r.comprador_razon_social}) tiene un pago ${r.tipo_hito} vencido.`
        });
    }
    for (const r of consultasSinResp.rows) {
        alertas.push({
            severidad: 'BAJA',
            tipo: 'CONSULTA_SIN_RESPUESTA_24H',
            campana_id: Number(r.campana_id),
            codigo: r.campana_codigo,
            mensaje: `Consulta sin responder >24h en ${r.campana_codigo}: "${String(r.pregunta_texto).slice(0, 60)}"`
        });
    }
    return alertas;
}

// ============================================================================
// 4. HITOS DE PAGO (NIVEL 1 VS NIVEL 2) Y REGLAS DE VENCIMIENTO
// ============================================================================

async function desbloquearHitosPagoAlConfirmarCarga(client, campanaId, { numeroGuia = '', actorNombre = 'Transporte' } = {}) {
    const campRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 LIMIT 1`, [Number(campanaId)]);
    if (campRes.rowCount === 0) return { hitos_desbloqueados: 0 };
    const camp = campRes.rows[0];
    const horasComp = parseInt(camp.plazo_horas_subir_comprobante || 48, 10);
    const venceAt = new Date(Date.now() + horasComp * 3600 * 1000);

    const updHitos = await client.query(
        `UPDATE public.pool_orden_pagos
         SET estado = 'EXIGIBLE',
             exigible_desde = NOW(),
             vence_at = $2,
             updated_at = NOW()
         WHERE campana_id = $1
           AND estado = 'BLOQUEADO_ESPERANDO_GUIA'
           AND tipo_hito IN ('ANTICIPADO_100', 'SENA')
         RETURNING orden_id, tipo_hito`,
        [camp.id, venceAt]
    );

    if (updHitos.rowCount > 0) {
        const ordenIds = [...new Set(updHitos.rows.map(r => Number(r.orden_id)))];
        await client.query(
            `UPDATE public.pool_ordenes
             SET habilitada_para_pagar = TRUE,
                 habilitada_para_pagar_at = NOW(),
                 vencimiento_pago_actual_at = $2,
                 estado = CASE WHEN modalidad_pago = 'RESERVA_CON_SENA' THEN 'PENDIENTE_SENA' ELSE 'PENDIENTE_PAGO' END,
                 estado_pago = CASE WHEN estado_pago = 'NO_EXIGIBLE' THEN 'PENDIENTE_COMPROBANTE' ELSE estado_pago END,
                 updated_at = NOW()
             WHERE id = ANY($1::bigint[])`,
            [ordenIds, venceAt]
        );
        for (const oid of ordenIds) {
            await registrarEventoV2(client, {
                campanaId: camp.id,
                ordenId: oid,
                actorTipo: 'TRANSPORTE',
                actorNombre,
                tipoEvento: 'PAGO_HABILITADO_POR_GUIA_TRANSPORTE',
                entidadAfectada: 'HITO_PAGO',
                estadoAnterior: 'ESPERANDO_CARGA_TRANSPORTE',
                estadoNuevo: 'EXIGIBLE',
                visibleCliente: true,
                tituloVisibleCliente: `Carga confirmada por transporte${numeroGuia ? ` (Guía ${numeroGuia})` : ''} — Ya podés transferir y subir el comprobante`,
                payload: { numero_guia: numeroGuia || null, vence_at: venceAt }
            });
        }
    }

    // Al salir el camión, el pago anticipado total deja de ofrecerse a nuevos compradores
    await client.query(
        `UPDATE public.pool_campanas
         SET fecha_limite_pago_anticipado = LEAST(COALESCE(fecha_limite_pago_anticipado, NOW()), NOW()),
             estado = CASE WHEN estado IN ('PUBLICADA_PREVENTA','PUBLICADA','CUPO_ALCANZADO_ABIERTA') THEN 'EN_TRANSITO' ELSE estado END,
             updated_at = NOW()
         WHERE id = $1`,
        [camp.id]
    );

    return { hitos_desbloqueados: updHitos.rowCount };
}

async function desbloquearHitosPagoAlArriboDeposito(client, campanaId) {
    const campRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 LIMIT 1`, [Number(campanaId)]);
    if (campRes.rowCount === 0) return { hitos_desbloqueados: 0 };
    const camp = campRes.rows[0];
    const horasSaldo = parseInt(camp.plazo_horas_pagar_saldo_arribo || 48, 10);
    const horasArribo = parseInt(camp.plazo_horas_pago_al_arribo || 72, 10);

    const hSaldo = await client.query(
        `UPDATE public.pool_orden_pagos
         SET estado = 'EXIGIBLE',
             exigible_desde = NOW(),
             vence_at = NOW() + ($2 || ' hours')::interval,
             updated_at = NOW()
         WHERE campana_id = $1 AND estado = 'BLOQUEADO_ESPERANDO_ARRIBO' AND tipo_hito = 'SALDO_ARRIBO'
         RETURNING orden_id, vence_at`,
        [camp.id, String(horasSaldo)]
    );

    const hArribo = await client.query(
        `UPDATE public.pool_orden_pagos
         SET estado = 'EXIGIBLE',
             exigible_desde = NOW(),
             vence_at = NOW() + ($2 || ' hours')::interval,
             updated_at = NOW()
         WHERE campana_id = $1 AND estado = 'BLOQUEADO_ESPERANDO_ARRIBO' AND tipo_hito = 'PAGO_ARRIBO_100'
         RETURNING orden_id, vence_at`,
        [camp.id, String(horasArribo)]
    );

    const allIds = [...new Set([...hSaldo.rows, ...hArribo.rows].map(r => Number(r.orden_id)))];
    if (allIds.length > 0) {
        await client.query(
            `UPDATE public.pool_ordenes
             SET habilitada_para_pagar = TRUE,
                 habilitada_para_pagar_at = COALESCE(habilitada_para_pagar_at, NOW()),
                 estado = CASE
                     WHEN modalidad_pago = 'RESERVA_PAGO_AL_ARRIBO' THEN 'PENDIENTE_PAGO_AL_ARRIBO'
                     WHEN estado = 'RESERVADA' THEN 'PENDIENTE_PAGO_AL_ARRIBO'
                     ELSE estado
                 END,
                 estado_pago = CASE WHEN estado_pago = 'NO_EXIGIBLE' THEN 'PENDIENTE_COMPROBANTE' ELSE estado_pago END,
                 updated_at = NOW()
             WHERE id = ANY($1::bigint[])`,
            [allIds]
        );
        for (const oid of allIds) {
            await registrarEventoV2(client, {
                campanaId: camp.id,
                ordenId: oid,
                actorTipo: 'LAMDA_DEPOSITO',
                actorNombre: 'Depósito LAMDA La Plata',
                tipoEvento: 'PAGO_ARRIBO_HABILITADO',
                entidadAfectada: 'HITO_PAGO',
                estadoNuevo: 'EXIGIBLE',
                visibleCliente: true,
                tituloVisibleCliente: 'Tu pedido llegó a La Plata — Ya está habilitado el pago al arribo / saldo para liberar la entrega.'
            });
        }
    }

    return { hitos_saldo: hSaldo.rowCount, hitos_arribo: hArribo.rowCount };
}

async function registrarComprobanteHitoPago(db, { ordenId, hitoId = null, archivoId, referencia = '', actorTipo = 'CLIENTE_B2B', actorNombre = 'Cliente' }) {
    return ejecutarTransaccion(async (client) => {
        const ordRes = await client.query(`SELECT * FROM public.pool_ordenes WHERE id = $1 FOR UPDATE`, [Number(ordenId)]);
        if (ordRes.rowCount === 0) throw crearErrorHttp(404, 'Orden no encontrada.');
        const ord = ordRes.rows[0];

        const hitoRes = hitoId
            ? await client.query(`SELECT * FROM public.pool_orden_pagos WHERE id = $1 AND orden_id = $2 FOR UPDATE`, [Number(hitoId), ord.id])
            : await client.query(
                `SELECT * FROM public.pool_orden_pagos
                 WHERE orden_id = $1 AND estado IN ('EXIGIBLE','RECHAZADO','COMPROBANTE_SUBIDO')
                 ORDER BY numero_hito ASC LIMIT 1 FOR UPDATE`,
                [ord.id]
            );

        if (hitoRes.rowCount === 0) {
            throw crearErrorHttp(409, 'Todavía no hay un hito de pago habilitado para subir comprobante en esta orden.');
        }
        const hito = hitoRes.rows[0];
        if (['BLOQUEADO_ESPERANDO_CUPO', 'BLOQUEADO_ESPERANDO_GUIA', 'BLOQUEADO_ESPERANDO_ARRIBO'].includes(hito.estado)) {
            throw crearErrorHttp(409, hito.estado === 'BLOQUEADO_ESPERANDO_CUPO'
                ? 'Tu reserva está garantizada sin pago todavía. La transferencia se habilita apenas el pool complete el cupo mínimo.'
                : (hito.estado === 'BLOQUEADO_ESPERANDO_GUIA'
                    ? 'Este pago se habilita automáticamente cuando el transporte confirme que retiró el lote.'
                    : 'Este pago se habilita recién cuando el lote llegue al depósito LAMDA en La Plata.'));
        }

        const updHito = await client.query(
            `UPDATE public.pool_orden_pagos
             SET estado = 'COMPROBANTE_SUBIDO',
                 comprobante_archivo_id = $2,
                 comprobante_referencia = $3,
                 subido_at = NOW(),
                 motivo_rechazo = NULL,
                 updated_at = NOW()
             WHERE id = $1 RETURNING *`,
            [hito.id, Number(archivoId), referencia ? String(referencia).trim() : null]
        );

        await client.query(
            `UPDATE public.pool_ordenes
             SET estado = 'COMPROBANTE_EN_REVISION',
                 estado_pago = 'COMPROBANTE_SUBIDO',
                 comprobante_archivo_id = $2,
                 comprobante_referencia = $3,
                 comprobante_subido_at = NOW(),
                 motivo_rechazo_pago = NULL,
                 updated_at = NOW()
             WHERE id = $1`,
            [ord.id, Number(archivoId), referencia ? String(referencia).trim() : null]
        );

        await registrarEventoV2(client, {
            campanaId: ord.campana_id,
            ordenId: ord.id,
            actorTipo,
            actorNombre,
            tipoEvento: 'HITO_COMPROBANTE_SUBIDO',
            entidadAfectada: 'HITO_PAGO',
            estadoAnterior: hito.estado,
            estadoNuevo: 'COMPROBANTE_SUBIDO',
            visibleCliente: true,
            tituloVisibleCliente: `Comprobante de ${hito.tipo_hito} subido — Esperando confirmación del productor`,
            archivoId: Number(archivoId),
            payload: { hito_id: hito.id, tipo_hito: hito.tipo_hito, referencia: referencia || null }
        });

        return updHito.rows[0];
    });
}

async function validarHitoPagoProductor(db, { campanaId, hitoId, accion, motivo = '', facturaNro = '' }, productorNombre = 'Productor') {
    const acc = String(accion || '').trim().toUpperCase();
    if (!['LIBERAR_PAGO', 'LIBERAR_CTA_CTE', 'RECHAZAR'].includes(acc)) {
        throw crearErrorHttp(400, 'Acción inválida.');
    }
    if (acc === 'RECHAZAR' && String(motivo || '').trim().length < 5) {
        throw crearErrorHttp(400, 'Indicá el motivo del rechazo.');
    }

    return ejecutarTransaccion(async (client) => {
        const hRes = await client.query(
            `SELECT * FROM public.pool_orden_pagos WHERE id = $1 AND campana_id = $2 FOR UPDATE`,
            [Number(hitoId), Number(campanaId)]
        );
        if (hRes.rowCount === 0) throw crearErrorHttp(404, 'Hito de pago no encontrado.');
        const hito = hRes.rows[0];
        const ordRes = await client.query(`SELECT * FROM public.pool_ordenes WHERE id = $1 FOR UPDATE`, [hito.orden_id]);
        const ord = ordRes.rows[0];

        if (acc === 'RECHAZAR') {
            const updH = await client.query(
                `UPDATE public.pool_orden_pagos
                 SET estado = 'RECHAZADO', motivo_rechazo = $2, validado_por_actor = 'PRODUCTOR', validado_at = NOW(), updated_at = NOW()
                 WHERE id = $1 RETURNING *`,
                [hito.id, String(motivo).trim()]
            );
            await client.query(
                `UPDATE public.pool_ordenes SET estado_pago = 'RECHAZADO', motivo_rechazo_pago = $2, updated_at = NOW() WHERE id = $1`,
                [ord.id, String(motivo).trim()]
            );
            await registrarEventoV2(client, {
                campanaId: ord.campana_id,
                ordenId: ord.id,
                actorTipo: 'PRODUCTOR',
                actorNombre: productorNombre,
                tipoEvento: 'HITO_PAGO_OBSERVADO',
                entidadAfectada: 'HITO_PAGO',
                estadoNuevo: 'RECHAZADO',
                visibleCliente: true,
                tituloVisibleCliente: `Comprobante observado: ${String(motivo).trim()}`
            });
            return { hito: updH.rows[0] };
        }

        const estHito = acc === 'LIBERAR_CTA_CTE' ? 'CTA_CTE_AUTORIZADA' : 'ACREDITADO';
        const libTipo = acc === 'LIBERAR_CTA_CTE' ? 'CUENTA_CORRIENTE_PRODUCTOR' : 'PAGO_ACREDITADO';

        const updH = await client.query(
            `UPDATE public.pool_orden_pagos
             SET estado = $2, validado_por_actor = 'PRODUCTOR', validado_at = NOW(), motivo_rechazo = NULL, updated_at = NOW()
             WHERE id = $1 RETURNING *`,
            [hito.id, estHito]
        );

        const allHitos = await client.query(`SELECT * FROM public.pool_orden_pagos WHERE orden_id = $1`, [ord.id]);
        const quedanSinPagar = allHitos.rows.some(x => x.id !== hito.id && !['ACREDITADO', 'CTA_CTE_AUTORIZADA'].includes(x.estado));

        const nuevoEstadoOrden = quedanSinPagar ? 'SENA_ACREDITADA_PENDIENTE_SALDO' : 'PAGO_LIBERADO';
        const liberarParaDespacho = !quedanSinPagar;

        const updOrd = await client.query(
            `UPDATE public.pool_ordenes
             SET estado = $2,
                 estado_pago = $3,
                 liberado_para_despacho = $4,
                 liberado_tipo = CASE WHEN $4 THEN $5 ELSE liberado_tipo END,
                 liberado_at = CASE WHEN $4 THEN NOW() ELSE liberado_at END,
                 liberado_por_actor = CASE WHEN $4 THEN 'PRODUCTOR' ELSE liberado_por_actor END,
                 liberado_motivo = CASE WHEN $4 THEN 'Hitos de pago completados' ELSE 'Seña acreditada — resta saldo al arribo' END,
                 factura_productor_nro = COALESCE(NULLIF($6, ''), factura_productor_nro),
                 estado_logistico_lamda = CASE WHEN $4 AND cajas_aprobadas_qc > 0 AND estado_logistico_lamda = 'BLOQUEADO_SIN_LIBERACION' THEN 'PENDIENTE_ASIGNAR' ELSE estado_logistico_lamda END,
                 updated_at = NOW()
             WHERE id = $1 RETURNING *`,
            [ord.id, nuevoEstadoOrden, estHito, liberarParaDespacho, libTipo, String(facturaNro || '').trim()]
        );

        await registrarEventoV2(client, {
            campanaId: ord.campana_id,
            ordenId: ord.id,
            actorTipo: 'PRODUCTOR',
            actorNombre: productorNombre,
            tipoEvento: liberarParaDespacho ? 'PAGO_TOTAL_LIBERADO_PRODUCTOR' : 'SENA_ACREDITADA_PRODUCTOR',
            entidadAfectada: 'HITO_PAGO',
            estadoNuevo: estHito,
            visibleCliente: true,
            tituloVisibleCliente: liberarParaDespacho
                ? 'Pago total acreditado por el productor — Liberado para despacho'
                : 'Seña acreditada por el productor — Tu cupo quedó firme; el saldo se abona al arribo.'
        });

        return { hito: updH.rows[0], orden: updOrd.rows[0] };
    });
}

// ============================================================================
// 5. MURO PÚBLICO ORDENADO DE CONSULTAS MULTIMEDIA
// ============================================================================

async function listarConsultasPorCampanas(db, campanaIds = [], { incluirOcultas = false } = {}) {
    if (!Array.isArray(campanaIds) || campanaIds.length === 0) return [];
    const idsNum = campanaIds.map(Number).filter(Number.isFinite);
    if (idsNum.length === 0) return [];

    const qRes = await db.query(
        `SELECT q.*
         FROM public.pool_consultas q
         WHERE q.campana_id = ANY($1::bigint[])
           ${incluirOcultas ? '' : 'AND q.visible_publico = TRUE'}
         ORDER BY q.fijada DESC, q.created_at DESC`,
        [idsNum]
    );
    if (qRes.rowCount === 0) return [];
    const qIds = qRes.rows.map(q => Number(q.id));

    const rRes = await db.query(
        `SELECT r.*
         FROM public.pool_consulta_respuestas r
         WHERE r.consulta_id = ANY($1::bigint[])
           ${incluirOcultas ? '' : 'AND r.visible_publico = TRUE'}
         ORDER BY r.created_at ASC`,
        [qIds]
    );

    const mediaIdsSet = new Set();
    for (const r of rRes.rows) {
        const arr = Array.isArray(r.media_archivos_ids) ? r.media_archivos_ids : [];
        arr.forEach(id => { if (Number(id)) mediaIdsSet.add(Number(id)); });
    }
    const mediaMap = new Map();
    if (mediaIdsSet.size > 0) {
        const mRes = await db.query(
            `SELECT id, archivo_uid, categoria, nombre_original, mime_type, duracion_segundos, bytes
             FROM public.pool_archivos
             WHERE id = ANY($1::bigint[]) AND activo = TRUE`,
            [[...mediaIdsSet]]
        );
        for (const m of mRes.rows) {
            mediaMap.set(Number(m.id), {
                ...m,
                url_publica: `/api/public/pool/media/${m.archivo_uid}`
            });
        }
    }

    const respPorConsulta = new Map();
    for (const r of rRes.rows) {
        const cid = Number(r.consulta_id);
        if (!respPorConsulta.has(cid)) respPorConsulta.set(cid, []);
        const ids = Array.isArray(r.media_archivos_ids) ? r.media_archivos_ids : [];
        respPorConsulta.get(cid).push({
            ...r,
            media: ids.map(id => mediaMap.get(Number(id))).filter(Boolean)
        });
    }

    return qRes.rows.map(q => ({
        id: Number(q.id),
        campana_id: Number(q.campana_id),
        autor_tipo: q.autor_tipo,
        autor_publico_alias: q.autor_publico_alias,
        pregunta_texto: q.pregunta_texto,
        fijada: Boolean(q.fijada),
        visible_publico: Boolean(q.visible_publico),
        motivo_moderacion: q.motivo_moderacion || null,
        respondida_at: q.respondida_at,
        created_at: q.created_at,
        respuestas: respPorConsulta.get(Number(q.id)) || []
    }));
}

async function listarConsultasCampana(db, campanaId, opts = {}) {
    return listarConsultasPorCampanas(db, [Number(campanaId)], opts);
}

async function crearConsultaPublica(db, { campanaId, autorTipo = 'CLIENTE_B2B', bunkerClienteId = null, prospectoId = null, autorAlias = 'Comprador Mayorista', preguntaTexto }) {
    const cleanTexto = String(preguntaTexto || '').trim();
    if (cleanTexto.length < 6) {
        throw crearErrorHttp(400, 'Escribí una consulta de al menos 6 caracteres.');
    }
    const campRes = await db.query(`SELECT id, codigo FROM public.pool_campanas WHERE id = $1 LIMIT 1`, [Number(campanaId)]);
    if (campRes.rowCount === 0) throw crearErrorHttp(404, 'Publicación no encontrada.');

    const ins = await db.query(
        `INSERT INTO public.pool_consultas (
            campana_id, autor_tipo, bunker_cliente_id, prospecto_id, autor_publico_alias, pregunta_texto
         ) VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING *`,
        [
            Number(campanaId),
            autorTipo,
            bunkerClienteId ? Number(bunkerClienteId) : null,
            prospectoId ? Number(prospectoId) : null,
            String(autorAlias || 'Comercio B2B · La Plata').trim().slice(0, 80),
            cleanTexto.slice(0, 1000)
        ]
    );
    await registrarEventoV2(db, {
        campanaId: Number(campanaId),
        actorTipo: autorTipo,
        actorId: bunkerClienteId || prospectoId || null,
        actorNombre: autorAlias || 'Comprador',
        tipoEvento: 'CONSULTA_PUBLICA_CREADA',
        entidadAfectada: 'CONSULTA',
        payload: { consulta_id: ins.rows[0].id }
    });
    return { ...ins.rows[0], respuestas: [] };
}

async function responderConsultaPublica(db, { consultaId, campanaId = null, autorTipo = 'PRODUCTOR', autorLabel = 'Productor', textoRespuesta = '', mediaArchivosIds = [] }) {
    const cleanResp = String(textoRespuesta || '').trim();
    const idsArr = Array.isArray(mediaArchivosIds) ? mediaArchivosIds.map(Number).filter(Boolean) : [];
    if (!cleanResp && idsArr.length === 0) {
        throw crearErrorHttp(400, 'Ingresá un texto o adjuntá al menos una foto, video o audio.');
    }

    const qRes = await db.query(`SELECT * FROM public.pool_consultas WHERE id = $1 LIMIT 1`, [Number(consultaId)]);
    if (qRes.rowCount === 0) throw crearErrorHttp(404, 'Consulta no encontrada.');
    const q = qRes.rows[0];
    if (campanaId && Number(q.campana_id) !== Number(campanaId)) {
        throw crearErrorHttp(403, 'La consulta no pertenece a esta campaña.');
    }

    const ins = await db.query(
        `INSERT INTO public.pool_consulta_respuestas (
            consulta_id, campana_id, autor_tipo, autor_label, texto_respuesta, media_archivos_ids
         ) VALUES ($1,$2,$3,$4,$5,$6::jsonb)
         RETURNING *`,
        [q.id, q.campana_id, autorTipo, String(autorLabel || 'Productor').slice(0, 100), cleanResp || null, JSON.stringify(idsArr)]
    );

    await db.query(`UPDATE public.pool_consultas SET respondida_at = COALESCE(respondida_at, NOW()), updated_at = NOW() WHERE id = $1`, [q.id]);

    await registrarEventoV2(db, {
        campanaId: q.campana_id,
        actorTipo: autorTipo,
        actorNombre: autorLabel || 'Productor',
        tipoEvento: 'CONSULTA_RESPONDIDA',
        entidadAfectada: 'CONSULTA',
        payload: { consulta_id: q.id, respuesta_id: ins.rows[0].id, media_count: idsArr.length }
    });

    const full = await listarConsultasPorCampanas(db, [q.campana_id], { incluirOcultas: true });
    return full.find(x => Number(x.id) === Number(q.id));
}

async function fijarConsultaProductor(db, { campanaId, consultaId, fijada = true }) {
    const upd = await db.query(
        `UPDATE public.pool_consultas SET fijada = $3, updated_at = NOW()
         WHERE id = $1 AND campana_id = $2 RETURNING *`,
        [Number(consultaId), Number(campanaId), Boolean(fijada)]
    );
    if (upd.rowCount === 0) throw crearErrorHttp(404, 'Consulta no encontrada.');
    return upd.rows[0];
}

async function moderarConsultaLamda(db, { consultaId, visiblePublico = true, motivo = '' }, usuario = {}) {
    const upd = await db.query(
        `UPDATE public.pool_consultas
         SET visible_publico = $2,
             moderada_por_usuario_id = $3,
             motivo_moderacion = $4,
             updated_at = NOW()
         WHERE id = $1 RETURNING *`,
        [
            Number(consultaId),
            Boolean(visiblePublico),
            usuario?.id ? Number(usuario.id) : null,
            motivo ? String(motivo).trim() : null
        ]
    );
    if (upd.rowCount === 0) throw crearErrorHttp(404, 'Consulta no encontrada.');
    await registrarEventoV2(db, {
        campanaId: upd.rows[0].campana_id,
        actorTipo: 'LAMDA_ADMIN',
        actorId: usuario?.id,
        actorNombre: usuario?.usuario || 'Moderador LAMDA',
        tipoEvento: 'CONSULTA_MODERADA',
        entidadAfectada: 'CONSULTA',
        payload: { consulta_id: upd.rows[0].id, visible_publico: Boolean(visiblePublico), motivo }
    });
    return upd.rows[0];
}

module.exports = {
    calcularEstructuraTresEscalones,
    actualizarAcuerdoMarcoProductor,
    emitirPortalProductorToken,
    obtenerPortalProductorV2,
    crearBorradorViajeProductor,
    publicarViajeAutonomoProductor,
    ampliarCupoViajeProductor,
    pausarOReanudarCampanaLamda,
    listarAlertasMonitoreoLamda,
    desbloquearHitosPagoAlConfirmarCarga,
    desbloquearHitosPagoAlArriboDeposito,
    registrarComprobanteHitoPago,
    validarHitoPagoProductor,
    listarConsultasPorCampanas,
    listarConsultasCampana,
    crearConsultaPublica,
    responderConsultaPublica,
    fijarConsultaProductor,
    moderarConsultaLamda
};
