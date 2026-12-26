'use strict';

/**
 * Servicio Ola 2 Logística:
 * - Compulsa / Pool de Cotizaciones Multi-Transporte (Directo vs Tramo 1 + Tramo 2).
 * - Índice Objetivo de Confiabilidad del Transporte (suavizado Bayesiano sobre QC y ETA).
 * - Desacoplamiento estructural (campana_id NULLABLE) preparado para futuros envíos
 *   de Stock Pulmón / Consignación en Depósito LAMDA La Plata.
 */

const crypto = require('crypto');
const { ejecutarTransaccion } = require('../config/database');
const { crearTokenAcceso } = require('./poolAuthService');
const PoolOla1 = require('./poolOla1Service');

const PROPOSITOS_TRASLADO = new Set([
    'LOTE_POOL_VENTA',
    'ENVIO_GUARDA_CONSIGNACION',
    'REPOSICION_PULMON_LAMDA'
]);

const MODOS_CONTRATACION = new Set([
    'ASUME_PRODUCTOR_PUESTO_LAMDA',
    'CONTRATA_PRODUCTOR_CON_COMPULSA',
    'CONTRATA_LAMDA_INTEGRAL',
    'MIXTO_POR_TRAMOS'
]);

const ESQUEMAS_RUTA = new Set([
    'SOLO_DIRECTO',
    'MULTI_TRAMO_CABECERA',
    'DIRECTO_O_COMBINADO'
]);

const MODALIDADES_ORIGEN = new Set([
    'RETIRO_EN_PLANTA',
    'ENTREGA_EN_RECEPTORIA_ORIGEN'
]);

const MODALIDADES_DESTINO = new Set([
    'PUERTA_DEPOSITO_LAMDA_LP',
    'DESCARGA_CABECERA_INTERMEDIA'
]);

const TRAMOS_COTIZADOS = new Set([
    'RUTA_COMPLETA',
    'TRAMO_1_ORIGEN_CABECERA',
    'TRAMO_2_CABECERA_DESTINO'
]);

const SEGURO_MODOS = new Set([
    'INCLUIDO_EN_TARIFA',
    'ADICIONAL_VALOR_DECLARADO',
    'SIN_SEGURO'
]);

const CONTRATANTES = new Set([
    'PRODUCTOR',
    'LAMDA_CON_RECUPERO',
    'LAMDA_SERVICIO_PROPIO'
]);

const FACTURA_A = new Set([
    'PRODUCTOR',
    'LAMDA',
    'SIN_FACTURA_FLOTA_PROPIA'
]);

const ALICUOTAS_IVA = [0, 10.5, 21];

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

function normEnum(val, set, fallback) {
    const clean = String(val || '').trim().toUpperCase();
    return set.has(clean) ? clean : fallback;
}

function normAlicuotaIva(val, fallback = 21) {
    const n = Number(val);
    return ALICUOTAS_IVA.includes(n) ? n : fallback;
}

async function registrarEventoCompulsa(db, {
    campanaId = null,
    compulsaId = null,
    actorTipo = 'LAMDA_ADMIN',
    actorId = null,
    actorNombre = 'Operador LAMDA',
    tipoEvento,
    entidadAfectada = 'COMPULSA_FLETE',
    estadoAnterior = null,
    estadoNuevo = null,
    payload = {}
}) {
    await db.query(
        `INSERT INTO public.pool_eventos_auditoria (
            campana_id, compulsa_id, actor_tipo, actor_id, actor_nombre,
            tipo_evento, entidad_afectada, estado_anterior, estado_nuevo,
            visible_cliente, payload
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,FALSE,$10::jsonb)`,
        [
            campanaId ? Number(campanaId) : null,
            compulsaId ? Number(compulsaId) : null,
            String(actorTipo || 'SISTEMA'),
            actorId !== null && actorId !== undefined ? String(actorId) : null,
            String(actorNombre || 'Sistema').slice(0, 140),
            String(tipoEvento),
            String(entidadAfectada),
            estadoAnterior ? String(estadoAnterior) : null,
            estadoNuevo ? String(estadoNuevo) : null,
            JSON.stringify(payload && typeof payload === 'object' ? payload : {})
        ]
    );
}

/**
 * Índice Objetivo de Confiabilidad del Transporte (0..100).
 * Combina calificación operativa base (prior Bayesiano peso 2 viajes) con historial real
 * de puntualidad ETA (45%) e integridad QC sin averías (55%) en pool_envios_troncales.
 */
async function calcularConfiabilidadTransportistasMap(db, transportistaIds = null) {
    const params = [];
    let whereSql = '';
    if (Array.isArray(transportistaIds) && transportistaIds.length > 0) {
        const ids = [...new Set(transportistaIds.map(x => Number(x)).filter(x => Number.isInteger(x) && x > 0))];
        if (ids.length === 0) return new Map();
        params.push(ids);
        whereSql = `WHERE t.id = ANY($1::bigint[])`;
    }

    const res = await db.query(
        `SELECT
            t.id,
            t.nombre_comercial,
            COALESCE(t.calificacion_base_operativa, 4.50) AS calificacion_base_operativa,
            COUNT(et.id) FILTER (WHERE et.estado IN ('ARRIBADO_DEPOSITO', 'CONTROLADO_OK', 'CONTROLADO_CON_NOVEDADES'))::int AS viajes_completados,
            COUNT(et.id) FILTER (WHERE et.fecha_arribo_deposito IS NOT NULL)::int AS viajes_con_arribo,
            COUNT(et.id) FILTER (
                WHERE et.fecha_arribo_deposito IS NOT NULL
                  AND (et.fecha_eta_deposito IS NULL OR et.fecha_arribo_deposito <= et.fecha_eta_deposito + INTERVAL '18 hours')
            )::int AS viajes_a_tiempo,
            COALESCE(SUM(COALESCE(NULLIF(et.cajas_recibidas_deposito, 0), et.cajas_ok + et.cajas_cuarentena)), 0)::int AS cajas_recibidas_tot,
            COALESCE(SUM(et.cajas_ok), 0)::int AS cajas_ok_tot
         FROM public.pool_transportistas t
         LEFT JOIN public.pool_envios_troncales et ON et.transportista_id = t.id
         ${whereSql}
         GROUP BY t.id, t.nombre_comercial, t.calificacion_base_operativa`,
        params
    );

    const map = new Map();
    for (const r of res.rows) {
        const base5 = Math.max(1, Math.min(5, Number(r.calificacion_base_operativa || 4.5)));
        const prior100 = (base5 / 5) * 100;
        const viajesComp = Number(r.viajes_completados || 0);
        const viajesArr = Number(r.viajes_con_arribo || 0);
        const viajesOk = Number(r.viajes_a_tiempo || 0);
        const cajasRec = Number(r.cajas_recibidas_tot || 0);
        const cajasOk = Number(r.cajas_ok_tot || 0);

        const pctPuntualidad = viajesArr > 0 ? Math.round((viajesOk / viajesArr) * 1000) / 10 : null;
        const pctIntegridad = cajasRec > 0 ? Math.round((cajasOk / cajasRec) * 1000) / 10 : null;

        let scoreReal = null;
        if (pctPuntualidad !== null && pctIntegridad !== null) {
            scoreReal = (0.55 * pctIntegridad) + (0.45 * pctPuntualidad);
        } else if (pctIntegridad !== null) {
            scoreReal = pctIntegridad;
        } else if (pctPuntualidad !== null) {
            scoreReal = pctPuntualidad;
        }

        const pesoPrior = 2;
        const score100 = scoreReal === null
            ? Math.round(prior100)
            : Math.round(((prior100 * pesoPrior) + (scoreReal * Math.max(viajesComp, 1))) / (pesoPrior + Math.max(viajesComp, 1)));
        const estrellas5 = Math.round(((score100 / 100) * 5) * 10) / 10;

        let badgeTexto = `⭐ ${score100}/100`;
        if (viajesComp > 0 && pctIntegridad !== null) {
            badgeTexto = `⭐ ${score100}/100 · ${viajesComp}v · ${Math.round(pctIntegridad)}% QC`;
        } else {
            badgeTexto = `⭐ ${score100}/100 · Ref. base`;
        }

        map.set(Number(r.id), {
            score_100: score100,
            estrellas_5: estrellas5,
            viajes_completados: viajesComp,
            pct_puntualidad: pctPuntualidad,
            pct_integridad_qc: pctIntegridad,
            cajas_recibidas_tot: cajasRec,
            cajas_ok_tot: cajasOk,
            calificacion_base_operativa: base5,
            badge_texto: badgeTexto
        });
    }
    return map;
}

function construirAlertasCotizacion(cot) {
    const alertas = [];
    if (cot.modalidad_origen === 'ENTREGA_EN_RECEPTORIA_ORIGEN') {
        alertas.push({
            nivel: 'warn',
            texto: `Entregar en receptoría origen${cot.receptoria_origen_direccion ? ` (${cot.receptoria_origen_direccion})` : ''}`
        });
    }
    if (cot.modalidad_destino === 'DESCARGA_CABECERA_INTERMEDIA') {
        alertas.push({
            nivel: 'warn',
            texto: `Descarga en cabecera (${cot.cabecera_intermedia_texto || 'CABA'}) — requiere Tramo 2`
        });
    }
    if (cot.seguro_modo === 'SIN_SEGURO') {
        alertas.push({
            nivel: 'danger',
            texto: 'Sin seguro de carga incluido'
        });
    } else if (cot.seguro_modo === 'ADICIONAL_VALOR_DECLARADO' && Number(cot.seguro_monto_neto || 0) > 0) {
        alertas.push({
            nivel: 'info',
            texto: `Seguro adicional incluido en neto (+$${Number(cot.seguro_monto_neto).toLocaleString('es-AR')})`
        });
    }
    if (cot.cumple_ventana_retiro === false && cot.fecha_retiro_comprometida) {
        alertas.push({
            nivel: 'warn',
            texto: `Retira el ${String(cot.fecha_retiro_comprometida).slice(0, 10)} (fuera de ventana solicitada)`
        });
    }
    return alertas;
}

function calcularCostosCotizacion({ tarifaBaseNeta, seguroModo, seguroPorcentaje, seguroMontoNeto, valorDeclarado, alicuotaIva }) {
    const base = round2(Math.max(0, Number(tarifaBaseNeta || 0)));
    const modoSeg = normEnum(seguroModo, SEGURO_MODOS, 'INCLUIDO_EN_TARIFA');
    let segPct = Math.max(0, Number(seguroPorcentaje || 0));
    let segNeto = 0;

    if (modoSeg === 'ADICIONAL_VALOR_DECLARADO') {
        const inputMonto = seguroMontoNeto !== undefined && seguroMontoNeto !== null && seguroMontoNeto !== ''
            ? Number(seguroMontoNeto)
            : NaN;
        if (Number.isFinite(inputMonto) && inputMonto > 0) {
            segNeto = round2(inputMonto);
            if (Number(valorDeclarado || 0) > 0 && segPct === 0) {
                segPct = Math.round(((segNeto / Number(valorDeclarado)) * 100) * 1000) / 1000;
            }
        } else if (segPct > 0 && Number(valorDeclarado || 0) > 0) {
            segNeto = round2(Number(valorDeclarado) * (segPct / 100));
        }
    } else {
        segPct = 0;
        segNeto = 0;
    }

    const iva = normAlicuotaIva(alicuotaIva, 21);
    const netoTotal = round2(base + segNeto);
    const ivaMonto = round2(netoTotal * (iva / 100));
    const totalFinal = round2(netoTotal + ivaMonto);

    return {
        tarifa_base_neta: base,
        seguro_modo: modoSeg,
        seguro_porcentaje: segPct,
        seguro_monto_neto: segNeto,
        alicuota_iva: iva,
        monto_neto: netoTotal,
        iva_monto: ivaMonto,
        monto_total: totalFinal
    };
}

/**
 * Crea o actualiza una compulsa de flete (vinculada a campaña o desacoplada para Stock Pulmón).
 */
async function crearOAbrirCompulsaFlete(db, payload = {}, actor = {}) {
    const campanaId = payload.campana_id ? Number(payload.campana_id) : null;
    const proposito = normEnum(payload.proposito_traslado, PROPOSITOS_TRASLADO, 'LOTE_POOL_VENTA');
    const modoLog = normEnum(payload.modo_contratacion_logistica, MODOS_CONTRATACION, 'CONTRATA_LAMDA_INTEGRAL');
    const esquemaRuta = normEnum(payload.esquema_ruta, ESQUEMAS_RUTA, 'DIRECTO_O_COMBINADO');
    const modOrigenPref = normEnum(payload.modalidad_origen_preferida, new Set(['RETIRO_EN_PLANTA', 'ENTREGA_EN_RECEPTORIA_ORIGEN', 'INDISTINTO']), 'INDISTINTO');
    const reutilizar = payload.reutilizar_abierta !== false;

    return ejecutarTransaccion(async (client) => {
        let camp = null;
        let prod = null;

        const cfgRes = await client.query(
            `SELECT deposito_lamda_direccion, deposito_lamda_lat, deposito_lamda_lng,
                    deposito_lamda_horario_recepcion, deposito_lamda_referencia_acceso
             FROM public.pool_configuracion WHERE id = 1 LIMIT 1`
        ).catch(() => ({ rows: [] }));
        const cfgDep = cfgRes.rows[0] || {};
        const depDirDefault = cfgDep.deposito_lamda_direccion || 'Av. 19 N° 406, La Plata, Buenos Aires';
        const depLatDefault = cfgDep.deposito_lamda_lat !== undefined && cfgDep.deposito_lamda_lat !== null ? Number(cfgDep.deposito_lamda_lat) : -34.9185940;
        const depLngDefault = cfgDep.deposito_lamda_lng !== undefined && cfgDep.deposito_lamda_lng !== null ? Number(cfgDep.deposito_lamda_lng) : -57.9717865;
        const depHorDefault = cfgDep.deposito_lamda_horario_recepcion || 'Lunes a Viernes de 08:00 a 15:00 hs';
        const depRefDefault = cfgDep.deposito_lamda_referencia_acceso || 'Depósito central LAMDA · Av. 19 entre 40 y 41 (descarga directa en portón)';

        const parseCoord = (v) => {
            if (v === undefined || v === null || v === '') return null;
            const n = Number(v);
            return Number.isFinite(n) ? n : null;
        };

        if (campanaId) {
            const cRes = await client.query(
                `SELECT c.*, p.id AS prod_id, p.nombre_marca, p.provincia, p.localidad, p.direccion_planta,
                        p.planta_lat, p.planta_lng, p.planta_referencia_acceso, p.planta_horario_retiro_default
                 FROM public.pool_campanas c
                 INNER JOIN public.pool_productores p ON p.id = c.productor_id
                 WHERE c.id = $1 LIMIT 1`,
                [campanaId]
            );
            if (cRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
            camp = cRes.rows[0];
            prod = {
                id: Number(camp.prod_id),
                nombre_marca: camp.nombre_marca,
                provincia: camp.provincia,
                localidad: camp.localidad,
                direccion_planta: camp.direccion_planta,
                planta_lat: camp.planta_lat,
                planta_lng: camp.planta_lng,
                planta_referencia_acceso: camp.planta_referencia_acceso,
                planta_horario_retiro_default: camp.planta_horario_retiro_default
            };

            if (reutilizar) {
                const exRes = await client.query(
                    `SELECT * FROM public.pool_flete_compulsas
                     WHERE campana_id = $1 AND estado IN ('BORRADOR', 'ABIERTA')
                     ORDER BY id DESC LIMIT 1`,
                    [camp.id]
                );
                if (exRes.rowCount > 0) {
                    const ex = exRes.rows[0];
                    const cajasEst = parseInt(payload.cajas_estimadas, 10) || Number(ex.cajas_estimadas);
                    const pesoBruto = Number(payload.peso_bruto_caja_kg || ex.peso_bruto_caja_kg || 10.6);
                    const kgTot = round2(cajasEst * pesoBruto);
                    const valDecl = payload.valor_declarado_mercaderia !== undefined
                        ? Math.max(0, round2(Number(payload.valor_declarado_mercaderia)))
                        : Number(ex.valor_declarado_mercaderia || 0);
                    const oLatUpd = parseCoord(payload.origen_lat) ?? parseCoord(ex.origen_lat) ?? parseCoord(prod.planta_lat);
                    const oLngUpd = parseCoord(payload.origen_lng) ?? parseCoord(ex.origen_lng) ?? parseCoord(prod.planta_lng);
                    const dLatUpd = parseCoord(payload.destino_lat) ?? parseCoord(ex.destino_lat) ?? depLatDefault;
                    const dLngUpd = parseCoord(payload.destino_lng) ?? parseCoord(ex.destino_lng) ?? depLngDefault;

                    const upd = await client.query(
                        `UPDATE public.pool_flete_compulsas
                         SET modo_contratacion_logistica = $2,
                             esquema_ruta = $3,
                             cajas_estimadas = $4,
                             kilos_totales_estimados = $5,
                             valor_declarado_mercaderia = $6,
                             modalidad_origen_preferida = $7,
                             cabecera_intermedia_sugerida = COALESCE(NULLIF($8,''), cabecera_intermedia_sugerida),
                             origen_direccion = COALESCE(NULLIF($12,''), origen_direccion),
                             origen_lat = COALESCE($13, origen_lat),
                             origen_lng = COALESCE($14, origen_lng),
                             origen_referencia_acceso = COALESCE(NULLIF($15,''), origen_referencia_acceso),
                             ventana_retiro_desde = COALESCE($16, ventana_retiro_desde),
                             ventana_retiro_hasta = COALESCE($17, ventana_retiro_hasta),
                             ventana_retiro_horario = COALESCE(NULLIF($18,''), ventana_retiro_horario),
                             destino_direccion = COALESCE(NULLIF($9,''), destino_direccion),
                             destino_lat = COALESCE($19, destino_lat),
                             destino_lng = COALESCE($20, destino_lng),
                             destino_horario_recepcion = COALESCE(NULLIF($21,''), destino_horario_recepcion),
                             destino_referencia_acceso = COALESCE(NULLIF($22,''), destino_referencia_acceso),
                             fecha_retiro_estimada = COALESCE($10, $16, fecha_retiro_estimada),
                             notas_operativas = COALESCE($11, notas_operativas),
                             updated_at = NOW()
                         WHERE id = $1 RETURNING *`,
                        [
                            ex.id,
                            modoLog,
                            esquemaRuta,
                            cajasEst,
                            kgTot,
                            valDecl,
                            modOrigenPref,
                            String(payload.cabecera_intermedia_sugerida || '').trim(),
                            String(payload.destino_direccion || '').trim(),
                            payload.fecha_retiro_estimada || null,
                            payload.notas_operativas !== undefined ? (String(payload.notas_operativas || '').trim() || null) : null,
                            String(payload.origen_direccion || '').trim(),
                            oLatUpd,
                            oLngUpd,
                            String(payload.origen_referencia_acceso || '').trim(),
                            payload.ventana_retiro_desde || null,
                            payload.ventana_retiro_hasta || null,
                            String(payload.ventana_retiro_horario || '').trim(),
                            dLatUpd,
                            dLngUpd,
                            String(payload.destino_horario_recepcion || '').trim(),
                            String(payload.destino_referencia_acceso || '').trim()
                        ]
                    );
                    if (oLatUpd !== null && oLngUpd !== null && (!prod.planta_lat || !prod.planta_lng)) {
                        await client.query(
                            `UPDATE public.pool_productores
                             SET planta_lat = $2, planta_lng = $3,
                                 planta_referencia_acceso = COALESCE(NULLIF($4,''), planta_referencia_acceso),
                                 planta_horario_retiro_default = COALESCE(NULLIF($5,''), planta_horario_retiro_default),
                                 updated_at = NOW()
                             WHERE id = $1`,
                            [prod.id, oLatUpd, oLngUpd, String(payload.origen_referencia_acceso || '').trim(), String(payload.ventana_retiro_horario || '').trim()]
                        );
                    }
                    await client.query(
                        `UPDATE public.pool_campanas
                         SET compulsa_flete_activa_id = $2,
                             modo_contratacion_logistica = $3,
                             valor_declarado_lote = CASE WHEN $4 > 0 THEN $4 ELSE valor_declarado_lote END,
                             updated_at = NOW()
                         WHERE id = $1`,
                        [camp.id, ex.id, modoLog, valDecl]
                    );
                    return upd.rows[0];
                }
            }
        } else {
            const prodId = Number(payload.productor_id || 0);
            if (!prodId) throw crearErrorHttp(400, 'Indicá campana_id o productor_id para abrir la compulsa.');
            const pRes = await client.query(`SELECT * FROM public.pool_productores WHERE id = $1 LIMIT 1`, [prodId]);
            if (pRes.rowCount === 0) throw crearErrorHttp(404, 'Productor no encontrado.');
            prod = pRes.rows[0];
        }

        const cajasEst = parseInt(
            payload.cajas_estimadas || camp?.cupo_maximo_cajas || camp?.cupo_minimo_cajas || 10,
            10
        );
        if (!Number.isInteger(cajasEst) || cajasEst <= 0) {
            throw crearErrorHttp(400, 'cajas_estimadas debe ser mayor a 0.');
        }
        const pesoBruto = Number(payload.peso_bruto_caja_kg || camp?.peso_bruto_caja_kg || camp?.peso_neto_caja_kg || 10.6);
        const kgTot = round2(cajasEst * pesoBruto);
        const dims = camp?.dimensiones_caja_cm || {};
        const volCajaM3 = (Number(dims.largo || 40) * Number(dims.ancho || 30) * Number(dims.alto || 25)) / 1000000;
        const volTot = payload.volumen_m3_estimado
            ? Number(payload.volumen_m3_estimado)
            : Math.round((cajasEst * volCajaM3) * 1000) / 1000;
        const palletsEst = payload.pallets_estimados
            ? Number(payload.pallets_estimados)
            : Math.max(0.25, Math.round((cajasEst / 54) * 100) / 100);

        const baseValorCalc = camp && Number(camp.precio_productor_neto_caja || 0) > 0
            ? round2(cajasEst * Number(camp.precio_productor_neto_caja))
            : 0;
        const valDeclarado = payload.valor_declarado_mercaderia !== undefined && payload.valor_declarado_mercaderia !== ''
            ? Math.max(0, round2(Number(payload.valor_declarado_mercaderia)))
            : (Number(camp?.valor_declarado_lote || 0) || baseValorCalc);

        const origenDir = String(
            payload.origen_direccion ||
            [prod.direccion_planta, prod.localidad, prod.provincia].filter(Boolean).join(', ') ||
            camp?.origen_texto ||
            'Planta del Productor'
        ).trim();
        const origenLat = parseCoord(payload.origen_lat) ?? parseCoord(prod.planta_lat);
        const origenLng = parseCoord(payload.origen_lng) ?? parseCoord(prod.planta_lng);
        const origenRef = String(payload.origen_referencia_acceso || prod.planta_referencia_acceso || '').trim() || null;
        const ventDesde = payload.ventana_retiro_desde || payload.fecha_retiro_estimada || null;
        const ventHasta = payload.ventana_retiro_hasta || null;
        const ventHorario = String(payload.ventana_retiro_horario || prod.planta_horario_retiro_default || 'Lunes a Viernes de 08:00 a 16:00 hs').trim();

        const destinoDir = String(payload.destino_direccion || depDirDefault).trim();
        const destinoLat = parseCoord(payload.destino_lat) ?? depLatDefault;
        const destinoLng = parseCoord(payload.destino_lng) ?? depLngDefault;
        const destinoHorario = String(payload.destino_horario_recepcion || depHorDefault).trim();
        const destinoRef = String(payload.destino_referencia_acceso || depRefDefault).trim();

        const prodDesc = String(
            payload.producto_descripcion || camp?.producto_nombre || 'Carga Mayorista Alimentaria'
        ).trim();

        const tituloDefault = camp
            ? `Compulsa Flete · ${camp.codigo} (${prodDesc})`
            : `Compulsa ${proposito === 'REPOSICION_PULMON_LAMDA' ? 'Reposición Pulmón' : (proposito === 'ENVIO_GUARDA_CONSIGNACION' ? 'Envío a Guarda' : 'Anticipada')} · ${prod.nombre_marca}`;

        const codigo = `COMP-${new Date().getFullYear()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        const actorCrea = String(actor.tipo || '').toUpperCase() === 'PRODUCTOR' ? 'PRODUCTOR' : 'LAMDA_ADMIN';

        const ins = await client.query(
            `INSERT INTO public.pool_flete_compulsas (
                codigo, productor_id, campana_id, proposito_traslado, modo_contratacion_logistica, esquema_ruta,
                titulo_compulsa, producto_descripcion, tipo_envase, cajas_estimadas, peso_bruto_caja_kg,
                kilos_totales_estimados, pallets_estimados, volumen_m3_estimado, valor_declarado_mercaderia,
                condiciones_estiba, origen_provincia, origen_localidad, origen_direccion,
                origen_lat, origen_lng, origen_referencia_acceso,
                ventana_retiro_desde, ventana_retiro_hasta, ventana_retiro_horario,
                modalidad_origen_preferida, cabecera_intermedia_sugerida,
                destino_direccion, destino_lat, destino_lng, destino_horario_recepcion, destino_referencia_acceso,
                fecha_retiro_estimada, fecha_limite_ofertas, notas_operativas, estado, creada_por_actor
            ) VALUES (
                $1,$2,$3,$4,$5,$6,
                $7,$8,$9,$10,$11,
                $12,$13,$14,$15,
                $16,$17,$18,$19,
                $20,$21,$22,
                $23,$24,$25,
                $26,$27,
                $28,$29,$30,$31,$32,
                $33,$34,$35,'ABIERTA',$36
            ) RETURNING *`,
            [
                codigo,
                prod.id,
                camp ? camp.id : null,
                proposito,
                modoLog,
                esquemaRuta,
                String(payload.titulo_compulsa || tituloDefault).trim(),
                prodDesc,
                String(payload.tipo_envase || camp?.tipo_envase || 'Caja 10 kg').trim(),
                cajasEst,
                pesoBruto,
                kgTot,
                palletsEst,
                volTot,
                valDeclarado,
                String(payload.condiciones_estiba || camp?.condiciones_estiba || 'Carga seca alimentaria segregada de químicos').trim(),
                payload.origen_provincia || prod.provincia || null,
                payload.origen_localidad || prod.localidad || null,
                origenDir,
                origenLat,
                origenLng,
                origenRef,
                ventDesde,
                ventHasta,
                ventHorario,
                modOrigenPref,
                String(payload.cabecera_intermedia_sugerida || 'Villa Soldati / CABA').trim(),
                destinoDir,
                destinoLat,
                destinoLng,
                destinoHorario,
                destinoRef,
                payload.fecha_retiro_estimada || ventDesde || null,
                payload.fecha_limite_ofertas ? new Date(payload.fecha_limite_ofertas) : new Date(Date.now() + 5 * 86400000),
                payload.notas_operativas ? String(payload.notas_operativas).trim() : null,
                actorCrea
            ]
        );
        const comp = ins.rows[0];

        if (origenLat !== null && origenLng !== null && (!prod.planta_lat || !prod.planta_lng)) {
            await client.query(
                `UPDATE public.pool_productores
                 SET planta_lat = $2, planta_lng = $3,
                     planta_referencia_acceso = COALESCE(NULLIF($4,''), planta_referencia_acceso),
                     planta_horario_retiro_default = COALESCE(NULLIF($5,''), planta_horario_retiro_default),
                     updated_at = NOW()
                 WHERE id = $1`,
                [prod.id, origenLat, origenLng, origenRef || '', ventHorario]
            );
        }

        if (camp) {
            await client.query(
                `UPDATE public.pool_campanas
                 SET compulsa_flete_activa_id = $2,
                     modo_contratacion_logistica = $3,
                     valor_declarado_lote = CASE WHEN $4 > 0 THEN $4 ELSE valor_declarado_lote END,
                     estado = CASE WHEN estado IN ('BORRADOR', 'EN_CARGA_PRODUCTOR') THEN 'EN_COTIZACION_FLETE' ELSE estado END,
                     updated_at = NOW()
                 WHERE id = $1`,
                [camp.id, comp.id, modoLog, valDeclarado]
            );
        }

        await registrarEventoCompulsa(client, {
            campanaId: camp ? camp.id : null,
            compulsaId: comp.id,
            actorTipo: actorCrea,
            actorId: actor.id,
            actorNombre: actor.nombre || actor.usuario || 'Operador LAMDA',
            tipoEvento: 'COMPULSA_FLETE_ABIERTA',
            estadoNuevo: 'ABIERTA',
            payload: { codigo: comp.codigo, proposito, modo_contratacion_logistica: modoLog, cajas_estimadas: cajasEst, valor_declarado: valDeclarado }
        });

        return comp;
    });
}

/**
 * Invita simultáneamente a múltiples transportistas a cotizar en una compulsa.
 */
async function invitarTransportistasCompulsa(db, compulsaId, {
    transportistas = [],
    tramoCotizado = 'RUTA_COMPLETA',
    baseUrlOverride = '',
    notas = ''
} = {}, actor = {}) {
    if (!Array.isArray(transportistas) || transportistas.length === 0) {
        throw crearErrorHttp(400, 'Seleccioná al menos un transportista para invitar.');
    }
    const tramoNorm = normEnum(tramoCotizado, TRAMOS_COTIZADOS, 'RUTA_COMPLETA');

    return ejecutarTransaccion(async (client) => {
        const compRes = await client.query(`SELECT * FROM public.pool_flete_compulsas WHERE id = $1 FOR UPDATE`, [Number(compulsaId)]);
        if (compRes.rowCount === 0) throw crearErrorHttp(404, 'Compulsa no encontrada.');
        const comp = compRes.rows[0];
        if (!['BORRADOR', 'ABIERTA'].includes(comp.estado)) {
            throw crearErrorHttp(409, `La compulsa está en estado ${comp.estado} y no admite nuevas invitaciones.`);
        }

        const origenTramo = tramoNorm === 'TRAMO_2_CABECERA_DESTINO'
            ? (comp.cabecera_intermedia_sugerida || 'Villa Soldati / CABA')
            : comp.origen_direccion;
        const destinoTramo = tramoNorm === 'TRAMO_1_ORIGEN_CABECERA'
            ? (comp.cabecera_intermedia_sugerida || 'Villa Soldati / CABA')
            : comp.destino_direccion;

        const invitaciones = [];
        const actorSolicita = String(actor.tipo || '').toUpperCase() === 'PRODUCTOR' ? 'PRODUCTOR' : 'LAMDA_ADMIN';

        const PoolRadar = require('./poolRadarTransportesService');
        const aportesRegistrados = [];

        for (const item of transportistas) {
            let tId = item?.transportista_id ? Number(item.transportista_id) : (typeof item === 'number' || /^\d+$/.test(String(item)) ? Number(item) : null);
            let tNombre = String(item?.nombre_transporte || '').trim();
            const tWaInput = String(item?.contacto_aportado_whatsapp || item?.telefono_whatsapp || '').trim();
            const tEmailInput = String(item?.contacto_aportado_email || item?.email || '').trim().toLowerCase();
            let tWa = tWaInput;
            let tEmail = tEmailInput;
            let tExistente = null;

            if (tId) {
                const tRes = await client.query(`SELECT * FROM public.pool_transportistas WHERE id = $1 LIMIT 1`, [tId]);
                if (tRes.rowCount === 0) continue;
                tExistente = tRes.rows[0];
            } else if (tNombre) {
                // Anti-duplicados: reutilizar transporte existente por raíz normalizada
                tExistente = await PoolRadar.buscarTransporteExistentePorNombre(client, tNombre);
                if (tExistente) {
                    tId = Number(tExistente.id);
                } else if (item?.crear_en_padron) {
                    const corrInf = PoolRadar.inferirCorredorCodigo(comp.origen_provincia || '', comp.origen_localidad || '');
                    const provsInf = comp.origen_provincia ? [comp.origen_provincia] : [];
                    const locsInf = comp.origen_localidad ? [comp.origen_localidad] : [];
                    const root = PoolRadar.normalizarRaizNombreTransporte(tNombre);
                    const telNorm = tWaInput ? PoolRadar.normalizarTelefonoSimple(tWaInput) : null;
                    const newT = await client.query(
                        `INSERT INTO public.pool_transportistas (
                            razon_social, nombre_comercial, nombre_normalizado,
                            corredor_codigo, provincias_origen, localidades_origen,
                            telefono_whatsapp, email, origen_dato,
                            contacto_aportado_productor_json, tiene_aporte_pendiente, activo, es_prueba_automatizada
                         ) VALUES ($1,$1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9::jsonb,$10,TRUE,FALSE)
                         RETURNING *`,
                        [
                            tNombre,
                            root,
                            corrInf,
                            JSON.stringify(provsInf),
                            JSON.stringify(locsInf),
                            telNorm || null,
                            tEmailInput || null,
                            actorSolicita === 'PRODUCTOR' ? 'APORTADO_POR_PRODUCTOR' : 'MANUAL_LAMDA',
                            actorSolicita === 'PRODUCTOR' ? JSON.stringify({
                                telefono_whatsapp: telNorm || null,
                                email: tEmailInput || null,
                                productor_id: actor?.id ? Number(actor.id) : null,
                                productor_nombre: actor?.nombre || 'Productor',
                                aportado_at: new Date().toISOString()
                            }) : null,
                            actorSolicita === 'PRODUCTOR'
                        ]
                    );
                    tId = Number(newT.rows[0].id);
                    tExistente = newT.rows[0];
                }
            }

            if (tExistente) {
                tNombre = tExistente.nombre_comercial;
                const telOficial = String(tExistente.telefono_whatsapp || '').trim();
                const emailOficial = String(tExistente.email || '').trim().toLowerCase();
                tWa = tWaInput || telOficial || '';
                tEmail = tEmailInput || emailOficial || '';

                // Si el productor aportó un WhatsApp o email nuevo/distinto sobre un transporte existente,
                // se aplica de inmediato a ESTA invitación/compulsa y se guarda como aporte pendiente sin pisar el oficial.
                if (actorSolicita === 'PRODUCTOR' && (
                    (tWaInput && PoolRadar.normalizarTelefonoSimple(tWaInput) !== telOficial)
                    || (tEmailInput && tEmailInput !== emailOficial)
                )) {
                    const apTel = tWaInput ? PoolRadar.normalizarTelefonoSimple(tWaInput) : '';
                    const nuevoTelOf = (!telOficial && apTel) ? apTel : tExistente.telefono_whatsapp;
                    const nuevoEmailOf = (!emailOficial && tEmailInput) ? tEmailInput : tExistente.email;
                    const completoVacio = (!telOficial && Boolean(apTel)) || (!emailOficial && Boolean(tEmailInput));
                    const aporteJson = {
                        telefono_whatsapp: apTel || null,
                        telefono_whatsapp_oficial_previo: telOficial || null,
                        email: tEmailInput || null,
                        email_oficial_previo: emailOficial || null,
                        origen_dato_previo: tExistente.origen_dato || 'MANUAL_LAMDA',
                        completo_campo_vacio: completoVacio,
                        productor_id: actor?.id ? Number(actor.id) : null,
                        productor_nombre: String(actor?.nombre || 'Productor').slice(0, 120),
                        aportado_at: new Date().toISOString()
                    };
                    await client.query(
                        `UPDATE public.pool_transportistas
                         SET telefono_whatsapp = $2,
                             email = $3,
                             origen_dato = CASE WHEN $4 THEN 'APORTADO_POR_PRODUCTOR' ELSE origen_dato END,
                             contacto_aportado_productor_json = $5::jsonb,
                             tiene_aporte_pendiente = TRUE,
                             updated_at = NOW()
                         WHERE id = $1`,
                        [
                            tExistente.id,
                            nuevoTelOf || null,
                            nuevoEmailOf || null,
                            Boolean(completoVacio),
                            JSON.stringify(aporteJson)
                        ]
                    );
                    await registrarEventoCompulsa(client, {
                        campanaId: comp.campana_id || null,
                        compulsaId: comp.id,
                        actorTipo: 'PRODUCTOR',
                        actorId: actor?.id || null,
                        actorNombre: actor?.nombre || 'Productor',
                        tipoEvento: 'CONTACTO_TRANSPORTE_APORTADO_PRODUCTOR',
                        entidadAfectada: 'TRANSPORTE',
                        payload: { transportista_id: tExistente.id, nombre_comercial: tNombre, telefono_aportado: apTel || null, email_aportado: tEmailInput || null, oficial_preservado: Boolean(telOficial && apTel && apTel !== telOficial) }
                    });
                    aportesRegistrados.push({ transportista_id: tExistente.id, nombre_comercial: tNombre, oficial_preservado: Boolean(telOficial && apTel && apTel !== telOficial) });
                }
            }
            if (!tNombre) continue;

            // Evitar duplicados en estado SOLICITADA para mismo transporte y tramo
            let cot = null;
            if (tId) {
                const dupRes = await client.query(
                    `SELECT * FROM public.pool_flete_cotizaciones
                     WHERE compulsa_id = $1 AND transportista_id = $2 AND tramo_cotizado = $3 AND estado = 'SOLICITADA'
                     LIMIT 1`,
                    [comp.id, tId, tramoNorm]
                );
                if (dupRes.rowCount > 0) cot = dupRes.rows[0];
            }

            if (!cot) {
                const insCot = await client.query(
                    `INSERT INTO public.pool_flete_cotizaciones (
                        campana_id, compulsa_id, transportista_id, nombre_transporte_snapshot,
                        estado, origen_carga, tramo_cotizado,
                        modalidad_origen, modalidad_destino, cabecera_intermedia_texto,
                        origen_direccion, destino_direccion,
                        cajas_estimadas, kilos_totales_estimados, volumen_m3_estimado,
                        condiciones_estiba, observaciones_transporte,
                        contratante_pagador, factura_a_nombre_de, solicitada_por_actor
                    ) VALUES (
                        $1,$2,$3,$4,
                        'SOLICITADA','LINK_TRANSPORTE',$5,
                        $6,$7,$8,
                        $9,$10,
                        $11,$12,$13,
                        $14,$15,
                        $16,$17,$18
                    ) RETURNING *`,
                    [
                        comp.campana_id || null,
                        comp.id,
                        tId || null,
                        tNombre,
                        tramoNorm,
                        comp.modalidad_origen_preferida === 'ENTREGA_EN_RECEPTORIA_ORIGEN' ? 'ENTREGA_EN_RECEPTORIA_ORIGEN' : 'RETIRO_EN_PLANTA',
                        tramoNorm === 'TRAMO_1_ORIGEN_CABECERA' ? 'DESCARGA_CABECERA_INTERMEDIA' : 'PUERTA_DEPOSITO_LAMDA_LP',
                        tramoNorm === 'RUTA_COMPLETA' ? null : (comp.cabecera_intermedia_sugerida || 'Villa Soldati / CABA'),
                        origenTramo,
                        destinoTramo,
                        comp.cajas_estimadas,
                        comp.kilos_totales_estimados,
                        comp.volumen_m3_estimado,
                        comp.condiciones_estiba,
                        notas ? String(notas).trim() : null,
                        comp.modo_contratacion_logistica === 'CONTRATA_PRODUCTOR_CON_COMPULSA' || comp.modo_contratacion_logistica === 'ASUME_PRODUCTOR_PUESTO_LAMDA'
                            ? 'PRODUCTOR'
                            : 'LAMDA_CON_RECUPERO',
                        comp.modo_contratacion_logistica === 'CONTRATA_PRODUCTOR_CON_COMPULSA' || comp.modo_contratacion_logistica === 'ASUME_PRODUCTOR_PUESTO_LAMDA'
                            ? 'PRODUCTOR'
                            : 'LAMDA',
                        actorSolicita
                    ]
                );
                cot = insCot.rows[0];
            }

            const tokenInfo = await crearTokenAcceso(client, {
                rol: 'TRANSPORTE_COTIZACION',
                campanaId: comp.campana_id || null,
                compulsaId: comp.id,
                cotizacionId: cot.id,
                baseUrlOverride,
                destinatarioLabel: tNombre,
                destinatarioContacto: tWa || tEmail || '',
                permisos: ['COTIZAR_FLETE', 'ACTUALIZAR_VIAJE'],
                createdByUsuarioId: actor?.id ? Number(actor.id) : null
            });

            invitaciones.push({
                cotizacion: cot,
                telefono_whatsapp: tWa || null,
                email: tEmail || null,
                acceso_transporte: tokenInfo
            });
        }

        if (invitaciones.length === 0) {
            throw crearErrorHttp(400, 'No se pudo generar ninguna invitación válida.');
        }

        await registrarEventoCompulsa(client, {
            campanaId: comp.campana_id || null,
            compulsaId: comp.id,
            actorTipo: actorSolicita,
            actorId: actor.id,
            actorNombre: actor.nombre || actor.usuario || 'Operador LAMDA',
            tipoEvento: 'COMPULSA_TRANSPORTES_INVITADOS',
            payload: { cantidad: invitaciones.length, tramo_cotizado: tramoNorm, transportes: invitaciones.map(i => i.cotizacion.nombre_transporte_snapshot) }
        });

        return { compulsa: comp, invitaciones, aportes_registrados: aportesRegistrados };
    });
}

/**
 * Registra o actualiza la oferta de un transportista sobre una fila de pool_flete_cotizaciones.
 * Aplica regla estricta de seguro separado (tarifa_base_neta + seguro_monto_neto = monto_neto)
 * y reclasifica automáticamente a TRAMO_1 si descarga en cabecera intermedia.
 */
async function registrarOfertaEnCompulsa(db, cotizacionId, payload = {}, actor = {}) {
    return ejecutarTransaccion(async (client) => {
        const cotRes = await client.query(
            `SELECT fc.*, comp.valor_declarado_mercaderia, comp.cabecera_intermedia_sugerida,
                    comp.ventana_retiro_desde, comp.ventana_retiro_hasta
             FROM public.pool_flete_cotizaciones fc
             LEFT JOIN public.pool_flete_compulsas comp ON comp.id = fc.compulsa_id
             WHERE fc.id = $1
             FOR UPDATE OF fc`,
            [Number(cotizacionId)]
        );
        if (cotRes.rowCount === 0) throw crearErrorHttp(404, 'Cotización no encontrada.');
        const cot = cotRes.rows[0];
        if (!['SOLICITADA', 'COTIZADA'].includes(cot.estado)) {
            throw crearErrorHttp(409, `Esta cotización ya está cerrada (${cot.estado}).`);
        }

        const origenCarga = normEnum(
            payload.origen_carga || cot.origen_carga,
            new Set(['LINK_TRANSPORTE', 'MANUAL_ASISTIDA_LAMDA', 'MANUAL_PRODUCTOR', 'FLOTA_PROPIA_LAMDA']),
            cot.origen_carga || 'LINK_TRANSPORTE'
        );
        const tarifaBaseInput = payload.tarifa_base_neta !== undefined && payload.tarifa_base_neta !== ''
            ? Number(payload.tarifa_base_neta)
            : Number(payload.monto_neto);
        if (!Number.isFinite(tarifaBaseInput) || tarifaBaseInput < 0 || (tarifaBaseInput === 0 && !['FLOTA_PROPIA_LAMDA', 'MANUAL_PRODUCTOR'].includes(origenCarga))) {
            throw crearErrorHttp(400, 'Ingresá una tarifa base neta válida mayor a 0.');
        }

        const valDecl = payload.valor_declarado_mercaderia !== undefined
            ? Number(payload.valor_declarado_mercaderia)
            : Number(cot.valor_declarado_mercaderia || 0);
        const costos = calcularCostosCotizacion({
            tarifaBaseNeta: tarifaBaseInput,
            seguroModo: payload.seguro_modo || (payload.incluye_seguro === false ? 'SIN_SEGURO' : 'INCLUIDO_EN_TARIFA'),
            seguroPorcentaje: payload.seguro_porcentaje,
            seguroMontoNeto: payload.seguro_monto_neto,
            valorDeclarado: valDecl,
            alicuotaIva: payload.alicuota_iva !== undefined ? payload.alicuota_iva : (origenCarga === 'FLOTA_PROPIA_LAMDA' ? 0 : 21)
        });

        const modOrigen = normEnum(payload.modalidad_origen || cot.modalidad_origen, MODALIDADES_ORIGEN, 'RETIRO_EN_PLANTA');
        const modDestino = normEnum(payload.modalidad_destino || cot.modalidad_destino, MODALIDADES_DESTINO, 'PUERTA_DEPOSITO_LAMDA_LP');

        let tramoFinal = normEnum(payload.tramo_cotizado || cot.tramo_cotizado, TRAMOS_COTIZADOS, 'RUTA_COMPLETA');
        if (modDestino === 'DESCARGA_CABECERA_INTERMEDIA' && tramoFinal === 'RUTA_COMPLETA') {
            tramoFinal = 'TRAMO_1_ORIGEN_CABECERA';
        }
        if (tramoFinal === 'TRAMO_2_CABECERA_DESTINO' && modDestino === 'DESCARGA_CABECERA_INTERMEDIA') {
            throw crearErrorHttp(400, 'El Tramo 2 debe finalizar en Puerta Depósito LAMDA La Plata.');
        }

        const receptoriaDir = modOrigen === 'ENTREGA_EN_RECEPTORIA_ORIGEN'
            ? (String(payload.receptoria_origen_direccion || cot.receptoria_origen_direccion || '').trim() || null)
            : null;
        const cabeceraTxt = (modDestino === 'DESCARGA_CABECERA_INTERMEDIA' || tramoFinal !== 'RUTA_COMPLETA')
            ? (String(payload.cabecera_intermedia_texto || cot.cabecera_intermedia_texto || cot.cabecera_intermedia_sugerida || 'Villa Soldati / CABA').trim())
            : null;

        const contratante = normEnum(
            payload.contratante_pagador || cot.contratante_pagador,
            CONTRATANTES,
            origenCarga === 'FLOTA_PROPIA_LAMDA' ? 'LAMDA_SERVICIO_PROPIO' : 'PRODUCTOR'
        );
        const facturaA = normEnum(
            payload.factura_a_nombre_de || (origenCarga === 'FLOTA_PROPIA_LAMDA' ? 'SIN_FACTURA_FLOTA_PROPIA' : (contratante === 'PRODUCTOR' ? 'PRODUCTOR' : 'LAMDA')),
            FACTURA_A,
            'PRODUCTOR'
        );

        const ymd = (v) => {
            if (!v) return null;
            const s = v instanceof Date ? v.toISOString() : String(v);
            const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
            return m ? m[1] : null;
        };
        const fechaRetiroComp = ymd(payload.fecha_retiro_comprometida) || ymd(cot.fecha_retiro_comprometida);
        const fechaEntregaEst = ymd(payload.fecha_entrega_estimada) || ymd(cot.fecha_entrega_estimada);
        const horarioRetiroEst = payload.horario_retiro_estimado !== undefined
            ? (String(payload.horario_retiro_estimado || '').trim().slice(0, 120) || null)
            : (cot.horario_retiro_estimado || null);

        if (fechaRetiroComp && fechaEntregaEst && fechaEntregaEst < fechaRetiroComp) {
            throw crearErrorHttp(400, 'La fecha estimada de entrega no puede ser anterior a la fecha de retiro.');
        }

        let plazoDias = payload.plazo_transito_dias !== undefined && payload.plazo_transito_dias !== ''
            ? Math.max(0, parseInt(payload.plazo_transito_dias, 10) || 0)
            : cot.plazo_transito_dias;
        if (fechaRetiroComp && fechaEntregaEst && (plazoDias === null || plazoDias === undefined || Number(plazoDias) === 0)) {
            const d1 = new Date(`${fechaRetiroComp}T00:00:00Z`).getTime();
            const d2 = new Date(`${fechaEntregaEst}T00:00:00Z`).getTime();
            plazoDias = Math.max(0, Math.round((d2 - d1) / 86400000));
        }

        let cumpleVentana = true;
        const vDesde = ymd(cot.ventana_retiro_desde);
        const vHasta = ymd(cot.ventana_retiro_hasta);
        if (fechaRetiroComp && ((vDesde && fechaRetiroComp < vDesde) || (vHasta && fechaRetiroComp > vHasta))) {
            cumpleVentana = false;
        }

        const upd = await client.query(
            `UPDATE public.pool_flete_cotizaciones
             SET estado = 'COTIZADA',
                 origen_carga = $2,
                 tramo_cotizado = $3,
                 modalidad_origen = $4,
                 receptoria_origen_direccion = $5,
                 modalidad_destino = $6,
                 cabecera_intermedia_texto = $7,
                 tarifa_base_neta = $8,
                 seguro_modo = $9,
                 seguro_porcentaje = $10,
                 seguro_monto_neto = $11,
                 incluye_seguro = $12,
                 monto_neto = $13,
                 alicuota_iva = $14,
                 monto_total = $15,
                 contratante_pagador = $16,
                 factura_a_nombre_de = $17,
                 plazo_transito_dias = $18,
                 frecuencia_salidas_texto = $19,
                 validez_hasta = COALESCE($20, NOW() + INTERVAL '7 days'),
                 observaciones_transporte = $21,
                 nota_asistida = COALESCE($22, nota_asistida),
                 fecha_retiro_comprometida = $23::date,
                 horario_retiro_estimado = $24,
                 fecha_entrega_estimada = $25::date,
                 cumple_ventana_retiro = $26,
                 cotizada_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [
                cot.id,
                origenCarga,
                tramoFinal,
                modOrigen,
                receptoriaDir,
                modDestino,
                cabeceraTxt,
                costos.tarifa_base_neta,
                costos.seguro_modo,
                costos.seguro_porcentaje,
                costos.seguro_monto_neto,
                costos.seguro_modo !== 'SIN_SEGURO',
                costos.monto_neto,
                costos.alicuota_iva,
                costos.monto_total,
                contratante,
                facturaA,
                plazoDias,
                payload.frecuencia_salidas_texto ? String(payload.frecuencia_salidas_texto).trim().slice(0, 120) : cot.frecuencia_salidas_texto,
                payload.validez_hasta ? new Date(payload.validez_hasta) : null,
                payload.observaciones !== undefined ? (String(payload.observaciones || '').trim() || null) : cot.observaciones_transporte,
                payload.nota_asistida ? String(payload.nota_asistida).trim() : null,
                fechaRetiroComp,
                horarioRetiroEst,
                fechaEntregaEst,
                cumpleVentana
            ]
        );

        if (cot.campana_id) {
            await client.query(
                `UPDATE public.pool_campanas
                 SET estado = CASE WHEN estado IN ('BORRADOR','EN_CARGA_PRODUCTOR','EN_COTIZACION_FLETE') THEN 'EN_REVISION_LAMDA' ELSE estado END,
                     updated_at = NOW()
                 WHERE id = $1`,
                [cot.campana_id]
            );
        }

        await registrarEventoCompulsa(client, {
            campanaId: cot.campana_id || null,
            compulsaId: cot.compulsa_id || null,
            actorTipo: actor.tipo || 'TRANSPORTE',
            actorId: actor.id || cot.transportista_id,
            actorNombre: actor.nombre || cot.nombre_transporte_snapshot,
            tipoEvento: 'COTIZACION_FLETE_RECIBIDA',
            entidadAfectada: 'COTIZACION',
            estadoAnterior: cot.estado,
            estadoNuevo: 'COTIZADA',
            payload: {
                cotizacion_id: cot.id,
                tramo_cotizado: tramoFinal,
                modalidad_origen: modOrigen,
                modalidad_destino: modDestino,
                tarifa_base_neta: costos.tarifa_base_neta,
                seguro_monto_neto: costos.seguro_monto_neto,
                monto_neto: costos.monto_neto,
                monto_total: costos.monto_total
            }
        });

        return upd.rows[0];
    });
}

/**
 * Carga una oferta manual asistida (LAMDA / Productor / Flota Propia LAMDA) directo en la compulsa.
 */
async function cargarOfertaManualEnCompulsa(db, compulsaId, payload = {}, actor = {}) {
    const compRes = await db.query(`SELECT * FROM public.pool_flete_compulsas WHERE id = $1 LIMIT 1`, [Number(compulsaId)]);
    if (compRes.rowCount === 0) throw crearErrorHttp(404, 'Compulsa no encontrada.');
    const comp = compRes.rows[0];

    const origenCarga = normEnum(
        payload.origen_carga,
        new Set(['MANUAL_ASISTIDA_LAMDA', 'MANUAL_PRODUCTOR', 'FLOTA_PROPIA_LAMDA']),
        String(actor.tipo || '').toUpperCase() === 'PRODUCTOR' ? 'MANUAL_PRODUCTOR' : 'MANUAL_ASISTIDA_LAMDA'
    );
    const tramo = normEnum(payload.tramo_cotizado, TRAMOS_COTIZADOS, 'RUTA_COMPLETA');

    let tId = payload.transportista_id ? Number(payload.transportista_id) : null;
    let tNombre = String(payload.nombre_transporte || (origenCarga === 'FLOTA_PROPIA_LAMDA' ? 'Flota Propia LAMDA' : '')).trim();
    if (tId) {
        const tRes = await db.query(`SELECT nombre_comercial FROM public.pool_transportistas WHERE id = $1 LIMIT 1`, [tId]);
        if (tRes.rowCount > 0 && !tNombre) tNombre = tRes.rows[0].nombre_comercial;
    }
    if (!tNombre) throw crearErrorHttp(400, 'Indicá el nombre del transporte.');

    const origenDir = tramo === 'TRAMO_2_CABECERA_DESTINO'
        ? String(payload.cabecera_intermedia_texto || comp.cabecera_intermedia_sugerida || 'Villa Soldati / CABA').trim()
        : comp.origen_direccion;
    const destinoDir = tramo === 'TRAMO_1_ORIGEN_CABECERA'
        ? String(payload.cabecera_intermedia_texto || comp.cabecera_intermedia_sugerida || 'Villa Soldati / CABA').trim()
        : comp.destino_direccion;

    const ins = await db.query(
        `INSERT INTO public.pool_flete_cotizaciones (
            campana_id, compulsa_id, transportista_id, nombre_transporte_snapshot,
            estado, origen_carga, tramo_cotizado, origen_direccion, destino_direccion,
            cajas_estimadas, kilos_totales_estimados, volumen_m3_estimado, condiciones_estiba,
            cargada_por_usuario_id, solicitada_por_actor
        ) VALUES ($1,$2,$3,$4,'SOLICITADA',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
        RETURNING id`,
        [
            comp.campana_id || null,
            comp.id,
            tId,
            tNombre,
            origenCarga,
            tramo,
            origenDir,
            destinoDir,
            comp.cajas_estimadas,
            comp.kilos_totales_estimados,
            comp.volumen_m3_estimado,
            comp.condiciones_estiba,
            actor.id ? Number(actor.id) : null,
            String(actor.tipo || 'LAMDA_ADMIN').toUpperCase() === 'PRODUCTOR' ? 'PRODUCTOR' : 'LAMDA_ADMIN'
        ]
    );

    return registrarOfertaEnCompulsa(db, ins.rows[0].id, { ...payload, origen_carga: origenCarga, tramo_cotizado: tramo }, actor);
}

/**
 * Devuelve la compulsa con todas las ofertas enriquecidas con Índice de Confiabilidad,
 * alertas anti-sorpresa y ranking comparativo Directo vs Empalme (Tramo 1 + Tramo 2).
 */
async function obtenerDetalleCompulsaComparativa(db, compulsaId) {
    const compRes = await db.query(
        `SELECT comp.*, p.nombre_marca AS productor_marca, p.razon_social AS productor_razon_social,
                c.codigo AS campana_codigo, c.titulo_comercial AS campana_titulo,
                c.estado AS campana_estado, c.snapshot_congelado_at AS campana_congelada_at,
                c.modalidad_abastecimiento_lote
         FROM public.pool_flete_compulsas comp
         INNER JOIN public.pool_productores p ON p.id = comp.productor_id
         LEFT JOIN public.pool_campanas c ON c.id = comp.campana_id
         WHERE comp.id = $1 LIMIT 1`,
        [Number(compulsaId)]
    );
    if (compRes.rowCount === 0) throw crearErrorHttp(404, 'Compulsa no encontrada.');
    const comp = compRes.rows[0];

    const cotRes = await db.query(
        `SELECT fc.*, t.nombre_comercial AS transportista_nombre, t.telefono_whatsapp AS transportista_whatsapp,
                t.email AS transportista_email,
                (SELECT pt.token_prefix FROM public.pool_tokens_acceso pt
                 WHERE pt.cotizacion_id = fc.id AND pt.activo = TRUE ORDER BY pt.id DESC LIMIT 1) AS token_prefix
         FROM public.pool_flete_cotizaciones fc
         LEFT JOIN public.pool_transportistas t ON t.id = fc.transportista_id
         WHERE fc.compulsa_id = $1
         ORDER BY fc.created_at ASC, fc.id ASC`,
        [comp.id]
    );

    const tIds = cotRes.rows.map(c => c.transportista_id).filter(Boolean);
    const confMap = await calcularConfiabilidadTransportistasMap(db, tIds);
    const cajasRef = Math.max(1, Number(comp.cajas_estimadas || 1));

    const cotizaciones = cotRes.rows.map((fc) => {
        const conf = fc.transportista_id && confMap.has(Number(fc.transportista_id))
            ? confMap.get(Number(fc.transportista_id))
            : {
                score_100: fc.origen_carga === 'FLOTA_PROPIA_LAMDA' ? 98 : 85,
                estrellas_5: fc.origen_carga === 'FLOTA_PROPIA_LAMDA' ? 4.9 : 4.3,
                viajes_completados: 0,
                pct_puntualidad: null,
                pct_integridad_qc: null,
                badge_texto: fc.origen_carga === 'FLOTA_PROPIA_LAMDA' ? '⭐ 98/100 · Flota LAMDA' : '⭐ 85/100 · Sin historial'
            };
        const baseNeta = fc.tarifa_base_neta !== null && fc.tarifa_base_neta !== undefined
            ? Number(fc.tarifa_base_neta)
            : Number(fc.monto_neto || 0);
        const segNeto = Number(fc.seguro_monto_neto || 0);
        const netoTot = Number(fc.monto_neto || round2(baseNeta + segNeto));
        const totalFin = Number(fc.monto_total || round2(netoTot * (1 + Number(fc.alicuota_iva || 21) / 100)));

        return {
            ...fc,
            tarifa_base_neta: baseNeta,
            seguro_monto_neto: segNeto,
            monto_neto: netoTot,
            monto_total: totalFin,
            costo_neto_por_caja: netoTot > 0 ? round2(netoTot / cajasRef) : 0,
            confiabilidad: conf,
            alertas_operativas: construirAlertasCotizacion(fc)
        };
    });

    const evaluables = cotizaciones.filter(q => ['COTIZADA', 'APROBADA'].includes(q.estado));
    const directas = evaluables.filter(q => q.tramo_cotizado === 'RUTA_COMPLETA' && q.modalidad_destino === 'PUERTA_DEPOSITO_LAMDA_LP');
    const tramo1s = evaluables.filter(q => q.tramo_cotizado === 'TRAMO_1_ORIGEN_CABECERA' || q.modalidad_destino === 'DESCARGA_CABECERA_INTERMEDIA');
    const tramo2s = evaluables.filter(q => q.tramo_cotizado === 'TRAMO_2_CABECERA_DESTINO');

    const opcionesComparadas = [];

    for (const d of directas) {
        opcionesComparadas.push({
            id_opcion: `DIR_${d.id}`,
            tipo: 'DIRECTA_1_TRAMO',
            label: `${d.nombre_transporte_snapshot} (Directo)`,
            cotizacion_tramo1_id: Number(d.id),
            cotizacion_tramo2_id: null,
            neto_flete: round2(d.tarifa_base_neta),
            seguro_neto: round2(d.seguro_monto_neto),
            neto_total: round2(d.monto_neto),
            iva_total: round2(d.monto_total - d.monto_neto),
            total_final: round2(d.monto_total),
            costo_neto_por_caja: round2(d.monto_neto / cajasRef),
            plazo_total_dias: Number(d.plazo_transito_dias || 0),
            fecha_retiro_comprometida: d.fecha_retiro_comprometida || null,
            horario_retiro_estimado: d.horario_retiro_estimado || null,
            fecha_entrega_estimada: d.fecha_entrega_estimada || null,
            cumple_ventana_retiro: d.cumple_ventana_retiro !== false,
            score_confiabilidad: d.confiabilidad.score_100,
            alertas: d.alertas_operativas,
            es_adjudicada: d.estado === 'APROBADA'
        });
    }

    for (const t1 of tramo1s) {
        for (const t2 of tramo2s) {
            const netoFlete = round2(t1.tarifa_base_neta + t2.tarifa_base_neta);
            const segNeto = round2(t1.seguro_monto_neto + t2.seguro_monto_neto);
            const netoTot = round2(t1.monto_neto + t2.monto_neto);
            const totalFin = round2(t1.monto_total + t2.monto_total);
            const scoreComb = Math.round((t1.confiabilidad.score_100 + t2.confiabilidad.score_100) / 2);
            const alertasComb = [
                ...t1.alertas_operativas.filter(a => !a.texto.includes('requiere Tramo 2')),
                { nivel: 'info', texto: `Empalme en ${t1.cabecera_intermedia_texto || comp.cabecera_intermedia_sugerida || 'Cabecera'} → ${t2.nombre_transporte_snapshot}` }
            ];
            opcionesComparadas.push({
                id_opcion: `COMB_${t1.id}_${t2.id}`,
                tipo: 'COMBINADA_2_TRAMOS',
                label: `${t1.nombre_transporte_snapshot} + ${t2.nombre_transporte_snapshot}`,
                cotizacion_tramo1_id: Number(t1.id),
                cotizacion_tramo2_id: Number(t2.id),
                neto_flete: netoFlete,
                seguro_neto: segNeto,
                neto_total: netoTot,
                iva_total: round2(totalFin - netoTot),
                total_final: totalFin,
                costo_neto_por_caja: round2(netoTot / cajasRef),
                plazo_total_dias: Number(t1.plazo_transito_dias || 0) + Number(t2.plazo_transito_dias || 0),
                fecha_retiro_comprometida: t1.fecha_retiro_comprometida || null,
                horario_retiro_estimado: t1.horario_retiro_estimado || null,
                fecha_entrega_estimada: t2.fecha_entrega_estimada || t1.fecha_entrega_estimada || null,
                cumple_ventana_retiro: t1.cumple_ventana_retiro !== false,
                score_confiabilidad: scoreComb,
                alertas: alertasComb,
                es_adjudicada: t1.estado === 'APROBADA' && t2.estado === 'APROBADA'
            });
        }
    }

    opcionesComparadas.sort((a, b) => a.neto_total - b.neto_total || b.score_confiabilidad - a.score_confiabilidad);

    const tramo1SinEmpalme = tramo2s.length === 0 ? tramo1s : [];

    return {
        compulsa: comp,
        cotizaciones,
        opciones_comparadas: opcionesComparadas,
        mejor_opcion: opcionesComparadas[0] || null,
        tramo1_sin_tramo2: tramo1SinEmpalme,
        resumen_estados: {
            solicitadas: cotizaciones.filter(q => q.estado === 'SOLICITADA').length,
            cotizadas: cotizaciones.filter(q => q.estado === 'COTIZADA').length,
            aprobadas: cotizaciones.filter(q => q.estado === 'APROBADA').length
        }
    };
}

/**
 * Adjudica la mejor opción (Directa 1 tramo, Combinada 2 tramos o Asumida por Productor)
 * y sincroniza automáticamente pool_flete_tramos + pool_campanas (sin duplicar seguro!).
 */
async function adjudicarCompulsaFlete(db, compulsaId, payload = {}, actor = {}) {
    return ejecutarTransaccion(async (client) => {
        const compRes = await client.query(`SELECT * FROM public.pool_flete_compulsas WHERE id = $1 FOR UPDATE`, [Number(compulsaId)]);
        if (compRes.rowCount === 0) throw crearErrorHttp(404, 'Compulsa no encontrada.');
        const comp = compRes.rows[0];

        if (comp.campana_id) {
            const cLock = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [comp.campana_id]);
            if (cLock.rows[0]?.snapshot_congelado_at) {
                throw crearErrorHttp(409, 'La campaña vinculada ya tiene snapshot congelado. No se puede cambiar la adjudicación del flete.');
            }
        }

        const tipoAdj = normEnum(
            payload.tipo_adjudicacion,
            new Set(['DIRECTA_1_TRAMO', 'COMBINADA_2_TRAMOS', 'ASUMIDA_POR_PRODUCTOR', 'FLOTA_PROPIA_LAMDA']),
            'DIRECTA_1_TRAMO'
        );

        let cotT1 = null;
        let cotT2 = null;
        let modoLogFinal = comp.modo_contratacion_logistica;

        if (tipoAdj === 'ASUMIDA_POR_PRODUCTOR') {
            modoLogFinal = 'ASUME_PRODUCTOR_PUESTO_LAMDA';
            const fleteInc = Math.max(0, round2(Number(payload.flete_incluido_neto || 0)));
            const nomTransp = String(payload.nombre_transporte || 'Entrega propia / expreso del productor').trim();
            const ins = await client.query(
                `INSERT INTO public.pool_flete_cotizaciones (
                    campana_id, compulsa_id, nombre_transporte_snapshot, estado, origen_carga,
                    tramo_cotizado, modalidad_origen, modalidad_destino,
                    origen_direccion, destino_direccion,
                    cajas_estimadas, kilos_totales_estimados, volumen_m3_estimado, condiciones_estiba,
                    tarifa_base_neta, seguro_modo, seguro_monto_neto, incluye_seguro,
                    monto_neto, alicuota_iva, monto_total,
                    contratante_pagador, factura_a_nombre_de, observaciones_transporte,
                    cotizada_at, aprobada_at, solicitada_por_actor
                ) VALUES (
                    $1,$2,$3,'APROBADA','MANUAL_PRODUCTOR',
                    'RUTA_COMPLETA','RETIRO_EN_PLANTA','PUERTA_DEPOSITO_LAMDA_LP',
                    $4,$5,
                    $6,$7,$8,$9,
                    $10,'INCLUIDO_EN_TARIFA',0,TRUE,
                    $10,0,$10,
                    'PRODUCTOR','PRODUCTOR',$11,
                    NOW(),NOW(),$12
                ) RETURNING *`,
                [
                    comp.campana_id || null,
                    comp.id,
                    nomTransp,
                    comp.origen_direccion,
                    comp.destino_direccion,
                    comp.cajas_estimadas,
                    comp.kilos_totales_estimados,
                    comp.volumen_m3_estimado,
                    comp.condiciones_estiba,
                    fleteInc,
                    payload.observaciones ? String(payload.observaciones).trim() : 'Flete asumido directamente por el productor puesto en Depósito LAMDA La Plata.',
                    String(actor.tipo || '').toUpperCase() === 'PRODUCTOR' ? 'PRODUCTOR' : 'LAMDA_ADMIN'
                ]
            );
            cotT1 = ins.rows[0];
        } else {
            const idT1 = Number(payload.cotizacion_tramo1_id || payload.cotizacion_id || 0);
            if (!idT1) throw crearErrorHttp(400, 'Indicá cotizacion_tramo1_id.');
            const r1 = await client.query(`SELECT * FROM public.pool_flete_cotizaciones WHERE id = $1 AND compulsa_id = $2`, [idT1, comp.id]);
            if (r1.rowCount === 0) throw crearErrorHttp(404, 'Cotización de Tramo 1 no encontrada en esta compulsa.');
            cotT1 = r1.rows[0];
            if (!['COTIZADA', 'APROBADA'].includes(cotT1.estado)) {
                throw crearErrorHttp(400, `La cotización #${cotT1.id} no está en estado COTIZADA.`);
            }

            if (tipoAdj === 'COMBINADA_2_TRAMOS') {
                const idT2 = Number(payload.cotizacion_tramo2_id || 0);
                if (!idT2 || idT2 === idT1) throw crearErrorHttp(400, 'Para adjudicación combinada indicá cotizacion_tramo2_id distinto de Tramo 1.');
                const r2 = await client.query(`SELECT * FROM public.pool_flete_cotizaciones WHERE id = $1 AND compulsa_id = $2`, [idT2, comp.id]);
                if (r2.rowCount === 0) throw crearErrorHttp(404, 'Cotización de Tramo 2 no encontrada en esta compulsa.');
                cotT2 = r2.rows[0];
                if (!['COTIZADA', 'APROBADA'].includes(cotT2.estado)) {
                    throw crearErrorHttp(400, `La cotización #${cotT2.id} no está en estado COTIZADA.`);
                }
                modoLogFinal = 'MIXTO_POR_TRAMOS';
            }
        }

        const ganadorasIds = [cotT1.id, cotT2?.id].filter(Boolean).map(Number);

        await client.query(
            `UPDATE public.pool_flete_cotizaciones
             SET estado = CASE
                 WHEN id = ANY($2::bigint[]) THEN 'APROBADA'
                 WHEN estado = 'COTIZADA' THEN 'RECHAZADA'
                 WHEN estado = 'SOLICITADA' THEN 'EXPIRADA'
                 ELSE estado
             END,
             aprobada_at = CASE WHEN id = ANY($2::bigint[]) THEN NOW() ELSE aprobada_at END,
             aprobada_por_usuario_id = CASE WHEN id = ANY($2::bigint[]) THEN $3 ELSE aprobada_por_usuario_id END,
             updated_at = NOW()
             WHERE compulsa_id = $1`,
            [comp.id, ganadorasIds, actor.id ? Number(actor.id) : null]
        );

        const ganadoras = [cotT1, cotT2].filter(Boolean);
        let fleteBaseSum = 0;
        let seguroSum = 0;
        let totalSum = 0;
        for (const g of ganadoras) {
            const baseG = g.tarifa_base_neta !== null && g.tarifa_base_neta !== undefined ? Number(g.tarifa_base_neta) : Number(g.monto_neto || 0);
            const segG = Number(g.seguro_monto_neto || 0);
            const totG = Number(g.monto_total || round2((baseG + segG) * (1 + Number(g.alicuota_iva || 21) / 100)));
            fleteBaseSum = round2(fleteBaseSum + baseG);
            seguroSum = round2(seguroSum + segG);
            totalSum = round2(totalSum + totG);
        }
        const netoSum = round2(fleteBaseSum + seguroSum);
        const ivaSum = round2(totalSum - netoSum);

        const actorLabel = actor.nombre || actor.usuario || 'Operador LAMDA';
        const updComp = await client.query(
            `UPDATE public.pool_flete_compulsas
             SET estado = 'ADJUDICADA',
                 modo_contratacion_logistica = $2,
                 tipo_adjudicacion = $3,
                 cotizacion_tramo1_id = $4,
                 cotizacion_tramo2_id = $5,
                 flete_neto_adjudicado = $6,
                 flete_seguro_neto_adjudicado = $7,
                 flete_iva_adjudicado = $8,
                 flete_total_adjudicado = $9,
                 adjudicada_por_actor = $10,
                 adjudicada_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [
                comp.id,
                modoLogFinal,
                tipoAdj,
                cotT1.id,
                cotT2 ? cotT2.id : null,
                fleteBaseSum,
                seguroSum,
                ivaSum,
                totalSum,
                actorLabel
            ]
        );

        let tramosSincronizados = [];
        let resumenTramos = null;

        if (comp.campana_id) {
            await client.query(`DELETE FROM public.pool_flete_tramos WHERE campana_id = $1`, [comp.campana_id]);

            for (let i = 0; i < ganadoras.length; i++) {
                const g = ganadoras[i];
                const baseG = g.tarifa_base_neta !== null && g.tarifa_base_neta !== undefined ? Number(g.tarifa_base_neta) : Number(g.monto_neto || 0);
                const segG = Number(g.seguro_monto_neto || 0);
                const modOp = g.origen_carga === 'FLOTA_PROPIA_LAMDA' ? 'FLOTA_PROPIA_LAMDA' : 'EXPRESO_TERCERO';
                const nomTramo = ganadoras.length === 1
                    ? (tipoAdj === 'ASUMIDA_POR_PRODUCTOR' ? 'Entrega directa del productor (Puesto LAMDA)' : `Directo · ${g.origen_direccion} → ${g.destino_direccion}`)
                    : (i === 0
                        ? `Tramo 1 · ${g.origen_direccion} → ${g.cabecera_intermedia_texto || g.destino_direccion}`
                        : `Tramo 2 · ${g.cabecera_intermedia_texto || g.origen_direccion} → ${g.destino_direccion}`);

                // Regla crítica: monto_neto = tarifa_base_neta (sin seguro) y seguro_valor_declarado_neto = segG
                // para evitar doble conteo en PoolOla1.resumirTramosFlete().
                const insT = await client.query(
                    `INSERT INTO public.pool_flete_tramos (
                        campana_id, compulsa_id, cotizacion_id, orden_tramo, nombre_tramo,
                        modalidad_operativa, transportista_id, nombre_transporte,
                        origen_texto, destino_texto, modalidad_origen, modalidad_destino,
                        contratante_pagador, monto_neto, alicuota_iva, seguro_valor_declarado_neto,
                        estado_tramo, observaciones
                    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'PLANIFICADO',$17)
                    RETURNING *`,
                    [
                        comp.campana_id,
                        comp.id,
                        g.id,
                        i + 1,
                        nomTramo.slice(0, 180),
                        modOp,
                        g.transportista_id || null,
                        g.nombre_transporte_snapshot,
                        g.origen_direccion,
                        g.destino_direccion,
                        g.modalidad_origen || 'RETIRO_EN_PLANTA',
                        g.modalidad_destino || 'PUERTA_DEPOSITO_LAMDA_LP',
                        g.contratante_pagador || 'PRODUCTOR',
                        baseG,
                        normAlicuotaIva(g.alicuota_iva, 21),
                        segG,
                        g.observaciones_transporte || null
                    ]
                );
                tramosSincronizados.push(insT.rows[0]);
            }

            resumenTramos = PoolOla1.resumirTramosFlete(tramosSincronizados);
            const campRow = (await client.query(`SELECT cupo_minimo_cajas FROM public.pool_campanas WHERE id = $1`, [comp.campana_id])).rows[0];
            const cupoRef = Math.max(1, Number(campRow?.cupo_minimo_cajas || comp.cajas_estimadas || 1));
            const pagadorMain = resumenTramos.neto_a_cargo_lamda > resumenTramos.neto_a_cargo_productor
                ? 'LAMDA_CON_RECUPERO'
                : 'PRODUCTOR';

            await client.query(
                `UPDATE public.pool_campanas
                 SET cotizacion_flete_aprobada_id = $2,
                     compulsa_flete_activa_id = $3,
                     modo_contratacion_logistica = $4,
                     pagador_flete = $5,
                     flete_multitramo_neto_total = $6,
                     flete_multitramo_iva_total = $7,
                     flete_prorrateado_por_caja = $8,
                     estado = CASE WHEN estado IN ('BORRADOR','EN_CARGA_PRODUCTOR','EN_COTIZACION_FLETE') THEN 'EN_REVISION_LAMDA' ELSE estado END,
                     updated_at = NOW()
                 WHERE id = $1`,
                [
                    comp.campana_id,
                    cotT1.id,
                    comp.id,
                    modoLogFinal,
                    pagadorMain,
                    resumenTramos.neto_total,
                    resumenTramos.iva_total,
                    round2(resumenTramos.neto_total / cupoRef)
                ]
            );
        }

        await registrarEventoCompulsa(client, {
            campanaId: comp.campana_id || null,
            compulsaId: comp.id,
            actorTipo: String(actor.tipo || '').toUpperCase() === 'PRODUCTOR' ? 'PRODUCTOR' : 'LAMDA_ADMIN',
            actorId: actor.id,
            actorNombre: actorLabel,
            tipoEvento: 'COMPULSA_FLETE_ADJUDICADA',
            estadoAnterior: comp.estado,
            estadoNuevo: 'ADJUDICADA',
            payload: {
                tipo_adjudicacion: tipoAdj,
                cotizacion_tramo1_id: cotT1.id,
                cotizacion_tramo2_id: cotT2?.id || null,
                neto_total: netoSum,
                iva_total: ivaSum,
                total_final: totalSum
            }
        });

        return {
            compulsa: updComp.rows[0],
            cotizaciones_aprobadas: ganadoras,
            tramos_sincronizados: tramosSincronizados,
            resumen_tramos: resumenTramos
        };
    });
}

async function listarCompulsas(db, { productorId = null, campanaId = null, soloIndependientes = false } = {}) {
    const where = [];
    const params = [];
    if (productorId) {
        params.push(Number(productorId));
        where.push(`comp.productor_id = $${params.length}`);
    }
    if (campanaId) {
        params.push(Number(campanaId));
        where.push(`comp.campana_id = $${params.length}`);
    }
    if (soloIndependientes) {
        where.push(`comp.campana_id IS NULL`);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const res = await db.query(
        `SELECT comp.*,
                p.nombre_marca AS productor_marca,
                c.codigo AS campana_codigo,
                c.titulo_comercial AS campana_titulo,
                (SELECT COUNT(*)::int FROM public.pool_flete_cotizaciones fc WHERE fc.compulsa_id = comp.id) AS total_invitaciones,
                (SELECT COUNT(*)::int FROM public.pool_flete_cotizaciones fc WHERE fc.compulsa_id = comp.id AND fc.estado IN ('COTIZADA','APROBADA')) AS total_ofertas
         FROM public.pool_flete_compulsas comp
         INNER JOIN public.pool_productores p ON p.id = comp.productor_id
         LEFT JOIN public.pool_campanas c ON c.id = comp.campana_id
         ${whereSql}
         ORDER BY comp.id DESC`,
        params
    );
    return res.rows;
}

module.exports = {
    calcularConfiabilidadTransportistasMap,
    crearOAbrirCompulsaFlete,
    invitarTransportistasCompulsa,
    registrarOfertaEnCompulsa,
    cargarOfertaManualEnCompulsa,
    obtenerDetalleCompulsaComparativa,
    adjudicarCompulsaFlete,
    listarCompulsas
};
