'use strict';

/**
 * Helper compartido para:
 *  1) Resolver la "Fecha Valor Retiro" (Punto Cero Inverso) de una Nota de Crédito de devolución
 *     sin alterar jamás su Fecha Fiscal ARCA (`fecha_emision`).
 *  2) Detectar mercadería retirada al cliente que permanece en Mantenimiento pendiente de Nota de Crédito
 *     para prevenir el cobro o liquidación de Servicio de Financiación sobre productos ya devueltos.
 */

function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
}

function parseMeta(raw) {
    if (!raw) return {};
    if (typeof raw === 'object') return raw;
    try {
        const p = JSON.parse(raw);
        return (p && typeof p === 'object') ? p : {};
    } catch (_) {
        return {};
    }
}

function parseFechaValida(val) {
    if (!val) return null;
    if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
    const s = String(val).trim();
    if (!s) return null;
    const mDate = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (mDate) {
        const dt = new Date(`${mDate[1]}-${mDate[2]}-${mDate[3]}T12:00:00-03:00`);
        return isNaN(dt.getTime()) ? null : dt;
    }
    const dt = new Date(s);
    return isNaN(dt.getTime()) ? null : dt;
}

function finDelDiaAR(dateObj) {
    const dt = parseFechaValida(dateObj) || new Date();
    const ymd = dt.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
    return new Date(`${ymd}T23:59:59.999-03:00`);
}

function esPresupuestoDeRetiro(p) {
    if (!p) return false;
    const tipo = String(p.tipo_comprobante || '').trim();
    const estado = String(p.estado || '').trim();
    return tipo === 'Orden de Retiro' || ['Orden de Retiro', 'Administrativa NC', 'Conciliado'].includes(estado);
}

/**
 * Resuelve el "Punto Cero Inverso" (Fecha Efectiva de Retiro Logístico) de una Nota de Crédito.
 *
 * Jerarquía determinista:
 *   1. `entregas_eventos.fecha_entrega` de `ordenes_tratamiento` (RT-*) -> EVENTO_RETIRO_CHOFER
 *   2. `ordenes_tratamiento.fecha_validacion_chofer` -> VALIDACION_CHOFER_RT
 *   3. `ordenes_tratamiento.fecha_ingreso_mantenimiento` -> INGRESO_MANTENIMIENTO_RT
 *   4. `entregas_eventos.fecha_entrega` de `presupuestos` Orden de Retiro (distinto de venta original) -> RETIRO_CONFIRMADO_RUTA
 *   5. `presupuestos.fecha_entrega_real` de Orden de Retiro (distinto de venta original) -> RETIRO_HOJA_RUTA
 *   6. `mantenimiento_movimientos.fecha_movimiento` del ingreso físico -> RECEPCION_MANTENIMIENTO
 *   7. Fallback fiscal: `nc.fecha_emision` -> FECHA_EMISION_NC
 */
async function resolverFechaValorRetiroNotaCredito(db, {
    facturaId = null,
    presupuestoId = null,
    facturaAsociadaId = null,
    fechaEmisionFallback = null,
    metadatosExistentes = null
} = {}) {
    const meta = parseMeta(metadatosExistentes);

    // 1. Fast-path O(1): metadatos ya sellados en Cuenta Corriente
    if (meta.fecha_valor_retiro) {
        const dtMeta = parseFechaValida(meta.fecha_valor_retiro);
        if (dtMeta) {
            return {
                fecha_valor_retiro: dtMeta,
                tipo_fecha_valor_retiro: meta.tipo_fecha_valor_retiro || 'METADATOS_CC',
                detalle: meta.detalle_fecha_valor_retiro || null,
                factura_asociada_id: meta.factura_asociada_id || facturaAsociadaId || null,
                id_movimiento_mantenimiento: meta.id_movimiento_mantenimiento || null,
                id_orden_tratamiento: meta.id_orden_tratamiento || null
            };
        }
    }

    const facIdNum = facturaId !== null && facturaId !== undefined && /^\d+$/.test(String(facturaId).trim())
        ? parseInt(String(facturaId).trim(), 10)
        : null;
    const presIdParam = presupuestoId !== null && presupuestoId !== undefined && /^\d+$/.test(String(presupuestoId).trim())
        ? parseInt(String(presupuestoId).trim(), 10)
        : null;
    const faIdParam = facturaAsociadaId !== null && facturaAsociadaId !== undefined && /^\d+$/.test(String(facturaAsociadaId).trim())
        ? parseInt(String(facturaAsociadaId).trim(), 10)
        : null;

    if (!facIdNum) {
        const fb = parseFechaValida(fechaEmisionFallback) || new Date();
        return {
            fecha_valor_retiro: fb,
            tipo_fecha_valor_retiro: 'FECHA_EMISION_NC',
            detalle: null,
            factura_asociada_id: faIdParam,
            id_movimiento_mantenimiento: null,
            id_orden_tratamiento: null
        };
    }

    // 2. Consulta consolidada de la NC, su factura asociada y sus posibles vínculos logísticos
    const resBase = await db.query(`
        SELECT
            nc.id,
            nc.tipo_cbte,
            nc.pto_vta,
            nc.cbte_nro,
            nc.cliente_id,
            nc.fecha_emision,
            nc.emitida_en,
            nc.presupuesto_id,
            nc.factura_asociada_id,
            fa.id AS fa_id,
            fa.presupuesto_id AS fa_presupuesto_id,
            fa.cbte_nro AS fa_cbte_nro,
            fa.pto_vta AS fa_pto_vta,
            fa.emitida_en AS fa_emitida_en,
            fa.fecha_emision AS fa_fecha_emision,
            p_fa.fecha_entrega_real AS fa_p_fecha_entrega_real,
            (
                SELECT ee_fa.fecha_entrega
                FROM public.entregas_eventos ee_fa
                WHERE fa.presupuesto_id IS NOT NULL AND ee_fa.id_presupuesto = fa.presupuesto_id
                ORDER BY ee_fa.id DESC
                LIMIT 1
            ) AS fa_ee_fecha_entrega,
            p_nc.id AS p_nc_id,
            p_nc.tipo_comprobante AS p_nc_tipo_comprobante,
            p_nc.estado AS p_nc_estado,
            p_nc.factura_id AS p_nc_factura_id,
            p_nc.id_ruta AS p_nc_id_ruta,
            p_nc.fecha_entrega_real AS p_nc_fecha_entrega_real,
            (
                SELECT ee_p.fecha_entrega
                FROM public.entregas_eventos ee_p
                WHERE p_nc.id IS NOT NULL AND ee_p.id_presupuesto = p_nc.id
                ORDER BY ee_p.id DESC
                LIMIT 1
            ) AS p_nc_ee_fecha_entrega
        FROM public.factura_facturas nc
        LEFT JOIN public.factura_facturas fa
            ON fa.id = COALESCE(nc.factura_asociada_id, $2::bigint)
        LEFT JOIN public.presupuestos p_fa
            ON p_fa.id = fa.presupuesto_id
        LEFT JOIN public.presupuestos p_nc
            ON p_nc.id = COALESCE(nc.presupuesto_id, $3::int)
        WHERE nc.id = $1::bigint
        LIMIT 1
    `, [facIdNum, faIdParam, presIdParam]);

    if (resBase.rows.length === 0) {
        const fb = parseFechaValida(fechaEmisionFallback) || new Date();
        return {
            fecha_valor_retiro: fb,
            tipo_fecha_valor_retiro: 'FECHA_EMISION_NC',
            detalle: null,
            factura_asociada_id: faIdParam,
            id_movimiento_mantenimiento: null,
            id_orden_tratamiento: null
        };
    }

    const row = resBase.rows[0];
    const faIdResuelta = row.fa_id || row.factura_asociada_id || faIdParam || null;
    const faPresupId = row.fa_presupuesto_id !== null && row.fa_presupuesto_id !== undefined ? Number(row.fa_presupuesto_id) : null;
    const fechaEmisionNc = parseFechaValida(row.fecha_emision || row.emitida_en || fechaEmisionFallback) || new Date();
    const topeFechaNc = finDelDiaAR(row.fecha_emision || row.emitida_en || fechaEmisionFallback || fechaEmisionNc);
    const fechaOrigenFa = row.fa_id
        ? parseFechaValida(row.fa_ee_fecha_entrega || row.fa_p_fecha_entrega_real || row.fa_emitida_en || row.fa_fecha_emision)
        : null;

    // 3. Buscar movimiento físico de origen en mantenimiento_movimientos (vía EMISION_NC -> [MovID: X] o link directo)
    const ncTag = `%[NC Generada ID: ${facIdNum}]%`;
    const mmRes = await db.query(`
        SELECT
            mm.id,
            mm.tipo_movimiento,
            mm.fecha_movimiento,
            mm.observaciones,
            mm.id_presupuesto_origen,
            mm.id_orden_tratamiento
        FROM public.mantenimiento_movimientos mm
        WHERE COALESCE(mm.estado, '') NOT IN ('ANULADO', 'REVERTIDO')
          AND (
              mm.observaciones LIKE $1
              OR (
                  $2::int IS NOT NULL
                  AND mm.id_presupuesto_origen = $2::int
                  AND mm.tipo_movimiento IN ('INGRESO', 'RETIRO_TRATAMIENTO', 'RETORNO_TRATAMIENTO')
              )
          )
        ORDER BY
            CASE
                WHEN mm.tipo_movimiento = 'EMISION_NC' AND mm.observaciones LIKE $1 THEN 0
                WHEN mm.tipo_movimiento IN ('RETIRO_TRATAMIENTO', 'INGRESO', 'RETORNO_TRATAMIENTO') AND mm.observaciones LIKE $1 THEN 1
                ELSE 2
            END ASC,
            mm.id DESC
        LIMIT 8
    `, [ncTag, row.presupuesto_id || presIdParam || null]);

    let mmOrig = null;
    let movIdRef = null;

    const emisionRow = mmRes.rows.find(m => m.tipo_movimiento === 'EMISION_NC' && String(m.observaciones || '').includes(`[NC Generada ID: ${facIdNum}]`));
    if (emisionRow) {
        const matchMov = String(emisionRow.observaciones || '').match(/\[MovID:\s*(\d+)\]/i);
        if (matchMov) {
            movIdRef = parseInt(matchMov[1], 10);
        }
    }

    if (movIdRef) {
        mmOrig = mmRes.rows.find(m => Number(m.id) === movIdRef && m.tipo_movimiento !== 'EMISION_NC') || null;
        if (!mmOrig) {
            const directMovRes = await db.query(`
                SELECT id, tipo_movimiento, fecha_movimiento, observaciones, id_presupuesto_origen, id_orden_tratamiento
                FROM public.mantenimiento_movimientos
                WHERE id = $1
                LIMIT 1
            `, [movIdRef]);
            if (directMovRes.rows.length > 0 && directMovRes.rows[0].tipo_movimiento !== 'EMISION_NC') {
                mmOrig = directMovRes.rows[0];
            }
        }
    }

    if (!mmOrig) {
        mmOrig = mmRes.rows.find(m => m.tipo_movimiento !== 'EMISION_NC' && String(m.observaciones || '').includes(`[NC Generada ID: ${facIdNum}]`))
            || mmRes.rows.find(m => m.tipo_movimiento !== 'EMISION_NC')
            || null;
    }

    // 4. Evaluar Jerarquía Determinista de Fecha Valor Retiro
    let fechaRetiro = null;
    let tipoFecha = 'FECHA_EMISION_NC';
    let detalle = null;
    const idMovMant = mmOrig ? Number(mmOrig.id) : null;
    const idOrdenTrat = mmOrig && mmOrig.id_orden_tratamiento ? Number(mmOrig.id_orden_tratamiento) : null;

    // 4.1 Orden de Tratamiento (RT-*)
    if (idOrdenTrat) {
        const otRes = await db.query(`
            SELECT
                ot.id,
                ot.id_ruta,
                ot.fecha_validacion_chofer,
                ot.fecha_ingreso_mantenimiento,
                (
                    SELECT ee.fecha_entrega
                    FROM public.entregas_eventos ee
                    WHERE ee.id_orden_tratamiento = ot.id
                    ORDER BY ee.id DESC
                    LIMIT 1
                ) AS ee_fecha_entrega
            FROM public.ordenes_tratamiento ot
            WHERE ot.id = $1
            LIMIT 1
        `, [idOrdenTrat]);

        if (otRes.rows.length > 0) {
            const ot = otRes.rows[0];
            const rutaTxt = ot.id_ruta ? ` · Ruta #${ot.id_ruta}` : '';
            if (ot.ee_fecha_entrega) {
                fechaRetiro = parseFechaValida(ot.ee_fecha_entrega);
                tipoFecha = 'EVENTO_RETIRO_CHOFER';
                detalle = `Retiro confirmado en Hoja de Ruta (RT-${ot.id}${rutaTxt})`;
            } else if (ot.fecha_validacion_chofer) {
                fechaRetiro = parseFechaValida(ot.fecha_validacion_chofer);
                tipoFecha = 'VALIDACION_CHOFER_RT';
                detalle = `Retiro validado en Hoja de Ruta (RT-${ot.id}${rutaTxt})`;
            } else if (ot.fecha_ingreso_mantenimiento) {
                fechaRetiro = parseFechaValida(ot.fecha_ingreso_mantenimiento);
                tipoFecha = 'INGRESO_MANTENIMIENTO_RT';
                detalle = `Ingreso a Mantenimiento por RT-${ot.id}${rutaTxt}`;
            }
        }
    }

    // 4.2 Presupuesto Orden de Retiro (NUNCA el presupuesto de venta original)
    const validarComoRetiro = (pCand) => {
        if (!pCand || !esPresupuestoDeRetiro(pCand)) return false;
        if (faPresupId !== null && Number(pCand.id) === faPresupId) return false;
        if (faIdResuelta !== null && pCand.factura_id !== null && pCand.factura_id !== undefined && String(pCand.factura_id) === String(faIdResuelta)) return false;
        return true;
    };

    if (!fechaRetiro) {
        const pNcCand = row.p_nc_id ? {
            id: row.p_nc_id,
            tipo_comprobante: row.p_nc_tipo_comprobante,
            estado: row.p_nc_estado,
            factura_id: row.p_nc_factura_id,
            id_ruta: row.p_nc_id_ruta,
            fecha_entrega_real: row.p_nc_fecha_entrega_real,
            ee_fecha_entrega: row.p_nc_ee_fecha_entrega
        } : null;

        let pRetValido = validarComoRetiro(pNcCand) ? pNcCand : null;

        if (!pRetValido && (mmOrig?.id_presupuesto_origen || row.fa_id)) {
            const origRefIds = [];
            if (faPresupId !== null) origRefIds.push(String(faPresupId));
            if (row.fa_cbte_nro !== null && row.fa_cbte_nro !== undefined) origRefIds.push(String(row.fa_cbte_nro));
            const clienteRef = row.cliente_id !== null && row.cliente_id !== undefined
                ? String(row.cliente_id).replace(/^0+/, '') || '0'
                : null;

            const pRetSearch = await db.query(`
                SELECT
                    p.id,
                    p.tipo_comprobante,
                    p.estado,
                    p.factura_id,
                    p.id_ruta,
                    p.fecha_entrega_real,
                    (
                        SELECT ee.fecha_entrega
                        FROM public.entregas_eventos ee
                        WHERE ee.id_presupuesto = p.id
                        ORDER BY ee.id DESC
                        LIMIT 1
                    ) AS ee_fecha_entrega
                FROM public.presupuestos p
                WHERE (
                    ($1::int IS NOT NULL AND p.id = $1::int)
                    OR (
                        $2::text IS NOT NULL
                        AND cardinality($3::text[]) > 0
                        AND LTRIM(COALESCE(p.id_cliente::text, ''), '0') = $2::text
                        AND p.origen_numero_factura = ANY($3::text[])
                    )
                )
                  AND (p.tipo_comprobante = 'Orden de Retiro' OR p.estado IN ('Orden de Retiro', 'Administrativa NC', 'Conciliado'))
                  AND ($4::int IS NULL OR p.id <> $4::int)
                  AND ($5::bigint IS NULL OR p.factura_id IS DISTINCT FROM $5::bigint)
                ORDER BY
                    CASE WHEN $1::int IS NOT NULL AND p.id = $1::int THEN 0 ELSE 1 END ASC,
                    CASE WHEN p.fecha_entrega_real IS NOT NULL THEN 0 ELSE 1 END ASC,
                    p.id DESC
                LIMIT 1
            `, [
                mmOrig?.id_presupuesto_origen || null,
                clienteRef,
                origRefIds,
                faPresupId,
                faIdResuelta
            ]);

            if (pRetSearch.rows.length > 0 && validarComoRetiro(pRetSearch.rows[0])) {
                pRetValido = pRetSearch.rows[0];
            }
        }

        if (pRetValido) {
            const rutaTxt = pRetValido.id_ruta ? ` (Ruta #${pRetValido.id_ruta})` : '';
            if (pRetValido.ee_fecha_entrega) {
                fechaRetiro = parseFechaValida(pRetValido.ee_fecha_entrega);
                tipoFecha = 'RETIRO_CONFIRMADO_RUTA';
                detalle = `Retirado en Hoja de Ruta${rutaTxt} · OR #${pRetValido.id}`;
            } else if (pRetValido.fecha_entrega_real) {
                fechaRetiro = parseFechaValida(pRetValido.fecha_entrega_real);
                tipoFecha = 'RETIRO_HOJA_RUTA';
                detalle = `Retirado en Hoja de Ruta${rutaTxt} · OR #${pRetValido.id}`;
            }
        }
    }

    // 4.3 Ingreso físico en Mantenimiento
    if (!fechaRetiro && mmOrig && mmOrig.fecha_movimiento) {
        fechaRetiro = parseFechaValida(mmOrig.fecha_movimiento);
        tipoFecha = 'RECEPCION_MANTENIMIENTO';
        detalle = `Ingreso físico a Mantenimiento (Mov #${mmOrig.id})`;
    }

    // 4.4 Fallback fiscal
    if (!fechaRetiro) {
        fechaRetiro = fechaEmisionNc;
        tipoFecha = 'FECHA_EMISION_NC';
        detalle = 'Sin registro de retiro previo (fecha fiscal NC)';
    }

    // 5. Guardias de sanidad temporal
    if (fechaRetiro.getTime() > topeFechaNc.getTime()) {
        fechaRetiro = fechaEmisionNc;
        tipoFecha = 'FECHA_EMISION_NC';
        detalle = 'NC emitida previamente al retiro físico (fecha fiscal NC)';
    }
    if (fechaOrigenFa && fechaRetiro.getTime() < fechaOrigenFa.getTime()) {
        fechaRetiro = fechaOrigenFa;
    }

    return {
        fecha_valor_retiro: fechaRetiro,
        tipo_fecha_valor_retiro: tipoFecha,
        detalle,
        factura_asociada_id: faIdResuelta,
        id_movimiento_mantenimiento: idMovMant,
        id_orden_tratamiento: idOrdenTrat
    };
}

/**
 * Detecta devoluciones físicas activas en Mantenimiento que aún no tienen Nota de Crédito emitida
 * (o tienen un Borrador pendiente de CAE en Facturación) para el cliente indicado (incluyendo subcuentas unificadas de Nodos).
 */
async function obtenerDevolucionesPendientesNCCliente(db, {
    codigoBunkerCliente,
    lomasSoftId = null,
    saldoActual = 0
} = {}) {
    const empty = {
        tiene_pendientes: false,
        cantidad_items: 0,
        tiene_monto_estimado: false,
        monto_estimado_total_con_iva: 0,
        saldo_capital_estimado_post_nc: round2(Math.max(0, Number(saldoActual) || 0)),
        items: []
    };

    if (!codigoBunkerCliente && !lomasSoftId) return empty;

    // 1. Resolver todos los lomas_soft_id vinculados (cliente titular + subcuentas unificadas de Nodos)
    const legacyIdsSet = new Set();
    const normLegacy = (v) => {
        if (v === null || v === undefined) return null;
        const s = String(v).trim();
        if (!s || !/^\d+$/.test(s)) return null;
        return s.replace(/^0+/, '') || '0';
    };

    const lomasNorm = normLegacy(lomasSoftId);
    if (lomasNorm) legacyIdsSet.add(lomasNorm);

    if (codigoBunkerCliente) {
        try {
            const relRes = await db.query(`
                SELECT bc.lomas_soft_id
                FROM public.bunker_clientes bc
                WHERE bc.codigo_bunker_cliente = $1
                   OR bc.id IN (
                       SELECT nm.bunker_cliente_id
                       FROM public.nodos_maestro nm
                       WHERE nm.codigo_bunker_cliente_madre = $1
                         AND nm.usar_cuenta_madre_unificada = TRUE
                         AND nm.bunker_cliente_id IS NOT NULL
                   )
            `, [codigoBunkerCliente]);
            for (const r of relRes.rows) {
                const n = normLegacy(r.lomas_soft_id);
                if (n) legacyIdsSet.add(n);
            }
        } catch (_) {
            // Si nodos_maestro no existiera en algún entorno, continuar solo con lomasSoftId
        }
    }

    const legacyIds = Array.from(legacyIdsSet);
    if (legacyIds.length === 0) return empty;

    // 2. Consultar movimientos vivos de ingreso en cuarentena para este cliente
    const movsRes = await db.query(`
        SELECT
            mm.id,
            mm.articulo_numero,
            mm.cantidad,
            mm.id_presupuesto_origen,
            mm.id_orden_tratamiento,
            mm.fecha_movimiento,
            mm.tipo_movimiento,
            mm.estado,
            mm.observaciones,
            p.id AS p_id,
            p.id_ruta AS p_id_ruta,
            p.tipo_comprobante AS p_tipo_comprobante,
            p.estado AS p_estado,
            p.origen_numero_factura AS p_origen_numero_factura,
            p.origen_punto_venta AS p_origen_punto_venta,
            p.fecha_entrega_real AS p_fecha_entrega_real,
            p.factura_id AS p_factura_id,
            (
                SELECT ee_p.fecha_entrega
                FROM public.entregas_eventos ee_p
                WHERE p.id IS NOT NULL AND ee_p.id_presupuesto = p.id
                ORDER BY ee_p.id DESC
                LIMIT 1
            ) AS p_ee_fecha_entrega,
            ot.id AS ot_id,
            ot.id_ruta AS ot_id_ruta,
            ot.fecha_validacion_chofer AS ot_fecha_validacion_chofer,
            ot.fecha_ingreso_mantenimiento AS ot_fecha_ingreso_mantenimiento,
            (
                SELECT ee_ot.fecha_entrega
                FROM public.entregas_eventos ee_ot
                WHERE ot.id IS NOT NULL AND ee_ot.id_orden_tratamiento = ot.id
                ORDER BY ee_ot.id DESC
                LIMIT 1
            ) AS ot_ee_fecha_entrega,
            ot_det.articulo_numero_sugerido,
            ot_det.articulo_descripcion_sugerida,
            COALESCE(ba.descripcion_generada, a.nombre, ot_det.articulo_descripcion_sugerida, mm.articulo_numero, 'Mercadería en calificación') AS descripcion_oficial,
            COALESCE(a.numero, mm.articulo_numero, ot_det.articulo_numero_sugerido) AS sku_canonico,
            a.codigo_barras AS art_codigo_barras
        FROM public.mantenimiento_movimientos mm
        LEFT JOIN public.presupuestos p ON mm.id_presupuesto_origen = p.id
        LEFT JOIN public.ordenes_tratamiento ot ON mm.id_orden_tratamiento = ot.id
        LEFT JOIN LATERAL (
            SELECT d.articulo_numero_sugerido, d.articulo_descripcion_sugerida
            FROM public.ordenes_tratamiento_detalles d
            WHERE ot.id IS NOT NULL AND d.id_orden_tratamiento = ot.id
            ORDER BY d.id DESC
            LIMIT 1
        ) ot_det ON true
        LEFT JOIN LATERAL (
            SELECT a_in.numero, a_in.nombre, a_in.codigo_barras
            FROM public.articulos a_in
            WHERE mm.articulo_numero IS NOT NULL
              AND (
                  UPPER(BTRIM(a_in.numero)) = UPPER(BTRIM(mm.articulo_numero))
                  OR (a_in.codigo_barras IS NOT NULL AND BTRIM(a_in.codigo_barras) = BTRIM(mm.articulo_numero))
              )
            ORDER BY (UPPER(BTRIM(a_in.numero)) = UPPER(BTRIM(mm.articulo_numero))) DESC
            LIMIT 1
        ) a ON true
        LEFT JOIN LATERAL (
            SELECT ba_in.descripcion_generada
            FROM public.bunker_articulos ba_in
            WHERE (a.numero IS NOT NULL AND UPPER(BTRIM(ba_in.articulo_id::text)) = UPPER(BTRIM(a.numero)))
               OR (mm.articulo_numero IS NOT NULL AND UPPER(BTRIM(ba_in.articulo_id::text)) = UPPER(BTRIM(mm.articulo_numero)))
               OR (a.codigo_barras IS NOT NULL AND BTRIM(ba_in.codigo_barras::text) = BTRIM(a.codigo_barras))
            LIMIT 1
        ) ba ON true
        WHERE mm.estado IN ('PENDIENTE', 'BORRADOR', 'EN_TRATAMIENTO')
          AND mm.tipo_movimiento IN ('INGRESO', 'RETIRO_TRATAMIENTO', 'RETORNO_TRATAMIENTO')
          AND mm.cantidad > 0
          AND LTRIM(COALESCE(p.id_cliente::text, ot.id_cliente::text, ''), '0') = ANY($1::text[])
          AND NOT EXISTS (
              SELECT 1
              FROM public.mantenimiento_conciliacion_items mci
              WHERE mci.id_movimiento_origen = mm.id
          )
        ORDER BY mm.fecha_movimiento DESC, mm.id DESC
    `, [legacyIds]);

    if (movsRes.rows.length === 0) return empty;

    const items = [];
    let montoEstimadoTotal = 0;

    for (const r of movsRes.rows) {
        const movId = Number(r.id);
        const skuCanon = r.sku_canonico ? String(r.sku_canonico).trim() : null;
        const artBar = r.art_codigo_barras ? String(r.art_codigo_barras).trim() : null;
        const qty = parseFloat(r.cantidad) || 0;

        // 2.1 Verificar si ya existe EMISION_NC o NC externa en factura_facturas
        const emNcRes = await db.query(`
            SELECT ff.id, ff.estado, ff.cae, ff.pto_vta, ff.cbte_nro
            FROM public.mantenimiento_movimientos mm_nc
            JOIN public.factura_facturas ff
              ON ff.id = (SUBSTRING(mm_nc.observaciones FROM '\\[NC Generada ID:\\s*(\\d+)\\]'))::bigint
            WHERE mm_nc.tipo_movimiento = 'EMISION_NC'
              AND COALESCE(mm_nc.estado, '') NOT IN ('ANULADO', 'REVERTIDO')
              AND COALESCE(UPPER(ff.estado), '') NOT IN ('ANULADA', 'RECHAZADA')
              AND (
                  mm_nc.observaciones LIKE '%[MovID: ' || $1::text || ']%'
                  OR (
                      $2::int IS NOT NULL
                      AND mm_nc.id_presupuesto_origen = $2::int
                      AND $3::text IS NOT NULL
                      AND UPPER(BTRIM(COALESCE(mm_nc.articulo_numero, ''))) = UPPER(BTRIM($3::text))
                      AND mm_nc.id > $1::int
                  )
              )
            ORDER BY ff.id DESC
            LIMIT 1
        `, [movId, r.id_presupuesto_origen || null, skuCanon]);

        let ncMatch = emNcRes.rows[0] || null;
        if (!ncMatch && r.id_presupuesto_origen && skuCanon) {
            const extNcRes = await db.query(`
                SELECT ff.id, ff.estado, ff.cae, ff.pto_vta, ff.cbte_nro
                FROM public.factura_facturas ff
                WHERE ff.tipo_cbte IN (3, 8, 13)
                  AND COALESCE(UPPER(ff.estado), '') NOT IN ('ANULADA', 'RECHAZADA')
                  AND ff.presupuesto_id = $1::int
                  AND EXISTS (
                      SELECT 1
                      FROM public.factura_factura_items ffi
                      WHERE ffi.factura_id = ff.id
                        AND (
                            UPPER(BTRIM(COALESCE(ffi.articulo_id, ''))) = UPPER(BTRIM($2::text))
                            OR ($3::text IS NOT NULL AND $3::text <> '' AND BTRIM(COALESCE(ffi.articulo_id, '')) = BTRIM($3::text))
                        )
                  )
                ORDER BY ff.id DESC
                LIMIT 1
            `, [r.id_presupuesto_origen, skuCanon, artBar]);
            ncMatch = extNcRes.rows[0] || null;
        }

        const ncYaAprobada = Boolean(
            ncMatch && (
                (ncMatch.cae && String(ncMatch.cae).trim() !== '') ||
                ['APROBADA', 'APROBADA_LOCAL'].includes(String(ncMatch.estado || '').toUpperCase())
            )
        );
        if (ncYaAprobada) continue; // Ya impactó en Cuenta Corriente

        const estadoNc = (ncMatch && String(ncMatch.estado || '').toUpperCase() === 'BORRADOR')
            ? 'BORRADOR_EN_FACTURACION'
            : 'PENDIENTE_GENERAR_NC';

        // 2.2 Resolver fecha efectiva de retiro logístico
        let fechaRetiro = null;
        let origenFecha = 'RECEPCION_MANTENIMIENTO';
        let idRuta = r.ot_id_ruta || null;

        if (r.ot_id) {
            fechaRetiro = parseFechaValida(r.ot_ee_fecha_entrega || r.ot_fecha_validacion_chofer || r.ot_fecha_ingreso_mantenimiento);
            origenFecha = r.ot_ee_fecha_entrega
                ? 'EVENTO_RETIRO_CHOFER'
                : (r.ot_fecha_validacion_chofer ? 'VALIDACION_CHOFER_RT' : 'INGRESO_MANTENIMIENTO_RT');
        }
        if (!fechaRetiro && esPresupuestoDeRetiro({ tipo_comprobante: r.p_tipo_comprobante, estado: r.p_estado })) {
            fechaRetiro = parseFechaValida(r.p_ee_fecha_entrega || r.p_fecha_entrega_real);
            if (fechaRetiro) {
                origenFecha = r.p_ee_fecha_entrega ? 'RETIRO_CONFIRMADO_RUTA' : 'RETIRO_HOJA_RUTA';
                idRuta = r.p_id_ruta || null;
            }
        }
        if (!fechaRetiro) {
            fechaRetiro = parseFechaValida(r.fecha_movimiento) || new Date();
            origenFecha = 'RECEPCION_MANTENIMIENTO';
        }

        // 2.3 Estimar monto c/IVA de la factura original aprobada si el SKU es trazable
        let montoEstimadoConIva = null;
        let facturaOrigenLabel = null;
        let facturaOrigenId = null;

        if (skuCanon && qty > 0) {
            const origRef = String(r.p_origen_numero_factura || '').trim();
            const origPto = (r.p_origen_punto_venta && /^\d+$/.test(String(r.p_origen_punto_venta).trim()))
                ? parseInt(String(r.p_origen_punto_venta).trim(), 10)
                : null;
            const estRes = await db.query(`
                SELECT
                    f.id AS factura_id,
                    f.tipo_cbte,
                    f.pto_vta,
                    f.cbte_nro,
                    f.nro_interno,
                    COALESCE(NULLIF(f.descuento, 0), p_o.descuento, 0) AS descuento,
                    ffi.qty AS item_qty,
                    ffi.p_unit,
                    ffi.imp_neto AS item_neto,
                    ffi.imp_iva AS item_iva,
                    ffi.alic_iva_id
                FROM public.factura_facturas f
                JOIN public.factura_factura_items ffi ON ffi.factura_id = f.id
                LEFT JOIN public.presupuestos p_o ON p_o.id = f.presupuesto_id
                WHERE f.tipo_cbte IN (1, 6, 11)
                  AND f.estado IN ('APROBADA', 'APROBADA_LOCAL')
                  AND LTRIM(COALESCE(f.cliente_id::text, ''), '0') = ANY($1::text[])
                  AND (
                      UPPER(BTRIM(COALESCE(ffi.articulo_id, ''))) = UPPER(BTRIM($2::text))
                      OR ($3::text IS NOT NULL AND $3::text <> '' AND BTRIM(COALESCE(ffi.articulo_id, '')) = BTRIM($3::text))
                  )
                ORDER BY
                    CASE
                        WHEN $4::int IS NOT NULL AND f.presupuesto_id = $4::int THEN 0
                        WHEN $5::text <> '' AND (f.presupuesto_id::text = $5::text OR f.cbte_nro::text = $5::text) AND ($6::int IS NULL OR f.pto_vta = $6::int) THEN 1
                        ELSE 2
                    END ASC,
                    f.fecha_emision DESC,
                    f.id DESC
                LIMIT 1
            `, [legacyIds, skuCanon, artBar, r.id_presupuesto_origen || null, origRef, origPto]);

            if (estRes.rows.length > 0) {
                const fRow = estRes.rows[0];
                facturaOrigenId = fRow.factura_id;
                const tipoLetra = Number(fRow.tipo_cbte) === 1 ? 'A' : (Number(fRow.tipo_cbte) === 6 ? 'B' : 'C');
                const nroCbte = fRow.cbte_nro ?? fRow.nro_interno ?? fRow.factura_id;
                facturaOrigenLabel = `Factura ${tipoLetra} ${String(fRow.pto_vta || 0).padStart(4, '0')}-${String(nroCbte || 0).padStart(8, '0')}`;

                const itemNeto = parseFloat(fRow.item_neto) || 0;
                const itemIva = parseFloat(fRow.item_iva) || 0;
                const itemQty = parseFloat(fRow.item_qty) || 0;

                if (itemNeto > 0 && itemQty > 0) {
                    const unitConIva = (itemNeto + itemIva) / itemQty;
                    montoEstimadoConIva = round2(unitConIva * qty);
                } else {
                    const pUnit = parseFloat(fRow.p_unit) || 0;
                    const desc = parseFloat(fRow.descuento) || 0;
                    const descDec = desc > 1 ? desc / 100 : desc;
                    const alicAfip = Number(fRow.alic_iva_id);
                    const pctIva = alicAfip === 4 ? 0.105 : (alicAfip === 3 ? 0 : 0.21);
                    if (pUnit > 0) {
                        montoEstimadoConIva = round2(pUnit * (1 - descDec) * (1 + pctIva) * qty);
                    }
                }
            }
        }

        if (montoEstimadoConIva !== null && montoEstimadoConIva > 0) {
            montoEstimadoTotal = round2(montoEstimadoTotal + montoEstimadoConIva);
        }

        items.push({
            id_movimiento: movId,
            id_orden_tratamiento: r.ot_id ? Number(r.ot_id) : null,
            id_presupuesto_origen: r.id_presupuesto_origen ? Number(r.id_presupuesto_origen) : null,
            id_ruta: idRuta ? Number(idRuta) : null,
            articulo_numero: skuCanon,
            descripcion: r.descripcion_oficial,
            cantidad: qty,
            estado_mantenimiento: r.estado,
            estado_nc: estadoNc,
            nc_borrador_id: ncMatch ? Number(ncMatch.id) : null,
            fecha_retiro: fechaRetiro.toISOString(),
            origen_fecha_retiro: origenFecha,
            factura_origen_id: facturaOrigenId,
            factura_origen_label: facturaOrigenLabel,
            monto_estimado_con_iva: montoEstimadoConIva
        });
    }

    return {
        tiene_pendientes: items.length > 0,
        cantidad_items: items.length,
        tiene_monto_estimado: montoEstimadoTotal > 0,
        monto_estimado_total_con_iva: round2(montoEstimadoTotal),
        saldo_capital_estimado_post_nc: round2(Math.max(0, (Number(saldoActual) || 0) - montoEstimadoTotal)),
        items
    };
}

module.exports = {
    resolverFechaValorRetiroNotaCredito,
    obtenerDevolucionesPendientesNCCliente
};
