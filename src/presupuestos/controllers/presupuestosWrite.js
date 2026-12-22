console.log('🔍 [PRESUPUESTOS-WRITE] Cargando controlador de escritura local...');

// ====== Flags de concurrencia de proceso (simple mutex) ======
if (global.__SYNC_RUNNING__ === undefined) global.__SYNC_RUNNING__ = false; // lo marca el motor de sync
if (global.__WRITE_ACTIVE__ === undefined) global.__WRITE_ACTIVE__ = 0;     // cantidad de escrituras en curso

function isSyncRunning() {
    return !!global.__SYNC_RUNNING__;
}
function markWriteStart() {
    global.__WRITE_ACTIVE__ = (global.__WRITE_ACTIVE__ || 0) + 1;
}
function markWriteEnd() {
    global.__WRITE_ACTIVE__ = Math.max((global.__WRITE_ACTIVE__ || 1) - 1, 0);
}

// Generadores de ID locales (sin dependencias de Google Sheets)
function generatePresupuestoId() {
    const timestamp = Date.now().toString(36);
    const random = Math.random().toString(36).substr(2, 5);
    return `${timestamp}-${random}`;
}

// Normalizadores locales (sin dependencias de Google Sheets)
function normalizeDate(dateInput) {
    if (!dateInput) return new Date().toISOString().split('T')[0];

    if (dateInput instanceof Date) {
        return dateInput.toISOString().split('T')[0];
    }

    if (typeof dateInput === 'string') {
        const date = new Date(dateInput);
        return date.toISOString().split('T')[0];
    }

    return new Date().toISOString().split('T')[0];
}

function normalizeDescuentoDecimal(numberInput) { const num = normalizeNumber(numberInput); if (num <= 0) return 0; return num > 1 ? Math.round((num / 100) * 10000) / 10000 : Math.round(num * 10000) / 10000; }
function normalizeNumber(numberInput) {
    if (numberInput === null || numberInput === undefined) return 0;
    const num = parseFloat(numberInput);
    return isNaN(num) ? 0 : num;
}

/**
 * Push automático a Google Sheets (no-op: proceso de transición legacy retirado)
 */
async function pushToSheetsFireAndForget() {
    // 🛑 [LEGACY RETIRADO] El puente de transición hacia Google Sheets / AppSheet ya no se utiliza.
    return;
}

/**
 * Normaliza cualquier código de artículo entrante (código de barras o SKU) hacia su SKU canónico
 * (`COALESCE(ba.articulo_id::text, a.numero, src.articulo_numero, input)`).
 *
 * Regla de Oro de Intocabilidad (Micro-Etapa 6):
 * Si el valor corresponde a un insumo de `public.ingredientes` (como '135' Aceite de Coco o
 * '136' Miel del Kit de Matías) o `det.es_ingrediente === true`, NO se altera bajo ningún concepto.
 */
async function normalizarArticuloASkuCanonico(pgClient, codigoInput, det = {}) {
    const raw = (codigoInput ?? '').toString().trim();
    if (!raw) return raw;

    if (det && (det.es_ingrediente === true || det.es_ingrediente === 'true')) {
        return raw;
    }
    if (raw === '135' || raw === '136') {
        return raw;
    }

    const sql = `
        SELECT
            CASE
                WHEN ing.id IS NOT NULL AND a_bar.numero IS NULL AND ba_bar.articulo_id IS NULL THEN q.codigo_buscado
                ELSE COALESCE(
                    NULLIF(TRIM(ba.articulo_id::text), ''),
                    NULLIF(TRIM(a.numero::text), ''),
                    NULLIF(TRIM(src.articulo_numero::text), ''),
                    q.codigo_buscado
                )
            END AS sku_canonico
        FROM (SELECT $1::text AS codigo_buscado) q
        LEFT JOIN LATERAL (
            SELECT ing_inner.id
            FROM public.ingredientes ing_inner
            WHERE ing_inner.id::text = q.codigo_buscado
               OR TRIM(ing_inner.codigo::text) = q.codigo_buscado
            LIMIT 1
        ) ing ON true
        LEFT JOIN LATERAL (
            SELECT a_b.numero
            FROM public.articulos a_b
            WHERE NULLIF(TRIM(a_b.codigo_barras::text), '') = q.codigo_buscado
            LIMIT 1
        ) a_bar ON true
        LEFT JOIN LATERAL (
            SELECT ba_b.articulo_id
            FROM public.bunker_articulos ba_b
            WHERE NULLIF(TRIM(ba_b.codigo_barras::text), '') = q.codigo_buscado
            LIMIT 1
        ) ba_bar ON true
        LEFT JOIN LATERAL (
            SELECT a_inner.numero, a_inner.codigo_barras
            FROM public.articulos a_inner
            WHERE TRIM(a_inner.numero::text) = q.codigo_buscado
               OR TRIM(a_inner.codigo_barras::text) = q.codigo_buscado
            ORDER BY
               (TRIM(a_inner.numero::text) = q.codigo_buscado) DESC,
               (TRIM(a_inner.codigo_barras::text) = q.codigo_buscado) DESC
            LIMIT 1
        ) a ON true
        LEFT JOIN LATERAL (
            SELECT ba_inner.articulo_id, ba_inner.codigo_barras
            FROM public.bunker_articulos ba_inner
            WHERE TRIM(ba_inner.articulo_id::text) = q.codigo_buscado
               OR TRIM(ba_inner.codigo_barras::text) = q.codigo_buscado
               OR (a.numero IS NOT NULL AND TRIM(ba_inner.articulo_id::text) = TRIM(a.numero::text))
            ORDER BY
               (TRIM(ba_inner.articulo_id::text) = q.codigo_buscado) DESC,
               (TRIM(ba_inner.codigo_barras::text) = q.codigo_buscado) DESC
            LIMIT 1
        ) ba ON true
        LEFT JOIN LATERAL (
            SELECT src_inner.articulo_numero
            FROM public.stock_real_consolidado src_inner
            WHERE TRIM(src_inner.articulo_numero::text) = q.codigo_buscado
               OR TRIM(src_inner.codigo_barras::text) = q.codigo_buscado
            ORDER BY
               (TRIM(src_inner.articulo_numero::text) = q.codigo_buscado) DESC,
               (TRIM(src_inner.codigo_barras::text) = q.codigo_buscado) DESC
            LIMIT 1
        ) src ON true
    `;
    try {
        const r = await pgClient.query(sql, [raw]);
        const resuelto = (r.rows?.[0]?.sku_canonico ?? '').toString().trim();
        return resuelto || raw;
    } catch (e) {
        console.warn('⚠️ [PRESUPUESTOS-WRITE] normalizarArticuloASkuCanonico falló para ' + raw + ': ' + e.message);
        return raw;
    }
}

/**
 * Revierte (reintegra al stock) cualquier descuento de saldo de ingrediente previo
 * asociado a un presupuesto (usado al editar o anular/eliminar el presupuesto).
 * Nota: El DELETE sobre public.ingredientes_movimientos dispara trigger_actualizar_stock (ON DELETE),
 * devolviendo automáticamente los kilos a public.ingredientes.stock_actual.
 */
async function revertirMovimientosSaldoIngrediente(client, presupuestoId) {
    const patronObs = `SALDO PRESUPUESTO #${presupuestoId}:%`;
    const delMov = await client.query(
        `DELETE FROM public.ingredientes_movimientos WHERE observaciones LIKE $1 RETURNING id, ingrediente_id, kilos`,
        [patronObs]
    );
    await client.query(
        `DELETE FROM public.ingredientes_ajustes WHERE observacion LIKE $1`,
        [patronObs]
    );
    if (delMov.rowCount > 0) {
        console.log(`♻️ [SALDO-INGREDIENTE] Revertidos ${delMov.rowCount} movimientos de saldo de ingrediente para presupuesto #${presupuestoId}`);
    }
}

/**
 * Revierte de forma idempotente cualquier saldo neto negativo en colaborador_stock_satelite_movimientos
 * asociado a un presupuesto cuando éste se anula o da de baja lógica.
 * Nota: El INSERT en public.colaborador_stock_satelite_movimientos dispara trigger_actualizar_stock_satelite (BEFORE INSERT),
 * sumando automáticamente los kilos a public.colaborador_stock_satelite.stock_actual (sin UPDATE manual duplicado).
 */
async function revertirStockSatelitePorPresupuesto(client, presupuestoId, motivo = 'Anulación de presupuesto') {
    const netosRes = await client.query(`
        SELECT usuario_id, ingrediente_id, SUM(kilos) AS saldo_neto
        FROM public.colaborador_stock_satelite_movimientos
        WHERE presupuesto_id = $1
        GROUP BY usuario_id, ingrediente_id
        HAVING SUM(kilos) < -0.0001
    `, [presupuestoId]);

    for (const row of netosRes.rows) {
        const kilosDevolver = Math.abs(parseFloat(row.saldo_neto));
        await client.query(`
            INSERT INTO public.colaborador_stock_satelite_movimientos
                (usuario_id, ingrediente_id, kilos, tipo, presupuesto_id, observaciones)
            VALUES ($1, $2, $3, 'devolucion_venta', $4, $5)
        `, [
            row.usuario_id,
            row.ingrediente_id,
            kilosDevolver,
            presupuestoId,
            `Reversión automática (${motivo}) Presupuesto #${presupuestoId}`
        ]);
        console.log(`♻️ [STOCK-SATELITE] Revertidos ${kilosDevolver} kg de ingrediente ID ${row.ingrediente_id} (Usuario ${row.usuario_id}) por ${motivo} #${presupuestoId}`);
    }
}

/**
 * Cancela/limpia los registros 'En espera' en public.faltantes_pendientes_compra asociados a un presupuesto anulado.
 */
async function cancelarFaltantesPendientesPorPresupuesto(client, presupuestoId, motivo = 'Anulación de presupuesto') {
    const resFpc = await client.query(`
        UPDATE public.faltantes_pendientes_compra
        SET estado = 'Cancelado',
            nota = COALESCE(NULLIF(TRIM(nota), '') || ' | ', '') || $2
        WHERE id_presupuesto_local = $1
          AND estado = 'En espera'
    `, [presupuestoId, `Cancelado automáticamente (${motivo})`]);

    if (resFpc.rowCount > 0) {
        console.log(`🧹 [FALTANTES-COMPRA] Cancelados ${resFpc.rowCount} faltantes pendientes para presupuesto #${presupuestoId}`);
    }
}

/**
 * Unificación de Baja Lógica / Presupuesto Anulado (Micro-Etapa 5 - Flujo 3B):
 * 1. Pone activo = false, estado = 'Anulado' (o 'Anulado por el Cliente') e id_ruta = NULL.
 * 2. Revierte movimientos de saldo de ingrediente y stock satélite de colaborador.
 * 3. Cancela registros 'En espera' en faltantes_pendientes_compra.
 */
async function anularPresupuestoIntegral(client, presupuestoId, motivo = 'Anulación de presupuesto', estadoAnulado = 'Anulado') {
    const estadoFinal = (estadoAnulado && String(estadoAnulado).trim() === 'Anulado por el Cliente')
        ? 'Anulado por el Cliente'
        : 'Anulado';

    const updRes = await client.query(`
        UPDATE public.presupuestos
        SET activo = false,
            estado = $2,
            id_ruta = NULL,
            orden_entrega = NULL,
            fecha_asignacion_ruta = NULL,
            fecha_actualizacion = NOW()
        WHERE id = $1
        RETURNING *
    `, [presupuestoId, estadoFinal]);

    await revertirMovimientosSaldoIngrediente(client, presupuestoId);
    await revertirStockSatelitePorPresupuesto(client, presupuestoId, motivo);
    await cancelarFaltantesPendientesPorPresupuesto(client, presupuestoId, motivo);

    return updRes.rows[0] || null;
}

/**
 * Determina si una factura vinculada bloquea la edición de ítems/descuentos o la eliminación
 * directa del presupuesto (cubre facturas ARCA con CAE y comprobantes internos aprobados).
 */
function esFacturaBloqueantePresupuesto(factura) {
    if (!factura || typeof factura !== 'object') return false;
    const tieneCae = String(factura.cae || '').trim().length > 0;
    const estNorm = String(factura.estado || '').trim().toUpperCase();
    return tieneCae || ['APROBADA', 'APROBADA_LOCAL', 'EMITIDA', 'COMPLETADA'].includes(estNorm);
}

/**
 * Registra el descuento inmediato de stock de ingredientes para los renglones marcados
 * como es_saldo_ingrediente = true.
 * Nota: El INSERT en public.ingredientes_movimientos dispara trigger_actualizar_stock (ON INSERT),
 * descontando automáticamente los kilos de public.ingredientes.stock_actual.
 */
async function registrarMovimientosSaldoIngrediente(client, presupuestoId, detallesNormalizados) {
    for (const det of detallesNormalizados) {
        if (det.es_saldo_ingrediente && det.ingrediente_id_saldo && det.kilos_saldo > 0) {
            const kilosDescontar = Math.abs(parseFloat(det.kilos_saldo));
            const ingRes = await client.query(
                `SELECT id, nombre, COALESCE(stock_actual, 0) as stock_actual FROM public.ingredientes WHERE id = $1 FOR UPDATE`,
                [det.ingrediente_id_saldo]
            );
            if (ingRes.rows.length > 0) {
                const ing = ingRes.rows[0];
                const stockAnterior = parseFloat(ing.stock_actual) || 0;
                const stockNuevo = Number((stockAnterior - kilosDescontar).toFixed(4));
                const obs = `SALDO PRESUPUESTO #${presupuestoId}: Art. ${det.articulo} (${kilosDescontar} kg -> ${det.cantidad} u)`;

                // 1. Insertar registro en tabla de auditoría de ajustes
                await client.query(`
                    INSERT INTO public.ingredientes_ajustes
                    (fecha, ingrediente_id, usuario_id, stock_anterior, stock_nuevo, tipo_ajuste, observacion)
                    VALUES (NOW(), $1, NULL, $2, $3, 'ajuste_puntual', $4)
                `, [det.ingrediente_id_saldo, stockAnterior, stockNuevo, obs]);

                // 2. Insertar movimiento (el trigger_actualizar_stock descuenta de ingredientes.stock_actual)
                await client.query(`
                    INSERT INTO public.ingredientes_movimientos
                    (fecha, ingrediente_id, kilos, tipo, carro_id, observaciones, stock_anterior)
                    VALUES (NOW(), $1, $2, 'egreso', NULL, $3, $4)
                `, [det.ingrediente_id_saldo, -kilosDescontar, obs, stockAnterior]);

                console.log(`⚖️ [SALDO-INGREDIENTE] Descontados ${kilosDescontar} kg de "${ing.nombre}" (ID ${ing.id}) por Presupuesto #${presupuestoId}. Stock: ${stockAnterior} -> ${stockNuevo}`);
            }
        }
    }
}

/**
 * Crear nuevo presupuesto con encabezado + detalles
 * Transacción corta + guardas de concurrencia + PUSH AUTOMÁTICO A SHEETS
 */
const crearPresupuesto = async (req, res) => {
    const requestId = `REQ-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    console.log(`🔍 [PRESUPUESTOS-WRITE] ${requestId} - Iniciando creación de presupuesto...`);

    // Si está corriendo el motor de sincronización, respondemos rápido para no colgar el front
    if (isSyncRunning()) {
        console.log(`⏳ [PRESUPUESTOS-WRITE] ${requestId} - Rechazado: SYNC en curso`);
        return res.status(503).json({
            success: false,
            error: 'Sincronización en curso. Intente nuevamente en unos segundos.',
            code: 'SYNC_IN_PROGRESS',
            requestId,
            timestamp: new Date().toISOString()
        });
    }

    const idempotencyKey = req.headers['idempotency-key'];

    let client; // pg client para transacción
    markWriteStart();
    try {
        const {
            id_cliente,
            fecha,
            fecha_entrega,
            agente,
            tipo_comprobante,
            nota,
            estado,
            punto_entrega,
            descuento = 0,
            secuencia,
            detalles = [],
            estado_logistico, // NUEVO: Para integración logística
            informe_generado, // NUEVO: Para respetar panel de debug
            origen_facturacion, // NUEVO FASE 2: Ruta Inversa
            origen_punto_venta,
            origen_numero_factura,
            detalles_sin_stock = [],
            usar_precios_bunker = false
        } = req.body;

        console.log(`📋 [PRESUPUESTOS-WRITE] ${requestId} - Datos recibidos:`, {
            id_cliente, fecha, tipo_comprobante, detalles_count: detalles.length, idempotencyKey, estado_logistico
        });

        // Validaciones básicas rápidas
        if (!id_cliente) {
            // ... (skip identical lines until INSERT)
            // We need to target the INSERT query block specifically.
            // Since I can't use "..." effectively for large skips in replace_file_content with a single chunk if I want to edit multiple places, I will do it in chunks or separate calls.
            // Actually, I should use separate calls for transparency and safety.
            // Call 1: Update Create destructuring.
            // Call 2: Update Create INSERT.
            // Call 3: Update Edit destructuring.
            // Call 4: Update Edit UPDATE logic.
            // This is safer.
            // So I will cancel this chunk and do granular replacements.

            console.log(`❌ [PRESUPUESTOS-WRITE] ${requestId} - ID cliente requerido`);
            return res.status(400).json({
                success: false,
                error: 'ID de cliente es requerido',
                requestId,
                timestamp: new Date().toISOString()
            });
        }

        if (!detalles || detalles.length === 0) {
            console.log(`❌ [PRESUPUESTOS-WRITE] ${requestId} - Detalles requeridos`);
            return res.status(400).json({
                success: false,
                error: 'Al menos un detalle de artículo es requerido',
                requestId,
                timestamp: new Date().toISOString()
            });
        }

        // Preparar normalizados
        const presupuestoId = generatePresupuestoId();
        const fechaNormalizada = normalizeDate(fecha || new Date());
        const fechaEntregaNormalizada = fecha_entrega ? normalizeDate(fecha_entrega) : null;
        const descuentoNormalizado = normalizeDescuentoDecimal(descuento);
        const estadoNormalizado = (typeof estado === 'string' && estado.trim()) ? estado.trim() : 'Presupuesto/Orden';

        console.log(`📋 [PRESUPUESTOS-WRITE] ${requestId} - IDs/fechas listos:`, {
            presupuestoId, fechaNormalizada, fechaEntregaNormalizada, descuentoNormalizado
        });

        let notaFinal = (nota || '').toString();

        // ===== Transacción corta para header + detalles =====
        client = await req.db.connect();
        try {
            await client.query('BEGIN');
            // Evitar esperas largas por bloqueos
            await client.query("SET LOCAL lock_timeout TO '5s'");
            await client.query("SET LOCAL statement_timeout TO '15s'");

            // VALIDACIÓN FASE 2: Bloquear Ordenes de Retiro duplicadas
            const isRetiro = (tipo_comprobante === 'Orden de Retiro' || estado === 'Orden de Retiro' || estado === 'Administrativa NC');
            const pVentaStr = (origen_punto_venta || '').toString().trim();
            const nFacturaStr = (origen_numero_factura || '').toString().trim();

            if (isRetiro && pVentaStr && nFacturaStr) {
                const checkDupQuery = `
                    SELECT id, id_presupuesto_ext, fecha 
                    FROM presupuestos 
                    WHERE origen_punto_venta = $1 
                      AND origen_numero_factura = $2 
                      AND (tipo_comprobante = 'Orden de Retiro' OR estado = 'Orden de Retiro' OR estado = 'Administrativa NC')
                      AND activo = true
                      AND estado != 'ANULADO'
                    LIMIT 1
                `;
                const dupResult = await client.query(checkDupQuery, [pVentaStr, nFacturaStr]);
                if (dupResult.rows.length > 0) {
                    throw new Error(`Ya existe una Orden de Retiro activa (ID: ${dupResult.rows[0].id_presupuesto_ext}) asociada al Puesto ${pVentaStr} y Factura ${nFacturaStr}.`);
                }
                console.log(`✅ [PRESUPUESTOS-WRITE] Validación de duplicidad superada para PV: ${pVentaStr}, Factura: ${nFacturaStr}`);
            }

            let resolvedOrigenFacturacion = origen_facturacion || 'PENDIENTE';
            if (isRetiro && nFacturaStr && resolvedOrigenFacturacion === 'PENDIENTE') {
                const pVentaInt = (pVentaStr && /^\d+$/.test(String(pVentaStr).trim())) ? parseInt(pVentaStr, 10) : null;
                const nFacturaInt = parseInt(nFacturaStr, 10);
                if (!isNaN(nFacturaInt)) {
                    const checkFacturadorQuery = `
                        SELECT 1
                        FROM public.factura_facturas f
                        WHERE ((($1::int IS NULL OR f.pto_vta = $1::int) AND f.cbte_nro = $2) OR f.presupuesto_id = $2)
                          AND f.estado != 'BORRADOR'
                        UNION ALL
                        SELECT 1
                        FROM public.presupuestos p_orig
                        WHERE p_orig.id = $2
                          AND (p_orig.factura_id IS NOT NULL OR p_orig.origen_facturacion IN ('LAMDA', 'AFIP/ARCA', 'LAMDA INTERNO', 'DIFERIDO'))
                        LIMIT 1
                    `;
                    const checkFactResult = await client.query(checkFacturadorQuery, [pVentaInt, nFacturaInt]);
                    resolvedOrigenFacturacion = checkFactResult.rows.length > 0 ? 'LAMDA' : 'LOMASOFT';
                    console.log(`[HERENCIA-VENTAS] Resuelto Origen Facturador en CREATE (Trazabilidad Dual): ${resolvedOrigenFacturacion} para PV-${pVentaStr || 'N/A'} Fact/ID-${nFacturaStr}`);
                }
            }


            // Proceso de transición legacy a Google Sheets retirado (Micro-Etapa 6: sin consulta a presupuestos_config)
            const configHojaUrl = null;

            // Insertar encabezado en BD
            const insertHeaderQuery = `
                INSERT INTO presupuestos 
                (id_presupuesto_ext, id_cliente, fecha, fecha_entrega, agente, tipo_comprobante, 
                nota, estado, informe_generado, punto_entrega, descuento, secuencia, activo, hoja_nombre, hoja_url, usuario_id, estado_logistico, origen_facturacion, origen_punto_venta, origen_numero_factura, usar_precios_bunker)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, true, NULL, $13, $14, $15, $16, $17, $18, $19)
                RETURNING *
            `;

            const headerResult = await client.query(insertHeaderQuery, [
                presupuestoId,
                id_cliente,
                fechaNormalizada,
                fechaEntregaNormalizada,
                agente || '',
                tipo_comprobante || 'Factura',
                notaFinal,
                estadoNormalizado,
                informe_generado || 'Pendiente', // Respetar payload o default
                punto_entrega || '',
                descuentoNormalizado,
                (secuencia && secuencia.trim()) ? secuencia.trim() : (estadoNormalizado === 'Sin Confirmar' ? 'Standby' : 'Imprimir'),
                configHojaUrl,
                1, // usuario_id
                estado_logistico || null, // NUEVO: Se guarda lo que viene del front
                resolvedOrigenFacturacion, // NUEVO FASE 2: Resuelto iterativamente
                pVentaStr,
                nFacturaStr,
                usar_precios_bunker === true || usar_precios_bunker === 'true'
            ]);

            const presupuestoBD = headerResult.rows[0];
            console.log(`✅[PRESUPUESTOS - WRITE] ${requestId} - Encabezado registrado: ID = ${presupuestoBD.id} `);
            console.log(`✅[PRESUPUESTO] Creando presupuesto nuevo, forzando secuencia = 'Imprimir', id_presupuesto: ${presupuestoId} `);

            // Helpers numéricos locales para cálculos

            // Busca el costo unitario por código de barras, SKU/numero, artículo Búnker o ingrediente (Micro-Etapa 1: Lectura Dual)
            async function obtenerCostoUnitarioPorBarcode(pgClient, codigoBarras) {
                const cb = (codigoBarras ?? '').toString().trim();
                if (!cb) return 0;
                const sql = `
        SELECT COALESCE(
            NULLIF(pa.costo, 0),
            NULLIF(ba.costo_base, 0),
            NULLIF(ing.costo_patron, 0),
            pa.costo,
            ba.costo_base,
            ing.costo_patron,
            0
        ) AS costo
        FROM (SELECT $1::text AS codigo_buscado) q
        LEFT JOIN LATERAL (
            SELECT a_inner.numero, a_inner.codigo_barras
            FROM public.articulos a_inner
            WHERE TRIM(a_inner.codigo_barras)::text = q.codigo_buscado
               OR TRIM(a_inner.numero)::text = q.codigo_buscado
            ORDER BY (TRIM(a_inner.codigo_barras)::text = q.codigo_buscado) DESC
            LIMIT 1
        ) a ON true
        LEFT JOIN LATERAL (
            SELECT ba_inner.articulo_id, ba_inner.costo_base
            FROM public.bunker_articulos ba_inner
            WHERE TRIM(ba_inner.codigo_barras::text) = q.codigo_buscado
               OR TRIM(ba_inner.articulo_id::text) = q.codigo_buscado
               OR (a.numero IS NOT NULL AND TRIM(ba_inner.articulo_id::text) = TRIM(a.numero))
            ORDER BY
               (TRIM(ba_inner.codigo_barras::text) = q.codigo_buscado) DESC,
               (TRIM(ba_inner.articulo_id::text) = q.codigo_buscado) DESC
            LIMIT 1
        ) ba ON true
        LEFT JOIN LATERAL (
            SELECT pa_inner.costo
            FROM public.precios_articulos pa_inner
            WHERE TRIM(pa_inner.articulo)::text = q.codigo_buscado
               OR (a.numero IS NOT NULL AND TRIM(pa_inner.articulo)::text = TRIM(a.numero))
               OR (ba.articulo_id IS NOT NULL AND TRIM(pa_inner.articulo)::text = TRIM(ba.articulo_id::text))
            LIMIT 1
        ) pa ON true
        LEFT JOIN LATERAL (
            SELECT ing_inner.costo_patron
            FROM public.ingredientes ing_inner
            WHERE a.numero IS NULL
              AND ba.articulo_id IS NULL
              AND (ing_inner.id::text = q.codigo_buscado OR TRIM(ing_inner.codigo::text) = q.codigo_buscado)
            LIMIT 1
        ) ing ON true
    `;
                try {
                    const r = await pgClient.query(sql, [cb]);
                    const costo = r.rows?.[0]?.costo;
                    return normalizeNumber(costo);
                } catch (e) {
                    console.warn('⚠️ [PRESUPUESTOS-WRITE] ' + requestId + ' - lookup costo falló para barcode ' + cb + ': ' + e.message);
                    return 0;
                }
            }


            function round2(valor) {
                const n = Number(valor);
                return Math.round((n + Number.EPSILON) * 100) / 100;
            }
            function toAlicuotaDecimal(valor) {
                const v = parseFloat(valor);
                if (!Number.isFinite(v) || v < 0) return 0;
                return v > 1 ? v / 100 : v;
            }

            // Generar IDs para detalles y CALCULAR campos según mapa A–N

            // === construir detallesNormalizados (usa obtenerCostoUnitarioPorBarcode) ===
            const detallesNormalizados = [];
            const detallesInput = Array.isArray(detalles) ? detalles : [];

            for (const det of detallesInput) {
                const cantidad = normalizeNumber(det.cantidad || 0);          // D
                const netoUnit = normalizeNumber(det.valor1 || 0);            // E
                const alicDec = toAlicuotaDecimal(det.iva1 || 0);            // K (decimal)
                const ivaUnit = round2(netoUnit * alicDec);                  // G = E × K
                const brutoUnit = round2(netoUnit + ivaUnit);                 // F = E + G

                const netoTotal = round2(cantidad * netoUnit);               // L
                const ivaTotal = round2(cantidad * ivaUnit);                // N
                const brutoTotal = round2(netoTotal + ivaTotal);              // M

                const barcodeInput = (det.articulo || '').toString().trim();
                const skuCanonico = await normalizarArticuloASkuCanonico(client, barcodeInput, det);
                const costoUnit = await obtenerCostoUnitarioPorBarcode(client, skuCanonico); // costo por SKU canónico / barcode
                const descAdicional = normalizeNumber(det.descuento_adicional || 0);

                // LOG ANTES - Mapeo actual detectado
                console.log(`🔍[CAMP - MAPPING - ANTES] ${requestId} - CAMP2 <= brutoUnit, CAMP3 <= alicDec, CAMP4 <= netoTotal, CAMP5 <= brutoTotal, CAMP6 <= ivaTotal, descAdic=${descAdicional}`);

                detallesNormalizados.push({
                    id_presupuesto_ext: presupuestoId,
                    articulo: skuCanonico,
                    cantidad,
                    valor1: netoUnit,                 // E
                    precio1: brutoUnit,               // F (con IVA)
                    iva1: ivaUnit,                    // G (monto unitario)
                    diferencia: round2(brutoUnit - costoUnit), // H = Precio1 - Costo
                    camp1: netoUnit,                  // I (sin cambio)
                    camp2: alicDec,                   // K (era camp3) - CORRIMIENTO
                    camp3: netoTotal,                 // L (era camp4) - CORRIMIENTO  
                    camp4: brutoTotal,                // M (era camp5) - CORRIMIENTO
                    camp5: ivaTotal,                  // N (era camp6) - CORRIMIENTO
                    camp6: null,                      // Sin uso (era ivaTotal)
                    descuento_adicional: descAdicional,
                    es_saldo_ingrediente: Boolean(det.es_saldo_ingrediente),
                    ingrediente_id_saldo: det.ingrediente_id_saldo ? parseInt(det.ingrediente_id_saldo, 10) : null,
                    kilos_saldo: det.kilos_saldo ? normalizeNumber(det.kilos_saldo) : null
                });

                // LOG DESPUÉS - Mapeo efectivo aplicado
                console.log(`✅[CAMP - MAPPING - DESPUES] ${requestId} - CAMP2 <= alicDec, CAMP3 <= netoTotal, CAMP4 <= brutoTotal, CAMP5 <= ivaTotal, CAMP6 <= null`);
            }

            const insertDetalleQuery = `
                INSERT INTO presupuestos_detalles 
                (id_presupuesto, id_presupuesto_ext, articulo, cantidad, valor1, precio1, iva1,
                 diferencia, camp1, camp2, camp3, camp4, camp5, camp6, descuento_adicional,
                 es_saldo_ingrediente, ingrediente_id_saldo, kilos_saldo, fecha_actualizacion)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, NOW())
            `;
            let detallesInsertados = 0;
            for (const detalle of detallesNormalizados) {
                console.log(`[PUT - DET] Insertando detalle ${detallesInsertados + 1}/${detallesNormalizados.length}: articulo=${detalle.articulo}`);
                await client.query(insertDetalleQuery, [
                    presupuestoBD.id,
                    detalle.id_presupuesto_ext,
                    detalle.articulo,
                    detalle.cantidad,
                    detalle.valor1,
                    detalle.precio1,
                    detalle.iva1,
                    // Corrección de mapeo según especificación del usuario
                    detalle.diferencia, // diferencia (H)
                    detalle.camp1,      // camp1 ↔ Camp2
                    detalle.camp2,      // camp2 ↔ Camp3
                    detalle.camp3,      // camp3 ↔ Camp4
                    detalle.camp4,      // camp4 ↔ Camp5 (columna M)
                    detalle.camp5,      // camp5 ↔ Camp6 (columna N)
                    detalle.camp6,      // camp6 ↔ Condicion (columna O)
                    detalle.descuento_adicional,
                    detalle.es_saldo_ingrediente,
                    detalle.ingrediente_id_saldo,
                    detalle.kilos_saldo
                ]);
                detallesInsertados++;
            }

            // Descontar inmediatamente del stock de ingredientes los renglones con saldo de ingrediente (si el presupuesto no nace anulado)
            if (!['Anulado', 'ANULADO', 'Cancelado'].includes(estadoNormalizado)) {
                await registrarMovimientosSaldoIngrediente(client, presupuestoBD.id, detallesNormalizados);
            }

            // Insertar faltantes de stock en tabla auxiliar
            if (detalles_sin_stock && detalles_sin_stock.length > 0) {
                const insertFaltanteQuery = `
                    INSERT INTO presupuestos_articulos_sin_stock
                    (id_presupuesto, articulo, descripcion, cantidad, motivo_falta, fecha_registro)
                    VALUES ($1, $2, $3, $4, $5, NOW())
                `;
                console.log(`[POST - SIN-STOCK] Insertando ${detalles_sin_stock.length} faltantes para el presupuesto ${presupuestoBD.id}`);
                for (const faltante of detalles_sin_stock) {
                    const skuFaltante = await normalizarArticuloASkuCanonico(client, faltante.articulo, faltante);
                    await client.query(insertFaltanteQuery, [
                        presupuestoBD.id,
                        skuFaltante,
                        faltante.descripcion || '',
                        faltante.cantidad || 0,
                        faltante.motivo_falta || 'Sin Stock en mostrador'
                    ]);
                }
            }

            await client.query('COMMIT');

            console.log(`✅ [PRESUPUESTOS-WRITE] ${requestId} - Transacción OK. Presupuesto creado: ${presupuestoId}`);

            // ===== PUENTE AUTOMÁTICO LOCAL→JIT (FIRE-AND-FORGET POST-COMMIT) =====
            // Disparar push automático en segundo plano SIN esperar respuesta
            setImmediate(() => {
                pushToSheetsFireAndForget(presupuestoId, detallesNormalizados.length, requestId, req.db);
            });

            // Respuesta exitosa INMEDIATA (sin esperar Google Sheets)
            return res.status(201).json({
                success: true,
                data: {
                    id: presupuestoBD.id,
                    id_presupuesto: presupuestoId,
                    estado: presupuestoBD.estado,
                    detalles_count: detallesNormalizados.length,
                    created_at: presupuestoBD.fecha_actualizacion
                },
                message: 'Presupuesto creado exitosamente en BD local',
                requestId,
                idempotencyKey,
                timestamp: new Date().toISOString()
            });

        } catch (dbErr) {
            // Rollback si algo falló dentro de la transacción
            try { await client.query('ROLLBACK'); } catch (_) { }
            console.error(`❌ [PRESUPUESTOS-WRITE] ${requestId} - Error en transacción:`, dbErr);

            // Códigos útiles: 55P03 (lock_not_available), 57014 (query_canceled por timeout)
            const msg = (dbErr && dbErr.message) ? dbErr.message : '';
            if (dbErr.code === '55P03' || /lock timeout/i.test(msg)) {
                return res.status(503).json({
                    success: false,
                    error: 'Recurso bloqueado por proceso de sincronización. Intente nuevamente en breve.',
                    code: 'LOCK_TIMEOUT',
                    requestId,
                    timestamp: new Date().toISOString()
                });
            }
            if (dbErr.code === '57014' || /statement timeout/i.test(msg)) {
                return res.status(503).json({
                    success: false,
                    error: 'La operación superó el tiempo máximo permitido. Intente nuevamente.',
                    code: 'STATEMENT_TIMEOUT',
                    requestId,
                    timestamp: new Date().toISOString()
                });
            }

            return res.status(500).json({
                success: false,
                error: 'Error interno al crear presupuesto',
                message: msg,
                requestId,
                timestamp: new Date().toISOString()
            });
        } finally {
            if (client) client.release();
        }

    } catch (error) {
        console.error(`❌ [PRESUPUESTOS-WRITE] ${requestId} - Error general:`, error);
        return res.status(500).json({
            success: false,
            error: 'Error interno al crear presupuesto',
            message: error.message,
            requestId,
            timestamp: new Date().toISOString()
        });
    } finally {
        markWriteEnd();
    }
};



/**
 * Editar presupuesto existente (cabecera + detalles opcionales)
 */
const editarPresupuesto = async (req, res) => {
    const requestId = `REQ-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    console.log(`🔍 [PRESUPUESTOS-WRITE] ${requestId} - Iniciando edición de presupuesto...`);

    if (isSyncRunning()) {
        console.log(`⏳ [PRESUPUESTOS-WRITE] ${requestId} - Rechazado: SYNC en curso`);
        return res.status(503).json({
            success: false,
            error: 'Sincronización en curso. Intente nuevamente en unos segundos.',
            code: 'SYNC_IN_PROGRESS',
            requestId,
            timestamp: new Date().toISOString()
        });
    }

    let client; // pg client para transacción
    markWriteStart();

    try {
        const { id } = req.params;
        const {
            agente,
            nota,
            punto_entrega,
            descuento,
            fecha_entrega,
            detalles,
            // NUEVOS: Campos del encabezado que faltaban
            tipo_comprobante,
            estado,
            id_cliente,
            fecha,
            secuencia,
            estado_logistico, // NUEVO
            informe_generado,  // NUEVO
            origen_facturacion, // NUEVO FASE 2
            origen_punto_venta, // NUEVO FASE 2
            origen_numero_factura, // NUEVO FASE 2
            metodo_retiro, // NUEVO FASE 2
            chk_tramite_administrativo, // NUEVO FASE 2
            detalles_sin_stock = [],
            usar_precios_bunker
        } = req.body;

        console.log(`📋 [PRESUPUESTOS-WRITE] ${requestId} - Editando presupuesto ID: ${id}`);
        console.log(`📋 [PRESUPUESTOS-WRITE] ${requestId} - Datos recibidos para edición:`, req.body);

        // Bloqueo Standby / Pausado de Nodos antes de cambiar estado/secuencia desde Edición
        const solicitaSalidaStandby = (estado !== undefined && String(estado).trim() !== 'Standby') ||
            (secuencia !== undefined && String(secuencia).trim() !== 'Standby');
        if (solicitaSalidaStandby) {
            const chkNodoWrite = await req.db.query(
                `SELECT npv.id, npv.codigo_pedido, npv.estado_operativo, npv.medio_pago,
                        npv.impactado_cta_cte_pago, npv.estado_pago
                 FROM public.presupuestos p
                 JOIN public.nodos_pedidos_vecinos npv ON (npv.presupuesto_id_local = p.id OR npv.codigo_pedido = p.id_presupuesto_ext)
                 WHERE p.id = $1::int
                 LIMIT 1`,
                [parseInt(id)]
            );
            if (chkNodoWrite.rows.length > 0) {
                const nlW = chkNodoWrite.rows[0];
                const estOpW = String(nlW.estado_operativo || '').toUpperCase();
                const medW = String(nlW.medio_pago || 'TRANSFERENCIA').toUpperCase();
                const estPW = String(nlW.estado_pago || '').toUpperCase();
                const esPagoImpW = Boolean(nlW.impactado_cta_cte_pago) || ['CONCILIADO_BANCO_LAMDA', 'COBRADO_EFECTIVO_GESTOR'].includes(estPW);
                if (estOpW === 'SUSPENDIDO_NODO' || (medW !== 'EFECTIVO' && !esPagoImpW)) {
                    markWriteEnd();
                    return res.status(409).json({
                        success: false,
                        error: estOpW === 'SUSPENDIDO_NODO'
                            ? `El pedido ${nlW.codigo_pedido} está pausado por el Nodo y permanece en Standby.`
                            : `El pedido ${nlW.codigo_pedido} está en Standby esperando acreditación bancaria y no puede liberarse desde edición.`,
                        code: 'NODO_STANDBY_LOCK',
                        requestId
                    });
                }
            }
        }

        // Bloqueo por Doble Candado Adaptativo si desde edición se intenta avanzar secuencia antes de liberar crédito
        if (secuencia !== undefined && ['Armar_Pedido', 'Pedido_Listo', 'Retira_Deposito'].includes(String(secuencia).trim())) {
            const { asegurarEsquemaCreditoAnticipado } = require('../../shared/creditoAnticipadoSchemaHelper');
            await asegurarEsquemaCreditoAnticipado(req.db);
            const chkCredW = await req.db.query(
                `SELECT id, estado_liberacion_credito
                 FROM public.presupuestos
                 WHERE id = $1::int
                   AND estado_liberacion_credito = 'PENDIENTE_LIBERACION'
                 LIMIT 1`,
                [parseInt(id)]
            );
            if (chkCredW.rows.length > 0) {
                markWriteEnd();
                return res.status(409).json({
                    success: false,
                    code: 'CREDITO_PENDIENTE_LIBERACION',
                    error: `El presupuesto #${id} espera acreditación de transferencia o autorización de Dirección antes de pasar a "${String(secuencia).trim()}".`,
                    requestId
                });
            }
        }

        // Helpers numéricos locales para cálculos (copiados del POST)
        function round2(valor) {
            const n = Number(valor);
            return Math.round((n + Number.EPSILON) * 100) / 100;
        }
        function toAlicuotaDecimal(valor) {
            const v = parseFloat(valor);
            if (!Number.isFinite(v) || v < 0) return 0;
            return v > 1 ? v / 100 : v;
        }

        // Busca el costo unitario por código de barras, SKU/numero, artículo Búnker o ingrediente (Micro-Etapa 1: Lectura Dual)
        async function obtenerCostoUnitarioPorBarcode(pgClient, codigoBarras) {
            const cb = (codigoBarras ?? '').toString().trim();
            if (!cb) return 0;
            const sql = `
                SELECT COALESCE(
                    NULLIF(pa.costo, 0),
                    NULLIF(ba.costo_base, 0),
                    NULLIF(ing.costo_patron, 0),
                    pa.costo,
                    ba.costo_base,
                    ing.costo_patron,
                    0
                ) AS costo
                FROM (SELECT $1::text AS codigo_buscado) q
                LEFT JOIN LATERAL (
                    SELECT a_inner.numero, a_inner.codigo_barras
                    FROM public.articulos a_inner
                    WHERE TRIM(a_inner.codigo_barras)::text = q.codigo_buscado
                       OR TRIM(a_inner.numero)::text = q.codigo_buscado
                    ORDER BY (TRIM(a_inner.codigo_barras)::text = q.codigo_buscado) DESC
                    LIMIT 1
                ) a ON true
                LEFT JOIN LATERAL (
                    SELECT ba_inner.articulo_id, ba_inner.costo_base
                    FROM public.bunker_articulos ba_inner
                    WHERE TRIM(ba_inner.codigo_barras::text) = q.codigo_buscado
                       OR TRIM(ba_inner.articulo_id::text) = q.codigo_buscado
                       OR (a.numero IS NOT NULL AND TRIM(ba_inner.articulo_id::text) = TRIM(a.numero))
                    ORDER BY
                       (TRIM(ba_inner.codigo_barras::text) = q.codigo_buscado) DESC,
                       (TRIM(ba_inner.articulo_id::text) = q.codigo_buscado) DESC
                    LIMIT 1
                ) ba ON true
                LEFT JOIN LATERAL (
                    SELECT pa_inner.costo
                    FROM public.precios_articulos pa_inner
                    WHERE TRIM(pa_inner.articulo)::text = q.codigo_buscado
                       OR (a.numero IS NOT NULL AND TRIM(pa_inner.articulo)::text = TRIM(a.numero))
                       OR (ba.articulo_id IS NOT NULL AND TRIM(pa_inner.articulo)::text = TRIM(ba.articulo_id::text))
                    LIMIT 1
                ) pa ON true
                LEFT JOIN LATERAL (
                    SELECT ing_inner.costo_patron
                    FROM public.ingredientes ing_inner
                    WHERE a.numero IS NULL
                      AND ba.articulo_id IS NULL
                      AND (ing_inner.id::text = q.codigo_buscado OR TRIM(ing_inner.codigo::text) = q.codigo_buscado)
                    LIMIT 1
                ) ing ON true
            `;
            try {
                const r = await pgClient.query(sql, [cb]);
                const costo = r.rows?.[0]?.costo;
                return normalizeNumber(costo);
            } catch (e) {
                console.warn('⚠️ [PRESUPUESTOS-WRITE] ' + requestId + ' - lookup costo falló para barcode ' + cb + ': ' + e.message);
                return 0;
            }
        }

        // ===== Transacción para cabecera + detalles =====
        client = await req.db.connect();
        try {
            await client.query('BEGIN');
            // Evitar esperas largas por bloqueos
            await client.query("SET LOCAL lock_timeout TO '5s'");
            await client.query("SET LOCAL statement_timeout TO '15s'");

            // Resolver identificador: numérico vs externo
            const isNumericId = /^\d+$/.test(id);
            let campo, valor;

            if (isNumericId) {
                campo = 'id (numérico)';
                valor = parseInt(id);
            } else {
                campo = 'id_presupuesto_ext (externo)';
                valor = id;
            }

            console.log(`[PUT] Resolver ID`, { raw: id, campo, valor });

            // Buscar presupuesto usando el campo resuelto
            let checkQuery, queryParams;

            if (isNumericId) {
                checkQuery = `
                    SELECT * FROM presupuestos 
                    WHERE (id = $1 OR id_presupuesto_ext = $2) 
                    AND activo = true
                `;
                queryParams = [parseInt(id), id];
            } else {
                checkQuery = `
                    SELECT * FROM presupuestos 
                    WHERE id_presupuesto_ext = $1 
                    AND activo = true
                `;
                queryParams = [id];
            }

            const checkResult = await client.query(checkQuery, queryParams);

            if (checkResult.rows.length === 0) {
                console.warn(`[PUT] No se encontró presupuesto`, { campo, valor });
                return res.status(404).json({
                    success: false,
                    error: 'Presupuesto no encontrado o no se puede editar',
                    requestId,
                    timestamp: new Date().toISOString()
                });
            }

            const presupuesto = checkResult.rows[0];
            console.log(`[PUT] Presupuesto encontrado`, { id: presupuesto.id });

            // INYECCIÓN: Sincronización Inteligente & Bloqueo Fiscal
            const facturaQuery = `
                SELECT id, estado, cae, cliente_id 
                FROM factura_facturas 
                WHERE presupuesto_id = $1
                ORDER BY id DESC LIMIT 1
            `;
            const facturaResult = await client.query(facturaQuery, [presupuesto.id]);
            const facturaVinculada = facturaResult.rows[0];

            let hasFiscalLock = false;
            let doSmartSync = false;
            let msgFiscalLock = '';

            if (facturaVinculada) {
                if (esFacturaBloqueantePresupuesto(facturaVinculada)) {
                    hasFiscalLock = true;
                    const etiquetaBloqueo = facturaVinculada.cae
                        ? `CAE ${facturaVinculada.cae}`
                        : (String(facturaVinculada.estado || '').trim().toUpperCase() === 'APROBADA_LOCAL'
                            ? 'Factura Interna aprobada'
                            : 'Factura emitida/aprobada');
                    msgFiscalLock = `Cabecera actualizada. Ítems y descuento congelados por tener factura vinculada (${etiquetaBloqueo}).`;
                    console.log(`🔒 [FISCAL-LOCK] Presupuesto ${presupuesto.id} bloqueado parcialmente por Factura ${facturaVinculada.id} (${etiquetaBloqueo})`);
                } else if (!facturaVinculada.cae && ['BORRADOR', 'RECHAZADA'].includes(facturaVinculada.estado)) {
                    doSmartSync = true;
                    console.log(`🔄 [SMART-SYNC] Presupuesto ${presupuesto.id} vinculado a Factura Borrador ${facturaVinculada.id}`);
                }
            }

            // Construir actualización dinámica de cabecera
            const updates = [];
            const params = [];
            let paramCount = 0;

            if (agente !== undefined) {
                paramCount++;
                updates.push(`agente = $${paramCount}`);
                params.push(agente);
            }

            if (nota !== undefined) {
                paramCount++;
                updates.push(`nota = $${paramCount}`);
                params.push(nota.toString());
            }

            if (punto_entrega !== undefined) {
                paramCount++;
                updates.push(`punto_entrega = $${paramCount}`);
                params.push(punto_entrega);
            }

            if (descuento !== undefined && !hasFiscalLock) {
                paramCount++;
                updates.push(`descuento = $${paramCount}`);
                params.push(normalizeDescuentoDecimal(descuento));
            } else if (descuento !== undefined && hasFiscalLock) {
                console.log(`🔒 [FISCAL-LOCK] Descuento ignorado por bloqueo fiscal`);
            }

            if (fecha_entrega !== undefined) {
                paramCount++;
                updates.push(`fecha_entrega = $${paramCount}`);
                params.push(fecha_entrega ? normalizeDate(fecha_entrega) : null);
            }

            // NUEVOS: Campos del encabezado que faltaban
            if (tipo_comprobante !== undefined) {
                paramCount++;
                updates.push(`tipo_comprobante = $${paramCount}`);
                params.push(tipo_comprobante);
            }

            const esEstadoAnuladoEdit = estado !== undefined && ['ANULADO', 'ANULADO POR EL CLIENTE', 'CANCELADO'].includes(String(estado).trim().toUpperCase());
            if (estado !== undefined) {
                const estadoNormEdit = esEstadoAnuladoEdit
                    ? (String(estado).trim() === 'Anulado por el Cliente' ? 'Anulado por el Cliente' : 'Anulado')
                    : estado;
                paramCount++;
                updates.push(`estado = $${paramCount}`);
                params.push(estadoNormEdit);

                if (esEstadoAnuladoEdit) {
                    updates.push('activo = false');
                    updates.push('id_ruta = NULL');
                    updates.push('orden_entrega = NULL');
                    updates.push('fecha_asignacion_ruta = NULL');
                }
            }

            if (id_cliente !== undefined) {
                paramCount++;
                updates.push(`id_cliente = $${paramCount}`);
                params.push(id_cliente);
            }

            if (fecha !== undefined) {
                paramCount++;
                updates.push(`fecha = $${paramCount}`);
                params.push(fecha ? normalizeDate(fecha) : null);
            }

            // NUEVOS CAMPOS SOPORTADOS EN EDICIÓN
            if (estado_logistico !== undefined) {
                paramCount++;
                updates.push(`estado_logistico = $${paramCount}`);
                params.push(estado_logistico);
            }

            if (informe_generado !== undefined) {
                paramCount++;
                updates.push(`informe_generado = $${paramCount}`);
                params.push(informe_generado);
            }

            if (origen_facturacion !== undefined) {
                let resolvedOrigenEdit = origen_facturacion;
                const finalPuntoVenta = origen_punto_venta !== undefined ? origen_punto_venta : presupuesto.origen_punto_venta;
                const finalNumeroFactura = origen_numero_factura !== undefined ? origen_numero_factura : presupuesto.origen_numero_factura;
                const isRetiroEdit = (tipo_comprobante === 'Orden de Retiro' || estado === 'Orden de Retiro' || estado === 'Administrativa NC') || (presupuesto.tipo_comprobante === 'Orden de Retiro' || presupuesto.estado === 'Orden de Retiro' || presupuesto.estado === 'Administrativa NC');
                
                if (isRetiroEdit && finalNumeroFactura && (origen_facturacion === 'PENDIENTE' || !origen_facturacion)) {
                    const pVentaInt = (finalPuntoVenta && /^\d+$/.test(String(finalPuntoVenta).trim())) ? parseInt(finalPuntoVenta, 10) : null;
                    const nFacturaInt = parseInt(finalNumeroFactura, 10);
                    if (!isNaN(nFacturaInt)) {
                        const checkFacturadorQuery = `
                            SELECT 1
                            FROM public.factura_facturas f
                            WHERE ((($1::int IS NULL OR f.pto_vta = $1::int) AND f.cbte_nro = $2) OR f.presupuesto_id = $2)
                              AND f.estado != 'BORRADOR'
                            UNION ALL
                            SELECT 1
                            FROM public.presupuestos p_orig
                            WHERE p_orig.id = $2
                              AND (p_orig.factura_id IS NOT NULL OR p_orig.origen_facturacion IN ('LAMDA', 'AFIP/ARCA', 'LAMDA INTERNO', 'DIFERIDO'))
                            LIMIT 1
                        `;
                        const checkFactResult = await client.query(checkFacturadorQuery, [pVentaInt, nFacturaInt]);
                        resolvedOrigenEdit = checkFactResult.rows.length > 0 ? 'LAMDA' : 'LOMASOFT';
                        console.log(`[HERENCIA-VENTAS] Resuelto Origen Facturador en EDIT (Trazabilidad Dual): ${resolvedOrigenEdit} para PV-${pVentaInt ?? 'N/A'} Fact/ID-${nFacturaInt}`);
                    }
                }
                
                paramCount++;
                updates.push(`origen_facturacion = $${paramCount}`);
                params.push(resolvedOrigenEdit);
            }

            if (origen_punto_venta !== undefined) {
                paramCount++;
                updates.push(`origen_punto_venta = $${paramCount}`);
                params.push(origen_punto_venta ? parseInt(origen_punto_venta) : null);
            }

            if (origen_numero_factura !== undefined) {
                paramCount++;
                updates.push(`origen_numero_factura = $${paramCount}`);
                params.push(origen_numero_factura ? parseInt(origen_numero_factura) : null);
            }

            if (metodo_retiro !== undefined) {
                paramCount++;
                updates.push(`metodo_retiro = $${paramCount}`);
                params.push(metodo_retiro);
            }

            if (usar_precios_bunker !== undefined) {
                paramCount++;
                updates.push(`usar_precios_bunker = $${paramCount}`);
                params.push(usar_precios_bunker === true || usar_precios_bunker === 'true');
            }

            // CORRECCIÓN: Respetar secuencia si viene en el payload y preservar 'Standby' si el presupuesto está en Standby / Sin Confirmar
            if (secuencia !== undefined) {
                paramCount++;
                updates.push(`secuencia = $${paramCount}`);
                params.push(secuencia);
                console.log(`[PRESUPUESTO] Actualizando secuencia a: '${secuencia}' para ID: ${id}`);
            } else {
                const targetEstado = estado !== undefined ? estado : presupuesto.estado;
                if (targetEstado === 'Sin Confirmar' || targetEstado === 'Standby' || (presupuesto.secuencia === 'Standby' && estado === undefined)) {
                    paramCount++;
                    updates.push(`secuencia = $${paramCount}`);
                    params.push('Standby');
                    console.log(`[PRESUPUESTO] Estado/Secuencia en Standby: Preservando secuencia='Standby' para ID: ${id}`);
                } else if (targetEstado !== 'Orden de Retiro') {
                    const secuenciaDefault = presupuesto.secuencia === 'Imprimir_Modificado' ? 'Imprimir_Modificado' : 'Imprimir';
                    paramCount++;
                    updates.push(`secuencia = $${paramCount}`);
                    params.push(secuenciaDefault);
                    console.log(`[PRESUPUESTO] Default legacy: Forzando secuencia='${secuenciaDefault}' para ID: ${id}`);
                }
            }

            // Si se van a reemplazar los detalles, validar y ejecutar DELETE ANTES de actualizar id_cliente/estado en presupuestos
            // para que el trigger ON DELETE (trg_actualizar_stock_satelite_por_venta) revierta sobre el cliente original.
            let detallesEliminados = 0;
            if (Array.isArray(detalles) && !hasFiscalLock) {
                console.log(`[PUT-DET] ===== INICIO PROCESAMIENTO DETALLES =====`);
                console.log(`[PUT-DET] detalles recibidos:`, JSON.stringify(detalles, null, 2));
                console.log(`[PUT-DET] detalles.length: ${detalles.length}`);
                console.log(`[PUT-DET] primer detalle:`, detalles[0]);
                console.log(`[PUT-DET] reemplazando detalles → count=${detalles.length}`);

                for (const det of detalles) {
                    const barcode = (det.articulo || '').toString().trim();
                    console.log(`[PUT-DET] Validando detalle: articulo="${barcode}", cantidad=${det.cantidad}, valor1=${det.valor1}`);
                    if (!barcode) {
                        console.error(`[PUT-DET] ❌ Detalle sin código de barras válido:`, det);
                        throw new Error(`Detalle sin código de barras válido: ${JSON.stringify(det)}`);
                    }
                }
                console.log(`[PUT-DET] ✅ Todos los detalles validados correctamente`);

                // 0. Revertir cualquier movimiento de saldo de ingrediente previo de este presupuesto
                await revertirMovimientosSaldoIngrediente(client, presupuesto.id);

                // 1. Eliminar detalles existentes antes de mutar id_cliente en cabecera
                console.log(`[PUT-DET] Ejecutando DELETE de detalles existentes para id_presupuesto=${presupuesto.id}`);
                const deleteDetallesQuery = `
                    DELETE FROM presupuestos_detalles
                    WHERE id_presupuesto = $1
                `;
                const deleteResult = await client.query(deleteDetallesQuery, [presupuesto.id]);
                detallesEliminados = deleteResult.rowCount;
                console.log(`[PUT-DET] ✅ DELETE ejecutado: ${detallesEliminados} detalles eliminados`);
            }

            // Actualizar cabecera si hay campos
            let presupuestoActualizado = presupuesto;
            if (updates.length > 0) {
                // CRÍTICO: Agregar fecha_actualizacion para que la sincronización detecte el cambio
                paramCount++;
                updates.push(`fecha_actualizacion = $${paramCount}`);
                params.push(new Date().toISOString());

                paramCount++;
                params.push(presupuesto.id);

                const updateQuery = `
                    UPDATE presupuestos 
                    SET ${updates.join(', ')}
                    WHERE id = $${paramCount}
                    RETURNING *
                `;

                const updateResult = await client.query(updateQuery, params);
                presupuestoActualizado = updateResult.rows[0];
                console.log(`✅ [PRESUPUESTOS-WRITE] ${requestId} - Cabecera actualizada con timestamp`);
            }

            // Determinar si insertar los nuevos detalles
            if (Array.isArray(detalles) && !hasFiscalLock) {

                // 2. Construir detalles normalizados (USAR MISMO CÁLCULO QUE EN CREACIÓN)
                console.log(`[PUT-DET] Construyendo detalles normalizados...`);
                const detallesNormalizados = [];
                const detallesInput = Array.isArray(detalles) ? detalles : [];
                console.log(`[PUT-DET] detallesInput.length: ${detallesInput.length}`);

                for (const det of detallesInput) {
                    console.log(`[PUT-DET] Procesando detalle:`, det);
                    const cantidad = normalizeNumber(det.cantidad || 0);          // D
                    const netoUnit = normalizeNumber(det.valor1 || 0);            // E
                    const alicDec = toAlicuotaDecimal(det.iva1 || 0);            // K (decimal)
                    const ivaUnit = round2(netoUnit * alicDec);                  // G = E × K
                    const brutoUnit = round2(netoUnit + ivaUnit);                 // F = E + G

                    const netoTotal = round2(cantidad * netoUnit);               // L
                    const ivaTotal = round2(cantidad * ivaUnit);                // N
                    const brutoTotal = round2(netoTotal + ivaTotal);              // M

                    const barcodeInput = (det.articulo || '').toString().trim();
                    const skuCanonico = await normalizarArticuloASkuCanonico(client, barcodeInput, det);
                    const costoUnit = await obtenerCostoUnitarioPorBarcode(client, skuCanonico); // costo por SKU canónico / barcode
                    const descAdicional = normalizeNumber(det.descuento_adicional || 0);

                    // LOG ANTES - Mapeo actual detectado (edición)
                    console.log(`🔍 [CAMP-MAPPING-ANTES-EDIT] ${requestId} - CAMP2<=brutoUnit, CAMP3<=alicDec, CAMP4<=netoTotal, CAMP5<=brutoTotal, CAMP6<=ivaTotal, descAdic=${descAdicional}`);

                    detallesNormalizados.push({
                        id_presupuesto_ext: presupuesto.id_presupuesto_ext,
                        articulo: skuCanonico,
                        cantidad,
                        valor1: netoUnit,                 // E
                        precio1: brutoUnit,               // F (con IVA)
                        iva1: ivaUnit,                    // G (monto unitario)
                        diferencia: round2(brutoUnit - costoUnit), // H = Precio1 - Costo
                        camp1: netoUnit,                  // I (sin cambio)
                        camp2: alicDec,                   // K (era camp3) - CORRIMIENTO
                        camp3: netoTotal,                 // L (era camp4) - CORRIMIENTO
                        camp4: brutoTotal,                // M (era camp5) - CORRIMIENTO
                        camp5: ivaTotal,                  // N (era camp6) - CORRIMIENTO
                        camp6: null,                      // Sin uso (era ivaTotal)
                        descuento_adicional: descAdicional,
                        es_saldo_ingrediente: Boolean(det.es_saldo_ingrediente),
                        ingrediente_id_saldo: det.ingrediente_id_saldo ? parseInt(det.ingrediente_id_saldo, 10) : null,
                        kilos_saldo: det.kilos_saldo ? normalizeNumber(det.kilos_saldo) : null
                    });

                    // LOG DESPUÉS - Mapeo efectivo aplicado (edición)
                    console.log(`✅ [CAMP-MAPPING-DESPUES-EDIT] ${requestId} - CAMP2<=alicDec, CAMP3<=netoTotal, CAMP4<=brutoTotal, CAMP5<=ivaTotal, CAMP6<=null`);
                }

                console.log(`[PUT-DET] ===== RESUMEN NORMALIZACIÓN =====`);
                console.log(`[PUT-DET] Total detalles normalizados: ${detallesNormalizados.length}`);
                if (detallesNormalizados.length > 0) {
                    console.log(`[PUT-DET] Ejemplo primer detalle normalizado:`, detallesNormalizados[0]);
                } else {
                    console.warn(`[PUT-DET] ⚠️ NO SE NORMALIZÓ NINGÚN DETALLE - Los detalles desaparecerán`);
                }

                // 3. Insertar nuevos detalles (versión simple)
                console.log(`[PUT-DET] Iniciando INSERT de ${detallesNormalizados.length} detalles...`);
                const insertDetalleQuery = `
                    INSERT INTO presupuestos_detalles
                    (id_presupuesto, id_presupuesto_ext, articulo, cantidad, valor1, precio1, iva1,
                     diferencia, camp1, camp2, camp3, camp4, camp5, camp6, descuento_adicional,
                     es_saldo_ingrediente, ingrediente_id_saldo, kilos_saldo, fecha_actualizacion)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, NOW())
                `;
                let detallesInsertados = 0;
                for (const detalle of detallesNormalizados) {
                    console.log(`[PUT-DET] Insertando detalle ${detallesInsertados + 1}/${detallesNormalizados.length}: articulo=${detalle.articulo}`);
                    await client.query(insertDetalleQuery, [
                        presupuesto.id,
                        detalle.id_presupuesto_ext,
                        detalle.articulo,
                        detalle.cantidad,
                        detalle.valor1,
                        detalle.precio1,
                        detalle.iva1,
                        detalle.diferencia,
                        detalle.camp1,
                        detalle.camp2,
                        detalle.camp3,
                        detalle.camp4,
                        detalle.camp5,
                        detalle.camp6,
                        detalle.descuento_adicional,
                        detalle.es_saldo_ingrediente,
                        detalle.ingrediente_id_saldo,
                        detalle.kilos_saldo
                    ]);
                    detallesInsertados++;
                }

                // Aplicar nuevos descuentos de saldo de ingrediente si el presupuesto no está anulado
                const estadoEfectivo = (estado !== undefined ? estado : presupuesto.estado) || '';
                if (!['Anulado', 'ANULADO', 'Anulado por el Cliente', 'Cancelado'].includes(String(estadoEfectivo).trim())) {
                    await registrarMovimientosSaldoIngrediente(client, presupuesto.id, detallesNormalizados);
                } else {
                    await revertirStockSatelitePorPresupuesto(client, presupuesto.id, 'Edición a estado Anulado');
                    await cancelarFaltantesPendientesPorPresupuesto(client, presupuesto.id, 'Edición a estado Anulado');
                }

                console.log(`[PUT-DET] ===== RESUMEN FINAL =====`);
                console.log(`[PUT-DET] Detalles eliminados: ${detallesEliminados}`);
                console.log(`[PUT-DET] Detalles insertados: ${detallesInsertados}`);
                console.log(`[PUT-DET] ✅ Operación de detalles completada`);

                // 4. Actualizar detalles Sin Stock (borrar y reinsertar)
                console.log(`[PUT-DET] Eliminando faltantes de stock anteriores para id_presupuesto=${presupuesto.id}`);
                await client.query(`DELETE FROM presupuestos_articulos_sin_stock WHERE id_presupuesto = $1`, [presupuesto.id]);
                
                if (detalles_sin_stock && detalles_sin_stock.length > 0) {
                    const insertFaltanteQuery = `
                        INSERT INTO presupuestos_articulos_sin_stock
                        (id_presupuesto, articulo, descripcion, cantidad, motivo_falta, fecha_registro)
                        VALUES ($1, $2, $3, $4, $5, NOW())
                    `;
                    console.log(`[PUT-DET] Insertando ${detalles_sin_stock.length} nuevos faltantes de stock`);
                    for (const faltante of detalles_sin_stock) {
                        const skuFaltante = await normalizarArticuloASkuCanonico(client, faltante.articulo, faltante);
                        await client.query(insertFaltanteQuery, [
                            presupuesto.id,
                            skuFaltante,
                            faltante.descripcion || '',
                            faltante.cantidad || 0,
                            faltante.motivo_falta || 'Sin Stock en mostrador'
                        ]);
                    }
                }

                // Log antes del COMMIT
                console.log(`[TRACE-EDIT-LOCAL] id=${presupuesto.id_presupuesto_ext} detalles_eliminados=${detallesEliminados} detalles_insertados=${detallesNormalizados.length}`);

                // Force update fecha_actualizacion to ensure dirty state is triggered when details change
                console.log(`🔄 [SMART-SYNC] Forzando actualización de fecha_actualizacion para habilitar Dirty State`);
                await client.query(`UPDATE presupuestos SET fecha_actualizacion = NOW() WHERE id = $1`, [presupuesto.id]);

            } else if (hasFiscalLock) {
                console.log(`🔒 [FISCAL-LOCK] Se omitió el DELETE e INSERT de presupuestos_detalles para proteger la factura.`);
            }

            if (esEstadoAnuladoEdit && (!Array.isArray(detalles) || hasFiscalLock)) {
                // Si se anuló por cambio de cabecera sin reenviar detalles, devolver saldos de ingrediente, stock satélite y cancelar faltantes
                await revertirMovimientosSaldoIngrediente(client, presupuesto.id);
                await revertirStockSatelitePorPresupuesto(client, presupuesto.id, 'Edición a estado Anulado');
                await cancelarFaltantesPendientesPorPresupuesto(client, presupuesto.id, 'Edición a estado Anulado');
            }

            await client.query('COMMIT');

            // Log después del COMMIT
            console.log(`[TRACE-EDIT-LOCAL] commit_ok id=${presupuesto.id_presupuesto_ext}`);

            console.log(`✅ [PRESUPUESTOS-WRITE] ${requestId} - Transacción completada`);

            // 📸 ACTUALIZAR SNAPSHOT CON DIFERENCIAS (después del COMMIT exitoso, fuera de la transacción)
            console.log(`📸 [SNAPSHOT-MOD] ===== INICIO ACTUALIZACIÓN SNAPSHOT =====`);
            console.log(`📸 [SNAPSHOT-MOD] Entrando a editarPresupuesto, id_presupuesto=${presupuesto.id}, id_ext=${presupuesto.id_presupuesto_ext}`);
            console.log(`📸 [SNAPSHOT-MOD] Llamando a actualizarSnapshotConDiferencias...`);

            try {
                const { actualizarSnapshotConDiferencias } = require('../services/snapshotService');
                const resultadoSnapshot = await actualizarSnapshotConDiferencias(
                    presupuesto.id,
                    presupuesto.id_presupuesto_ext,
                    req.db
                );

                console.log(`📸 [SNAPSHOT-MOD] Finalizó actualizarSnapshotConDiferencias`);
                console.log(`📸 [SNAPSHOT-MOD] Resultado:`, JSON.stringify(resultadoSnapshot, null, 2));

                if (resultadoSnapshot.success && resultadoSnapshot.hasSnapshot && resultadoSnapshot.hasDifferences) {
                    if (presupuestoActualizado) presupuestoActualizado.secuencia = 'Imprimir_Modificado';
                    console.log(`✅ [SNAPSHOT-MOD] Snapshot actualizado para presupuesto id=${presupuesto.id}`);
                    console.log(`✅ [SNAPSHOT-MOD] Diferencias: ${resultadoSnapshot.diferencias_count}, Número impresión: ${resultadoSnapshot.numero_impresion}`);
                } else if (resultadoSnapshot.success && resultadoSnapshot.hasSnapshot && !resultadoSnapshot.hasDifferences) {
                    console.log(`ℹ️ [SNAPSHOT-MOD] Presupuesto id=${presupuesto.id} sin cambios respecto al snapshot`);
                } else if (resultadoSnapshot.success && !resultadoSnapshot.hasSnapshot) {
                    console.log(`ℹ️ [SNAPSHOT-MOD] Presupuesto id=${presupuesto.id} aún no fue impreso`);
                } else {
                    console.error(`❌ [SNAPSHOT-MOD] Error al actualizar snapshot: ${resultadoSnapshot.error}`);
                }
            } catch (snapshotError) {
                console.error(`❌ [SNAPSHOT-MOD] Error en actualización de snapshot (no crítico):`, snapshotError.message);
                console.error(`❌ [SNAPSHOT-MOD] Stack:`, snapshotError.stack);
            }

            console.log(`📸 [SNAPSHOT-MOD] ===== FIN ACTUALIZACIÓN SNAPSHOT =====`);

            res.json({
                success: true,
                data: presupuestoActualizado,
                fiscalLock: hasFiscalLock,
                message: hasFiscalLock ? msgFiscalLock : 'Presupuesto actualizado exitosamente',
                requestId,
                timestamp: new Date().toISOString()
            });

        } catch (dbErr) {
            // Rollback si algo falló dentro de la transacción
            try { await client.query('ROLLBACK'); } catch (_) { }
            console.error(`❌ [PRESUPUESTOS-WRITE] ${requestId} - Error en transacción:`, dbErr);

            // Códigos útiles: 55P03 (lock_not_available), 57014 (query_canceled por timeout)
            const msg = (dbErr && dbErr.message) ? dbErr.message : '';
            if (dbErr.code === '55P03' || /lock timeout/i.test(msg)) {
                return res.status(503).json({
                    success: false,
                    error: 'Recurso bloqueado por proceso de sincronización. Intente nuevamente en breve.',
                    code: 'LOCK_TIMEOUT',
                    requestId,
                    timestamp: new Date().toISOString()
                });
            }
            if (dbErr.code === '57014' || /statement timeout/i.test(msg)) {
                return res.status(503).json({
                    success: false,
                    error: 'La operación superó el tiempo máximo permitido. Intente nuevamente.',
                    code: 'STATEMENT_TIMEOUT',
                    requestId,
                    timestamp: new Date().toISOString()
                });
            }

            if (dbErr instanceof TypeError || String(msg).includes('[object') || (dbErr.code && dbErr.code.startsWith('22'))) {
                return res.status(400).json({
                    success: false,
                    error: 'Estructura de datos no procesable (Payload inválido)',
                    message: msg,
                    code: dbErr.code || 'BAD_PAYLOAD',
                    requestId,
                    timestamp: new Date().toISOString()
                });
            }

            return res.status(500).json({
                success: false,
                error: 'Error interno al actualizar presupuesto',
                message: msg,
                requestId,
                timestamp: new Date().toISOString()
            });
        } finally {
            if (client) client.release();
        }

    } catch (error) {
        console.error(`❌ [PRESUPUESTOS-WRITE] ${requestId} - Error al editar:`, error);

        res.status(500).json({
            success: false,
            error: 'Error al editar presupuesto',
            message: error.message,
            requestId,
            timestamp: new Date().toISOString()
        });
    } finally {
        markWriteEnd();
    }
};

/**
 * Eliminar presupuesto (borrado físico completo con detalles)
 */
const eliminarPresupuesto = async (req, res) => {
    const requestId = `REQ-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    console.log(`🔍 [PRESUPUESTOS-WRITE] ${requestId} - Iniciando eliminación física de presupuesto...`);

    if (isSyncRunning()) {
        console.log(`⏳ [PRESUPUESTOS-WRITE] ${requestId} - Rechazado: SYNC en curso`);
        return res.status(503).json({
            success: false,
            error: 'Sincronización en curso. Intente nuevamente en unos segundos.',
            code: 'SYNC_IN_PROGRESS',
            requestId,
            timestamp: new Date().toISOString()
        });
    }

    let client; // pg client para transacción
    markWriteStart();

    try {
        const { id } = req.params;

        console.log(`📋 [PRESUPUESTOS-WRITE] ${requestId} - Eliminando presupuesto ID: ${id}`);

        const isNumericId = /^\d+$/.test(id);
        let checkQuery, queryParams;

        if (isNumericId) {
            checkQuery = `
                SELECT id, id_presupuesto_ext, id_cliente, fecha, estado, tipo_comprobante
                FROM presupuestos
                WHERE (id = $1 OR id_presupuesto_ext = $2)
                AND activo = true
            `;
            queryParams = [parseInt(id), id];
        } else {
            checkQuery = `
                SELECT id, id_presupuesto_ext, id_cliente, fecha, estado, tipo_comprobante
                FROM presupuestos
                WHERE id_presupuesto_ext = $1
                AND activo = true
            `;
            queryParams = [id];
        }

        // Verificar que el presupuesto existe
        const checkResult = await req.db.query(checkQuery, queryParams);

        if (checkResult.rows.length === 0) {
            console.log(`❌ [PRESUPUESTOS-WRITE] ${requestId} - Presupuesto no encontrado`);
            return res.status(404).json({
                success: false,
                error: 'Presupuesto no encontrado',
                requestId,
                timestamp: new Date().toISOString()
            });
        }

        const presupuesto = checkResult.rows[0];
        console.log(`📋 [PRESUPUESTOS-WRITE] ${requestId} - Presupuesto encontrado: ${presupuesto.id_presupuesto_ext}`);

        // --- BLOQUEO FISCAL / COMPROBANTE INTERNO APROBADO ---
        const facturaLockRes = await req.db.query(
            `SELECT id, estado, cae, serie_interna, nro_interno
               FROM public.factura_facturas
              WHERE presupuesto_id = $1
              ORDER BY id DESC
              LIMIT 1`,
            [presupuesto.id]
        );
        const facturaLock = facturaLockRes.rows[0];
        if (esFacturaBloqueantePresupuesto(facturaLock)) {
            const refFac = facturaLock.cae
                ? `CAE ${facturaLock.cae}`
                : `${facturaLock.serie_interna || 'X'}-${facturaLock.nro_interno || facturaLock.id}`;
            console.log(`🔒 [FISCAL-LOCK] ${requestId} - Eliminación bloqueada por Factura ${facturaLock.id} (${refFac})`);
            return res.status(409).json({
                success: false,
                error: `No se puede anular este presupuesto porque ya tiene una factura aprobada (${refFac}). Emita una Nota de Crédito o gestione el ajuste desde Facturación.`,
                code: 'FISCAL_LOCK',
                requestId,
                timestamp: new Date().toISOString()
            });
        }

        // --- FASE 30: BLOQUEO DE INTEGRIDAD LOGÍSTICA INVERSA ---
        const isReturnDocument = presupuesto.tipo_comprobante === 'Orden de Retiro' || presupuesto.tipo_comprobante === 'Remito-Efectivo' || presupuesto.estado === 'Orden de Retiro';
        const isAdministrativeReturn = presupuesto.estado === 'Administrativa NC';

        if (isReturnDocument && !isAdministrativeReturn) {
            const integrityQuery = `
                SELECT 1 
                FROM public.mantenimiento_movimientos 
                WHERE id_presupuesto_origen = $1 
                LIMIT 1
            `;
            const integrityCheck = await req.db.query(integrityQuery, [presupuesto.id]);

            if (integrityCheck.rowCount > 0) {
                console.log(`🔒 [PRESUPUESTOS-WRITE] ${requestId} - Eliminación bloqueada (Integridad referencial en Mantenimiento)`);
                return res.status(400).json({
                    success: false,
                    error: 'Error de Integridad: No se puede eliminar esta Orden de Retiro porque la mercadería ya fue recibida físicamente en Mantenimiento. Revierta la recepción en ese módulo primero.',
                    code: 'LOGISTICS_LOCK',
                    requestId,
                    timestamp: new Date().toISOString()
                });
            }
        }
        // --------------------------------------------------------

        // ===== Transacción para borrado físico completo =====
        client = await req.db.connect();
        try {
            await client.query('BEGIN');
            // Evitar esperas largas por bloqueos
            await client.query("SET LOCAL lock_timeout TO '5s'");
            await client.query("SET LOCAL statement_timeout TO '15s'");

            // SOFT-DELETE UNIFICADO (Micro-Etapa 5: activo = false, estado = 'Anulado', id_ruta = NULL + reversión integral)
            await anularPresupuestoIntegral(client, presupuesto.id, 'Eliminación / Baja lógica', 'Anulado');

            await client.query('COMMIT');

            return res.json({
                success: true,
                data: {
                    id: presupuesto.id,
                    id_presupuesto: presupuesto.id_presupuesto_ext,
                    anulado: true
                },
                message: 'Presupuesto anulado (soft-delete)',
                requestId,
                timestamp: new Date().toISOString()
            });

        } catch (dbErr) {
            // Rollback si algo falló dentro de la transacción
            try { await client.query('ROLLBACK'); } catch (_) { }
            console.error(`❌ [PRESUPUESTOS-WRITE] ${requestId} - Error en transacción:`, dbErr);

            // Códigos útiles: 55P03 (lock_not_available), 57014 (query_canceled por timeout)
            const msg = (dbErr && dbErr.message) ? dbErr.message : '';
            if (dbErr.code === '55P03' || /lock timeout/i.test(msg)) {
                return res.status(503).json({
                    success: false,
                    error: 'Recurso bloqueado por proceso de sincronización. Intente nuevamente en breve.',
                    code: 'LOCK_TIMEOUT',
                    requestId,
                    timestamp: new Date().toISOString()
                });
            }
            if (dbErr.code === '57014' || /statement timeout/i.test(msg)) {
                return res.status(503).json({
                    success: false,
                    error: 'La operación superó el tiempo máximo permitido. Intente nuevamente.',
                    code: 'STATEMENT_TIMEOUT',
                    requestId,
                    timestamp: new Date().toISOString()
                });
            }

            return res.status(500).json({
                success: false,
                error: 'Error interno al eliminar presupuesto',
                message: msg,
                requestId,
                timestamp: new Date().toISOString()
            });
        } finally {
            if (client) client.release();
        }

    } catch (error) {
        console.error(`❌ [PRESUPUESTOS-WRITE] ${requestId} - Error general:`, error);

        res.status(500).json({
            success: false,
            error: 'Error interno al eliminar presupuesto',
            message: error.message,
            requestId,
            timestamp: new Date().toISOString()
        });
    } finally {
        markWriteEnd();
    }
};

/**
 * Reintentar operación usando idempotencia
 */
const reintentarPresupuesto = async (req, res) => {
    const requestId = `REQ-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    console.log(`🔍 [PRESUPUESTOS-WRITE] ${requestId} - Iniciando reintento de presupuesto...`);

    try {
        const { id } = req.params;
        const idempotencyKey = req.headers['idempotency-key'];

        if (!idempotencyKey) {
            console.log(`❌ [PRESUPUESTOS-WRITE] ${requestId} - Idempotency-Key requerido para reintento`);
            return res.status(400).json({
                success: false,
                error: 'Idempotency-Key es requerido para reintentos',
                requestId,
                timestamp: new Date().toISOString()
            });
        }

        console.log(`📋 [PRESUPUESTOS-WRITE] ${requestId} - Reintentando presupuesto ID: ${id}, Key: ${idempotencyKey}`);

        const isNumericId = /^\d+$/.test(id);
        let checkQuery, queryParams;

        if (isNumericId) {
            checkQuery = `
                SELECT * FROM presupuestos 
                WHERE (id = $1 OR id_presupuesto_ext = $2) 
                AND activo = true
            `;
            queryParams = [parseInt(id), id];
        } else {
            checkQuery = `
                SELECT * FROM presupuestos 
                WHERE id_presupuesto_ext = $1 
                AND activo = true
            `;
            queryParams = [id];
        }

        const checkResult = await req.db.query(checkQuery, queryParams);

        if (checkResult.rows.length === 0) {
            console.log(`❌ [PRESUPUESTOS-WRITE] ${requestId} - Presupuesto no encontrado para reintento`);
            return res.status(404).json({
                success: false,
                error: 'Presupuesto no encontrado',
                requestId,
                timestamp: new Date().toISOString()
            });
        }

        const presupuesto = checkResult.rows[0];
        console.log(`📋 [PRESUPUESTOS-WRITE] ${requestId} - Estado actual: ${presupuesto.estado}`);

        if (presupuesto.estado === 'CONFIRMADO') {
            console.log(`✅ [PRESUPUESTOS-WRITE] ${requestId} - Ya confirmado`);
            return res.json({
                success: true,
                data: {
                    id: presupuesto.id,
                    id_presupuesto: presupuesto.id_presupuesto_ext,
                    estado: presupuesto.estado,
                    message: 'Presupuesto ya estaba confirmado'
                },
                requestId,
                idempotencyKey,
                timestamp: new Date().toISOString()
            });
        }

        if (presupuesto.estado !== 'ERROR' && presupuesto.estado !== 'PENDIENTE') {
            console.log(`❌ [PRESUPUESTOS-WRITE] ${requestId} - Estado no permite reintento: ${presupuesto.estado}`);
            return res.status(400).json({
                success: false,
                error: `No se puede reintentar presupuesto en estado: ${presupuesto.estado}`,
                requestId,
                timestamp: new Date().toISOString()
            });
        }

        console.log(`ℹ️ [PRESUPUESTOS-WRITE] ${requestId} - Flujo local-first: reintentos de Sheets se manejan por separado`);

        return res.json({
            success: true,
            data: {
                id: presupuesto.id,
                id_presupuesto: presupuesto.id_presupuesto_ext,
                estado: presupuesto.estado,
                message: 'Presupuesto en BD local, sincronización pendiente'
            },
            requestId,
            idempotencyKey,
            timestamp: new Date().toISOString()
        });

    } catch (error) {
        console.error(`❌ [PRESUPUESTOS-WRITE] ${requestId} - Error general en reintento:`, error);

        res.status(500).json({
            success: false,
            error: 'Error interno en reintento',
            message: error.message,
            requestId,
            timestamp: new Date().toISOString()
        });
    }
};

/**
 * Obtener estado de un presupuesto
 */
const obtenerEstadoPresupuesto = async (req, res) => {
    const requestId = `REQ-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    console.log(`🔍 [PRESUPUESTOS-WRITE] ${requestId} - Obteniendo estado de presupuesto...`);

    try {
        const { id } = req.params;

        console.log(`📋 [PRESUPUESTOS-WRITE] ${requestId} - Consultando estado de ID: ${id}`);

        const isNumericId = /^\d+$/.test(id);
        let query, queryParams;

        if (isNumericId) {
            query = `
                SELECT 
                    id,
                    id_presupuesto_ext,
                    estado,
                    error_motivo,
                    fecha_actualizacion,
                    activo,
                    (SELECT COUNT(*) FROM presupuestos_detalles WHERE id_presupuesto = p.id) as detalles_count
                FROM presupuestos p
                WHERE (id = $1 OR id_presupuesto_ext = $2)
                AND activo = true
            `;
            queryParams = [parseInt(id), id];
        } else {
            query = `
                SELECT 
                    id,
                    id_presupuesto_ext,
                    estado,
                    error_motivo,
                    fecha_actualizacion,
                    activo,
                    (SELECT COUNT(*) FROM presupuestos_detalles WHERE id_presupuesto = p.id) as detalles_count
                FROM presupuestos p
                WHERE id_presupuesto_ext = $1
                AND activo = true
            `;
            queryParams = [id];
        }

        const result = await req.db.query(query, queryParams);

        if (result.rows.length === 0) {
            console.log(`❌ [PRESUPUESTOS-WRITE] ${requestId} - Presupuesto no encontrado`);
            return res.status(404).json({
                success: false,
                error: 'Presupuesto no encontrado',
                requestId,
                timestamp: new Date().toISOString()
            });
        }

        const presupuesto = result.rows[0];
        console.log(`✅ [PRESUPUESTOS-WRITE] ${requestId} - Estado: ${presupuesto.estado}`);

        res.json({
            success: true,
            data: {
                id: presupuesto.id,
                id_presupuesto: presupuesto.id_presupuesto_ext,
                estado: presupuesto.estado,
                error_motivo: presupuesto.error_motivo,
                detalles_count: parseInt(presupuesto.detalles_count),
                fecha_actualizacion: presupuesto.fecha_actualizacion,
                activo: presupuesto.activo
            },
            requestId,
            timestamp: new Date().toISOString()
        });

    } catch (error) {
        console.error(`❌ [PRESUPUESTOS-WRITE] ${requestId} - Error al obtener estado:`, error);

        res.status(500).json({
            success: false,
            error: 'Error al obtener estado del presupuesto',
            message: error.message,
            requestId,
            timestamp: new Date().toISOString()
        });
    }
};

/**
 * Actualizar formato de impresión del presupuesto
 */
const actualizarFormatoImpresion = async (req, res) => {
    const requestId = `REQ-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
    console.log(`🔍 [PRESUPUESTOS-WRITE] ${requestId} - Actualizando formato de impresión...`);

    try {
        const { id } = req.params;
        const { formato_impresion } = req.body;

        console.log(`📋 [PRESUPUESTOS-WRITE] ${requestId} - ID: ${id}, Formato: ${formato_impresion}`);

        // Validar formato
        const formatosValidos = ['IVA_DISCRIMINADO', 'IVA_INCLUIDO'];
        if (!formato_impresion || !formatosValidos.includes(formato_impresion)) {
            console.log(`❌ [PRESUPUESTOS-WRITE] ${requestId} - Formato inválido: ${formato_impresion}`);
            return res.status(400).json({
                success: false,
                error: `Formato inválido. Debe ser: ${formatosValidos.join(' o ')}`,
                requestId,
                timestamp: new Date().toISOString()
            });
        }

        // Actualizar formato en BD
        const updateQuery = `
            UPDATE presupuestos
            SET formato_impresion = $1
            WHERE id = $2 AND activo = true
            RETURNING id, id_presupuesto_ext, formato_impresion
        `;

        const result = await req.db.query(updateQuery, [formato_impresion, parseInt(id)]);

        if (result.rows.length === 0) {
            console.log(`❌ [PRESUPUESTOS-WRITE] ${requestId} - Presupuesto no encontrado`);
            return res.status(404).json({
                success: false,
                error: 'Presupuesto no encontrado',
                requestId,
                timestamp: new Date().toISOString()
            });
        }

        const presupuesto = result.rows[0];
        console.log(`✅ [PRESUPUESTOS-WRITE] ${requestId} - Formato actualizado: ${presupuesto.formato_impresion}`);

        res.json({
            success: true,
            data: {
                id: presupuesto.id,
                id_presupuesto: presupuesto.id_presupuesto_ext,
                formato_impresion: presupuesto.formato_impresion
            },
            message: 'Formato de impresión actualizado exitosamente',
            requestId,
            timestamp: new Date().toISOString()
        });

    } catch (error) {
        console.error(`❌ [PRESUPUESTOS-WRITE] ${requestId} - Error al actualizar formato:`, error);

        res.status(500).json({
            success: false,
            error: 'Error al actualizar formato de impresión',
            message: error.message,
            requestId,
            timestamp: new Date().toISOString()
        });
    }
};

console.log('✅ [PRESUPUESTOS-WRITE] Controlador de escritura configurado');

module.exports = {
    crearPresupuesto,
    editarPresupuesto,
    eliminarPresupuesto,
    reintentarPresupuesto,
    obtenerEstadoPresupuesto,
    actualizarFormatoImpresion,
    pushToSheetsFireAndForget,
    normalizarArticuloASkuCanonico,
    revertirMovimientosSaldoIngrediente,
    revertirStockSatelitePorPresupuesto,
    cancelarFaltantesPendientesPorPresupuesto,
    anularPresupuestoIntegral,
    esFacturaBloqueantePresupuesto
};
