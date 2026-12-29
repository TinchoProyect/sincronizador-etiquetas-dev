const pool = require('../config/database');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { asegurarCheckDescarteMantenimiento } = require('../migrations/asegurarCheckDescarteMantenimiento');
const {
    asegurarEsquemaDescartesMantenimiento,
    normalizarMotivoDescarte,
    calcularCostoDescarteParaMovimiento
} = require('../migrations/asegurarEsquemaDescartesMantenimiento');
const {
    MAX_VIDEO_UPLOAD_BYTES,
    agregarFotoEvidencia,
    agregarVideoEvidencia,
    listarEvidencias,
    obtenerEvidenciaPorUid,
    actualizarEvidencia,
    eliminarEvidencia,
    resolverRutaAbsolutaSegura,
    servirArchivoConRange,
    enviarDescargaAnonimaProveedor
} = require('../../logistica/services/retirosEvidenciasService');
const { imprimirEtiquetaZPL } = require('../../scripts/imprimirEtiqueta');
const { imprimirEtiquetaLote } = require('../../scripts/imprimirEtiquetaLote');

const round3Mant = (val) => Math.round((Number(val) || 0) * 1000) / 1000;

/**
 * Extrae metadatos estructurados embebidos en `observaciones` de un movimiento `LIBERACION`.
 * Soporta tanto el formato nuevo `[REENVASADO: X u. #ORIG -> Y u. #DEST]` como el histórico `[REENVASADO: Hacia Art. #DEST]`.
 */
function parsearMetadatosLiberacionObs(observaciones = '') {
    const obs = String(observaciones || '');
    const mMovOrig = obs.match(/\[MovOrigen:\s*(\d+)\]/i);
    const mReenvNuevo = obs.match(/\[REENVASADO:\s*([\d.,]+)\s*u\.\s*#([^\s\]]+)\s*->\s*([\d.,]+)\s*u\.\s*#([^\s\]]+)\]/i);
    const mReenvLegacy = !mReenvNuevo ? obs.match(/\[REENVASADO:\s*Hacia Art\.\s*#([^\s\]]+)\]/i) : null;
    const mDesdeIng = obs.match(/\[DESDE INGREDIENTE #(\d+):\s*([\d.,]+)\s*kg\s*->\s*([\d.,]+)\s*u\.\s*#([^\s\]]+)\]/i);
    const mLote = obs.match(/\[Lote:\s*([^\]]+)\]/i);
    const sinDuplicarStock = /\[SIN DUPLICAR STOCK:/i.test(obs);

    let reenvasado = null;
    if (mReenvNuevo) {
        reenvasado = {
            cantidadOrigen: parseFloat(String(mReenvNuevo[1]).replace(',', '.')) || null,
            articuloOrigen: String(mReenvNuevo[2]).trim(),
            cantidadDestino: parseFloat(String(mReenvNuevo[3]).replace(',', '.')) || null,
            articuloDestino: String(mReenvNuevo[4]).trim()
        };
    } else if (mReenvLegacy) {
        reenvasado = {
            cantidadOrigen: null,
            articuloOrigen: null,
            cantidadDestino: null,
            articuloDestino: String(mReenvLegacy[1]).trim()
        };
    }

    let desdeIngrediente = null;
    if (mDesdeIng) {
        desdeIngrediente = {
            ingredienteId: parseInt(mDesdeIng[1], 10),
            kilosOrigen: parseFloat(String(mDesdeIng[2]).replace(',', '.')) || 0,
            cantidadDestino: parseFloat(String(mDesdeIng[3]).replace(',', '.')) || 0,
            articuloDestino: String(mDesdeIng[4]).trim()
        };
    }

    return {
        movOrigenId: mMovOrig ? parseInt(mMovOrig[1], 10) : null,
        reenvasado,
        desdeIngrediente,
        loteAsignado: mLote ? String(mLote[1]).trim() : null,
        sinDuplicarStock
    };
}

/**
 * Normaliza un código de lote manual o sugerido para impresión ZPL y almacenamiento en observaciones.
 */
function sanitizarCodigoLoteMant(raw = '') {
    return String(raw || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9._-]/g, '')
        .slice(0, 24);
}

/**
 * Resuelve la ficha canónica de un artículo (`numero`, `nombre`, `codigo_barras`, `kilos_unidad`, `recordar_fecha_etiqueta`).
 */
async function resolverFichaArticuloMant(db, codigoOBarras) {
    const clean = String(codigoOBarras || '').trim();
    if (!clean) return null;
    const res = await db.query(`
        SELECT
            COALESCE(a.numero, src.articulo_numero, ba.articulo_id) AS numero,
            COALESCE(NULLIF(BTRIM(a.nombre), ''), NULLIF(BTRIM(ba.descripcion_generada), ''), NULLIF(BTRIM(ba.descripcion), ''), NULLIF(BTRIM(src.descripcion), ''), $1) AS nombre,
            COALESCE(NULLIF(BTRIM(a.codigo_barras), ''), NULLIF(BTRIM(src.codigo_barras), ''), NULLIF(BTRIM(ba.codigo_barras), ''), COALESCE(a.numero, src.articulo_numero, ba.articulo_id, $1)) AS codigo_barras,
            COALESCE(NULLIF(src.kilos_unidad, 0), NULLIF(ba.kilos_unidad, 0), 1) AS kilos_unidad,
            COALESCE(src.recordar_fecha_etiqueta, false) AS recordar_fecha_etiqueta,
            (src.articulo_numero IS NOT NULL) AS existe_en_src
        FROM (SELECT $1::text AS code) q
        LEFT JOIN public.articulos a
            ON UPPER(BTRIM(a.numero)) = UPPER(BTRIM(q.code))
            OR (a.codigo_barras IS NOT NULL AND BTRIM(a.codigo_barras) = BTRIM(q.code))
        LEFT JOIN public.stock_real_consolidado src
            ON UPPER(BTRIM(src.articulo_numero)) = UPPER(COALESCE(BTRIM(a.numero), BTRIM(q.code)))
            OR (src.codigo_barras IS NOT NULL AND BTRIM(src.codigo_barras) = BTRIM(q.code))
        LEFT JOIN public.bunker_articulos ba
            ON UPPER(BTRIM(ba.articulo_id)) = UPPER(COALESCE(BTRIM(a.numero), BTRIM(src.articulo_numero), BTRIM(q.code)))
        LIMIT 1
    `, [clean]);
    if (res.rows.length === 0 || !res.rows[0].numero) {
        return {
            numero: clean,
            nombre: clean,
            codigo_barras: clean,
            kilos_unidad: 1,
            recordar_fecha_etiqueta: false,
            existe_en_src: false
        };
    }
    return {
        numero: String(res.rows[0].numero).trim(),
        nombre: String(res.rows[0].nombre || res.rows[0].numero).trim(),
        codigo_barras: String(res.rows[0].codigo_barras || res.rows[0].numero).trim(),
        kilos_unidad: parseFloat(res.rows[0].kilos_unidad) || 1,
        recordar_fecha_etiqueta: Boolean(res.rows[0].recordar_fecha_etiqueta),
        existe_en_src: Boolean(res.rows[0].existe_en_src)
    };
}

/**
 * Resuelve el movimiento original de Mantenimiento que fue cerrado por una `LIBERACION`.
 */
async function resolverMovimientoOrigenDeLiberacion(db, libRow) {
    if (!libRow) return null;
    const meta = parsearMetadatosLiberacionObs(libRow.observaciones);
    if (meta.movOrigenId) {
        const directRes = await db.query(
            `SELECT * FROM public.mantenimiento_movimientos WHERE id = $1 LIMIT 1`,
            [meta.movOrigenId]
        );
        if (directRes.rows.length > 0) return directRes.rows[0];
    }

    const artRef = String(libRow.articulo_numero || '').trim();
    if (!artRef) return null;
    const fallbackRes = await db.query(`
        SELECT *
        FROM public.mantenimiento_movimientos
        WHERE id < $1
          AND estado = 'FINALIZADO'
          AND tipo_movimiento IN ('INGRESO', 'TRASLADO_INTERNO_VENTAS', 'TRASLADO_INTERNO_INGREDIENTES', 'RETORNO_TRATAMIENTO', 'RETIRO_TRATAMIENTO')
          AND UPPER(BTRIM(COALESCE(articulo_numero, ''))) = UPPER(BTRIM($2))
          AND COALESCE(observaciones, '') ILIKE '%[Limpieza: Mantenimiento -> Ventas]%'
        ORDER BY
          CASE WHEN $3::int IS NOT NULL AND id_presupuesto_origen = $3::int THEN 0 ELSE 1 END,
          id DESC
        LIMIT 1
    `, [libRow.id, artRef, libRow.id_presupuesto_origen || null]);
    return fallbackRes.rows[0] || null;
}

/**
 * Extrae `numero_lote_informado`, `sin_datos_etiqueta` y fecha de referencia desde un movimiento origen.
 */
async function extraerDatosEtiquetaOrigen(db, movOrigen) {
    const info = {
        numero_lote_informado: null,
        sin_datos_etiqueta: false,
        motivo_sin_etiqueta: null,
        fecha_referencia: movOrigen?.fecha_movimiento || null
    };
    if (!movOrigen) return info;

    // 1. JSON embebido en observaciones (RETIRO_TRATAMIENTO / RETORNO_TRATAMIENTO)
    const obs = String(movOrigen.observaciones || '');
    const mArr = obs.match(/\[(\{[\s\S]*?\})\]/);
    if (mArr) {
        try {
            const parsed = JSON.parse(mArr[0]);
            const p0 = Array.isArray(parsed) ? parsed[0] : null;
            if (p0 && typeof p0 === 'object') {
                if (p0.numero_lote_informado) info.numero_lote_informado = String(p0.numero_lote_informado).trim();
                if (p0.sin_datos_etiqueta) info.sin_datos_etiqueta = true;
                if (p0.motivo_sin_etiqueta) info.motivo_sin_etiqueta = String(p0.motivo_sin_etiqueta).trim();
            }
        } catch (_) {}
    }

    // 2. ordenes_tratamiento_detalles si tiene id_orden_tratamiento
    if (movOrigen.id_orden_tratamiento) {
        const otRes = await db.query(`
            SELECT numero_lote_informado, COALESCE(sin_datos_etiqueta, false) AS sin_datos_etiqueta, motivo_sin_etiqueta
            FROM public.ordenes_tratamiento_detalles
            WHERE id_orden_tratamiento = $1
            ORDER BY id DESC
            LIMIT 1
        `, [movOrigen.id_orden_tratamiento]);
        if (otRes.rows.length > 0) {
            const d = otRes.rows[0];
            if (!info.numero_lote_informado && d.numero_lote_informado) {
                info.numero_lote_informado = String(d.numero_lote_informado).trim();
            }
            if (d.sin_datos_etiqueta) info.sin_datos_etiqueta = true;
            if (!info.motivo_sin_etiqueta && d.motivo_sin_etiqueta) {
                info.motivo_sin_etiqueta = String(d.motivo_sin_etiqueta).trim();
            }
        }
    }

    // 3. Fecha de factura / presupuesto de origen para ubicar el carro inmediato anterior
    if (movOrigen.id_presupuesto_origen) {
        const pRes = await db.query(
            `SELECT fecha_entrega_real, fecha FROM public.presupuestos WHERE id = $1 LIMIT 1`,
            [movOrigen.id_presupuesto_origen]
        );
        if (pRes.rows.length > 0) {
            info.fecha_referencia = pRes.rows[0].fecha_entrega_real || pRes.rows[0].fecha || info.fecha_referencia;
        }
    }

    return info;
}

/**
 * Actualiza o inserta la etiqueta `[Lote: XXXXX]` en `observaciones` de un movimiento `LIBERACION`.
 */
function upsertMarcaLoteEnObs(obsRaw = '', loteCodigo = '') {
    const limpio = sanitizarCodigoLoteMant(loteCodigo);
    const sinLotePrevio = String(obsRaw || '').replace(/\s*\[Lote:\s*[^\]]+\]/gi, '').trim();
    if (!limpio) return sinLotePrevio;
    return `${sinLotePrevio} [Lote: ${limpio}]`.trim();
}

/**
 * Servicio modular de Higiene Visual para registros en Mantenimiento.
 * @param {object} client - Cliente PostgreSQL transaccional
 * @param {number|string} movimientoId - ID del registro original
 * @param {string} reason - Motivo del cierre (ej: "Mantenimiento -> Ventas")
 */
const cleanUpMaintenanceRecord = async (client, movimientoId, reason) => {
    const updateMov = `
        UPDATE public.mantenimiento_movimientos
        SET estado = 'FINALIZADO',
            observaciones = COALESCE(observaciones, '') || $2
        WHERE id = $1
    `;
    await client.query(updateMov, [movimientoId, ` [Limpieza: ${reason}]`]);
};

/**
 * Escala proporcionalmente el campo `kilos` dentro de un array JSON de check-in RT
 * embebido en `observaciones`, preservando intactos el resto de los campos y texto.
 */
function ajustarKilosJsonObservaciones(obsText = '', factorProporcion = 1) {
    const obs = String(obsText || '');
    if (!obs || !Number.isFinite(factorProporcion) || factorProporcion <= 0) return obs;
    const reArr = /\[\s*\{[\s\S]*?\}\s*\]/;
    const match = obs.match(reArr);
    if (!match) return obs;
    try {
        const arr = JSON.parse(match[0]);
        if (!Array.isArray(arr)) return obs;
        let modificado = false;
        const nuevoArr = arr.map(it => {
            if (it && typeof it === 'object' && it.kilos !== undefined && it.kilos !== null) {
                const k = parseFloat(it.kilos);
                if (Number.isFinite(k) && k > 0) {
                    modificado = true;
                    return { ...it, kilos: Math.max(0.01, Number((k * factorProporcion).toFixed(3))) };
                }
            }
            return it;
        });
        if (!modificado) return obs;
        return obs.replace(match[0], JSON.stringify(nuevoArr));
    } catch (_) {
        return obs;
    }
}

/**
 * Consume parcial o totalmente un movimiento activo de `mantenimiento_movimientos`
 * manteniendo bloqueada la fila con `FOR UPDATE`.
 */
async function consumirOFinalizarMovimientoMantenimientoTx(client, {
    movimientoId,
    cantidadConsumida,
    cerrarLoteCompleto = false,
    motivoCierre = 'Mantenimiento -> Destino',
    notaParcial = ''
}) {
    if (!movimientoId) {
        const cant = round3Mant(parseFloat(cantidadConsumida) || 0);
        return {
            movOrigen: null,
            cerrado: true,
            cantidadBajaMantenimiento: cant,
            cantConsumidaEfectiva: cant,
            remanente: 0
        };
    }

    const res = await client.query(
        `SELECT * FROM public.mantenimiento_movimientos WHERE id = $1 FOR UPDATE`,
        [movimientoId]
    );
    if (res.rows.length === 0) {
        const err = new Error(`Movimiento de Mantenimiento #${movimientoId} no encontrado.`);
        err.statusCode = 404;
        throw err;
    }
    const mov = res.rows[0];
    const estadoUpper = String(mov.estado || '').toUpperCase();
    if (['FINALIZADO', 'REVERTIDO', 'ANULADO'].includes(estadoUpper)) {
        const err = new Error(`El lote en Mantenimiento #${movimientoId} ya no está activo o fue procesado (estado: ${estadoUpper}).`);
        err.statusCode = 409;
        throw err;
    }

    const cantDisponible = round3Mant(parseFloat(mov.cantidad) || 0);
    const cantSolicitada = round3Mant(parseFloat(cantidadConsumida) || 0);
    const cantConsumir = cerrarLoteCompleto
        ? cantDisponible
        : Math.min(cantDisponible, cantSolicitada);
    const remanente = round3Mant(cantDisponible - cantConsumir);

    if (remanente <= 0.0005 || cerrarLoteCompleto) {
        await cleanUpMaintenanceRecord(client, mov.id, motivoCierre);
        return {
            movOrigen: mov,
            cerrado: true,
            cantidadBajaMantenimiento: cantDisponible,
            cantConsumidaEfectiva: cantConsumir,
            remanente: 0
        };
    }

    const factor = cantDisponible > 0 ? (remanente / cantDisponible) : 1;
    let nuevaObs = ajustarKilosJsonObservaciones(String(mov.observaciones || ''), factor);
    if (notaParcial) {
        nuevaObs = `${nuevaObs} [Parcial: ${notaParcial}]`.trim();
    }
    await client.query(
        `UPDATE public.mantenimiento_movimientos
         SET cantidad = $1,
             observaciones = $2,
             fecha_movimiento = fecha_movimiento
         WHERE id = $3`,
        [remanente, nuevaObs, mov.id]
    );

    return {
        movOrigen: mov,
        cerrado: false,
        cantidadBajaMantenimiento: cantConsumir,
        cantConsumidaEfectiva: cantConsumir,
        remanente
    };
}

/**
 * Obtener stock actual en mantenimiento (Cuarentena)
 * Optimizado en 2 fases para evitar costo estimado inflado / JIT de PostgreSQL (< 30 ms).
 */
async function getStockMantenimiento(req, res) {
    try {
        console.log('🔍 [MANTENIMIENTO] Consultando stock en cuartena...');

        // Fase 1: Obtener únicamente movimientos vivos (< 5 ms, sin LATERALs pesados)
        const baseQuery = `
            SELECT
                mm.id,
                mm.id_presupuesto_origen,
                mm.articulo_numero,
                mm.ingrediente_id,
                mm.id_orden_tratamiento,
                mm.cantidad AS stock_mantenimiento,
                mm.fecha_movimiento AS ultima_actualizacion,
                mm.usuario AS usuario_raw,
                mm.tipo_movimiento,
                mm.observaciones,
                mm.historial_tratamientos::text AS historial_tratamientos,
                mm.estado AS transaccion_estado,
                p.factura_id AS presup_factura_id,
                p.comprobante_lomasoft AS presup_comp_lomasoft,
                p.origen_facturacion AS presup_origen_fac,
                p.tipo_comprobante AS presup_tipo_comprobante,
                p.estado AS presup_estado,
                p.origen_numero_factura AS presup_orig_num_fac,
                p.origen_punto_venta AS presup_orig_pto_vta,
                p.id_cliente::text AS presup_cliente_id,
                p.id_ruta AS presup_ruta_id,
                ot.id_cliente::text AS ot_cliente_id,
                ot.id_ruta AS ot_ruta_id,
                ot.fecha_validacion_chofer AS fecha_retiro_origen,
                ot.codigo_qr_hash AS hash,
                COALESCE(c.nombre || ' ' || c.apellido, c.nombre, c.apellido, c.otros, 'Desconocido') AS cliente_nombre,
                i.nombre AS ing_nombre,
                u_resp.nombre_completo AS usuario_nombre
            FROM public.mantenimiento_movimientos mm
            LEFT JOIN public.presupuestos p ON mm.id_presupuesto_origen = p.id
            LEFT JOIN public.ordenes_tratamiento ot ON mm.id_orden_tratamiento = ot.id
            LEFT JOIN public.clientes c ON c.cliente_id::text = COALESCE(p.id_cliente::text, ot.id_cliente::text)
            LEFT JOIN public.ingredientes i ON mm.ingrediente_id = i.id
            LEFT JOIN public.usuarios u_resp ON u_resp.id::text = NULLIF(TRIM(mm.usuario), '')
            WHERE mm.estado IN ('PENDIENTE', 'CONCILIADO', 'BORRADOR', 'EN_TRATAMIENTO')
              AND mm.tipo_movimiento IN ('INGRESO', 'TRASLADO_INTERNO_VENTAS', 'TRASLADO_INTERNO_INGREDIENTES', 'RETORNO_TRATAMIENTO', 'RETIRO_TRATAMIENTO')
              AND mm.cantidad > 0
            ORDER BY mm.fecha_movimiento DESC
        `;

        const baseRes = await pool.query(baseQuery);
        const baseRows = baseRes.rows;

        if (baseRows.length === 0) {
            return res.json([]);
        }

        // Fase 2: Enriquecimiento en lote únicamente para los N movimientos vivos
        const movIds = [];
        const presupIdsSet = new Set();
        const presupFacturaIdsSet = new Set();
        const artUpperSet = new Set();
        const artRawSet = new Set();
        const origNumsSet = new Set();
        const otIdsSet = new Set();

        for (const r of baseRows) {
            movIds.push(Number(r.id));
            if (r.id_presupuesto_origen) presupIdsSet.add(Number(r.id_presupuesto_origen));
            if (r.presup_factura_id) presupFacturaIdsSet.add(Number(r.presup_factura_id));
            if (r.id_orden_tratamiento) otIdsSet.add(Number(r.id_orden_tratamiento));
            if (r.articulo_numero && String(r.articulo_numero).trim() !== '') {
                const raw = String(r.articulo_numero).trim();
                artRawSet.add(raw);
                artUpperSet.add(raw.toUpperCase());
            }
            const esRetiro = r.presup_tipo_comprobante === 'Orden de Retiro'
                || ['Orden de Retiro', 'Administrativa NC'].includes(r.presup_estado);
            if (esRetiro && r.presup_orig_num_fac && String(r.presup_orig_num_fac).trim() !== '') {
                origNumsSet.add(String(r.presup_orig_num_fac).trim());
            }
        }

        const presupIds = Array.from(presupIdsSet);
        const presupIdsText = presupIds.map((x) => String(x));
        const artUppers = Array.from(artUpperSet);
        const artRaws = Array.from(artRawSet);
        const origNums = Array.from(origNumsSet);
        const otIds = Array.from(otIdsSet);

        const emptyPromise = Promise.resolve({ rows: [] });

        const [
            artRes,
            stockRes,
            concRes,
            tratRes,
            emisionNcRes,
            orRetiroRes,
            origPresRes,
            origFacRes,
            otDetallesRes,
            evCountRes
        ] = await Promise.all([
            artUppers.length > 0
                ? pool.query(
                    `SELECT numero, nombre, codigo_barras
                     FROM public.articulos
                     WHERE UPPER(BTRIM(numero)) = ANY($1::text[])
                        OR (codigo_barras IS NOT NULL AND BTRIM(codigo_barras) = ANY($2::text[]))`,
                    [artUppers, artRaws]
                )
                : emptyPromise,
            artUppers.length > 0
                ? pool.query(
                    `SELECT articulo_numero, codigo_barras, stock_lomasoft, stock_movimientos, stock_ajustes, kilos_unidad
                     FROM public.stock_real_consolidado
                     WHERE UPPER(BTRIM(articulo_numero)) = ANY($1::text[])
                        OR (codigo_barras IS NOT NULL AND BTRIM(codigo_barras) = ANY($2::text[]))`,
                    [artUppers, artRaws]
                )
                : emptyPromise,
            pool.query(
                `SELECT mci.id_movimiento_origen, mc.nro_comprobante_externo, mc.tipo_comprobante, mc.fecha_comprobante
                 FROM public.mantenimiento_conciliacion_items mci
                 JOIN public.mantenimiento_conciliaciones mc ON mc.id = mci.id_conciliacion
                 WHERE mci.id_movimiento_origen = ANY($1::int[])
                 ORDER BY mc.fecha_comprobante DESC`,
                [movIds]
            ),
            pool.query(
                `SELECT tti.id_movimiento_origen, tti.articulo_numero, tti.ingrediente_id, tti.id_cliente_origen::text AS id_cliente_origen,
                        tt.id AS tratamiento_id, tt.estado AS tratamiento_estado, tt.tipo_tratamiento
                 FROM public.mantenimiento_tratamientos tt
                 JOIN public.mantenimiento_tratamientos_items tti ON tti.id_tratamiento = tt.id
                 WHERE tt.estado IN ('ARMANDO', 'EN_CUARENTENA', 'EN_ACONDICIONAMIENTO')`
            ),
            pool.query(
                `SELECT id, id_presupuesto_origen, articulo_numero, observaciones
                 FROM public.mantenimiento_movimientos
                 WHERE tipo_movimiento = 'EMISION_NC'
                   AND estado IS DISTINCT FROM 'ANULADO'
                   AND estado IS DISTINCT FROM 'REVERTIDO'
                   AND (
                       ($1::int[] IS NOT NULL AND cardinality($1::int[]) > 0 AND id_presupuesto_origen = ANY($1::int[]))
                       OR observaciones LIKE ANY($2::text[])
                   )
                 ORDER BY id DESC`,
                [presupIds, movIds.map((id) => `%[MovID: ${id}]%`)]
            ),
            presupIds.length > 0
                ? pool.query(
                    `SELECT id, origen_numero_factura, tipo_comprobante, estado
                     FROM public.presupuestos
                     WHERE (tipo_comprobante = 'Orden de Retiro' OR estado IN ('Orden de Retiro', 'Administrativa NC'))
                       AND (
                           id = ANY($1::int[])
                           OR origen_numero_factura = ANY($2::text[])
                           OR origen_numero_factura IN (
                               SELECT cbte_nro::text
                               FROM public.factura_facturas
                               WHERE presupuesto_id = ANY($1::int[])
                                 AND cbte_nro IS NOT NULL
                           )
                       )
                     ORDER BY id DESC`,
                    [presupIds, presupIdsText]
                )
                : emptyPromise,
            origNums.length > 0
                ? pool.query(
                    `SELECT id, comprobante_lomasoft, factura_id, origen_facturacion
                     FROM public.presupuestos
                     WHERE id::text = ANY($1::text[])
                     ORDER BY id DESC`,
                    [origNums]
                )
                : emptyPromise,
            origNums.length > 0
                ? pool.query(
                    `SELECT f_orig.pto_vta, f_orig.cbte_nro, f_orig.cliente_id::text AS cliente_id,
                            p_orig.id AS p_id, p_orig.comprobante_lomasoft, p_orig.factura_id, p_orig.origen_facturacion
                     FROM public.factura_facturas f_orig
                     JOIN public.presupuestos p_orig ON p_orig.id = f_orig.presupuesto_id
                     WHERE f_orig.tipo_cbte IN (1, 6, 11)
                       AND f_orig.cbte_nro IS NOT NULL
                       AND f_orig.cbte_nro::text = ANY($1::text[])
                     ORDER BY p_orig.id DESC`,
                    [origNums]
                )
                : emptyPromise,
            otIds.length > 0
                ? pool.query(
                    `SELECT d.id_orden_tratamiento,
                            d.articulo_numero_sugerido,
                            d.articulo_descripcion_sugerida,
                            d.articulo_origen_sugerencia,
                            d.codigo_articulo_informado,
                            d.numero_lote_informado,
                            COALESCE(d.sin_datos_etiqueta, false) AS sin_datos_etiqueta,
                            d.motivo_sin_etiqueta,
                            COALESCE(d.tipo_bulto, 'Bolsa') AS tipo_bulto,
                            COALESCE(ba.kilos_unidad, src.kilos_unidad) AS sugerido_kilos_unidad
                     FROM public.ordenes_tratamiento_detalles d
                     LEFT JOIN public.bunker_articulos ba
                         ON d.articulo_numero_sugerido IS NOT NULL
                        AND UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(d.articulo_numero_sugerido))
                     LEFT JOIN public.stock_real_consolidado src
                         ON d.articulo_numero_sugerido IS NOT NULL
                        AND UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(d.articulo_numero_sugerido))
                     WHERE d.id_orden_tratamiento = ANY($1::int[])
                     ORDER BY d.id DESC`,
                    [otIds]
                )
                : emptyPromise,
            otIds.length > 0
                ? pool.query(
                    `SELECT id_orden_tratamiento,
                            COUNT(*) FILTER (WHERE tipo_media = 'foto')::int AS fotos,
                            COUNT(*) FILTER (WHERE tipo_media = 'video')::int AS videos,
                            COUNT(*)::int AS total
                     FROM public.retiros_evidencias
                     WHERE activo = true AND id_orden_tratamiento = ANY($1::int[])
                     GROUP BY id_orden_tratamiento`,
                    [otIds]
                )
                : emptyPromise
        ]);

        const evCountByOrdenId = new Map();
        for (const evc of evCountRes.rows) {
            evCountByOrdenId.set(Number(evc.id_orden_tratamiento), {
                fotos: Number(evc.fotos || 0),
                videos: Number(evc.videos || 0),
                total: Number(evc.total || 0)
            });
        }

        const otDetalleByOrdenId = new Map();
        for (const otd of otDetallesRes.rows) {
            const oid = Number(otd.id_orden_tratamiento);
            if (!otDetalleByOrdenId.has(oid)) otDetalleByOrdenId.set(oid, otd);
        }

        // Indexar Artículos y Stock
        const artByUpper = new Map();
        const artByBarcode = new Map();
        for (const a of artRes.rows) {
            if (a.numero) artByUpper.set(String(a.numero).trim().toUpperCase(), a);
            if (a.codigo_barras) artByBarcode.set(String(a.codigo_barras).trim(), a);
        }

        const stockByUpper = new Map();
        const stockByBarcode = new Map();
        for (const s of stockRes.rows) {
            if (s.articulo_numero) stockByUpper.set(String(s.articulo_numero).trim().toUpperCase(), s);
            if (s.codigo_barras) stockByBarcode.set(String(s.codigo_barras).trim(), s);
        }

        const resolveArt = (codigo) => {
            if (!codigo) return null;
            const c = String(codigo).trim();
            return artByUpper.get(c.toUpperCase()) || artByBarcode.get(c) || null;
        };
        const resolveStock = (codigo) => {
            if (!codigo) return null;
            const c = String(codigo).trim();
            return stockByUpper.get(c.toUpperCase()) || stockByBarcode.get(c) || null;
        };

        // Conciliaciones por movId
        const concByMovId = new Map();
        for (const c of concRes.rows) {
            const k = Number(c.id_movimiento_origen);
            if (!concByMovId.has(k)) concByMovId.set(k, c);
        }

        // Indexar p_padre y or_retiro
        const origPresByIdStr = new Map();
        for (const op of origPresRes.rows) {
            origPresByIdStr.set(String(op.id), op);
        }

        const resolverPadre = (r) => {
            const esRetiro = r.presup_tipo_comprobante === 'Orden de Retiro'
                || ['Orden de Retiro', 'Administrativa NC'].includes(r.presup_estado);
            if (!esRetiro || !r.presup_orig_num_fac) return null;
            const ref = String(r.presup_orig_num_fac).trim();
            if (!ref) return null;
            if (origPresByIdStr.has(ref)) return origPresByIdStr.get(ref);
            const ptoTrim = r.presup_orig_pto_vta ? String(r.presup_orig_pto_vta).trim() : '';
            const ptoInt = /^\d+$/.test(ptoTrim) ? parseInt(ptoTrim, 10) : null;
            return origFacRes.rows.find((f) => {
                if (String(f.cbte_nro) !== ref) return false;
                if (ptoInt !== null && Number(f.pto_vta) === ptoInt) return true;
                return f.cliente_id && r.presup_cliente_id && f.cliente_id === r.presup_cliente_id;
            }) || null;
        };

        const resolverOrRetiroId = (r) => {
            if (!r.id_presupuesto_origen) return null;
            const pid = Number(r.id_presupuesto_origen);
            const exact = orRetiroRes.rows.find((o) => Number(o.id) === pid);
            if (exact) return Number(exact.id);
            const byRef = orRetiroRes.rows.find((o) => o.origen_numero_factura !== null);
            return byRef ? Number(byRef.id) : null;
        };

        // Recolectar facturas candidatas para NC (EMISION_NC + factura_facturas externas)
        const emisionNcFacIdsSet = new Set();
        const emisionNcParsed = emisionNcRes.rows.map((e) => {
            const obs = String(e.observaciones || '');
            const mNc = obs.match(/\[NC Generada ID:\s*(\d+)\]/);
            const mMov = obs.match(/\[MovID:\s*(\d+)\]/);
            const ncFacId = mNc ? Number(mNc[1]) : null;
            const targetMovId = mMov ? Number(mMov[1]) : null;
            if (ncFacId) emisionNcFacIdsSet.add(ncFacId);
            return { ...e, ncFacId, targetMovId };
        });

        const ncPresupIdsSet = new Set(presupIds);
        const orRetiroIdByMov = new Map();
        for (const r of baseRows) {
            const orId = resolverOrRetiroId(r);
            orRetiroIdByMov.set(Number(r.id), orId);
            if (orId) ncPresupIdsSet.add(orId);
        }

        const candidateFacIds = Array.from(new Set([...emisionNcFacIdsSet, ...presupFacturaIdsSet]));
        const candidatePresupIds = Array.from(ncPresupIdsSet);

        let facturasList = [];
        let facturaItemsByFacId = new Map();
        if (candidateFacIds.length > 0 || candidatePresupIds.length > 0) {
            const facRes = await pool.query(
                `SELECT id, tipo_cbte, pto_vta, cbte_nro, fecha_emision, estado, cae, presupuesto_id
                 FROM public.factura_facturas
                 WHERE COALESCE(UPPER(estado), '') NOT IN ('ANULADA', 'RECHAZADA')
                   AND (
                       ($1::bigint[] IS NOT NULL AND cardinality($1::bigint[]) > 0 AND id = ANY($1::bigint[]))
                       OR (
                           tipo_cbte IN (3, 8, 13)
                           AND $2::int[] IS NOT NULL AND cardinality($2::int[]) > 0
                           AND presupuesto_id = ANY($2::int[])
                       )
                   )
                 ORDER BY id DESC`,
                [candidateFacIds, candidatePresupIds]
            );
            facturasList = facRes.rows;

            if (facturasList.length > 0) {
                const fIds = facturasList.map((f) => Number(f.id));
                const ffiRes = await pool.query(
                    `SELECT factura_id, articulo_id
                     FROM public.factura_factura_items
                     WHERE factura_id = ANY($1::bigint[])`,
                    [fIds]
                );
                for (const fi of ffiRes.rows) {
                    const fid = Number(fi.factura_id);
                    if (!facturaItemsByFacId.has(fid)) facturaItemsByFacId.set(fid, []);
                    facturaItemsByFacId.get(fid).push(fi);
                }
            }
        }

        const facturaById = new Map(facturasList.map((f) => [Number(f.id), f]));

        // Solo si existen NCs con cbte_nro y artículos asociados, chequear reingresos previos en stock_ventas_movimientos
        const ncsConNumero = facturasList.filter((f) => f.cbte_nro !== null && f.cbte_nro !== undefined);
        const svmReingresosPorSkuUpper = new Map();
        if (ncsConNumero.length > 0 && artUppers.length > 0) {
            const canonicalUppers = Array.from(new Set([
                ...artUppers,
                ...artRes.rows.map((a) => String(a.numero || '').trim().toUpperCase()).filter(Boolean)
            ]));
            const svmRes = await pool.query(
                `SELECT UPPER(BTRIM(articulo_numero)) AS sku_u, observaciones
                 FROM public.stock_ventas_movimientos
                 WHERE UPPER(BTRIM(articulo_numero)) = ANY($1::text[])
                   AND LOWER(COALESCE(origen_ingreso, '')) = 'facturacion'
                   AND LOWER(COALESCE(tipo, '')) IN ('ingreso', 'reversion', 'devolucion')`,
                [canonicalUppers]
            );
            for (const sRow of svmRes.rows) {
                if (!svmReingresosPorSkuUpper.has(sRow.sku_u)) svmReingresosPorSkuUpper.set(sRow.sku_u, []);
                svmReingresosPorSkuUpper.get(sRow.sku_u).push(String(sRow.observaciones || '').toLowerCase());
            }
        }

        const itemCoincideEnFactura = (facId, r, artObj) => {
            if (!r.articulo_numero) return true;
            const items = facturaItemsByFacId.get(Number(facId)) || [];
            const movArtU = String(r.articulo_numero).trim().toUpperCase();
            const artNumU = artObj && artObj.numero ? String(artObj.numero).trim().toUpperCase() : null;
            const artBar = artObj && artObj.codigo_barras ? String(artObj.codigo_barras).trim() : null;
            return items.some((fi) => {
                if (!fi.articulo_id) return false;
                const fiRaw = String(fi.articulo_id).trim();
                const fiU = fiRaw.toUpperCase();
                return fiU === movArtU || (artNumU && fiU === artNumU) || (artBar && fiRaw === artBar);
            });
        };

        const emisionArtMatches = (em, r, artObj) => {
            if (!em.articulo_numero || !r.articulo_numero) return false;
            const eRaw = String(em.articulo_numero).trim();
            const eU = eRaw.toUpperCase();
            const rU = String(r.articulo_numero).trim().toUpperCase();
            if (eU === rU) return true;
            if (artObj && artObj.numero && eU === String(artObj.numero).trim().toUpperCase()) return true;
            if (artObj && artObj.codigo_barras && eRaw === String(artObj.codigo_barras).trim()) return true;
            return false;
        };

        const ensamblados = baseRows.map((r) => {
            const movId = Number(r.id);
            const artObj = resolveArt(r.articulo_numero);
            const stkObj = resolveStock(r.articulo_numero);
            const pPadre = resolverPadre(r);
            const orRetiroId = orRetiroIdByMov.get(movId) || null;
            const clienteIdFinal = r.presup_cliente_id || r.ot_cliente_id || null;
            const ncConc = concByMovId.get(movId) || null;

            let origenFacturacion = null;
            if ((r.presup_comp_lomasoft && r.presup_comp_lomasoft.trim() !== '')
                || (pPadre && pPadre.comprobante_lomasoft && pPadre.comprobante_lomasoft.trim() !== '')) {
                origenFacturacion = 'LOMASOFT';
            } else if (r.presup_factura_id || (pPadre && pPadre.factura_id)) {
                origenFacturacion = 'LAMDA';
            } else {
                origenFacturacion = r.presup_origen_fac || (pPadre ? pPadre.origen_facturacion : null) || null;
            }

            // Buscar candidatos de NC combinando EMISION_NC y factura_facturas externa
            const candidatosNc = [];
            for (const f of facturasList) {
                const emMatch = emisionNcParsed.find((em) => (
                    em.ncFacId === Number(f.id)
                    && (
                        em.targetMovId === movId
                        || (r.id_presupuesto_origen && Number(em.id_presupuesto_origen) === Number(r.id_presupuesto_origen)
                            && emisionArtMatches(em, r, artObj)
                            && Number(em.id) > movId)
                    )
                ));
                if (emMatch) {
                    candidatosNc.push({ fac: f, ncOrigen: 'MANTENIMIENTO', prioEm: 1 });
                    continue;
                }
                const esNcCbte = [3, 8, 13].includes(Number(f.tipo_cbte));
                if (esNcCbte) {
                    const linkPres = (r.presup_factura_id && Number(f.id) === Number(r.presup_factura_id))
                        || (r.id_presupuesto_origen && Number(f.presupuesto_id) === Number(r.id_presupuesto_origen))
                        || (orRetiroId && Number(f.presupuesto_id) === Number(orRetiroId));
                    if (linkPres && itemCoincideEnFactura(f.id, r, artObj)) {
                        candidatosNc.push({ fac: f, ncOrigen: 'FACTURACION_EXTERNA', prioEm: 0 });
                    }
                }
            }

            candidatosNc.sort((a, b) => {
                if (b.prioEm !== a.prioEm) return b.prioEm - a.prioEm;
                const aOk = ((a.fac.cae && String(a.fac.cae).trim() !== '') || ['APROBADA', 'APROBADA_LOCAL'].includes(a.fac.estado)) ? 1 : 0;
                const bOk = ((b.fac.cae && String(b.fac.cae).trim() !== '') || ['APROBADA', 'APROBADA_LOCAL'].includes(b.fac.estado)) ? 1 : 0;
                if (bOk !== aOk) return bOk - aOk;
                return Number(b.fac.id) - Number(a.fac.id);
            });

            const ncBest = candidatosNc[0] || null;
            const ff = ncBest ? ncBest.fac : null;
            const ncCompletado = Boolean(ff && ((ff.cae && String(ff.cae).trim() !== '') || ['APROBADA', 'APROBADA_LOCAL'].includes(ff.estado)));
            const estadoNc = ncCompletado ? 'COMPLETADO' : (ff && ff.estado ? 'BORRADOR' : 'DISPONIBLE');
            const estadoFinal = (ncConc && ncConc.nro_comprobante_externo) || ncCompletado ? 'CONCILIADO' : r.transaccion_estado;

            let ncNro = ncConc ? ncConc.nro_comprobante_externo : null;
            if (!ncNro && ff && ff.cbte_nro !== null && ff.cbte_nro !== undefined) {
                ncNro = `${String(ff.pto_vta || 0).padStart(4, '0')}-${String(ff.cbte_nro).padStart(8, '0')}`;
            }

            let ncTipo = ncConc ? ncConc.tipo_comprobante : null;
            if (!ncTipo && ff) {
                const tc = Number(ff.tipo_cbte);
                ncTipo = tc === 3 ? 'NC A' : (tc === 8 ? 'NC B' : (tc === 13 ? 'NC C' : 'NC'));
            }

            const ncFecha = ncConc && ncConc.fecha_comprobante
                ? String(ncConc.fecha_comprobante)
                : (ff && ff.fecha_emision ? (ff.fecha_emision instanceof Date ? ff.fecha_emision.toISOString().slice(0, 10) : String(ff.fecha_emision)) : null);

            let ncYaReintegroStock = false;
            if (ff && ff.cbte_nro !== null && ff.cbte_nro !== undefined && r.articulo_numero) {
                const skuCanonU = String((artObj && artObj.numero) || r.articulo_numero).trim().toUpperCase();
                const obsList = svmReingresosPorSkuUpper.get(skuCanonU) || [];
                const ptoRaw = String(ff.pto_vta || 0);
                const cbtRaw = String(ff.cbte_nro);
                const ptoPad = ptoRaw.padStart(4, '0');
                const cbtPad = cbtRaw.padStart(8, '0');
                const pat1 = `#${ptoRaw}-${cbtRaw}`.toLowerCase();
                const pat2 = `${ptoPad}-${cbtPad}`.toLowerCase();
                ncYaReintegroStock = obsList.some((obs) => obs.includes(pat1) || obs.includes(pat2));
            }

            // Tratamiento activo
            const ttoMatch = tratRes.rows.find((t) => {
                if (t.id_movimiento_origen !== null && t.id_movimiento_origen !== undefined) {
                    return Number(t.id_movimiento_origen) === movId;
                }
                const sameItem = r.articulo_numero
                    ? t.articulo_numero === r.articulo_numero
                    : (t.articulo_numero === null && Number(t.ingrediente_id) === Number(r.ingrediente_id));
                const sameCli = clienteIdFinal ? t.id_cliente_origen === clienteIdFinal : (t.id_cliente_origen === null);
                return sameItem && sameCli;
            }) || null;

            const usuarioClean = r.usuario_raw && String(r.usuario_raw).trim() !== '' ? String(r.usuario_raw).trim() : null;
            const otDet = r.id_orden_tratamiento ? (otDetalleByOrdenId.get(Number(r.id_orden_tratamiento)) || null) : null;
            const evCounts = r.id_orden_tratamiento ? (evCountByOrdenId.get(Number(r.id_orden_tratamiento)) || null) : null;

            return {
                id: movId,
                id_presupuesto_origen: r.id_presupuesto_origen,
                origen_facturacion: origenFacturacion,
                articulo_numero: r.articulo_numero,
                articulo_sugerido_numero: otDet ? (otDet.articulo_numero_sugerido || null) : null,
                articulo_sugerido_descripcion: otDet ? (otDet.articulo_descripcion_sugerida || null) : null,
                articulo_sugerido_origen: otDet ? (otDet.articulo_origen_sugerencia || null) : null,
                articulo_sugerido_kilos_unidad: (otDet && otDet.sugerido_kilos_unidad !== null && otDet.sugerido_kilos_unidad !== undefined) ? Number(otDet.sugerido_kilos_unidad) : null,
                codigo_articulo_informado: otDet ? (otDet.codigo_articulo_informado || null) : null,
                numero_lote_informado: otDet ? (otDet.numero_lote_informado || null) : null,
                sin_datos_etiqueta: otDet ? Boolean(otDet.sin_datos_etiqueta) : false,
                motivo_sin_etiqueta: otDet ? (otDet.motivo_sin_etiqueta || null) : null,
                tipo_bulto: otDet ? (otDet.tipo_bulto || 'Bolsa') : null,
                evidencias_fotos_count: evCounts ? evCounts.fotos : 0,
                evidencias_videos_count: evCounts ? evCounts.videos : 0,
                evidencias_count: evCounts ? evCounts.total : 0,
                ingrediente_id: r.ingrediente_id,
                id_orden_tratamiento: r.id_orden_tratamiento,
                hash: r.hash,
                descripcion: (artObj && artObj.nombre) || r.ing_nombre || r.articulo_numero || (r.ingrediente_id !== null ? String(r.ingrediente_id) : null),
                stock_mantenimiento: r.stock_mantenimiento,
                stock_lomasoft: stkObj ? stkObj.stock_lomasoft : null,
                stock_movimientos: stkObj ? stkObj.stock_movimientos : null,
                stock_ajustes: stkObj ? stkObj.stock_ajustes : null,
                ultima_actualizacion: r.ultima_actualizacion,
                tipo_movimiento: r.tipo_movimiento,
                usuario_id: usuarioClean,
                usuario: r.usuario_nombre || usuarioClean || 'SISTEMA',
                historial_tratamientos: r.historial_tratamientos,
                origen_ruta_id: r.presup_ruta_id !== null && r.presup_ruta_id !== undefined ? r.presup_ruta_id : r.ot_ruta_id,
                fecha_retiro_origen: r.fecha_retiro_origen,
                kilos_unidad: stkObj && stkObj.kilos_unidad !== null && stkObj.kilos_unidad !== undefined ? stkObj.kilos_unidad : 1,
                cliente_id: clienteIdFinal,
                estado: estadoFinal,
                cliente_nombre: r.cliente_nombre,
                nc_nro: ncNro,
                nc_tipo: ncTipo,
                nc_fecha: ncFecha,
                nc_id: ff ? String(ff.id) : null,
                nc_cae: ff ? ff.cae : null,
                nc_origen: ncBest ? ncBest.ncOrigen : null,
                nc_ya_reintegro_stock: ncYaReintegroStock,
                estado_nc: estadoNc,
                tratamiento_estado: ttoMatch ? ttoMatch.tratamiento_estado : null,
                tratamiento_id: ttoMatch ? ttoMatch.tratamiento_id : null,
                tipo_tratamiento: ttoMatch ? ttoMatch.tipo_tratamiento : null,
                observaciones: r.observaciones,
                id_orden_retiro: orRetiroId
            };
        });

        res.json(ensamblados);

    } catch (error) {
        console.error('❌ [MANTENIMIENTO] Error al obtener stock:', error.message);
        res.status(500).json({ error: error.message });
    }
}

/**
 * Obtener historial de movimientos de mantenimiento
 */
/**
 * Obtener historial de movimientos de mantenimiento
 */
async function getHistorialMantenimiento(req, res) {
    try {
        const limit = req.query.limit || 50;
        const ocultarAnulados = req.query.ocultar_anulados === 'true';

        // 1. Obtener historial base (Sin Joins complejos que fallen)
        let query = `
            SELECT 
                mm.id,
                mm.articulo_numero,
                COALESCE(a.nombre, i.nombre, mm.articulo_numero, mm.ingrediente_id::text) AS articulo_nombre,
                mm.cantidad,
                COALESCE(u.nombre_completo, NULLIF(TRIM(mm.usuario), ''), 'SISTEMA') AS usuario,
                mm.tipo_movimiento,
                mm.observaciones,
                mm.fecha_movimiento,
                mm.estado
            FROM public.mantenimiento_movimientos mm
            LEFT JOIN public.articulos a ON (mm.articulo_numero = a.numero OR mm.articulo_numero = a.codigo_barras)
            LEFT JOIN public.ingredientes i ON mm.ingrediente_id = i.id
            LEFT JOIN public.usuarios u ON u.id::text = mm.usuario::text
        `;

        if (ocultarAnulados) {
            query += " WHERE mm.estado != 'REVERTIDO' ";
        }

        query += ` ORDER BY mm.fecha_movimiento DESC LIMIT $1`;

        const result = await pool.query(query, [limit]);
        const rows = result.rows;

        // 2. Enriquecimiento manual en JS (Mucho más seguro que SQL Regex)
        // Extraemos IDs de ingredientes de las observaciones
        const ingredientIds = new Set();
        const rowsToEnrich = [];

        rows.forEach(row => {
            if (row.tipo_movimiento === 'TRANSF_INGREDIENTE' && row.observaciones) {
                const match = row.observaciones.match(/ID: (\d+)/);
                if (match && match[1]) {
                    const id = parseInt(match[1]);
                    ingredientIds.add(id);
                    // Guardamos referencia temp para luego asignar
                    row._tempIngId = id;
                }
            }
        });

        // 3. Consultar Ingredientes si hay alguno
        let ingredientesMap = {};
        if (ingredientIds.size > 0) {
            const idsArray = Array.from(ingredientIds);
            const ingQuery = `
                SELECT 
                    i.id, 
                    i.nombre, 
                    i.codigo, 
                    s.nombre as sector_nombre,
                    s.descripcion as sector_descripcion
                FROM public.ingredientes i
                LEFT JOIN public.sectores_ingredientes s ON i.sector_id = s.id
                WHERE i.id = ANY($1::int[])
            `;
            const ingResult = await pool.query(ingQuery, [idsArray]);

            // Función auxiliar inline para extraer letra (replicada de guardadoIngredientes.js)
            const extraerLetra = (desc, nombre) => {
                if (desc) {
                    const match = desc.match(/["']([^"']+)["']/);
                    if (match && match[1]) return match[1].toUpperCase();
                }
                if (nombre) {
                    const matchNombre = nombre.match(/Sector\s*["']?([A-Z0-9]{1,2})["']?/i);
                    if (matchNombre && matchNombre[1]) return matchNombre[1].toUpperCase();
                }
                return null;
            };

            ingResult.rows.forEach(ing => {
                // Procesamos el sector para dejar solo la letra (o el nombre si falla)
                ing.sector_letra = extraerLetra(ing.sector_descripcion, ing.sector_nombre) || ing.sector_nombre;
                ingredientesMap[ing.id] = ing;
            });
        }

        // 4. Enriquecer LIBERACION con artículo destino (reenvasado) y lote asignado (consulta en lote)
        const skusDestinoSet = new Set();
        const parsedLibById = new Map();
        rows.forEach(row => {
            if (row.tipo_movimiento === 'LIBERACION') {
                const parsed = parsearMetadatosLiberacionObs(row.observaciones);
                parsedLibById.set(row.id, parsed);
                if (parsed.reenvasado && parsed.reenvasado.articuloDestino) {
                    skusDestinoSet.add(parsed.reenvasado.articuloDestino.toUpperCase());
                }
            }
        });

        const artDestMap = new Map();
        if (skusDestinoSet.size > 0) {
            const destRes = await pool.query(`
                SELECT
                    a.numero,
                    a.nombre,
                    a.codigo_barras,
                    COALESCE(NULLIF(src.kilos_unidad, 0), 1) AS kilos_unidad
                FROM public.articulos a
                LEFT JOIN public.stock_real_consolidado src ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(a.numero))
                WHERE UPPER(BTRIM(a.numero)) = ANY($1::text[])
            `, [Array.from(skusDestinoSet)]);
            for (const d of destRes.rows) {
                artDestMap.set(String(d.numero).trim().toUpperCase(), d);
            }
        }

        // 5. Mezclar resultados
        const finalRows = rows.map(row => {
            if (row._tempIngId && ingredientesMap[row._tempIngId]) {
                const ing = ingredientesMap[row._tempIngId];
                return {
                    ...row,
                    ingrediente_id: ing.id,
                    ingrediente_nombre: ing.nombre,
                    ingrediente_codigo: ing.codigo,
                    ingrediente_sector: ing.sector_letra // Enviamos la letra procesada
                };
            }
            if (row.tipo_movimiento === 'LIBERACION') {
                const parsed = parsedLibById.get(row.id) || {};
                const destKey = parsed.reenvasado?.articuloDestino
                    ? parsed.reenvasado.articuloDestino.toUpperCase()
                    : null;
                const destObj = destKey ? artDestMap.get(destKey) : null;
                return {
                    ...row,
                    articulo_destino_numero: destObj ? destObj.numero : (parsed.reenvasado?.articuloDestino || row.articulo_numero),
                    articulo_destino_nombre: destObj ? destObj.nombre : row.articulo_nombre,
                    articulo_destino_codigo_barras: destObj ? destObj.codigo_barras : null,
                    cantidad_destino: parsed.reenvasado?.cantidadDestino || parseFloat(row.cantidad) || 1,
                    lote_asignado: parsed.loteAsignado || null
                };
            }
            return row;
        });

        res.json(finalRows);

    } catch (error) {
        console.error('❌ [MANTENIMIENTO] Error al obtener historial:', error.message);
        res.status(500).json({ error: error.message });
    }
}

/**
 * Motor de Diagnóstico "Vigía Auditor"
 * Busca comprobantes candidatos y genera un diagnóstico detallado comparativo.
 */
async function diagnosticoVigiaAuditor(req, res) {
    const debugLog = [];

    try {
        const { cliente, articulo, cantidad, fecha } = req.query;
        const fechaRef = fecha || new Date().toISOString().split('T')[0];
        const cantidadLocal = parseFloat(cantidad || 0);

        console.log(`👁️ [VIGIA AUDITOR] Analizando candidato: Cliente=${cliente}, Art=${articulo}, Cant=${cantidadLocal}, Fecha=${fechaRef}`);
        debugLog.push(`Inicio Vigía: ${new Date().toISOString()}`);

        if (!cliente || !articulo) {
            return res.status(400).json({ error: 'Faltan parámetros requeridos', debug: { log: debugLog } });
        }

        const baseUrl = 'https://api.lamdaser.com/devoluciones';
        const url = new URL(baseUrl);
        url.searchParams.append('cliente', cliente);
        url.searchParams.append('articulo', articulo);
        
        // [VIGÍA DEPURADOR TICKET 18] - Forzamos envío de cantidad en negativo para Lomas Soft
        const cantidadNegativa = -Math.abs(cantidadLocal);
        url.searchParams.append('cantidad', cantidadNegativa);
        
        console.log(`[VIGÍA TICKET 18] Enviando a Lomas Soft -> URL: ${url.toString()} | Cantidad con Signo Enviada: ${cantidadNegativa}`);
        debugLog.push(`Enviando URL: ${url.toString()} | Cantidad con Signo: ${cantidadNegativa}`);

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);

        const response = await fetch(url.toString(), {
            signal: controller.signal,
            headers: { 'Accept': 'application/json' }
        });
        clearTimeout(timeout);

        if (!response.ok) {
            throw new Error(`Tunnel respondió ${response.status}: ${response.statusText}`);
        }

        const data = await response.json();
        let resultados = Array.isArray(data) ? data : (data.data || []);

        console.log(`[VIGÍA TICKET 18] Resultados crudos obtenidos de Lomas Soft: ${resultados.length}`);
        resultados.forEach((r, idx) => {
            const montoCrudo = r.cantidad || r.item_cantidad || r.importe_total || r.imp_neto || 0;
            console.log(`[VIGÍA TICKET 18] Crudo #${idx + 1} -> Comprobante: ${r.punto_venta}-${r.numero_comprobante} | Desc: ${r.articulo || r.item_descripcion} | Monto Crudo (Signo): ${montoCrudo}`);
        });

        debugLog.push(`Resultados crudos de Lomasoft: ${resultados.length}`);

        // O.T. 1 - FILTRO DE NCs "LIBRES"
        // Buscar Notas de Crédito que ya hemos conciliado para ignorarlas en los resultados
        // REGLA: Una nota de crédito puede tener varios artículos devueltos. 
        // Solo ignoramos la clave compuesta (Comprobante + Articulo)
        let itemsYaConciliados = new Set();
        try {
            const queryConciliadas = `
                SELECT mc.nro_comprobante_externo, mci.articulo_numero 
                FROM public.mantenimiento_conciliaciones mc
                JOIN public.mantenimiento_conciliacion_items mci ON mc.id = mci.id_conciliacion
                WHERE mc.id_cliente = $1
            `;
            const resultConciliadas = await pool.query(queryConciliadas, [cliente]);
            resultConciliadas.rows.forEach(row => {
                // Creamos una firma única combinando Nro Comprobante y Código Original Articulo
                // Ojo: En afip/lomasoft r.articulo es la descripcion, pero r.item_descripcion es tambien la descripción.
                // Necesitamos chequear el item de Lomasoft frente a nuestro artículo.
                itemsYaConciliados.add(`${row.nro_comprobante_externo}|${row.articulo_numero.toUpperCase()}`);
            });
            debugLog.push(`Encontrados ${itemsYaConciliados.size} items-comprobante ya conciliados para este cliente.`);
        } catch (e) {
            console.error('⚠️ [VIGIA AUDITOR] No se pudo consultar historial de conciliaciones', e);
            debugLog.push(`⚠️ Error leyendo NCs locales: ${e.message}`);
        }

        // Obtener la descripción local del artículo para hacer un matching más inteligente
        let descripcionLocal = articulo;
        try {
            const resArt = await pool.query(`SELECT nombre FROM public.articulos WHERE numero = $1`, [articulo]);
            if (resArt.rowCount > 0) {
                descripcionLocal = resArt.rows[0].nombre.toUpperCase();
            }
        } catch (e) {
            console.error('⚠️ [VIGIA AUDITOR] No se pudo consultar la descripción del artículo', e);
        }
        
        // Función auxiliar para normalizar (quitar tildes, símbolos raros) y armar sets de palabras
        const normalizar = (str) => {
            return (str || '').normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Z0-9 ]/g, ' ').toUpperCase().split(' ').filter(w => w.length > 2);
        };
        const palabrasLocal = normalizar(descripcionLocal);

        // Remover comprobantes ocupados y filtrar por relevancia de producto
        resultados = resultados.filter(r => {
            // Homologación de Padding para firmas
            const ptoStrFirma = String(r.punto_venta || 0).padStart(4, '0');
            const numStrFirma = String(r.numero_comprobante || 0).padStart(8, '0');
            const numeroCompleto = `${ptoStrFirma}-${numStrFirma}`;
            const firmaSearch = `${numeroCompleto}|${articulo.toUpperCase()}`;

            if (itemsYaConciliados.has(firmaSearch)) {
                console.log(`[VIGÍA TICKET 18] Descartado por YA CONCILIADO: ${firmaSearch}`);
                debugLog.push(`Descartado por ocupado: ${firmaSearch}`);
                return false;
            }

            // HARD FILTER: Aplicar filtro estricto de coincidencia de Artículo
            // Si el comprobante de Lomasoft pertenece a un producto TOTALMENTE distinto, lo descartamos
            const descLomasoft = (r.articulo || r.item_descripcion || '').toUpperCase();
            const palabrasLomasoft = normalizar(descLomasoft);
            
            // Si no hay ninguna palabra en común (ej: 'AVENA' vs 'NUEZ'), significa que Lomasoft nos dio la basura del cliente
            if (interseccion.length === 0 && palabrasLocal.length > 0 && palabrasLomasoft.length > 0) {
                console.log(`[VIGÍA TICKET 19] Mismatch de artículo: Lomasoft=[${descLomasoft}] vs Local=[${descripcionLocal}]. (Antes descartado, ahora permitido para visibilidad de auditoría)`);
                // [TICKET 19] Removido el "return false" estricto. Las NCs genéricas de Lomasoft 
                // suelen no tener el nombre del artículo. Dejamos que pasen a la UI con advertencia visual.
            }

            console.log(`[VIGÍA TICKET 19] CANDIDATO APROBADO FILTROS: ${numeroCompleto} | Lomasoft=[${descLomasoft}] | Monto Total: ${r.importe_total || r.imp_neto}`);
            return true;
        });

        debugLog.push(`Resultados tras remover NCs "Ocupadas" y ajenas al producto: ${resultados.length}`);

        // Mapa de candidatos con diagnóstico individual
        const candidatosBrutos = resultados.map(r => {
            const candidatoCantidad = Math.abs(parseFloat(r.cantidad || r.item_cantidad || 0)); // Absoluto porque la NC puede venir negativa
            const candidatoFecha = r.fecha || r.fecha_emision;

            // 1. Análisis de Diferencia de Monto/Cantidad
            let alertaCantidad = null;
            let diferenciaCantidad = 0;
            if (candidatoCantidad !== cantidadLocal) {
                // Cálculo simple aritmético
                diferenciaCantidad = candidatoCantidad - cantidadLocal;
                alertaCantidad = diferenciaCantidad > 0
                    ? `Sobra en NC: +${Math.abs(diferenciaCantidad).toFixed(3)} u.`
                    : `Falta en NC: -${Math.abs(diferenciaCantidad).toFixed(3)} u.`;
            }

            // 2. Análisis de Lag de Fechas
            let alertaFecha = null;
            let difDias = 0;
            if (candidatoFecha && fechaRef) {
                // Parse local
                const f1 = new Date(fechaRef);
                
                // Parse Lomasoft (podría venir en DD/MM/YYYY)
                let f2;
                if (candidatoFecha.includes('/')) {
                    const parts = candidatoFecha.split('/');
                    if (parts.length === 3) {
                        // Asumimos DD/MM/YYYY
                        f2 = new Date(`${parts[2]}-${parts[1]}-${parts[0]}`);
                    } else {
                        f2 = new Date(candidatoFecha);
                    }
                } else {
                    f2 = new Date(candidatoFecha);
                }

                if (!isNaN(f1) && !isNaN(f2)) {
                    difDias = Math.round((f2 - f1) / (1000 * 60 * 60 * 24));
                    if (difDias !== 0) {
                        alertaFecha = difDias > 0 ? `Emitida ${difDias} días después` : `Emitida ${Math.abs(difDias)} días antes`;
                    }
                } else {
                    console.log(`[VIGÍA TICKET 18] Error parseando fechas - f1: ${f1}, f2: ${f2} (Originales: ${fechaRef}, ${candidatoFecha})`);
                }
            }

            // 3. Match de Artículo (Generar alerta solo si es un match parcial bajo)
            const nombreArticuloCandidato = (r.articulo || r.item_descripcion || '').toUpperCase();
            let alertaArticulo = null;
            if (!nombreArticuloCandidato.includes(articulo.toUpperCase()) && !nombreArticuloCandidato.includes(descripcionLocal)) {
                alertaArticulo = `Código o nombre difiere parcialmente (${nombreArticuloCandidato})`;
            }

            // Determinar color/estado general del diagnóstico
            let nivelRiesgo = 'verde';
            if (Math.abs(diferenciaCantidad) > 0 || Math.abs(difDias) > 0 || alertaArticulo) {
                if (Math.abs(diferenciaCantidad) >= 5 || Math.abs(difDias) > 10) {
                    nivelRiesgo = 'rojo'; // Muy lejos temporalmente o en monto
                } else {
                    nivelRiesgo = 'amarillo'; // Diferencia tolerable
                }
            }

            // Cálculo de montos con homologación de IVA para Tipo A
            let montoCandidato = Math.abs(parseFloat(r.importe_total || r.importe_neto || r.imp_neto || 0));
            const isTipoA = (r.tipo_comprobante || '').toUpperCase().includes(' A');
            if (isTipoA && !r.importe_total) {
                montoCandidato = montoCandidato * 1.21;
            }

            // Homologación de Padding para AFIP/Lomasoft
            const ptoStr = String(r.punto_venta || 0).padStart(4, '0');
            const numStr = String(r.numero_comprobante || 0).padStart(8, '0');

            return {
                comprobante: {
                    tipo_comprobante: r.tipo_comprobante || 'N/C',
                    pto_vta: ptoStr,
                    numero_comprobante: numStr,
                    imp_neto: r.importe_neto || r.imp_neto || 0,
                    importe_total: montoCandidato,
                    fecha_emision: candidatoFecha,
                    item_descripcion: r.articulo || r.item_descripcion,
                    item_cantidad: candidatoCantidad // Guardamos siempre en positivo para UI
                },
                diagnostico: {
                    riesgo: nivelRiesgo,
                    alertas: [alertaCantidad, alertaFecha, alertaArticulo].filter(Boolean),
                    _score_diferencia: Math.abs(diferenciaCantidad),
                    _score_dias: Math.abs(difDias)
                }
            };
        });

        // FILTRADO DE SEGURIDAD (Ignorar devoluciones con más de 30 días de antigüedad respecto al retiro)
        const candidatosConDiagnostico = candidatosBrutos
            .filter(c => !isNaN(c.diagnostico._score_dias) && c.diagnostico._score_dias <= 30)
            // ORDENAR: Los matches más cercanos en cantidad primero, luego en fecha
            .sort((a, b) => {
                if (a.diagnostico._score_diferencia !== b.diagnostico._score_diferencia) {
                    return a.diagnostico._score_diferencia - b.diagnostico._score_diferencia;
                }
                return a.diagnostico._score_dias - b.diagnostico._score_dias;
            });

        debugLog.push(`Candidatos post-filtro (<30 días): ${candidatosConDiagnostico.length}`);

        // Diagnóstico global
        let diagnosticoGlobal = 'Comprobante Físico Encontrado';
        if (candidatosConDiagnostico.length === 0) {
            diagnosticoGlobal = 'No se encontraron coincidencias válidas';
        } else if (candidatosConDiagnostico.some(c => c.diagnostico.riesgo === 'rojo')) {
            diagnosticoGlobal = 'Coincidencias con alto riesgo de discrepancia';
        } else if (candidatosConDiagnostico.some(c => c.diagnostico.riesgo === 'amarillo')) {
            diagnosticoGlobal = 'Coincidencias con posibles discrepancias menores';
        }

        res.json({
            success: true,
            candidatos: candidatosConDiagnostico,
            diagnostico_global: diagnosticoGlobal,
            debug: {
                log: debugLog,
                source: baseUrl
            }
        });

    } catch (error) {
        console.error('❌ [MANTENIMIENTO] Error conciliarDevolucion:', error.message);
        debugLog.push(`❌ EXCEPCIÓN: ${error.message}`);

        res.status(200).json({
            success: false,
            error: 'Error conectando con Facturación (Tunnel)',
            message: error.message,
            debug: { log: debugLog }
        });
    }
}

/**
 * Confirmar y Guardar Conciliación
 * ACCIÓN ATÓMICA:
 * 1. Insertar Cabecera en mantenimiento_conciliaciones
 * 2. Insertar Detalle en mantenimiento_conciliacion_items
 * 3. Actualizar movimiento de origen a estado 'CONCILIADO'
 */
async function confirmarConciliacion(req, res) {
    const client = await pool.connect();

    try {
        const {
            articulo,
            cliente_id,
            cantidad,
            comprobante,
            id_presupuesto_origen
        } = req.body;

        console.log(`💾 [MANTENIMIENTO] Iniciando Transacción de Conciliación (V2 - Strong Link) para Art: ${articulo}`);

        await client.query('BEGIN');

        // Resolve target articulo_numero / SKU and barcode
        let articuloReal = articulo;
        let codigoBarras = '';
        const resArt = await client.query('SELECT numero, codigo_barras FROM public.articulos WHERE numero = $1 OR codigo_barras = $1', [articulo]);
        if (resArt.rows.length > 0) {
            articuloReal = resArt.rows[0].numero;
            codigoBarras = resArt.rows[0].codigo_barras || '';
        }

        // 1. Identificar Movimiento Pendiente (Lock Row)
        // Lo buscamos ANTES de insertar para obtener su ID y asegurar consistencia
        let findMovSql = `
            SELECT mm.id, p.id AS id_presupuesto, p.estado AS estado_presupuesto
            FROM public.mantenimiento_movimientos mm
            JOIN public.presupuestos p ON mm.id_presupuesto_origen = p.id
            WHERE (mm.articulo_numero = $1 OR (mm.articulo_numero = $3 AND $3 != ''))
              AND p.id_cliente = $2
              AND mm.tipo_movimiento IN ('INGRESO', 'RETORNO_TRATAMIENTO', 'RETIRO_TRATAMIENTO')
              AND mm.estado = 'PENDIENTE'
        `;
        const queryParams = [articuloReal, cliente_id, codigoBarras];

        if (id_presupuesto_origen) {
            findMovSql += ` AND p.id = $4 `;
            queryParams.push(id_presupuesto_origen);
        }

        findMovSql += `
            ORDER BY mm.fecha_movimiento DESC
            LIMIT 1
            FOR UPDATE
        `;
        const resMov = await client.query(findMovSql, queryParams);

        let idMovimiento = null;
        let idPresupuesto = null;
        let estadoPresupuesto = null;

        if (resMov.rowCount > 0) {
            idMovimiento = resMov.rows[0].id;
            idPresupuesto = resMov.rows[0].id_presupuesto;
            estadoPresupuesto = resMov.rows[0].estado_presupuesto;
        } else {
            const rawMovParam = req.body.movimiento_id || id_presupuesto_origen || '';
            const cleanPresId = String(rawMovParam).toUpperCase().startsWith('ADMIN-')
                ? parseInt(String(rawMovParam).replace(/^ADMIN-/i, '').trim(), 10)
                : (id_presupuesto_origen ? parseInt(String(id_presupuesto_origen).trim(), 10) : null);
            if (cleanPresId && !isNaN(cleanPresId)) {
                const resAdminPres = await client.query(
                    'SELECT id, estado FROM public.presupuestos WHERE id = $1 FOR UPDATE',
                    [cleanPresId]
                );
                if (resAdminPres.rowCount > 0) {
                    idPresupuesto = resAdminPres.rows[0].id;
                    estadoPresupuesto = resAdminPres.rows[0].estado;
                }
            }
            if (!idPresupuesto) {
                throw new Error('No se encontró movimiento pendiente para conciliar (o ya fue conciliado por otro usuario).');
            }
        }

        // 1.5. CHECK EXCLUSIÓN MUTUA: Verificar que ARCA no tenga un borrador en curso
        const arcaCheck = `
            SELECT 1 
            FROM public.mantenimiento_movimientos
            WHERE (articulo_numero = $1 OR articulo_numero = $3)
              AND observaciones LIKE $2
              AND tipo_movimiento = 'EMISION_NC'
            LIMIT 1
        `;
        const resArcaCheck = await client.query(arcaCheck, [articuloReal, '%Cliente #' + cliente_id + '%', codigoBarras]);
        if (resArcaCheck.rowCount > 0) {
            throw new Error('Exclusión Mutua: Este artículo ya se encuentra en proceso de Nota de Crédito por circuito ARCA.');
        }

        // 2. Insertar Cabecera de Conciliación
        const insertCabecera = `
            INSERT INTO public.mantenimiento_conciliaciones
            (id_cliente, nro_comprobante_externo, tipo_comprobante, fecha_comprobante, importe_neto, importe_iva, importe_total, usuario_consolidacion)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING id
        `;

        const usuario = req.user ? req.user.username : 'SISTEMA';
        const neto = parseFloat(comprobante.imp_neto || 0);
        const total = parseFloat(comprobante.importe_total || (neto * 1.21)); // Usa el total homologado desde Vigía
        const iva = total - neto;

        const resCabecera = await client.query(insertCabecera, [
            cliente_id,
            `${comprobante.pto_vta}-${comprobante.numero_comprobante}`,
            comprobante.tipo_comprobante,
            comprobante.fecha_emision,
            neto,
            iva,
            total,
            usuario
        ]);

        const idConciliacion = resCabecera.rows[0].id;

        // 3. Insertar Item de Conciliación con Vínculo Fuerte (FK)
        const insertItem = `
            INSERT INTO public.mantenimiento_conciliacion_items
            (id_conciliacion, articulo_numero, cantidad_conciliada, id_movimiento_origen)
            VALUES ($1, $2, $3, $4)
        `;
        await client.query(insertItem, [idConciliacion, articuloReal, cantidad, idMovimiento]);

        // 4. Actualizar Estado del Movimiento (si existe movimiento físico en mantenimiento_movimientos)
        if (idMovimiento) {
            const updateMov = `
                UPDATE public.mantenimiento_movimientos
                SET estado = 'CONCILIADO', 
                    observaciones = observaciones || ' [Conciliado con NC ' || $1 || ']'
                WHERE id = $2
            `;
            await client.query(updateMov, [
                `${comprobante.pto_vta}-${comprobante.numero_comprobante}`,
                idMovimiento
            ]);
        }

        // 5. Sincronización Inversa: Actualizar la Orden de Retiro original (Presupuestos)
        const updatePresupuesto = `
            UPDATE public.presupuestos
            SET estado = 'Conciliado',
                comprobante_lomasoft = $1
            WHERE id = $2
        `;
        await client.query(updatePresupuesto, [
            `${comprobante.pto_vta}-${comprobante.numero_comprobante}`,
            idPresupuesto
        ]);

        // 6. Ajuste de Saldo Lomasoft (Sólo si NO es Administrativa NC)
        if (estadoPresupuesto !== 'Administrativa NC') {
            const updateStock = `
                UPDATE public.stock_real_consolidado
                SET stock_consolidado = stock_consolidado - $1,
                    stock_ajustes = COALESCE(stock_ajustes, 0) - $1, 
                    ultima_actualizacion = NOW()
                WHERE articulo_numero = $2
            `;
            await client.query(updateStock, [cantidad, articuloReal]);

            const insertAudit = `
                INSERT INTO public.mantenimiento_movimientos 
                (articulo_numero, cantidad, tipo_movimiento, fecha_movimiento, usuario, observaciones, estado, id_presupuesto_origen)
                VALUES ($1, $2, 'LIBERACION', NOW(), $3, '[Ajuste Automático] Reversión por Conciliación Lomasoft', 'FINALIZADO', $4)
            `;
            await client.query(insertAudit, [articuloReal, cantidad, usuario, idPresupuesto]);
        }

        await client.query('COMMIT');
        console.log(`✅ [MANTENIMIENTO] Conciliación Exitosa. Link V2: Conciliacion #${idConciliacion} <-> Movimiento #${idMovimiento} <-> Presupuesto #${idPresupuesto}`);

        res.json({ success: true, id_conciliacion: idConciliacion });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ [MANTENIMIENTO] Error en transacción:', error.message);
        res.status(500).json({ success: false, error: error.message });
    } finally {
        client.release();
    }
}

/**
 * Liberar Stock de Mantenimiento a Ventas
 * Ejecuta la función SQL de infraestructura que mueve el stock y audita.
 */
async function liberarStock(req, res) {
    const client = await pool.connect();
    try {
        const {
            cliente_id,
            articulo_origen,
            origen_ingrediente_id,
            articulo_destino,
            cantidad,
            cantidad_destino,
            kilos_origen_consumidos,
            cerrar_lote_completo,
            observaciones,
            responsable,
            lote
        } = req.body;
        // Compatibilidad hacia atrás si sólo viene 'articulo'
        const rawOrigen = articulo_origen || req.body.articulo;
        const origenClean = (rawOrigen !== undefined && rawOrigen !== null && String(rawOrigen).trim() !== '' && String(rawOrigen).trim().toLowerCase() !== 'null')
            ? String(rawOrigen).trim()
            : '';
        const ingOrigenNum = (origen_ingrediente_id !== undefined && origen_ingrediente_id !== null && String(origen_ingrediente_id).trim() !== '' && String(origen_ingrediente_id).trim().toLowerCase() !== 'null')
            ? parseInt(String(origen_ingrediente_id).trim(), 10)
            : null;
        const esOrigenIngrediente = !origenClean && Number.isInteger(ingOrigenNum) && ingOrigenNum > 0;
        const usuario = responsable || (req.user ? req.user.username : 'SISTEMA');
        const loteLimpio = sanitizarCodigoLoteMant(lote);
        const cerrarLoteFlag = Boolean(cerrar_lote_completo);

        if (!responsable || responsable === '-1') {
            throw new Error('Debe seleccionar obligatoriamente un responsable para enviar a ventas.');
        }

        let movOrigenIdNum = null;
        if (req.body.movimiento_id) {
            const parsedId = parseInt(String(req.body.movimiento_id).trim(), 10);
            if (Number.isInteger(parsedId) && parsedId > 0) movOrigenIdNum = parsedId;
        }

        await client.query('BEGIN');

        if (esOrigenIngrediente) {
            // =========================================================================
            // MODO B: Origen es un Ingrediente a Granel en Mantenimiento -> Artículo Ventas
            // =========================================================================
            if (!articulo_destino || String(articulo_destino).trim() === '') {
                throw new Error('Debe seleccionar un Artículo Búnker (Ventas) destino para convertir el granel.');
            }
            const fichaDestino = await resolverFichaArticuloMant(client, articulo_destino);
            const destinoRealNumero = fichaDestino.numero;
            const codigoBarrasDestino = fichaDestino.codigo_barras || destinoRealNumero;

            const cantidadDestinoNum = round3Mant(parseFloat(cantidad_destino));
            if (!(cantidadDestinoNum > 0)) {
                throw new Error('La cantidad de unidades destino debe ser mayor a cero.');
            }

            const kilosParam = parseFloat(kilos_origen_consumidos);
            const kilosSolicitados = (Number.isFinite(kilosParam) && kilosParam > 0)
                ? round3Mant(kilosParam)
                : round3Mant(cantidadDestinoNum * (fichaDestino.kilos_unidad || 1));

            if (!(kilosSolicitados > 0)) {
                throw new Error('Los kilos a descontar del lote en Mantenimiento deben ser mayores a cero.');
            }

            const resConsumo = await consumirOFinalizarMovimientoMantenimientoTx(client, {
                movimientoId: movOrigenIdNum,
                cantidadConsumida: kilosSolicitados,
                cerrarLoteCompleto: cerrarLoteFlag,
                motivoCierre: 'Mantenimiento (Granel) -> Ventas',
                notaParcial: `-${kilosSolicitados} kg -> ${cantidadDestinoNum} u. #${destinoRealNumero} (Ventas)`
            });
            const movOrigenRow = resConsumo.movOrigen;

            let obsvAuditoria = `[DESDE INGREDIENTE #${ingOrigenNum}: ${resConsumo.cantidadBajaMantenimiento} kg -> ${cantidadDestinoNum} u. #${destinoRealNumero}] ${observaciones || 'Conversión de granel en Mantenimiento a Artículo Ventas'}`;
            if (movOrigenIdNum) obsvAuditoria += ` [MovOrigen: ${movOrigenIdNum}]`;
            if (loteLimpio) obsvAuditoria = upsertMarcaLoteEnObs(obsvAuditoria, loteLimpio);

            // Acreditar artículo destino en stock_real_consolidado (NO toca stock_mantenimiento porque granel no vive allí)
            const existsDest = await client.query(
                `SELECT articulo_numero FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1)) LIMIT 1`,
                [destinoRealNumero]
            );
            if (existsDest.rowCount === 0) {
                await client.query(`
                    INSERT INTO public.stock_real_consolidado (
                        articulo_numero, descripcion, codigo_barras, kilos_unidad,
                        stock_lomasoft, stock_movimientos, stock_ajustes, stock_consolidado, stock_mantenimiento, ultima_actualizacion
                    ) VALUES ($1, $2, $3, $4, 0, 0, $5, $5, 0, NOW())
                `, [destinoRealNumero, fichaDestino.nombre, codigoBarrasDestino, fichaDestino.kilos_unidad, cantidadDestinoNum]);
            } else {
                await client.query(`
                    UPDATE public.stock_real_consolidado
                    SET stock_ajustes = COALESCE(stock_ajustes, 0) + $1,
                        stock_consolidado = COALESCE(stock_lomasoft, 0) + COALESCE(stock_movimientos, 0) + (COALESCE(stock_ajustes, 0) + $1),
                        ultima_actualizacion = NOW()
                    WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))
                `, [cantidadDestinoNum, destinoRealNumero]);
            }

            const libInsert = await client.query(`
                INSERT INTO public.mantenimiento_movimientos (
                    articulo_numero, ingrediente_id, cantidad, usuario, tipo_movimiento, observaciones, fecha_movimiento, estado,
                    id_presupuesto_origen, id_orden_tratamiento
                ) VALUES ($1, $2, $3, $4, 'LIBERACION', $5, NOW(), 'CONCILIADO', $6, $7)
                RETURNING id
            `, [
                destinoRealNumero,
                ingOrigenNum,
                cantidadDestinoNum,
                usuario,
                obsvAuditoria,
                movOrigenRow ? movOrigenRow.id_presupuesto_origen : null,
                movOrigenRow ? movOrigenRow.id_orden_tratamiento : null
            ]);
            const liberacionId = libInsert.rows[0].id;

            const usuarioIdNum = /^\d+$/.test(String(usuario || '').trim()) ? parseInt(String(usuario).trim(), 10) : null;
            await client.query(`
                INSERT INTO public.stock_ventas_movimientos (
                    articulo_numero, codigo_barras, kilos, cantidad, tipo, fecha, usuario_id, origen_ingreso, observaciones
                ) VALUES ($1, $2, 0, $3, 'REVERSION_DESDE_MANTENIMIENTO', NOW(), $4, 'mantenimiento', $5)
            `, [
                destinoRealNumero,
                codigoBarrasDestino,
                cantidadDestinoNum,
                usuarioIdNum,
                `Liberación Mantenimiento #${liberacionId} (desde Ingrediente #${ingOrigenNum}: ${resConsumo.cantidadBajaMantenimiento} kg)${loteLimpio ? ` - Lote: ${loteLimpio}` : ''}`
            ]);

            await client.query('COMMIT');
            return res.json({
                success: true,
                liberacion_id: liberacionId,
                ingrediente_origen: ingOrigenNum,
                articulo_origen: null,
                articulo_destino: destinoRealNumero,
                kilos_origen_consumidos: resConsumo.cantidadBajaMantenimiento,
                cantidad_origen: resConsumo.cantidadBajaMantenimiento,
                cantidad_destino: cantidadDestinoNum,
                cerrado: resConsumo.cerrado,
                remanente_mantenimiento: resConsumo.remanente,
                lote: loteLimpio || null,
                nc_ya_reintegro_stock: false,
                aviso_stock_previo: null,
                message: resConsumo.cerrado
                    ? `Se convirtieron ${resConsumo.cantidadBajaMantenimiento} kg del Ingrediente #${ingOrigenNum} en ${cantidadDestinoNum} u. de #${destinoRealNumero} (Ventas).`
                    : `Salida parcial: ${resConsumo.cantidadBajaMantenimiento} kg convertidos en ${cantidadDestinoNum} u. de #${destinoRealNumero} (Ventas). Quedan ${resConsumo.remanente} kg activos en Mantenimiento.`
            });
        }

        // =========================================================================
        // MODO A: Origen es un Artículo en Mantenimiento (Total o Parcial Multi-Destino)
        // =========================================================================
        const destino = articulo_destino || origenClean;
        if (!origenClean) {
            throw new Error('Debe indicar un artículo o ingrediente de origen.');
        }

        // Resolver fichas canónicas de Origen y Destino (incluyendo kilos_unidad y código de barras)
        const fichaOrigen = await resolverFichaArticuloMant(client, origenClean);
        const fichaDestino = await resolverFichaArticuloMant(client, destino);
        const origenRealNumero = fichaOrigen.numero;
        const origenBarcode = fichaOrigen.codigo_barras || '';
        const destinoRealNumero = fichaDestino.numero;
        const codigoBarrasDestino = fichaDestino.codigo_barras || destinoRealNumero;
        const esReenvasadoDistinto = origenRealNumero.toUpperCase() !== destinoRealNumero.toUpperCase();

        const kilosOrigenParam = parseFloat(kilos_origen_consumidos);
        let cantidadOrigenSolicitada = 0;
        if (Number.isFinite(kilosOrigenParam) && kilosOrigenParam > 0) {
            cantidadOrigenSolicitada = round3Mant(kilosOrigenParam / (fichaOrigen.kilos_unidad || 1));
        } else if (Number.isFinite(parseFloat(cantidad)) && parseFloat(cantidad) > 0) {
            cantidadOrigenSolicitada = round3Mant(parseFloat(cantidad));
        }
        if (!(cantidadOrigenSolicitada > 0)) {
            throw new Error('La cantidad origen debe ser mayor a cero.');
        }

        // Siempre respetar `cantidad_destino` explícita (incluso si destino === origen, ej. 2 de 3 bolsas)
        let cantidadDestinoNum = cantidadOrigenSolicitada;
        const cantDestParam = parseFloat(cantidad_destino);
        if (Number.isFinite(cantDestParam) && cantDestParam > 0) {
            cantidadDestinoNum = round3Mant(cantDestParam);
        } else if (esReenvasadoDistinto) {
            const factorKilos = (fichaOrigen.kilos_unidad || 1) / (fichaDestino.kilos_unidad || fichaOrigen.kilos_unidad || 1);
            cantidadDestinoNum = round3Mant(cantidadOrigenSolicitada * factorKilos) || cantidadOrigenSolicitada;
        }

        console.log(`📦 [MANTENIMIENTO] Liberando stock para Ventas. Origen: ${cantidadOrigenSolicitada} u. #${origenRealNumero} -> Destino: ${cantidadDestinoNum} u. #${destinoRealNumero}, CerrarLote=${cerrarLoteFlag}, Lote: ${loteLimpio || '-'}, Resp: ${usuario}`);

        // Consumir parcial o totalmente el lote origen ANTES de asentar la liberación (con FOR UPDATE)
        const resConsumo = await consumirOFinalizarMovimientoMantenimientoTx(client, {
            movimientoId: movOrigenIdNum,
            cantidadConsumida: cantidadOrigenSolicitada,
            cerrarLoteCompleto: cerrarLoteFlag,
            motivoCierre: 'Mantenimiento -> Ventas',
            notaParcial: `-${cantidadOrigenSolicitada} u. -> ${cantidadDestinoNum} u. #${destinoRealNumero} (Ventas)`
        });
        const movOrigenRow = resConsumo.movOrigen;
        const cantidadBajaMantenimiento = resConsumo.cantidadBajaMantenimiento;
        const cantConsumidaEfectiva = resConsumo.cantConsumidaEfectiva;
        const registrarMarcaReenvasado = esReenvasadoDistinto || Math.abs(cantConsumidaEfectiva - cantidadDestinoNum) > 0.0005;

        let obsvAuditoria = observaciones || 'Reintegro a Ventas tras Conciliacion';
        if (registrarMarcaReenvasado) {
            obsvAuditoria = `[REENVASADO: ${cantConsumidaEfectiva} u. #${origenRealNumero} -> ${cantidadDestinoNum} u. #${destinoRealNumero}] ` + obsvAuditoria;
        }
        if (movOrigenIdNum) {
            obsvAuditoria += ` [MovOrigen: ${movOrigenIdNum}]`;
        }
        if (loteLimpio) {
            obsvAuditoria = upsertMarcaLoteEnObs(obsvAuditoria, loteLimpio);
        }

        // Guardia anti-doble-stock: verificar si una NC vinculada ya sumó stock sano a stock_ventas_movimientos
        let ncYaReintegroStock = false;
        let avisoStockPrevio = null;
        if (movOrigenIdNum) {
            const resNcPrev = await client.query(`
                SELECT ff.id, ff.pto_vta, ff.cbte_nro
                FROM public.mantenimiento_movimientos mm
                LEFT JOIN public.presupuestos p ON p.id = mm.id_presupuesto_origen
                JOIN public.factura_facturas ff
                  ON ff.tipo_cbte IN (3, 8, 13)
                 AND COALESCE(UPPER(ff.estado), '') NOT IN ('ANULADA', 'RECHAZADA')
                 AND (
                     (p.factura_id IS NOT NULL AND ff.id = p.factura_id)
                     OR (mm.id_presupuesto_origen IS NOT NULL AND ff.presupuesto_id = mm.id_presupuesto_origen)
                 )
                WHERE mm.id = $1
                  AND ff.cbte_nro IS NOT NULL
                ORDER BY ff.id DESC
                LIMIT 1
            `, [movOrigenIdNum]);
            if (resNcPrev.rows.length > 0) {
                const ffPrev = resNcPrev.rows[0];
                const resSvmPrev = await client.query(`
                    SELECT id
                    FROM public.stock_ventas_movimientos
                    WHERE (
                        UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))
                        OR ($2 <> '' AND BTRIM(codigo_barras) = BTRIM($2))
                    )
                      AND LOWER(COALESCE(origen_ingreso, '')) = 'facturacion'
                      AND LOWER(COALESCE(tipo, '')) IN ('ingreso', 'reversion', 'devolucion')
                      AND (
                          COALESCE(observaciones, '') ILIKE $3
                          OR COALESCE(observaciones, '') ILIKE $4
                      )
                    LIMIT 1
                `, [
                    origenRealNumero,
                    origenBarcode,
                    `%#${ffPrev.pto_vta}-${ffPrev.cbte_nro}%`,
                    `%${String(ffPrev.pto_vta || 0).padStart(4, '0')}-${String(ffPrev.cbte_nro || 0).padStart(8, '0')}%`
                ]);
                if (resSvmPrev.rowCount > 0) {
                    ncYaReintegroStock = true;
                    avisoStockPrevio = `La NC #${ffPrev.pto_vta}-${ffPrev.cbte_nro} ya había reintegrado stock a Ventas anteriormente. Se limpió Mantenimiento sin duplicar unidades en stock sano.`;
                    obsvAuditoria = `[SIN DUPLICAR STOCK: NC #${ffPrev.pto_vta}-${ffPrev.cbte_nro} ya sumó en Ventas] ` + obsvAuditoria;
                }
            }
        }

        // 1. Siempre descontar stock_mantenimiento en el ORIGEN por lo efectivamente consumido/cerrado
        if (ncYaReintegroStock) {
            await client.query(`
                UPDATE public.stock_real_consolidado
                SET stock_mantenimiento = GREATEST(0, COALESCE(stock_mantenimiento, 0) - $1),
                    ultima_actualizacion = NOW()
                WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))
            `, [cantidadBajaMantenimiento, origenRealNumero]);
        } else if (!esReenvasadoDistinto) {
            // Mismo SKU: baja mantenimiento por `cantidadBajaMantenimiento` y suma ventas por `cantidadDestinoNum`
            await client.query(`
                UPDATE public.stock_real_consolidado
                SET 
                    stock_mantenimiento = GREATEST(0, COALESCE(stock_mantenimiento, 0) - $1),
                    stock_ajustes = COALESCE(stock_ajustes, 0) + $2,
                    stock_consolidado = COALESCE(stock_lomasoft, 0) + COALESCE(stock_movimientos, 0) + (COALESCE(stock_ajustes, 0) + $2),
                    ultima_actualizacion = NOW()
                WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($3))
            `, [cantidadBajaMantenimiento, cantidadDestinoNum, origenRealNumero]);
        } else {
            // Reenvasado a otro SKU: baja mantenimiento en ORIGEN y acredita stock sano en DESTINO
            await client.query(`
                UPDATE public.stock_real_consolidado
                SET stock_mantenimiento = GREATEST(0, COALESCE(stock_mantenimiento, 0) - $1),
                    ultima_actualizacion = NOW()
                WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))
            `, [cantidadBajaMantenimiento, origenRealNumero]);

            const existsDest = await client.query(
                `SELECT articulo_numero FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1)) LIMIT 1`,
                [destinoRealNumero]
            );
            if (existsDest.rowCount === 0) {
                await client.query(`
                    INSERT INTO public.stock_real_consolidado (
                        articulo_numero, descripcion, codigo_barras, kilos_unidad,
                        stock_lomasoft, stock_movimientos, stock_ajustes, stock_consolidado, stock_mantenimiento, ultima_actualizacion
                    ) VALUES ($1, $2, $3, $4, 0, 0, $5, $5, 0, NOW())
                `, [destinoRealNumero, fichaDestino.nombre, codigoBarrasDestino, fichaDestino.kilos_unidad, cantidadDestinoNum]);
            } else {
                await client.query(`
                    UPDATE public.stock_real_consolidado
                    SET
                        stock_ajustes = COALESCE(stock_ajustes, 0) + $1,
                        stock_consolidado = COALESCE(stock_lomasoft, 0) + COALESCE(stock_movimientos, 0) + (COALESCE(stock_ajustes, 0) + $1),
                        ultima_actualizacion = NOW()
                    WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))
                `, [cantidadDestinoNum, destinoRealNumero]);
            }
        }
        
        // 2. Registrar el movimiento de LIBERACION heredando trazabilidad del origen
        const libInsert = await client.query(`
            INSERT INTO public.mantenimiento_movimientos (
                articulo_numero, cantidad, usuario, tipo_movimiento, observaciones, fecha_movimiento, estado,
                id_presupuesto_origen, id_orden_tratamiento
            ) VALUES ($1, $2, $3, 'LIBERACION', $4, NOW(), 'CONCILIADO', $5, $6)
            RETURNING id
        `, [
            origenRealNumero,
            cantidadBajaMantenimiento,
            usuario,
            obsvAuditoria,
            movOrigenRow ? movOrigenRow.id_presupuesto_origen : null,
            movOrigenRow ? movOrigenRow.id_orden_tratamiento : null
        ]);
        const liberacionId = libInsert.rows[0].id;
        
        // 3. Alta explícita en stock_ventas_movimientos para el DESTINO (solo si la NC no sumó antes)
        if (!ncYaReintegroStock) {
            try {
                const usuarioIdNum = /^\d+$/.test(String(usuario || '').trim()) ? parseInt(String(usuario).trim(), 10) : null;
                const obsVenta = registrarMarcaReenvasado
                    ? `Liberación Mantenimiento #${liberacionId} (reenvasado desde ${cantConsumidaEfectiva} u. #${origenRealNumero})${loteLimpio ? ` - Lote: ${loteLimpio}` : ''}`
                    : `Liberación Mantenimiento #${liberacionId}${loteLimpio ? ` - Lote: ${loteLimpio}` : ''}`;
                await client.query(`
                    INSERT INTO public.stock_ventas_movimientos (
                        articulo_numero, codigo_barras, kilos, cantidad, tipo, fecha, usuario_id, origen_ingreso, observaciones
                    ) VALUES ($1, $2, 0, $3, 'REVERSION_DESDE_MANTENIMIENTO', NOW(), $4, 'mantenimiento', $5)
                `, [destinoRealNumero, codigoBarrasDestino, cantidadDestinoNum, usuarioIdNum, obsVenta]);
            } catch (e) {
                console.error('⚠️ [MANTENIMIENTO] Error al hacer insert en stock_ventas_movimientos para el Destino:', e.message);
            }
        }

        await client.query('COMMIT');
        console.log(`✅ Stock liberado exitosamente. Lib #${liberacionId}: ${cantidadBajaMantenimiento} u. ${origenRealNumero} -> ${cantidadDestinoNum} u. ${destinoRealNumero} (cerrado=${resConsumo.cerrado}, rem=${resConsumo.remanente}, ncYaReintegro=${ncYaReintegroStock})`);
        res.json({
            success: true,
            liberacion_id: liberacionId,
            articulo_origen: origenRealNumero,
            articulo_destino: destinoRealNumero,
            cantidad_origen: cantidadBajaMantenimiento,
            cantidad_destino: cantidadDestinoNum,
            cerrado: resConsumo.cerrado,
            remanente_mantenimiento: resConsumo.remanente,
            lote: loteLimpio || null,
            nc_ya_reintegro_stock: ncYaReintegroStock,
            aviso_stock_previo: avisoStockPrevio,
            message: avisoStockPrevio || (
                !resConsumo.cerrado
                    ? `Salida parcial registrada: ingresaron ${cantidadDestinoNum} u. de #${destinoRealNumero} en Ventas y quedan ${resConsumo.remanente} u. (${round3Mant(resConsumo.remanente * (fichaOrigen.kilos_unidad || 1))} kg) activos en Mantenimiento.`
                    : (registrarMarcaReenvasado
                        ? `Se liberó ${cantidadBajaMantenimiento} u. de #${origenRealNumero} y se acreditaron ${cantidadDestinoNum} u. de #${destinoRealNumero} en Ventas.`
                        : 'Se ha liberado en Mantenimiento y reintegrado a Ventas correctamente')
            )
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ [MANTENIMIENTO] Error al liberar stock:', error.message);
        res.status(error.statusCode || 500).json({ success: false, error: error.message });
    } finally {
        client.release();
    }
}

/**
 * Transferir Stock de Mantenimiento a Ingredientes
 * 1. Da de baja en mantenimiento (stock_real_consolidado) por el TOTAL del peso original.
 * 2. Da de alta en ingredientes por la CANTIDAD REAL ingresada.
 * 3. Registra la merma/diferencia en el movimiento de salida.
 */
async function transferirAIngredientes(req, res) {
    const client = await pool.connect();

    try {
        const { cliente_id, articulo, ingrediente_id, cantidad_real, observaciones, responsable, unidades_origen, origen_ingrediente_id, dejar_remanente } = req.body;
        const usuario = responsable || (req.user ? req.user.username : 'SISTEMA');
        const esParcial = Boolean(dejar_remanente);

        // Permitimos que articulo_numero y origen_ingrediente_id estén vacíos para procesar items huérfanos pre-fix
        if (!ingrediente_id || !cantidad_real) {
            return res.status(400).json({ success: false, error: 'Faltan datos obligatorios (Ingrediente de Destino o Cantidad).' });
        }

        console.log(`🧪 [MANTENIMIENTO -> INGREDIENTES] Iniciando transferencia. Origen: (Art: ${articulo} / Ing: ${origen_ingrediente_id}) -> Ing_Destino: ${ingrediente_id}, Parcial=${esParcial}, Resp: ${usuario}`);

        await client.query('BEGIN');

        let cantidadUnidades = parseFloat(unidades_origen || 0);
        let kilosUnidad = 1;
        let pesoTeoricoTotal = cantidadUnidades;

        // 1. Obtener Stock Actual en Mantenimiento para KilosPorUnidad y validaciones secundarias
        let articuloRealNumero = articulo;
        if (articulo && articulo !== 'null' && articulo !== '') {
            const stockQuery = `
                SELECT stock_mantenimiento, kilos_unidad, articulo_numero
                FROM public.stock_real_consolidado 
                WHERE articulo_numero = $1 OR codigo_barras = $1
                FOR UPDATE
            `;
            const resStock = await client.query(stockQuery, [articulo]);

            if (resStock.rows.length === 0) {
                throw new Error(`Artículo ${articulo} no encontrado en stock consolidado.`);
            }

            articuloRealNumero = resStock.rows[0].articulo_numero;

            if (!cantidadUnidades || cantidadUnidades <= 0) {
                cantidadUnidades = parseFloat(resStock.rows[0].stock_mantenimiento || 0);
            }

            kilosUnidad = parseFloat(resStock.rows[0].kilos_unidad || 1);
            pesoTeoricoTotal = cantidadUnidades * kilosUnidad;

            if (cantidadUnidades <= 0) {
                throw new Error(`El artículo ${articuloRealNumero} no tiene stock asignado a transferir.`);
            }
        } else {
            // Es un ingrediente
            if (!cantidadUnidades || cantidadUnidades <= 0) {
                throw new Error(`Faltan unidades originales definidas para el ingrediente en la UI.`);
            }
            pesoTeoricoTotal = cantidadUnidades; // 1 unidad = 1 kg para granel
        }

        const pesoIngreso = parseFloat(cantidad_real);

        // 1b. Consumir parcial o totalmente el lote en mantenimiento_movimientos (corrige merma/remanente huérfano)
        const movIdNum = req.body.movimiento_id ? parseInt(String(req.body.movimiento_id).trim(), 10) : null;
        let resConsumo = { cerrado: true, cantidadBajaMantenimiento: cantidadUnidades, cantConsumidaEfectiva: cantidadUnidades, remanente: 0 };
        if (Number.isInteger(movIdNum) && movIdNum > 0) {
            const cantConsumirSol = esParcial
                ? round3Mant(pesoIngreso / (kilosUnidad || 1))
                : cantidadUnidades;
            resConsumo = await consumirOFinalizarMovimientoMantenimientoTx(client, {
                movimientoId: movIdNum,
                cantidadConsumida: cantConsumirSol,
                cerrarLoteCompleto: !esParcial,
                motivoCierre: 'Mantenimiento -> Ingredientes',
                notaParcial: `-${pesoIngreso.toFixed(2)} kg -> Ingrediente #${ingrediente_id}`
            });
        }

        const cantidadBajaMantenimiento = resConsumo.cantidadBajaMantenimiento;
        if (esParcial && !resConsumo.cerrado) {
            pesoTeoricoTotal = round3Mant(resConsumo.cantConsumidaEfectiva * kilosUnidad);
        }

        // Calculamos la MERMA/SOBRANTE (Diferencia de peso)
        const diferencia = (esParcial && !resConsumo.cerrado) ? 0 : (pesoIngreso - pesoTeoricoTotal);
        let deltaLabel = '';
        if (esParcial && !resConsumo.cerrado) {
            deltaLabel = '[PARCIAL: remanente sigue en Mantenimiento]';
        } else if (diferencia < 0) {
            deltaLabel = `[MERMA: ${Math.abs(diferencia).toFixed(2)} kg]`;
        } else if (diferencia > 0) {
            deltaLabel = `[SOBRANTE: +${diferencia.toFixed(2)} kg]`;
        } else {
            deltaLabel = `[EXACTO: 0.00 kg]`;
        }

        console.log(`📊 Cálculo: BajaMant=${cantidadBajaMantenimiento}, Kilos/U=${kilosUnidad}, Teorico=${pesoTeoricoTotal}, Real=${pesoIngreso}, Delta=${diferencia}, Rem=${resConsumo.remanente}`);

        // 2. DAR DE BAJA EN MANTENIMIENTO (solo si el origen es un artículo)
        if (articulo && articulo !== 'null' && articulo !== '') {
            const updateMantenimiento = `
                UPDATE public.stock_real_consolidado
                SET 
                    stock_mantenimiento = GREATEST(0, stock_mantenimiento - $2),
                    ultima_actualizacion = NOW()
                WHERE articulo_numero = $1
            `;
            await client.query(updateMantenimiento, [articuloRealNumero, cantidadBajaMantenimiento]);
        }

        // 3. REGISTRAR MOVIMIENTO DE SALIDA (AUDITORÍA)
        const obsAdicional = observaciones ? ` | Obs: ${observaciones}` : '';
        const obsFinal = `${deltaLabel} Transferencia a ingredientes. Peso original esperado: ${pesoTeoricoTotal.toFixed(2)} kg. Peso real ingresado: ${pesoIngreso.toFixed(2)} kg.${obsAdicional}`;

        if (articulo && articulo !== 'null' && articulo !== '') {
            const insertMov = `
                INSERT INTO public.mantenimiento_movimientos (
                    articulo_numero, cantidad, usuario, tipo_movimiento, observaciones, fecha_movimiento
                ) VALUES (
                    $1, $2, $3, 'TRANSF_INGREDIENTE', $4, NOW()
                )
            `;
            await client.query(insertMov, [articuloRealNumero, cantidadBajaMantenimiento, usuario, obsFinal]);
        } else {
            const insertMov = `
                INSERT INTO public.mantenimiento_movimientos (
                    ingrediente_id, cantidad, usuario, tipo_movimiento, observaciones, fecha_movimiento
                ) VALUES (
                    $1, $2, $3, 'TRANSF_INGREDIENTE', $4, NOW()
                )
            `;
            await client.query(insertMov, [origen_ingrediente_id, cantidadBajaMantenimiento, usuario, obsFinal]);
        }

        // 4. DAR DE ALTA EN INGREDIENTES
        const updateIngrediente = `
            UPDATE ingredientes
            SET stock_actual = stock_actual + $1
            WHERE id = $2
            RETURNING nombre
        `;
        const resIng = await client.query(updateIngrediente, [pesoIngreso, ingrediente_id]);

        if (resIng.rowCount === 0) {
            throw new Error(`Ingrediente destino ${ingrediente_id} no encontrado.`);
        }

        await client.query('COMMIT');

        console.log('✅ Transferencia completada exitosamente.');
        res.json({
            success: true,
            mensaje: resConsumo.cerrado ? 'Transferencia realizada' : `Salida parcial realizada. Quedan ${resConsumo.remanente} u. en Mantenimiento.`,
            deltaLabel: deltaLabel,
            merma: diferencia < 0 ? Math.abs(diferencia).toFixed(3) : (-diferencia).toFixed(3),
            ingrediente: resIng.rows[0].nombre,
            cerrado: resConsumo.cerrado,
            remanente: resConsumo.remanente
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Error en transferencia:', error);
        res.status(error.statusCode || 500).json({ success: false, error: error.message });
    } finally {
        client.release();
    }
}

/**
 * Descartar / Dar de Baja Definitiva Stock en Mantenimiento (Fin del camino)
 * Clon simétrico de liberarStock / transferirAIngredientes:
 * 1. Bloquea el movimiento origen con FOR UPDATE y valida que siga activo.
 * 2. Descuenta únicamente `stock_mantenimiento` en `stock_real_consolidado` (cero impacto en Ventas ni Ingredientes).
 * 3. Inserta asiento terminal inmutable `tipo_movimiento = 'DESCARTE'` con estado `'FINALIZADO'`.
 * 4. Cierra el lote origen mediante `cleanUpMaintenanceRecord(client, movimiento_id, "Mantenimiento -> Descarte")`.
 */
async function descartarStock(req, res) {
    try {
        await asegurarCheckDescarteMantenimiento(pool);
        await asegurarEsquemaDescartesMantenimiento(pool);
    } catch (errCheck) {
        console.warn('⚠️ [MANTENIMIENTO] No se pudo verificar esquema DESCARTE antes de descartar:', errCheck.message);
    }

    const client = await pool.connect();
    try {
        const {
            movimiento_id,
            articulo_numero,
            ingrediente_id,
            cantidad,
            motivo_descarte_id,
            motivo_nuevo,
            observaciones,
            responsable
        } = req.body || {};

        if (!movimiento_id) {
            return res.status(400).json({ success: false, error: 'Se requiere movimiento_id para ejecutar el descarte.' });
        }
        const responsableStr = responsable !== undefined && responsable !== null ? String(responsable).trim() : '';
        if (!responsableStr || responsableStr === '-1') {
            return res.status(400).json({ success: false, error: 'Debe seleccionar obligatoriamente un operario Responsable para el descarte.' });
        }

        const motivoIdNum = motivo_descarte_id !== undefined && motivo_descarte_id !== null && String(motivo_descarte_id).trim() !== ''
            ? parseInt(motivo_descarte_id, 10)
            : null;
        const motivoNuevoLimpio = String(motivo_nuevo || '').trim().replace(/\s+/g, ' ');
        const obsExtraLimpia = String(observaciones || '').trim().replace(/\s+/g, ' ');

        if (!motivoIdNum && motivoNuevoLimpio.length < 3 && obsExtraLimpia.length < 3) {
            return res.status(400).json({
                success: false,
                error: 'Debe seleccionar un motivo de descarte o ingresar uno nuevo (mínimo 3 caracteres).'
            });
        }

        await client.query('BEGIN');

        // 1. Resolver o crear/deduplicar el motivo estandarizado
        let motivoRes = null;
        let detalleAdicional = obsExtraLimpia;

        if (motivoIdNum && !isNaN(motivoIdNum)) {
            const qMot = await client.query(
                'SELECT id, nombre FROM public.mantenimiento_motivos_descarte WHERE id = $1 LIMIT 1',
                [motivoIdNum]
            );
            if (qMot.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, error: 'El motivo de descarte seleccionado no existe.' });
            }
            motivoRes = qMot.rows[0];
        } else {
            const nombreNuevo = (motivoNuevoLimpio.length >= 3 ? motivoNuevoLimpio : obsExtraLimpia).slice(0, 120);
            if (motivoNuevoLimpio.length < 3) {
                // Retrocompatibilidad: si un caller legado mandó solo `observaciones`, no duplicar como detalle extra
                detalleAdicional = '';
            }
            const norm = normalizarMotivoDescarte(nombreNuevo);
            const qInsMot = await client.query(`
                INSERT INTO public.mantenimiento_motivos_descarte (nombre, nombre_normalizado, veces_usado, activo)
                VALUES ($1, $2, 0, TRUE)
                ON CONFLICT (nombre_normalizado)
                DO UPDATE SET activo = TRUE
                RETURNING id, nombre
            `, [nombreNuevo, norm]);
            motivoRes = qInsMot.rows[0];
        }

        const resOrig = await client.query(`
            SELECT id, articulo_numero, ingrediente_id, cantidad, estado, id_presupuesto_origen, id_orden_tratamiento
            FROM public.mantenimiento_movimientos
            WHERE id = $1
            FOR UPDATE
        `, [movimiento_id]);

        if (resOrig.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, error: 'Movimiento de Mantenimiento no encontrado.' });
        }

        const movOrigen = resOrig.rows[0];
        if (['FINALIZADO', 'ANULADO', 'REVERTIDO'].includes(movOrigen.estado)) {
            await client.query('ROLLBACK');
            return res.status(409).json({ success: false, error: 'Este registro de Mantenimiento ya fue cerrado o descartado previamente.' });
        }

        const cantDescartar = parseFloat(cantidad !== undefined && cantidad !== null && cantidad !== '' ? cantidad : movOrigen.cantidad);
        if (isNaN(cantDescartar) || cantDescartar <= 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, error: 'La cantidad a descartar debe ser mayor a 0.' });
        }

        const artCandidato = (movOrigen.articulo_numero || articulo_numero || '').toString().trim();
        const ingFinal = movOrigen.ingrediente_id || (ingrediente_id && ingrediente_id !== 'null' ? parseInt(ingrediente_id, 10) : null) || null;
        let articuloRealNumero = null;

        if (artCandidato && artCandidato !== 'null') {
            articuloRealNumero = artCandidato;
            const checkArt = await client.query(
                `SELECT articulo_numero
                 FROM public.stock_real_consolidado
                 WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))
                    OR (codigo_barras IS NOT NULL AND BTRIM(codigo_barras) = BTRIM($1))
                 LIMIT 1`,
                [artCandidato]
            );
            if (checkArt.rows.length > 0) {
                articuloRealNumero = checkArt.rows[0].articulo_numero;
            }

            await client.query(`
                UPDATE public.stock_real_consolidado
                SET stock_mantenimiento = GREATEST(0, COALESCE(stock_mantenimiento, 0) - $1),
                    ultima_actualizacion = NOW()
                WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))
            `, [cantDescartar, articuloRealNumero]);
        }

        // 2. Congelar costo real de pérdida usando el motor oficial LAMDA (o NC origen si existe)
        let costoSnapshot = { costoUnitario: 0, costoTotal: 0, fuente: 'NO_DISPONIBLE' };
        try {
            costoSnapshot = await calcularCostoDescarteParaMovimiento(client, {
                id_presupuesto_origen: movOrigen.id_presupuesto_origen || null,
                id_orden_tratamiento: movOrigen.id_orden_tratamiento || null,
                articulo_numero: articuloRealNumero,
                ingrediente_id: ingFinal,
                cantidad: cantDescartar
            });
        } catch (errCosto) {
            console.warn('⚠️ [MANTENIMIENTO] No se pudo calcular costo al descartar:', errCosto.message);
        }

        // 3. Incrementar contador de uso del motivo
        await client.query(
            'UPDATE public.mantenimiento_motivos_descarte SET veces_usado = veces_usado + 1 WHERE id = $1',
            [motivoRes.id]
        );

        const obsDescarte = detalleAdicional
            ? `[DESCARTE] ${motivoRes.nombre} — ${detalleAdicional}`
            : `[DESCARTE] ${motivoRes.nombre}`;

        const insDescarte = await client.query(`
            INSERT INTO public.mantenimiento_movimientos (
                id_presupuesto_origen,
                id_orden_tratamiento,
                articulo_numero,
                ingrediente_id,
                cantidad,
                usuario,
                tipo_movimiento,
                observaciones,
                fecha_movimiento,
                estado,
                motivo_descarte_id,
                costo_unitario_snapshot,
                costo_total_descarte,
                costo_fuente
            ) VALUES ($1, $2, $3, $4, $5, $6, 'DESCARTE', $7, NOW(), 'FINALIZADO', $8, $9, $10, $11)
            RETURNING id
        `, [
            movOrigen.id_presupuesto_origen || null,
            movOrigen.id_orden_tratamiento || null,
            articuloRealNumero,
            ingFinal,
            cantDescartar,
            responsableStr,
            obsDescarte,
            motivoRes.id,
            costoSnapshot.costoUnitario,
            costoSnapshot.costoTotal,
            costoSnapshot.fuente
        ]);

        await cleanUpMaintenanceRecord(client, movOrigen.id, 'Mantenimiento -> Descarte');

        await client.query('COMMIT');
        console.log(`🗑️ [MANTENIMIENTO] Descarte registrado. MovOrigen #${movOrigen.id} -> Descarte #${insDescarte.rows[0].id} | Art: ${articuloRealNumero || 'ING-' + ingFinal} | Cant: ${cantDescartar} | Motivo: ${motivoRes.nombre} | Costo: $${costoSnapshot.costoTotal} (${costoSnapshot.fuente}) | Resp: ${responsableStr}`);

        res.json({
            success: true,
            message: 'Mercadería descartada y valorizada en Registro de Descartes correctamente.',
            id_movimiento_descarte: insDescarte.rows[0].id,
            motivo_descarte_id: motivoRes.id,
            motivo_nombre: motivoRes.nombre,
            costo_unitario_snapshot: costoSnapshot.costoUnitario,
            costo_total_descarte: costoSnapshot.costoTotal,
            costo_fuente: costoSnapshot.fuente
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ [MANTENIMIENTO] Error al descartar stock:', error.message);
        res.status(500).json({ success: false, error: error.message });
    } finally {
        client.release();
    }
}

/**
 * Listar catálogo de motivos de descarte activos ordenados por frecuencia de uso
 * GET /api/produccion/mantenimiento/motivos-descarte
 */
async function getMotivosDescarte(req, res) {
    try {
        await asegurarEsquemaDescartesMantenimiento(pool);
        const result = await pool.query(`
            SELECT id, nombre, veces_usado, activo, created_at
            FROM public.mantenimiento_motivos_descarte
            WHERE activo = TRUE
            ORDER BY veces_usado DESC, nombre ASC
        `);
        res.json({ success: true, data: result.rows });
    } catch (error) {
        console.error('❌ [MANTENIMIENTO] Error al listar motivos de descarte:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
}

/**
 * Registro valorizado de descartes con KPIs de pérdida real a costo y crédito NC
 * GET /api/produccion/mantenimiento/descartes?desde=YYYY-MM-DD&hasta=YYYY-MM-DD&q=...&motivo_id=...&origen=...
 */
async function getRegistroDescartes(req, res) {
    try {
        await asegurarEsquemaDescartesMantenimiento(pool);

        const { desde, hasta, q, motivo_id, origen } = req.query || {};
        const params = [];
        const where = [
            `mm.tipo_movimiento = 'DESCARTE'`,
            `mm.estado IS DISTINCT FROM 'REVERTIDO'`,
            `mm.estado IS DISTINCT FROM 'ANULADO'`
        ];

        if (desde && /^\d{4}-\d{2}-\d{2}$/.test(String(desde).trim())) {
            params.push(String(desde).trim());
            where.push(`(mm.fecha_movimiento AT TIME ZONE 'America/Argentina/Buenos_Aires')::date >= $${params.length}::date`);
        }
        if (hasta && /^\d{4}-\d{2}-\d{2}$/.test(String(hasta).trim())) {
            params.push(String(hasta).trim());
            where.push(`(mm.fecha_movimiento AT TIME ZONE 'America/Argentina/Buenos_Aires')::date <= $${params.length}::date`);
        }
        if (motivo_id && /^\d+$/.test(String(motivo_id).trim())) {
            params.push(parseInt(motivo_id, 10));
            where.push(`mm.motivo_descarte_id = $${params.length}`);
        }
        const origenNorm = String(origen || 'TODOS').trim().toUpperCase();
        if (origenNorm === 'DEVOLUCION_CLIENTE') {
            where.push(`(mm.id_presupuesto_origen IS NOT NULL OR mm.id_orden_tratamiento IS NOT NULL)`);
        } else if (origenNorm === 'INTERNO') {
            where.push(`(mm.id_presupuesto_origen IS NULL AND mm.id_orden_tratamiento IS NULL)`);
        }

        // Búsqueda universal LAMDA: términos separados por espacios = AND acumulativo
        const tokens = String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
        for (const tok of tokens) {
            params.push(`%${tok}%`);
            const idx = params.length;
            where.push(`(
                LOWER(COALESCE(mm.articulo_numero, '')) LIKE $${idx}
                OR LOWER(COALESCE(a.nombre, i.nombre, '')) LIKE $${idx}
                OR LOWER(COALESCE(mmd.nombre, '')) LIKE $${idx}
                OR LOWER(COALESCE(mm.observaciones, '')) LIKE $${idx}
                OR LOWER(COALESCE(c.nombre, '') || ' ' || COALESCE(c.apellido, '') || ' ' || COALESCE(c.otros, '')) LIKE $${idx}
                OR LOWER(COALESCE(u.nombre_completo, mm.usuario, '')) LIKE $${idx}
                OR LOWER(COALESCE('RT-' || mm.id_orden_tratamiento::text, '')) LIKE $${idx}
                OR LOWER(COALESCE(mm.id_presupuesto_origen::text, '')) LIKE $${idx}
                OR LOWER(COALESCE(LPAD(nc.nc_pto_vta::text, 4, '0') || '-' || LPAD(nc.nc_cbte_nro::text, 8, '0'), '')) LIKE $${idx}
            )`);
        }

        const sql = `
            SELECT
                mm.id,
                mm.fecha_movimiento,
                mm.articulo_numero,
                mm.ingrediente_id,
                COALESCE(a.nombre, i.nombre, mm.articulo_numero, 'Ingrediente #' || mm.ingrediente_id::text) AS descripcion,
                mm.cantidad,
                CASE
                    WHEN mm.articulo_numero IS NOT NULL THEN COALESCE(NULLIF(s.kilos_unidad, 0), 1)
                    ELSE 1
                END AS kilos_unidad,
                ROUND((
                    mm.cantidad * CASE
                        WHEN mm.articulo_numero IS NOT NULL THEN COALESCE(NULLIF(s.kilos_unidad, 0), 1)
                        ELSE 1
                    END
                )::numeric, 3) AS kilos_descartados,
                mm.motivo_descarte_id,
                COALESCE(mmd.nombre, 'Sin clasificar') AS motivo_nombre,
                mm.observaciones,
                mm.costo_unitario_snapshot,
                COALESCE(mm.costo_total_descarte, 0) AS costo_total_descarte,
                mm.costo_fuente,
                mm.id_presupuesto_origen,
                mm.id_orden_tratamiento,
                COALESCE(p.id_cliente::text, ot.id_cliente::text) AS cliente_id,
                CASE
                    WHEN mm.id_presupuesto_origen IS NOT NULL OR mm.id_orden_tratamiento IS NOT NULL THEN
                        NULLIF(TRIM(COALESCE(c.nombre || ' ' || COALESCE(c.apellido, ''), c.nombre, c.apellido, c.otros, '')), '')
                    ELSE NULL
                END AS cliente_nombre,
                CASE
                    WHEN mm.id_presupuesto_origen IS NOT NULL OR mm.id_orden_tratamiento IS NOT NULL THEN 'DEVOLUCION_CLIENTE'
                    ELSE 'INTERNO'
                END AS origen_tipo,
                COALESCE(u.nombre_completo, NULLIF(TRIM(mm.usuario), ''), 'SISTEMA') AS responsable_nombre,
                nc.nc_id,
                nc.nc_tipo_cbte,
                nc.nc_pto_vta,
                nc.nc_cbte_nro,
                nc.nc_cae,
                COALESCE(nc.nc_imp_neto, 0) AS nc_imp_neto,
                COALESCE(nc.nc_imp_total, 0) AS nc_imp_total
            FROM public.mantenimiento_movimientos mm
            LEFT JOIN public.articulos a ON (mm.articulo_numero = a.numero OR mm.articulo_numero = a.codigo_barras)
            LEFT JOIN public.ingredientes i ON mm.ingrediente_id = i.id
            LEFT JOIN public.stock_real_consolidado s ON (mm.articulo_numero = s.articulo_numero OR mm.articulo_numero = s.codigo_barras)
            LEFT JOIN public.mantenimiento_motivos_descarte mmd ON mm.motivo_descarte_id = mmd.id
            LEFT JOIN public.usuarios u ON u.id::text = mm.usuario::text
            LEFT JOIN public.ordenes_tratamiento ot ON mm.id_orden_tratamiento = ot.id
            LEFT JOIN public.presupuestos p ON mm.id_presupuesto_origen = p.id
            LEFT JOIN public.clientes c ON COALESCE(p.id_cliente::text, ot.id_cliente::text) = c.cliente_id::text
            LEFT JOIN LATERAL (
                SELECT
                    ff.id AS nc_id,
                    ff.tipo_cbte AS nc_tipo_cbte,
                    ff.pto_vta AS nc_pto_vta,
                    ff.cbte_nro AS nc_cbte_nro,
                    ff.cae AS nc_cae,
                    ff.imp_neto AS nc_imp_neto,
                    ff.imp_total AS nc_imp_total
                FROM public.factura_facturas ff
                LEFT JOIN public.mantenimiento_movimientos mm_nc
                  ON mm_nc.tipo_movimiento = 'EMISION_NC'
                 AND mm_nc.estado IS DISTINCT FROM 'ANULADO'
                 AND mm_nc.estado IS DISTINCT FROM 'REVERTIDO'
                 AND (SUBSTRING(mm_nc.observaciones FROM '\\[NC Generada ID: (\\d+)\\]'))::int = ff.id
                 AND (
                     (mm.id_presupuesto_origen IS NOT NULL AND mm_nc.id_presupuesto_origen = mm.id_presupuesto_origen)
                     OR (mm.id_orden_tratamiento IS NOT NULL AND mm_nc.observaciones LIKE '%[MovID: ' || (
                         SELECT id FROM public.mantenimiento_movimientos
                         WHERE id_orden_tratamiento = mm.id_orden_tratamiento AND tipo_movimiento = 'RETIRO_TRATAMIENTO'
                         ORDER BY id DESC LIMIT 1
                     )::text || ']%')
                 )
                 AND (
                     UPPER(BTRIM(mm_nc.articulo_numero)) = UPPER(BTRIM(mm.articulo_numero))
                     OR UPPER(BTRIM(mm_nc.articulo_numero)) = UPPER(BTRIM(a.numero))
                     OR (a.codigo_barras IS NOT NULL AND BTRIM(mm_nc.articulo_numero) = BTRIM(a.codigo_barras))
                 )
                WHERE ff.estado IN ('APROBADA', 'APROBADA_LOCAL')
                  AND (
                      mm_nc.id IS NOT NULL
                      OR (
                          ff.tipo_cbte IN (3, 8, 13)
                          AND mm.id_presupuesto_origen IS NOT NULL
                          AND (
                              ff.presupuesto_id = mm.id_presupuesto_origen
                              OR (p.factura_id IS NOT NULL AND ff.id = p.factura_id)
                          )
                          AND (
                              mm.articulo_numero IS NULL
                              OR EXISTS (
                                  SELECT 1 FROM public.factura_factura_items ffi
                                  WHERE ffi.factura_id = ff.id
                                    AND (
                                        UPPER(BTRIM(ffi.articulo_id)) = UPPER(BTRIM(mm.articulo_numero))
                                        OR UPPER(BTRIM(ffi.articulo_id)) = UPPER(BTRIM(a.numero))
                                        OR (a.codigo_barras IS NOT NULL AND BTRIM(ffi.articulo_id) = BTRIM(a.codigo_barras))
                                    )
                              )
                          )
                      )
                  )
                ORDER BY (mm_nc.id IS NOT NULL) DESC, ff.id DESC
                LIMIT 1
            ) nc ON TRUE
            WHERE ${where.join(' AND ')}
            ORDER BY mm.fecha_movimiento DESC, mm.id DESC
            LIMIT 500
        `;

        const result = await pool.query(sql, params);
        const rows = result.rows;

        // Deduplicar NC por nc_id al acumular KPIs para no duplicar montos si hubiera 2 descartes sobre la misma NC
        const ncsContabilizadas = new Set();
        let totalKilos = 0;
        let totalUnidades = 0;
        let totalCostoPerdido = 0;
        let totalNcNeto = 0;
        let totalNcTotal = 0;

        for (const r of rows) {
            totalKilos += parseFloat(r.kilos_descartados) || 0;
            totalUnidades += parseFloat(r.cantidad) || 0;
            totalCostoPerdido += parseFloat(r.costo_total_descarte) || 0;
            if (r.nc_id && !ncsContabilizadas.has(r.nc_id)) {
                ncsContabilizadas.add(r.nc_id);
                totalNcNeto += parseFloat(r.nc_imp_neto) || 0;
                totalNcTotal += parseFloat(r.nc_imp_total) || 0;
            }
        }

        res.json({
            success: true,
            resumen: {
                total_registros: rows.length,
                total_kilos: Math.round(totalKilos * 1000) / 1000,
                total_unidades: Math.round(totalUnidades * 1000) / 1000,
                total_costo_perdido: Math.round(totalCostoPerdido * 100) / 100,
                total_nc_neto: Math.round(totalNcNeto * 100) / 100,
                total_nc_total: Math.round(totalNcTotal * 100) / 100
            },
            data: rows
        });
    } catch (error) {
        console.error('❌ [MANTENIMIENTO] Error al obtener registro de descartes:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
}

/**
 * Orquestador: Genera Borrador de NC en Facturación y deduce stock local (Evita Doble Gasto)
 */
async function emitirNotaCreditoBorrador(req, res) {
    const client = await pool.connect();
    try {
        const payloadFacturacion = req.body;
        const itemsInfo = payloadFacturacion.items;
        const cliente_id = payloadFacturacion.cliente?.cliente_id || payloadFacturacion.cliente_id;
        let idPresupuestoOrigen = payloadFacturacion.id_presupuesto_origen
            ? (parseInt(String(payloadFacturacion.id_presupuesto_origen).replace(/^ADMIN-/i, '').trim(), 10) || null)
            : null;
        const topRawMov = payloadFacturacion.id_movimiento || (Array.isArray(itemsInfo) && itemsInfo[0] ? itemsInfo[0].id_movimiento : null);
        if (!idPresupuestoOrigen && topRawMov && String(topRawMov).trim().toUpperCase().startsWith('ADMIN-')) {
            const parsedAdmin = parseInt(String(topRawMov).trim().replace(/^ADMIN-/i, '').trim(), 10);
            if (!isNaN(parsedAdmin)) idPresupuestoOrigen = parsedAdmin;
        }
        const usuario = req.user ? req.user.username : 'SISTEMA';

        if (!cliente_id || !itemsInfo || !Array.isArray(itemsInfo) || itemsInfo.length === 0) {
            return res.status(400).json({ success: false, error: 'Faltan datos obligatorios.' });
        }

        console.log(`🧾 [MANTENIMIENTO_ORQ] Iniciando orquestación de NC. Cliente: ${cliente_id}`);

        await client.query('BEGIN');

        // 0.5. RECUPERAR DESCUENTO GLOBAL Y TRAZABILIDAD DE LA FACTURA / PRESUPUESTO ORIGEN (Fix Fuga Financiera NC + ADMIN-{id})
        let descuentoDecimal = 0;
        if (idPresupuestoOrigen) {
            const resP = await client.query(`
                SELECT p.id, p.descuento, p.origen_numero_factura, p.origen_punto_venta
                FROM public.presupuestos p
                WHERE p.id = $1
                   OR p.id = (SELECT pd_sub.id_presupuesto FROM public.presupuestos_detalles pd_sub WHERE pd_sub.id = $1 LIMIT 1)
                ORDER BY (p.id = $1) DESC
                LIMIT 1
            `, [idPresupuestoOrigen]);
            if (resP.rows.length > 0) {
                idPresupuestoOrigen = resP.rows[0].id;
                payloadFacturacion.id_presupuesto_origen = idPresupuestoOrigen;
                descuentoDecimal = parseFloat(resP.rows[0].descuento) || 0;

                if (!payloadFacturacion.factura_asociada_id && resP.rows[0].origen_numero_factura) {
                    const origRef = String(resP.rows[0].origen_numero_factura).trim();
                    const origPto = (resP.rows[0].origen_punto_venta && /^\d+$/.test(String(resP.rows[0].origen_punto_venta).trim()))
                        ? parseInt(String(resP.rows[0].origen_punto_venta).trim(), 10)
                        : null;
                    if (origRef) {
                        const resFacOrig = await client.query(`
                            SELECT f.id, f.pto_vta, f.tipo_cbte, f.concepto
                            FROM public.factura_facturas f
                            LEFT JOIN public.presupuestos p_orig ON f.presupuesto_id = p_orig.id
                            WHERE f.tipo_cbte IN (1, 6, 11)
                              AND f.estado != 'ANULADA'
                              AND (
                                  p_orig.id::text = $1
                                  OR p_orig.id_presupuesto_ext = $1
                                  OR ($1 ~ '^[0-9]+$' AND f.cbte_nro = $1::bigint)
                              )
                              AND ($2::int IS NULL OR f.pto_vta = $2::int)
                            ORDER BY (p_orig.id::text = $1) DESC, f.id DESC
                            LIMIT 1
                        `, [origRef, origPto]);
                        if (resFacOrig.rows.length > 0) {
                            payloadFacturacion.factura_asociada_id = resFacOrig.rows[0].id;
                        }
                    }
                }
            }
        }
        payloadFacturacion.es_nota_credito = true;
        if (!payloadFacturacion.cliente && cliente_id) {
            payloadFacturacion.cliente = { cliente_id };
        }
        if (descuentoDecimal === 0 && payloadFacturacion.factura_asociada_id) {
            const resFa = await client.query(`
                SELECT COALESCE(NULLIF(fa.descuento, 0), p.descuento, 0) as descuento
                FROM public.factura_facturas fa 
                LEFT JOIN public.presupuestos p ON fa.presupuesto_id = p.id 
                WHERE fa.id = $1
            `, [payloadFacturacion.factura_asociada_id]);
            if (resFa.rows.length > 0) {
                descuentoDecimal = parseFloat(resFa.rows[0].descuento) || 0;
            }
        }

        if (descuentoDecimal > 0) {
            console.log(`[MANTENIMIENTO_ORQ] Descuento activo detectado en comprobante origen: ${descuentoDecimal * 100}%. Conservando precio unitario original (${itemsInfo[0]?.p_unit}).`);
            payloadFacturacion.descuento = descuentoDecimal * 100;
        }

        if (!payloadFacturacion.presupuesto_id && idPresupuestoOrigen) {
            payloadFacturacion.presupuesto_id = idPresupuestoOrigen;
        }

        // Blindaje Estructural de Stock: La NC emitida desde Mantenimiento NO debe mover stock en depósito
        // porque la mercadería física permanece en Mantenimiento para su procesamiento.
        payloadFacturacion.mover_stock = false;
        payloadFacturacion.stock_descontado = true;
        payloadFacturacion.origen_comprobante = 'MANTENIMIENTO';

        // 0.8. Pre-validar y enriquecer ítems ANTES de llamar al microservicio de Facturación
        // Esto evita crear borradores huérfanos o duplicados en Facturación si falla alguna validación local.
        const itemsResueltos = [];
        for (const item of itemsInfo) {
            let articulo = item.articulo;

            // Fallback si no viene explícito
            if (!articulo && item.descripcion) {
                const match = item.descripcion.match(/Devolución:\s*(.+)/);
                if (match) articulo = match[1].trim();
            }

            if (!articulo) {
                throw new Error("No se pudo extraer el código del artículo en el payload.");
            }

            // Resolución de código de barras a SKU real y descripción oficial (incluyendo Bunker)
            let articuloReal = articulo;
            let codigoBarras = '';
            let descripcionOficial = item.descripcion || articulo;
            const resArt = await client.query(`
                SELECT a.numero, a.codigo_barras, COALESCE(ba.descripcion_generada, a.nombre) AS descripcion_oficial
                FROM public.articulos a
                LEFT JOIN public.bunker_articulos ba ON (ba.articulo_id::text = a.numero OR (a.codigo_barras IS NOT NULL AND ba.codigo_barras::text = a.codigo_barras))
                WHERE a.numero = $1 OR a.codigo_barras = $1
                LIMIT 1
            `, [articulo]);
            if (resArt.rows.length > 0) {
                articuloReal = resArt.rows[0].numero;
                codigoBarras = resArt.rows[0].codigo_barras || '';
                if (resArt.rows[0].descripcion_oficial) {
                    descripcionOficial = resArt.rows[0].descripcion_oficial;
                }
            }

            // Actualizar el item que viajará a Facturación con el SKU y descripción oficiales
            item.articulo = articuloReal;
            item.articulo_id = articuloReal;
            item.descripcion = descripcionOficial;

            // CHECK EXCLUSIÓN MUTUA: Verificar que este movimiento específico no haya sido conciliado ya
            const lomaCheck = `
                SELECT 1
                FROM public.mantenimiento_conciliacion_items mci
                JOIN public.mantenimiento_movimientos mm ON mm.id = mci.id_movimiento_origen
                WHERE mm.id_presupuesto_origen = $1
                  AND (mm.articulo_numero = $2 OR (mm.articulo_numero = $3 AND $3 != ''))
                LIMIT 1
            `;
            const resLomaCheck = await client.query(lomaCheck, [idPresupuestoOrigen, articuloReal, codigoBarras]);
            if (resLomaCheck.rowCount > 0) {
                throw new Error(`Exclusión Mutua: El artículo ${articuloReal} ya ha sido conciliado vía Lomasoft.`);
            }

            // Verificar si el movimiento ya posee una EMISION_NC activa
            const rawMovId = item.id_movimiento || (req.body ? req.body.id_movimiento : null);
            if (rawMovId) {
                const dupNcCheck = await client.query(`
                    SELECT id, observaciones FROM public.mantenimiento_movimientos
                    WHERE tipo_movimiento = 'EMISION_NC'
                      AND estado NOT IN ('ANULADO', 'REVERTIDO')
                      AND observaciones LIKE '%[MovID: ' || $1::text || ']%'
                    ORDER BY id DESC
                    LIMIT 1
                `, [String(rawMovId)]);
                if (dupNcCheck.rowCount > 0) {
                    const obsPrev = dupNcCheck.rows[0].observaciones || '';
                    const matchId = obsPrev.match(/\[NC Generada ID:\s*(\d+)\]/);
                    const existingNcId = matchId ? parseInt(matchId[1]) : null;
                    if (existingNcId) {
                        const resCheckFac = await client.query('SELECT id, estado FROM public.factura_facturas WHERE id = $1', [existingNcId]);
                        if (resCheckFac.rowCount > 0) {
                            const estadoFac = resCheckFac.rows[0].estado;
                            if (estadoFac === 'BORRADOR') {
                                await client.query('COMMIT');
                                console.log(`ℹ️ [MANTENIMIENTO_ORQ] Idempotencia: El movimiento #${rawMovId} ya está vinculado al Borrador NC #${existingNcId}.`);
                                return res.json({
                                    success: true,
                                    idempotente: true,
                                    message: 'Borrador ya generado y disponible en Facturación.',
                                    factura_id: existingNcId
                                });
                            } else if (estadoFac === 'APROBADA' || estadoFac === 'APROBADA_LOCAL') {
                                throw new Error(`El movimiento #${rawMovId} ya posee una Nota de Crédito emitida y aprobada (#${existingNcId}).`);
                            }
                        } else {
                            // El borrador previo fue eliminado en Facturación: anulamos la auditoría huérfana y permitimos regenerar
                            await client.query("UPDATE public.mantenimiento_movimientos SET estado = 'ANULADO' WHERE id = $1", [dupNcCheck.rows[0].id]);
                        }
                    }
                }
            }

            // Verificar también NCs emitidas directamente desde Presupuestos / Devoluciones / Facturación
            if (idPresupuestoOrigen) {
                const extNcCheck = await client.query(`
                    SELECT ff.id, ff.estado, ff.pto_vta, ff.cbte_nro, ff.cae
                    FROM public.factura_facturas ff
                    LEFT JOIN public.presupuestos p_orig ON p_orig.id = $1
                    WHERE ff.tipo_cbte IN (3, 8, 13)
                      AND COALESCE(UPPER(ff.estado), '') NOT IN ('ANULADA', 'RECHAZADA')
                      AND (
                          ff.presupuesto_id = $1
                          OR (p_orig.factura_id IS NOT NULL AND ff.id = p_orig.factura_id)
                      )
                      AND EXISTS (
                          SELECT 1
                          FROM public.factura_factura_items ffi
                          WHERE ffi.factura_id = ff.id
                            AND (
                                UPPER(BTRIM(ffi.articulo_id)) = UPPER(BTRIM($2))
                                OR ($3 <> '' AND BTRIM(ffi.articulo_id) = BTRIM($3))
                            )
                      )
                    ORDER BY ff.id DESC
                    LIMIT 1
                `, [idPresupuestoOrigen, articuloReal, codigoBarras]);
                if (extNcCheck.rowCount > 0) {
                    const extNc = extNcCheck.rows[0];
                    if (extNc.estado === 'BORRADOR') {
                        await client.query('COMMIT');
                        return res.json({
                            success: true,
                            idempotente: true,
                            message: 'Ya existe un Borrador de NC generado desde Facturación.',
                            factura_id: extNc.id
                        });
                    }
                    const nroStr = extNc.cbte_nro ? `${String(extNc.pto_vta || 0).padStart(4, '0')}-${String(extNc.cbte_nro).padStart(8, '0')}` : `#${extNc.id}`;
                    throw new Error(`Este artículo ya posee una Nota de Crédito emitida desde Facturación (${nroStr}). Refrescá la tabla para elegir su destino físico.`);
                }
            }

            itemsResueltos.push({
                item,
                articuloReal,
                codigoBarras,
                rawMovId,
                cantidadEmitida: parseFloat(item.qty || 0)
            });
        }

        // 1. Enviar a Facturación (Server-to-Server)
        console.log(`📡 [MANTENIMIENTO_ORQ] Solicitando Borrador a Facturación (Mover Stock: false)...`);
        let factura_generada_id = null;

        const facturacionUrl = process.env.FACTURACION_API_URL || 'http://localhost:3004';
        const fetchResponse = await fetch(`${facturacionUrl}/facturacion/facturas`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payloadFacturacion)
        });

        const resultFacturacion = await fetchResponse.json();

        if (!fetchResponse.ok || !resultFacturacion.success) {
            throw new Error(resultFacturacion.error || resultFacturacion.message || 'Error del microservicio de Facturación');
        }

        factura_generada_id = resultFacturacion.data.id;
        console.log(`✅ [MANTENIMIENTO_ORQ] Facturación respondió con Borrador ID: ${factura_generada_id}`);

        for (const resolved of itemsResueltos) {
            const { articuloReal, rawMovId, cantidadEmitida } = resolved;

            // 1. Obtener Stock Actual (SIN DEDUCIRLO: Modelo Lomasoft)
            const stockQuery = `
                SELECT stock_mantenimiento 
                FROM public.stock_real_consolidado 
                WHERE articulo_numero = $1 OR codigo_barras = $1
                FOR UPDATE
            `;
            const resStock = await client.query(stockQuery, [articuloReal]);

            if (resStock.rows.length > 0) {
                const pesoOriginal = parseFloat(resStock.rows[0].stock_mantenimiento || 0);

                if (pesoOriginal < cantidadEmitida) {
                    console.warn(`[ALERTA SOBRE-DEVOLUCION] ${articuloReal} Solo hay ${pesoOriginal} en mantenimiento, se emitió un borrador por ${cantidadEmitida}.`);
                }
                // ¡RESTA PREMATURA ELIMINADA!
                // El stock físico de Mantenimiento queda intacto.
                // Será deducido por liberarStock o transferirAIngredientes al asignar destino físico post-CAE.
            }

            // 2. REGISTRAR MOVIMIENTO DE SALIDA (AUDITORÍA LÓGICA / MUTEX)
            const movIdTag = rawMovId ? String(rawMovId) : '';
            const obsFinal = `[NC Generada ID: ${factura_generada_id || 'SBD'}]${movIdTag ? ` [MovID: ${movIdTag}]` : ''} Emisión de NC Borrador. Cliente #${cliente_id}`;

            const insertMov = `
                INSERT INTO public.mantenimiento_movimientos 
                (id_presupuesto_origen, articulo_numero, cantidad, usuario, tipo_movimiento, observaciones, estado)
                VALUES ($1, $2, $3, $4, 'EMISION_NC', $5, 'FINALIZADO')
                RETURNING id
            `;
            await client.query(insertMov, [idPresupuestoOrigen, articuloReal, cantidadEmitida, usuario, obsFinal]);

            // 3. ANOTAR EN EL MOVIMIENTO FÍSICO DE ORIGEN LA NC VINCULADA SIN FINALIZAR EL STOCK FÍSICO
            // Soporta tanto IDs numéricos de mantenimiento_movimientos como identificadores virtuales ADMIN-{id}
            if (rawMovId) {
                const rawMovStr = String(rawMovId).trim();
                const isAdminMov = rawMovStr.toUpperCase().startsWith('ADMIN-');
                const numericMovId = (!isAdminMov && /^\d+$/.test(rawMovStr)) ? parseInt(rawMovStr, 10) : null;
                if (numericMovId) {
                    await client.query(`
                        UPDATE public.mantenimiento_movimientos
                        SET articulo_numero = $3,
                            observaciones = COALESCE(observaciones, '') || ' [NC Generada ID: ' || $1::text || ']'
                        WHERE id = $2
                    `, [String(factura_generada_id), numericMovId, articuloReal]);
                    console.log(`🔒 [MANTENIMIENTO_ORQ] Movimiento origen #${numericMovId} anotado con NC ID #${factura_generada_id}.`);
                } else if (isAdminMov) {
                    const adminPresId = parseInt(rawMovStr.replace(/^ADMIN-/i, '').trim(), 10);
                    if (!isNaN(adminPresId)) {
                        await client.query(`
                            UPDATE public.presupuestos
                            SET estado = 'Conciliado',
                                factura_id = COALESCE(factura_id, $2)
                            WHERE id = $1
                        `, [adminPresId, factura_generada_id]);
                        console.log(`🔒 [MANTENIMIENTO_ORQ] Presupuesto Administrativo NC #${adminPresId} (${rawMovStr}) marcado como Conciliado con NC ID #${factura_generada_id}.`);
                    }
                }
            }
        }

        // Sincronización Inversa: Marcar la Orden de Retiro / Administrativa NC generada como Conciliada para bloquear UI en Presupuestos
        if (idPresupuestoOrigen) {
            const idPresupInt = parseInt(String(idPresupuestoOrigen).replace(/^ADMIN-/i, '').trim(), 10) || 0;
            const updatePresupuesto = `
                UPDATE public.presupuestos
                SET estado = 'Conciliado'
                WHERE (
                    origen_numero_factura = $1::text
                    OR id::text = $1::text
                    OR ($2::int > 0 AND id = $2::int)
                    OR ($2::int > 0 AND origen_numero_factura IN (
                        SELECT ff.cbte_nro::text
                        FROM public.factura_facturas ff
                        WHERE ff.presupuesto_id = $2::int AND ff.cbte_nro IS NOT NULL
                    ))
                )
                  AND (tipo_comprobante = 'Orden de Retiro' OR estado IN ('Orden de Retiro', 'Administrativa NC'))
                  AND (estado IS NULL OR estado != 'Conciliado')
            `;
            await client.query(updatePresupuesto, [String(idPresupuestoOrigen), idPresupInt]);
            console.log(`🔒 [MANTENIMIENTO_ORQ] Orden de Retiro vinculada al presupuesto #${idPresupuestoOrigen} bloqueada como Conciliada.`);
        }

        await client.query('COMMIT');

        console.log(`✅ [MANTENIMIENTO_ORQ] Transacción completada con éxito. Stock deducido y borrador NC creado.`);
        res.json({
            success: true,
            message: 'Borrador generado y stock descontado exitosamente.',
            factura_id: factura_generada_id
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ [MANTENIMIENTO_ORQ] Error en orquestación:', error.message);
        res.status(500).json({ success: false, error: error.message });
    } finally {
        client.release();
    }
}

/**
 * Revertir Movimiento (Undo)
 * Principalmente para "Enviar a Ventas" (LIBERACION) realizado por error.
 */
async function revertirMovimiento(req, res) {
    const client = await pool.connect();
    try {
        const { id_movimiento } = req.body;
        const usuario = (req.user ? req.user.username : null) || req.body.usuario || 'SISTEMA';

        if (!id_movimiento) {
            return res.status(400).json({ success: false, error: 'ID de movimiento requerido' });
        }

        await client.query('BEGIN');

        // 1. Obtener el movimiento original
        const movQuery = `
            SELECT * FROM public.mantenimiento_movimientos 
            WHERE id = $1 FOR UPDATE
        `;
        const resMov = await client.query(movQuery, [id_movimiento]);

        if (resMov.rows.length === 0) throw new Error('Movimiento no encontrado');
        const mov = resMov.rows[0];

        if (mov.estado === 'REVERTIDO') throw new Error('Este movimiento ya fue revertido anteriormente.');

        // Solo permitimos revertir LIBERACION por ahora (lo solicitado)
        if (mov.tipo_movimiento !== 'LIBERACION') {
            throw new Error('Solo se pueden revertir envíos a Ventas (LIBERACION) por el momento.');
        }

        const metaLib = parsearMetadatosLiberacionObs(mov.observaciones);
        const usuarioIdNum = /^\d+$/.test(String(usuario || '').trim()) ? parseInt(String(usuario).trim(), 10) : null;

        // Caso especial: reversión de LIBERACION generada desde un Ingrediente a Granel en Mantenimiento
        if (metaLib.desdeIngrediente) {
            const { ingredienteId: ingOrigId, kilosOrigen, cantidadDestino: cantDestIng, articuloDestino: artDestIng } = metaLib.desdeIngrediente;
            const fichaDestIng = await resolverFichaArticuloMant(client, artDestIng || mov.articulo_numero);

            if (!metaLib.sinDuplicarStock) {
                await client.query(`
                    UPDATE public.stock_real_consolidado
                    SET stock_ajustes = COALESCE(stock_ajustes, 0) - $1,
                        stock_consolidado = COALESCE(stock_lomasoft, 0) + COALESCE(stock_movimientos, 0) + (COALESCE(stock_ajustes, 0) - $1),
                        ultima_actualizacion = NOW()
                    WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))
                `, [cantDestIng, fichaDestIng.numero]);

                await client.query(`
                    INSERT INTO public.stock_ventas_movimientos (
                        articulo_numero, codigo_barras, kilos, cantidad, tipo, fecha, usuario_id, origen_ingreso, observaciones
                    ) VALUES ($1, $2, 0, $3, 'ANULACION_LIBERACION_MANTENIMIENTO', NOW(), $4, 'mantenimiento', $5)
                `, [fichaDestIng.numero, fichaDestIng.codigo_barras || fichaDestIng.numero, -cantDestIng, usuarioIdNum, `Reversión de liberación granel #${mov.id}`]);
            }

            await client.query(
                `UPDATE public.mantenimiento_movimientos SET estado = 'REVERTIDO', observaciones = COALESCE(observaciones, '') || ' [REVERTIDO]' WHERE id = $1`,
                [id_movimiento]
            );

            let movOrigenReabiertoId = null;
            const movOrigen = await resolverMovimientoOrigenDeLiberacion(client, mov);
            if (movOrigen) {
                if (String(movOrigen.estado || '').toUpperCase() !== 'FINALIZADO') {
                    await client.query(
                        `UPDATE public.mantenimiento_movimientos SET cantidad = COALESCE(cantidad, 0) + $1 WHERE id = $2`,
                        [kilosOrigen, movOrigen.id]
                    );
                } else {
                    await client.query(`
                        UPDATE public.mantenimiento_movimientos
                        SET estado = 'PENDIENTE',
                            cantidad = $1,
                            observaciones = BTRIM(REPLACE(COALESCE(observaciones, ''), '[Limpieza: Mantenimiento (Granel) -> Ventas]', ''))
                        WHERE id = $2
                    `, [kilosOrigen, movOrigen.id]);
                }
                movOrigenReabiertoId = movOrigen.id;
            } else {
                const ingFallback = await client.query(`
                    INSERT INTO public.mantenimiento_movimientos (
                        ingrediente_id, cantidad, usuario, tipo_movimiento, observaciones, fecha_movimiento, estado
                    ) VALUES ($1, $2, $3, 'TRASLADO_INTERNO_INGREDIENTES', $4, NOW(), 'PENDIENTE')
                    RETURNING id
                `, [ingOrigId, kilosOrigen, usuario, `Reingreso por reversión de liberación granel #${id_movimiento}`]);
                movOrigenReabiertoId = ingFallback.rows[0].id;
            }

            await client.query(`
                INSERT INTO public.mantenimiento_movimientos (
                    articulo_numero, ingrediente_id, cantidad, usuario, tipo_movimiento, observaciones, fecha_movimiento, estado
                ) VALUES ($1, $2, $3, $4, 'REVERSION', $5, NOW(), 'AUTOMATICO')
            `, [fichaDestIng.numero, ingOrigId, cantDestIng, usuario, `Reversión de liberación granel #${id_movimiento} (+${kilosOrigen} kg en mov #${movOrigenReabiertoId})`]);

            await client.query('COMMIT');
            return res.json({
                success: true,
                mov_origen_reabierto_id: movOrigenReabiertoId,
                articulo_destino: fichaDestIng.numero,
                cantidad_destino: cantDestIng,
                kilos_restaurados: kilosOrigen,
                message: `Liberación #${id_movimiento} revertida. Se restauraron ${kilosOrigen} kg del granel en Mantenimiento (#${movOrigenReabiertoId}).`
            });
        }

        const cantidadOrigen = round3Mant(parseFloat(mov.cantidad));
        const articuloOrigen = mov.articulo_numero;
        const fichaOrigen = await resolverFichaArticuloMant(client, articuloOrigen);
        const articuloDestino = (metaLib.reenvasado && metaLib.reenvasado.articuloDestino)
            ? metaLib.reenvasado.articuloDestino
            : articuloOrigen;
        const fichaDestino = (articuloDestino && articuloDestino.toUpperCase() !== String(articuloOrigen || '').toUpperCase())
            ? await resolverFichaArticuloMant(client, articuloDestino)
            : fichaOrigen;
        const esReenvasadoDistinto = fichaOrigen.numero.toUpperCase() !== fichaDestino.numero.toUpperCase();

        let cantidadDestino = cantidadOrigen;
        if (metaLib.reenvasado && metaLib.reenvasado.cantidadDestino > 0) {
            cantidadDestino = round3Mant(metaLib.reenvasado.cantidadDestino);
        } else if (esReenvasadoDistinto) {
            const factorKilos = (fichaOrigen.kilos_unidad || 1) / (fichaDestino.kilos_unidad || fichaOrigen.kilos_unidad || 1);
            cantidadDestino = round3Mant(cantidadOrigen * factorKilos) || cantidadOrigen;
        }

        console.log(`↩️ [MANTENIMIENTO] Revirtiendo LIBERACION #${id_movimiento}: ${cantidadOrigen} u. ${fichaOrigen.numero} <- ${cantidadDestino} u. ${fichaDestino.numero} (sinDup=${metaLib.sinDuplicarStock})`);

        // 2. Revertir cambios en Stock
        const esAjusteConciliacion = /Reversi[oó]n por Conciliaci[oó]n/i.test(String(mov.observaciones || ''));
        let yaCerradoPorOtroDestino = false;
        if (mov.id_presupuesto_origen && !metaLib.movOrigenId) {
            const resCierrePrev = await client.query(`
                SELECT 1
                FROM public.mantenimiento_movimientos
                WHERE id_presupuesto_origen = $1
                  AND id <> $2
                  AND estado = 'FINALIZADO'
                  AND tipo_movimiento IN ('TRANSF_INGREDIENTE', 'DESCARTE')
                  AND UPPER(BTRIM(COALESCE(articulo_numero, ''))) = UPPER(BTRIM($3))
                LIMIT 1
            `, [mov.id_presupuesto_origen, mov.id, fichaOrigen.numero || '']);
            yaCerradoPorOtroDestino = resCierrePrev.rowCount > 0;
        }

        // 2a. Descontar stock sano del DESTINO (solo si la liberación sumó stock en Ventas)
        if (!metaLib.sinDuplicarStock) {
            await client.query(`
                UPDATE public.stock_real_consolidado
                SET stock_ajustes = COALESCE(stock_ajustes, 0) - $1,
                    stock_consolidado = COALESCE(stock_lomasoft, 0) + COALESCE(stock_movimientos, 0) + (COALESCE(stock_ajustes, 0) - $1),
                    ultima_actualizacion = NOW()
                WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))
            `, [cantidadDestino, fichaDestino.numero]);

            await client.query(`
                INSERT INTO public.stock_ventas_movimientos (
                    articulo_numero, codigo_barras, kilos, cantidad, tipo, fecha, usuario_id, origen_ingreso, observaciones
                ) VALUES ($1, $2, 0, $3, 'ANULACION_LIBERACION_MANTENIMIENTO', NOW(), $4, 'mantenimiento', $5)
            `, [fichaDestino.numero, fichaDestino.codigo_barras || fichaDestino.numero, -cantidadDestino, usuarioIdNum, `Reversión de liberación #${mov.id}`]);
        }

        // 2b. Restaurar stock_mantenimiento en el ORIGEN
        if (!esAjusteConciliacion && !yaCerradoPorOtroDestino) {
            await client.query(`
                UPDATE public.stock_real_consolidado
                SET stock_mantenimiento = COALESCE(stock_mantenimiento, 0) + $1,
                    ultima_actualizacion = NOW()
                WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))
            `, [cantidadOrigen, fichaOrigen.numero]);
        }

        // 3. Marcar movimiento LIBERACION como REVERTIDO
        await client.query(
            `UPDATE public.mantenimiento_movimientos SET estado = 'REVERTIDO', observaciones = COALESCE(observaciones, '') || ' [REVERTIDO]' WHERE id = $1`,
            [id_movimiento]
        );

        // 4. Reabrir o sumar saldo al movimiento original en la Mesa de Mantenimiento
        let movOrigenReabiertoId = null;
        if (!esAjusteConciliacion && !yaCerradoPorOtroDestino) {
            const movOrigen = await resolverMovimientoOrigenDeLiberacion(client, mov);
            if (movOrigen) {
                const origEstado = String(movOrigen.estado || '').toUpperCase();
                if (origEstado !== 'FINALIZADO') {
                    const cantActualOrig = round3Mant(parseFloat(movOrigen.cantidad) || 0);
                    const nuevaCantOrig = round3Mant(cantActualOrig + cantidadOrigen);
                    const factorUp = cantActualOrig > 0 ? (nuevaCantOrig / cantActualOrig) : 1;
                    const obsUp = ajustarKilosJsonObservaciones(String(movOrigen.observaciones || ''), factorUp);
                    await client.query(`
                        UPDATE public.mantenimiento_movimientos
                        SET cantidad = $1,
                            observaciones = $2
                        WHERE id = $3
                    `, [nuevaCantOrig, obsUp, movOrigen.id]);
                } else {
                    const obsLimpiada = String(movOrigen.observaciones || '').replace('[Limpieza: Mantenimiento -> Ventas]', '').trim();
                    const obsRestaurada = ajustarKilosJsonObservaciones(obsLimpiada, 1);
                    await client.query(`
                        UPDATE public.mantenimiento_movimientos
                        SET estado = 'CONCILIADO',
                            cantidad = $1,
                            observaciones = $2
                        WHERE id = $3
                    `, [cantidadOrigen, obsRestaurada, movOrigen.id]);
                }
                movOrigenReabiertoId = movOrigen.id;
            } else {
                const ingFallback = await client.query(`
                    INSERT INTO public.mantenimiento_movimientos (
                        articulo_numero, cantidad, usuario, tipo_movimiento, observaciones, fecha_movimiento, estado,
                        id_presupuesto_origen, id_orden_tratamiento
                    ) VALUES ($1, $2, $3, 'INGRESO', $4, NOW(), 'CONCILIADO', $5, $6)
                    RETURNING id
                `, [fichaOrigen.numero, cantidadOrigen, usuario, `Reingreso por reversión de liberación #${id_movimiento}`, mov.id_presupuesto_origen || null, mov.id_orden_tratamiento || null]);
                movOrigenReabiertoId = ingFallback.rows[0].id;
            }
        }

        // 5. Contra-asiento de auditoría en historial
        await client.query(`
            INSERT INTO public.mantenimiento_movimientos (
                articulo_numero, cantidad, usuario, tipo_movimiento, observaciones, fecha_movimiento, estado
            ) VALUES ($1, $2, $3, 'REVERSION', $4, NOW(), 'AUTOMATICO')
        `, [
            fichaOrigen.numero,
            cantidadOrigen,
            usuario,
            `Reversión de mov #${id_movimiento}${movOrigenReabiertoId ? ` (reabrió mov #${movOrigenReabiertoId} en Mantenimiento)` : ''}`
        ]);

        await client.query('COMMIT');

        res.json({
            success: true,
            mov_origen_reabierto_id: movOrigenReabiertoId,
            articulo_origen: fichaOrigen.numero,
            articulo_destino: fichaDestino.numero,
            cantidad_origen: cantidadOrigen,
            cantidad_destino: cantidadDestino,
            message: movOrigenReabiertoId
                ? `Liberación #${id_movimiento} revertida. El bulto (#${movOrigenReabiertoId}) volvió a la Mesa de Mantenimiento.`
                : 'Operación revertida exitosamente.'
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Error revirtiendo movimiento:', error);
        res.status(500).json({ success: false, error: error.message });
    } finally {
        client.release();
    }
}

/**
 * GET /api/produccion/mantenimiento/lote-opciones?movimiento_id=ID&articulo_destino=SKU
 * Devuelve fichas canónicas de origen/destino, conversión sugerida por peso y opciones deterministas de lote.
 */
async function obtenerOpcionesLoteMantenimiento(req, res) {
    try {
        const movIdRaw = req.query.movimiento_id;
        const artDestOverride = req.query.articulo_destino ? String(req.query.articulo_destino).trim() : null;
        if (!movIdRaw) {
            return res.status(400).json({ success: false, error: 'Se requiere movimiento_id.' });
        }
        const movId = parseInt(String(movIdRaw), 10);
        if (!Number.isInteger(movId) || movId <= 0) {
            return res.status(400).json({ success: false, error: 'movimiento_id inválido.' });
        }

        const movRes = await pool.query(`SELECT * FROM public.mantenimiento_movimientos WHERE id = $1 LIMIT 1`, [movId]);
        if (movRes.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Movimiento no encontrado.' });
        }
        const mov = movRes.rows[0];
        const esLiberacion = mov.tipo_movimiento === 'LIBERACION';
        const metaLib = esLiberacion ? parsearMetadatosLiberacionObs(mov.observaciones) : {};
        const movOrigen = esLiberacion ? await resolverMovimientoOrigenDeLiberacion(pool, mov) : mov;

        const artOrigenCode = mov.articulo_numero || movOrigen?.articulo_numero || '';
        const artDestCode = artDestOverride || (esLiberacion && (metaLib.desdeIngrediente?.articuloDestino || metaLib.reenvasado?.articuloDestino)) || artOrigenCode;

        const [fichaOrigen, fichaDestino, datosEtiq] = await Promise.all([
            artOrigenCode ? resolverFichaArticuloMant(pool, artOrigenCode) : Promise.resolve(null),
            artDestCode ? resolverFichaArticuloMant(pool, artDestCode) : Promise.resolve(null),
            extraerDatosEtiquetaOrigen(pool, movOrigen)
        ]);

        const cantidadOrigen = round3Mant(parseFloat(mov.cantidad) || parseFloat(movOrigen?.cantidad) || 1);
        const pesoOrigenKg = fichaOrigen
            ? round3Mant(cantidadOrigen * (fichaOrigen.kilos_unidad || 1))
            : round3Mant(parseFloat(mov.cantidad) || 0);
        const esDistintoSku = Boolean(fichaOrigen && fichaDestino && fichaOrigen.numero.toUpperCase() !== fichaDestino.numero.toUpperCase());
        let cantidadDestinoSugerida = cantidadOrigen;
        if (esDistintoSku) {
            if (!artDestOverride && esLiberacion && metaLib.reenvasado?.cantidadDestino > 0) {
                cantidadDestinoSugerida = round3Mant(metaLib.reenvasado.cantidadDestino);
            } else {
                cantidadDestinoSugerida = round3Mant(pesoOrigenKg / (fichaDestino.kilos_unidad || 1)) || cantidadOrigen;
            }
        } else if (!fichaOrigen && fichaDestino && mov.ingrediente_id) {
            const rawDiv = pesoOrigenKg / (fichaDestino.kilos_unidad || 1);
            cantidadDestinoSugerida = rawDiv >= 1 ? Math.floor(rawDiv) : round3Mant(rawDiv);
        }
        const cantidadActualAcreditada = esLiberacion
            ? (metaLib.desdeIngrediente?.cantidadDestino || metaLib.reenvasado?.cantidadDestino || cantidadOrigen)
            : cantidadDestinoSugerida;

        const opcionesMap = new Map();
        const addOpcion = (codigoRaw, origen, etiqueta, detalle = '') => {
            const codigo = sanitizarCodigoLoteMant(codigoRaw);
            if (!codigo || opcionesMap.has(codigo)) return;
            opcionesMap.set(codigo, { codigo, origen, etiqueta, detalle });
        };

        // 1. Lote ya registrado en la LIBERACION
        if (metaLib.loteAsignado) {
            addOpcion(metaLib.loteAsignado, 'LOTE_REGISTRADO', `Lote asignado: ${metaLib.loteAsignado}`, 'Registrado en esta liberación');
        }

        // 2. Lote informado en el retiro / check-in (ej. 2E1C36BB -> L4BCZHQ3)
        let loteRetiroCanonico = null;
        if (datosEtiq.numero_lote_informado) {
            const inf = String(datosEtiq.numero_lote_informado).trim();
            const vRes = await pool.query(`
                SELECT lote_codigo_corto, LEFT(BTRIM(COALESCE(lote_id_supabase, '')), 8) AS short_uuid, proveedor_nombre
                FROM public.bunker_lotes_vinculos
                WHERE UPPER(BTRIM(COALESCE(lote_codigo_corto, ''))) = UPPER(BTRIM($1))
                   OR UPPER(LEFT(BTRIM(COALESCE(lote_id_supabase, '')), 8)) = UPPER(BTRIM($1))
                ORDER BY fecha_vinculacion DESC
                LIMIT 1
            `, [inf]);
            if (vRes.rows.length > 0 && vRes.rows[0].lote_codigo_corto) {
                const v = vRes.rows[0];
                loteRetiroCanonico = sanitizarCodigoLoteMant(v.lote_codigo_corto);
                addOpcion(
                    loteRetiroCanonico,
                    'LOTE_RETIRO_ORIGEN',
                    `Lote del retiro: ${loteRetiroCanonico}`,
                    `Original: ${inf}${v.proveedor_nombre ? ` · ${v.proveedor_nombre}` : ''}`
                );
            } else {
                loteRetiroCanonico = sanitizarCodigoLoteMant(inf);
                addOpcion(loteRetiroCanonico, 'LOTE_RETIRO_ORIGEN', `Lote del retiro: ${loteRetiroCanonico}`, 'Informado en recepción/check-in');
            }
        }

        // 3. Carros de producción recientes del artículo destino (ej. L-3051, L-3115)
        const skusParaBuscar = Array.from(new Set([fichaDestino?.numero, fichaOrigen?.numero].filter(Boolean)));
        if (fichaDestino?.numero) {
            const carrosRes = await pool.query(`
                SELECT DISTINCT ON (carro_id) carro_id, fecha
                FROM public.stock_ventas_movimientos
                WHERE carro_id IS NOT NULL
                  AND UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))
                ORDER BY carro_id DESC, fecha DESC
                LIMIT 5
            `, [fichaDestino.numero]);
            const fechaRefMs = datosEtiq.fecha_referencia ? new Date(datosEtiq.fecha_referencia).getTime() : null;
            let carroCercano = null;
            if (fechaRefMs && Number.isFinite(fechaRefMs)) {
                const anteriores = carrosRes.rows.filter(c => new Date(c.fecha).getTime() <= fechaRefMs);
                if (anteriores.length > 0) carroCercano = anteriores[0];
            }
            if (carroCercano) {
                const fStr = new Date(carroCercano.fecha).toLocaleDateString('es-AR');
                addOpcion(`L-${carroCercano.carro_id}`, 'LOTE_FACTURA_O_PRODUCCION', `Carro próximo al despacho: L-${carroCercano.carro_id}`, `Producido el ${fStr}`);
            }
            for (const c of carrosRes.rows.slice(0, 3)) {
                const fStr = new Date(c.fecha).toLocaleDateString('es-AR');
                addOpcion(`L-${c.carro_id}`, 'LOTE_FACTURA_O_PRODUCCION', `Carro producción: L-${c.carro_id}`, `Producido el ${fStr}`);
            }
        }

        // 4. Lotes Búnker (bunker_lotes_vinculos) y aperturas recientes
        if (skusParaBuscar.length > 0) {
            const bLotesRes = await pool.query(`
                SELECT DISTINCT ON (UPPER(BTRIM(v.lote_codigo_corto)))
                    v.lote_codigo_corto, v.proveedor_nombre, v.fecha_vinculacion, d.destino_id
                FROM public.bunker_lotes_destinos d
                JOIN public.bunker_lotes_vinculos v ON v.id = d.vinculo_id
                WHERE UPPER(BTRIM(d.destino_id)) = ANY($1::text[])
                  AND v.lote_codigo_corto IS NOT NULL
                  AND BTRIM(v.lote_codigo_corto) <> ''
                ORDER BY UPPER(BTRIM(v.lote_codigo_corto)), v.fecha_vinculacion DESC
                LIMIT 5
            `, [skusParaBuscar.map(s => s.toUpperCase())]);
            for (const bl of bLotesRes.rows) {
                const fStr = bl.fecha_vinculacion ? new Date(bl.fecha_vinculacion).toLocaleDateString('es-AR') : '';
                addOpcion(bl.lote_codigo_corto, 'LOTE_FACTURA_O_PRODUCCION', `Lote Búnker (${bl.destino_id}): ${bl.lote_codigo_corto}`, `${bl.proveedor_nombre || ''}${fStr ? ` · ${fStr}` : ''}`.trim());
            }
        }

        // 5. Nuevo lote determinista de Mantenimiento (LM-XXXX)
        const loteMantenimiento = `LM-${String(mov.id).padStart(4, '0')}`;
        addOpcion(loteMantenimiento, 'LOTE_MANTENIMIENTO', `Nuevo Lote Mantenimiento: ${loteMantenimiento}`, 'Ideal para bulto sin etiqueta o reacondicionado');

        const opciones = Array.from(opcionesMap.values());
        let loteRecomendado = loteMantenimiento;
        if (metaLib.loteAsignado) {
            loteRecomendado = sanitizarCodigoLoteMant(metaLib.loteAsignado);
        } else if (loteRetiroCanonico) {
            loteRecomendado = loteRetiroCanonico;
        } else if (!datosEtiq.sin_datos_etiqueta && opciones.length > 0) {
            loteRecomendado = opciones[0].codigo;
        }

        // 6. Si una liberación quedó como fracción/media caja sin reenvasar (ej. 0.5 u. NMELCHx10 = 5 kg),
        //    buscar fracción hermana en abrir_caja_aprendizaje (con respaldos deterministas Búnker)
        let sugerenciaReclasificacionFraccion = null;
        if (esLiberacion && !esDistintoSku && fichaOrigen && pesoOrigenKg > 0 && cantidadOrigen < 1) {
            const { ensureTablaAprendizaje } = require('./abrirCaja');
            const { validarCompatibilidadApertura } = require('../utils/abrirCajaValidacion');
            await ensureTablaAprendizaje(pool).catch(() => {});

            const fracRes = await pool.query(`
                SELECT
                    apr.codigo_unidad,
                    apr.unidades_por_caja,
                    COALESCE(NULLIF(BTRIM(a.nombre), ''), NULLIF(BTRIM(ba.descripcion_generada), ''), apr.codigo_unidad) AS nombre,
                    COALESCE(NULLIF(BTRIM(a.codigo_barras), ''), NULLIF(BTRIM(src.codigo_barras), ''), NULLIF(BTRIM(ba.codigo_barras), ''), apr.codigo_unidad) AS codigo_barras,
                    COALESCE(NULLIF(src.kilos_unidad, 0), NULLIF(ba.kilos_unidad, 0), 0) AS kilos_unidad
                FROM public.abrir_caja_aprendizaje apr
                LEFT JOIN public.articulos a ON UPPER(BTRIM(a.numero)) = UPPER(BTRIM(apr.codigo_unidad))
                LEFT JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(apr.codigo_unidad))
                LEFT JOIN public.stock_real_consolidado src ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(apr.codigo_unidad))
                WHERE UPPER(BTRIM(apr.codigo_caja)) = UPPER(BTRIM($1))
                ORDER BY COALESCE(apr.es_canonico, false) DESC, apr.veces_usado DESC
                LIMIT 3
            `, [fichaOrigen.numero]);
            for (const f of fracRes.rows) {
                const kgHijo = parseFloat(f.kilos_unidad) || 0;
                if (kgHijo > 0 && Math.abs((pesoOrigenKg / kgHijo) - Math.round(pesoOrigenKg / kgHijo)) < 0.05) {
                    const cantHijo = Math.max(1, Math.round(pesoOrigenKg / kgHijo));
                    sugerenciaReclasificacionFraccion = {
                        articulo_numero: String(f.codigo_unidad).trim(),
                        nombre: String(f.nombre || f.codigo_unidad).trim(),
                        codigo_barras: String(f.codigo_barras || f.codigo_unidad).trim(),
                        kilos_unidad: kgHijo,
                        cantidad_destino: cantHijo
                    };
                    break;
                }
            }

            // Respaldo 1: vínculo pack_hijo_codigo en bunker_articulos / stock_real_consolidado
            if (!sugerenciaReclasificacionFraccion) {
                const packRes = await pool.query(`
                    SELECT COALESCE(NULLIF(BTRIM(ba.pack_hijo_codigo), ''), NULLIF(BTRIM(src.pack_hijo_codigo), '')) AS pack_hijo_codigo
                    FROM (SELECT $1::text AS code) q
                    LEFT JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(q.code))
                    LEFT JOIN public.stock_real_consolidado src ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(q.code))
                    LIMIT 1
                `, [fichaOrigen.numero]);
                const packHijoCode = packRes.rows[0]?.pack_hijo_codigo;
                if (packHijoCode) {
                    const fichaHijo = await resolverFichaArticuloMant(pool, packHijoCode);
                    const kgHijo = parseFloat(fichaHijo?.kilos_unidad) || 0;
                    if (fichaHijo && fichaHijo.numero.toUpperCase() !== fichaOrigen.numero.toUpperCase()
                        && kgHijo > 0 && Math.abs((pesoOrigenKg / kgHijo) - Math.round(pesoOrigenKg / kgHijo)) < 0.05) {
                        sugerenciaReclasificacionFraccion = {
                            articulo_numero: String(fichaHijo.numero).trim(),
                            nombre: String(fichaHijo.nombre || fichaHijo.numero).trim(),
                            codigo_barras: String(fichaHijo.codigo_barras || fichaHijo.numero).trim(),
                            kilos_unidad: kgHijo,
                            cantidad_destino: Math.max(1, Math.round(pesoOrigenKg / kgHijo))
                        };
                    }
                }
            }

            // Respaldo 2: hermano compatible en bunker_articulos compartiendo familia_id
            if (!sugerenciaReclasificacionFraccion) {
                const cajaBunkerRes = await pool.query(`
                    SELECT articulo_id, familia_id, kilos_unidad, propiedades_dinamicas
                    FROM public.bunker_articulos
                    WHERE UPPER(BTRIM(articulo_id)) = UPPER(BTRIM($1))
                    LIMIT 1
                `, [fichaOrigen.numero]);
                const cajaBunkerRow = cajaBunkerRes.rows[0];
                const kilosCaja = parseFloat(cajaBunkerRow?.kilos_unidad) || parseFloat(fichaOrigen.kilos_unidad) || 0;
                if (cajaBunkerRow && cajaBunkerRow.familia_id && kilosCaja > 0) {
                    const candRes = await pool.query(`
                        SELECT ba.articulo_id, ba.familia_id, ba.kilos_unidad, ba.propiedades_dinamicas,
                               COALESCE(NULLIF(BTRIM(a.nombre), ''), NULLIF(BTRIM(ba.descripcion_generada), ''), ba.articulo_id) AS nombre,
                               COALESCE(NULLIF(BTRIM(a.codigo_barras), ''), NULLIF(BTRIM(src.codigo_barras), ''), NULLIF(BTRIM(ba.codigo_barras), ''), ba.articulo_id) AS codigo_barras
                        FROM public.bunker_articulos ba
                        LEFT JOIN public.articulos a ON UPPER(BTRIM(a.numero)) = UPPER(BTRIM(ba.articulo_id))
                        LEFT JOIN public.stock_real_consolidado src ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
                        WHERE ba.familia_id = $1
                          AND UPPER(BTRIM(ba.articulo_id)) <> UPPER(BTRIM($2))
                          AND COALESCE(ba.kilos_unidad, 0) > 0
                          AND ba.kilos_unidad < $3
                        ORDER BY ABS(ba.kilos_unidad - $4) ASC, ba.kilos_unidad DESC
                    `, [cajaBunkerRow.familia_id, fichaOrigen.numero, kilosCaja, pesoOrigenKg]);
                    for (const cand of candRes.rows) {
                        const kgHijo = parseFloat(cand.kilos_unidad) || 0;
                        if (kgHijo <= 0) continue;
                        if (Math.abs((pesoOrigenKg / kgHijo) - Math.round(pesoOrigenKg / kgHijo)) >= 0.05) continue;
                        const unidPorCaja = Math.round(kilosCaja / kgHijo);
                        if (unidPorCaja < 2 || Math.abs((kilosCaja / kgHijo) - unidPorCaja) >= 0.05) continue;
                        const val = validarCompatibilidadApertura(cajaBunkerRow, cand, unidPorCaja);
                        if (val.ok) {
                            sugerenciaReclasificacionFraccion = {
                                articulo_numero: String(cand.articulo_id).trim(),
                                nombre: String(cand.nombre || cand.articulo_id).trim(),
                                codigo_barras: String(cand.codigo_barras || cand.articulo_id).trim(),
                                kilos_unidad: kgHijo,
                                cantidad_destino: Math.max(1, Math.round(pesoOrigenKg / kgHijo))
                            };
                            break;
                        }
                    }
                }
            }
        }

        res.json({
            success: true,
            movimiento_id: mov.id,
            es_liberacion: esLiberacion,
            mov_origen_id: movOrigen ? movOrigen.id : null,
            articulo_origen: fichaOrigen,
            articulo_destino: fichaDestino,
            es_reenvasado_distinto: esDistintoSku,
            cantidad_origen: cantidadOrigen,
            peso_origen_kg: pesoOrigenKg,
            cantidad_destino_sugerida: cantidadDestinoSugerida,
            cantidad_actual_acreditada: cantidadActualAcreditada,
            sugerencia_reclasificacion_fraccion: sugerenciaReclasificacionFraccion,
            sin_datos_etiqueta: datosEtiq.sin_datos_etiqueta,
            motivo_sin_etiqueta: datosEtiq.motivo_sin_etiqueta,
            numero_lote_informado: datosEtiq.numero_lote_informado,
            lote_asignado: metaLib.loteAsignado || null,
            lote_recomendado: loteRecomendado,
            lote_mantenimiento: loteMantenimiento,
            opciones
        });
    } catch (error) {
        console.error('❌ [MANTENIMIENTO] Error obteniendo opciones de lote:', error);
        res.status(500).json({ success: false, error: error.message });
    }
}

/**
 * POST /api/produccion/mantenimiento/reclasificar-liberacion
 * Reclasifica en forma atómica el artículo/cantidad acreditado en Ventas por una `LIBERACION` existente
 * (ej. `0.500 u. #NMELCHx10` -> `1 u. #NMELCHx5`) sin necesidad de revertir y volver a liberar.
 */
async function reclasificarLiberacionExistente(req, res) {
    const client = await pool.connect();
    try {
        const { movimiento_id, nuevo_articulo_destino, nueva_cantidad_destino, lote } = req.body || {};
        const movIdNum = parseInt(String(movimiento_id || ''), 10);
        if (!Number.isInteger(movIdNum) || movIdNum <= 0) {
            return res.status(400).json({ success: false, error: 'movimiento_id inválido.' });
        }
        if (!nuevo_articulo_destino || !String(nuevo_articulo_destino).trim()) {
            return res.status(400).json({ success: false, error: 'Debe indicar nuevo_articulo_destino.' });
        }

        await client.query('BEGIN');

        const mRes = await client.query(`SELECT * FROM public.mantenimiento_movimientos WHERE id = $1 FOR UPDATE`, [movIdNum]);
        if (mRes.rows.length === 0) throw new Error('Movimiento no encontrado.');
        const mov = mRes.rows[0];
        if (mov.tipo_movimiento !== 'LIBERACION') throw new Error('Solo se pueden reclasificar movimientos de tipo LIBERACION.');
        if (mov.estado === 'REVERTIDO') throw new Error('No se puede reclasificar una liberación revertida.');

        const metaLib = parsearMetadatosLiberacionObs(mov.observaciones);
        const cantidadOrigen = round3Mant(parseFloat(mov.cantidad) || 0);
        const fichaOrigen = await resolverFichaArticuloMant(client, mov.articulo_numero);

        const destAnteriorCode = metaLib.reenvasado?.articuloDestino || fichaOrigen.numero;
        const fichaDestAnterior = await resolverFichaArticuloMant(client, destAnteriorCode);
        const cantAnterior = metaLib.reenvasado?.cantidadDestino > 0
            ? round3Mant(metaLib.reenvasado.cantidadDestino)
            : (fichaDestAnterior.numero.toUpperCase() === fichaOrigen.numero.toUpperCase()
                ? cantidadOrigen
                : round3Mant((cantidadOrigen * fichaOrigen.kilos_unidad) / (fichaDestAnterior.kilos_unidad || 1)) || cantidadOrigen);

        const fichaNuevoDest = await resolverFichaArticuloMant(client, nuevo_articulo_destino);
        const cantNuevaParam = parseFloat(nueva_cantidad_destino);
        const cantNueva = (Number.isFinite(cantNuevaParam) && cantNuevaParam > 0)
            ? round3Mant(cantNuevaParam)
            : (fichaNuevoDest.numero.toUpperCase() === fichaOrigen.numero.toUpperCase()
                ? cantidadOrigen
                : round3Mant((cantidadOrigen * fichaOrigen.kilos_unidad) / (fichaNuevoDest.kilos_unidad || 1)) || cantidadOrigen);

        const cambioReal = fichaDestAnterior.numero.toUpperCase() !== fichaNuevoDest.numero.toUpperCase()
            || Math.abs(cantAnterior - cantNueva) > 0.0005;

        if (!metaLib.sinDuplicarStock && cambioReal) {
            // 1. Restar stock del destino anterior
            await client.query(`
                UPDATE public.stock_real_consolidado
                SET stock_ajustes = COALESCE(stock_ajustes, 0) - $1,
                    stock_consolidado = COALESCE(stock_lomasoft, 0) + COALESCE(stock_movimientos, 0) + (COALESCE(stock_ajustes, 0) - $1),
                    ultima_actualizacion = NOW()
                WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))
            `, [cantAnterior, fichaDestAnterior.numero]);

            // 2. Sumar stock al nuevo destino (creando fila si faltara)
            const exNew = await client.query(
                `SELECT articulo_numero FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1)) LIMIT 1`,
                [fichaNuevoDest.numero]
            );
            if (exNew.rowCount === 0) {
                await client.query(`
                    INSERT INTO public.stock_real_consolidado (
                        articulo_numero, descripcion, codigo_barras, kilos_unidad,
                        stock_lomasoft, stock_movimientos, stock_ajustes, stock_consolidado, stock_mantenimiento, ultima_actualizacion
                    ) VALUES ($1, $2, $3, $4, 0, 0, $5, $5, 0, NOW())
                `, [fichaNuevoDest.numero, fichaNuevoDest.nombre, fichaNuevoDest.codigo_barras, fichaNuevoDest.kilos_unidad, cantNueva]);
            } else {
                await client.query(`
                    UPDATE public.stock_real_consolidado
                    SET stock_ajustes = COALESCE(stock_ajustes, 0) + $1,
                        stock_consolidado = COALESCE(stock_lomasoft, 0) + COALESCE(stock_movimientos, 0) + (COALESCE(stock_ajustes, 0) + $1),
                        ultima_actualizacion = NOW()
                    WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))
                `, [cantNueva, fichaNuevoDest.numero]);
            }

            // 3. Asientos de trazabilidad en stock_ventas_movimientos
            const usrNum = (req.user && /^\d+$/.test(String(req.user.id || ''))) ? parseInt(req.user.id, 10) : null;
            await client.query(`
                INSERT INTO public.stock_ventas_movimientos (
                    articulo_numero, codigo_barras, kilos, cantidad, tipo, fecha, usuario_id, origen_ingreso, observaciones
                ) VALUES ($1, $2, 0, $3, 'RECLASIFICACION_LIBERACION_MANTENIMIENTO', NOW(), $4, 'mantenimiento', $5)
            `, [fichaDestAnterior.numero, fichaDestAnterior.codigo_barras, -cantAnterior, usrNum, `Reclasificación liberación #${mov.id} -> ${cantNueva} u. #${fichaNuevoDest.numero}`]);

            await client.query(`
                INSERT INTO public.stock_ventas_movimientos (
                    articulo_numero, codigo_barras, kilos, cantidad, tipo, fecha, usuario_id, origen_ingreso, observaciones
                ) VALUES ($1, $2, 0, $3, 'RECLASIFICACION_LIBERACION_MANTENIMIENTO', NOW(), $4, 'mantenimiento', $5)
            `, [fichaNuevoDest.numero, fichaNuevoDest.codigo_barras, cantNueva, usrNum, `Reclasificación liberación #${mov.id} <- ${cantAnterior} u. #${fichaDestAnterior.numero}`]);
        }

        // 4. Actualizar marca [REENVASADO: ...] y [Lote: ...] en la fila LIBERACION
        let nuevaObs = String(mov.observaciones || '')
            .replace(/\s*\[REENVASADO:[^\]]+\]/gi, '')
            .trim();
        if (fichaNuevoDest.numero.toUpperCase() !== fichaOrigen.numero.toUpperCase()) {
            nuevaObs = `[REENVASADO: ${cantidadOrigen} u. #${fichaOrigen.numero} -> ${cantNueva} u. #${fichaNuevoDest.numero}] ${nuevaObs}`.trim();
        }
        const loteLimpio = sanitizarCodigoLoteMant(lote);
        if (loteLimpio) {
            nuevaObs = upsertMarcaLoteEnObs(nuevaObs, loteLimpio);
        }
        await client.query(
            `UPDATE public.mantenimiento_movimientos SET observaciones = $1 WHERE id = $2`,
            [nuevaObs, mov.id]
        );

        await client.query('COMMIT');
        res.json({
            success: true,
            cambio_stock: cambioReal && !metaLib.sinDuplicarStock,
            articulo_anterior: fichaDestAnterior,
            cantidad_anterior: cantAnterior,
            articulo_destino: fichaNuevoDest,
            cantidad_destino: cantNueva,
            lote: loteLimpio || metaLib.loteAsignado || null
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ [MANTENIMIENTO] Error al reclasificar liberación:', error);
        res.status(500).json({ success: false, error: error.message });
    } finally {
        client.release();
    }
}

/**
 * POST /api/produccion/mantenimiento/imprimir-etiqueta-liberacion
 * Imprime en Zebra (en proceso, respetando Presencia Física Loopback 3099 y bloqueo en Laboratorio)
 * en modo ARTICULO_Y_LOTE, SOLO_ARTICULO o SOLO_LOTE y persiste `[Lote: X]` en la liberación.
 */
async function imprimirEtiquetaLiberacion(req, res) {
    try {
        const {
            movimiento_id,
            articulo_numero,
            cantidad = 1,
            modo_impresion = 'ARTICULO_Y_LOTE',
            lote = '',
            incluir_fechas = false,
            fecha_elaboracion = null,
            fecha_vencimiento = null
        } = req.body || {};

        const modo = ['ARTICULO_Y_LOTE', 'SOLO_ARTICULO', 'SOLO_LOTE'].includes(String(modo_impresion).toUpperCase())
            ? String(modo_impresion).toUpperCase()
            : 'ARTICULO_Y_LOTE';
        const copias = Math.max(1, Math.ceil(parseFloat(cantidad) || 1));
        const loteLimpio = sanitizarCodigoLoteMant(lote);

        if ((modo === 'ARTICULO_Y_LOTE' || modo === 'SOLO_LOTE') && !loteLimpio) {
            return res.status(400).json({ success: false, error: 'Debe indicar un código de lote válido para este modo de impresión.' });
        }

        let movRow = null;
        let artCode = articulo_numero ? String(articulo_numero).trim() : '';
        if (movimiento_id) {
            const movIdNum = parseInt(String(movimiento_id), 10);
            if (Number.isInteger(movIdNum) && movIdNum > 0) {
                const mRes = await pool.query(`SELECT * FROM public.mantenimiento_movimientos WHERE id = $1 LIMIT 1`, [movIdNum]);
                movRow = mRes.rows[0] || null;
                if (movRow && !artCode) {
                    const metaLib = parsearMetadatosLiberacionObs(movRow.observaciones);
                    artCode = metaLib.reenvasado?.articuloDestino || movRow.articulo_numero || '';
                }
            }
        }

        if (!artCode) {
            return res.status(400).json({ success: false, error: 'No se pudo determinar el artículo a etiquetar.' });
        }

        const fichaArt = await resolverFichaArticuloMant(pool, artCode);
        const formatDMY = (d) => {
            const dd = String(d.getDate()).padStart(2, '0');
            const mm = String(d.getMonth() + 1).padStart(2, '0');
            return `${dd}/${mm}/${d.getFullYear()}`;
        };
        let fechasPayload = null;
        if (incluir_fechas) {
            const hoy = new Date();
            const vto = new Date(hoy.getFullYear(), hoy.getMonth() + 8, hoy.getDate());
            fechasPayload = {
                elaboracion: fecha_elaboracion || formatDMY(hoy),
                vencimiento: fecha_vencimiento || formatDMY(vto)
            };
        }

        let printResult;
        if (modo === 'SOLO_LOTE') {
            printResult = await imprimirEtiquetaLote({
                id_corto: loteLimpio,
                descripcion: fichaArt.nombre,
                cantidad: copias
            }, copias);
        } else {
            printResult = await imprimirEtiquetaZPL({
                articulo: {
                    numero: fichaArt.numero,
                    nombre: fichaArt.nombre,
                    codigo_barras: fichaArt.codigo_barras
                },
                cantidad: copias,
                lote: modo === 'ARTICULO_Y_LOTE' ? loteLimpio : null,
                fechas: fechasPayload
            }, copias);
        }

        let loteGuardado = null;
        if (movRow && movRow.tipo_movimiento === 'LIBERACION' && loteLimpio && modo !== 'SOLO_ARTICULO') {
            const nuevaObs = upsertMarcaLoteEnObs(movRow.observaciones, loteLimpio);
            await pool.query(
                `UPDATE public.mantenimiento_movimientos SET observaciones = $1 WHERE id = $2`,
                [nuevaObs, movRow.id]
            );
            loteGuardado = loteLimpio;
        }

        res.json({
            success: true,
            modo_impresion: modo,
            copias,
            lote_guardado: loteGuardado,
            articulo: fichaArt,
            print_result: printResult
        });
    } catch (error) {
        console.error('❌ [MANTENIMIENTO] Error al imprimir etiqueta de liberación:', error);
        res.status(500).json({ success: false, error: error.message });
    }
}

/**
 * Deshacer / Anular Conciliación
 * 1. Recupera el movimiento origen ('INGRESO') desde el artículo.
 * 2. Borra el item de conciliación de mantenimiento_conciliacion_items.
 * 3. Limpia la cabecera en mantenimiento_conciliaciones si queda huérfana.
 * 4. Pone el estado del movimiento en null o original y limpia observaciones.
 */
async function deshacerConciliacion(req, res) {
    const client = await pool.connect();
    try {
        const { articulo, id_presupuesto_origen } = req.body;
        const usuario = req.user ? req.user.username : 'SISTEMA';

        if (!articulo) {
            return res.status(400).json({ success: false, error: 'Se requiere el artículo para deshacer la conciliación.' });
        }

        console.log(`🔗 [MANTENIMIENTO] Deshaciendo conciliacion de Art: ${articulo} | ID Presupuesto Origen: ${id_presupuesto_origen}`);

        await client.query('BEGIN');

        // Buscar el movimiento de ingreso (el estado puede ser null si se limpió parcialmente por error previo, así que confiamos en id_presupuesto_origen)
        let findMovSql = `
            SELECT mm.id, mm.observaciones, mm.id_presupuesto_origen 
            FROM public.mantenimiento_movimientos mm
            WHERE mm.articulo_numero = $1
              AND mm.tipo_movimiento = 'INGRESO'
              AND mm.estado IS DISTINCT FROM 'REVERTIDO' 
              AND mm.estado IS DISTINCT FROM 'FINALIZADO'
              AND mm.estado IS DISTINCT FROM 'ANULADO'
        `;
        const queryParams = [articulo];

        if (id_presupuesto_origen && id_presupuesto_origen !== 'null' && id_presupuesto_origen.toString().trim() !== '') {
            findMovSql += ` AND mm.id_presupuesto_origen = $2 `;
            queryParams.push(id_presupuesto_origen);
        }

        findMovSql += `
            ORDER BY mm.fecha_movimiento DESC
            LIMIT 1
            FOR UPDATE
        `;
        const resMov = await client.query(findMovSql, queryParams);

        if (resMov.rowCount === 0) {
            console.error(`❌ [MANTENIMIENTO] No se encontró ingreso activo para AAIx5. Params:`, queryParams);
            throw new Error('No se encontró movimiento activo de ingreso para revertir, o ya fue procesado.');
        }

        const idMovimiento = resMov.rows[0].id;
        const obsActual = resMov.rows[0].observaciones || '';
        const idPresupuesto = resMov.rows[0].id_presupuesto_origen;

        // Buscar items de conciliación vinculados a este movimiento
        const findItemSql = `
            SELECT id_conciliacion 
            FROM public.mantenimiento_conciliacion_items
            WHERE id_movimiento_origen = $1
        `;
        const resItem = await client.query(findItemSql, [idMovimiento]);

        let idConciliacion = null;
        let movimientosAsociados = [];

        if (resItem.rowCount > 0) {
            idConciliacion = resItem.rows[0].id_conciliacion;

            // Obtener todos los movimientos asociados a esta misma conciliación
            const findAllItemsSql = `
                SELECT mci.id_movimiento_origen, mm.observaciones, mm.id_presupuesto_origen 
                FROM public.mantenimiento_conciliacion_items mci
                JOIN public.mantenimiento_movimientos mm ON mci.id_movimiento_origen = mm.id
                WHERE mci.id_conciliacion = $1
            `;
            const resAllItems = await client.query(findAllItemsSql, [idConciliacion]);
            movimientosAsociados = resAllItems.rows;

            // Borrar todos los items vinculantes de una vez
            await client.query(`DELETE FROM public.mantenimiento_conciliacion_items WHERE id_conciliacion = $1`, [idConciliacion]);
            // Borrar la cabecera
            await client.query(`DELETE FROM public.mantenimiento_conciliaciones WHERE id = $1`, [idConciliacion]);
        } else {
            // Si por algún motivo de datos corruptos no hay item de conciliación, operamos solo sobre el movimiento actual
            movimientosAsociados.push({
                id_movimiento_origen: idMovimiento,
                observaciones: obsActual,
                id_presupuesto_origen: idPresupuesto
            });
        }

        // Loop de reversión para todos los movimientos afectados por el vínculo
        for (const mov of movimientosAsociados) {
            // Limpiar etiqueta de nota en observaciones
            const obsLimpia = (mov.observaciones || '').replace(/ \[Conciliado con NC [^\]]+\]/g, '').trim();

            // Actualizar el estado del movimiento en mantenimiento
            const updateMov = `
                UPDATE public.mantenimiento_movimientos
                SET estado = NULL, 
                    observaciones = $1
                WHERE id = $2
            `;
            await client.query(updateMov, [obsLimpia, mov.id_movimiento_origen]);

            // Sincronización Inversa: Desbloquear la Orden de Retiro en Presupuestos
            if (mov.id_presupuesto_origen) {
                const updatePresupuesto = `
                    UPDATE public.presupuestos
                    SET estado = 'Orden de Retiro', comprobante_lomasoft = NULL
                    WHERE id = $1
                `;
                await client.query(updatePresupuesto, [mov.id_presupuesto_origen]);
                console.log(`🔓 [MANTENIMIENTO] Orden de Retiro (Presupuesto #${mov.id_presupuesto_origen}) restaurada a 'Orden de Retiro'.`);
            }
        }

        // Registrar acción en bitácora
        const insertReversion = `
            INSERT INTO public.mantenimiento_movimientos (
                articulo_numero, cantidad, usuario, tipo_movimiento, observaciones, fecha_movimiento, estado
            ) VALUES (
                $1, 0, $2, 'REVERSION', $3, NOW(), 'AUTOMATICO'
            )
        `;
        await client.query(insertReversion, [articulo, usuario, `Desvinculación manual de NC`]);

        await client.query('COMMIT');
        console.log(`✅ [MANTENIMIENTO] Conciliación revertida. Link roto para el movimiento #${idMovimiento}`);
        res.json({ success: true, message: 'Vínculo de factura deshecho exitosamente.' });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ [MANTENIMIENTO] Error al revertir conciliacion:', error.message);
        res.status(500).json({ success: false, error: error.message });
    } finally {
        client.release();
    }
}

/**
 * Trazar Factura Original y Determinar Tipo de Nota de Crédito
 * Requisito: Automatización de UI
 */
async function trazarFacturaOriginal(req, res) {
    try {
        const { articulo, cliente_id, id_movimiento, cantidad } = req.query;

        if (!articulo || !cliente_id) {
            return res.status(400).json({ error: 'Artículo y Cliente requeridos' });
        }

        console.log(`🔍 [MANTENIMIENTO] Trazando Factura Original para Art: ${articulo}, Cliente: ${cliente_id}, Mov: ${id_movimiento || 'N/A'}`);

        // Si se especificó un id_movimiento concreto (numérico o ADMIN-{id}), obtener sus datos y vínculo al comprobante padre
        let specificQty = cantidad ? parseFloat(cantidad) : null;
        let specificSku = articulo || null;
        let targetOrigenRef = req.query.id_presupuesto_origen ? String(req.query.id_presupuesto_origen).trim() : '';
        let targetOrigenFactura = '';

        if (id_movimiento) {
            const rawMovStr = String(id_movimiento).trim();
            const isAdminMov = rawMovStr.toUpperCase().startsWith('ADMIN-');
            if (isAdminMov) {
                const adminPresId = parseInt(rawMovStr.replace(/^ADMIN-/i, '').trim(), 10);
                if (!isNaN(adminPresId)) {
                    const resAdmin = await pool.query(`
                        SELECT p.id, p.origen_numero_factura, pd.articulo, pd.cantidad
                        FROM public.presupuestos p
                        LEFT JOIN public.presupuestos_detalles pd ON pd.id_presupuesto = p.id
                          AND (
                              pd.articulo = $2
                              OR COALESCE((SELECT numero FROM public.articulos WHERE numero = pd.articulo OR codigo_barras = pd.articulo LIMIT 1), pd.articulo)
                                 = COALESCE((SELECT numero FROM public.articulos WHERE numero = $2 OR codigo_barras = $2 LIMIT 1), $2)
                          )
                        WHERE (p.id = $1 OR pd.id = $1)
                        ORDER BY (p.id = $1) DESC
                        LIMIT 1
                    `, [adminPresId, articulo]);
                    if (resAdmin.rows.length > 0) {
                        if (resAdmin.rows[0].cantidad !== null && resAdmin.rows[0].cantidad !== undefined) {
                            specificQty = parseFloat(resAdmin.rows[0].cantidad);
                        }
                        specificSku = resAdmin.rows[0].articulo || articulo;
                        targetOrigenRef = String(resAdmin.rows[0].id);
                        targetOrigenFactura = String(resAdmin.rows[0].origen_numero_factura || '').trim();
                    }
                }
            } else if (/^\d+$/.test(rawMovStr)) {
                const resMov = await pool.query(`
                    SELECT mm.articulo_numero, mm.cantidad, mm.id_presupuesto_origen, p_ret.origen_numero_factura
                    FROM public.mantenimiento_movimientos mm
                    LEFT JOIN public.presupuestos p_ret ON mm.id_presupuesto_origen = p_ret.id
                    WHERE mm.id = $1
                `, [parseInt(rawMovStr, 10)]);
                if (resMov.rows.length > 0) {
                    specificQty = parseFloat(resMov.rows[0].cantidad);
                    specificSku = resMov.rows[0].articulo_numero || articulo;
                    if (resMov.rows[0].id_presupuesto_origen) {
                        targetOrigenRef = String(resMov.rows[0].id_presupuesto_origen);
                    }
                    if (resMov.rows[0].origen_numero_factura) {
                        targetOrigenFactura = String(resMov.rows[0].origen_numero_factura).trim();
                    }
                }
            }
        }

        const query = `
            SELECT 
                f.id as factura_id,
                f.presupuesto_id,
                f.tipo_cbte,
                f.pto_vta,
                f.cbte_nro,
                f.imp_total,
                f.fecha_emision,
                f.estado,
                COALESCE(NULLIF(f.descuento, 0), p.descuento, 0) as descuento,
                pd.valor1 as precio_unitario,
                pd.camp2 as iva_alicuota,
                p.modificado_portal
            FROM public.factura_facturas f
            JOIN public.presupuestos p ON f.presupuesto_id = p.id
            JOIN public.presupuestos_detalles pd
              ON f.presupuesto_id = pd.id_presupuesto
                 AND (
                     COALESCE((SELECT numero FROM public.articulos WHERE numero = pd.articulo OR codigo_barras = pd.articulo LIMIT 1), pd.articulo)
                     =
                     COALESCE((SELECT numero FROM public.articulos WHERE numero = $1 OR codigo_barras = $1 LIMIT 1), $1)
                 )
            WHERE (f.cliente_id::text = $2::text OR LTRIM(f.cliente_id::text, '0') = LTRIM($2::text, '0'))
              AND f.estado = 'APROBADA'
              AND f.tipo_cbte IN (1, 6, 11)
            ORDER BY 
              (
                  ($3::text != '' AND (f.presupuesto_id::text = $3::text OR f.cbte_nro::text = $3::text))
                  OR ($4::text != '' AND (f.presupuesto_id::text = $4::text OR f.cbte_nro::text = $4::text))
              ) DESC,
              f.fecha_emision DESC,
              f.id DESC
            LIMIT 15
        `;

        const result = await pool.query(query, [articulo, cliente_id, targetOrigenFactura, targetOrigenRef]);

        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'No hay factura original aprobada trazable vinculada a este ingreso.' });
        }

        const candidates = [];
        
        let queryItems;
        let queryItemsParams;

        if (specificQty !== null && specificSku) {
            // Modo Trazabilidad Exacta por Movimiento Individual (Aislamiento Total de Tickets)
            queryItems = `
                SELECT DISTINCT ON (COALESCE(a.numero, pd.articulo))
                    COALESCE(a.numero, $2::text) AS articulo_numero,
                    a.codigo_barras,
                    COALESCE(ba.descripcion_generada, a.nombre, $2::text) AS descripcion,
                    $3::numeric AS cantidad_devuelta,
                    pd.valor1 as precio_historico,
                    pd.camp2 as iva_alicuota,
                    COALESCE(p.descuento, 0) as descuento_global,
                    pd.cantidad as cantidad_original_facturada
                FROM public.presupuestos_detalles pd
                JOIN public.presupuestos p ON p.id = pd.id_presupuesto
                LEFT JOIN public.articulos a ON (a.numero = $2 OR a.codigo_barras = $2)
                LEFT JOIN public.bunker_articulos ba ON (ba.articulo_id::text = a.numero OR (a.codigo_barras IS NOT NULL AND ba.codigo_barras::text = a.codigo_barras))
                WHERE pd.id_presupuesto = $1
                  AND (
                      COALESCE((SELECT numero FROM public.articulos WHERE numero = pd.articulo OR codigo_barras = pd.articulo LIMIT 1), pd.articulo)
                      =
                      COALESCE((SELECT numero FROM public.articulos WHERE numero = $2 OR codigo_barras = $2 LIMIT 1), $2)
                  )
                ORDER BY COALESCE(a.numero, pd.articulo) ASC
            `;
        } else {
            // Modo Fallback con exclusión estricta de movimientos ya acreditados/conciliados
            queryItems = `
                WITH uncredited_movements AS (
                    SELECT mm.id, mm.articulo_numero, mm.cantidad
                    FROM public.mantenimiento_movimientos mm
                    LEFT JOIN public.presupuestos p ON mm.id_presupuesto_origen = p.id
                    LEFT JOIN public.ordenes_tratamiento ot ON mm.id_orden_tratamiento = ot.id
                    WHERE COALESCE(p.id_cliente::text, ot.id_cliente::text) = $1::text
                      AND mm.estado IN ('PENDIENTE', 'CONCILIADO', 'BORRADOR', 'EN_TRATAMIENTO')
                      AND mm.tipo_movimiento IN ('INGRESO', 'TRASLADO_INTERNO_VENTAS', 'TRASLADO_INTERNO_INGREDIENTES', 'RETORNO_TRATAMIENTO', 'RETIRO_TRATAMIENTO')
                      AND NOT EXISTS (
                          SELECT 1 FROM public.mantenimiento_movimientos mm_nc
                          WHERE mm_nc.tipo_movimiento = 'EMISION_NC'
                            AND mm_nc.estado NOT IN ('ANULADO', 'REVERTIDO')
                            AND (
                                mm_nc.observaciones LIKE '%[MovID: ' || mm.id || ']%'
                                OR (
                                    mm.id_presupuesto_origen IS NOT NULL 
                                    AND mm_nc.id_presupuesto_origen = mm.id_presupuesto_origen
                                    AND mm_nc.articulo_numero = mm.articulo_numero
                                    AND mm_nc.id > mm.id
                                )
                            )
                      )
                      AND mm.id NOT IN (
                          SELECT COALESCE(mci.id_movimiento_origen, -1)
                          FROM public.mantenimiento_conciliaciones mc
                          JOIN public.mantenimiento_conciliacion_items mci ON mc.id = mci.id_conciliacion
                          WHERE mc.id_cliente::text = $1::text AND mci.id_movimiento_origen IS NOT NULL
                      )
                ),
                quarantine_stock AS (
                    SELECT 
                        articulo_numero,
                        SUM(cantidad) AS stock_actual
                    FROM uncredited_movements
                    GROUP BY articulo_numero
                    HAVING SUM(cantidad) > 0
                )
                SELECT DISTINCT ON (qs.articulo_numero)
                    COALESCE(a.numero, qs.articulo_numero) AS articulo_numero,
                    a.codigo_barras,
                    COALESCE(ba.descripcion_generada, a.nombre, qs.articulo_numero) AS descripcion,
                    qs.stock_actual as cantidad_devuelta,
                    pd.valor1 as precio_historico,
                    pd.camp2 as iva_alicuota,
                    COALESCE(p.descuento, 0) as descuento_global,
                    pd.cantidad as cantidad_original_facturada
                FROM quarantine_stock qs
                JOIN public.presupuestos_detalles pd 
                  ON pd.id_presupuesto = $2
                  AND (
                      COALESCE((SELECT numero FROM public.articulos WHERE numero = pd.articulo OR codigo_barras = pd.articulo LIMIT 1), pd.articulo)
                      =
                      COALESCE((SELECT numero FROM public.articulos WHERE numero = qs.articulo_numero OR codigo_barras = qs.articulo_numero LIMIT 1), qs.articulo_numero)
                  )
                JOIN public.presupuestos p ON p.id = pd.id_presupuesto
                LEFT JOIN public.articulos a ON (a.numero = qs.articulo_numero OR a.codigo_barras = qs.articulo_numero)
                LEFT JOIN public.bunker_articulos ba ON (ba.articulo_id::text = a.numero OR (a.codigo_barras IS NOT NULL AND ba.codigo_barras::text = a.codigo_barras))
                ORDER BY qs.articulo_numero ASC
            `;
        }

        const queryOriginales = `
            SELECT DISTINCT ON (pd.articulo)
                COALESCE(a.numero, pd.articulo) as articulo_numero,
                COALESCE(ba.descripcion_generada, a.nombre, pd.articulo) AS descripcion,
                pd.cantidad,
                pd.valor1 as precio_unitario,
                pd.camp2 as iva_alicuota
            FROM public.presupuestos_detalles pd
            LEFT JOIN public.articulos a ON (a.numero = pd.articulo OR a.codigo_barras = pd.articulo)
            LEFT JOIN public.bunker_articulos ba ON (ba.articulo_id::text = a.numero OR (a.codigo_barras IS NOT NULL AND ba.codigo_barras::text = a.codigo_barras))
            WHERE pd.id_presupuesto = $1
            ORDER BY pd.articulo ASC
        `;

        for (const factura of result.rows) {
            let resultItems;
            if (specificQty !== null && specificSku) {
                resultItems = await pool.query(queryItems, [factura.presupuesto_id, specificSku, specificQty]);
            } else {
                resultItems = await pool.query(queryItems, [cliente_id, factura.presupuesto_id]);
            }

            const itemsAsociados = resultItems.rows.map(item => {
                let afipIvaId = 1; // Default 21% (Internal ID 1)
                if (item.iva_alicuota !== undefined && item.iva_alicuota !== null) {
                    const alicNum = parseFloat(item.iva_alicuota);
                    if (alicNum === 0.105 || alicNum === 10.5) afipIvaId = 2; // Internal ID 2 = 10.5%
                    else if (alicNum === 0 || item.iva_alicuota.toString().toLowerCase() === 'exento') afipIvaId = 3; // Internal ID 3 = Exento
                    else if (alicNum === 0.21 || alicNum === 21) afipIvaId = 1; // Internal ID 1 = 21%
                }

                const precioHistoricoPuro = parseFloat(item.precio_historico) || 0;

                const descGlobal = parseFloat(factura.descuento || item.descuento_global || 0);
                return {
                    id_movimiento: id_movimiento ? (String(id_movimiento).toUpperCase().startsWith('ADMIN-') ? String(id_movimiento).trim() : parseInt(id_movimiento, 10)) : null,
                    articulo_numero: item.articulo_numero,
                    codigo_barras: item.codigo_barras || null,
                    descripcion: item.descripcion,
                    cantidad: parseFloat(item.cantidad_devuelta),
                    precio_historico: precioHistoricoPuro,
                    descuento_global: descGlobal,
                    alic_iva_id: afipIvaId,
                    limite_fisico_facturado: parseFloat(item.cantidad_original_facturada)
                };
            });

            // Fetch the full original items in the invoice
            const resultOriginales = await pool.query(queryOriginales, [factura.presupuesto_id]);
            const itemsOriginales = resultOriginales.rows.map(item => {
                return {
                    articulo_numero: item.articulo_numero,
                    descripcion: item.descripcion,
                    cantidad: parseFloat(item.cantidad) || 0,
                    precio_unitario: parseFloat(item.precio_unitario) || 0,
                    iva_alicuota: parseFloat(item.iva_alicuota) || 0
                };
            });

            let nc_tipo_cbte = null;
            let nc_tipo_nombre = '';

            switch (parseInt(factura.tipo_cbte)) {
                case 1:
                    nc_tipo_cbte = 3;
                    nc_tipo_nombre = 'Nota de Crédito A (03)';
                    break;
                case 6:
                    nc_tipo_cbte = 8;
                    nc_tipo_nombre = 'Nota de Crédito B (08)';
                    break;
                case 11:
                    nc_tipo_cbte = 13;
                    nc_tipo_nombre = 'Nota de Crédito C (13)';
                    break;
            }

            if (nc_tipo_cbte !== null) {
                const tipoLetra = parseInt(factura.tipo_cbte) === 1 ? 'A' : (parseInt(factura.tipo_cbte) === 6 ? 'B' : 'C');
                candidates.push({
                    factura_id: factura.factura_id,
                    presupuesto_id: factura.presupuesto_id,
                    tipo_cbte: factura.tipo_cbte,
                    pto_vta: factura.pto_vta,
                    cbte_nro: factura.cbte_nro,
                    imp_total: parseFloat(factura.imp_total) || 0,
                    descuento: parseFloat(factura.descuento) || 0,
                    fecha_emision: factura.fecha_emision,
                    canal: factura.modificado_portal ? 'Plataforma Web (Portal B2B)' : 'Puesto Facturación Local',
                    factura_nombre: `Factura ${tipoLetra} - Nro ${factura.pto_vta.toString().padStart(4, '0')}-${factura.cbte_nro.toString().padStart(8, '0')}`,
                    nota_credito: {
                        tipo_cbte: nc_tipo_cbte,
                        nombre: nc_tipo_nombre
                    },
                    items_asociados: itemsAsociados,
                    items_originales: itemsOriginales
                });
            }
        }

        if (candidates.length === 0) {
            return res.status(404).json({ success: false, message: 'No se encontraron comprobantes compatibles para emitir Nota de Crédito.' });
        }

        res.json({
            success: true,
            candidates: candidates
        });

    } catch (error) {
        console.error('❌ [MANTENIMIENTO] Error al trazar factura original:', error.stack);
        res.status(400).json({ success: false, message: `Falla en Trazabilidad ARCA: ${error.message}` });
    }
}

// =========================================================================
// NUEVOS ENDPOINTS: LÓGICA INVERSA Y DEVOLUCIONES
// =========================================================================

/**
 * Escenario A: Obtener retiros que el cliente traerá por mostrador.
 * Filtro: Orden de Retiro, sin ruta asignada, PENDIENTE_ASIGNAR.
 */
async function getRetirosLocal(req, res) {
    try {
        const query = `
            SELECT 
                p.id, p.id_presupuesto_ext, p.fecha, p.nota as observaciones,
                c.cliente_id, c.nombre as cliente_nombre, c.apellido as cliente_apellido
            FROM public.presupuestos p
            LEFT JOIN public.clientes c ON p.id_cliente::text = c.cliente_id::text
            WHERE (p.tipo_comprobante = 'Orden de Retiro' OR p.estado = 'Orden de Retiro')
              AND p.id_ruta IS NULL 
              AND p.estado_logistico = 'ESPERANDO_MOSTRADOR'
              AND p.activo = true
            ORDER BY p.fecha DESC
        `;
        const result = await pool.query(query);

        for (let row of result.rows) {
            const detQuery = `
                SELECT 
                    pd.articulo,
                    pd.cantidad,
                    COALESCE(
                        NULLIF(TRIM(ba.descripcion_generada), ''),
                        NULLIF(TRIM(ba.descripcion), ''),
                        NULLIF(TRIM(a.nombre), ''),
                        NULLIF(TRIM(ing.nombre), ''),
                        pd.articulo
                    ) as descripcion,
                    COALESCE(
                        ba.articulo_id::text,
                        a.numero::text,
                        CASE WHEN ing.id IS NOT NULL THEN ing.id::text ELSE NULL END,
                        pd.articulo
                    ) as articulo_numero
                FROM public.presupuestos_detalles pd
                LEFT JOIN LATERAL (
                    SELECT a_inner.numero, a_inner.codigo_barras, a_inner.nombre
                    FROM public.articulos a_inner
                    WHERE a_inner.codigo_barras = pd.articulo OR a_inner.numero = pd.articulo
                    ORDER BY (a_inner.codigo_barras = pd.articulo) DESC
                    LIMIT 1
                ) a ON true
                LEFT JOIN LATERAL (
                    SELECT ba_inner.articulo_id, ba_inner.codigo_barras, ba_inner.descripcion_generada, ba_inner.descripcion
                    FROM public.bunker_articulos ba_inner
                    WHERE ba_inner.articulo_id::text = pd.articulo
                       OR ba_inner.codigo_barras::text = pd.articulo
                       OR (a.numero IS NOT NULL AND ba_inner.articulo_id::text = a.numero)
                    ORDER BY (ba_inner.articulo_id::text = pd.articulo) DESC
                    LIMIT 1
                ) ba ON true
                LEFT JOIN LATERAL (
                    SELECT ing_inner.id, ing_inner.codigo, ing_inner.nombre
                    FROM public.ingredientes ing_inner
                    WHERE a.numero IS NULL AND ba.articulo_id IS NULL
                      AND (ing_inner.id::text = pd.articulo OR ing_inner.codigo::text = pd.articulo)
                    LIMIT 1
                ) ing ON true
                WHERE pd.id_presupuesto = $1
            `;
            const detResult = await pool.query(detQuery, [row.id]);
            row.items = detResult.rows;
        }

        res.json({ success: true, data: result.rows });
    } catch (error) {
        console.error('❌ Error getRetirosLocal:', error);
        res.status(500).json({ success: false, error: error.message });
    }
}

/**
 * Escenario B: Obtener retiros asignados a un chofer que están en la calle.
 * Filtro: Orden de Retiro, con ruta asignada (ARMANDO o EN_CAMINO). Solo lectura.
 */
async function getRetirosRuta(req, res) {
    try {
        const query = `
            SELECT 
                p.id, p.id_presupuesto_ext, p.fecha, p.estado_logistico,
                c.cliente_id, c.nombre as cliente_nombre, c.apellido as cliente_apellido,
                r.id as ruta_id, r.nombre_ruta, r.estado as ruta_estado,
                u.nombre_completo as chofer_nombre
            FROM public.presupuestos p
            LEFT JOIN public.clientes c ON p.id_cliente::text = c.cliente_id::text
            LEFT JOIN public.rutas r ON p.id_ruta = r.id
            LEFT JOIN public.usuarios u ON r.id_chofer = u.id
            WHERE (p.tipo_comprobante = 'Orden de Retiro' OR p.estado = 'Orden de Retiro')
              AND p.activo = true
              AND (
                  (p.id_ruta IS NOT NULL AND r.estado IN ('ARMANDO', 'EN_CAMINO'))
                  OR 
                  (p.id_ruta IS NULL AND p.estado_logistico = 'PENDIENTE_ASIGNAR')
              )
        `;
        const result = await pool.query(query);

        for (let row of result.rows) {
            const detQuery = `
                SELECT 
                    pd.articulo,
                    pd.cantidad,
                    COALESCE(
                        NULLIF(TRIM(ba.descripcion_generada), ''),
                        NULLIF(TRIM(ba.descripcion), ''),
                        NULLIF(TRIM(a.nombre), ''),
                        NULLIF(TRIM(ing.nombre), ''),
                        pd.articulo
                    ) as descripcion,
                    COALESCE(
                        ba.articulo_id::text,
                        a.numero::text,
                        CASE WHEN ing.id IS NOT NULL THEN ing.id::text ELSE NULL END,
                        pd.articulo
                    ) as articulo_numero
                FROM public.presupuestos_detalles pd
                LEFT JOIN LATERAL (
                    SELECT a_inner.numero, a_inner.codigo_barras, a_inner.nombre
                    FROM public.articulos a_inner
                    WHERE a_inner.codigo_barras = pd.articulo OR a_inner.numero = pd.articulo
                    ORDER BY (a_inner.codigo_barras = pd.articulo) DESC
                    LIMIT 1
                ) a ON true
                LEFT JOIN LATERAL (
                    SELECT ba_inner.articulo_id, ba_inner.codigo_barras, ba_inner.descripcion_generada, ba_inner.descripcion
                    FROM public.bunker_articulos ba_inner
                    WHERE ba_inner.articulo_id::text = pd.articulo
                       OR ba_inner.codigo_barras::text = pd.articulo
                       OR (a.numero IS NOT NULL AND ba_inner.articulo_id::text = a.numero)
                    ORDER BY (ba_inner.articulo_id::text = pd.articulo) DESC
                    LIMIT 1
                ) ba ON true
                LEFT JOIN LATERAL (
                    SELECT ing_inner.id, ing_inner.codigo, ing_inner.nombre
                    FROM public.ingredientes ing_inner
                    WHERE a.numero IS NULL AND ba.articulo_id IS NULL
                      AND (ing_inner.id::text = pd.articulo OR ing_inner.codigo::text = pd.articulo)
                    LIMIT 1
                ) ing ON true
                WHERE pd.id_presupuesto = $1
            `;
            const detResult = await pool.query(detQuery, [row.id]);
            row.items = detResult.rows;
            row.es_tratamiento = false;
        }

        // AGREGAR: Órdenes de Tratamiento In-Transit (Visibilidad Viva)
        const queryTto = `
            SELECT 
                ot.id, ot.codigo_qr_hash as id_presupuesto_ext, ot.fecha_creacion as fecha, ot.estado_logistico,
                c.cliente_id, c.nombre as cliente_nombre, c.apellido as cliente_apellido,
                r.id as ruta_id, r.nombre_ruta, r.estado as ruta_estado,
                u.nombre_completo as chofer_nombre
            FROM public.ordenes_tratamiento ot
            LEFT JOIN public.clientes c ON ot.id_cliente::text = c.cliente_id::text
            LEFT JOIN public.rutas r ON ot.id_ruta = r.id
            LEFT JOIN public.usuarios u ON r.id_chofer = u.id
            WHERE ot.estado_tratamiento = 'RETIRO_PENDIENTE'
              AND (
                  (ot.id_ruta IS NOT NULL AND r.estado IN ('ARMANDO', 'EN_CAMINO'))
                  OR 
                  ot.estado_logistico IN ('PENDIENTE_ASIGNAR', 'RETIRADO')
              )
        `;
        const resultTto = await pool.query(queryTto);

        for (let row of resultTto.rows) {
            const detQuery = `
                SELECT 
                    otd.articulo_numero as articulo, 
                    1 as cantidad, 
                    COALESCE(otd.descripcion_externa, a.nombre, 'Tratamiento P/D') || ' (' || otd.kilos || 'kg)' as descripcion, 
                    otd.articulo_numero
                FROM public.ordenes_tratamiento_detalles otd
                LEFT JOIN public.articulos a ON otd.articulo_numero = a.numero
                WHERE otd.id_orden_tratamiento = $1
            `;
            const detResult = await pool.query(detQuery, [row.id]);
            row.items = detResult.rows;
            row.es_tratamiento = true;
        }

        // Combinar y Ordenar por fecha cronológica inversa
        let combined = [...result.rows, ...resultTto.rows];
        combined.sort((a, b) => new Date(b.fecha) - new Date(a.fecha));

        res.json({ success: true, data: combined });
    } catch (error) {
        console.error('❌ Error getRetirosRuta:', error);
        res.status(500).json({ success: false, error: error.message });
    }
}

/**
 * Escenario A (Acción): Recepción de mercadería por mostrador.
 * Transfiere el stock de la Orden de Retiro al stock de Mantenimiento.
 */
async function recibirRetiroLocal(req, res) {
    const client = await pool.connect();
    try {
        const { id } = req.params;
        const usuario = req.user ? req.user.username : 'MOSTRADOR';

        await client.query('BEGIN');

        const idParamStr = String(id).trim();
        const isNumericId = /^\d+$/.test(idParamStr);
        const orderQuery = `
            SELECT id, id_presupuesto_ext, estado_logistico 
            FROM public.presupuestos 
            WHERE (${isNumericId ? 'id = $1 OR id_presupuesto_ext = $2' : 'id_presupuesto_ext = $1'})
              AND (tipo_comprobante = 'Orden de Retiro' OR estado = 'Orden de Retiro')
            FOR UPDATE
        `;
        const orderResult = await client.query(
            orderQuery,
            isNumericId ? [parseInt(idParamStr, 10), idParamStr] : [idParamStr]
        );

        if (orderResult.rows.length === 0) {
            throw new Error('Orden de Retiro no encontrada.');
        }

        const orden = orderResult.rows[0];
        if (orden.estado_logistico !== 'ESPERANDO_MOSTRADOR') {
            throw new Error(`La orden no puede recibirse localmente porque su estado es: ${orden.estado_logistico}`);
        }

        const itemsQuery = `
            SELECT 
                COALESCE(a.codigo_barras, ba.codigo_barras::text, pd.articulo) as codigo_barras,
                pd.cantidad,
                COALESCE(
                    a.numero::text,
                    ba.articulo_id::text,
                    pd.articulo
                ) as articulo_numero,
                COALESCE(
                    NULLIF(TRIM(ba.descripcion_generada), ''),
                    NULLIF(TRIM(ba.descripcion), ''),
                    NULLIF(TRIM(a.nombre), ''),
                    pd.articulo
                ) as nombre
            FROM public.presupuestos_detalles pd
            LEFT JOIN LATERAL (
                SELECT a_inner.numero, a_inner.codigo_barras, a_inner.nombre
                FROM public.articulos a_inner
                WHERE a_inner.codigo_barras = pd.articulo OR a_inner.numero = pd.articulo
                ORDER BY (a_inner.codigo_barras = pd.articulo) DESC
                LIMIT 1
            ) a ON true
            LEFT JOIN LATERAL (
                SELECT ba_inner.articulo_id, ba_inner.codigo_barras, ba_inner.descripcion_generada, ba_inner.descripcion
                FROM public.bunker_articulos ba_inner
                WHERE ba_inner.articulo_id::text = pd.articulo
                   OR ba_inner.codigo_barras::text = pd.articulo
                   OR (a.numero IS NOT NULL AND ba_inner.articulo_id::text = a.numero)
                ORDER BY (ba_inner.articulo_id::text = pd.articulo) DESC
                LIMIT 1
            ) ba ON true
            WHERE pd.id_presupuesto = $1
        `;
        const itemsResult = await client.query(itemsQuery, [orden.id]);

        for (let item of itemsResult.rows) {
            const artAudit = item.articulo_numero || item.codigo_barras || 'UNKNOWN';

            await client.query(`
                INSERT INTO mantenimiento_movimientos
                (articulo_numero, cantidad, id_presupuesto_origen, usuario, tipo_movimiento, estado, observaciones)
                VALUES ($1, $2, $3, $4, 'INGRESO', 'PENDIENTE', $5)
            `, [
                artAudit,
                item.cantidad,
                orden.id,
                usuario,
                `Ingreso Local Mostrador - Pendiente de Conciliación`
            ]);

            if (item.articulo_numero) {
                const stockCheck = await client.query(
                    'SELECT articulo_numero FROM stock_real_consolidado WHERE articulo_numero = $1 OR ($2::text != \'\' AND codigo_barras = $2) LIMIT 1',
                    [item.articulo_numero, item.codigo_barras || '']
                );
                if (stockCheck.rowCount > 0) {
                    const targetArtNumero = stockCheck.rows[0].articulo_numero;
                    await client.query(`
                        UPDATE stock_real_consolidado
                        SET stock_mantenimiento = COALESCE(stock_mantenimiento, 0) + $1, ultima_actualizacion = NOW()
                        WHERE articulo_numero = $2
                    `, [item.cantidad, targetArtNumero]);
                } else {
                    await client.query(`
                        INSERT INTO stock_real_consolidado 
                        (articulo_numero, descripcion, codigo_barras, stock_consolidado, stock_mantenimiento, ultima_actualizacion, no_producido_por_lambda, solo_produccion_externa)
                        VALUES ($1, $2, $3, 0, $4, NOW(), false, false)
                    `, [item.articulo_numero, item.nombre, item.codigo_barras, item.cantidad]);
                }
            }
        }

        // CERRAR LA VENTA SATISFACTORIAMENTE PARA UNA DEVOLUCION DE MOSTRADOR
        // ESTADO_LOGISTICO: 'RECIBIDO_MANTENIMIENTO' (Carga a cuarentena en planta)
        // ESTADO GENERAL: 'ANULADO' (Retorno mitigado)
        await client.query(`
            UPDATE public.presupuestos
            SET estado_logistico = 'RECIBIDO_MANTENIMIENTO', estado = 'ANULADO', fecha_entrega_real = NOW(), fecha_actualizacion = NOW()
            WHERE id = $1
        `, [orden.id]);

        await client.query('COMMIT');
        res.json({ success: true, message: 'Mercadería ingresada exitosamente al Stock de Mantenimiento.' });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Error en recibirRetiroLocal:', error);
        res.status(500).json({ success: false, error: error.message });
    } finally {
        client.release();
    }
}

/**
 * Revierte el Ingreso Local (Mostrador)
 * Borra los movimientos, ajusta el stock de cuarentena y retorna la Orden 
 * de Retiro a su estado "ESPERANDO_MOSTRADOR" original.
 */
async function revertirIngresoLocal(req, res) {
    const client = await pool.connect();
    try {
        const { cliente_id, articulo_numero, movimiento_id, id_orden_tratamiento } = req.body;

        console.log(`↩️ [MANTENIMIENTO] Revirtiendo recepción local:`, { cliente_id, articulo_numero, movimiento_id, id_orden_tratamiento });

        await client.query('BEGIN');

        // CASO A: Recepción originada en Orden de Tratamiento o identificada por ID de Movimiento
        if (movimiento_id || id_orden_tratamiento || (!articulo_numero && cliente_id)) {
            let movRow = null;
            if (movimiento_id) {
                const resM = await client.query('SELECT * FROM public.mantenimiento_movimientos WHERE id = $1 FOR UPDATE', [movimiento_id]);
                if (resM.rows.length > 0) movRow = resM.rows[0];
            } else if (id_orden_tratamiento) {
                const resM = await client.query('SELECT * FROM public.mantenimiento_movimientos WHERE id_orden_tratamiento = $1 AND estado != \'FINALIZADO\' FOR UPDATE', [id_orden_tratamiento]);
                if (resM.rows.length > 0) movRow = resM.rows[0];
            } else if (cliente_id) {
                // Búsqueda por cliente sin artículo
                const resM = await client.query(`
                    SELECT mm.* FROM public.mantenimiento_movimientos mm
                    LEFT JOIN public.ordenes_tratamiento ot ON mm.id_orden_tratamiento = ot.id
                    LEFT JOIN public.presupuestos p ON mm.id_presupuesto_origen = p.id
                    WHERE (ot.id_cliente::text = $1 OR p.id_cliente::text = $1)
                      AND mm.estado IN ('PENDIENTE', 'BORRADOR')
                    ORDER BY mm.id DESC LIMIT 1 FOR UPDATE
                `, [cliente_id.toString()]);
                if (resM.rows.length > 0) movRow = resM.rows[0];
            }

            if (movRow) {
                // 1. Si tenía artículo asociado, restar de stock_mantenimiento
                if (movRow.articulo_numero && parseFloat(movRow.cantidad) > 0) {
                    await client.query(`
                        UPDATE public.stock_real_consolidado
                        SET stock_mantenimiento = GREATEST(0, stock_mantenimiento - $1),
                            ultima_actualizacion = NOW()
                        WHERE articulo_numero = $2
                    `, [parseFloat(movRow.cantidad), movRow.articulo_numero]);
                }

                // 2. Eliminar movimiento físico de mantenimiento
                await client.query('DELETE FROM public.mantenimiento_movimientos WHERE id = $1', [movRow.id]);

                // 3. Si tenía orden de tratamiento, marcarla como CANCELADO
                const otId = movRow.id_orden_tratamiento || id_orden_tratamiento;
                if (otId) {
                    await client.query(`
                        UPDATE public.ordenes_tratamiento
                        SET estado_logistico = 'CANCELADO',
                            fecha_ingreso_mantenimiento = NULL
                        WHERE id = $1
                    `, [otId]);
                }

                // 4. Si tenía presupuesto origen, devolver a mostrador
                if (movRow.id_presupuesto_origen) {
                    await client.query(`
                        UPDATE public.presupuestos
                        SET estado_logistico = 'ESPERANDO_MOSTRADOR',
                            estado = 'Orden de Retiro',
                            fecha_actualizacion = NOW()
                        WHERE id = $1
                    `, [movRow.id_presupuesto_origen]);
                }

                await client.query('COMMIT');
                return res.json({ success: true, message: 'La recepción fue eliminada correctamente y el registro se limpió.' });
            }
        }

        // CASO B: Reversión tradicional por cliente_id y articulo_numero (Presupuestos de Venta)
        if (!cliente_id || !articulo_numero) {
            throw new Error('No se encontró el registro de recepción a revertir.');
        }

        // 1. Encontrar los movimientos 'INGRESO' en estado 'PENDIENTE' o NULL para este artículo y cliente agrupados en Presupuestos
        const movQuery = `
            SELECT mm.id, mm.cantidad, mm.id_presupuesto_origen, p.id_ruta 
            FROM public.mantenimiento_movimientos mm
            JOIN public.presupuestos p ON mm.id_presupuesto_origen = p.id
            WHERE p.id_cliente::text = $1
              AND mm.articulo_numero = $2
              AND mm.tipo_movimiento = 'INGRESO'
              AND (mm.estado = 'PENDIENTE' OR mm.estado IS NULL)
            FOR UPDATE
        `;
        const resMovs = await client.query(movQuery, [cliente_id.toString(), articulo_numero]);

        if (resMovs.rows.length === 0) {
            throw new Error(`No se encontró recepción física PENDIENTE para el artículo ${articulo_numero} de este cliente.`);
        }

        let totalSobrante = 0;
        let origenes_a_restaurar = new Map(); // id -> isRuta
        let movs_a_eliminar = [];

        resMovs.rows.forEach(mov => {
            totalSobrante += parseFloat(mov.cantidad);
            origenes_a_restaurar.set(mov.id_presupuesto_origen, mov.id_ruta !== null);
            movs_a_eliminar.push(mov.id);
        });

        // 2. Restar la cantidad acumulada del stock consolidado
        const restoreStockQuery = `
            UPDATE public.stock_real_consolidado
            SET stock_mantenimiento = stock_mantenimiento - $1, 
                ultima_actualizacion = NOW()
            WHERE articulo_numero = $2
        `;
        await client.query(restoreStockQuery, [totalSobrante, articulo_numero]);

        // 3. Eliminar los movimientos 'INGRESO' de la auditoría (Hard Delete)
        const deleteMovs = `DELETE FROM public.mantenimiento_movimientos WHERE id = ANY($1::int[])`;
        await client.query(deleteMovs, [movs_a_eliminar]);

        // 4. Restaurar el estado Lógico de las Órdenes de Retiro originales en Presupuestos
        for (let [origenId, isRuta] of origenes_a_restaurar.entries()) {
            let estadoLogistico = isRuta ? 'PENDIENTE_ASIGNAR' : 'ESPERANDO_MOSTRADOR';
            let estadoBasico = 'Orden de Retiro';
            let extraUpdates = isRuta ? ', id_ruta = NULL, orden_entrega = NULL, fecha_asignacion_ruta = NULL' : '';
            
            const revertPresupuesto = `
                UPDATE public.presupuestos
                SET estado_logistico = $2, 
                    estado = $3, 
                    fecha_actualizacion = NOW(),
                    fecha_entrega_real = NULL
                    ${extraUpdates}
                WHERE id = $1
            `;
            await client.query(revertPresupuesto, [origenId, estadoLogistico, estadoBasico]);
        }

        await client.query('COMMIT');
        res.json({ success: true, message: 'La recepción de la Orden de Retiro se revirtió con éxito.' });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Error al revertir ingreso local:', error);
        res.status(500).json({ success: false, error: error.message });
    } finally {
        client.release();
    }
}


const trasladoVentas = async (req, res) => {
    const { articulo, cantidad, motivo, responsable } = req.body;
    if (!articulo || !cantidad || cantidad <= 0) return res.status(400).json({ error: 'Datos inválidos' });
    const usuarioFinal = responsable && responsable.trim() !== '' ? responsable : (req.user ? req.user.username : 'SISTEMA');

    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');

        // 1. Reducir stock del artículo en ventas y pasarlo a cuarentena (usando la tabla real consolidada)
        // [Fase 23 Fix Matemático]: Se DEBE reflejar la resta en stock_ajustes para que la ecuación de Lomasoft + Movs + Ajustes se mantenga íntegra si luego se intenta devolver el stock.
        const updateArt = await client.query(
            "UPDATE public.stock_real_consolidado SET stock_consolidado = stock_consolidado - $1, stock_ajustes = COALESCE(stock_ajustes, 0) - $1, stock_mantenimiento = COALESCE(stock_mantenimiento, 0) + $1, ultima_actualizacion = NOW() WHERE articulo_numero = $2 RETURNING *",
            [cantidad, articulo]
        );
        if (updateArt.rowCount === 0) throw new Error('Artículo no encontrado en stock_real_consolidado');

        // 2. Registrar el ingreso en mantenimiento_movimientos (esquema auditado 100% verídico)
        const insertReq = await client.query(`
            INSERT INTO mantenimiento_movimientos 
            (articulo_numero, cantidad, estado, observaciones, tipo_movimiento, fecha_movimiento, usuario)
            VALUES ($1, $2, 'PENDIENTE', $3, 'TRASLADO_INTERNO_VENTAS', NOW(), $4)
            RETURNING id
        `, [articulo, cantidad, motivo || null, usuarioFinal]);

        // Obtener código de barras para el registro de movimiento
        const artQuery = await client.query('SELECT codigo_barras FROM articulos WHERE numero = $1', [articulo]);
        const codigoBarras = artQuery.rows.length > 0 ? artQuery.rows[0].codigo_barras : '';

        // Registrar en historial inventarios de ventas usando stock_ventas_movimientos
        await client.query(`
            INSERT INTO stock_ventas_movimientos (
                articulo_numero, codigo_barras, kilos, cantidad, tipo, fecha, usuario_id, origen_ingreso
            ) VALUES ($1, $2, 0, $3, 'ENVIO_A_MANTENIMIENTO', NOW(), $4, 'mantenimiento')
        `, [articulo, codigoBarras || '', -Math.abs(cantidad), null]); // null para usuario_id temporalmente, OJO req.user.id no existe


        await client.query('COMMIT');
        res.json({ success: true, movimiento_id: insertReq.rows[0].id });
    } catch (e) {
        if (client) await client.query('ROLLBACK');
        console.error(e);
        res.status(500).json({ error: e.message });
    } finally {
        if (client) client.release();
    }
};

const trasladoIngredientes = async (req, res) => {
    const { ingrediente_id, cantidad, motivo, responsable } = req.body;
    if (!ingrediente_id || !cantidad || cantidad <= 0) return res.status(400).json({ error: 'Datos inválidos' });
    const usuarioFinal = responsable && responsable.trim() !== '' ? responsable : (req.user ? req.user.username : 'SISTEMA');

    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');

        // 1. Obtener estado previo del ingrediente
        const ingStatus = await client.query('SELECT stock_actual, nombre FROM ingredientes WHERE id = $1', [ingrediente_id]);
        if (ingStatus.rowCount === 0) throw new Error('Ingrediente no encontrado');
        const stock_anterior = ingStatus.rows[0].stock_actual;

        // 2. Registrar movimiento en ingredientes_movimientos
        // Nota Arquitectónica: Insertaremos 'mantenimiento'. Se requiere un ALTER TABLE DROP/ADD CONSTRAINT previo.
        const kilosParaDescontar = -Math.abs(cantidad);
        const refMotivo = motivo ? ('Traslado a mantenimiento: ' + motivo) : 'Traslado interno a mantenimiento';
        await client.query(`
            INSERT INTO ingredientes_movimientos 
            (ingrediente_id, kilos, tipo, carro_id, observaciones, fecha, stock_anterior)
            VALUES ($1, $2, 'mantenimiento', NULL, $3, NOW(), $4)
        `, [ingrediente_id, kilosParaDescontar, refMotivo, stock_anterior]);

        // 3. Registrar el ingreso en mantenimiento_movimientos (esquema auditado 100% verídico)
        const insertReq = await client.query(`
            INSERT INTO mantenimiento_movimientos 
            (ingrediente_id, cantidad, estado, observaciones, tipo_movimiento, fecha_movimiento, usuario)
            VALUES ($1, $2, 'PENDIENTE', $3, 'TRASLADO_INTERNO_INGREDIENTES', NOW(), $4)
            RETURNING id
        `, [ingrediente_id, cantidad, motivo || null, usuarioFinal]);

        await client.query('COMMIT');
        res.json({ success: true, movimiento_id: insertReq.rows[0].id });
    } catch (e) {
        if (client) await client.query('ROLLBACK');
        console.error(e);
        res.status(500).json({ error: e.message });
    } finally {
        if (client) client.release();
    }
};

const anularTraslado = async (req, res) => {
    const { movimiento_id, motivo_anulacion } = req.body;

    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');

        // Buscar el movimiento original
        const { rows } = await client.query("SELECT * FROM mantenimiento_movimientos WHERE id = $1", [movimiento_id]);
        if (rows.length === 0) throw new Error('Movimiento no encontrado');
        
        const mov = rows[0];
        if (mov.estado === 'REVERTIDO' || mov.estado === 'ANULADO') throw new Error('Ya se encuentra revertido');
        if (mov.cantidad !== mov.stock_mantenimiento) throw new Error('El stock ya fue alterado en cuarentena, no se puede anular');

        // Restaurar según origen
        if (mov.tipo_movimiento === 'TRASLADO_INTERNO_VENTAS') {
            await client.query("UPDATE articulos SET stock_consolidado = stock_consolidado + $1 WHERE numero = $2", [mov.cantidad, mov.articulo_id]);
            await client.query(`
                INSERT INTO historial_inventarios (articulo_numero, accion, cantidad, fecha, modulo, observaciones)
                VALUES ($1, 'REVERSION_A_VENTAS', $2, NOW(), 'Mantenimiento', $3)
            `, [mov.articulo_id, mov.cantidad, motivo_anulacion]);

        } else if (mov.tipo_movimiento === 'TRASLADO_INTERNO_INGREDIENTES') {
            const ingStat = await client.query("SELECT stock_actual FROM ingredientes WHERE id = $1", [mov.ingrediente_id]);
            const stockAnterior = ingStat.rows[0].stock_actual;
            
            // NOTA: No hacemos UPDATE ingredientes manual porque el trigger de DB lo hace solo en base al INSERT
            await client.query(`
                INSERT INTO ingredientes_movimientos (ingrediente_id, kilos, tipo, carro_id, observaciones, fecha, stock_anterior)
                VALUES ($1, $2, 'mantenimiento', NULL, $3, NOW(), $4)
            `, [mov.ingrediente_id, mov.cantidad, 'Reversión desde mantenimiento: ' + motivo_anulacion, stockAnterior]);
        } else {
            throw new Error('Tipo de movimiento no reversible por esta vía');
        }

        // Marcar como anulado
        await client.query("UPDATE mantenimiento_movimientos SET estado = 'REVERTIDO', stock_mantenimiento = 0, observaciones = observaciones || ' [ANULADO: ' || $1 || ']' WHERE id = $2", [motivo_anulacion, movimiento_id]);

        await client.query('COMMIT');
        res.json({ success: true });
    } catch (e) {
        if (client) await client.query('ROLLBACK');
        console.error(e);
        res.status(500).json({ error: e.message });
    } finally {
        if (client) client.release();
    }
};

const anularTrasladoAgrupado = async (req, res) => {
    const { articulo_numero, ingrediente_id, motivo_anulacion } = req.body;
    const usuario = req.user ? req.user.username : 'SISTEMA';

    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');

        // Buscar movimientos pendientes según el parámetro enviado
        const param = ingrediente_id || articulo_numero;
        const whereCol = ingrediente_id ? "ingrediente_id" : "articulo_numero";

        const { rows } = await client.query(`
            SELECT * FROM mantenimiento_movimientos 
            WHERE ${whereCol} = $1 
              AND tipo_movimiento IN ('TRASLADO_INTERNO_VENTAS', 'TRASLADO_INTERNO_INGREDIENTES')
              AND estado = 'PENDIENTE'
            FOR UPDATE
        `, [param]);

        if (rows.length === 0) throw new Error('No hay traslados internos pendientes para anular correspondientes a este ítem');

        for (const mov of rows) {
            const obsMotivo = motivo_anulacion ? motivo_anulacion : 'Deshecho por el usuario';

            // Restaurar según origen orgánico auditado
            if (mov.tipo_movimiento === 'TRASLADO_INTERNO_VENTAS') {
                const checkStock = await client.query("SELECT COALESCE(stock_mantenimiento, 0) as stock_mantenimiento FROM stock_real_consolidado WHERE articulo_numero = $1", [mov.articulo_numero]);
                if (checkStock.rows.length === 0 || parseFloat(checkStock.rows[0].stock_mantenimiento) < parseFloat(mov.cantidad)) {
                    throw new Error('Stock insuficiente en cuarentena, no se puede anular masivamente.');
                }
                
                await client.query("UPDATE stock_real_consolidado SET stock_consolidado = stock_consolidado + $1, stock_mantenimiento = stock_mantenimiento - $1 WHERE articulo_numero = $2", [mov.cantidad, mov.articulo_numero]);
                
                // Restaurar histórico de ventas usando stock_ventas_movimientos
                const artQuery = await client.query('SELECT codigo_barras FROM articulos WHERE numero = $1', [mov.articulo_numero]);
                const codigoBarras = artQuery.rows.length > 0 ? artQuery.rows[0].codigo_barras : '';

                await client.query(`
                    INSERT INTO stock_ventas_movimientos (
                        articulo_numero, codigo_barras, kilos, cantidad, tipo, fecha, usuario_id, origen_ingreso
                    ) VALUES ($1, $2, 0, $3, 'REVERSION_DESDE_MANTENIMIENTO', NOW(), $4, 'mantenimiento')
                `, [mov.articulo_numero, codigoBarras || '', mov.cantidad, null]); // Dejar usuario_id en null
                
            } else if (mov.tipo_movimiento === 'TRASLADO_INTERNO_INGREDIENTES') {
                const sumQuery = await client.query(`
                    SELECT SUM(CASE 
                        WHEN tipo_movimiento IN ('INGRESO', 'TRASLADO_INTERNO_VENTAS', 'TRASLADO_INTERNO_INGREDIENTES') THEN cantidad 
                        WHEN tipo_movimiento IN ('LIBERACION', 'TRANSF_INGREDIENTE') THEN -cantidad
                        ELSE 0 
                    END) AS current_stock
                    FROM public.mantenimiento_movimientos
                    WHERE ingrediente_id = $1 AND estado NOT IN ('REVERTIDO', 'FINALIZADO', 'ANULADO')
                `, [mov.ingrediente_id]);
                
                if (sumQuery.rows.length === 0 || parseFloat(sumQuery.rows[0].current_stock) < parseFloat(mov.cantidad)) {
                    throw new Error('Stock insuficiente en cuarentena, no se puede anular masivamente.');
                }

                // Restaurar stock en ingredientes (Solo audit)
                const ingStat = await client.query("SELECT stock_actual FROM ingredientes WHERE id = $1", [mov.ingrediente_id]);
                const stockAnterior = ingStat.rows[0].stock_actual;
                
                // Mapeo simétrico para la tabla de movimientos (requiere alterado de check maintenance en SQL previo de usuario)
                // NOTA: El trigger en Postgres interceptará este INSERT y efectuará el UPDATE stock + cantidad por su cuenta. 
                const anulaObs = `[ANULACIÓN] Movimiento a mantenimiento revertido por error operativo. Motivo: ${obsMotivo}`;
                await client.query(`
                    INSERT INTO ingredientes_movimientos (ingrediente_id, kilos, tipo, carro_id, observaciones, fecha, stock_anterior)
                    VALUES ($1, $2, 'mantenimiento', NULL, $3, NOW(), $4)
                `, [mov.ingrediente_id, mov.cantidad, anulaObs, stockAnterior]);
            }

            // Marcar como revertido en cuarentena auditada
            await client.query("UPDATE mantenimiento_movimientos SET estado = 'REVERTIDO', observaciones = observaciones || ' [ANULADO: ' || $1 || ']' WHERE id = $2", [obsMotivo, mov.id]);
        }

        await client.query('COMMIT');
        res.json({ success: true });
    } catch (e) {
        if (client) await client.query('ROLLBACK');
        console.error(e);
        res.status(500).json({ error: e.message });
    } finally {
        if (client) client.release();
    }
};


const retornarIngrediente = async (req, res) => {
    const { ingrediente_id, cantidad_real, dejar_remanente } = req.body;
    const esParcial = Boolean(dejar_remanente);
    const usuario = req.user ? req.user.username : 'SISTEMA';

    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');

        // Obtener stock actual en ingredientes para el log (trigger necesita esto si está implementado así, o es útil para el audit)
        const ingStat = await client.query("SELECT stock_actual, nombre FROM ingredientes WHERE id = $1 FOR UPDATE", [ingrediente_id]);
        if (ingStat.rows.length === 0) throw new Error('Ingrediente no encontrado.');
        const stockActual = ingStat.rows[0].stock_actual;
        const nombreIngrediente = ingStat.rows[0].nombre;

        const movIdRetNum = req.body.movimiento_id ? parseInt(String(req.body.movimiento_id).trim(), 10) : null;
        const pesoRetornoReal = parseFloat(String(cantidad_real || '').replace(',', '.'));
        let pesoTeoricoOrig = 0;

        if (Number.isInteger(movIdRetNum) && movIdRetNum > 0) {
            const movCheck = await client.query(`SELECT cantidad FROM public.mantenimiento_movimientos WHERE id = $1`, [movIdRetNum]);
            pesoTeoricoOrig = parseFloat(movCheck.rows[0]?.cantidad || 0);
        } else {
            const currentData = await client.query(`
                SELECT SUM(CASE 
                    WHEN tipo_movimiento IN ('INGRESO', 'TRASLADO_INTERNO_VENTAS', 'TRASLADO_INTERNO_INGREDIENTES', 'RETORNO_TRATAMIENTO') THEN cantidad 
                    WHEN tipo_movimiento IN ('LIBERACION', 'TRANSF_INGREDIENTE') THEN -cantidad
                    ELSE 0 
                END) AS stock_mantenimiento
                FROM public.mantenimiento_movimientos
                WHERE ingrediente_id = $1 AND estado NOT IN ('REVERTIDO', 'FINALIZADO', 'ANULADO')
            `, [ingrediente_id]);
            pesoTeoricoOrig = parseFloat(currentData.rows[0].stock_mantenimiento || 0);
        }

        if (pesoTeoricoOrig <= 0) {
            throw new Error(`El ingrediente ${ingrediente_id} no tiene stock activo en mantenimiento para devolver.`);
        }

        // 1. Finalizar o descontar parcialmente el movimiento específico si vino movimiento_id
        let resConsumo = { cerrado: true, remanente: 0 };
        if (Number.isInteger(movIdRetNum) && movIdRetNum > 0) {
            resConsumo = await consumirOFinalizarMovimientoMantenimientoTx(client, {
                movimientoId: movIdRetNum,
                cantidadConsumida: pesoRetornoReal,
                cerrarLoteCompleto: !esParcial,
                motivoCierre: 'Retorno Ingrediente a Planta',
                notaParcial: `-${pesoRetornoReal.toFixed(2)} kg retornados a Ingrediente #${ingrediente_id}`
            });
        } else {
            // Legacy fallback sin movimiento_id
            await client.query(`
                UPDATE public.mantenimiento_movimientos 
                SET estado = 'FINALIZADO'
                WHERE ingrediente_id = $1 AND estado NOT IN ('REVERTIDO', 'FINALIZADO', 'ANULADO')
            `, [ingrediente_id]);
        }

        // 2. Calculamos la Diferencia (Merma o Sobrante)
        const diferencia = (esParcial && !resConsumo.cerrado) ? 0 : (pesoRetornoReal - pesoTeoricoOrig);
        let deltaLabel = '';
        if (esParcial && !resConsumo.cerrado) {
            deltaLabel = '[PARCIAL: remanente sigue en Mantenimiento]';
        } else if (diferencia < 0) {
            deltaLabel = `[MERMA: ${Math.abs(diferencia).toFixed(2)} kg]`;
        } else if (diferencia > 0) {
            deltaLabel = `[SOBRANTE: +${diferencia.toFixed(2)} kg]`;
        } else {
            deltaLabel = `[EXACTO: 0.00 kg]`;
        }

        const obsAudit = `${deltaLabel} Retorno desde Mantenimiento. Esperado: ${pesoTeoricoOrig.toFixed(2)} kg. Real: ${pesoRetornoReal.toFixed(2)} kg.`;

        // 3. Insertar movimiento en ingredientes_movimientos (trigger suma stock_actual)
        await client.query(`
            INSERT INTO ingredientes_movimientos (ingrediente_id, kilos, tipo, carro_id, observaciones, fecha, stock_anterior)
            VALUES ($1, $2, 'mantenimiento', NULL, $3, NOW(), $4)
        `, [ingrediente_id, pesoRetornoReal, obsAudit, stockActual]);

        // 4. Insertar el movimiento de salida explícito para el historial (Mantenimiento)
        const obsHistorialSalida = `${deltaLabel} Retornado a Producción (${pesoRetornoReal}kg)`;
        
        await client.query(`
            INSERT INTO public.mantenimiento_movimientos 
            (ingrediente_id, cantidad, tipo_movimiento, fecha_movimiento, usuario, observaciones, estado)
            VALUES ($1, $2, 'TRANSF_INGREDIENTE', NOW(), $3, $4, 'FINALIZADO')
        `, [ingrediente_id, pesoRetornoReal, usuario, obsHistorialSalida]);

        await client.query('COMMIT');
        res.json({ success: true, deltaLabel, cerrado: resConsumo.cerrado, remanente: resConsumo.remanente });

    } catch (e) {
        if (client) await client.query('ROLLBACK');
        console.error('Error en retornarIngrediente:', e);
        res.status(500).json({ error: e.message });
    } finally {
        if (client) client.release();
    }
};

// ==========================================
// MÓDULO DE TRATAMIENTOS (CARPAS)
// ==========================================

const iniciarTratamiento = async (req, res) => {
    let client;
    try {
        const { tipo_tratamiento, notas, usuario, items, bultos_fisicos } = req.body;
        
        if (!tipo_tratamiento || !items || items.length === 0) {
            return res.status(400).json({ error: 'Faltan datos obligatorios o no hay items seleccionados.' });
        }

        client = await pool.connect();
        await client.query('BEGIN');

        let kilosBrutosTotales = 0;
        for (const item of items) {
            kilosBrutosTotales += parseFloat(item.cantidad || item.descuento_kilos || 0);
        }

        // 1. Crear la cabecera del Tratamiento
        const insertTratamiento = `
            INSERT INTO public.mantenimiento_tratamientos 
            (tipo_tratamiento, estado, usuario_armado, kilos_brutos_totales, notas, bultos_fisicos)
            VALUES ($1, 'ARMANDO', $2, $3, $4, $5)
            RETURNING id
        `;
        const resultTratamiento = await client.query(insertTratamiento, [tipo_tratamiento, usuario, kilosBrutosTotales, notas || '', parseFloat(bultos_fisicos) || 0]);
        const tratamientoId = resultTratamiento.rows[0].id;

        // 2. Insertar los items y descontar del stock de mantenimiento consolidado
        for (const item of items) {
            const kg = parseFloat(item.cantidad || item.descuento_kilos || 0);

            let kilosUnidad = 1;
            let canonicalArticulo = item.articulo_numero;
            if (item.articulo_numero) {
                const artQ = await client.query('SELECT articulo_numero, kilos_unidad FROM public.stock_real_consolidado WHERE articulo_numero = $1 OR codigo_barras = $1', [item.articulo_numero]);
                if (artQ.rows.length > 0) {
                    canonicalArticulo = artQ.rows[0].articulo_numero;
                    if (artQ.rows[0].kilos_unidad) {
                        kilosUnidad = parseFloat(artQ.rows[0].kilos_unidad);
                    }
                }
            }
            const cantidadEnUnidades = kg / kilosUnidad;
            
            const insertItem = `
                INSERT INTO public.mantenimiento_tratamientos_items 
                (id_tratamiento, articulo_numero, ingrediente_id, id_cliente_origen, kilos_ingresados, id_movimiento_origen)
                VALUES ($1, $2, $3, $4, $5, $6)
            `;
            await client.query(insertItem, [
                tratamientoId, 
                canonicalArticulo, 
                item.ingrediente_id || null, 
                item.cliente_origen || null, 
                kg, 
                item.id || null
            ]);

            // Descontar del stock consolidado
            const updateStock = `
                UPDATE public.stock_real_consolidado
                SET stock_mantenimiento = stock_mantenimiento - $1, 
                    ultima_actualizacion = NOW()
                WHERE articulo_numero = $2
            `;
            await client.query(updateStock, [cantidadEnUnidades, canonicalArticulo]);

            // Mutar el movimiento original para apagar el Bulto Listado
            if (item.id) {
                await client.query(`UPDATE public.mantenimiento_movimientos SET estado = 'EN_TRATAMIENTO', observaciones = CONCAT(COALESCE(observaciones, ''), ' -> Enviado a Tratamiento #', $1::text) WHERE id = $2`, [tratamientoId, item.id]);
            }

            // Insertar traza documental para el Historial
            const insertAuditoria = `
                INSERT INTO public.mantenimiento_movimientos 
                (articulo_numero, ingrediente_id, cantidad, tipo_movimiento, fecha_movimiento, usuario, observaciones, estado)
                VALUES ($1, $2, $3, 'ENVIO_TRATAMIENTO', NOW(), $4, $5, 'EN_TRATAMIENTO')
            `;
            const obsConCliente = item.cliente_origen 
                ? `[ENVIO CARPA #${tratamientoId}] ${tipo_tratamiento} | Cliente Origen: ${item.cliente_origen}`
                : `[ENVIO CARPA #${tratamientoId}] ${tipo_tratamiento}`;
                
            await client.query(insertAuditoria, [
                canonicalArticulo || null,
                item.ingrediente_id || null,
                canonicalArticulo ? cantidadEnUnidades : kg,
                usuario,
                obsConCliente
            ]);
        }

        await client.query('COMMIT');
        res.json({ success: true, tratamiento_id: tratamientoId, message: 'Tratamiento iniciado correctamente.' });

    } catch (e) {
        if (client) await client.query('ROLLBACK');
        console.error('Error al iniciar tratamiento:', e);
        res.status(500).json({ error: e.message });
    } finally {
        if (client) client.release();
    }
};

const anularTratamiento = async (req, res) => {
    let client;
    try {
        const id = req.params.id;
        client = await pool.connect();
        await client.query('BEGIN');

        const check = await client.query('SELECT estado FROM public.mantenimiento_tratamientos WHERE id = $1', [id]);
        if (check.rowCount === 0) throw new Error('Tratamiento no encontrado.');
        if (check.rows[0].estado !== 'ARMANDO') throw new Error('Solo se pueden anular carpas en estado ARMANDO.');

        const items = await client.query('SELECT articulo_numero, kilos_ingresados FROM public.mantenimiento_tratamientos_items WHERE id_tratamiento = $1', [id]);
        
        await client.query('DELETE FROM public.mantenimiento_tratamientos_items WHERE id_tratamiento = $1', [id]);
        await client.query('DELETE FROM public.mantenimiento_tratamientos WHERE id = $1', [id]);

        for (const item of items.rows) {
            if (item.articulo_numero) {
                const kg = parseFloat(item.kilos_ingresados);
                let kilosUnidad = 1;
                const artQ = await client.query('SELECT kilos_unidad FROM public.articulos WHERE numero = $1', [item.articulo_numero]);
                if (artQ.rows.length > 0 && artQ.rows[0].kilos_unidad) {
                    kilosUnidad = parseFloat(artQ.rows[0].kilos_unidad);
                }
                const cantidadEnUnidades = kg / kilosUnidad;

                await client.query(`
                    UPDATE public.stock_real_consolidado
                    SET stock_mantenimiento = stock_mantenimiento + $1,
                        ultima_actualizacion = NOW()
                    WHERE articulo_numero = $2
                `, [cantidadEnUnidades, item.articulo_numero]);
            }
        }

        await client.query('COMMIT');
        res.json({ success: true, message: 'Tratamiento anulado correctamente.' });
    } catch (e) {
        if (client) await client.query('ROLLBACK');
        console.error('Error al anular tratamiento:', e);
        res.status(500).json({ error: e.message });
    } finally {
        if (client) client.release();
    }
};

const getTratamientosActivos = async (req, res) => {
    try {
        const query = `
            SELECT t.*, 
                   COALESCE(json_agg(json_build_object(
                       'id', i.id,
                       'articulo_numero', i.articulo_numero,
                       'kilos_ingresados', i.kilos_ingresados,
                       'id_cliente_origen', i.id_cliente_origen,
                       'ingrediente_id', i.ingrediente_id,
                       'item_nombre', COALESCE(a.nombre, ing.nombre),
                       'hash', ot.codigo_qr_hash
                   )) FILTER (WHERE i.id IS NOT NULL), '[]') as items
            FROM public.mantenimiento_tratamientos t
            LEFT JOIN public.mantenimiento_tratamientos_items i ON t.id = i.id_tratamiento
            LEFT JOIN public.mantenimiento_movimientos mm ON i.id_movimiento_origen = mm.id
            LEFT JOIN public.ordenes_tratamiento ot ON mm.id_orden_tratamiento = ot.id
            LEFT JOIN public.articulos a ON i.articulo_numero = a.numero
            LEFT JOIN public.ingredientes ing ON i.ingrediente_id = ing.id
            WHERE t.estado != 'FINALIZADO'
            GROUP BY t.id
            ORDER BY t.fecha_inicio_armado DESC
        `;
        const result = await pool.query(query);
        res.json({ success: true, data: result.rows });
    } catch (e) {
        console.error('Error al obtener tratamientos:', e);
        res.status(500).json({ error: e.message });
    }
};

const sellarTratamiento = async (req, res) => {
    try {
        const { id } = req.params;
        const query = `
            UPDATE public.mantenimiento_tratamientos
            SET estado = 'EN_CUARENTENA', fecha_inicio_cuarentena = NOW()
            WHERE id = $1 AND estado = 'ARMANDO'
            RETURNING *
        `;
        const result = await pool.query(query, [id]);
        if (result.rowCount === 0) return res.status(400).json({ error: 'El tratamiento no existe o no está en estado ARMANDO.' });
        res.json({ success: true, data: result.rows[0] });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
};

const abrirTratamiento = async (req, res) => {
    try {
        const { id } = req.params;
        const { usuario } = req.body;
        const query = `
            UPDATE public.mantenimiento_tratamientos
            SET estado = 'EN_ACONDICIONAMIENTO', fecha_apertura = NOW(), usuario_apertura = $2
            WHERE id = $1 AND estado = 'EN_CUARENTENA'
            RETURNING *
        `;
        const result = await pool.query(query, [id, usuario]);
        if (result.rowCount === 0) return res.status(400).json({ error: 'El tratamiento no está en cuarentena.' });
        res.json({ success: true, data: result.rows[0] });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
};

const finalizarTratamiento = async (req, res) => {
    let client;
    try {
        const { id } = req.params;
        const usuario = req.user ? req.user.username : 'SISTEMA';

        client = await pool.connect();
        await client.query('BEGIN');

        // 1. Obtener tratamiento
        const trRes = await client.query(`SELECT * FROM public.mantenimiento_tratamientos WHERE id = $1 AND estado IN ('EN_ACONDICIONAMIENTO', 'EN_CUARENTENA', 'ARMANDO')`, [id]);
        if (trRes.rowCount === 0) throw new Error('Tratamiento no válido para finalizar.');
        const tratamiento = trRes.rows[0];

        // 2. Finalizar Master
        await client.query(`
            UPDATE public.mantenimiento_tratamientos
            SET estado = 'FINALIZADO'
            WHERE id = $1
        `, [id]);

        // 3. Quinto Flujo: Devolver a Cuarentena
        const itemsRes = await client.query(`SELECT * FROM public.mantenimiento_tratamientos_items WHERE id_tratamiento = $1`, [id]);
        
        let kilosDevueltosTotales = 0;

        for (const item of itemsRes.rows) {
            // Obtener el movimiento original para heredar su JSON historial_tratamientos si existe
            const originalMov = await client.query(`SELECT id_presupuesto_origen, id_orden_tratamiento, observaciones, historial_tratamientos FROM public.mantenimiento_movimientos WHERE id = $1`, [item.id_movimiento_origen]);
            
            let historialPrevio = '[]';
            let idPresupuestoOrigen = null;
            let idOrdenTratamiento = null;
            let obsOriginal = '';

            if (originalMov.rowCount > 0) {
                const movData = originalMov.rows[0];
                idPresupuestoOrigen = movData.id_presupuesto_origen;
                idOrdenTratamiento = movData.id_orden_tratamiento;
                historialPrevio = typeof movData.historial_tratamientos === 'string' ? movData.historial_tratamientos : JSON.stringify(movData.historial_tratamientos || []);
                obsOriginal = movData.observaciones || '';
            }

            // Parsear para armar el nuevo estado
            let historyArray = [];
            try { historyArray = JSON.parse(historialPrevio); } catch(e) {}
            
            // Agregar el tratamiento actual al historial
            historyArray.push({
                tratamiento_id: id,
                tipo_tratamiento: tratamiento.tipo_tratamiento,
                estado_cierre: 'FINALIZADO',
                fecha_inicio: tratamiento.fecha_inicio_armado,
                fecha_fin: new Date()
            });

            // Recuperar kilos_unidad y convertir a unidades
            const kg = parseFloat(item.kilos_ingresados);
            let kilosUnidad = 1;
            let canonicalArticulo = item.articulo_numero;
            const esArticulo = !!item.articulo_numero;
            
            if (esArticulo) {
                const artQ = await client.query('SELECT articulo_numero, kilos_unidad FROM public.stock_real_consolidado WHERE articulo_numero = $1 OR codigo_barras = $1', [item.articulo_numero]);
                if (artQ.rows.length > 0) {
                    canonicalArticulo = artQ.rows[0].articulo_numero;
                    if (artQ.rows[0].kilos_unidad) {
                        kilosUnidad = parseFloat(artQ.rows[0].kilos_unidad);
                    }
                }
            }
            const cantidadEnUnidades = kg / kilosUnidad;

            // --- VIGÍA DE AUDITORÍA QA ---
            console.log(`\n============== [QA VIGIA] REINGRESO (BOLSA #${id}) ==============`);
            console.log(`| ITEM TIPO    : ${esArticulo ? 'ARTICULO COMERCIAL' : 'INGREDIENTE (GRANEL)'}`);
            console.log(`| ID DETECTADO : ${canonicalArticulo || 'Ing.#: ' + item.ingrediente_id}`);
            console.log(`| BOLSÓN NETO  : ${kg} kg`);
            if (esArticulo) {
                console.log(`| MAPEO        : División Comercial -> DIVISOR: ${kilosUnidad}`);
                console.log(`| UNIDADES     : ${cantidadEnUnidades.toFixed(2)} (A grilla Mantenimiento)`);
            } else {
                console.log(`| MAPEO        : Ingrediente -> Sin conversión. Proporción 1:1`);
                console.log(`| KILOS        : ${cantidadEnUnidades.toFixed(2)} (A grilla Mantenimiento)`);
            }
            console.log(`| ESTÁTICO BD  : ${esArticulo ? 'Suma comercial aprobada en código' : '⚠ ¡ALERTA! El backend NO está actualizando la tabla global ING.'}`);
            console.log(`=================================================================\n`);

            // 3.1 Insertar el nuevo movimiento de RETORNO en Mantenimiento (Quinto Flujo)
            await client.query(`
                INSERT INTO public.mantenimiento_movimientos
                (articulo_numero, ingrediente_id, id_presupuesto_origen, id_orden_tratamiento, cantidad, usuario, tipo_movimiento, estado, observaciones, historial_tratamientos)
                VALUES ($1, $2, $3, $4, $5, $6, 'RETORNO_TRATAMIENTO', 'PENDIENTE', $7, $8::jsonb)
            `, [
                canonicalArticulo, 
                item.ingrediente_id || null,
                idPresupuestoOrigen, 
                idOrdenTratamiento,
                cantidadEnUnidades, 
                usuario, 
                `[RETORNO TRATAMIENTO #${id}] ` + obsOriginal,
                JSON.stringify(historyArray)
            ]);

            // 3.2 NUEVO MODELO 1:1 - Cierre de Bulto Original (Desactivando visual)
            if (item.id_movimiento_origen) {
                await client.query(`
                    UPDATE public.mantenimiento_movimientos
                    SET estado = 'FINALIZADO',
                        observaciones = CONCAT(COALESCE(observaciones, ''), ' -> Tratamiento concluido. Bulto Retornado a Mesa.')
                    WHERE id = $1
                `, [item.id_movimiento_origen]);
            }

            // 3.3 Devolver el stock a mantenimiento consolidado
            if (canonicalArticulo) {
                await client.query(`
                    UPDATE public.stock_real_consolidado
                    SET stock_mantenimiento = stock_mantenimiento + $1,
                        ultima_actualizacion = NOW()
                    WHERE articulo_numero = $2
                `, [cantidadEnUnidades, canonicalArticulo]);
            }

            kilosDevueltosTotales += kg;
        }

        await client.query('COMMIT');
        res.json({ success: true, message: `Tratamiento finalizado. ${kilosDevueltosTotales} kg retornados a Cuarentena.` });

    } catch (e) {
        if (client) await client.query('ROLLBACK');
        console.error('Error al finalizar tratamiento:', e);
        res.status(500).json({ error: e.message });
    } finally {
        if (client) client.release();
    }
};

const limpiarRegistroAdministrativo = async (req, res) => {
    const client = await pool.connect();
    try {
        const { movimiento_id } = req.body;
        if (!movimiento_id) throw new Error('ID de movimiento no proporcionado.');
        
        await cleanUpMaintenanceRecord(client, movimiento_id, "Administrativa Manual");
        
        res.json({ success: true, message: 'Registro ocultado exitosamente de la interfaz de activos.' });
    } catch (error) {
        console.error('❌ [MANTENIMIENTO] Error en limpieza administrativa:', error);
        res.status(500).json({ error: error.message });
    } finally {
        client.release();
    }
};

const retornoALogistica = async (req, res) => {
    const client = await pool.connect();
    try {
        const { movimiento_id, id_orden_tratamiento } = req.body;
        if (!movimiento_id || !id_orden_tratamiento) throw new Error('Parámetros incompletos. Se requiere ID de Movimiento y ID de Orden de Tratamiento.');

        await client.query('BEGIN');

        // 1. Cerrar el ciclo en Mantenimiento visualmente
        await client.query(`
            UPDATE public.mantenimiento_movimientos
            SET estado = 'FINALIZADO',
                observaciones = COALESCE(observaciones, '') || ' -> [Devuelto a Logística]'
            WHERE id = $1 AND estado != 'FINALIZADO'
        `, [movimiento_id]);

        // 2. Impactar atómicamente en Logística para reencolar el ruteo
        const logisticaUpdate = await client.query(`
            UPDATE public.ordenes_tratamiento
            SET id_ruta = NULL,
                estado_logistico = 'PENDIENTE_CLIENTE',
                estado_tratamiento = 'COMPLETADO',
                orden_entrega = 999
            WHERE id = $1
            RETURNING id
        `, [id_orden_tratamiento]);

        if (logisticaUpdate.rowCount === 0) {
            throw new Error(`La Orden de Tratamiento #${id_orden_tratamiento} no se pudo restaurar en Logística. Verifica integridad.`);
        }

        await client.query('COMMIT');
        res.json({ success: true, message: 'La orden ha sido enviada exitosamente a Pendientes de Logística.' });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ [MANTENIMIENTO] Error en retorno a logística:', error);
        res.status(500).json({ error: error.message });
    } finally {
        client.release();
    }
};

/**
 * Generar PDF de Comprobante de Arribo a Depósito
 */
async function imprimirComprobanteArribo(req, res) {
    try {
        const { id } = req.params;
        const PDFDocument = require('pdfkit');

        // Consultamos la historia del traslado
        const query = `
            SELECT 
                m.id as id_movimiento,
                m.fecha_movimiento as timestamp_arribo,
                o.id as id_orden_tratamiento,
                o.id_ruta,
                c.nombre, c.apellido, c.cliente_id,
                o.fecha_validacion_chofer as timestamp_retiro,
                o.responsable_nombre,
                o.responsable_apellido,
                o.chofer_nombre,
                d.articulo_numero,
                d.descripcion_externa,
                d.kilos,
                d.bultos
            FROM public.mantenimiento_movimientos m
            JOIN public.ordenes_tratamiento o ON m.id_orden_tratamiento = o.id
            LEFT JOIN public.ordenes_tratamiento_detalles d ON o.id = d.id_orden_tratamiento
            LEFT JOIN public.clientes c ON o.id_cliente = c.cliente_id
            WHERE m.id = $1
        `;
        
        const result = await pool.query(query, [id]);
        if (result.rowCount === 0) {
            return res.status(404).send('Movimiento no encontrado o no proviene de una orden de tratamiento.');
        }

        const data = result.rows[0];
        
        const numCliente = data.cliente_id || 'SF';
        const strNombre = `${data.nombre || ''} ${data.apellido || ''}`.trim() || 'Sin_Nombre';
        const sanitizeNombre = strNombre.replace(/[^a-zA-Z0-9\s]/g, '').trim();
        const hoyFmt = new Date().toLocaleDateString('es-AR').replace(/\//g, '-');
        const dynamicFilename = `${numCliente}_${sanitizeNombre}_arribo_deposito_${hoyFmt}.pdf`;

        const doc = new PDFDocument({ margin: 50, size: 'A4', info: { Title: dynamicFilename } });

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${dynamicFilename}"`);

        doc.pipe(res);

        // Header: Logo / Title
        const headerY = doc.y;
        doc.fontSize(22).font('Helvetica-Bold').fillColor('#1e40af').text('LAMDA', 50, headerY);
        const hoy = new Date().toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' });
        doc.fontSize(10).fillColor('#94a3b8').text(`Fecha de Emisión: ${hoy}`, 390, headerY + 8, { width: 150, align: 'right' });
        
        doc.moveDown(1.5);
        doc.fontSize(12).fillColor('#64748b').text('COMPROBANTE DE RETIRO / ARRIBO A DEPÓSITO', 50, doc.y, { align: 'left' });
        doc.moveDown(2);

        doc.moveTo(50, doc.y).lineTo(540, doc.y).strokeColor('#e2e8f0').stroke();
        doc.moveDown(1.5);

        // Datos de Origen
        doc.fontSize(16).fillColor('#0f172a').text('Datos de Origen', { underline: true });
        doc.moveDown(0.5);

        doc.fontSize(12).fillColor('#000000');
        doc.font('Helvetica-Bold').text(`ID de Registro: `, { continued: true }).font('Helvetica').text(`RT-${data.id_orden_tratamiento || 'S/N'}`);
        const clientText = `${data.nombre || ''} ${data.apellido || ''}`.trim() + (data.cliente_id ? ` (#${data.cliente_id})` : '');
        doc.font('Helvetica-Bold').text(`Cliente: `, { continued: true }).font('Helvetica').text(clientText || 'Sin Nombre');
        
        const responsableTxt = `${data.responsable_nombre || ''} ${data.responsable_apellido || ''}`.trim();
        if (responsableTxt) {
            doc.font('Helvetica-Bold').text(`Responsable (Check-in): `, { continued: true }).font('Helvetica').text(responsableTxt);
        }

        doc.font('Helvetica-Bold').text(`Artículo: `, { continued: true }).font('Helvetica').text(`${data.articulo_numero || ''} ${data.descripcion_externa ? '- ' + data.descripcion_externa : ''}`);
        doc.font('Helvetica-Bold').text(`Kilos Reportados: `, { continued: true }).font('Helvetica').text(`${data.kilos || 0} Kg`);
        doc.font('Helvetica-Bold').text(`Cantidad de Bultos: `, { continued: true }).font('Helvetica').text(`${data.bultos || 0}`);
        
        doc.moveDown(1.5);

        // Datos de Logística
        doc.fontSize(16).font('Helvetica-Bold').text('Datos de Logística', { underline: true });
        doc.moveDown(0.5);

        doc.fontSize(12).font('Helvetica');
        doc.font('Helvetica-Bold').text('Hoja de Ruta Asignada: ', { continued: true }).font('Helvetica').text(`${data.id_ruta ? 'Ruta #' + data.id_ruta : 'Sin Ruta Asignada'}`);
        doc.font('Helvetica-Bold').text('Chofer Asignado: ', { continued: true }).font('Helvetica').text(data.chofer_nombre || 'No registrado');
        
        const fRetiro = data.timestamp_retiro ? new Date(data.timestamp_retiro).toLocaleString('es-AR') : 'No registrada';
        doc.font('Helvetica-Bold').text('Timestamp Retiro Efectivo (Chofer): ', { continued: true }).font('Helvetica').text(fRetiro);
        
        const fArribo = data.timestamp_arribo ? new Date(data.timestamp_arribo).toLocaleString('es-AR') : 'No registrada';
        doc.font('Helvetica-Bold').text('Timestamp Arribo a Depósito: ', { continued: true }).font('Helvetica').text(fArribo);

        doc.moveDown(1.5);
        doc.moveTo(50, doc.y).lineTo(540, doc.y).strokeColor('#e2e8f0').stroke();
        doc.moveDown(1.5);

        // Declaración
        doc.fontSize(11).font('Helvetica-Bold').fillColor('#166534').text('DECLARACIÓN DE RECEPCIÓN');
        doc.moveDown(0.5);
        doc.fontSize(11).font('Helvetica').fillColor('#000000').text('Por medio del presente documento, el establecimiento LAMDA certifica la recepción formal de la mercadería detallada, la cual queda bajo custodia en nuestras instalaciones.', { align: 'justify' });
        
        // Footer
        const oldBottomMargin = doc.page.margins.bottom;
        doc.page.margins.bottom = 0;
        doc.fontSize(9).fillColor('#94a3b8').text(
            'El presente documento certifica la recepción y custodia de mercadería según el protocolo del sistema de trazabilidad de LAMDA. Su generación garantiza la integridad de los registros de arribo a depósito.', 
            50, 
            doc.page.height - 100, 
            { align: 'justify', width: 500 }
        );
        doc.page.margins.bottom = oldBottomMargin;

        doc.end();

    } catch (error) {
        console.error('❌ [MANTENIMIENTO] Error generando reporte de arribo:', error);
        res.status(500).send('Error interno al generar el PDF de arribo.');
    }
}

/**
 * Asignar o Reasignar Artículo Oficial a un ingreso genérico (Bulto)
 */
const asignarArticuloOficial = async (req, res) => {
    const client = await pool.connect();
    try {
        const { movimiento_id, articulo_numero, cantidad, kilos_reales } = req.body;
        if (!movimiento_id || !articulo_numero || !cantidad) {
            throw new Error('Parámetros incompletos. Se requiere ID de Movimiento, Número de Artículo y Cantidad.');
        }

        const cantidadNum = parseFloat(cantidad);
        if (isNaN(cantidadNum) || cantidadNum <= 0) {
            throw new Error('La cantidad debe ser un número válido mayor a 0.');
        }
        const kilosRealesNum = (kilos_reales !== undefined && kilos_reales !== null && kilos_reales !== '')
            ? parseFloat(kilos_reales)
            : null;
        const tieneKilosRealesValidos = (kilosRealesNum !== null && !isNaN(kilosRealesNum) && kilosRealesNum > 0);

        await client.query('BEGIN');

        // 1. Validar que el movimiento exista y no tenga presupuesto ni NC activa
        const resMov = await client.query('SELECT * FROM public.mantenimiento_movimientos WHERE id = $1 FOR UPDATE', [movimiento_id]);
        if (resMov.rows.length === 0) {
            throw new Error('Movimiento no encontrado.');
        }
        const mov = resMov.rows[0];

        if (mov.id_presupuesto_origen) {
            throw new Error('No se puede reasignar el artículo mientras tenga un presupuesto o comprobante vinculado. Desvincule el documento primero.');
        }

        const checkNC = await client.query(`
            SELECT 1 FROM public.mantenimiento_movimientos
            WHERE tipo_movimiento = 'EMISION_NC'
              AND observaciones LIKE '%[MovID: ' || $1 || ']%'
              AND estado NOT IN ('ANULADO', 'REVERTIDO')
            LIMIT 1
        `, [movimiento_id]);
        if (checkNC.rows.length > 0) {
            throw new Error('No se puede reasignar el artículo porque ya posee una Nota de Crédito en trámite o emitida.');
        }

        // Resolver al SKU oficial (articulos.numero) si se recibió un código de barras
        let skuOficial = articulo_numero;
        const resArtOficial = await client.query(
            'SELECT numero FROM public.articulos WHERE numero = $1 OR codigo_barras = $1 LIMIT 1',
            [String(articulo_numero).trim()]
        );
        if (resArtOficial.rows.length > 0 && resArtOficial.rows[0].numero) {
            skuOficial = resArtOficial.rows[0].numero;
        }

        // 2. Sincronizar stock_mantenimiento en stock_real_consolidado
        if (mov.articulo_numero) {
            await client.query(`
                UPDATE public.stock_real_consolidado
                SET stock_mantenimiento = GREATEST(0, COALESCE(stock_mantenimiento, 0) - $1),
                    ultima_actualizacion = NOW()
                WHERE articulo_numero = $2 OR codigo_barras = $2
            `, [parseFloat(mov.cantidad) || 0, mov.articulo_numero]);
        }
        await client.query(`
            UPDATE public.stock_real_consolidado
            SET stock_mantenimiento = COALESCE(stock_mantenimiento, 0) + $1,
                ultima_actualizacion = NOW()
            WHERE articulo_numero = $2 OR codigo_barras = $2
        `, [cantidadNum, skuOficial]);

        // 2.5. Si llegó peso real validado en depósito, sincronizarlo también en el JSON de observaciones
        // para que la grilla de Mantenimiento no siga arrastrando un peso estimado erróneo de la calle.
        let obsActualizadas = mov.observaciones;
        if (tieneKilosRealesValidos && mov.observaciones) {
            try {
                const parsedObs = typeof mov.observaciones === 'string' ? JSON.parse(mov.observaciones) : mov.observaciones;
                if (Array.isArray(parsedObs) && parsedObs.length > 0) {
                    const kilosPrevios = parseFloat(parsedObs[0].kilos);
                    const kilosRedondeados = Math.round(kilosRealesNum * 10000) / 10000;
                    if (!isNaN(kilosPrevios) && Math.abs(kilosPrevios - kilosRedondeados) > 0.0005 && parsedObs[0].kilos_calle_original === undefined) {
                        parsedObs[0].kilos_calle_original = kilosPrevios;
                    }
                    parsedObs[0].kilos = kilosRedondeados;
                    obsActualizadas = JSON.stringify(parsedObs);
                }
            } catch (_) {
                // Si observaciones no era JSON puro, no alterarlo
            }
        }

        // Actualizamos mantenimiento_movimientos
        const updateMov = await client.query(`
            UPDATE public.mantenimiento_movimientos
            SET articulo_numero = $1,
                cantidad = $3,
                observaciones = $4
            WHERE id = $2
            RETURNING id_orden_tratamiento
        `, [skuOficial, movimiento_id, cantidadNum, obsActualizadas]);

        const id_orden_tratamiento = updateMov.rows[0].id_orden_tratamiento;

        // 3. Propagación a la orden original (SKU + peso real validado en depósito)
        if (id_orden_tratamiento) {
            if (tieneKilosRealesValidos) {
                await client.query(`
                    UPDATE public.ordenes_tratamiento_detalles
                    SET articulo_numero = $1,
                        kilos = $3
                    WHERE id_orden_tratamiento = $2
                `, [skuOficial, id_orden_tratamiento, Math.round(kilosRealesNum * 10000) / 10000]);
            } else {
                await client.query(`
                    UPDATE public.ordenes_tratamiento_detalles
                    SET articulo_numero = $1
                    WHERE id_orden_tratamiento = $2
                `, [skuOficial, id_orden_tratamiento]);
            }

            await client.query(`
                UPDATE public.retiros_evidencias
                SET articulo_numero = $1,
                    id_mantenimiento_movimiento = COALESCE(id_mantenimiento_movimiento, $2)
                WHERE id_orden_tratamiento = $3
                  AND activo = true
            `, [skuOficial, movimiento_id, id_orden_tratamiento]);
        }

        await client.query('COMMIT');
        res.json({ success: true, message: 'Artículo oficial asignado exitosamente.' });
    } catch (e) {
        await client.query('ROLLBACK');
        console.error('❌ [MANTENIMIENTO] Error al vincular articulo oficial:', e);
        res.status(500).json({ error: e.message });
    } finally {
        client.release();
    }
};

/**
 * Desasignar Artículo Oficial (Retrotraer Calificación)
 * Permite desvincular el SKU asignado erróneamente para volver al estado [FALTA ARTÍCULO].
 */
const desasignarArticuloOficial = async (req, res) => {
    const client = await pool.connect();
    try {
        const { movimiento_id } = req.body;
        if (!movimiento_id) {
            return res.status(400).json({ success: false, error: 'ID de movimiento requerido.' });
        }

        await client.query('BEGIN');

        // 1. Obtener movimiento
        const resMov = await client.query('SELECT * FROM public.mantenimiento_movimientos WHERE id = $1 FOR UPDATE', [movimiento_id]);
        if (resMov.rows.length === 0) {
            throw new Error('Movimiento no encontrado.');
        }
        const mov = resMov.rows[0];

        // 2. Validar que no posea NC activa ni conciliación
        const checkNC = await client.query(`
            SELECT 1 FROM public.mantenimiento_movimientos
            WHERE tipo_movimiento = 'EMISION_NC'
              AND observaciones LIKE '%[MovID: ' || $1 || ']%'
              AND estado NOT IN ('ANULADO', 'REVERTIDO')
            LIMIT 1
        `, [movimiento_id]);
        if (checkNC.rows.length > 0) {
            throw new Error('No se puede desvincular el artículo porque ya posee una Nota de Crédito en trámite o emitida.');
        }

        // 3. Si tenía presupuesto vinculado, revertir Orden de Retiro (trazabilidad dual por id o cbte_nro)
        if (mov.id_presupuesto_origen) {
            const presRes = await client.query(`
                SELECT id FROM public.presupuestos 
                WHERE (
                    origen_numero_factura = $1::text
                    OR origen_numero_factura IN (
                        SELECT ff.cbte_nro::text FROM public.factura_facturas ff
                        WHERE ff.presupuesto_id = $2 AND ff.cbte_nro IS NOT NULL
                    )
                )
                  AND tipo_comprobante = 'Orden de Retiro' 
                  AND estado = 'Recibido'
                ORDER BY fecha DESC LIMIT 1
            `, [String(mov.id_presupuesto_origen), parseInt(mov.id_presupuesto_origen, 10) || 0]);

            if (presRes.rows.length > 0) {
                const idOrdenRetiro = presRes.rows[0].id;
                await client.query('DELETE FROM public.presupuestos_detalles WHERE id_presupuesto = $1', [idOrdenRetiro]);
                await client.query('DELETE FROM public.presupuestos WHERE id = $1', [idOrdenRetiro]);
            }
        }

        // 4. Restaurar cantidad en base a observaciones (bultos originales)
        let bultosOriginales = 1;
        try {
            const obs = typeof mov.observaciones === 'string' ? JSON.parse(mov.observaciones) : mov.observaciones;
            if (Array.isArray(obs) && obs.length > 0) {
                bultosOriginales = parseInt(obs[0].bultos) || 1;
            }
        } catch (e) {
            bultosOriginales = 1;
        }

        // 4.5. Revertir stock_mantenimiento en stock_real_consolidado si tenía artículo asignado
        if (mov.articulo_numero) {
            await client.query(`
                UPDATE public.stock_real_consolidado
                SET stock_mantenimiento = GREATEST(0, COALESCE(stock_mantenimiento, 0) - $1),
                    ultima_actualizacion = NOW()
                WHERE articulo_numero = $2 OR codigo_barras = $2
            `, [parseFloat(mov.cantidad) || 0, mov.articulo_numero]);
        }

        // 5. Resetear en mantenimiento_movimientos
        await client.query(`
            UPDATE public.mantenimiento_movimientos
            SET articulo_numero = NULL,
                cantidad = $1,
                id_presupuesto_origen = NULL
            WHERE id = $2
        `, [bultosOriginales, movimiento_id]);

        // 6. Resetear en ordenes_tratamiento_detalles
        if (mov.id_orden_tratamiento) {
            await client.query(`
                UPDATE public.ordenes_tratamiento_detalles
                SET articulo_numero = NULL
                WHERE id_orden_tratamiento = $1
            `, [mov.id_orden_tratamiento]);
        }

        await client.query('COMMIT');
        console.log(`✅ [MANTENIMIENTO] Artículo desvinculado para movimiento #${movimiento_id}. Retornado a [FALTA ARTÍCULO].`);
        res.json({ success: true, message: 'Artículo oficial desvinculado exitosamente. El ticket ha retornado al estado [FALTA ARTÍCULO].' });

    } catch (e) {
        await client.query('ROLLBACK');
        console.error('❌ [MANTENIMIENTO] Error al desasignar artículo oficial:', e);
        res.status(500).json({ success: false, error: e.message });
    } finally {
        client.release();
    }
};

/**
 * Obtener presupuestos entregados para vincular a un artículo
 */
const getPresupuestosEntregados = async (req, res) => {
    try {
        const { cliente_id, articulo_numero } = req.query;
        if (!cliente_id || !articulo_numero) {
            return res.status(400).json({ success: false, error: 'Faltan parámetros requeridos (cliente_id, articulo_numero).' });
        }

        const query = `
            SELECT
                p.id,
                p.fecha,
                p.id_presupuesto_ext AS numero,
                p.estado,
                p.origen_facturacion,
                COALESCE((SELECT SUM(pd_sum.cantidad * pd_sum.precio1) FROM public.presupuestos_detalles pd_sum WHERE pd_sum.id_presupuesto = p.id), 0) AS importe_total
            FROM public.presupuestos p
            JOIN public.presupuestos_detalles pd ON p.id = pd.id_presupuesto
            WHERE p.id_cliente::text = $1::text
              AND (
                  pd.articulo = $2
                  OR COALESCE((SELECT numero FROM public.articulos WHERE numero = pd.articulo OR codigo_barras = pd.articulo LIMIT 1), pd.articulo)
                     = COALESCE((SELECT numero FROM public.articulos WHERE numero = $2 OR codigo_barras = $2 LIMIT 1), $2)
              )
              AND p.estado IN ('Entregado', 'Entregados', 'Facturado')
            ORDER BY p.fecha DESC
        `;
        const result = await pool.query(query, [cliente_id, articulo_numero]);
        
        res.json({ success: true, presupuestos: result.rows });
    } catch (e) {
        console.error('❌ [MANTENIMIENTO] Error al buscar presupuestos entregados:', e);
        res.status(500).json({ success: false, error: e.message });
    }
};

/**
 * Vincular un presupuesto a un bulto
 */
const vincularPresupuesto = async (req, res) => {
    const client = await pool.connect();
    try {
        const { 
            movimiento_id, 
            id_presupuesto_origen, 
            precio_unitario, 
            descuento_aplicar, 
            comprobante_lomasoft,
            cliente_id,
            articulo_numero,
            cantidad
        } = req.body;
        
        if (!movimiento_id || !id_presupuesto_origen || !cliente_id) {
            throw new Error('Faltan parámetros requeridos (movimiento_id, id_presupuesto_origen, cliente_id).');
        }

        await client.query('BEGIN');

        // 1. Obtener el origen_facturacion del presupuesto origen
        const presRes = await client.query(`
            SELECT origen_facturacion, id_presupuesto_ext
            FROM public.presupuestos
            WHERE id = $1
        `, [id_presupuesto_origen]);
        
        const origen_facturacion = presRes.rows.length > 0 ? presRes.rows[0].origen_facturacion : 'PENDIENTE';
        const id_ext_origen = presRes.rows.length > 0 ? presRes.rows[0].id_presupuesto_ext : id_presupuesto_origen;

        // 2. Crear cabecera "Orden de Retiro" en presupuestos
        const presupuestoIdExt = `RET-MANT-${Date.now().toString(36)}`;
        const insertHeaderQuery = `
            INSERT INTO public.presupuestos 
            (id_presupuesto_ext, id_cliente, fecha, tipo_comprobante, estado, descuento, activo, hoja_nombre, origen_facturacion, origen_numero_factura, nota)
            VALUES ($1, $2, CURRENT_TIMESTAMP, 'Orden de Retiro', 'Recibido', $3, true, 'Presupuestos', $4, $5, 'Generado automáticamente desde Mantenimiento')
            RETURNING id, id_presupuesto_ext
        `;
        
        // Se divide por 100 para corregir el bug aritmético (ej. "5" -> 0.05) y se blinda con Math.abs
        const descuentoDecimal = Math.abs(parseFloat(descuento_aplicar) || 0) / 100;
        
        const headerResult = await client.query(insertHeaderQuery, [
            presupuestoIdExt,
            cliente_id,
            descuentoDecimal,
            origen_facturacion,
            id_presupuesto_origen
        ]);
        
        const nuevoPresupuesto = headerResult.rows[0];

        // 3. Crear detalle para la Orden de Retiro
        // Aislamiento absoluto exigido (Ticket 15)
        const cantidadAbs = Math.abs(parseFloat(cantidad) || 0);
        const precioUnitarioAbs = Math.abs(parseFloat(precio_unitario) || 0); // Viene Neto desde UI
        
        // Fórmula determinista exigida: (Precio) * (Cantidad) * (1 - Descuento decimal)
        const valorTotalAbsolutoNeto = Math.abs(cantidadAbs * precioUnitarioAbs * (1 - descuentoDecimal));
        
        // Obtener la alícuota de IVA real del artículo desde la base de datos
        const ivaQuery = `
            SELECT COALESCE(pa.iva, 21.00) as iva
            FROM public.articulos a
            LEFT JOIN public.precios_articulos pa ON pa.articulo = a.numero
            WHERE a.numero = $1 OR a.codigo_barras = $1
            LIMIT 1
        `;
        const ivaRes = await client.query(ivaQuery, [articulo_numero]);
        const alicuotaPorcentaje = ivaRes.rows.length > 0 ? parseFloat(ivaRes.rows[0].iva) : 21.00;
        const ivaDecimal = alicuotaPorcentaje / 100;
        const ivaMultiplicador = 1 + ivaDecimal;
        
        const precioUnitarioBruto = Math.abs(precioUnitarioAbs * ivaMultiplicador);
        const valorTotalAbsolutoBruto = Math.abs(valorTotalAbsolutoNeto * ivaMultiplicador);

        const insertDetalleQuery = `
            INSERT INTO public.presupuestos_detalles
            (id_presupuesto, id_presupuesto_ext, articulo, cantidad, valor1, precio1, iva1, camp1, camp2, camp3, camp4, camp5, fecha_actualizacion)
            VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $8, $9, $10, 0, CURRENT_TIMESTAMP)
        `;
        
        await client.query(insertDetalleQuery, [
            nuevoPresupuesto.id,
            nuevoPresupuesto.id_presupuesto_ext,
            articulo_numero,
            cantidadAbs,
            precioUnitarioAbs,       // valor1 (Neto)
            precioUnitarioBruto,     // precio1 (Bruto)
            precioUnitarioAbs,       // camp1 (Precio base)
            ivaDecimal,              // camp2 (Tasa IVA real, e.g. 0.105)
            valorTotalAbsolutoNeto,  // camp3 (Total Neto)
            valorTotalAbsolutoBruto  // camp4 (Total Bruto)
        ]);

        // 4. Actualizamos mantenimiento_movimientos
        await client.query(`
            UPDATE public.mantenimiento_movimientos
            SET id_presupuesto_origen = $1
            WHERE id = $2
        `, [id_presupuesto_origen, movimiento_id]);

        await client.query('COMMIT');
        res.json({ success: true, origen_facturacion, id_nuevo_presupuesto: nuevoPresupuesto.id, message: 'Presupuesto vinculado y Orden de Retiro generada exitosamente.' });
    } catch (e) {
        await client.query('ROLLBACK');
        console.error('❌ [MANTENIMIENTO] Error al vincular presupuesto:', e);
        res.status(500).json({ success: false, error: e.message });
    } finally {
        client.release();
    }
};

/**
 * Desvincular Presupuesto (Revertir Orden de Retiro)
 */
const desvincularPresupuesto = async (req, res) => {
    const client = await pool.connect();
    try {
        const { movimiento_id } = req.body;
        if (!movimiento_id) throw new Error('Se requiere el ID del movimiento.');

        await client.query('BEGIN');

        // 1. Obtener el movimiento y su presupuesto de origen
        const movRes = await client.query('SELECT id_presupuesto_origen FROM public.mantenimiento_movimientos WHERE id = $1', [movimiento_id]);
        if (movRes.rows.length === 0) throw new Error('Movimiento no encontrado.');
        
        const id_presupuesto_origen = movRes.rows[0].id_presupuesto_origen;
        if (!id_presupuesto_origen) throw new Error('El movimiento no posee un presupuesto vinculado.');

        // 2. Buscar y eliminar la "Orden de Retiro" generada (trazabilidad dual por id o cbte_nro)
        const presRes = await client.query(`
            SELECT id FROM public.presupuestos 
            WHERE (
                origen_numero_factura = $1::text
                OR origen_numero_factura IN (
                    SELECT ff.cbte_nro::text FROM public.factura_facturas ff
                    WHERE ff.presupuesto_id = $2 AND ff.cbte_nro IS NOT NULL
                )
            )
            AND tipo_comprobante = 'Orden de Retiro' 
            AND estado = 'Recibido'
            ORDER BY fecha DESC LIMIT 1
        `, [String(id_presupuesto_origen), parseInt(id_presupuesto_origen, 10) || 0]);

        if (presRes.rows.length > 0) {
            const idOrdenRetiro = presRes.rows[0].id;
            // Eliminar detalles
            await client.query('DELETE FROM public.presupuestos_detalles WHERE id_presupuesto = $1', [idOrdenRetiro]);
            // Eliminar cabecera
            await client.query('DELETE FROM public.presupuestos WHERE id = $1', [idOrdenRetiro]);
        }

        // 3. Desvincular en mantenimiento_movimientos
        await client.query(`
            UPDATE public.mantenimiento_movimientos
            SET id_presupuesto_origen = NULL
            WHERE id = $1
        `, [movimiento_id]);

        await client.query('COMMIT');
        res.json({ success: true, message: 'La vinculación ha sido revertida y la Orden de Retiro fue eliminada.' });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ [MANTENIMIENTO] Error al desvincular presupuesto:', error);
        res.status(500).json({ success: false, error: error.message });
    } finally {
        client.release();
    }
};

/**
 * Salto Relacional para Mantenimiento: Busca la Orden de Retiro generada a partir de una Venta Original
 * @param {object} req 
 * @param {object} res 
 */
const buscarOrdenRetiro = async (req, res) => {
    try {
        const { idFactura, articulo } = req.params;
        const idFactStr = String(idFactura).replace(/^ADMIN-/i, '').trim();
        const isNumericFact = /^\d+$/.test(idFactStr);

        // [TICKET 028] Bugfix: Si el idFactura YA ES una Orden de Retiro / Administrativa NC, devolverlo directamente
        if (isNumericFact) {
            const checkSelf = await pool.query(`
                SELECT id as id_orden_retiro
                FROM public.presupuestos
                WHERE id = $1 AND (tipo_comprobante = 'Orden de Retiro' OR estado IN ('Orden de Retiro', 'Administrativa NC'))
                LIMIT 1
            `, [parseInt(idFactStr, 10)]);

            if (checkSelf.rows.length > 0) {
                return res.json({ success: true, id_orden_retiro: checkSelf.rows[0].id_orden_retiro });
            }
        }

        const result = await pool.query(`
            SELECT p.id as id_orden_retiro
            FROM public.presupuestos p
            JOIN public.presupuestos_detalles pd ON pd.id_presupuesto = p.id
            WHERE (
                p.origen_numero_factura = $1::text
                OR (
                    $1::text ~ '^[0-9]+$'
                    AND p.origen_numero_factura IN (
                        SELECT ff.cbte_nro::text
                        FROM public.factura_facturas ff
                        WHERE (ff.presupuesto_id = $1::int OR ff.id = $1::int)
                          AND ff.cbte_nro IS NOT NULL
                    )
                )
            )
              AND (p.tipo_comprobante = 'Orden de Retiro' OR p.estado IN ('Orden de Retiro', 'Administrativa NC'))
              AND (
                  pd.articulo = $2
                  OR COALESCE((SELECT numero FROM public.articulos WHERE numero = pd.articulo OR codigo_barras = pd.articulo LIMIT 1), pd.articulo)
                     = COALESCE((SELECT numero FROM public.articulos WHERE numero = $2 OR codigo_barras = $2 LIMIT 1), $2)
              )
            ORDER BY p.id DESC
            LIMIT 1
        `, [idFactStr, articulo]);

        if (result.rows.length > 0) {
            return res.json({ success: true, id_orden_retiro: result.rows[0].id_orden_retiro });
        }

        // Fallback: buscar solo por ID/cbte_nro sin restringir el artículo si no coincide
        const fallback = await pool.query(`
            SELECT id as id_orden_retiro
            FROM public.presupuestos
            WHERE (
                origen_numero_factura = $1::text
                OR (
                    $1::text ~ '^[0-9]+$'
                    AND origen_numero_factura IN (
                        SELECT ff.cbte_nro::text
                        FROM public.factura_facturas ff
                        WHERE (ff.presupuesto_id = $1::int OR ff.id = $1::int)
                          AND ff.cbte_nro IS NOT NULL
                    )
                )
            )
              AND (tipo_comprobante = 'Orden de Retiro' OR estado IN ('Orden de Retiro', 'Administrativa NC'))
            ORDER BY id DESC
            LIMIT 1
        `, [idFactStr]);

        if (fallback.rows.length > 0) {
            return res.json({ success: true, id_orden_retiro: fallback.rows[0].id_orden_retiro });
        }

        return res.json({ success: false, message: 'No se encontró Orden de Retiro asociada a la factura original.' });

    } catch (error) {
        console.error('❌ [MANTENIMIENTO] Error al buscar Orden de Retiro:', error.message);
        return res.status(500).json({ success: false, error: error.message });
    }
};

/**
 * Transformar un artículo consumiendo un ingrediente
 * 1. Da de baja el ingrediente de su tabla de stock_actual
 * 2. Cierra (Finaliza) el lote del artículo original en mantenimiento (restando su stock_mantenimiento).
 * 3. Crea un nuevo lote (movimiento PENDIENTE) con el artículo destino y cantidad resultante en mantenimiento, arrastrando el origen del cliente.
 */
async function transformarConIngrediente(req, res) {
    const client = await pool.connect();
    try {
        const {
            movimiento_id,
            articulo_origen,
            cantidad_origen,
            ingrediente_id,
            cantidad_ingrediente,
            articulo_destino,
            cantidad_destino
        } = req.body;
        
        const usuario = req.user ? req.user.username : 'SISTEMA';

        if (!movimiento_id || !ingrediente_id || !cantidad_ingrediente || !articulo_destino || !cantidad_destino) {
            throw new Error('Faltan parámetros obligatorios para la transformación.');
        }

        console.log(`🧪 [MANTENIMIENTO] Transformación Inicada. Mov: ${movimiento_id}, Origen: ${articulo_origen}, Ingrediente: ${ingrediente_id} (${cantidad_ingrediente}kg), Destino: ${articulo_destino} (${cantidad_destino}u)`);

        await client.query('BEGIN');

        // 0. Obtener info del movimiento original (Para heredar presupuesto origen si existe)
        const resOld = await client.query(`SELECT id_presupuesto_origen FROM public.mantenimiento_movimientos WHERE id = $1`, [movimiento_id]);
        const idPresupuestoOrigen = resOld.rows.length > 0 ? resOld.rows[0].id_presupuesto_origen : null;

        // 1. Deducir Ingrediente (USANDO ARQUITECTURA OFICIAL DE MOVIMIENTOS)
        const resIngName = await client.query(`SELECT nombre FROM ingredientes WHERE id = $1`, [ingrediente_id]);
        if (resIngName.rowCount === 0) {
            throw new Error(`No se encontró el ingrediente ID ${ingrediente_id}`);
        }
        const ingredienteNombre = resIngName.rows[0].nombre;

        const { registrarMovimientoIngrediente } = require('./ingredientesMovimientos');
        const movimientoEgreso = {
            ingrediente_id: ingrediente_id,
            kilos: -cantidad_ingrediente, // Negativo para descontar
            tipo: 'egreso',
            carro_id: null,
            observaciones: `Transformación en Mantenimiento hacia Art. ${articulo_destino}`
        };
        await registrarMovimientoIngrediente(movimientoEgreso, client);

        // 2. Dar de baja stock del Artículo Origen en Mantenimiento
        if (articulo_origen && articulo_origen !== 'null') {
            const updateOrigen = `
                UPDATE public.stock_real_consolidado
                SET 
                    stock_mantenimiento = GREATEST(0, stock_mantenimiento - $1),
                    ultima_actualizacion = NOW()
                WHERE articulo_numero = $2
            `;
            await client.query(updateOrigen, [cantidad_origen, articulo_origen]);
        }

        // 3. Finalizar Movimiento de Origen (Higiene)
        const obsCierre = `Transformado con ${ingredienteNombre} (${cantidad_ingrediente}kg) hacia Art. ${articulo_destino} (${cantidad_destino}u)`;
        await cleanUpMaintenanceRecord(client, movimiento_id, obsCierre);

        // 4. Ingresar Nuevo Artículo (Destino) en Mantenimiento
        // 4.a Actualizar stock_real_consolidado destino
        const resStockDest = await client.query(`SELECT 1 FROM public.stock_real_consolidado WHERE articulo_numero = $1`, [articulo_destino]);
        if (resStockDest.rowCount > 0) {
            const updateDestino = `
                UPDATE public.stock_real_consolidado
                SET 
                    stock_mantenimiento = COALESCE(stock_mantenimiento, 0) + $1,
                    ultima_actualizacion = NOW()
                WHERE articulo_numero = $2
            `;
            await client.query(updateDestino, [cantidad_destino, articulo_destino]);
        } else {
            const insertDestino = `
                INSERT INTO public.stock_real_consolidado (articulo_numero, stock_consolidado, stock_ajustes, stock_mantenimiento, ultima_actualizacion)
                VALUES ($1, 0, 0, $2, NOW())
            `;
            await client.query(insertDestino, [articulo_destino, cantidad_destino]);
        }

        // 4.b Crear el movimiento PENDIENTE heredando el presupuesto de origen si existe
        const insertMovDestino = `
            INSERT INTO public.mantenimiento_movimientos (
                articulo_numero, cantidad, usuario, tipo_movimiento, observaciones, fecha_movimiento, estado, id_presupuesto_origen
            ) VALUES (
                $1, $2, $3, 'INGRESO', $4, NOW(), 'PENDIENTE', $5
            )
        `;
        const obsNuevo = `Alta por Transformación. Proviene de Movimiento #${movimiento_id} + Ingrediente ${ingredienteNombre} (${cantidad_ingrediente}kg).`;
        await client.query(insertMovDestino, [articulo_destino, cantidad_destino, usuario, obsNuevo, idPresupuestoOrigen]);

        await client.query('COMMIT');
        console.log(`✅ [MANTENIMIENTO] Transformación Completada exitosamente.`);

        res.json({ success: true, message: 'Transformación realizada correctamente.' });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ [MANTENIMIENTO] Error en transformación:', error.message);
        res.status(500).json({ success: false, error: error.message });
    } finally {
        client.release();
    }
}

/**
 * Buscar clientes para el autocompletado en modales
 */
async function buscarClientesModal(req, res) {
    try {
        const { q } = req.query;
        if (!q || q.length < 1) {
            return res.json({ success: true, clientes: [] });
        }
        const query = `
            SELECT cliente_id, nombre, apellido, otros
            FROM public.clientes
            WHERE cliente_id::text ILIKE $1
               OR nombre ILIKE $1
               OR apellido ILIKE $1
               OR otros ILIKE $1
            ORDER BY cliente_id::int ASC
            LIMIT 10
        `;
        const result = await pool.query(query, [`%${q}%`]);
        res.json({ success: true, clientes: result.rows });
    } catch (error) {
        console.error('❌ Error buscando clientes para modal:', error);
        res.status(500).json({ success: false, error: error.message });
    }
}

/**
 * Obtener rutas y presupuestos recientes de un cliente
 * Para la selección de origen en el retiro retroactivo
 */
async function obtenerRutasRecientesCliente(req, res) {
    try {
        const { cliente_id } = req.query;
        if (!cliente_id) {
            return res.status(400).json({ success: false, error: 'cliente_id es requerido' });
        }

        const query = `
            SELECT DISTINCT
                r.id AS id_ruta,
                r.nombre_ruta,
                r.fecha_salida,
                r.estado AS estado_ruta,
                p.id AS presupuesto_id,
                p.fecha AS fecha_pedido
            FROM public.rutas r
            JOIN public.presupuestos p ON p.id_ruta = r.id
            WHERE p.id_cliente::text = $1
            ORDER BY r.fecha_salida DESC, r.id DESC
            LIMIT 15
        `;
        const result = await pool.query(query, [String(cliente_id)]);
        res.json({ success: true, pedidos: result.rows });
    } catch (error) {
        console.error('❌ Error obteniendo rutas recientes del cliente:', error);
        res.status(500).json({ success: false, error: error.message });
    }
}

/**
 * Registrar Retiro Retroactivo ("Con el diario del lunes")
 * Genera un nuevo ticket de retiro RT-XX y registra su movimiento físico en Cuarentena
 */
async function registrarRetiroRetroactivo(req, res) {
    const client = await pool.connect();
    try {
        const { cliente_id, id_presupuesto_origen, id_ruta, articulo_numero, cantidad, kilos, motivo } = req.body;
        const usuario = req.user ? req.user.username : 'SISTEMA';

        if (!cliente_id) {
            return res.status(400).json({ success: false, error: 'Debe seleccionar un cliente.' });
        }
        if (!articulo_numero) {
            return res.status(400).json({ success: false, error: 'Debe seleccionar un artículo maestro.' });
        }
        const qty = parseFloat(cantidad || 0);
        if (qty <= 0) {
            return res.status(400).json({ success: false, error: 'La cantidad debe ser mayor a 0.' });
        }

        await client.query('BEGIN');

        // 1. Resolver código y nombre del artículo
        let articuloReal = articulo_numero;
        let nombreArticulo = articulo_numero;
        const resArt = await client.query('SELECT numero, codigo_barras, nombre FROM public.articulos WHERE numero = $1 OR codigo_barras = $1 LIMIT 1', [articulo_numero]);
        if (resArt.rows.length > 0) {
            articuloReal = resArt.rows[0].numero;
            nombreArticulo = resArt.rows[0].nombre || articulo_numero;
        }

        // 2. Crear Ticket digital RT-XX en public.ordenes_tratamiento
        const crypto = require('crypto');
        const hash = crypto.createHash('sha256').update(Date.now().toString() + Math.random().toString()).digest('hex');

        const insertOt = `
            INSERT INTO public.ordenes_tratamiento
            (id_cliente, id_ruta, estado_logistico, estado_tratamiento, responsable_nombre, fecha_creacion, codigo_qr_hash, chofer_nombre)
            VALUES ($1, $2, 'INGRESADO_LOCAL', 'RETIRO_PENDIENTE', $3, NOW(), $4, $5)
            RETURNING id
        `;
        const resOt = await client.query(insertOt, [
            cliente_id,
            id_ruta ? parseInt(id_ruta) : null,
            usuario,
            hash,
            usuario
        ]);
        const otId = resOt.rows[0].id;
        const ticketRT = `RT-${otId}`;

        // 3. Insertar Movimiento Físico en mantenimiento_movimientos
        const jsonObs = JSON.stringify([{
            desc: nombreArticulo,
            kilos: parseFloat(kilos || 0) || qty,
            bultos: 1,
            motivo: motivo || 'Devolución retroactiva de reparto'
        }]);

        const insertMov = `
            INSERT INTO public.mantenimiento_movimientos
            (id_presupuesto_origen, articulo_numero, cantidad, usuario, tipo_movimiento, id_orden_tratamiento, estado, observaciones, fecha_movimiento)
            VALUES ($1, $2, $3, $4, 'RETIRO_TRATAMIENTO', $5, 'PENDIENTE', $6, NOW())
            RETURNING id
        `;
        const resMov = await client.query(insertMov, [
            id_presupuesto_origen ? parseInt(id_presupuesto_origen) : null,
            articuloReal,
            qty,
            usuario,
            otId,
            jsonObs
        ]);

        await client.query('COMMIT');

        console.log(`✅ [RETIRO_RETROACTIVO] Ticket ${ticketRT} registrado exitosamente para cliente #${cliente_id}.`);
        res.json({
            success: true,
            ticket_rt: ticketRT,
            id_movimiento: resMov.rows[0].id,
            message: `Ticket ${ticketRT} registrado e ingresado a Cuarentena exitosamente.`
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Error registrando retiro retroactivo:', error);
        res.status(500).json({ success: false, error: error.message });
    } finally {
        client.release();
    }
}

/**
 * Generar datos completos de trazabilidad de ítems seleccionados para reporte PDF/Impresión de Depósito
 */
async function generarReporteTrazabilidadDatos(req, res) {
    try {
        const { ids } = req.query;
        if (!ids) {
            return res.status(400).json({ success: false, error: 'Debe especificar al menos un id de movimiento' });
        }

        const idsArray = ids.split(',').map(id => parseInt(id.trim())).filter(id => !isNaN(id));
        if (idsArray.length === 0) {
            return res.status(400).json({ success: false, error: 'IDs inválidos' });
        }

        const query = `
            SELECT DISTINCT ON (sc.id)
                sc.id AS id_movimiento,
                sc.articulo_numero,
                sc.cantidad,
                sc.usuario,
                COALESCE(u.nombre_completo, u.usuario, sc.usuario, 'Operador Depósito') AS operador_nombre,
                sc.tipo_movimiento,
                sc.estado,
                sc.id_presupuesto_origen,
                sc.observaciones,
                sc.fecha_movimiento,
                sc.id_orden_tratamiento,
                COALESCE(ba.articulo_id, a.numero, sc.articulo_numero) AS articulo_sku,
                COALESCE(ba.descripcion_generada, ba.descripcion, a.nombre, src.descripcion, 'Sin asignar') AS articulo_nombre,
                COALESCE(a.codigo_barras, src.codigo_barras) AS codigo_barras,
                COALESCE(NULLIF(ba.kilos_unidad, 0), NULLIF(src.kilos_unidad, 0), 1.0)::numeric AS kilos_unidad,
                (sc.cantidad * COALESCE(NULLIF(ba.kilos_unidad, 0), NULLIF(src.kilos_unidad, 0), 1.0)::numeric)::numeric AS total_kilos,
                c.cliente_id,
                c.nombre AS cliente_nombre,
                c.apellido AS cliente_apellido,
                c.otros AS cliente_otros,
                ot.id AS ot_id,
                ot.id_ruta,
                ot.chofer_nombre,
                ot.responsable_nombre,
                ot.responsable_apellido,
                ot.fecha_validacion_chofer,
                ot.fecha_ingreso_mantenimiento,
                r.nombre_ruta,
                r.fecha_salida AS fecha_ruta,
                otd.motivo AS otd_motivo,
                otd.descripcion_externa AS otd_desc,
                nc_estado.fact_estado,
                nc_estado.fact_cae,
                nc_estado.cbte_nro,
                nc_estado.pto_vta
            FROM public.mantenimiento_movimientos sc
            LEFT JOIN public.articulos a ON (sc.articulo_numero = a.numero OR sc.articulo_numero = a.codigo_barras)
            LEFT JOIN public.bunker_articulos ba ON (
                LOWER(ba.articulo_id) = LOWER(sc.articulo_numero) 
                OR (a.numero IS NOT NULL AND LOWER(ba.articulo_id) = LOWER(a.numero))
                OR (a.codigo_barras IS NOT NULL AND LOWER(ba.articulo_id) = LOWER(a.codigo_barras))
            )
            LEFT JOIN public.stock_real_consolidado src ON (
                LOWER(src.articulo_numero) = LOWER(sc.articulo_numero) 
                OR (a.numero IS NOT NULL AND LOWER(src.articulo_numero) = LOWER(a.numero))
                OR (src.codigo_barras IS NOT NULL AND LOWER(src.codigo_barras) = LOWER(sc.articulo_numero))
            )
            LEFT JOIN public.usuarios u ON (u.id::text = sc.usuario OR LOWER(u.usuario) = LOWER(sc.usuario) OR LOWER(u.nombre_completo) = LOWER(sc.usuario))
            LEFT JOIN public.ordenes_tratamiento ot ON sc.id_orden_tratamiento = ot.id
            LEFT JOIN public.ordenes_tratamiento_detalles otd ON ot.id = otd.id_orden_tratamiento
            LEFT JOIN public.clientes c ON (ot.id_cliente::text = c.cliente_id::text)
            LEFT JOIN public.rutas r ON (ot.id_ruta = r.id)
            LEFT JOIN LATERAL (
                SELECT 
                    ff.estado AS fact_estado,
                    ff.cae AS fact_cae,
                    ff.cbte_nro,
                    ff.pto_vta
                FROM public.mantenimiento_movimientos mm_nc
                JOIN public.factura_facturas ff ON ff.id = (SUBSTRING(mm_nc.observaciones FROM '\\[NC Generada ID: (\\d+)\\]'))::int
                WHERE mm_nc.tipo_movimiento = 'EMISION_NC'
                  AND mm_nc.estado IS DISTINCT FROM 'ANULADO'
                  AND (
                      (mm_nc.observaciones LIKE '%[MovID: ' || sc.id || ']%')
                      OR
                      (sc.id_presupuesto_origen IS NOT NULL AND mm_nc.id_presupuesto_origen = sc.id_presupuesto_origen AND mm_nc.id > sc.id)
                  )
                ORDER BY ff.id DESC
                LIMIT 1
            ) nc_estado ON true
            WHERE sc.id = ANY($1)
            ORDER BY sc.id DESC
        `;

        let logoBase64 = '';
        try {
            const fs = require('fs');
            const path = require('path');
            const logoPath = path.join(__dirname, '../../facturacion/img/logo_LAMDA_grande.png');
            if (fs.existsSync(logoPath)) {
                const buf = fs.readFileSync(logoPath);
                logoBase64 = `data:image/png;base64,${buf.toString('base64')}`;
            }
        } catch (e) {
            console.error('Error leyendo logo:', e);
        }

        const result = await pool.query(query, [idsArray]);
        res.json({ success: true, items: result.rows, logo_base64: logoBase64 });

    } catch (error) {
        console.error('❌ Error generando datos de reporte de trazabilidad:', error);
        res.status(500).json({ success: false, error: error.message });
    }
}

/**
 * Corregir Datos de Recepción Física de un Ticket RT (Bultos, Kilos, Motivo, Descripción)
 * Permite al operario de depósito rectificar errores de carga del chofer o cliente.
 */
async function corregirRecepcionRT(req, res) {
    const client = await pool.connect();
    try {
        const { movimiento_id, bultos, kilos, descripcion, motivo } = req.body;
        if (!movimiento_id) {
            return res.status(400).json({ success: false, error: 'ID de movimiento requerido.' });
        }

        const bultosVal = parseInt(bultos);
        const kilosVal = parseFloat(kilos);

        if (isNaN(bultosVal) || bultosVal <= 0) {
            return res.status(400).json({ success: false, error: 'La cantidad de bultos debe ser un número entero mayor a 0.' });
        }
        if (isNaN(kilosVal) || kilosVal <= 0) {
            return res.status(400).json({ success: false, error: 'Los kilos deben ser un valor numérico mayor a 0.' });
        }

        await client.query('BEGIN');

        // 1. Obtener movimiento
        const resMov = await client.query('SELECT * FROM public.mantenimiento_movimientos WHERE id = $1 FOR UPDATE', [movimiento_id]);
        if (resMov.rows.length === 0) {
            throw new Error('Movimiento no encontrado.');
        }
        const mov = resMov.rows[0];

        // 2. Parsear observaciones existentes
        let obsArr = [];
        try {
            obsArr = typeof mov.observaciones === 'string' ? JSON.parse(mov.observaciones) : mov.observaciones;
            if (!Array.isArray(obsArr)) obsArr = [];
        } catch (e) {
            obsArr = [];
        }

        const descFinal = descripcion || (obsArr[0]?.desc || 'Mercadería');
        const motivoFinal = motivo || (obsArr[0]?.motivo || 'Devolución / Tratamiento');

        const newObsArr = [{
            desc: descFinal,
            kilos: kilosVal,
            bultos: bultosVal,
            motivo: motivoFinal,
            chofer: obsArr[0]?.chofer || null,
            responsable: obsArr[0]?.responsable || null
        }];

        // 3. Actualizar movimiento
        await client.query(`
            UPDATE public.mantenimiento_movimientos
            SET observaciones = $1
            WHERE id = $2
        `, [JSON.stringify(newObsArr), movimiento_id]);

        // 4. Si tiene id_orden_tratamiento, actualizar ordenes_tratamiento_detalles
        if (mov.id_orden_tratamiento) {
            await client.query(`
                UPDATE public.ordenes_tratamiento_detalles
                SET bultos = $1, kilos = $2, descripcion_externa = $3, motivo = $4
                WHERE id_orden_tratamiento = $5
            `, [bultosVal, kilosVal, descFinal, motivoFinal, mov.id_orden_tratamiento]);
        }

        await client.query('COMMIT');
        console.log(`✅ [MANTENIMIENTO] Datos de recepción corregidos para movimiento #${movimiento_id} (RT-${mov.id_orden_tratamiento || 'S/N'}).`);
        res.json({ success: true, message: 'Datos de recepción física corregidos exitosamente.' });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Error corregirRecepcionRT:', error);
        res.status(500).json({ success: false, error: error.message });
    } finally {
        client.release();
    }
}

module.exports = {
    getStockMantenimiento,
    diagnosticoVigiaAuditor,
    confirmarConciliacion,
    getHistorialMantenimiento,
    liberarStock,
    descartarStock,
    getMotivosDescarte,
    getRegistroDescartes,
    transferirAIngredientes,
    revertirMovimiento,
    obtenerOpcionesLoteMantenimiento,
    reclasificarLiberacionExistente,
    imprimirEtiquetaLiberacion,
    deshacerConciliacion,
    trazarFacturaOriginal,
    emitirNotaCreditoBorrador,
    getRetirosLocal,
    getRetirosRuta,
    recibirRetiroLocal,
    revertirIngresoLocal,
    trasladoVentas,
    trasladoIngredientes,
    anularTraslado,
    anularTrasladoAgrupado,
    retornarIngrediente,
    iniciarTratamiento,
    anularTratamiento,
    getTratamientosActivos,
    sellarTratamiento,
    abrirTratamiento,
    finalizarTratamiento,
    limpiarRegistroAdministrativo,
    retornoALogistica,
    imprimirComprobanteArribo,
    asignarArticuloOficial,
    getPresupuestosEntregados,
    vincularPresupuesto,
    desvincularPresupuesto,
    buscarOrdenRetiro,
    buscarClientesModal,
    obtenerRutasRecientesCliente,
    registrarRetiroRetroactivo,
    generarReporteTrazabilidadDatos,
    transformarConIngrediente,
    corregirRecepcionRT,
    desasignarArticuloOficial,
    middlewareUploadEvidenciaMant: multer({
        storage: multer.diskStorage({
            destination: (_req, _file, cb) => cb(null, os.tmpdir()),
            filename: (_req, file, cb) => {
                const rawExt = path.extname(String(file.originalname || '')).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10) || '.bin';
                cb(null, `lamda_mant_ev_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${rawExt}`);
            }
        }),
        limits: { fileSize: MAX_VIDEO_UPLOAD_BYTES, files: 1 }
    }).single('archivo'),
    listarEvidenciasRetiroMant: async (req, res) => {
        try {
            const ordenId = parseInt(req.params.ordenId, 10);
            if (!Number.isInteger(ordenId) || ordenId <= 0) {
                return res.status(400).json({ success: false, error: 'ID de orden inválido.' });
            }
            const ord = await pool.query('SELECT id, codigo_qr_hash FROM public.ordenes_tratamiento WHERE id = $1 LIMIT 1', [ordenId]);
            const hash = ord.rows[0]?.codigo_qr_hash || '';
            const items = await listarEvidencias(pool, { idOrden: ordenId, codigoQrHash: hash });
            return res.json({ success: true, items });
        } catch (err) {
            return res.status(500).json({ success: false, error: err.message });
        }
    },
    subirEvidenciaRetiroMant: async (req, res) => {
        try {
            const ordenId = parseInt(req.params.ordenId, 10);
            if (!Number.isInteger(ordenId) || ordenId <= 0) {
                if (req.file?.path && fs.existsSync(req.file.path)) fs.promises.unlink(req.file.path).catch(() => {});
                return res.status(400).json({ success: false, error: 'ID de orden inválido.' });
            }
            if (!req.file || !req.file.path) {
                return res.status(400).json({ success: false, error: 'No se recibió archivo en el campo "archivo".' });
            }
            const ordRes = await pool.query(
                `SELECT o.id, o.codigo_qr_hash, d.articulo_numero, d.articulo_numero_sugerido, d.codigo_articulo_informado, d.numero_lote_informado, d.motivo,
                        (SELECT mm.id FROM public.mantenimiento_movimientos mm WHERE mm.id_orden_tratamiento = o.id ORDER BY mm.id DESC LIMIT 1) AS mov_id
                 FROM public.ordenes_tratamiento o
                 LEFT JOIN public.ordenes_tratamiento_detalles d ON d.id_orden_tratamiento = o.id
                 WHERE o.id = $1
                 ORDER BY d.id DESC
                 LIMIT 1`,
                [ordenId]
            );
            if (ordRes.rowCount === 0) {
                if (fs.existsSync(req.file.path)) fs.promises.unlink(req.file.path).catch(() => {});
                return res.status(404).json({ success: false, error: 'Orden de retiro no encontrada.' });
            }
            const ord = ordRes.rows[0];
            const mime = String(req.file.mimetype || '').toLowerCase();
            const ext = path.extname(String(req.file.originalname || '')).toLowerCase();
            const isImg = mime.startsWith('image/') || ['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif'].includes(ext);
            const isVid = mime.startsWith('video/') || ['.mp4', '.mov', '.webm', '.m4v', '.3gp', '.mkv'].includes(ext);
            if (!isImg && !isVid) {
                if (fs.existsSync(req.file.path)) fs.promises.unlink(req.file.path).catch(() => {});
                return res.status(400).json({ success: false, error: 'Formato no soportado.' });
            }
            const payload = {
                idOrden: ord.id,
                codigoQrHash: ord.codigo_qr_hash || `ord_${ord.id}`,
                idMantenimientoMovimiento: ord.mov_id || null,
                categoria: req.body?.categoria || 'planta_mantenimiento',
                origenCarga: 'MANTENIMIENTO',
                articuloNumero: ord.articulo_numero || ord.articulo_numero_sugerido || ord.codigo_articulo_informado || null,
                numeroLote: ord.numero_lote_informado || null,
                motivoTecnico: ord.motivo || null
            };
            const evidencia = isImg
                ? await agregarFotoEvidencia(pool, { ...payload, filePath: req.file.path })
                : await agregarVideoEvidencia(pool, { ...payload, tempFilePath: req.file.path });
            return res.status(201).json({ success: true, evidencia });
        } catch (err) {
            if (req.file?.path && fs.existsSync(req.file.path)) fs.promises.unlink(req.file.path).catch(() => {});
            return res.status(err.statusCode || 500).json({ success: false, error: err.message });
        }
    },
    actualizarEvidenciaMant: async (req, res) => {
        try {
            const updated = await actualizarEvidencia(pool, req.params.uid, {
                apto_proveedor: req.body?.apto_proveedor,
                categoria: req.body?.categoria
            });
            return res.json({ success: true, evidencia: updated });
        } catch (err) {
            return res.status(err.statusCode || 500).json({ success: false, error: err.message });
        }
    },
    eliminarEvidenciaMant: async (req, res) => {
        try {
            const del = await eliminarEvidencia(pool, req.params.uid);
            return res.json({ success: true, ...del });
        } catch (err) {
            return res.status(err.statusCode || 500).json({ success: false, error: err.message });
        }
    },
    verArchivoEvidenciaMant: async (req, res) => {
        try {
            const ev = await obtenerEvidenciaPorUid(pool, req.params.uid);
            if (!ev) return res.status(404).json({ success: false, error: 'Evidencia no encontrada.' });
            return servirArchivoConRange(req, res, resolverRutaAbsolutaSegura(ev.ruta_relativa), ev.mime_type || 'application/octet-stream');
        } catch (err) {
            return res.status(err.statusCode || 500).json({ success: false, error: err.message });
        }
    },
    verPosterEvidenciaMant: async (req, res) => {
        try {
            const ev = await obtenerEvidenciaPorUid(pool, req.params.uid);
            if (!ev || !ev.poster_ruta_relativa) return res.status(404).json({ success: false, error: 'Poster no encontrado.' });
            return servirArchivoConRange(req, res, resolverRutaAbsolutaSegura(ev.poster_ruta_relativa), 'image/webp');
        } catch (err) {
            return res.status(err.statusCode || 500).json({ success: false, error: err.message });
        }
    },
    descargarEvidenciaAnonimaMant: async (req, res) => {
        try {
            const ev = await obtenerEvidenciaPorUid(pool, req.params.uid);
            if (!ev) return res.status(404).json({ success: false, error: 'Evidencia no encontrada.' });
            return await enviarDescargaAnonimaProveedor(req, res, ev);
        } catch (err) {
            return res.status(err.statusCode || 500).json({ success: false, error: err.message });
        }
    }
};
