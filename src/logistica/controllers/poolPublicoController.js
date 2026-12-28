'use strict';

/**
 * Controlador Multi-Actor Público / Portal B2B para Pool Mayorista.
 * Expuesto bajo /api/public/pool (allowlist estricta en lamdaCloudAuthGuard).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');

const { pool, ejecutarTransaccion } = require('../config/database');
const { consultarPadron } = require('../services/arcaService');
const { geocodificarDireccionArgentina } = require('../services/geocoderArService');
const { verificarTokenOExtraerUsuario } = require('../../shared/lamdaCloudAuthGuard');
const {
    CATEGORIAS_PUBLICAS_LOTE,
    guardarArchivoPool,
    obtenerArchivoPoolPorUid
} = require('../services/poolMediaStorageService');
const {
    crearTokenAcceso,
    validarTokenAcceso,
    autenticarClienteB2BDesdeRequest,
    solicitarOtpProspecto,
    verificarOtpProspecto,
    esModoLaboratorioPool
} = require('../services/poolAuthService');
const PoolSvc = require('../services/poolMayoristaService');
const PoolV2 = require('../services/poolMayoristaV2Service');
const PoolOla1 = require('../services/poolOla1Service');
const PoolCompulsa = require('../services/poolCompulsaTransporteService');
const PoolRadar = require('../services/poolRadarTransportesService');
const PoolProdOp = require('../services/poolProductorOperacionService');
const PoolFactProd = require('../services/poolFacturacionProductorService');
const PoolModo = require('../services/poolModoService');

async function resolverTokenProductor(rawToken) {
    const tok = await validarTokenAcceso(pool, rawToken, ['PRODUCTOR_PORTAL', 'PRODUCTOR_CAMPANA']);
    let productorId = tok.productor_id ? Number(tok.productor_id) : null;
    if (!productorId && tok.campana_id) {
        const cRes = await pool.query(`SELECT productor_id FROM public.pool_campanas WHERE id = $1 LIMIT 1`, [tok.campana_id]);
        productorId = cRes.rows[0]?.productor_id ? Number(cRes.rows[0].productor_id) : null;
    }
    if (!productorId) {
        throw Object.assign(new Error('Token de productor sin productor asociado.'), { statusCode: 403 });
    }
    return { tok, productorId, focusCampanaId: tok.campana_id ? Number(tok.campana_id) : null };
}

async function verificarViajePerteneceProductor(campanaId, productorId) {
    const r = await pool.query(`SELECT * FROM public.pool_campanas WHERE id = $1 AND productor_id = $2 LIMIT 1`, [Number(campanaId), Number(productorId)]);
    if (r.rowCount === 0) {
        throw Object.assign(new Error('Este viaje no pertenece al productor autenticado.'), { statusCode: 403 });
    }
    return r.rows[0];
}

const uploadTempDisk = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, os.tmpdir()),
        filename: (_req, file, cb) => {
            const ext = path.extname(String(file.originalname || '')).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10) || '.bin';
            cb(null, `lamda_pool_pub_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`);
        }
    }),
    limits: { fileSize: 65 * 1024 * 1024, files: 1 }
});

const middlewareUpload = uploadTempDisk.single('archivo');

async function limpiarTemporal(file) {
    if (file && file.path) {
        await fs.promises.unlink(file.path).catch(() => {});
    }
}

function handleError(res, err) {
    const status = Number(err.statusCode) || 500;
    if (status >= 500) {
        console.error('[POOL-PUBLICO] ❌', err);
    }
    return res.status(status).json({
        success: false,
        ok: false,
        error: err.message || 'Error procesando solicitud',
        code: err.code || undefined,
        disponibles: err.disponibles !== undefined ? err.disponibles : undefined
    });
}

function getReqIp(req) {
    return String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
}

// ---------------------------------------------------------------------------
// 1. TRANSPORTE / EXPRESO (Token TRANSPORTE_COTIZACION)
// ---------------------------------------------------------------------------

exports.obtenerVistaTransporte = async (req, res) => {
    try {
        const tok = await validarTokenAcceso(pool, req.params.token, 'TRANSPORTE_COTIZACION');
        const cotRes = await pool.query(
            `SELECT fc.*,
                    comp.codigo AS compulsa_codigo,
                    comp.proposito_traslado,
                    comp.modo_contratacion_logistica,
                    comp.valor_declarado_mercaderia,
                    comp.cabecera_intermedia_sugerida,
                    comp.modalidad_origen_preferida,
                    comp.fecha_retiro_estimada,
                    comp.origen_lat,
                    comp.origen_lng,
                    comp.origen_referencia_acceso,
                    comp.ventana_retiro_desde,
                    comp.ventana_retiro_hasta,
                    comp.ventana_retiro_horario,
                    comp.destino_lat,
                    comp.destino_lng,
                    comp.destino_horario_recepcion,
                    comp.destino_referencia_acceso,
                    comp.producto_descripcion AS compulsa_producto_descripcion,
                    comp.tipo_envase AS compulsa_tipo_envase,
                    comp.peso_bruto_caja_kg AS compulsa_peso_bruto_caja_kg,
                    comp.origen_localidad AS compulsa_origen_localidad,
                    comp.origen_provincia AS compulsa_origen_provincia,
                    c.codigo AS campana_codigo, c.estado AS campana_estado, c.producto_nombre,
                    c.tipo_envase, c.peso_neto_caja_kg, c.peso_bruto_caja_kg, c.dimensiones_caja_cm,
                    c.cupo_minimo_cajas, c.cupo_maximo_cajas, c.cajas_reservadas_activas,
                    p.nombre_marca AS productor_marca, p.localidad AS origen_localidad, p.provincia AS origen_provincia,
                    p.planta_lat AS prod_planta_lat, p.planta_lng AS prod_planta_lng,
                    p.planta_referencia_acceso AS prod_planta_referencia_acceso,
                    p.planta_horario_retiro_default AS prod_planta_horario_retiro_default
             FROM public.pool_flete_cotizaciones fc
             LEFT JOIN public.pool_flete_compulsas comp ON comp.id = fc.compulsa_id
             LEFT JOIN public.pool_campanas c ON c.id = COALESCE(fc.campana_id, comp.campana_id)
             LEFT JOIN public.pool_productores p ON p.id = COALESCE(c.productor_id, comp.productor_id)
             WHERE fc.id = $1 LIMIT 1`,
            [tok.cotizacion_id]
        );
        if (cotRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Cotización no encontrada.' });
        const cot = cotRes.rows[0];

        let envioTroncal = null;
        if (cot.estado === 'APROBADA' && (cot.campana_id || cot.compulsa_id)) {
            const envRes = cot.campana_id
                ? await pool.query(
                    `SELECT et.*, a.archivo_uid AS remito_archivo_uid
                     FROM public.pool_envios_troncales et
                     LEFT JOIN public.pool_archivos a ON a.id = et.remito_archivo_id
                     WHERE et.campana_id = $1 LIMIT 1`,
                    [cot.campana_id]
                )
                : await pool.query(
                    `SELECT et.*, a.archivo_uid AS remito_archivo_uid
                     FROM public.pool_envios_troncales et
                     LEFT JOIN public.pool_archivos a ON a.id = et.remito_archivo_id
                     WHERE et.compulsa_id = $1 LIMIT 1`,
                    [cot.compulsa_id]
                );
            envioTroncal = envRes.rows[0] || null;
        }

        // Principio de menor privilegio: sin precios de producto, comisión ni datos de compradores
        return res.json({
            success: true,
            data: {
                cotizacion: {
                    id: Number(cot.id),
                    compulsa_id: cot.compulsa_id ? Number(cot.compulsa_id) : null,
                    estado: cot.estado,
                    nombre_transporte: cot.nombre_transporte_snapshot,
                    tramo_cotizado: cot.tramo_cotizado || 'RUTA_COMPLETA',
                    modalidad_origen: cot.modalidad_origen || 'RETIRO_EN_PLANTA',
                    receptoria_origen_direccion: cot.receptoria_origen_direccion || '',
                    modalidad_destino: cot.modalidad_destino || 'PUERTA_DEPOSITO_LAMDA_LP',
                    cabecera_intermedia_texto: cot.cabecera_intermedia_texto || cot.cabecera_intermedia_sugerida || '',
                    origen_direccion: cot.origen_direccion,
                    destino_direccion: cot.destino_direccion,
                    cajas_estimadas: Number(cot.cajas_estimadas),
                    kilos_totales_estimados: Number(cot.kilos_totales_estimados),
                    volumen_m3_estimado: cot.volumen_m3_estimado ? Number(cot.volumen_m3_estimado) : null,
                    condiciones_estiba: cot.condiciones_estiba,
                    tarifa_base_neta: cot.tarifa_base_neta !== null && cot.tarifa_base_neta !== undefined ? Number(cot.tarifa_base_neta) : (cot.monto_neto ? Number(cot.monto_neto) : null),
                    seguro_modo: cot.seguro_modo || (cot.incluye_seguro ? 'INCLUIDO_EN_TARIFA' : 'SIN_SEGURO'),
                    seguro_porcentaje: Number(cot.seguro_porcentaje || 0),
                    seguro_monto_neto: Number(cot.seguro_monto_neto || 0),
                    monto_neto: cot.monto_neto ? Number(cot.monto_neto) : null,
                    alicuota_iva: Number(cot.alicuota_iva),
                    monto_total: cot.monto_total ? Number(cot.monto_total) : null,
                    incluye_seguro: Boolean(cot.incluye_seguro),
                    contratante_pagador: cot.contratante_pagador || 'PRODUCTOR',
                    factura_a_nombre_de: cot.factura_a_nombre_de || 'PRODUCTOR',
                    plazo_transito_dias: cot.plazo_transito_dias,
                    fecha_retiro_comprometida: cot.fecha_retiro_comprometida || null,
                    horario_retiro_estimado: cot.horario_retiro_estimado || '',
                    fecha_entrega_estimada: cot.fecha_entrega_estimada || null,
                    cumple_ventana_retiro: cot.cumple_ventana_retiro !== false,
                    frecuencia_salidas_texto: cot.frecuencia_salidas_texto || '',
                    validez_hasta: cot.validez_hasta,
                    observaciones_transporte: cot.observaciones_transporte,
                    cotizada_at: cot.cotizada_at
                },
                despacho_tecnico: {
                    campana_codigo: cot.campana_codigo || cot.compulsa_codigo || `COT-${cot.id}`,
                    compulsa_codigo: cot.compulsa_codigo || null,
                    proposito_traslado: cot.proposito_traslado || 'LOTE_POOL_VENTA',
                    campana_estado: cot.campana_estado || (cot.compulsa_id ? 'COMPULSA_ABIERTA' : 'SOLICITADA'),
                    producto_descripcion_carga: cot.producto_nombre || cot.compulsa_producto_descripcion || 'Carga alimentaria seca',
                    tipo_envase: cot.tipo_envase || cot.compulsa_tipo_envase || 'Caja 10 kg',
                    peso_bruto_caja_kg: Number(cot.peso_bruto_caja_kg || cot.peso_neto_caja_kg || cot.compulsa_peso_bruto_caja_kg || 10.6),
                    dimensiones_caja_cm: cot.dimensiones_caja_cm || {},
                    cajas_actuales_en_pool: Number(cot.cajas_reservadas_activas || cot.cajas_estimadas),
                    valor_declarado_mercaderia: Number(cot.valor_declarado_mercaderia || 0),
                    modalidad_origen_preferida: cot.modalidad_origen_preferida || 'INDISTINTO',
                    cabecera_intermedia_sugerida: cot.cabecera_intermedia_sugerida || 'Villa Soldati / CABA',
                    fecha_retiro_estimada: cot.fecha_retiro_estimada || null,
                    origen_lat: cot.origen_lat !== null && cot.origen_lat !== undefined ? Number(cot.origen_lat) : (cot.prod_planta_lat !== null && cot.prod_planta_lat !== undefined ? Number(cot.prod_planta_lat) : null),
                    origen_lng: cot.origen_lng !== null && cot.origen_lng !== undefined ? Number(cot.origen_lng) : (cot.prod_planta_lng !== null && cot.prod_planta_lng !== undefined ? Number(cot.prod_planta_lng) : null),
                    origen_referencia_acceso: cot.origen_referencia_acceso || cot.prod_planta_referencia_acceso || '',
                    ventana_retiro_desde: cot.ventana_retiro_desde || null,
                    ventana_retiro_hasta: cot.ventana_retiro_hasta || null,
                    ventana_retiro_horario: cot.ventana_retiro_horario || cot.prod_planta_horario_retiro_default || 'Lunes a Viernes de 08:00 a 16:00 hs',
                    destino_lat: cot.destino_lat !== null && cot.destino_lat !== undefined ? Number(cot.destino_lat) : -34.9185940,
                    destino_lng: cot.destino_lng !== null && cot.destino_lng !== undefined ? Number(cot.destino_lng) : -57.9717865,
                    destino_horario_recepcion: cot.destino_horario_recepcion || 'Lunes a Viernes de 08:00 a 15:00 hs',
                    destino_referencia_acceso: cot.destino_referencia_acceso || 'Depósito central LAMDA · Av. 19 entre 40 y 41',
                    productor_marca: cot.productor_marca || 'Productor',
                    origen_localidad: cot.origen_localidad || cot.compulsa_origen_localidad || null,
                    origen_provincia: cot.origen_provincia || cot.compulsa_origen_provincia || null
                },
                envio_troncal: envioTroncal
            }
        });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.enviarCotizacionTransporte = async (req, res) => {
    try {
        const tok = await validarTokenAcceso(pool, req.params.token, 'TRANSPORTE_COTIZACION');
        const b = req.body || {};
        const updated = await PoolCompulsa.registrarOfertaEnCompulsa(pool, tok.cotizacion_id, {
            tarifa_base_neta: b.tarifa_base_neta !== undefined ? b.tarifa_base_neta : b.monto_neto,
            monto_neto: b.monto_neto,
            alicuota_iva: b.alicuota_iva,
            modalidad_origen: b.modalidad_origen,
            receptoria_origen_direccion: b.receptoria_origen_direccion,
            modalidad_destino: b.modalidad_destino,
            cabecera_intermedia_texto: b.cabecera_intermedia_texto,
            tramo_cotizado: b.tramo_cotizado,
            seguro_modo: b.seguro_modo,
            seguro_porcentaje: b.seguro_porcentaje,
            seguro_monto_neto: b.seguro_monto_neto,
            incluye_seguro: b.incluye_seguro,
            contratante_pagador: b.contratante_pagador,
            factura_a_nombre_de: b.factura_a_nombre_de,
            plazo_transito_dias: b.plazo_transito_dias,
            fecha_retiro_comprometida: b.fecha_retiro_comprometida || null,
            horario_retiro_estimado: b.horario_retiro_estimado || '',
            fecha_entrega_estimada: b.fecha_entrega_estimada || null,
            frecuencia_salidas_texto: b.frecuencia_salidas_texto,
            validez_hasta: b.validez_hasta,
            observaciones: b.observaciones
        }, {
            tipo: 'TRANSPORTE',
            id: tok.id,
            nombre: tok.destinatario_label || 'Transporte'
        });

        return res.json({ success: true, data: updated });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.actualizarDespachoTransporte = [
    middlewareUpload,
    async (req, res) => {
        try {
            const tok = await validarTokenAcceso(pool, req.params.token, 'TRANSPORTE_COTIZACION');
            const cotRes = await pool.query(`SELECT * FROM public.pool_flete_cotizaciones WHERE id = $1 LIMIT 1`, [tok.cotizacion_id]);
            if (cotRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Cotización no encontrada.' });
            const cot = cotRes.rows[0];
            if (cot.estado !== 'APROBADA') {
                return res.status(403).json({ success: false, error: 'Solo la cotización aprobada puede cargar guía y eventos de viaje.' });
            }

            let remitoArchivoId = null;
            if (req.file) {
                const arch = await guardarArchivoPool({
                    db: pool,
                    file: req.file,
                    categoria: 'REMITO_TRANSPORTE',
                    campanaId: cot.campana_id,
                    cotizacionId: cot.id,
                    actorTipo: 'TRANSPORTE',
                    actorLabel: cot.nombre_transporte_snapshot
                });
                remitoArchivoId = arch.id;
            }

            const b = req.body || {};
            const data = await PoolSvc.registrarAvanceTransporte(pool, cot.campana_id, {
                accion: b.accion,
                numeroGuia: b.numero_guia_remito || '',
                patente: b.patente_vehiculo || '',
                choferNombre: b.chofer_troncal_nombre || '',
                choferTelefono: b.chofer_troncal_telefono || '',
                fechaEta: b.fecha_eta_deposito || null,
                remitoArchivoId
            }, cot.nombre_transporte_snapshot);

            return res.json({ success: true, data });
        } catch (err) {
            return handleError(res, err);
        } finally {
            await limpiarTemporal(req.file);
        }
    }
];

// ---------------------------------------------------------------------------
// 2. PRODUCTOR EXTERNO (Token PRODUCTOR_CAMPANA)
// ---------------------------------------------------------------------------

exports.obtenerVistaProductor = async (req, res) => {
    try {
        const { productorId, focusCampanaId } = await resolverTokenProductor(req.params.token);
        const portal = await PoolV2.obtenerPortalProductorV2(pool, productorId, { focusCampanaId });

        // Compatibilidad con UI V1 cuando viene focusCampanaId
        const viajeFocus = (focusCampanaId
            ? portal.viajes.find(v => Number(v.id) === Number(focusCampanaId))
            : portal.viajes[0]) || null;

        return res.json({
            success: true,
            data: {
                ...portal,
                campana: viajeFocus ? {
                    id: Number(viajeFocus.id),
                    codigo: viajeFocus.codigo,
                    slug: viajeFocus.slug,
                    estado: viajeFocus.estado,
                    snapshot_congelado: Boolean(viajeFocus.snapshot_congelado_at),
                    snapshot_congelado_at: viajeFocus.snapshot_congelado_at,
                    titulo_comercial: viajeFocus.titulo_comercial,
                    producto_nombre: viajeFocus.producto_nombre,
                    calibre_categoria: viajeFocus.calibre_categoria,
                    cosecha: viajeFocus.cosecha,
                    origen_texto: viajeFocus.origen_texto,
                    tipo_envase: viajeFocus.tipo_envase,
                    peso_neto_caja_kg: Number(viajeFocus.peso_neto_caja_kg),
                    cupo_minimo_cajas: Number(viajeFocus.cupo_minimo_cajas),
                    cupo_maximo_cajas: viajeFocus.cupo_maximo_cajas ? Number(viajeFocus.cupo_maximo_cajas) : null,
                    cajas_reservadas_activas: Number(viajeFocus.cajas_reservadas_activas),
                    fecha_corte_efectiva: viajeFocus.fecha_corte_efectiva,
                    fecha_salida_comprometida: viajeFocus.fecha_salida_comprometida,
                    fecha_llegada_estimada: viajeFocus.fecha_llegada_estimada,
                    precio_productor_neto_caja: viajeFocus.precio_productor_neto_caja ? Number(viajeFocus.precio_productor_neto_caja) : null,
                    alicuota_iva_producto: Number(viajeFocus.alicuota_iva_producto),
                    precio_plano_final_caja: viajeFocus.precio_plano_final_caja ? Number(viajeFocus.precio_plano_final_caja) : null
                } : null,
                fotos: viajeFocus ? viajeFocus.archivos : [],
                envio_troncal: viajeFocus ? viajeFocus.envio_troncal : null,
                ordenes: viajeFocus ? (viajeFocus.ordenes || []).map(o => ({
                    id: Number(o.id),
                    codigo_orden: o.codigo_orden,
                    comprador_nombre: o.comprador_nombre_fantasia || o.comprador_razon_social,
                    comprador_razon_social: o.comprador_razon_social,
                    comprador_cuit: o.comprador_cuit,
                    comprador_condicion_iva: o.comprador_condicion_iva,
                    entrega_localidad: o.entrega_localidad,
                    cantidad_cajas: Number(o.cantidad_cajas),
                    kilos_totales: Number(o.kilos_totales),
                    total_final: Number(o.total_final),
                    modalidad_pago: o.modalidad_pago,
                    estado: o.estado,
                    estado_pago: o.estado_pago,
                    liberado_para_despacho: Boolean(o.liberado_para_despacho),
                    comprobante_url: o.comprobante_url,
                    hitos_pago: o.hitos_pago || []
                })) : []
            }
        });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.guardarFichaProductor = async (req, res) => {
    try {
        const { tok, productorId, focusCampanaId } = await resolverTokenProductor(req.params.token);
        const b = req.body || {};
        const accion = String(b.accion || '').trim().toUpperCase();

        // Dispatch Cloud-Safe sobre PUT /api/public/pool/productor/:token/ficha (whitelisteado en lamdaCloudAuthGuard.js)
        if (accion === 'ACTUALIZAR_VIDRIERA') {
            const data = await PoolOla1.actualizarVidrieraProductor(pool, productorId, b, {
                tipo: 'PRODUCTOR',
                id: productorId,
                nombre: tok.destinatario_label || 'Productor'
            });
            return res.json({ success: true, data });
        }
        if (accion === 'CREAR_VIAJE') {
            const data = await PoolV2.crearBorradorViajeProductor(pool, productorId, b);
            return res.status(201).json({ success: true, data });
        }
        if (accion === 'EDITAR_PROPUESTA_LOTE') {
            const campId = Number(b.campana_id || focusCampanaId);
            await verificarViajePerteneceProductor(campId, productorId);
            const data = await PoolV2.editarPropuestaLoteProductor(pool, {
                campanaId: campId,
                productorId,
                data: b
            }, tok.destinatario_label || 'Productor');
            return res.json({ success: true, data });
        }
        if (accion === 'DESCARTAR_BORRADOR_PRODUCTOR') {
            const campId = Number(b.campana_id || focusCampanaId);
            await verificarViajePerteneceProductor(campId, productorId);
            const data = await PoolV2.descartarBorradorOEnsayo(pool, {
                campanaId: campId,
                productorId,
                motivo: b.motivo || 'Descartado por el productor desde su portal'
            }, {
                tipo: 'PRODUCTOR',
                id: productorId,
                nombre: tok.destinatario_label || 'Productor'
            });
            return res.json({ success: true, data });
        }
        if (accion === 'SOLICITAR_FLETE') {
            const campId = Number(b.campana_id || focusCampanaId);
            await verificarViajePerteneceProductor(campId, productorId);
            const baseUrl = `${req.protocol}://${req.get('host')}`;
            const data = await PoolSvc.solicitarCotizacionFlete(pool, campId, {
                transportistaId: b.transportista_id ? Number(b.transportista_id) : null,
                nombreTransporte: b.nombre_transporte || '',
                destinoDireccion: b.destino_direccion || 'Depósito LAMDA La Plata, Buenos Aires',
                notas: b.notas || 'Pedido de tarifa para salida confirmada de Pool',
                baseUrlOverride: esModoLaboratorioPool() ? baseUrl : ''
            }, { id: productorId, usuario: 'Productor Portal' });
            return res.status(201).json({ success: true, data });
        }
        if (accion === 'PUBLICAR_VIAJE') {
            const campId = Number(b.campana_id || focusCampanaId);
            const data = await PoolV2.publicarViajeAutonomoProductor(pool, campId, productorId, b);
            return res.json({ success: true, data });
        }
        if (accion === 'AMPLIAR_CUPO') {
            const campId = Number(b.campana_id || focusCampanaId);
            const data = await PoolV2.ampliarCupoViajeProductor(pool, campId, productorId, {
                cantidadCajasAdicionales: b.cantidad_cajas_adicionales,
                descripcionTramo: b.descripcion_tramo || '2do pallet / cupo adicional acoplado al viaje',
                diferenciaFlete: b.diferencia_flete || 0
            }, { tipo: 'PRODUCTOR', nombre: tok.destinatario_label || 'Productor' });
            return res.json({ success: true, data });
        }
        if (accion === 'CONFORMIDAD_LOTE') {
            const campId = Number(b.campana_id || focusCampanaId);
            const data = await PoolOla1.darConformidadLoteProductor(pool, { campanaId: campId, productorId }, tok.destinatario_label || 'Productor');
            return res.json({ success: true, data });
        }
        if (accion === 'CONFORMIDAD_PLANILLA_PAGOS' || accion === 'IMPUTAR_FACTURAS') {
            const campId = Number(b.campana_id || focusCampanaId);
            const data = await PoolOla1.aprobarPlanillaPreauditadaProductor(pool, {
                campanaId: campId,
                productorId,
                facturasPorOrden: b.facturas_por_orden || {},
                hitosIdsConfirmados: Array.isArray(b.hitos_ids_confirmados) ? b.hitos_ids_confirmados : null
            }, tok.destinatario_label || 'Productor');
            return res.json({ success: true, data });
        }
        if (accion === 'ACTUALIZAR_CUENTA_BANCARIA') {
            const data = await PoolProdOp.actualizarCuentaBancariaProductor(pool, productorId, b, {
                tipo: 'PRODUCTOR',
                id: productorId,
                nombre: tok.destinatario_label || 'Productor'
            });
            return res.json({ success: true, data });
        }
        if (accion === 'CONFIGURAR_ARCA_DELEGADO') {
            const data = await PoolFactProd.configurarArcaDelegadoProductor(pool, productorId, b, {
                tipo: 'PRODUCTOR',
                id: productorId,
                nombre: tok.destinatario_label || 'Productor'
            });
            return res.json({ success: true, data });
        }
        if (accion === 'PROBAR_ARCA_DELEGADO') {
            const data = await PoolFactProd.probarConexionArcaDelegado(pool, productorId, {
                tipo: 'PRODUCTOR',
                id: productorId,
                nombre: tok.destinatario_label || 'Productor'
            });
            return res.json({ success: true, data });
        }
        if (accion === 'EXPORTAR_PAQUETE_CONTABLE') {
            const campId = Number(b.campana_id || focusCampanaId);
            const data = await PoolFactProd.exportarPaqueteContableLote(pool, { productorId, campanaId: campId });
            return res.json({ success: true, data });
        }
        if (accion === 'EMITIR_FACTURAS_LOTE_ARCA') {
            const campId = Number(b.campana_id || focusCampanaId);
            const data = await PoolFactProd.emitirFacturasMasivasArcaLote(pool, {
                productorId,
                campanaId: campId,
                ordenIds: Array.isArray(b.orden_ids) ? b.orden_ids : null,
                confirmacionExpresa: Boolean(b.confirmacion_expresa),
                soloPrevisualizarEnsayo: Boolean(b.solo_previsualizar_ensayo)
            }, {
                tipo: 'PRODUCTOR',
                id: productorId,
                nombre: tok.destinatario_label || 'Productor'
            });
            return res.json({ success: true, data });
        }
        if (accion === 'GENERAR_ZIP_FACTURAS_LOTE') {
            const campId = Number(b.campana_id || focusCampanaId);
            const data = await PoolFactProd.generarZipContableFacturasLote(pool, { productorId, campanaId: campId });
            return res.json({ success: true, data });
        }
        if (accion === 'GENERAR_PDF_LIQUIDACION_PRODUCTOR') {
            const campId = Number(b.campana_id || focusCampanaId);
            const data = await PoolProdOp.generarYGuardarPdfLiquidacionProductor(pool, { productorId, campanaId: campId });
            return res.json({ success: true, data });
        }
        if (accion === 'RESPONDER_CONSULTA') {
            const campId = Number(b.campana_id || focusCampanaId);
            await verificarViajePerteneceProductor(campId, productorId);
            const data = await PoolV2.responderConsultaPublica(pool, {
                consultaId: b.consulta_id,
                campanaId: campId,
                autorTipo: 'PRODUCTOR',
                autorLabel: tok.destinatario_label || 'Productor',
                textoRespuesta: b.texto_respuesta || '',
                mediaArchivosIds: Array.isArray(b.media_archivos_ids) ? b.media_archivos_ids : []
            });
            return res.status(201).json({ success: true, data });
        }
        if (accion === 'FIJAR_CONSULTA') {
            const campId = Number(b.campana_id || focusCampanaId);
            await verificarViajePerteneceProductor(campId, productorId);
            const data = await PoolV2.fijarConsultaProductor(pool, {
                campanaId: campId,
                consultaId: b.consulta_id,
                fijada: b.fijada !== undefined ? Boolean(b.fijada) : true
            });
            return res.json({ success: true, data });
        }
        if (accion === 'ABRIR_COMPULSA_FLETE') {
            const campId = b.campana_id ? Number(b.campana_id) : (focusCampanaId || null);
            if (campId) await verificarViajePerteneceProductor(campId, productorId);
            const comp = await PoolCompulsa.crearOAbrirCompulsaFlete(pool, {
                ...b,
                campana_id: campId,
                productor_id: productorId
            }, { tipo: 'PRODUCTOR', id: productorId, nombre: tok.destinatario_label || 'Productor' });
            const det = await PoolCompulsa.obtenerDetalleCompulsaComparativa(pool, comp.id);
            return res.status(201).json({ success: true, data: det });
        }
        if (accion === 'INVITAR_TRANSPORTES_COMPULSA') {
            const compId = Number(b.compulsa_id || 0);
            if (!compId) throw Object.assign(new Error('Indicá compulsa_id.'), { statusCode: 400 });
            const chk = await pool.query(`SELECT id FROM public.pool_flete_compulsas WHERE id = $1 AND productor_id = $2 LIMIT 1`, [compId, productorId]);
            if (chk.rowCount === 0) throw Object.assign(new Error('Compulsa no encontrada para este productor.'), { statusCode: 403 });
            const baseUrl = `${req.protocol}://${req.get('host')}`;
            const data = await PoolCompulsa.invitarTransportistasCompulsa(pool, compId, {
                transportistas: Array.isArray(b.transportistas) ? b.transportistas : [],
                tramoCotizado: b.tramo_cotizado || 'RUTA_COMPLETA',
                notas: b.notas || '',
                baseUrlOverride: esModoLaboratorioPool() ? baseUrl : ''
            }, { tipo: 'PRODUCTOR', id: productorId, nombre: tok.destinatario_label || 'Productor' });
            return res.status(201).json({ success: true, data });
        }
        if (accion === 'CARGAR_COTIZACION_PRODUCTOR') {
            const compId = Number(b.compulsa_id || 0);
            if (!compId) throw Object.assign(new Error('Indicá compulsa_id.'), { statusCode: 400 });
            const chk = await pool.query(`SELECT id FROM public.pool_flete_compulsas WHERE id = $1 AND productor_id = $2 LIMIT 1`, [compId, productorId]);
            if (chk.rowCount === 0) throw Object.assign(new Error('Compulsa no encontrada para este productor.'), { statusCode: 403 });
            const data = await PoolCompulsa.cargarOfertaManualEnCompulsa(pool, compId, {
                ...b,
                origen_carga: 'MANUAL_PRODUCTOR',
                contratante_pagador: b.contratante_pagador || 'PRODUCTOR'
            }, { tipo: 'PRODUCTOR', id: productorId, nombre: tok.destinatario_label || 'Productor' });
            return res.status(201).json({ success: true, data });
        }
        if (accion === 'APORTAR_CONTACTO_TRANSPORTE') {
            const data = await PoolRadar.registrarAporteContactoProductor(pool, {
                transportistaId: b.transportista_id,
                productorId,
                productorNombre: tok.destinatario_label || 'Productor',
                campanaId: b.campana_id ? Number(b.campana_id) : (focusCampanaId || null),
                compulsaId: b.compulsa_id ? Number(b.compulsa_id) : null,
                telefonoWhatsapp: b.telefono_whatsapp || '',
                email: b.email || '',
                nota: b.nota || ''
            });
            return res.json({ success: true, data });
        }
        if (accion === 'ADJUDICAR_COMPULSA_FLETE') {
            let compId = Number(b.compulsa_id || 0);
            const campId = b.campana_id ? Number(b.campana_id) : (focusCampanaId || null);
            if (!compId && campId) {
                await verificarViajePerteneceProductor(campId, productorId);
                const compAuto = await PoolCompulsa.crearOAbrirCompulsaFlete(pool, {
                    campana_id: campId,
                    productor_id: productorId,
                    modo_contratacion_logistica: b.tipo_adjudicacion === 'ASUMIDA_POR_PRODUCTOR' ? 'ASUME_PRODUCTOR_PUESTO_LAMDA' : 'CONTRATA_PRODUCTOR_CON_COMPULSA'
                }, { tipo: 'PRODUCTOR', id: productorId, nombre: tok.destinatario_label || 'Productor' });
                compId = Number(compAuto.id);
            }
            const chk = await pool.query(`SELECT id FROM public.pool_flete_compulsas WHERE id = $1 AND productor_id = $2 LIMIT 1`, [compId, productorId]);
            if (chk.rowCount === 0) throw Object.assign(new Error('Compulsa no encontrada para este productor.'), { statusCode: 403 });
            const data = await PoolCompulsa.adjudicarCompulsaFlete(pool, compId, b, {
                tipo: 'PRODUCTOR',
                id: productorId,
                nombre: tok.destinatario_label || 'Productor'
            });
            return res.json({ success: true, data });
        }

        const campanaIdTarget = focusCampanaId || Number(b.campana_id || 0);
        if (!campanaIdTarget) {
            throw Object.assign(new Error('No se especificó la campaña ni la acción.'), { statusCode: 400 });
        }
        await verificarViajePerteneceProductor(campanaIdTarget, productorId);

        const updated = await ejecutarTransaccion(async (client) => {
            const cRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [campanaIdTarget]);
            if (cRes.rowCount === 0) throw Object.assign(new Error('Campaña no encontrada.'), { statusCode: 404 });
            const c = cRes.rows[0];
            if (c.snapshot_congelado_at) {
                throw Object.assign(new Error('La ficha está congelada porque el pool ya fue publicado. Contactá a LAMDA por ajustes.'), { statusCode: 409 });
            }

            const updCamp = await client.query(
                `UPDATE public.pool_campanas
                 SET titulo_comercial = COALESCE(NULLIF($2,''), titulo_comercial),
                     producto_nombre = COALESCE(NULLIF($3,''), producto_nombre),
                     calibre_categoria = COALESCE($4, calibre_categoria),
                     cosecha = COALESCE($5, cosecha),
                     tipo_envase = COALESCE(NULLIF($6,''), tipo_envase),
                     peso_neto_caja_kg = COALESCE($7, peso_neto_caja_kg),
                     condiciones_estiba = COALESCE($8, condiciones_estiba),
                     cupo_minimo_cajas = COALESCE($9, cupo_minimo_cajas),
                     fecha_corte_sugerida = COALESCE($10, fecha_corte_sugerida),
                     precio_productor_neto_caja = COALESCE($11, precio_productor_neto_caja),
                     alicuota_iva_producto = COALESCE($12, alicuota_iva_producto),
                     estado = CASE WHEN estado = 'BORRADOR' THEN 'EN_CARGA_PRODUCTOR' ELSE estado END,
                     updated_at = NOW()
                 WHERE id = $1 RETURNING *`,
                [
                    c.id,
                    b.titulo_comercial ?? '',
                    b.producto_nombre ?? '',
                    b.calibre_categoria !== undefined ? b.calibre_categoria : null,
                    b.cosecha !== undefined ? b.cosecha : null,
                    b.tipo_envase ?? '',
                    b.peso_neto_caja_kg ? Number(b.peso_neto_caja_kg) : null,
                    b.condiciones_estiba !== undefined ? b.condiciones_estiba : null,
                    b.cupo_minimo_cajas ? parseInt(b.cupo_minimo_cajas, 10) : null,
                    b.fecha_corte_sugerida ? new Date(b.fecha_corte_sugerida) : null,
                    b.precio_productor_neto_caja ? Number(b.precio_productor_neto_caja) : null,
                    b.alicuota_iva_producto !== undefined ? Number(b.alicuota_iva_producto) : null
                ]
            );

            if (b.cbu || b.alias_bancario || b.banco_nombre || b.titular_cuenta) {
                await client.query(
                    `UPDATE public.pool_productores
                     SET banco_nombre = COALESCE(NULLIF($2,''), banco_nombre),
                         cbu = COALESCE(NULLIF($3,''), cbu),
                         alias_bancario = COALESCE(NULLIF($4,''), alias_bancario),
                         titular_cuenta = COALESCE(NULLIF($5,''), titular_cuenta),
                         updated_at = NOW()
                     WHERE id = $1`,
                    [
                        c.productor_id,
                        b.banco_nombre ?? '',
                        b.cbu ? String(b.cbu).replace(/\s+/g, '') : '',
                        b.alias_bancario ?? '',
                        b.titular_cuenta ?? ''
                    ]
                );
            }

            await PoolSvc.registrarEventoAuditoria(client, {
                campanaId: c.id,
                actorTipo: 'PRODUCTOR',
                actorId: c.productor_id,
                actorNombre: tok.destinatario_label || 'Productor',
                tipoEvento: 'FICHA_PRODUCTOR_ACTUALIZADA',
                entidadAfectada: 'CAMPANA',
                payload: { precio_productor_neto_caja: b.precio_productor_neto_caja || null, alicuota_iva_producto: b.alicuota_iva_producto || null },
                ipOrigen: getReqIp(req)
            });

            return updCamp.rows[0];
        });

        return res.json({ success: true, data: updated });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.subirFotoProductor = [
    middlewareUpload,
    async (req, res) => {
        try {
            const { tok, productorId } = await resolverTokenProductor(req.params.token);
            const esVidrieraProd = req.body?.es_vidriera_productor === '1' || req.body?.es_vidriera_productor === 'true'
                || PoolOla1.CATEGORIAS_VIDRIERA_PRODUCTOR.includes(String(req.body?.categoria || '').toUpperCase());

            // 1. Subida a la Vidriera Institucional Persistente del Productor
            if (esVidrieraProd) {
                const arch = await guardarArchivoPool({
                    db: pool,
                    file: req.file,
                    categoria: String(req.body?.categoria || 'FOTO_PLANTA_PRODUCTOR').toUpperCase(),
                    productorId,
                    campanaId: null,
                    actorTipo: 'PRODUCTOR',
                    actorLabel: tok.destinatario_label || 'Productor',
                    duracionSegundos: req.body?.duracion_segundos ? parseInt(req.body.duracion_segundos, 10) : null
                });
                return res.status(201).json({ success: true, data: arch });
            }

            const targetCampanaId = Number(req.params.campanaId || req.body?.campana_id || tok.campana_id);
            if (!targetCampanaId) {
                return res.status(400).json({ success: false, error: 'campana_id requerido.' });
            }
            await verificarViajePerteneceProductor(targetCampanaId, productorId);

            // 1B. Cruce automático contra extracto Home Banking (.xlsx / .xls / .csv)
            const tipoUpload = String(req.body?.tipo_upload || '').trim().toUpperCase();
            if (tipoUpload === 'EXTRACTO_BANCARIO') {
                if (!req.file) return res.status(400).json({ success: false, error: 'Subí el archivo Excel/CSV de movimientos bancarios.' });
                const buf = Buffer.isBuffer(req.file.buffer) ? req.file.buffer : await fs.promises.readFile(req.file.path);
                const data = await PoolProdOp.conciliarExtractoBancarioLote(pool, {
                    productorId,
                    campanaId: targetCampanaId,
                    buffer: buf,
                    filename: req.file.originalname || 'extracto.xlsx'
                });
                return res.json({ success: true, data });
            }

            // 1C. Carga y vinculación automática de PDFs de facturas emitidas por fuera (Nivel 1)
            if (tipoUpload === 'FACTURAS_PDF_LOTE') {
                if (!req.file) return res.status(400).json({ success: false, error: 'Adjuntá un archivo PDF de factura.' });
                const data = await PoolFactProd.importarFacturasPdfLote(pool, {
                    productorId,
                    campanaId: targetCampanaId,
                    files: [req.file],
                    ordenIdForzada: req.body?.orden_id ? Number(req.body.orden_id) : null
                });
                return res.json({ success: true, data });
            }

            // 2. Respuesta multimedia a una consulta (Cloud-Safe sobre POST /productor/:token/fotos)
            if (req.body?.consulta_id) {
                const mime = String(req.file?.mimetype || '').toLowerCase();
                let cat = 'CONSULTA_MEDIA_FOTO';
                if (mime.startsWith('video/')) cat = 'CONSULTA_MEDIA_VIDEO';
                else if (mime.startsWith('audio/')) cat = 'CONSULTA_MEDIA_AUDIO';
                const arch = req.file ? await guardarArchivoPool({
                    db: pool,
                    file: req.file,
                    categoria: String(req.body?.categoria || cat).toUpperCase(),
                    campanaId: targetCampanaId,
                    actorTipo: 'PRODUCTOR',
                    actorLabel: tok.destinatario_label || 'Productor',
                    duracionSegundos: req.body?.duracion_segundos ? parseInt(req.body.duracion_segundos, 10) : null
                }) : null;
                const resp = await PoolV2.responderConsultaPublica(pool, {
                    consultaId: Number(req.body.consulta_id),
                    campanaId: targetCampanaId,
                    autorTipo: 'PRODUCTOR',
                    autorLabel: tok.destinatario_label || 'Productor',
                    textoRespuesta: req.body?.texto_respuesta || '',
                    mediaArchivosIds: arch ? [Number(arch.id)] : []
                });
                return res.status(201).json({ success: true, data: resp, archivo: arch });
            }

            const arch = await guardarArchivoPool({
                db: pool,
                file: req.file,
                categoria: String(req.body?.categoria || 'FOTO_LOTE').toUpperCase(),
                campanaId: targetCampanaId,
                actorTipo: 'PRODUCTOR',
                actorLabel: tok.destinatario_label || 'Productor',
                duracionSegundos: req.body?.duracion_segundos ? parseInt(req.body.duracion_segundos, 10) : null
            });
            await PoolSvc.registrarEventoAuditoria(pool, {
                campanaId: targetCampanaId,
                actorTipo: 'PRODUCTOR',
                actorNombre: tok.destinatario_label || 'Productor',
                tipoEvento: 'MEDIA_LOTE_SUBIDA_PRODUCTOR',
                entidadAfectada: 'CAMPANA',
                archivoId: arch.id,
                payload: { categoria: arch.categoria },
                ipOrigen: getReqIp(req)
            });
            return res.status(201).json({ success: true, data: arch });
        } catch (err) {
            return handleError(res, err);
        } finally {
            await limpiarTemporal(req.file);
        }
    }
];

exports.crearViajeProductor = async (req, res) => {
    try {
        const { productorId } = await resolverTokenProductor(req.params.token);
        const data = await PoolV2.crearBorradorViajeProductor(pool, productorId, req.body || {});
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.solicitarFleteProductor = async (req, res) => {
    try {
        const { productorId } = await resolverTokenProductor(req.params.token);
        const campanaId = Number(req.params.campanaId);
        await verificarViajePerteneceProductor(campanaId, productorId);
        const b = req.body || {};
        const baseUrl = `${req.protocol}://${req.get('host')}`;
        const data = await PoolSvc.solicitarCotizacionFlete(pool, campanaId, {
            transportistaId: b.transportista_id ? Number(b.transportista_id) : null,
            nombreTransporte: b.nombre_transporte || '',
            destinoDireccion: b.destino_direccion || 'Depósito LAMDA La Plata, Buenos Aires',
            notas: b.notas || 'Pedido de tarifa para salida confirmada de Pool',
            baseUrlOverride: esModoLaboratorioPool() ? baseUrl : ''
        }, { id: productorId, usuario: 'Productor Portal' });
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.publicarViajeProductor = async (req, res) => {
    try {
        const { productorId } = await resolverTokenProductor(req.params.token);
        const data = await PoolV2.publicarViajeAutonomoProductor(pool, req.params.campanaId, productorId, req.body || {});
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.ampliarCupoViajeProductor = async (req, res) => {
    try {
        const { tok, productorId } = await resolverTokenProductor(req.params.token);
        const b = req.body || {};
        const data = await PoolV2.ampliarCupoViajeProductor(pool, req.params.campanaId, productorId, {
            cantidadCajasAdicionales: b.cantidad_cajas_adicionales,
            descripcionTramo: b.descripcion_tramo || '2do pallet / cupo adicional acoplado al viaje',
            diferenciaFlete: b.diferencia_flete || 0
        }, { tipo: 'PRODUCTOR', nombre: tok.destinatario_label || 'Productor' });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.validarHitoPagoProductor = async (req, res) => {
    try {
        const { tok, productorId } = await resolverTokenProductor(req.params.token);
        await verificarViajePerteneceProductor(req.params.campanaId, productorId);
        const b = req.body || {};
        const data = await PoolV2.validarHitoPagoProductor(pool, {
            campanaId: req.params.campanaId,
            hitoId: req.params.hitoId,
            accion: b.accion,
            motivo: b.motivo || '',
            facturaNro: b.factura_productor_nro || ''
        }, tok.destinatario_label || 'Productor');
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.responderConsultaProductor = [
    middlewareUpload,
    async (req, res) => {
        try {
            const { tok, productorId } = await resolverTokenProductor(req.params.token);
            const campanaId = Number(req.params.campanaId);
            await verificarViajePerteneceProductor(campanaId, productorId);

            const mediaIds = [];
            if (req.body?.media_archivos_ids) {
                try {
                    const parsed = typeof req.body.media_archivos_ids === 'string'
                        ? JSON.parse(req.body.media_archivos_ids)
                        : req.body.media_archivos_ids;
                    if (Array.isArray(parsed)) parsed.forEach(x => { if (Number(x)) mediaIds.push(Number(x)); });
                } catch (_) {}
            }
            if (req.file) {
                const mime = String(req.file.mimetype || '').toLowerCase();
                let cat = 'CONSULTA_MEDIA_FOTO';
                if (mime.startsWith('video/')) cat = 'CONSULTA_MEDIA_VIDEO';
                else if (mime.startsWith('audio/')) cat = 'CONSULTA_MEDIA_AUDIO';
                const arch = await guardarArchivoPool({
                    db: pool,
                    file: req.file,
                    categoria: String(req.body?.categoria || cat).toUpperCase(),
                    campanaId,
                    actorTipo: 'PRODUCTOR',
                    actorLabel: tok.destinatario_label || 'Productor',
                    duracionSegundos: req.body?.duracion_segundos ? parseInt(req.body.duracion_segundos, 10) : null
                });
                mediaIds.push(Number(arch.id));
            }

            const data = await PoolV2.responderConsultaPublica(pool, {
                consultaId: req.params.consultaId,
                campanaId,
                autorTipo: 'PRODUCTOR',
                autorLabel: tok.destinatario_label || 'Productor',
                textoRespuesta: req.body?.texto_respuesta || '',
                mediaArchivosIds: mediaIds
            });
            return res.status(201).json({ success: true, data });
        } catch (err) {
            return handleError(res, err);
        } finally {
            await limpiarTemporal(req.file);
        }
    }
];

exports.fijarConsultaProductor = async (req, res) => {
    try {
        const { productorId } = await resolverTokenProductor(req.params.token);
        await verificarViajePerteneceProductor(req.params.campanaId, productorId);
        const data = await PoolV2.fijarConsultaProductor(pool, {
            campanaId: req.params.campanaId,
            consultaId: req.params.consultaId,
            fijada: req.body?.fijada !== undefined ? Boolean(req.body.fijada) : true
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.validarPagoOrdenProductor = async (req, res) => {
    try {
        const { tok, productorId } = await resolverTokenProductor(req.params.token);
        const campanaId = Number(req.params.campanaId || req.body?.campana_id || tok.campana_id);
        await verificarViajePerteneceProductor(campanaId, productorId);
        const b = req.body || {};
        if (b.hito_id) {
            const data = await PoolV2.validarHitoPagoProductor(pool, {
                campanaId,
                hitoId: Number(b.hito_id),
                accion: b.accion,
                motivo: b.motivo || '',
                facturaNro: b.factura_productor_nro || ''
            }, tok.destinatario_label || 'Productor');
            return res.json({ success: true, data });
        }
        const data = await PoolSvc.validarPagoPorProductor(pool, campanaId, req.params.ordenId, {
            accion: b.accion,
            motivo: b.motivo || '',
            facturaNro: b.factura_productor_nro || ''
        }, tok.destinatario_label || 'Productor');
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.registrarEntregaTransporteProductor = async (req, res) => {
    try {
        const { tok, productorId } = await resolverTokenProductor(req.params.token);
        const campanaId = Number(req.params.campanaId || req.body?.campana_id || tok.campana_id);
        await verificarViajePerteneceProductor(campanaId, productorId);
        const data = await PoolSvc.registrarEntregaATransportePorProductor(pool, campanaId, {
            cajasDeclaradas: req.body?.cajas_declaradas || null,
            observaciones: req.body?.observaciones || ''
        }, tok.destinatario_label || 'Productor');
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

// ---------------------------------------------------------------------------
// 3. CLIENTE B2B PORTAL (JWT Supabase / Lab)
// ---------------------------------------------------------------------------

exports.listarCampanasB2B = async (req, res) => {
    try {
        const { cliente } = await autenticarClienteB2BDesdeRequest(pool, req);
        const acceso = await PoolModo.resolverAccesoModuloParaClienteB2B(pool, cliente.id);
        const esPiloto = Boolean(acceso.es_cliente_piloto);
        const r = await pool.query(
            `SELECT c.*, p.nombre_marca AS productor_marca, p.razon_social AS productor_razon_social,
                    p.localidad AS productor_localidad, p.provincia AS productor_provincia,
                    p.descripcion_institucional, p.planta_proceso_resumen, p.rne_numero, p.rnpa_resumen,
                    p.certificaciones_badges, p.video_institucional_url, p.sitio_web_instagram, p.anos_trayectoria
             FROM public.pool_campanas c
             INNER JOIN public.pool_productores p ON p.id = c.productor_id
             WHERE c.estado IN (
                 'PUBLICADA','CUPO_ALCANZADO_ABIERTA','PUBLICADA_PREVENTA',
                 'CUPO_CONFIRMADO_INTEGRANDO_SENAS','DESPACHO_GARANTIZADO_AUTORIZADO',
                 'EN_TRANSITO','EN_TRANSITO_ORIGEN','CERRADA_PREVENTA_EN_TRANSITO','PAUSADA_POR_LAMDA'
             )
               AND c.visibilidad_campana <> 'ENSAYO_PRIVADO'
               AND (c.visibilidad_campana = 'GENERAL' OR $1::boolean = TRUE)
               AND (
                   c.estado IN ('CUPO_CONFIRMADO_INTEGRANDO_SENAS','DESPACHO_GARANTIZADO_AUTORIZADO','EN_TRANSITO','EN_TRANSITO_ORIGEN','CERRADA_PREVENTA_EN_TRANSITO','PAUSADA_POR_LAMDA')
                   OR c.fecha_corte_efectiva IS NULL
                   OR c.fecha_corte_efectiva > NOW()
               )
             ORDER BY c.fecha_llegada_estimada ASC NULLS LAST, c.id DESC`,
            [esPiloto]
        );

        const ordB2B = await pool.query(
            `SELECT id, campana_id, codigo_orden, estado, cantidad_cajas, modalidad_pago, total_final
             FROM public.pool_ordenes
             WHERE bunker_cliente_id = $1
               AND estado NOT IN ('CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO')`,
            [cliente.id]
        );
        const ordenPorCampana = new Map();
        for (const o of ordB2B.rows) {
            ordenPorCampana.set(Number(o.campana_id), o);
        }

        const campIds = r.rows.map(x => Number(x.id));
        const prodIds = r.rows.map(x => Number(x.productor_id));
        const [consultasTodas, vidrieraMap] = await Promise.all([
            campIds.length > 0 ? PoolV2.listarConsultasPorCampanas(pool, campIds, { incluirOcultas: false }) : [],
            PoolOla1.obtenerMediaVidrieraPorProductores(pool, prodIds)
        ]);

        const campanas = [];
        for (const row of r.rows) {
            const mediaRes = await pool.query(
                `SELECT archivo_uid, categoria, mime_type, duracion_segundos, nombre_original
                 FROM public.pool_archivos
                 WHERE campana_id = $1 AND activo = TRUE
                   AND categoria IN ('FOTO_LOTE','CERTIFICADO_LOTE','VIDEO_PLANTA','VIDEO_PRODUCTO','AUDIO_PRODUCTOR')
                 ORDER BY created_at ASC`,
                [row.id]
            );
            const campSan = PoolSvc.sanitizarCampanaParaComprador(row, mediaRes.rows.map(f => ({
                ...f,
                url: `/api/public/pool/media/${f.archivo_uid}`
            })));
            campSan.vidriera_productor = PoolOla1.construirVidrieraPublicaDesdeRow(row, vidrieraMap.get(Number(row.productor_id)) || []);
            campSan.consultas = consultasTodas.filter(q => Number(q.campana_id) === Number(row.id));
            campSan.consultas_count = campSan.consultas.length;
            campSan.mi_orden_activa = ordenPorCampana.get(Number(row.id)) || null;
            campanas.push(campSan);
        }

        return res.json({
            success: true,
            cliente: {
                id: cliente.id,
                codigo: cliente.codigo_bunker_cliente,
                razon_social: cliente.razon_social || cliente.cliente_nombre,
                nombre: cliente.cliente_nombre,
                cuit: cliente.cuit_cuil,
                condicion_iva: cliente.condicion_iva,
                es_cliente_piloto: esPiloto
            },
            data: campanas
        });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.obtenerCampanaB2B = async (req, res) => {
    try {
        const { cliente, domicilios } = await autenticarClienteB2BDesdeRequest(pool, req);
        const acceso = await PoolModo.resolverAccesoModuloParaClienteB2B(pool, cliente.id);
        const r = await pool.query(
            `SELECT c.*, p.nombre_marca AS productor_marca, p.razon_social AS productor_razon_social,
                    p.localidad AS productor_localidad, p.provincia AS productor_provincia,
                    p.descripcion_institucional, p.planta_proceso_resumen, p.rne_numero, p.rnpa_resumen,
                    p.certificaciones_badges, p.video_institucional_url, p.sitio_web_instagram, p.anos_trayectoria
             FROM public.pool_campanas c
             INNER JOIN public.pool_productores p ON p.id = c.productor_id
             WHERE c.slug = $1 LIMIT 1`,
            [String(req.params.slug || '').trim()]
        );
        if (r.rowCount === 0) return res.status(404).json({ success: false, error: 'Campaña no encontrada.' });
        const row = r.rows[0];
        if (row.visibilidad_campana === 'ENSAYO_PRIVADO') {
            return res.status(403).json({ success: false, error: 'Esta campaña está en modo ensayo privado.' });
        }
        if (row.visibilidad_campana === 'SOLO_PILOTO' && !acceso.es_cliente_piloto) {
            return res.status(403).json({ success: false, error: 'Esta salida está reservada para comercios del grupo piloto.' });
        }

        const [mediaRes, consultas, vidrieraMap] = await Promise.all([
            pool.query(
                `SELECT archivo_uid, categoria, mime_type, duracion_segundos, nombre_original
                 FROM public.pool_archivos
                 WHERE campana_id = $1 AND activo = TRUE
                   AND categoria IN ('FOTO_LOTE','CERTIFICADO_LOTE','VIDEO_PLANTA','VIDEO_PRODUCTO','AUDIO_PRODUCTOR')
                 ORDER BY created_at ASC`,
                [row.id]
            ),
            PoolV2.listarConsultasCampana(pool, row.id, { incluirOcultas: false }),
            PoolOla1.obtenerMediaVidrieraPorProductores(pool, [row.productor_id])
        ]);

        await PoolSvc.registrarVistaCampana(pool, {
            campanaId: row.id,
            visitorKey: `B2B_${cliente.id}`,
            tipoVisitante: 'CLIENTE_B2B',
            bunkerClienteId: cliente.id,
            labelVisitante: `${cliente.cliente_nombre} (${cliente.codigo_bunker_cliente})`
        }).catch(() => {});

        const campSan = PoolSvc.sanitizarCampanaParaComprador(row, mediaRes.rows.map(f => ({
            ...f,
            url: `/api/public/pool/media/${f.archivo_uid}`
        })));
        campSan.vidriera_productor = PoolOla1.construirVidrieraPublicaDesdeRow(row, vidrieraMap.get(Number(row.productor_id)) || []);
        campSan.consultas = consultas;

        return res.json({
            success: true,
            data: {
                campana: campSan,
                cliente: {
                    id: cliente.id,
                    codigo: cliente.codigo_bunker_cliente,
                    razon_social: cliente.razon_social || cliente.cliente_nombre,
                    nombre: cliente.cliente_nombre,
                    cuit: cliente.cuit_cuil,
                    condicion_iva: cliente.condicion_iva
                },
                domicilios
            }
        });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.reservarComoClienteB2B = async (req, res) => {
    try {
        const { cliente, domicilios } = await autenticarClienteB2BDesdeRequest(pool, req);
        const b = req.body || {};
        const domElegido = domicilios.find(d => Number(d.id) === Number(b.domicilio_id)) || domicilios[0] || null;
        const direccionFinal = String(b.entrega_direccion || domElegido?.direccion || cliente.domicilio_fiscal || '').trim();
        const localidadFinal = String(b.entrega_localidad || domElegido?.localidad || 'La Plata').trim();

        const cuitFinal = PoolSvc.limpiarCuit(b.cuit || cliente.cuit_cuil);
        if (cuitFinal.length !== 11) {
            return res.status(400).json({ success: false, error: 'Tu ficha necesita un CUIT válido (11 dígitos) para reservar en el Pool.' });
        }

        const resultado = await PoolSvc.crearReservaOrden(pool, {
            campanaSlugOrId: req.params.slug,
            tipoComprador: 'CLIENTE_B2B',
            bunkerClienteId: cliente.id,
            domicilioId: domElegido?.id || null,
            compradorRazonSocial: cliente.razon_social || cliente.cliente_nombre,
            compradorNombreFantasia: cliente.cliente_nombre,
            compradorCuit: cuitFinal,
            compradorCondicionIva: cliente.condicion_iva || 'Responsable Inscripto',
            contactoNombre: b.contacto_nombre || cliente.email_portal_nombre || cliente.cliente_nombre,
            contactoWhatsapp: b.contacto_whatsapp || domElegido?.telefono_contacto || cliente.whatsapp_facturas || '2210000000',
            contactoEmail: cliente.email_portal || cliente.email_facturas || '',
            entregaDireccion: direccionFinal,
            entregaLocalidad: localidadFinal,
            entregaLatitud: domElegido?.latitud || b.entrega_latitud || null,
            entregaLongitud: domElegido?.longitud || b.entrega_longitud || null,
            entregaHorarioNotas: b.entrega_horario_notas || domElegido?.instrucciones_entrega || '',
            cantidadCajas: b.cantidad_cajas,
            modalidadPago: b.modalidad_pago || 'PAGO_ANTICIPADO_TOTAL',
            visitorKey: `B2B_${cliente.id}`,
            actorIp: getReqIp(req),
            actorUserAgent: req.headers['user-agent']
        });

        return res.status(201).json({
            success: true,
            data: {
                orden: resultado.orden,
                campana_estado: resultado.campana_estado,
                cajas_reservadas_activas: resultado.cajas_reservadas_activas,
                tracking_token: resultado.tracking.token,
                tracking_url: resultado.tracking.url_portal
            }
        });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.listarMisOrdenesB2B = async (req, res) => {
    try {
        const { cliente } = await autenticarClienteB2BDesdeRequest(pool, req);
        const r = await pool.query(
            `SELECT id, codigo_orden FROM public.pool_ordenes
             WHERE bunker_cliente_id = $1
             ORDER BY id DESC LIMIT 30`,
            [cliente.id]
        );
        const items = [];
        for (const row of r.rows) {
            items.push(await PoolSvc.obtenerTrackingOrdenPorId(pool, row.id));
        }
        return res.json({ success: true, data: items });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.subirComprobanteB2B = [
    middlewareUpload,
    async (req, res) => {
        try {
            const { cliente } = await autenticarClienteB2BDesdeRequest(pool, req);
            const ordRes = await pool.query(
                `SELECT id, campana_id FROM public.pool_ordenes WHERE codigo_orden = $1 AND bunker_cliente_id = $2 LIMIT 1`,
                [String(req.params.codigo || '').trim(), cliente.id]
            );
            if (ordRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Orden no encontrada.' });
            const ord = ordRes.rows[0];

            const arch = await guardarArchivoPool({
                db: pool,
                file: req.file,
                categoria: 'COMPROBANTE_PAGO',
                campanaId: ord.campana_id,
                ordenId: ord.id,
                actorTipo: 'CLIENTE_B2B',
                actorLabel: cliente.cliente_nombre
            });

            const hExist = await pool.query(`SELECT id FROM public.pool_orden_pagos WHERE orden_id = $1 LIMIT 1`, [ord.id]);
            const updated = hExist.rowCount > 0
                ? await PoolV2.registrarComprobanteHitoPago(pool, {
                    ordenId: ord.id,
                    hitoId: req.body?.hito_id ? Number(req.body.hito_id) : null,
                    archivoId: arch.id,
                    referencia: req.body?.referencia || '',
                    actorTipo: 'CLIENTE_B2B',
                    actorNombre: cliente.cliente_nombre
                })
                : await PoolSvc.registrarComprobantePagoOrden(pool, ord.id, {
                    archivoId: arch.id,
                    referencia: req.body?.referencia || '',
                    actorTipo: 'CLIENTE_B2B',
                    actorNombre: cliente.cliente_nombre
                });

            return res.json({ success: true, data: updated, archivo_url: arch.url_publica });
        } catch (err) {
            return handleError(res, err);
        } finally {
            await limpiarTemporal(req.file);
        }
    }
];

exports.modificarReservaB2B = async (req, res) => {
    try {
        const { cliente, domicilios } = await autenticarClienteB2BDesdeRequest(pool, req);
        const ordRes = await pool.query(
            `SELECT id FROM public.pool_ordenes WHERE codigo_orden = $1 AND bunker_cliente_id = $2 LIMIT 1`,
            [String(req.params.codigo || '').trim(), cliente.id]
        );
        if (ordRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Reserva no encontrada.' });
        const b = req.body || {};
        const domElegido = b.domicilio_id ? (domicilios.find(d => Number(d.id) === Number(b.domicilio_id)) || null) : null;
        const data = await PoolSvc.modificarReservaOrden(pool, ordRes.rows[0].id, {
            cantidadCajas: b.cantidad_cajas,
            domicilioId: b.domicilio_id !== undefined ? (domElegido?.id || null) : undefined,
            entregaDireccion: b.entrega_direccion !== undefined ? String(b.entrega_direccion || '').trim() : (domElegido?.direccion || undefined),
            entregaLocalidad: domElegido?.localidad || (b.entrega_localidad || undefined),
            entregaLatitud: domElegido?.latitud,
            entregaLongitud: domElegido?.longitud,
            actorTipo: 'CLIENTE_B2B',
            actorId: cliente.id,
            actorNombre: cliente.cliente_nombre
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.cancelarReservaB2B = async (req, res) => {
    try {
        const { cliente } = await autenticarClienteB2BDesdeRequest(pool, req);
        const ordRes = await pool.query(
            `SELECT id FROM public.pool_ordenes WHERE codigo_orden = $1 AND bunker_cliente_id = $2 LIMIT 1`,
            [String(req.params.codigo || '').trim(), cliente.id]
        );
        if (ordRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Orden no encontrada.' });
        const data = await PoolSvc.cancelarOrdenPorCliente(pool, ordRes.rows[0].id, {
            actorTipo: 'CLIENTE_B2B',
            actorId: cliente.id,
            actorNombre: cliente.cliente_nombre
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

// ---------------------------------------------------------------------------
// 4. PROSPECTO INVITADO POR WHATSAPP + TRACKING PÚBLICO 7 ETAPAS
// ---------------------------------------------------------------------------

exports.obtenerCampanaProspectoPublico = async (req, res) => {
    try {
        const slug = String(req.params.slug || '').trim();
        const invToken = String(req.query.inv || '').trim();
        const r = await pool.query(
            `SELECT c.*, p.nombre_marca AS productor_marca, p.razon_social AS productor_razon_social,
                    p.localidad AS productor_localidad, p.provincia AS productor_provincia,
                    p.descripcion_institucional, p.planta_proceso_resumen, p.rne_numero, p.rnpa_resumen,
                    p.certificaciones_badges, p.video_institucional_url, p.sitio_web_instagram, p.anos_trayectoria
             FROM public.pool_campanas c
             INNER JOIN public.pool_productores p ON p.id = c.productor_id
             WHERE c.slug = $1 LIMIT 1`,
            [slug]
        );
        if (r.rowCount === 0) return res.status(404).json({ success: false, error: 'Campaña no encontrada.' });
        const row = r.rows[0];
        const evalRow = await PoolSvc.evaluarVencimientoCorteSiAplica(pool, row.id);
        if (evalRow?.estado) row.estado = evalRow.estado;

        const cfgModo = await PoolModo.obtenerConfiguracionModoPool(pool);
        if (row.visibilidad_campana === 'ENSAYO_PRIVADO') {
            return res.status(403).json({ success: false, error: 'Esta campaña está en ensayo privado.' });
        }

        // Validar token de invitación ANTES del control de piloto (corrige bypass por ?inv= falso)
        let tokInvObj = null;
        let invitacionValida = null;
        if (invToken) {
            try {
                const tok = await validarTokenAcceso(pool, invToken, 'PROSPECTO_INVITACION');
                if (!tok.campana_id || Number(tok.campana_id) === Number(row.id)) {
                    tokInvObj = tok;
                }
            } catch (_) {}
        }

        if ((cfgModo.modo_operacion === 'PILOTO_CONTROLADO' || row.visibilidad_campana === 'SOLO_PILOTO') && !tokInvObj) {
            return res.status(403).json({
                success: false,
                code: 'POOL_MODO_PROXIMAMENTE',
                error: 'Acceso habilitado únicamente con invitación válida de piloto.'
            });
        }

        if (!row.snapshot_congelado_at && !['PUBLICADA', 'CUPO_ALCANZADO_ABIERTA', 'PUBLICADA_PREVENTA', 'CUPO_CONFIRMADO_INTEGRANDO_SENAS', 'DESPACHO_GARANTIZADO_AUTORIZADO', 'EN_TRANSITO', 'EN_TRANSITO_ORIGEN', 'CERRADA_PREVENTA_EN_TRANSITO', 'PAUSADA_POR_LAMDA', 'CONFIRMADA_EN_COBRO'].includes(row.estado)) {
            return res.status(404).json({ success: false, error: 'Esta campaña todavía no está publicada.' });
        }

        const [mediaRes, consultas, vidrieraMap] = await Promise.all([
            pool.query(
                `SELECT archivo_uid, categoria, mime_type, duracion_segundos, nombre_original
                 FROM public.pool_archivos
                 WHERE campana_id = $1 AND activo = TRUE
                   AND categoria IN ('FOTO_LOTE','CERTIFICADO_LOTE','VIDEO_PLANTA','VIDEO_PRODUCTO','AUDIO_PRODUCTOR')
                 ORDER BY created_at ASC`,
                [row.id]
            ),
            PoolV2.listarConsultasCampana(pool, row.id, { incluirOcultas: false }),
            PoolOla1.obtenerMediaVidrieraPorProductores(pool, [row.productor_id])
        ]);

        if (tokInvObj) {
            let effectiveBunkerClienteId = tokInvObj.bunker_cliente_id ? Number(tokInvObj.bunker_cliente_id) : null;
            let prospRow = null;
            if (tokInvObj.prospecto_id) {
                const pr = await pool.query(
                    `SELECT id, nombre_fantasia, razon_social, cuit_cuil, condicion_iva,
                            contacto_nombre, telefono_whatsapp, email, direccion, localidad,
                            latitud, longitud, convertido_cliente_id
                     FROM public.bunker_prospectos WHERE id = $1 LIMIT 1`,
                    [Number(tokInvObj.prospecto_id)]
                );
                prospRow = pr.rows[0] || null;
                if (!effectiveBunkerClienteId && prospRow?.convertido_cliente_id) {
                    effectiveBunkerClienteId = Number(prospRow.convertido_cliente_id);
                }
            }

            if (effectiveBunkerClienteId) {
                const cliRes = await pool.query(
                    `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social,
                            cuit_cuil, condicion_iva, domicilio_fiscal, provincia,
                            whatsapp_facturas, email_facturas, email_portal
                     FROM public.bunker_clientes WHERE id = $1 LIMIT 1`,
                    [effectiveBunkerClienteId]
                );
                const cli = cliRes.rows[0] || null;
                if (cli) {
                    const [domRes, contOmni, ordActRes] = await Promise.all([
                        pool.query(
                            `SELECT id, alias, direccion, localidad, provincia, latitud, longitud, es_predeterminado, telefono_contacto
                             FROM public.clientes_domicilios
                             WHERE bunker_cliente_id = $1 AND COALESCE(activo, TRUE) = TRUE
                             ORDER BY es_predeterminado DESC, id ASC`,
                            [cli.id]
                        ),
                        PoolOla1.obtenerContactosOmnicanalCliente(pool, cli.id).catch(() => ({ telefonos: [], emails: [] })),
                        pool.query(
                            `SELECT id, codigo_orden, cantidad_cajas, estado
                             FROM public.pool_ordenes
                             WHERE campana_id = $1 AND bunker_cliente_id = $2
                               AND estado NOT IN ('CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO')
                             ORDER BY id DESC LIMIT 1`,
                            [row.id, cli.id]
                        )
                    ]);

                    let ordenActivaInfo = null;
                    if (ordActRes.rowCount > 0) {
                        const oa = ordActRes.rows[0];
                        const trTok = await crearTokenAcceso(pool, {
                            rol: 'TRACKING_ORDEN',
                            campanaId: row.id,
                            ordenId: oa.id,
                            bunkerClienteId: cli.id,
                            destinatarioLabel: cli.cliente_nombre || cli.razon_social,
                            permisos: ['VER_TRACKING', 'SUBIR_COMPROBANTE'],
                            expiresDays: 90
                        }).catch(() => null);
                        ordenActivaInfo = {
                            id: Number(oa.id),
                            codigo_orden: oa.codigo_orden,
                            cantidad_cajas: Number(oa.cantidad_cajas),
                            estado: oa.estado,
                            tracking_token: trTok?.token || null
                        };
                    }

                    const domPred = domRes.rows[0] || null;
                    const cuitDigits = PoolSvc.limpiarCuit(cli.cuit_cuil || '');
                    const waDefault = (contOmni.telefonos?.[0]?.valor) || tokInvObj.destinatario_contacto || '';
                    const emailDefault = (contOmni.emails?.[0]?.valor) || cli.email_portal || '';

                    invitacionValida = {
                        es_pase_nominal_cliente: true,
                        bunker_cliente_id: Number(cli.id),
                        codigo_bunker_cliente: cli.codigo_bunker_cliente,
                        razon_social: cli.razon_social || cli.cliente_nombre || '',
                        nombre_fantasia: cli.cliente_nombre || cli.razon_social || '',
                        cuit: cuitDigits.length === 11 ? cuitDigits : '',
                        condicion_iva: cli.condicion_iva || 'Responsable Inscripto',
                        contacto_nombre: cli.cliente_nombre || cli.razon_social || '',
                        contacto_whatsapp: waDefault,
                        contacto_email: emailDefault,
                        domicilios: domRes.rows.map(d => ({
                            id: Number(d.id),
                            alias: d.alias || '',
                            direccion: d.direccion || '',
                            localidad: d.localidad || 'La Plata',
                            latitud: d.latitud !== null ? Number(d.latitud) : null,
                            longitud: d.longitud !== null ? Number(d.longitud) : null
                        })),
                        entrega_direccion: domPred?.direccion || cli.domicilio_fiscal || '',
                        entrega_localidad: domPred?.localidad || 'La Plata',
                        entrega_latitud: domPred?.latitud !== null && domPred?.latitud !== undefined ? Number(domPred.latitud) : null,
                        entrega_longitud: domPred?.longitud !== null && domPred?.longitud !== undefined ? Number(domPred.longitud) : null,
                        destinatario_label: tokInvObj.destinatario_label || cli.cliente_nombre || cli.razon_social,
                        destinatario_contacto: waDefault,
                        orden_activa: ordenActivaInfo
                    };

                    await PoolSvc.registrarVistaCampana(pool, {
                        campanaId: row.id,
                        visitorKey: `B2B_${cli.id}`,
                        tipoVisitante: 'CLIENTE_B2B',
                        bunkerClienteId: cli.id,
                        tokenAccesoId: tokInvObj.id,
                        labelVisitante: cli.razon_social || cli.cliente_nombre || 'Cliente B2B'
                    }).catch(() => {});
                }
            }

            if (!invitacionValida) {
                const cuitProsp = PoolSvc.limpiarCuit(prospRow?.cuit_cuil || '');
                invitacionValida = {
                    es_pase_nominal_cliente: false,
                    prospecto_id: prospRow ? Number(prospRow.id) : null,
                    nombre_fantasia: prospRow?.nombre_fantasia || tokInvObj.destinatario_label || '',
                    razon_social: prospRow?.razon_social || '',
                    cuit: cuitProsp.length === 11 ? cuitProsp : '',
                    condicion_iva: prospRow?.condicion_iva || 'Monotributo',
                    contacto_nombre: prospRow?.contacto_nombre || '',
                    contacto_whatsapp: prospRow?.telefono_whatsapp || tokInvObj.destinatario_contacto || '',
                    contacto_email: prospRow?.email || '',
                    entrega_direccion: prospRow?.direccion || '',
                    entrega_localidad: prospRow?.localidad || 'La Plata',
                    entrega_latitud: prospRow?.latitud !== null && prospRow?.latitud !== undefined ? Number(prospRow.latitud) : null,
                    entrega_longitud: prospRow?.longitud !== null && prospRow?.longitud !== undefined ? Number(prospRow.longitud) : null,
                    destinatario_label: tokInvObj.destinatario_label || prospRow?.nombre_fantasia || '',
                    destinatario_contacto: tokInvObj.destinatario_contacto || prospRow?.telefono_whatsapp || ''
                };
                await PoolSvc.registrarVistaCampana(pool, {
                    campanaId: row.id,
                    visitorKey: `INV_${tokInvObj.id}`,
                    tipoVisitante: 'PROSPECTO_INVITADO',
                    prospectoId: tokInvObj.prospecto_id || null,
                    tokenAccesoId: tokInvObj.id,
                    labelVisitante: invitacionValida.destinatario_label || 'Prospecto invitado'
                }).catch(() => {});
            }
        } else {
            const anonKey = `ANON_${crypto.createHash('sha256').update(`${getReqIp(req)}|${req.headers['user-agent'] || ''}`).digest('hex').slice(0, 16)}`;
            await PoolSvc.registrarVistaCampana(pool, {
                campanaId: row.id,
                visitorKey: anonKey,
                tipoVisitante: 'ANONIMO',
                labelVisitante: 'Visita enlace abierto'
            }).catch(() => {});
        }

        const campSan = PoolSvc.sanitizarCampanaParaComprador(row, mediaRes.rows.map(f => ({
            ...f,
            url: `/api/public/pool/media/${f.archivo_uid}`
        })));
        campSan.vidriera_productor = PoolOla1.construirVidrieraPublicaDesdeRow(row, vidrieraMap.get(Number(row.productor_id)) || []);
        campSan.consultas = consultas;

        return res.json({
            success: true,
            data: {
                campana: campSan,
                invitacion: invitacionValida,
                requiere_otp_whatsapp: !invitacionValida
            }
        });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.lookupCuitProspecto = async (req, res) => {
    try {
        const cuit = PoolSvc.limpiarCuit(req.params.cuit);
        if (cuit.length !== 11) {
            return res.status(400).json({ success: false, error: 'Ingresá un CUIT válido de 11 dígitos.' });
        }

        // Resguardo de privacidad: si viene de una campaña y ese CUIT ya tiene reserva activa,
        // NO exponer razón social, WhatsApp, dirección, cantidad de cajas ni token.
        const slug = String(req.query.slug || '').trim();
        if (slug) {
            const dupRes = await pool.query(
                `SELECT o.id
                 FROM public.pool_ordenes o
                 INNER JOIN public.pool_campanas c ON c.id = o.campana_id
                 WHERE c.slug = $1
                   AND o.comprador_cuit = $2
                   AND o.estado NOT IN ('CANCELADA_POR_CLIENTE', 'CANCELADA_POOL_NO_COMPLETADO', 'CANCELADA_FALTA_DE_PAGO')
                 LIMIT 1`,
                [slug, cuit]
            );
            if (dupRes.rowCount > 0) {
                return res.json({
                    success: true,
                    ya_tiene_reserva_activa: true
                });
            }
        }

        const b2bRes = await pool.query(
            `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social, condicion_iva
             FROM public.bunker_clientes
             WHERE regexp_replace(COALESCE(cuit_cuil,''), '[^0-9]', '', 'g') = $1
             LIMIT 1`,
            [cuit]
        );
        if (b2bRes.rowCount > 0) {
            const cli = b2bRes.rows[0];
            return res.json({
                success: true,
                es_cliente_b2b_existente: true,
                cliente_b2b: {
                    codigo: cli.codigo_bunker_cliente,
                    nombre: cli.cliente_nombre,
                    razon_social: cli.razon_social,
                    condicion_iva: cli.condicion_iva
                }
            });
        }

        let arca = null;
        try {
            arca = await consultarPadron(cuit);
        } catch (_) {}

        return res.json({
            success: true,
            es_cliente_b2b_existente: false,
            arca: arca && arca.razonSocial ? {
                razon_social: arca.razonSocial,
                condicion_iva: arca.condicionIva || 'Monotributo',
                domicilio_fiscal: arca.domicilio || ''
            } : null
        });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.geocodificarProspecto = async (req, res) => {
    try {
        const dir = String(req.query.q || '').trim();
        if (dir.length < 4) return res.status(400).json({ success: false, error: 'Dirección muy corta.' });
        const nacional = String(req.query.nacional || '') === '1' || Boolean(req.query.provincia) || Boolean(req.query.localidad);
        const opts = nacional
            ? {
                provincia: req.query.provincia ? String(req.query.provincia).trim() : undefined,
                localidad: req.query.localidad ? String(req.query.localidad).trim() : undefined
            }
            : { partido: 'La Plata' };
        const geo = await geocodificarDireccionArgentina(dir, opts).catch(() => null);
        return res.json({ success: true, data: geo });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.reenviarLinkReservaPorCuit = async (req, res) => {
    try {
        const slug = String(req.params.slug || '').trim();
        const cuit = PoolSvc.limpiarCuit(req.body?.cuit || '');
        if (cuit.length !== 11) {
            return res.status(400).json({ success: false, error: 'Ingresá un CUIT válido de 11 dígitos.' });
        }

        const ordRes = await pool.query(
            `SELECT o.id, o.campana_id, o.prospecto_id, o.codigo_orden, o.cantidad_cajas,
                    o.comprador_nombre_fantasia, o.comprador_razon_social, o.contacto_whatsapp
             FROM public.pool_ordenes o
             INNER JOIN public.pool_campanas c ON c.id = o.campana_id
             WHERE c.slug = $1
               AND o.comprador_cuit = $2
               AND o.estado NOT IN ('CANCELADA_POR_CLIENTE', 'CANCELADA_POOL_NO_COMPLETADO', 'CANCELADA_FALTA_DE_PAGO')
             ORDER BY o.id DESC LIMIT 1`,
            [slug, cuit]
        );
        if (ordRes.rowCount === 0) {
            return res.json({
                success: true,
                enviado: false,
                mensaje: 'No encontramos una reserva activa para ese CUIT en esta compra.'
            });
        }

        const ord = ordRes.rows[0];
        const tok = await crearTokenAcceso(pool, {
            rol: 'TRACKING_ORDEN',
            campanaId: ord.campana_id,
            ordenId: ord.id,
            prospectoId: ord.prospecto_id || null,
            destinatarioLabel: ord.comprador_nombre_fantasia || ord.comprador_razon_social,
            destinatarioContacto: ord.contacto_whatsapp,
            permisos: ['VER_TRACKING', 'SUBIR_COMPROBANTE'],
            expiresDays: 90
        });

        try {
            const factBase = String(process.env.FACTURACION_API_URL || `http://127.0.0.1:${process.env.FACTURACION_PORT || 3004}`).replace(/\/+$/, '');
            await fetch(`${factBase}/facturacion/whatsapp/enviar-mensaje`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    destinatarios: ord.contacto_whatsapp,
                    mensajeTexto: `📦 *Tu enlace privado de seguimiento — Pool Mayorista LAMDA*\nOrden: *${ord.codigo_orden}* (${ord.cantidad_cajas} caja/s)\nConsultá el estado o ajustá tu reserva desde acá:\n👉 ${tok.url_portal}`
                }),
                signal: AbortSignal.timeout(4000)
            }).catch(() => {});
        } catch (_) {}

        await PoolSvc.registrarEventoAuditoria(pool, {
            campanaId: ord.campana_id,
            ordenId: ord.id,
            actorTipo: 'PROSPECTO',
            actorId: ord.prospecto_id || cuit,
            actorNombre: ord.comprador_nombre_fantasia || ord.comprador_razon_social,
            tipoEvento: 'LINK_TRACKING_REENVIADO',
            entidadAfectada: 'ORDEN',
            payload: { metodo: 'SOLICITUD_CUIT_PUBLICA' },
            ipOrigen: getReqIp(req)
        }).catch(() => {});

        const digits = String(ord.contacto_whatsapp || '').replace(/\D/g, '');
        const ultimos4 = digits.length >= 4 ? digits.slice(-4) : '••••';
        return res.json({
            success: true,
            enviado: true,
            whatsapp_enmascarado: `••••${ultimos4}`,
            modo_laboratorio: esModoLaboratorioPool()
        });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.solicitarOtpProspectoHandler = async (req, res) => {
    try {
        const b = req.body || {};
        const cRes = await pool.query(`SELECT id FROM public.pool_campanas WHERE slug = $1 LIMIT 1`, [String(b.slug || '').trim()]);
        if (cRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Campaña no encontrada.' });
        const data = await solicitarOtpProspecto(pool, {
            campanaId: cRes.rows[0].id,
            whatsappRaw: b.whatsapp
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.reservarComoProspecto = async (req, res) => {
    try {
        const b = req.body || {};
        const slug = String(req.params.slug || '').trim();
        const cRes = await pool.query(`SELECT id, codigo, visibilidad_campana FROM public.pool_campanas WHERE slug = $1 LIMIT 1`, [slug]);
        if (cRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Campaña no encontrada.' });
        const campRow = cRes.rows[0];
        const campId = campRow.id;

        const cfgModo = await PoolModo.obtenerConfiguracionModoPool(pool);
        let tokInv = null;
        if (b.inv_token) {
            tokInv = await validarTokenAcceso(pool, b.inv_token, 'PROSPECTO_INVITACION');
            if (tokInv.campana_id && Number(tokInv.campana_id) !== Number(campId)) {
                return res.status(403).json({ success: false, error: 'Invitación no corresponde a esta campaña.' });
            }
        }

        if ((cfgModo.modo_operacion === 'PILOTO_CONTROLADO' || campRow.visibilidad_campana === 'SOLO_PILOTO') && !tokInv) {
            return res.status(403).json({
                success: false,
                code: 'POOL_MODO_PROXIMAMENTE',
                error: 'Esta campaña piloto requiere una invitación válida.'
            });
        }

        if (!tokInv) {
            await verificarOtpProspecto(pool, {
                campanaId: campId,
                whatsappRaw: b.contacto_whatsapp,
                otpCode: b.otp_code
            });
        }

        // Resolución determinista de identidad (cero huérfanos para clientes históricos)
        let resolvedBunkerClienteId = tokInv?.bunker_cliente_id ? Number(tokInv.bunker_cliente_id) : null;
        const resolvedProspectoId = tokInv?.prospecto_id ? Number(tokInv.prospecto_id) : null;
        const cuitBodyClean = PoolSvc.limpiarCuit(b.comprador_cuit || '');

        if (!resolvedBunkerClienteId && resolvedProspectoId) {
            const pRes = await pool.query(
                `SELECT convertido_cliente_id FROM public.bunker_prospectos WHERE id = $1 LIMIT 1`,
                [resolvedProspectoId]
            );
            if (pRes.rows[0]?.convertido_cliente_id) {
                resolvedBunkerClienteId = Number(pRes.rows[0].convertido_cliente_id);
            }
        }

        // Reconciliación silenciosa por CUIT si el comercio ya existe en bunker_clientes
        let origenPiloto = tokInv?.bunker_cliente_id ? 'PASE_NOMINAL_POOL' : 'AUTO_CUIT_POOL';
        if (!resolvedBunkerClienteId && cuitBodyClean.length === 11) {
            const cliCuitRes = await pool.query(
                `SELECT id FROM public.bunker_clientes
                 WHERE UPPER(COALESCE(codigo_bunker_cliente, '')) NOT LIKE 'CB-NODO-%'
                   AND regexp_replace(COALESCE(cuit_cuil, ''), '[^0-9]', '', 'g') = $1
                 LIMIT 1`,
                [cuitBodyClean]
            );
            if (cliCuitRes.rowCount > 0) {
                resolvedBunkerClienteId = Number(cliCuitRes.rows[0].id);
                origenPiloto = 'AUTO_CUIT_POOL';
                if (resolvedProspectoId) {
                    await pool.query(
                        `UPDATE public.bunker_prospectos
                         SET estado = 'CONVERTIDO', convertido_cliente_id = $1, convertido_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
                         WHERE id = $2 AND convertido_cliente_id IS NULL`,
                        [resolvedBunkerClienteId, resolvedProspectoId]
                    ).catch(() => {});
                }
            }
        }

        let resultado;
        if (resolvedBunkerClienteId) {
            const cliRes = await pool.query(
                `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social,
                        cuit_cuil, condicion_iva, domicilio_fiscal, email_portal
                 FROM public.bunker_clientes WHERE id = $1 LIMIT 1`,
                [resolvedBunkerClienteId]
            );
            const cli = cliRes.rows[0];
            if (!cli) {
                return res.status(404).json({ success: false, error: 'Ficha de cliente Búnker vinculada no encontrada.' });
            }

            // Completar CUIT o razón social si la ficha histórica los tenía vacíos
            const cuitCli = PoolSvc.limpiarCuit(cli.cuit_cuil || '');
            const cuitFinal = cuitBodyClean.length === 11 ? cuitBodyClean : cuitCli;
            if (cuitCli.length !== 11 && cuitBodyClean.length === 11) {
                await pool.query(
                    `UPDATE public.bunker_clientes
                     SET cuit_cuil = $2,
                         razon_social = COALESCE(NULLIF(TRIM(COALESCE(razon_social,'')), ''), $3)
                     WHERE id = $1`,
                    [cli.id, cuitBodyClean, String(b.comprador_razon_social || cli.cliente_nombre || '').trim() || null]
                ).catch(() => {});
            }

            const [domRes, contOmni] = await Promise.all([
                pool.query(
                    `SELECT id, direccion, localidad, latitud, longitud
                     FROM public.clientes_domicilios
                     WHERE bunker_cliente_id = $1 AND COALESCE(activo, TRUE) = TRUE
                     ORDER BY es_predeterminado DESC, id ASC`,
                    [cli.id]
                ),
                PoolOla1.obtenerContactosOmnicanalCliente(pool, cli.id).catch(() => ({ telefonos: [], emails: [] }))
            ]);
            const domSel = (b.domicilio_id ? domRes.rows.find(d => Number(d.id) === Number(b.domicilio_id)) : null) || domRes.rows[0] || null;
            const waFinal = String(b.contacto_whatsapp || contOmni.telefonos?.[0]?.valor || tokInv?.destinatario_contacto || '2210000000').trim();
            const dirFinal = String(b.entrega_direccion || domSel?.direccion || cli.domicilio_fiscal || '').trim();
            const locFinal = String(b.entrega_localidad || domSel?.localidad || 'La Plata').trim();

            resultado = await PoolSvc.crearReservaOrden(pool, {
                campanaSlugOrId: campId,
                tipoComprador: 'CLIENTE_B2B',
                bunkerClienteId: cli.id,
                prospectoId: null,
                domicilioId: domSel?.id || (b.domicilio_id ? Number(b.domicilio_id) : null),
                compradorRazonSocial: b.comprador_razon_social || cli.razon_social || cli.cliente_nombre,
                compradorNombreFantasia: b.comprador_nombre_fantasia || cli.cliente_nombre || cli.razon_social,
                compradorCuit: cuitFinal,
                compradorCondicionIva: b.comprador_condicion_iva || cli.condicion_iva || 'Responsable Inscripto',
                contactoNombre: b.contacto_nombre || cli.cliente_nombre || cli.razon_social,
                contactoWhatsapp: waFinal,
                contactoEmail: b.contacto_email || contOmni.emails?.[0]?.valor || cli.email_portal || '',
                entregaDireccion: dirFinal,
                entregaLocalidad: locFinal,
                entregaLatitud: b.entrega_latitud ?? domSel?.latitud ?? null,
                entregaLongitud: b.entrega_longitud ?? domSel?.longitud ?? null,
                entregaHorarioNotas: b.entrega_horario_notas || '',
                cantidadCajas: b.cantidad_cajas,
                modalidadPago: b.modalidad_pago || 'PAGO_ANTICIPADO_TOTAL',
                visitorKey: `B2B_${cli.id}`,
                actorIp: getReqIp(req),
                actorUserAgent: req.headers['user-agent']
            });

            // Auto-habilitar en pool_clientes_piloto para acceso futuro desde Portal B2B
            await PoolModo.toggleClientePilotoPool(pool, {
                bunkerClienteId: cli.id,
                habilitado: true,
                origen: origenPiloto,
                nota: `Auto-habilitado desde reserva ${campRow.codigo}`,
                usuarioNombre: origenPiloto === 'PASE_NOMINAL_POOL' ? 'Pase Nominal Pool' : 'Auto-cruce CUIT Pool'
            }).catch(() => {});
        } else {
            resultado = await PoolSvc.crearReservaOrden(pool, {
                campanaSlugOrId: campId,
                tipoComprador: 'PROSPECTO',
                bunkerClienteId: null,
                prospectoId: resolvedProspectoId,
                compradorRazonSocial: b.comprador_razon_social,
                compradorNombreFantasia: b.comprador_nombre_fantasia || b.comprador_razon_social,
                compradorCuit: b.comprador_cuit,
                compradorCondicionIva: b.comprador_condicion_iva || 'Monotributo',
                contactoNombre: b.contacto_nombre,
                contactoWhatsapp: b.contacto_whatsapp,
                contactoEmail: b.contacto_email || '',
                entregaDireccion: b.entrega_direccion,
                entregaLocalidad: b.entrega_localidad || 'La Plata',
                entregaLatitud: b.entrega_latitud ?? null,
                entregaLongitud: b.entrega_longitud ?? null,
                entregaHorarioNotas: b.entrega_horario_notas || '',
                cantidadCajas: b.cantidad_cajas,
                modalidadPago: b.modalidad_pago || 'PAGO_ANTICIPADO_TOTAL',
                visitorKey: tokInv ? `INV_${tokInv.id}` : null,
                actorIp: getReqIp(req),
                actorUserAgent: req.headers['user-agent']
            });
        }

        // Enviar link de tracking personal por WhatsApp (:3004, simulado en Lab)
        try {
            const factBase = String(process.env.FACTURACION_API_URL || `http://127.0.0.1:${process.env.FACTURACION_PORT || 3004}`).replace(/\/+$/, '');
            await fetch(`${factBase}/facturacion/whatsapp/enviar-mensaje`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    destinatarios: resultado.orden.contacto_whatsapp,
                    mensajeTexto: `✅ *Reserva registrada en Pool Mayorista LAMDA*\nOrden: *${resultado.orden.codigo_orden}* (${resultado.orden.cantidad_cajas} cajas)\nSeguí el estado en tiempo real y subí tu comprobante cuando se confirme el pool desde:\n👉 ${resultado.tracking.url_portal}`
                }),
                signal: AbortSignal.timeout(4000)
            }).catch(() => {});
        } catch (_) {}

        return res.status(201).json({
            success: true,
            data: {
                orden: resultado.orden,
                campana_estado: resultado.campana_estado,
                cajas_reservadas_activas: resultado.cajas_reservadas_activas,
                tracking_token: resultado.tracking.token,
                tracking_url: resultado.tracking.url_portal
            }
        });
    } catch (err) {
        if (err && err.code === 'RESERVA_EXISTENTE') {
            return res.status(409).json({
                success: false,
                ok: false,
                code: 'RESERVA_EXISTENTE',
                error: 'Este CUIT ya registra una reserva activa en esta compra. Podés solicitar el reenvío de tu enlace privado al WhatsApp registrado.'
            });
        }
        return handleError(res, err);
    }
};

// ---------------------------------------------------------------------------
// 5. TRACKING PÚBLICO 7 ETAPAS Y MEDIA PROTEGIDA
// ---------------------------------------------------------------------------

exports.obtenerTrackingPublico = async (req, res) => {
    try {
        const tok = await validarTokenAcceso(pool, req.params.token, 'TRACKING_ORDEN');
        const data = await PoolSvc.obtenerTrackingOrdenPorId(pool, tok.orden_id);
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.modificarReservaTracking = async (req, res) => {
    try {
        const tok = await validarTokenAcceso(pool, req.params.token, 'TRACKING_ORDEN');
        const b = req.body || {};
        const data = await PoolSvc.modificarReservaOrden(pool, tok.orden_id, {
            cantidadCajas: b.cantidad_cajas,
            entregaDireccion: b.entrega_direccion,
            entregaLocalidad: b.entrega_localidad,
            actorTipo: 'PROSPECTO',
            actorNombre: tok.destinatario_label || 'Comprador'
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.cancelarReservaTracking = async (req, res) => {
    try {
        const tok = await validarTokenAcceso(pool, req.params.token, 'TRACKING_ORDEN');
        const data = await PoolSvc.cancelarOrdenPorCliente(pool, tok.orden_id, {
            actorTipo: 'PROSPECTO',
            actorNombre: tok.destinatario_label || 'Comprador'
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.subirComprobanteTracking = [
    middlewareUpload,
    async (req, res) => {
        try {
            const tok = await validarTokenAcceso(pool, req.params.token, 'TRACKING_ORDEN');
            const ordRes = await pool.query(`SELECT id, campana_id, comprador_razon_social FROM public.pool_ordenes WHERE id = $1 LIMIT 1`, [tok.orden_id]);
            if (ordRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Orden no encontrada.' });
            const ord = ordRes.rows[0];

            const arch = await guardarArchivoPool({
                db: pool,
                file: req.file,
                categoria: 'COMPROBANTE_PAGO',
                campanaId: ord.campana_id,
                ordenId: ord.id,
                actorTipo: 'PROSPECTO',
                actorLabel: ord.comprador_razon_social
            });

            const hExist = await pool.query(`SELECT id FROM public.pool_orden_pagos WHERE orden_id = $1 LIMIT 1`, [ord.id]);
            const updated = hExist.rowCount > 0
                ? await PoolV2.registrarComprobanteHitoPago(pool, {
                    ordenId: ord.id,
                    hitoId: req.body?.hito_id ? Number(req.body.hito_id) : null,
                    archivoId: arch.id,
                    referencia: req.body?.referencia || '',
                    actorTipo: 'PROSPECTO',
                    actorNombre: ord.comprador_razon_social
                })
                : await PoolSvc.registrarComprobantePagoOrden(pool, ord.id, {
                    archivoId: arch.id,
                    referencia: req.body?.referencia || '',
                    actorTipo: 'PROSPECTO',
                    actorNombre: ord.comprador_razon_social
                });

            return res.json({ success: true, data: updated, archivo_url: arch.url_publica });
        } catch (err) {
            return handleError(res, err);
        } finally {
            await limpiarTemporal(req.file);
        }
    }
];

exports.servirMediaPoolProtegida = async (req, res) => {
    try {
        const found = await obtenerArchivoPoolPorUid(pool, req.params.archivoUid);
        if (!found) return res.status(404).json({ success: false, error: 'Archivo no encontrado.' });
        const { row, absPath } = found;

        if (!fs.existsSync(absPath)) {
            return res.status(404).json({ success: false, error: 'Archivo físico no disponible.' });
        }

        // Fotos/certificados de lote son visibles para compradores
        let autorizado = CATEGORIAS_PUBLICAS_LOTE.has(row.categoria);

        // Operador interno LAMDA (cookie/Bearer o modo laboratorio local)
        if (!autorizado) {
            const adminUser = verificarTokenOExtraerUsuario(req);
            if (adminUser || esModoLaboratorioPool()) {
                autorizado = true;
            }
        }

        // Token multi-actor (Productor, Transporte, Tracking)
        if (!autorizado) {
            const rawTok = String(req.headers['x-pool-token'] || req.query.token || '').trim();
            if (rawTok) {
                try {
                    const tok = await validarTokenAcceso(pool, rawTok, null, { touch: false });
                    if (tok.rol === 'PRODUCTOR_CAMPANA' && Number(tok.campana_id) === Number(row.campana_id)) autorizado = true;
                    if (tok.rol === 'PRODUCTOR_PORTAL' && tok.productor_id && row.campana_id) {
                        const pCheck = await pool.query(`SELECT 1 FROM public.pool_campanas WHERE id = $1 AND productor_id = $2 LIMIT 1`, [row.campana_id, tok.productor_id]);
                        if (pCheck.rowCount > 0) autorizado = true;
                    }
                    if (tok.rol === 'TRANSPORTE_COTIZACION' && Number(tok.campana_id) === Number(row.campana_id)) autorizado = true;
                    if (tok.rol === 'TRACKING_ORDEN' && row.orden_id && Number(tok.orden_id) === Number(row.orden_id)) autorizado = true;
                } catch (_) {}
            }
        }

        // Cliente B2B autenticado viendo su propio comprobante
        if (!autorizado && req.headers.authorization && row.orden_id) {
            try {
                const { cliente } = await autenticarClienteB2BDesdeRequest(pool, req);
                const ordCheck = await pool.query(`SELECT bunker_cliente_id FROM public.pool_ordenes WHERE id = $1 LIMIT 1`, [row.orden_id]);
                if (Number(ordCheck.rows[0]?.bunker_cliente_id) === Number(cliente.id)) autorizado = true;
            } catch (_) {}
        }

        if (!autorizado) {
            return res.status(401).json({ success: false, error: 'No autorizado para acceder a este documento.' });
        }

        const stat = await fs.promises.stat(absPath);
        const fileSize = stat.size;
        const range = req.headers.range;
        res.setHeader('Content-Type', row.mime_type);
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', CATEGORIAS_PUBLICAS_LOTE.has(row.categoria) ? 'public, max-age=3600' : 'private, no-store');
        if (['PAQUETE_CONTABLE_XLSX', 'FACTURAS_LOTE_ZIP', 'EXTRACTO_BANCARIO_PRODUCTOR'].includes(row.categoria)) {
            const safeName = String(row.nombre_original || row.archivo_uid).replace(/[^a-zA-Z0-9._-]/g, '_');
            res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        }

        if (range) {
            const parts = String(range).replace(/bytes=/i, '').split('-');
            const start = Math.max(0, parseInt(parts[0], 10) || 0);
            const end = parts[1] ? Math.min(fileSize - 1, parseInt(parts[1], 10)) : Math.min(fileSize - 1, start + 1024 * 1024 - 1);
            if (start >= fileSize || end < start) {
                res.status(416).setHeader('Content-Range', `bytes */${fileSize}`);
                return res.end();
            }
            const chunkSize = end - start + 1;
            res.writeHead(206, {
                'Content-Range': `bytes ${start}-${end}/${fileSize}`,
                'Content-Length': chunkSize,
                'Content-Type': row.mime_type
            });
            return fs.createReadStream(absPath, { start, end }).pipe(res);
        }

        res.setHeader('Content-Length', fileSize);
        return res.sendFile(absPath);
    } catch (err) {
        return handleError(res, err);
    }
};

exports.listarConsultasCampanaPublico = async (req, res) => {
    try {
        const cRes = await pool.query(`SELECT id FROM public.pool_campanas WHERE slug = $1 LIMIT 1`, [String(req.params.slug || '').trim()]);
        if (cRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Publicación no encontrada.' });
        const data = await PoolV2.listarConsultasCampana(pool, cRes.rows[0].id, { incluirOcultas: false });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.crearConsultaB2B = async (req, res) => {
    try {
        const { cliente } = await autenticarClienteB2BDesdeRequest(pool, req);
        const cRes = await pool.query(`SELECT id FROM public.pool_campanas WHERE slug = $1 LIMIT 1`, [String(req.params.slug || '').trim()]);
        if (cRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Publicación no encontrada.' });
        const data = await PoolV2.crearConsultaPublica(pool, {
            campanaId: cRes.rows[0].id,
            autorTipo: 'CLIENTE_B2B',
            bunkerClienteId: cliente.id,
            autorAlias: req.body?.alias_publico || 'Comercio B2B verificado · La Plata',
            preguntaTexto: req.body?.pregunta_texto || ''
        });
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.crearConsultaProspectoPublico = async (req, res) => {
    try {
        const b = req.body || {};
        const cRes = await pool.query(`SELECT id FROM public.pool_campanas WHERE slug = $1 LIMIT 1`, [String(req.params.slug || '').trim()]);
        if (cRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Publicación no encontrada.' });
        let prospectoId = null;
        if (b.inv_token) {
            try {
                const tok = await validarTokenAcceso(pool, b.inv_token, 'PROSPECTO_INVITACION', { touch: false });
                if (Number(tok.campana_id) === Number(cRes.rows[0].id)) prospectoId = tok.prospecto_id || null;
            } catch (_) {}
        }
        const data = await PoolV2.crearConsultaPublica(pool, {
            campanaId: cRes.rows[0].id,
            autorTipo: 'PROSPECTO',
            prospectoId,
            autorAlias: b.alias_publico || 'Comercio interesado · La Plata',
            preguntaTexto: b.pregunta_texto || ''
        });
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

// ---------------------------------------------------------------------------
// 6. MODO OPERACIÓN ("PROXIMAMENTE" | "ACTIVO") Y TERMÓMETRO DE INTERÉS B2B
// ---------------------------------------------------------------------------

exports.middlewareBloqueoModoProximamente = async (req, res, next) => {
    try {
        const p = String(req.path || req.url || '').split('?')[0].toLowerCase();
        // Media pública (fotos/videos/certificados de lote y vidriera) nunca se bloquea acá (el controller verifica permisos privados)
        if (p.startsWith('/media/')) {
            return next();
        }

        const cfg = await PoolModo.obtenerConfiguracionModoPool(pool);
        if (cfg.modo_operacion === 'ACTIVO') {
            return next();
        }

        if (cfg.modo_operacion === 'PROXIMAMENTE') {
            return res.status(403).json({
                success: false,
                ok: false,
                code: 'POOL_MODO_PROXIMAMENTE',
                modo_operacion: cfg.modo_operacion,
                error: 'Pool Mayorista se encuentra actualmente en modo Próximamente.'
            });
        }

        // PILOTO_CONTROLADO (3 Anillos):
        // - Anillo 1: Productor, Transporte y Tracking (protegidos por token criptográfico) siempre habilitados
        if (p.startsWith('/productor/') || p.startsWith('/transporte/') || p.startsWith('/tracking/')) {
            return next();
        }
        // - Prospectos / invitaciones y lookup: permitidos (el handler valida que no sea ENSAYO_PRIVADO y exige ?inv=)
        if (p.startsWith('/campana/') || p.startsWith('/prospecto/')) {
            return next();
        }
        // - Clientes B2B: solo pasan si están en la lista blanca pool_clientes_piloto
        if (p.startsWith('/b2b/')) {
            try {
                const { cliente } = await autenticarClienteB2BDesdeRequest(pool, req);
                const esPiloto = await PoolModo.esClientePilotoHabilitado(pool, cliente.id);
                if (esPiloto) return next();
            } catch (_) {}
            return res.status(403).json({
                success: false,
                ok: false,
                code: 'POOL_MODO_PROXIMAMENTE',
                modo_operacion: 'PILOTO_CONTROLADO',
                error: 'Pool Mayorista se encuentra en piloto cerrado para comercios habilitados.'
            });
        }

        return next();
    } catch (err) {
        return handleError(res, err);
    }
};

exports.obtenerEstadoModuloB2B = async (req, res) => {
    try {
        const { user, cliente } = await autenticarClienteB2BDesdeRequest(pool, req);
        const acceso = await PoolModo.resolverAccesoModuloParaClienteB2B(pool, cliente.id);
        const registrarVisita = req.query.registrar_visita === '1' || req.query.registrar_visita === 'true';

        const miInteres = registrarVisita
            ? await PoolModo.registrarVisitaInteresCliente(pool, {
                cliente,
                user,
                userAgent: req.headers['user-agent'] || ''
            })
            : await PoolModo.obtenerInteresCliente(pool, cliente.id);

        return res.json({
            success: true,
            data: {
                modo_operacion: acceso.modo_efectivo_cliente,
                modo_sistema_real: acceso.modo_sistema_real,
                es_proximamente: acceso.es_proximamente,
                es_piloto_controlado: acceso.es_piloto_controlado,
                es_cliente_piloto: acceso.es_cliente_piloto,
                es_laboratorio: acceso.configuracion.es_laboratorio,
                cliente: {
                    id: Number(cliente.id),
                    codigo_bunker_cliente: cliente.codigo_bunker_cliente,
                    razon_social: cliente.razon_social || cliente.cliente_nombre
                },
                mi_interes: miInteres
            }
        });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.registrarInteresB2B = async (req, res) => {
    try {
        const { user, cliente } = await autenticarClienteB2BDesdeRequest(pool, req);
        const body = req.body || {};

        // Dispatch Cloud-Safe para crear consulta B2B (usa POST /api/public/pool/b2b/interes ya permitido en lamdaCloudAuthGuard.js)
        if (String(body.accion || '').toUpperCase() === 'CREAR_CONSULTA') {
            const acceso = await PoolModo.resolverAccesoModuloParaClienteB2B(pool, cliente.id);
            if (acceso.modo_efectivo_cliente !== 'ACTIVO') {
                return res.status(403).json({ success: false, code: 'POOL_MODO_PROXIMAMENTE', error: 'Pool Mayorista no está habilitado para tu cuenta todavía.' });
            }
            const cRes = await pool.query(`SELECT id, visibilidad_campana FROM public.pool_campanas WHERE slug = $1 LIMIT 1`, [String(body.slug || '').trim()]);
            if (cRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Publicación no encontrada.' });
            if (cRes.rows[0].visibilidad_campana === 'ENSAYO_PRIVADO') {
                return res.status(403).json({ success: false, error: 'Publicación en ensayo privado.' });
            }
            const data = await PoolV2.crearConsultaPublica(pool, {
                campanaId: cRes.rows[0].id,
                autorTipo: 'CLIENTE_B2B',
                bunkerClienteId: cliente.id,
                autorAlias: body.alias_publico || 'Comercio B2B verificado · La Plata',
                preguntaTexto: body.pregunta_texto || ''
            });
            return res.status(201).json({ success: true, data });
        }

        const voto = body.voto || 'INTERESADO';
        const tieneComentario = Object.prototype.hasOwnProperty.call(body, 'comentario');
        const miInteres = await PoolModo.registrarVotoInteresCliente(pool, {
            cliente,
            user,
            voto,
            comentario: tieneComentario ? body.comentario : undefined,
            userAgent: req.headers['user-agent'] || ''
        });
        const acceso = await PoolModo.resolverAccesoModuloParaClienteB2B(pool, cliente.id);
        return res.json({
            success: true,
            data: {
                modo_operacion: acceso.modo_efectivo_cliente,
                modo_sistema_real: acceso.modo_sistema_real,
                es_proximamente: acceso.es_proximamente,
                es_cliente_piloto: acceso.es_cliente_piloto,
                mi_interes: miInteres
            }
        });
    } catch (err) {
        return handleError(res, err);
    }
};
