'use strict';

/**
 * Servicio Contable: Capital en Mercadería (Monitor Vivo + Fotos Patrimoniales)
 * -----------------------------------------------------------------------------
 * Valúa al 100% Costo Vigente del Sistema (Neto s/IVA + IVA 10,5% + IVA 21% + Total c/IVA)
 * garantizando 0% de doble conteo y excluyendo códigos legacy fuera de bunker_articulos.
 *
 * Bolsillos sanos:
 *  1. LDN1_COMPRA_DIRECTA     — Artículos Búnker Compra Directa (LDN 1)
 *  2. LDN2_PRODUCCION_PROPIA  — Artículos Búnker Elaborados/Fraccionados (LDN 2..6, 8 + WIP estantería)
 *  3. INGREDIENTES_PLANTA     — Materia Prima (abierto + bultos cerrados) + Insumos/Envases
 *  4. WIP_EXTERNO_SATELITE    — Carros abiertos con egresos reales + Stock positivo en colaboradores
 *  5. EN_TRANSITO             — Pedidos facturados / Nodos descontados aún no entregados
 *
 * Apartado separado (fuera del Total Sano):
 *  - MANTENIMIENTO            — Cuarentena / Retiros
 *  - Semáforo Salud Contable  — Stock > 0 sin costo, stocks < -0.01, desfasaje > 25% vs receta
 */

const {
    cargarIndiceClasificacionLdn,
    clasificarArticuloLdn
} = require('../../shared/clasificadorLdnService');

const BOLSILLOS_META = Object.freeze({
    LDN1_COMPRA_DIRECTA: {
        key: 'LDN1_COMPRA_DIRECTA',
        orden: 1,
        nombre: 'Búnker · Compra Directa (LDN 1)',
        nombre_corto: 'Compra Directa (LDN 1)'
    },
    LDN2_PRODUCCION_PROPIA: {
        key: 'LDN2_PRODUCCION_PROPIA',
        orden: 2,
        nombre: 'Búnker · Elaborados y Fraccionados (LDN 2+)',
        nombre_corto: 'Producción Propia (LDN 2+)'
    },
    INGREDIENTES_PLANTA: {
        key: 'INGREDIENTES_PLANTA',
        orden: 3,
        nombre: 'Ingredientes e Insumos en Planta',
        nombre_corto: 'Ingredientes e Insumos'
    },
    WIP_EXTERNO_SATELITE: {
        key: 'WIP_EXTERNO_SATELITE',
        orden: 4,
        nombre: 'Producción Externa en Curso (WIP) y Satélite',
        nombre_corto: 'WIP Externo y Satélite'
    },
    EN_TRANSITO: {
        key: 'EN_TRANSITO',
        orden: 5,
        nombre: 'Separado / En Camioneta / En Tránsito',
        nombre_corto: 'Separado / En Tránsito'
    }
});

function fmtArNum(n, dec = 2) {
    return (Number(n) || 0).toLocaleString('es-AR', {
        minimumFractionDigits: dec,
        maximumFractionDigits: dec
    });
}

function fmtArMoney(n) {
    const val = Number(n) || 0;
    const sign = val < 0 ? '-' : '';
    return `${sign}$${fmtArNum(Math.abs(val), 2)}`;
}

function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
}

function round3(n) {
    return Math.round((Number(n) || 0) * 1000) / 1000;
}

function round4(n) {
    return Math.round((Number(n) || 0) * 10000) / 10000;
}

function normalizarAlicuotaIva(raw) {
    const val = Number(raw);
    if (!Number.isFinite(val) || val < 0) return 21;
    if (Math.abs(val - 10.5) < 0.05) return 10.5;
    if (Math.abs(val) < 0.05) return 0;
    return Number(val.toFixed(2));
}

function construirItemContable({
    bolsillo,
    codigo_o_id,
    descripcion,
    ldn_o_subtipo,
    cantidad,
    unidad = 'u.',
    kilos_equivalentes = 0,
    unidades_insumos = 0,
    costo_unitario_neto = 0,
    alicuota_iva = 21,
    meta = null
}) {
    const qty = round4(cantidad);
    const costoU = round2(costo_unitario_neto);
    const alic = normalizarAlicuotaIva(alicuota_iva);
    const subtotal_neto = round2(qty * costoU);
    const subtotal_iva = round2(subtotal_neto * (alic / 100));
    const subtotal_con_iva = round2(subtotal_neto + subtotal_iva);

    return {
        bolsillo,
        codigo_o_id: String(codigo_o_id || '').trim(),
        descripcion: String(descripcion || codigo_o_id || '').trim(),
        ldn_o_subtipo: String(ldn_o_subtipo || '').trim(),
        cantidad: qty,
        unidad,
        kilos_equivalentes: round3(kilos_equivalentes),
        unidades_insumos: round2(unidades_insumos),
        costo_unitario_neto: costoU,
        alicuota_iva: alic,
        subtotal_neto,
        subtotal_iva,
        subtotal_con_iva,
        porcentaje_total: 0,
        ...(meta ? { meta } : {})
    };
}

function crearResumenVacio(meta = {}) {
    return {
        ...meta,
        items_count: 0,
        kilos: 0,
        unidades_insumos: 0,
        neto_sin_iva: 0,
        iva_105: 0,
        iva_21: 0,
        iva_otros: 0,
        iva_total: 0,
        total_con_iva: 0
    };
}

function acumularItemEnResumen(resumen, item) {
    resumen.items_count += 1;
    resumen.kilos = round3(resumen.kilos + item.kilos_equivalentes);
    resumen.unidades_insumos = round2(resumen.unidades_insumos + (item.unidades_insumos || 0));
    resumen.neto_sin_iva = round2(resumen.neto_sin_iva + item.subtotal_neto);
    if (Math.abs(item.alicuota_iva - 10.5) < 0.05) {
        resumen.iva_105 = round2(resumen.iva_105 + item.subtotal_iva);
    } else if (Math.abs(item.alicuota_iva - 21) < 0.05) {
        resumen.iva_21 = round2(resumen.iva_21 + item.subtotal_iva);
    } else {
        resumen.iva_otros = round2(resumen.iva_otros + item.subtotal_iva);
    }
    resumen.iva_total = round2(resumen.iva_105 + resumen.iva_21 + resumen.iva_otros);
    resumen.total_con_iva = round2(resumen.neto_sin_iva + resumen.iva_total);
}

/**
 * Crea las tablas de fotos patrimoniales si no existen (fast-path solo lectura).
 */
async function asegurarTablasCapitalMercaderia(db) {
    const chk = await db.query(`
        SELECT COUNT(*)::int AS cnt
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN (
              'finanzas_fotos_patrimoniales_cabecera',
              'finanzas_fotos_patrimoniales_detalle'
          )
    `);
    if (Number(chk.rows[0]?.cnt || 0) === 2) {
        return { ok: true, fast_path: true };
    }

    await db.query(`
        CREATE TABLE IF NOT EXISTS public.finanzas_fotos_patrimoniales_cabecera (
            id BIGSERIAL PRIMARY KEY,
            fecha_captura TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            periodo_etiqueta VARCHAR(80) NOT NULL,
            tipo_captura VARCHAR(24) NOT NULL DEFAULT 'MANUAL'
                CHECK (tipo_captura IN ('MANUAL', 'CIERRE_MENSUAL')),
            nota TEXT,
            total_neto_sin_iva NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
            total_iva_105 NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
            total_iva_21 NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
            total_con_iva NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
            total_kilos NUMERIC(14, 3) NOT NULL DEFAULT 0.000,
            total_unidades_insumos NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
            valor_mantenimiento_neto NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
            resumen_bolsillos_json JSONB NOT NULL DEFAULT '{}'::jsonb,
            cotizacion_usd_referencia NUMERIC(14, 4),
            creado_por VARCHAR(120)
        );
        CREATE INDEX IF NOT EXISTS idx_fin_fotos_pat_fecha
            ON public.finanzas_fotos_patrimoniales_cabecera (fecha_captura DESC, id DESC);
        CREATE TABLE IF NOT EXISTS public.finanzas_fotos_patrimoniales_detalle (
            id BIGSERIAL PRIMARY KEY,
            foto_id BIGINT NOT NULL
                REFERENCES public.finanzas_fotos_patrimoniales_cabecera(id) ON DELETE CASCADE,
            bolsillo VARCHAR(40) NOT NULL,
            codigo_o_id VARCHAR(80) NOT NULL,
            descripcion TEXT NOT NULL,
            ldn_o_subtipo VARCHAR(60),
            cantidad NUMERIC(14, 4) NOT NULL DEFAULT 0,
            unidad VARCHAR(24) NOT NULL DEFAULT 'u.',
            kilos_equivalentes NUMERIC(14, 3) NOT NULL DEFAULT 0,
            costo_unitario_neto NUMERIC(14, 2) NOT NULL DEFAULT 0,
            alicuota_iva NUMERIC(6, 2) NOT NULL DEFAULT 21.00,
            subtotal_neto NUMERIC(16, 2) NOT NULL DEFAULT 0,
            subtotal_iva NUMERIC(16, 2) NOT NULL DEFAULT 0,
            subtotal_con_iva NUMERIC(16, 2) NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_fin_fotos_pat_det_foto_bolsillo
            ON public.finanzas_fotos_patrimoniales_detalle (foto_id, bolsillo);
    `);

    return { ok: true, fast_path: false };
}

/**
 * Calcula la fotografía viva completa de Capital en Mercadería (0% doble conteo).
 */
async function calcularMonitorVivoCapital(db) {
    const [
        indiceLdn,
        bunkerStockRes,
        reservasSinFacturarRes,
        ingredientesStockRes,
        wipCarrosBunkerRes,
        wipCarrosIngRes,
        sateliteUsuariosRes,
        transitoB2BRes,
        transitoNodosRes,
        mantBunkerRes,
        mantIngRes,
        negBunkerRes,
        negIngRes
    ] = await Promise.all([
        cargarIndiceClasificacionLdn(db),
        // 1. Artículos Búnker activos con stock > 0.0001 (excluye packs virtuales con pack_hijo_codigo)
        db.query(`
            WITH latest_rec AS (
                SELECT DISTINCT ON (UPPER(BTRIM(r.articulo_numero)))
                    r.id AS receta_id,
                    UPPER(BTRIM(r.articulo_numero)) AS sku_u
                FROM public.recetas r
                ORDER BY UPPER(BTRIM(r.articulo_numero)), r.fecha_creacion DESC NULLS LAST, r.id DESC
            )
            SELECT
                ba.articulo_id,
                COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), NULLIF(BTRIM(ba.descripcion), ''), ba.articulo_id) AS descripcion,
                src.stock_consolidado::numeric AS stock_consolidado,
                COALESCE(NULLIF(ba.kilos_unidad, 0), NULLIF(src.kilos_unidad, 0), 0)::numeric AS kilos_unidad,
                COALESCE(ba.costo_base, 0)::numeric AS costo_base,
                COALESCE(ba.porcentaje_iva, 21.00)::numeric AS porcentaje_iva,
                COALESCE(ba.modo_abastecimiento, 'AUTO') AS modo_abastecimiento,
                ba.familia_id,
                lr.receta_id,
                ROUND(COALESCE((
                    SELECT SUM(ri.cantidad * COALESCE(i.costo_patron, 0))
                    FROM public.receta_ingredientes ri
                    JOIN public.ingredientes i ON i.id = ri.ingrediente_id
                    WHERE ri.receta_id = lr.receta_id
                ), 0), 2)::numeric AS costo_receta
            FROM public.stock_real_consolidado src
            INNER JOIN public.bunker_articulos ba
                ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(src.articulo_numero))
            LEFT JOIN latest_rec lr
                ON lr.sku_u = UPPER(BTRIM(ba.articulo_id))
            WHERE src.stock_consolidado > 0.0001
              AND NOT (
                  COALESCE(ba.es_pack, false) = true
                  AND ba.pack_hijo_codigo IS NOT NULL
                  AND BTRIM(ba.pack_hijo_codigo) <> ''
              )
            ORDER BY ba.articulo_id
        `),
        // 2. Presupuestos activos sin facturar (separados/en ruta -> Bolsillo 5; pendientes de armar -> nota informativa)
        db.query(`
            SELECT
                p.id AS presupuesto_id,
                p.fecha,
                COALESCE(c.nombre || ' ' || c.apellido, c.nombre, c.apellido, p.id_cliente::text) AS cliente,
                COALESCE(p.estado, '') AS presup_estado,
                COALESCE(p.secuencia, 'Imprimir') AS secuencia,
                COALESCE(p.estado_logistico, 'SIN_ESTADO') AS estado_logistico,
                p.id_ruta,
                r.estado AS ruta_estado,
                ba.articulo_id,
                COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), NULLIF(BTRIM(ba.descripcion), ''), ba.articulo_id) AS descripcion,
                pd.cantidad::numeric AS cantidad,
                COALESCE(ba.kilos_unidad, 0)::numeric AS kilos_unidad,
                COALESCE(ba.costo_base, 0)::numeric AS costo_base,
                COALESCE(ba.porcentaje_iva, 21.00)::numeric AS porcentaje_iva
            FROM public.presupuestos p
            JOIN public.presupuestos_detalles pd ON pd.id_presupuesto = p.id
            INNER JOIN public.bunker_articulos ba
                ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(pd.articulo))
                OR (ba.codigo_barras IS NOT NULL AND BTRIM(ba.codigo_barras) <> '' AND BTRIM(ba.codigo_barras) = BTRIM(pd.articulo))
            LEFT JOIN public.clientes c ON c.cliente_id::text = p.id_cliente::text
            LEFT JOIN public.rutas r ON r.id = p.id_ruta
            WHERE p.activo = true
              AND COALESCE(p.archivado, false) = false
              AND COALESCE(p.tipo_comprobante, '') <> 'Orden de Retiro'
              AND COALESCE(p.estado, '') NOT IN (
                  'Anulado', 'Anulado por el Cliente', 'ANULADO', 'Sin Confirmar',
                  'Standby', 'STANDBY', 'Facturado', 'Entregado', 'Conciliado',
                  'Retirado', 'Recibido', 'Administrativa NC', 'Muestra de Fraccionados', 'Orden de Retiro'
              )
              AND COALESCE(p.secuencia, 'Imprimir') NOT IN ('Standby', 'STANDBY', 'Entregado', 'Finalizado', 'Cancelado')
              AND COALESCE(p.estado_logistico, '') NOT IN ('ENTREGADO', 'ENTREGADO_DEPOSITO')
              AND p.factura_id IS NULL
              AND p.id_factura_lomasoft IS NULL
              AND (p.comprobante_lomasoft IS NULL OR BTRIM(p.comprobante_lomasoft) = '')
              AND COALESCE(pd.es_saldo_ingrediente, false) = false
              AND NOT EXISTS (
                  SELECT 1 FROM public.nodos_pedidos_vecinos npv
                  WHERE npv.presupuesto_id_local = p.id
                    AND (COALESCE(npv.stock_descontado_deposito, false) = true OR COALESCE(npv.stock_descontado_fulfillment, false) = true)
              )
            ORDER BY p.fecha ASC, p.id ASC
        `),
        // 3. Ingredientes e insumos en planta (stock abierto + bultos cerrados)
        db.query(`
            WITH lotes_ing AS (
                SELECT
                    d.destino_id::int AS ing_id,
                    SUM(GREATEST(d.cantidad_asignada - COALESCE(d.cantidad_abierta, 0), 0))::numeric AS bultos_cerrados,
                    SUM(
                        GREATEST(d.cantidad_asignada - COALESCE(d.cantidad_abierta, 0), 0)
                        * (COALESCE(d.kilos_asignados, 0) / NULLIF(d.cantidad_asignada, 0))
                    )::numeric AS qty_cerrada
                FROM public.bunker_lotes_destinos d
                WHERE d.tipo_destino = 'INGREDIENTE_PRODUCCION'
                  AND d.destino_id ~ '^[0-9]+$'
                GROUP BY d.destino_id::int
            )
            SELECT
                i.id,
                i.nombre,
                i.unidad_medida,
                COALESCE(i.es_insumo, false) AS es_insumo,
                COALESCE(i.rol_ingrediente, 'MATERIA_PRIMA') AS rol_ingrediente,
                (CASE WHEN COALESCE(i.stock_actual, 0) > 0.0001 THEN COALESCE(i.stock_actual, 0) ELSE 0 END)::numeric AS qty_abierta,
                COALESCE(l.bultos_cerrados, 0)::numeric AS bultos_cerrados,
                COALESCE(l.qty_cerrada, 0)::numeric AS qty_cerrada,
                ((CASE WHEN COALESCE(i.stock_actual, 0) > 0.0001 THEN COALESCE(i.stock_actual, 0) ELSE 0 END) + COALESCE(l.qty_cerrada, 0))::numeric AS qty_total,
                COALESCE(i.costo_patron, 0)::numeric AS costo_patron,
                COALESCE(
                    (SELECT ba_v.porcentaje_iva FROM public.bunker_articulos ba_v
                     WHERE i.articulo_vinculado_numero IS NOT NULL
                       AND LOWER(TRIM(ba_v.articulo_id)) = LOWER(TRIM(i.articulo_vinculado_numero))
                       AND ba_v.porcentaje_iva IS NOT NULL LIMIT 1),
                    (SELECT ba_j.porcentaje_iva FROM public.ingrediente_bunker_articulos iba_j
                     JOIN public.bunker_articulos ba_j ON LOWER(TRIM(ba_j.articulo_id)) = LOWER(TRIM(iba_j.bunker_articulo_id))
                     WHERE iba_j.ingrediente_id = i.id AND ba_j.porcentaje_iva IS NOT NULL
                     ORDER BY iba_j.created_at DESC LIMIT 1),
                    (SELECT ba_f.porcentaje_iva FROM public.receta_ingredientes ri_f
                     JOIN public.recetas r_f ON r_f.id = ri_f.receta_id
                     JOIN public.bunker_articulos ba_f ON LOWER(TRIM(ba_f.articulo_id)) = LOWER(TRIM(r_f.articulo_numero))
                     WHERE ri_f.ingrediente_id = i.id AND COALESCE(i.es_insumo, false) = false
                       AND COALESCE(ba_f.familia_id, 0) <> 42 AND ba_f.porcentaje_iva IS NOT NULL LIMIT 1),
                    21.00
                )::numeric AS iva_pct
            FROM public.ingredientes i
            LEFT JOIN lotes_ing l ON l.ing_id = i.id
            WHERE ((CASE WHEN COALESCE(i.stock_actual, 0) > 0.0001 THEN COALESCE(i.stock_actual, 0) ELSE 0 END) + COALESCE(l.qty_cerrada, 0)) > 0.0001
            ORDER BY i.id
        `),
        // 4A. WIP carros abiertos con egresos en stock_ventas_movimientos
        db.query(`
            SELECT
                cp.id AS carro_id,
                cp.linea_negocio,
                COALESCE(u.nombre_completo, 'Colaborador') AS usuario_nombre,
                ba.articulo_id,
                COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), NULLIF(BTRIM(ba.descripcion), ''), ba.articulo_id) AS descripcion,
                ABS(svm.cantidad)::numeric AS cantidad,
                COALESCE(NULLIF(ba.kilos_unidad, 0), 0)::numeric AS kilos_unidad,
                COALESCE(ba.costo_base, 0)::numeric AS costo_base,
                COALESCE(ba.porcentaje_iva, 21.00)::numeric AS porcentaje_iva
            FROM public.carros_produccion cp
            JOIN public.stock_ventas_movimientos svm ON svm.carro_id = cp.id
            INNER JOIN public.bunker_articulos ba
                ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(svm.articulo_numero))
            LEFT JOIN public.usuarios u ON u.id = cp.usuario_id
            WHERE cp.fecha_confirmacion IS NULL
              AND svm.cantidad < 0
              AND LOWER(COALESCE(svm.tipo, '')) LIKE '%egreso%'
            ORDER BY cp.id DESC, ba.articulo_id
        `),
        // 4B. WIP carros abiertos con egresos en ingredientes_movimientos
        db.query(`
            SELECT
                cp.id AS carro_id,
                COALESCE(u.nombre_completo, 'Colaborador') AS usuario_nombre,
                i.id AS ingrediente_id,
                i.nombre AS descripcion,
                COALESCE(i.es_insumo, false) AS es_insumo,
                ABS(im.kilos)::numeric AS cantidad,
                COALESCE(i.costo_patron, 0)::numeric AS costo_patron,
                COALESCE(
                    (SELECT ba_v.porcentaje_iva FROM public.bunker_articulos ba_v
                     WHERE i.articulo_vinculado_numero IS NOT NULL
                       AND LOWER(TRIM(ba_v.articulo_id)) = LOWER(TRIM(i.articulo_vinculado_numero))
                       AND ba_v.porcentaje_iva IS NOT NULL LIMIT 1),
                    21.00
                )::numeric AS iva_pct
            FROM public.carros_produccion cp
            JOIN public.ingredientes_movimientos im ON im.carro_id = cp.id
            JOIN public.ingredientes i ON i.id = im.ingrediente_id
            LEFT JOIN public.usuarios u ON u.id = cp.usuario_id
            WHERE cp.fecha_confirmacion IS NULL
              AND im.kilos < 0
            ORDER BY cp.id DESC, i.id
        `),
        // 4C. Stock domiciliario positivo en colaboradores (ingredientes_stock_usuarios)
        db.query(`
            SELECT
                isu.usuario_id,
                COALESCE(u.nombre_completo, 'Usuario #' || isu.usuario_id) AS usuario_nombre,
                i.id AS ingrediente_id,
                i.nombre AS descripcion,
                COALESCE(i.es_insumo, false) AS es_insumo,
                SUM(isu.cantidad)::numeric AS saldo,
                COALESCE(i.costo_patron, 0)::numeric AS costo_patron,
                COALESCE(
                    (SELECT ba_v.porcentaje_iva FROM public.bunker_articulos ba_v
                     WHERE i.articulo_vinculado_numero IS NOT NULL
                       AND LOWER(TRIM(ba_v.articulo_id)) = LOWER(TRIM(i.articulo_vinculado_numero))
                       AND ba_v.porcentaje_iva IS NOT NULL LIMIT 1),
                    21.00
                )::numeric AS iva_pct
            FROM public.ingredientes_stock_usuarios isu
            JOIN public.ingredientes i ON i.id = isu.ingrediente_id
            LEFT JOIN public.usuarios u ON u.id = isu.usuario_id
            GROUP BY isu.usuario_id, u.nombre_completo, i.id, i.nombre, i.es_insumo, i.costo_patron, i.articulo_vinculado_numero
            HAVING SUM(isu.cantidad) > 0.0001
            ORDER BY isu.usuario_id, i.id
        `),
        // 5A. En tránsito B2B (facturado y descontado, aún no entregado/anulado)
        db.query(`
            SELECT
                p.id AS presupuesto_id,
                p.fecha,
                COALESCE(c.nombre || ' ' || c.apellido, c.nombre, c.apellido, p.id_cliente::text) AS cliente,
                p.estado,
                COALESCE(p.estado_logistico, 'PENDIENTE') AS estado_logistico,
                ba.articulo_id,
                COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), NULLIF(BTRIM(ba.descripcion), ''), ba.articulo_id) AS descripcion,
                pd.cantidad::numeric AS cantidad,
                COALESCE(NULLIF(ba.kilos_unidad, 0), 0)::numeric AS kilos_unidad,
                COALESCE(ba.costo_base, 0)::numeric AS costo_base,
                COALESCE(ba.porcentaje_iva, 21.00)::numeric AS porcentaje_iva
            FROM public.presupuestos p
            JOIN public.factura_facturas ff ON ff.id = p.factura_id
            JOIN public.presupuestos_detalles pd ON pd.id_presupuesto = p.id
            INNER JOIN public.bunker_articulos ba
                ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(pd.articulo))
                OR (ba.codigo_barras IS NOT NULL AND BTRIM(ba.codigo_barras) <> '' AND BTRIM(ba.codigo_barras) = BTRIM(pd.articulo))
            LEFT JOIN public.clientes c ON c.cliente_id::text = p.id_cliente::text
            WHERE COALESCE(LOWER(p.tipo_comprobante), '') <> 'orden de retiro'
              AND COALESCE(UPPER(ff.estado), '') NOT IN ('ANULADA', 'RECHAZADA', 'BORRADOR')
              AND COALESCE(ff.stock_descontado, true) = true
              AND COALESCE(LOWER(p.estado), '') NOT IN ('entregado', 'anulado', 'anulado por el cliente', 'cancelado')
              AND COALESCE(LOWER(p.estado_logistico), '') NOT IN ('entregado', 'entregado_deposito', 'omitido')
              AND COALESCE(pd.es_saldo_ingrediente, false) = false
              AND NOT EXISTS (
                  SELECT 1 FROM public.nodos_pedidos_vecinos npv
                  WHERE npv.presupuesto_id_local = p.id
                    AND (COALESCE(npv.stock_descontado_deposito, false) = true OR COALESCE(npv.stock_descontado_fulfillment, false) = true)
              )
            ORDER BY p.fecha DESC, p.id DESC
        `),
        // 5B. En tránsito Nodos Vecinos (stock descontado en depósito/fulfillment, aún no entregado)
        db.query(`
            SELECT
                npv.id AS pedido_id,
                npv.codigo_pedido,
                npv.estado_operativo,
                ba.articulo_id,
                COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), NULLIF(BTRIM(ba.descripcion), ''), ba.articulo_id) AS descripcion,
                npi.cantidad::numeric AS cantidad,
                COALESCE(NULLIF(ba.kilos_unidad, 0), 0)::numeric AS kilos_unidad,
                COALESCE(ba.costo_base, 0)::numeric AS costo_base,
                COALESCE(ba.porcentaje_iva, 21.00)::numeric AS porcentaje_iva
            FROM public.nodos_pedidos_vecinos npv
            JOIN public.nodos_pedidos_items npi ON npi.pedido_id = npv.id
            LEFT JOIN public.nodos_articulos_catalogo nac ON nac.id = npi.articulo_catalogo_id
            INNER JOIN public.bunker_articulos ba
                ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(COALESCE(NULLIF(BTRIM(npi.sku_nodo), ''), nac.sku_nodo)))
            WHERE (COALESCE(npv.stock_descontado_deposito, false) = true OR COALESCE(npv.stock_descontado_fulfillment, false) = true)
              AND COALESCE(UPPER(npv.estado_operativo), '') NOT IN ('ENTREGADO', 'ANULADO', 'CANCELADO')
            ORDER BY npv.id DESC
        `),
        // 6A. Mantenimiento / Cuarentena Búnker (solo registros realmente VIVOS, excluye descartes/históricos)
        db.query(`
            SELECT
                mm.id AS mov_id,
                ba.articulo_id,
                COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), NULLIF(BTRIM(ba.descripcion), ''), ba.articulo_id) AS descripcion,
                mm.cantidad::numeric AS stock_mantenimiento,
                COALESCE(NULLIF(ba.kilos_unidad, 0), NULLIF(src.kilos_unidad, 0), 0)::numeric AS kilos_unidad,
                COALESCE(ba.costo_base, 0)::numeric AS costo_base,
                COALESCE(ba.porcentaje_iva, 21.00)::numeric AS porcentaje_iva,
                mm.tipo_movimiento,
                mm.estado
            FROM public.mantenimiento_movimientos mm
            INNER JOIN public.bunker_articulos ba
                ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(mm.articulo_numero))
                OR (ba.codigo_barras IS NOT NULL AND BTRIM(ba.codigo_barras) <> '' AND BTRIM(ba.codigo_barras) = BTRIM(mm.articulo_numero))
            LEFT JOIN public.stock_real_consolidado src
                ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
            WHERE mm.articulo_numero IS NOT NULL
              AND BTRIM(mm.articulo_numero) <> ''
              AND mm.estado IN ('PENDIENTE', 'CONCILIADO', 'BORRADOR', 'EN_TRATAMIENTO')
              AND mm.tipo_movimiento IN ('INGRESO', 'TRASLADO_INTERNO_VENTAS', 'TRASLADO_INTERNO_INGREDIENTES', 'RETORNO_TRATAMIENTO', 'RETIRO_TRATAMIENTO')
              AND mm.cantidad > 0.0001
            ORDER BY mm.id DESC
        `),
        // 6B. Mantenimiento / Cuarentena Ingredientes
        db.query(`
            SELECT
                mm.id AS mov_id,
                i.id AS ingrediente_id,
                i.nombre AS descripcion,
                COALESCE(i.es_insumo, false) AS es_insumo,
                mm.cantidad::numeric AS cantidad,
                COALESCE(i.costo_patron, 0)::numeric AS costo_patron,
                21.00::numeric AS iva_pct
            FROM public.mantenimiento_movimientos mm
            JOIN public.ingredientes i ON i.id = mm.ingrediente_id
            WHERE mm.ingrediente_id IS NOT NULL
              AND mm.estado IN ('PENDIENTE', 'CONCILIADO', 'BORRADOR', 'EN_TRATAMIENTO')
              AND mm.tipo_movimiento IN ('INGRESO', 'TRASLADO_INTERNO_VENTAS', 'TRASLADO_INTERNO_INGREDIENTES', 'RETORNO_TRATAMIENTO', 'RETIRO_TRATAMIENTO')
              AND mm.cantidad > 0.0001
            ORDER BY mm.id DESC
        `),
        // 7A. Negativos Búnker (< -0.01)
        db.query(`
            SELECT
                ba.articulo_id,
                COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), ba.articulo_id) AS descripcion,
                src.stock_consolidado::numeric AS stock_consolidado,
                COALESCE(ba.costo_base, 0)::numeric AS costo_base
            FROM public.stock_real_consolidado src
            INNER JOIN public.bunker_articulos ba
                ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(src.articulo_numero))
            WHERE src.stock_consolidado < -0.01
            ORDER BY src.stock_consolidado ASC
        `),
        // 7B. Negativos Ingredientes (< -0.01)
        db.query(`
            SELECT
                i.id,
                i.nombre AS descripcion,
                i.stock_actual::numeric AS stock_actual,
                COALESCE(i.costo_patron, 0)::numeric AS costo_patron
            FROM public.ingredientes i
            WHERE i.stock_actual < -0.01
            ORDER BY i.stock_actual ASC
        `)
    ]);

    const itemsPorBolsillo = {
        LDN1_COMPRA_DIRECTA: [],
        LDN2_PRODUCCION_PROPIA: [],
        INGREDIENTES_PLANTA: [],
        WIP_EXTERNO_SATELITE: [],
        EN_TRANSITO: []
    };
    const mantenimientoItems = [];

    const resumenBolsillos = {
        LDN1_COMPRA_DIRECTA: crearResumenVacio(BOLSILLOS_META.LDN1_COMPRA_DIRECTA),
        LDN2_PRODUCCION_PROPIA: {
            ...crearResumenVacio(BOLSILLOS_META.LDN2_PRODUCCION_PROPIA),
            desglose_lineas: {}
        },
        INGREDIENTES_PLANTA: {
            ...crearResumenVacio(BOLSILLOS_META.INGREDIENTES_PLANTA),
            materia_prima: crearResumenVacio({ nombre: 'Materia Prima Alimenticia' }),
            insumos_envases: crearResumenVacio({ nombre: 'Insumos / Envases / Bolsas' })
        },
        WIP_EXTERNO_SATELITE: {
            ...crearResumenVacio(BOLSILLOS_META.WIP_EXTERNO_SATELITE),
            wip_carros: crearResumenVacio({ nombre: 'WIP Carros Externos Abiertos' }),
            satelite_usuarios: crearResumenVacio({ nombre: 'Stock Domiciliario Colaboradores' })
        },
        EN_TRANSITO: {
            ...crearResumenVacio(BOLSILLOS_META.EN_TRANSITO),
            facturado_o_nodos: crearResumenVacio({ nombre: 'Facturado / Nodos despachados' }),
            separado_sin_facturar: crearResumenVacio({ nombre: 'Separado / En Camioneta sin facturar' })
        }
    };
    const resumenMantenimiento = crearResumenVacio({
        key: 'MANTENIMIENTO',
        nombre: 'Cuarentena / Mantenimiento (Apartado)'
    });

    const salud = {
        sin_costo: [],
        stocks_negativos: [],
        desfasaje_receta: []
    };

    // Índice de stock físico disponible por SKU para reclasificar pedidos ya separados sin doble conteo
    const stockDisponiblePorSku = new Map();
    const rowBunkerPorSku = new Map();
    for (const row of bunkerStockRes.rows) {
        const skuKey = String(row.articulo_id || '').trim().toUpperCase();
        stockDisponiblePorSku.set(skuKey, Number(row.stock_consolidado || 0));
        rowBunkerPorSku.set(skuKey, row);
    }

    // Separar presupuestos sin facturar en:
    //  Grupo A: Pedido_Listo / En_Camino / En_Reparto o ruta activa -> pasa a Bolsillo 5 y se resta de Estantería Libre (0% doble conteo)
    //  Grupo B: Pendientes de armar -> permanecen en Estantería Libre y se muestran como nota informativa
    const itemsSeparadosEnTransito = [];
    const reservasResumen = {
        total_neto: 0,
        total_con_iva: 0,
        total_kilos: 0,
        cantidad_pedidos: 0,
        pedido_listo_neto: 0,
        pedido_listo_con_iva: 0,
        pedido_listo_kilos: 0,
        pedido_listo_pedidos: 0,
        pedidos: []
    };
    const reservasPorPedido = new Map();

    for (const r of reservasSinFacturarRes.rows) {
        const rutaEstado = String(r.ruta_estado || '').trim().toUpperCase();
        const rutaActiva = r.id_ruta !== null && r.id_ruta !== undefined && !['FINALIZADA', 'CANCELADA', 'COMPLETADA'].includes(rutaEstado);
        const seq = String(r.secuencia || '').trim();
        const esSeparadoOEnRuta = ['Pedido_Listo', 'En_Camino', 'En_Reparto'].includes(seq) || rutaActiva;

        const qtyPed = Number(r.cantidad || 0);
        const skuKey = String(r.articulo_id || '').trim().toUpperCase();

        if (esSeparadoOEnRuta && qtyPed > 0.0001) {
            const dispActual = Number(stockDisponiblePorSku.get(skuKey) || 0);
            const qtyTransferible = round4(Math.min(qtyPed, dispActual));
            if (qtyTransferible > 0.0001) {
                stockDisponiblePorSku.set(skuKey, round4(dispActual - qtyTransferible));
                const bunkerRow = rowBunkerPorSku.get(skuKey);
                itemsSeparadosEnTransito.push({
                    presupuesto_id: Number(r.presupuesto_id),
                    cliente: r.cliente,
                    secuencia: seq || 'Pedido_Listo',
                    id_ruta: r.id_ruta,
                    articulo_id: r.articulo_id,
                    descripcion: r.descripcion,
                    cantidad: qtyTransferible,
                    kilos_unidad: bunkerRow ? Number(bunkerRow.kilos_unidad || 0) : Number(r.kilos_unidad || 0),
                    costo_base: bunkerRow ? Number(bunkerRow.costo_base || 0) : Number(r.costo_base || 0),
                    porcentaje_iva: bunkerRow ? Number(bunkerRow.porcentaje_iva || 21) : Number(r.porcentaje_iva || 21)
                });
            }
            continue;
        }

        const ku = Number(r.kilos_unidad || 0);
        const neto = round2(qtyPed * Number(r.costo_base || 0));
        const iva = round2(neto * (normalizarAlicuotaIva(r.porcentaje_iva) / 100));
        const conIva = round2(neto + iva);
        const kg = round3(qtyPed * ku);

        reservasResumen.total_neto = round2(reservasResumen.total_neto + neto);
        reservasResumen.total_con_iva = round2(reservasResumen.total_con_iva + conIva);
        reservasResumen.total_kilos = round3(reservasResumen.total_kilos + kg);

        const pid = Number(r.presupuesto_id);
        if (!reservasPorPedido.has(pid)) {
            reservasPorPedido.set(pid, {
                presupuesto_id: pid,
                fecha: r.fecha,
                cliente: r.cliente,
                secuencia: seq,
                estado_logistico: r.estado_logistico,
                neto: 0,
                con_iva: 0,
                kilos: 0,
                items_count: 0
            });
        }
        const ped = reservasPorPedido.get(pid);
        ped.neto = round2(ped.neto + neto);
        ped.con_iva = round2(ped.con_iva + conIva);
        ped.kilos = round3(ped.kilos + kg);
        ped.items_count += 1;
    }
    reservasResumen.pedidos = Array.from(reservasPorPedido.values());
    reservasResumen.cantidad_pedidos = reservasResumen.pedidos.length;
    resumenBolsillos.LDN1_COMPRA_DIRECTA.nota_reservas_sin_facturar = reservasResumen;

    // Procesar Bolsillos 1 y 2 (Búnker Estantería Libre)
    for (const row of bunkerStockRes.rows) {
        const stTotal = Number(row.stock_consolidado || 0);
        const skuKey = String(row.articulo_id || '').trim().toUpperCase();
        const stLibre = round4(Number(stockDisponiblePorSku.get(skuKey) || 0));
        const ku = Number(row.kilos_unidad || 0);
        const costoBase = Number(row.costo_base || 0);
        const iva = Number(row.porcentaje_iva || 21);
        const cls = clasificarArticuloLdn(indiceLdn, row.articulo_id);
        const ldnNum = Number(cls?.ldn || 1);
        const esWipEstanteria = String(cls?.tipo_estructura || '').startsWith('WIP_');

        if (costoBase <= 0) {
            salud.sin_costo.push({
                origen: 'BUNKER',
                codigo: row.articulo_id,
                descripcion: row.descripcion,
                stock: round4(stTotal),
                unidad: 'u.',
                titulo_humano: `[${row.articulo_id}] ${row.descripcion} — ${fmtArNum(stTotal, 2)} u. sin costo cargado`,
                explicacion_humana: `Hay ${fmtArNum(stTotal, 2)} u. en stock pero el costo base en Búnker es $0,00, por lo que está sumando $0 al capital. Conviene cargar su costo real en Búnker.`,
                url_accion: 'http://localhost:3005/pages/bunker.html',
                label_accion: 'Cargar costo en Búnker'
            });
        }

        const costoReceta = Number(row.costo_receta || 0);
        if (
            row.receta_id &&
            costoReceta > 0 &&
            String(row.modo_abastecimiento || 'AUTO').toUpperCase() !== 'COMPRA_DIRECTA'
        ) {
            const desvio = Math.abs(costoBase - costoReceta) / costoReceta;
            if (desvio > 0.25) {
                const desvioPct = round2(((costoBase - costoReceta) / costoReceta) * 100);
                const arribaAbajo = desvioPct >= 0 ? 'por encima' : 'por debajo';
                salud.desfasaje_receta.push({
                    codigo: row.articulo_id,
                    descripcion: row.descripcion,
                    costo_base: round2(costoBase),
                    costo_receta: round2(costoReceta),
                    desvio_pct: desvioPct,
                    titulo_humano: `[${row.articulo_id}] ${row.descripcion} — costo ${desvioPct > 0 ? '+' : ''}${fmtArNum(desvioPct, 1)}% respecto a su receta`,
                    explicacion_humana: `El costo base cargado en Búnker (${fmtArMoney(costoBase)}) quedó un ${fmtArNum(Math.abs(desvioPct), 1)}% ${arribaAbajo} del costo calculado por su receta vigente (${fmtArMoney(costoReceta)}). Conviene revisar y alinear el costo.`,
                    url_accion: 'http://localhost:3002/pages/pizarra-simulacion.html',
                    label_accion: 'Revisar costo y receta'
                });
            }
        }

        if (stLibre <= 0.0001) {
            continue;
        }

        if (ldnNum === 1 && !esWipEstanteria) {
            const item = construirItemContable({
                bolsillo: 'LDN1_COMPRA_DIRECTA',
                codigo_o_id: row.articulo_id,
                descripcion: row.descripcion,
                ldn_o_subtipo: 'LDN 1',
                cantidad: stLibre,
                unidad: 'u.',
                kilos_equivalentes: stLibre * ku,
                costo_unitario_neto: costoBase,
                alicuota_iva: iva
            });
            itemsPorBolsillo.LDN1_COMPRA_DIRECTA.push(item);
            acumularItemEnResumen(resumenBolsillos.LDN1_COMPRA_DIRECTA, item);
        } else {
            const subtipo = esWipEstanteria ? 'WIP Estantería' : `LDN ${ldnNum}`;
            const item = construirItemContable({
                bolsillo: 'LDN2_PRODUCCION_PROPIA',
                codigo_o_id: row.articulo_id,
                descripcion: row.descripcion,
                ldn_o_subtipo: subtipo,
                cantidad: stLibre,
                unidad: 'u.',
                kilos_equivalentes: stLibre * ku,
                costo_unitario_neto: costoBase,
                alicuota_iva: iva
            });
            itemsPorBolsillo.LDN2_PRODUCCION_PROPIA.push(item);
            acumularItemEnResumen(resumenBolsillos.LDN2_PRODUCCION_PROPIA, item);

            if (!resumenBolsillos.LDN2_PRODUCCION_PROPIA.desglose_lineas[subtipo]) {
                resumenBolsillos.LDN2_PRODUCCION_PROPIA.desglose_lineas[subtipo] = crearResumenVacio({ nombre: subtipo });
            }
            acumularItemEnResumen(resumenBolsillos.LDN2_PRODUCCION_PROPIA.desglose_lineas[subtipo], item);
        }
    }

    // Procesar Bolsillo 3 (Ingredientes e Insumos en Planta)
    for (const row of ingredientesStockRes.rows) {
        const qty = Number(row.qty_total || 0);
        const costoPatron = Number(row.costo_patron || 0);
        const esInsumo = Boolean(row.es_insumo);

        if (costoPatron <= 0) {
            const unTxt = esInsumo ? 'u.' : 'kg';
            salud.sin_costo.push({
                origen: 'INGREDIENTE',
                codigo: `#${row.id}`,
                descripcion: row.nombre,
                stock: round4(qty),
                unidad: unTxt,
                titulo_humano: `Ingrediente #${row.id} — ${row.nombre} (${fmtArNum(qty, 2)} ${unTxt} sin costo patrón)`,
                explicacion_humana: `Hay ${fmtArNum(qty, 2)} ${unTxt} en planta pero el costo patrón es $0,00, por lo que no suma capital. Conviene actualizar su costo de compra en Ingredientes.`,
                url_accion: 'http://localhost:3002/pages/ingredientes.html',
                label_accion: 'Cargar costo en Ingredientes'
            });
        }

        const subtipo = esInsumo
            ? 'Insumo / Envase'
            : (row.rol_ingrediente === 'PUENTE_ELABORADO' ? 'Puente / Mix' : 'Materia Prima');

        const item = construirItemContable({
            bolsillo: 'INGREDIENTES_PLANTA',
            codigo_o_id: `#${row.id}`,
            descripcion: row.nombre,
            ldn_o_subtipo: subtipo,
            cantidad: qty,
            unidad: esInsumo ? 'u.' : 'kg',
            kilos_equivalentes: esInsumo ? 0 : qty,
            unidades_insumos: esInsumo ? qty : 0,
            costo_unitario_neto: costoPatron,
            alicuota_iva: Number(row.iva_pct || 21),
            meta: {
                qty_abierta: round4(row.qty_abierta),
                bultos_cerrados: round2(row.bultos_cerrados),
                qty_cerrada: round4(row.qty_cerrada)
            }
        });
        itemsPorBolsillo.INGREDIENTES_PLANTA.push(item);
        acumularItemEnResumen(resumenBolsillos.INGREDIENTES_PLANTA, item);
        if (esInsumo) {
            acumularItemEnResumen(resumenBolsillos.INGREDIENTES_PLANTA.insumos_envases, item);
        } else {
            acumularItemEnResumen(resumenBolsillos.INGREDIENTES_PLANTA.materia_prima, item);
        }
    }

    // Procesar Bolsillo 4 (WIP Carros Abiertos + Stock Satélite Colaboradores)
    for (const row of wipCarrosBunkerRes.rows) {
        const qty = Number(row.cantidad || 0);
        const ku = Number(row.kilos_unidad || 0);
        const item = construirItemContable({
            bolsillo: 'WIP_EXTERNO_SATELITE',
            codigo_o_id: `${row.articulo_id} (C#${row.carro_id})`,
            descripcion: `${row.descripcion} · Carro #${row.carro_id} (${row.usuario_nombre})`,
            ldn_o_subtipo: `WIP Carro #${row.carro_id}`,
            cantidad: qty,
            unidad: 'u.',
            kilos_equivalentes: qty * ku,
            costo_unitario_neto: Number(row.costo_base || 0),
            alicuota_iva: Number(row.porcentaje_iva || 21)
        });
        itemsPorBolsillo.WIP_EXTERNO_SATELITE.push(item);
        acumularItemEnResumen(resumenBolsillos.WIP_EXTERNO_SATELITE, item);
        acumularItemEnResumen(resumenBolsillos.WIP_EXTERNO_SATELITE.wip_carros, item);
    }

    for (const row of wipCarrosIngRes.rows) {
        const qty = Number(row.cantidad || 0);
        const esInsumo = Boolean(row.es_insumo);
        const item = construirItemContable({
            bolsillo: 'WIP_EXTERNO_SATELITE',
            codigo_o_id: `#${row.ingrediente_id} (C#${row.carro_id})`,
            descripcion: `${row.descripcion} · Carro #${row.carro_id} (${row.usuario_nombre})`,
            ldn_o_subtipo: `WIP Carro #${row.carro_id}`,
            cantidad: qty,
            unidad: esInsumo ? 'u.' : 'kg',
            kilos_equivalentes: esInsumo ? 0 : qty,
            unidades_insumos: esInsumo ? qty : 0,
            costo_unitario_neto: Number(row.costo_patron || 0),
            alicuota_iva: Number(row.iva_pct || 21)
        });
        itemsPorBolsillo.WIP_EXTERNO_SATELITE.push(item);
        acumularItemEnResumen(resumenBolsillos.WIP_EXTERNO_SATELITE, item);
        acumularItemEnResumen(resumenBolsillos.WIP_EXTERNO_SATELITE.wip_carros, item);
    }

    for (const row of sateliteUsuariosRes.rows) {
        const qty = Number(row.saldo || 0);
        const esInsumo = Boolean(row.es_insumo);
        const item = construirItemContable({
            bolsillo: 'WIP_EXTERNO_SATELITE',
            codigo_o_id: `#${row.ingrediente_id} (U#${row.usuario_id})`,
            descripcion: `${row.descripcion} · Domicilio ${row.usuario_nombre}`,
            ldn_o_subtipo: `Satélite · ${row.usuario_nombre}`,
            cantidad: qty,
            unidad: esInsumo ? 'u.' : 'kg',
            kilos_equivalentes: esInsumo ? 0 : qty,
            unidades_insumos: esInsumo ? qty : 0,
            costo_unitario_neto: Number(row.costo_patron || 0),
            alicuota_iva: Number(row.iva_pct || 21)
        });
        itemsPorBolsillo.WIP_EXTERNO_SATELITE.push(item);
        acumularItemEnResumen(resumenBolsillos.WIP_EXTERNO_SATELITE, item);
        acumularItemEnResumen(resumenBolsillos.WIP_EXTERNO_SATELITE.satelite_usuarios, item);
    }

    // Procesar Bolsillo 5 (Mercadería Separada / En Camioneta / En Tránsito)
    for (const row of transitoB2BRes.rows) {
        const qty = Number(row.cantidad || 0);
        const ku = Number(row.kilos_unidad || 0);
        const item = construirItemContable({
            bolsillo: 'EN_TRANSITO',
            codigo_o_id: `${row.articulo_id} (P#${row.presupuesto_id})`,
            descripcion: `${row.descripcion} · Presup. #${row.presupuesto_id} (${row.cliente})`,
            ldn_o_subtipo: `Facturado · ${row.estado_logistico}`,
            cantidad: qty,
            unidad: 'u.',
            kilos_equivalentes: qty * ku,
            costo_unitario_neto: Number(row.costo_base || 0),
            alicuota_iva: Number(row.porcentaje_iva || 21)
        });
        itemsPorBolsillo.EN_TRANSITO.push(item);
        acumularItemEnResumen(resumenBolsillos.EN_TRANSITO, item);
        acumularItemEnResumen(resumenBolsillos.EN_TRANSITO.facturado_o_nodos, item);
    }

    for (const row of transitoNodosRes.rows) {
        const qty = Number(row.cantidad || 0);
        const ku = Number(row.kilos_unidad || 0);
        const item = construirItemContable({
            bolsillo: 'EN_TRANSITO',
            codigo_o_id: `${row.articulo_id} (${row.codigo_pedido || row.pedido_id})`,
            descripcion: `${row.descripcion} · Nodo ${row.codigo_pedido || row.pedido_id}`,
            ldn_o_subtipo: `Nodo · ${row.estado_operativo}`,
            cantidad: qty,
            unidad: 'u.',
            kilos_equivalentes: qty * ku,
            costo_unitario_neto: Number(row.costo_base || 0),
            alicuota_iva: Number(row.porcentaje_iva || 21)
        });
        itemsPorBolsillo.EN_TRANSITO.push(item);
        acumularItemEnResumen(resumenBolsillos.EN_TRANSITO, item);
        acumularItemEnResumen(resumenBolsillos.EN_TRANSITO.facturado_o_nodos, item);
    }

    for (const sep of itemsSeparadosEnTransito) {
        const ku = Number(sep.kilos_unidad || 0);
        const subtipoSep = sep.id_ruta
            ? `En Camioneta · Ruta #${sep.id_ruta} (s/facturar)`
            : `Separado · ${sep.secuencia} (s/facturar)`;
        const item = construirItemContable({
            bolsillo: 'EN_TRANSITO',
            codigo_o_id: `${sep.articulo_id} (P#${sep.presupuesto_id})`,
            descripcion: `${sep.descripcion} · Presup. #${sep.presupuesto_id} (${sep.cliente})`,
            ldn_o_subtipo: subtipoSep,
            cantidad: sep.cantidad,
            unidad: 'u.',
            kilos_equivalentes: sep.cantidad * ku,
            costo_unitario_neto: Number(sep.costo_base || 0),
            alicuota_iva: Number(sep.porcentaje_iva || 21),
            meta: {
                origen_transito: 'SEPARADO_SIN_FACTURAR',
                presupuesto_id: sep.presupuesto_id
            }
        });
        itemsPorBolsillo.EN_TRANSITO.push(item);
        acumularItemEnResumen(resumenBolsillos.EN_TRANSITO, item);
        acumularItemEnResumen(resumenBolsillos.EN_TRANSITO.separado_sin_facturar, item);
    }

    // Procesar Apartado Cuarentena / Mantenimiento (NO suma al Total Sano)
    for (const row of mantBunkerRes.rows) {
        const qty = Number(row.stock_mantenimiento || 0);
        const ku = Number(row.kilos_unidad || 0);
        const item = construirItemContable({
            bolsillo: 'MANTENIMIENTO',
            codigo_o_id: row.articulo_id,
            descripcion: row.descripcion,
            ldn_o_subtipo: 'Cuarentena Búnker',
            cantidad: qty,
            unidad: 'u.',
            kilos_equivalentes: qty * ku,
            costo_unitario_neto: Number(row.costo_base || 0),
            alicuota_iva: Number(row.porcentaje_iva || 21)
        });
        mantenimientoItems.push(item);
        acumularItemEnResumen(resumenMantenimiento, item);
    }

    for (const row of mantIngRes.rows) {
        const qty = Number(row.cantidad || 0);
        const esInsumo = Boolean(row.es_insumo);
        const item = construirItemContable({
            bolsillo: 'MANTENIMIENTO',
            codigo_o_id: `#${row.ingrediente_id}`,
            descripcion: row.descripcion,
            ldn_o_subtipo: 'Cuarentena Ingrediente',
            cantidad: qty,
            unidad: esInsumo ? 'u.' : 'kg',
            kilos_equivalentes: esInsumo ? 0 : qty,
            unidades_insumos: esInsumo ? qty : 0,
            costo_unitario_neto: Number(row.costo_patron || 0),
            alicuota_iva: Number(row.iva_pct || 21)
        });
        mantenimientoItems.push(item);
        acumularItemEnResumen(resumenMantenimiento, item);
    }

    // Negativos relevantes para Semáforo Salud Contable
    for (const row of negBunkerRes.rows) {
        const st = Number(row.stock_consolidado || 0);
        const imp = round2(st * Number(row.costo_base || 0));
        salud.stocks_negativos.push({
            origen: 'BUNKER',
            codigo: row.articulo_id,
            descripcion: row.descripcion,
            stock: round4(st),
            unidad: 'u.',
            impacto_neto: imp,
            titulo_humano: `[${row.articulo_id}] ${row.descripcion} — stock negativo de ${fmtArNum(st, 2)} u.`,
            explicacion_humana: `El sistema registra ${fmtArNum(st, 2)} u. en Búnker (valor teórico ${fmtArMoney(imp)}, excluido de activos sanos). Suele ocurrir por ventas o envíos previos a registrar el ingreso físico; conviene ajustar en Búnker.`,
            url_accion: 'http://localhost:3005/pages/bunker.html',
            label_accion: 'Revisar en Búnker'
        });
    }
    for (const row of negIngRes.rows) {
        const st = Number(row.stock_actual || 0);
        const imp = round2(st * Number(row.costo_patron || 0));
        salud.stocks_negativos.push({
            origen: 'INGREDIENTE',
            codigo: `#${row.id}`,
            descripcion: row.descripcion,
            stock: round4(st),
            unidad: 'kg',
            impacto_neto: imp,
            titulo_humano: `Ingrediente #${row.id} — ${row.descripcion} — stock negativo de ${fmtArNum(st, 2)} kg`,
            explicacion_humana: `El depósito marca un faltante contable de ${fmtArNum(st, 2)} kg (${fmtArMoney(imp)} a costo patrón). Ocurre cuando se descuenta un carro o fraccionamiento antes de ingresar/abrir el bulto real o por diferencia de pesaje. Conviene verificar stock físico y corregir el saldo.`,
            url_accion: 'http://localhost:3002/pages/ingredientes.html',
            label_accion: 'Ajustar en Ingredientes'
        });
    }

    // Totales Generales de Mercadería Sana (suma exacta de los 5 bolsillos)
    const totalesSano = crearResumenVacio({ nombre: 'TOTAL CAPITAL SANO EN MERCADERÍA' });
    for (const key of Object.keys(BOLSILLOS_META)) {
        const r = resumenBolsillos[key];
        totalesSano.items_count += r.items_count;
        totalesSano.kilos = round3(totalesSano.kilos + r.kilos);
        totalesSano.unidades_insumos = round2(totalesSano.unidades_insumos + r.unidades_insumos);
        totalesSano.neto_sin_iva = round2(totalesSano.neto_sin_iva + r.neto_sin_iva);
        totalesSano.iva_105 = round2(totalesSano.iva_105 + r.iva_105);
        totalesSano.iva_21 = round2(totalesSano.iva_21 + r.iva_21);
        totalesSano.iva_otros = round2(totalesSano.iva_otros + r.iva_otros);
    }
    totalesSano.iva_total = round2(totalesSano.iva_105 + totalesSano.iva_21 + totalesSano.iva_otros);
    totalesSano.total_con_iva = round2(totalesSano.neto_sin_iva + totalesSano.iva_total);

    // Ordenar ítems por subtotal_neto DESC y calcular % sobre el Capital Sano Neto
    const basePct = totalesSano.neto_sin_iva > 0 ? totalesSano.neto_sin_iva : 1;
    for (const key of Object.keys(itemsPorBolsillo)) {
        itemsPorBolsillo[key].sort((a, b) => b.subtotal_neto - a.subtotal_neto);
        for (const it of itemsPorBolsillo[key]) {
            it.porcentaje_total = round2((it.subtotal_neto / basePct) * 100);
        }
    }
    mantenimientoItems.sort((a, b) => b.subtotal_neto - a.subtotal_neto);

    const nivelSalud = salud.sin_costo.length > 0
        ? 'CRITICO'
        : ((salud.stocks_negativos.length > 0 || salud.desfasaje_receta.length > 0) ? 'ADVERTENCIA' : 'OK');

    return {
        fecha_calculo: new Date().toISOString(),
        totales: totalesSano,
        bolsillos: resumenBolsillos,
        mantenimiento: resumenMantenimiento,
        items_por_bolsillo: {
            ...itemsPorBolsillo,
            MANTENIMIENTO: mantenimientoItems
        },
        salud_contable: {
            nivel: nivelSalud,
            total_alertas: salud.sin_costo.length + salud.stocks_negativos.length + salud.desfasaje_receta.length,
            ...salud
        }
    };
}

/**
 * Captura y persiste una Foto Patrimonial inmutable (cabecera + detalle completo).
 */
async function capturarFotoPatrimonial(db, payload = {}) {
    await asegurarTablasCapitalMercaderia(db);

    const periodoEtiqueta = String(payload.periodo_etiqueta || '').trim();
    if (!periodoEtiqueta) {
        const err = new Error('El campo "periodo_etiqueta" es obligatorio.');
        err.statusCode = 400;
        throw err;
    }

    const tipoCaptura = String(payload.tipo_captura || 'MANUAL').trim().toUpperCase();
    if (!['MANUAL', 'CIERRE_MENSUAL'].includes(tipoCaptura)) {
        const err = new Error('tipo_captura inválido. Permitidos: MANUAL, CIERRE_MENSUAL.');
        err.statusCode = 400;
        throw err;
    }

    let cotizacionUsd = null;
    if (payload.cotizacion_usd_referencia !== undefined && payload.cotizacion_usd_referencia !== null && String(payload.cotizacion_usd_referencia).trim() !== '') {
        const numUsd = Number(payload.cotizacion_usd_referencia);
        if (!Number.isFinite(numUsd) || numUsd <= 0) {
            const err = new Error('La cotización USD de referencia debe ser mayor a 0.');
            err.statusCode = 400;
            throw err;
        }
        cotizacionUsd = Number(numUsd.toFixed(4));
    }

    const nota = payload.nota ? String(payload.nota).trim() : null;
    const creadoPor = payload.creado_por ? String(payload.creado_por).trim().slice(0, 120) : 'Tesorería LAMDA';

    const monitor = await calcularMonitorVivoCapital(db);
    const t = monitor.totales;
    const resumenJson = {
        bolsillos: monitor.bolsillos,
        mantenimiento: monitor.mantenimiento,
        salud_contable: {
            nivel: monitor.salud_contable.nivel,
            total_alertas: monitor.salud_contable.total_alertas
        }
    };

    const filasDetalle = [];
    for (const key of [...Object.keys(BOLSILLOS_META), 'MANTENIMIENTO']) {
        for (const it of (monitor.items_por_bolsillo[key] || [])) {
            filasDetalle.push(it);
        }
    }

    const tieneConnect = typeof db.connect === 'function';
    const client = tieneConnect ? await db.connect() : db;
    try {
        await client.query('BEGIN');

        const cabRes = await client.query(
            `INSERT INTO public.finanzas_fotos_patrimoniales_cabecera (
                periodo_etiqueta, tipo_captura, nota,
                total_neto_sin_iva, total_iva_105, total_iva_21, total_con_iva,
                total_kilos, total_unidades_insumos, valor_mantenimiento_neto,
                resumen_bolsillos_json, cotizacion_usd_referencia, creado_por
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13)
             RETURNING *`,
            [
                periodoEtiqueta.slice(0, 80),
                tipoCaptura,
                nota,
                t.neto_sin_iva,
                t.iva_105,
                t.iva_21,
                t.total_con_iva,
                t.kilos,
                t.unidades_insumos,
                monitor.mantenimiento.neto_sin_iva,
                JSON.stringify(resumenJson),
                cotizacionUsd,
                creadoPor
            ]
        );
        const cabecera = cabRes.rows[0];
        const fotoId = Number(cabecera.id);

        if (filasDetalle.length > 0) {
            const cols = [
                filasDetalle.map(() => fotoId),
                filasDetalle.map((r) => r.bolsillo),
                filasDetalle.map((r) => r.codigo_o_id.slice(0, 80)),
                filasDetalle.map((r) => r.descripcion),
                filasDetalle.map((r) => (r.ldn_o_subtipo || '').slice(0, 60)),
                filasDetalle.map((r) => r.cantidad),
                filasDetalle.map((r) => (r.unidad || 'u.').slice(0, 24)),
                filasDetalle.map((r) => r.kilos_equivalentes),
                filasDetalle.map((r) => r.costo_unitario_neto),
                filasDetalle.map((r) => r.alicuota_iva),
                filasDetalle.map((r) => r.subtotal_neto),
                filasDetalle.map((r) => r.subtotal_iva),
                filasDetalle.map((r) => r.subtotal_con_iva)
            ];

            await client.query(
                `INSERT INTO public.finanzas_fotos_patrimoniales_detalle (
                    foto_id, bolsillo, codigo_o_id, descripcion, ldn_o_subtipo,
                    cantidad, unidad, kilos_equivalentes, costo_unitario_neto,
                    alicuota_iva, subtotal_neto, subtotal_iva, subtotal_con_iva
                 )
                 SELECT * FROM UNNEST(
                    $1::bigint[], $2::varchar[], $3::varchar[], $4::text[], $5::varchar[],
                    $6::numeric[], $7::varchar[], $8::numeric[], $9::numeric[],
                    $10::numeric[], $11::numeric[], $12::numeric[], $13::numeric[]
                 )`,
                cols
            );
        }

        await client.query('COMMIT');
        return {
            cabecera,
            total_filas_detalle: filasDetalle.length
        };
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        if (tieneConnect && typeof client.release === 'function') {
            client.release();
        }
    }
}

/**
 * Lista todas las fotos patrimoniales con comparación automática contra la foto anterior.
 */
async function listarFotosPatrimoniales(db) {
    await asegurarTablasCapitalMercaderia(db);
    const res = await db.query(`
        SELECT *
        FROM public.finanzas_fotos_patrimoniales_cabecera
        ORDER BY fecha_captura ASC, id ASC
    `);

    const enriquecidas = [];
    for (let i = 0; i < res.rows.length; i++) {
        const cur = res.rows[i];
        const prev = i > 0 ? res.rows[i - 1] : null;
        const netoCur = Number(cur.total_neto_sin_iva || 0);
        const kgCur = Number(cur.total_kilos || 0);
        const usdRef = cur.cotizacion_usd_referencia !== null ? Number(cur.cotizacion_usd_referencia) : null;

        let delta_neto = null;
        let delta_neto_pct = null;
        let delta_kilos = null;
        let delta_kilos_pct = null;

        if (prev) {
            const netoPrev = Number(prev.total_neto_sin_iva || 0);
            const kgPrev = Number(prev.total_kilos || 0);
            delta_neto = round2(netoCur - netoPrev);
            delta_neto_pct = netoPrev > 0 ? round2((delta_neto / netoPrev) * 100) : null;
            delta_kilos = round3(kgCur - kgPrev);
            delta_kilos_pct = kgPrev > 0 ? round2((delta_kilos / kgPrev) * 100) : null;
        }

        enriquecidas.push({
            ...cur,
            total_neto_sin_iva: netoCur,
            total_iva_105: Number(cur.total_iva_105 || 0),
            total_iva_21: Number(cur.total_iva_21 || 0),
            total_con_iva: Number(cur.total_con_iva || 0),
            total_kilos: kgCur,
            total_unidades_insumos: Number(cur.total_unidades_insumos || 0),
            valor_mantenimiento_neto: Number(cur.valor_mantenimiento_neto || 0),
            cotizacion_usd_referencia: usdRef,
            total_usd_neto: usdRef && usdRef > 0 ? round2(netoCur / usdRef) : null,
            delta_neto,
            delta_neto_pct,
            delta_kilos,
            delta_kilos_pct,
            foto_anterior_id: prev ? Number(prev.id) : null
        });
    }

    return enriquecidas.reverse();
}

/**
 * Obtiene la cabecera y detalle completo congelado de una foto patrimonial.
 */
async function obtenerFotoPatrimonialPorId(db, idRaw) {
    await asegurarTablasCapitalMercaderia(db);
    const id = parseInt(idRaw, 10);
    if (!Number.isFinite(id) || id <= 0) {
        const err = new Error('ID de foto patrimonial inválido.');
        err.statusCode = 400;
        throw err;
    }

    const [cabRes, detRes] = await Promise.all([
        db.query(`SELECT * FROM public.finanzas_fotos_patrimoniales_cabecera WHERE id = $1`, [id]),
        db.query(
            `SELECT * FROM public.finanzas_fotos_patrimoniales_detalle
             WHERE foto_id = $1
             ORDER BY subtotal_neto DESC, id ASC`,
            [id]
        )
    ]);

    if (cabRes.rows.length === 0) {
        const err = new Error(`Foto patrimonial #${id} no encontrada.`);
        err.statusCode = 404;
        throw err;
    }

    return {
        cabecera: cabRes.rows[0],
        detalles: detRes.rows
    };
}

function csvEscape(val) {
    const s = val === null || val === undefined ? '' : String(val);
    if (/[",\r\n]/.test(s)) {
        return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
}

function generarCsvFotoPatrimonial(foto) {
    const headers = [
        'bolsillo',
        'codigo_o_id',
        'descripcion',
        'ldn_o_subtipo',
        'cantidad',
        'unidad',
        'kilos_equivalentes',
        'costo_unitario_neto',
        'alicuota_iva',
        'subtotal_neto',
        'subtotal_iva',
        'subtotal_con_iva'
    ];
    const lines = [headers.join(',')];
    for (const d of (foto?.detalles || [])) {
        lines.push([
            csvEscape(d.bolsillo),
            csvEscape(d.codigo_o_id),
            csvEscape(d.descripcion),
            csvEscape(d.ldn_o_subtipo || ''),
            csvEscape(d.cantidad),
            csvEscape(d.unidad),
            csvEscape(d.kilos_equivalentes),
            csvEscape(d.costo_unitario_neto),
            csvEscape(d.alicuota_iva),
            csvEscape(d.subtotal_neto),
            csvEscape(d.subtotal_iva),
            csvEscape(d.subtotal_con_iva)
        ].join(','));
    }
    return '\uFEFF' + lines.join('\r\n');
}

module.exports = {
    BOLSILLOS_META,
    asegurarTablasCapitalMercaderia,
    calcularMonitorVivoCapital,
    capturarFotoPatrimonial,
    listarFotosPatrimoniales,
    obtenerFotoPatrimonialPorId,
    generarCsvFotoPatrimonial
};
