const pool = require('../config/database');
const { reconciliarFaltantesConStock } = require('../services/reconciliacionStock');
const {
    asegurarEsquemaNodosBarriales,
    sincronizarCanastosEstacionNodos,
    sincronizarCambioSecuenciaDesdeLamda,
    notificarInicioPreparacionCarroNodo,
    obtenerArbolCanastosPorCodigos,
    obtenerMetadataPedidosVecinosPorCodigos,
    normalizarConfigEmpaqueNodo,
    calcularImporteEmpaquePedido,
    resolverModulosActivosNodo,
    resolverConfigEmpaqueVivaNodo,
    calcularUtilidadNetaOrdenNodo
} = require('../services/nodosBarrialesService');
const { registrarMovimientoIngrediente } = require('./ingredientesMovimientos');

let _cachedModoJoin = null;

/**
 * Helper para detectar el modo de JOIN entre presupuestos y presupuestos_detalles
 * (cacheado en memoria por proceso para evitar consultar information_schema en cada request)
 */
async function detectarModoJoin(pool) {
    if (_cachedModoJoin) {
        return _cachedModoJoin;
    }
    try {
        const query = `
            SELECT column_name 
            FROM information_schema.columns 
            WHERE table_schema = 'public' 
              AND table_name = 'presupuestos_detalles' 
              AND column_name IN ('id_presupuesto_ext', 'id_presupuesto')
        `;
        
        const result = await pool.query(query);
        const columnas = result.rows.map(row => row.column_name);
        
        const existeExt = columnas.includes('id_presupuesto_ext');
        const existeId = columnas.includes('id_presupuesto');
        
        // Micro-Etapa 2: Priorizar siempre id_presupuesto (FK entera) sobre id_presupuesto_ext
        const modo = existeId ? 'id' : (existeExt ? 'ext' : null);
        
        const detected = { modo, existeExt, existeId };
        if (modo) {
            _cachedModoJoin = detected;
        }
        return detected;
    } catch (error) {
        console.error('[PROD_PED] Error detectando modo JOIN:', error);
        return { modo: 'id', existeExt: true, existeId: true }; // Fallback por FK entera
    }
}

/**
 * Obtiene pedidos consolidados por cliente desde presupuestos confirmados
 */
const obtenerPedidosPorCliente = async (req, res) => {
    try {
        console.log('🔍 [PROD_PED] Iniciando consulta de pedidos por cliente...');
        
        const { 
            fecha = new Date().toISOString().split('T')[0], 
            cliente_id, 
            estado = 'presupuesto/orden',
            debug,
            ids
        } = req.query;
        
        // Validaciones
        if (fecha && !fecha.match(/^\d{4}-\d{2}-\d{2}$/)) {
            console.log('❌ [PROD_PED] Fecha inválida:', fecha);
            return res.status(400).json({
                success: false,
                error: 'Fecha inválida. Use formato YYYY-MM-DD',
                timestamp: new Date().toISOString()
            });
        }
        
        if (cliente_id && (isNaN(parseInt(cliente_id)) || parseInt(cliente_id) <= 0)) {
            console.log('❌ [PROD_PED] cliente_id inválido:', cliente_id);
            return res.status(400).json({
                success: false,
                error: 'cliente_id debe ser un número entero positivo',
                timestamp: new Date().toISOString()
            });
        }
        
        console.log('📋 [PROD_PED] Parámetros:', { fecha, cliente_id, estado, debug });
        
        // Detectar modo de JOIN
        const joinInfo = await detectarModoJoin(pool);
        console.log(`[PROD_PED] Modo JOIN detectado:`, joinInfo);

        if (!joinInfo.modo) {
            return res.status(500).json({
                success: false,
                message: 'No se pudo determinar el modo de JOIN para presupuestos_detalles'
            });
        }

        // Construir JOIN dinámicamente
        let joinClause;
        let presupuestoIdFieldMain;   // para el CTE/articulos (alias pc)
        let presupuestoIdFieldCount;  // para el subselect (alias pc2)
        
        if (joinInfo.modo === 'ext') {
            joinClause = 'JOIN public.presupuestos_detalles pd ON pd.id_presupuesto_ext = pc.id_presupuesto_ext';
            presupuestoIdFieldMain = "COALESCE(NULLIF(TRIM(pc.id_presupuesto_ext), ''), pc.id::text)";
            presupuestoIdFieldCount = "COALESCE(NULLIF(TRIM(pc2.id_presupuesto_ext), ''), pc2.id::text)";
        } else {
            // Micro-Etapa 2: El JOIN relacional es 100% por clave entera (pd.id_presupuesto = pc.id),
            // manteniendo presupuesto_id compatible con el identificador esperado por la UI y exponiendo ambos IDs.
            joinClause = 'JOIN public.presupuestos_detalles pd ON pd.id_presupuesto = pc.id';
            presupuestoIdFieldMain = "COALESCE(NULLIF(TRIM(pc.id_presupuesto_ext), ''), pc.id::text)";
            presupuestoIdFieldCount = 'pc2.id';
        }
        
        // Query consolidada con estado normalizado y fecha robusta
        const query = `
            WITH presupuestos_con_derivados AS (
                SELECT DISTINCT fpc.id_presupuesto_local
                FROM public.faltantes_pendientes_compra fpc
                JOIN public.presupuestos p_fpc ON p_fpc.id = fpc.id_presupuesto_local
                WHERE fpc.estado = 'En espera'
                  AND p_fpc.activo = true
            ),
            presupuestos_confirmados AS (
                SELECT 
                    p.id,
                    p.id_presupuesto_ext,
                    p.id_cliente,
                    p.fecha,
                    COALESCE(p.secuencia, 'Imprimir') as secuencia,
                    p.estado,
                    p.aviso_retiro_enviado_at,
                    p.aviso_retiro_detalle,
                    CAST(p.id_cliente AS integer) as cliente_id_int,
                    EXISTS (
                        SELECT 1 FROM public.factura_facturas f 
                        WHERE f.presupuesto_id = p.id AND f.estado IN ('APROBADA', 'APROBADA_LOCAL')
                    ) as esta_facturado,
                    COALESCE((
                        SELECT CASE 
                            WHEN f.estado = 'APROBADA' THEN 'ARCA'
                            WHEN f.estado = 'APROBADA_LOCAL' THEN 'LOCAL'
                            ELSE 'LOCAL'
                        END
                        FROM public.factura_facturas f 
                        WHERE f.presupuesto_id = p.id AND f.estado IN ('APROBADA', 'APROBADA_LOCAL')
                        LIMIT 1
                    ), 'LOCAL') as origen_factura_canal
                FROM public.presupuestos p
                LEFT JOIN presupuestos_con_derivados pcd ON pcd.id_presupuesto_local = p.id
                WHERE p.activo = true 
                  AND (
                      REPLACE(LOWER(TRIM(p.estado)), ' ', '') = REPLACE(LOWER($1), ' ', '')
                      OR (REPLACE(LOWER(TRIM($1)), ' ', '') = 'presupuesto/orden' AND p.estado IN ('Facturado', 'Administrativa NC', 'Enviado a Facturación'))
                      OR p.estado = 'Retira por Deposito'
                      OR (p.secuencia = 'Retira_Deposito' AND COALESCE(p.estado_logistico, '') = 'PENDIENTE')
                      OR (p.secuencia = 'En_Reparto_Nodo' AND COALESCE(p.estado_logistico, '') = 'EN_REPARTO_NODO')
                  )
                  AND p.fecha::date <= $2::date
                  AND ($3::integer IS NULL OR CAST(p.id_cliente AS integer) = $3)
                  AND ($4::text IS NULL OR p.id IN (SELECT unnest(string_to_array($4, ','))::integer))
                  AND (CASE WHEN $4::text IS NULL THEN pcd.id_presupuesto_local IS NULL ELSE true END)
                  AND COALESCE(p.tipo_comprobante, '') != 'Orden de Retiro'
                  AND COALESCE(p.archivado, false) = false
                  AND COALESCE(p.secuencia, 'Imprimir') NOT IN ('Asignado_Ruta', 'Entregado', 'Finalizado', 'Cancelado')
                  AND COALESCE(p.estado_logistico, '') NOT IN ('ENTREGADO', 'ENTREGADO_DEPOSITO', 'OMITIDO')
                  AND (COALESCE(p.secuencia, 'Imprimir') != 'Retira_Deposito' OR COALESCE(p.estado_logistico, '') = 'PENDIENTE')
            ),
            todos_presupuestos_activos AS (
                SELECT 
                    p.id,
                    p.id_presupuesto_ext,
                    COALESCE(p.secuencia, 'Imprimir') as secuencia
                FROM public.presupuestos p
                LEFT JOIN presupuestos_con_derivados pcd ON pcd.id_presupuesto_local = p.id
                WHERE p.activo = true 
                  AND (
                      REPLACE(LOWER(TRIM(p.estado)), ' ', '') = REPLACE(LOWER($1), ' ', '')
                      OR (REPLACE(LOWER(TRIM($1)), ' ', '') = 'presupuesto/orden' AND p.estado IN ('Facturado', 'Administrativa NC', 'Enviado a Facturación'))
                      OR p.estado = 'Retira por Deposito'
                      OR (p.secuencia = 'Retira_Deposito' AND COALESCE(p.estado_logistico, '') = 'PENDIENTE')
                  )
                  AND p.fecha::date <= $2::date
                  AND pcd.id_presupuesto_local IS NULL
                  AND COALESCE(p.tipo_comprobante, '') != 'Orden de Retiro'
                  AND COALESCE(p.archivado, false) = false
                  AND COALESCE(p.secuencia, 'Imprimir') NOT IN ('Asignado_Ruta', 'En_Reparto_Nodo', 'Entregado', 'Finalizado', 'Cancelado')
                  AND COALESCE(p.estado_logistico, '') NOT IN ('EN_REPARTO_NODO', 'ENTREGADO', 'ENTREGADO_DEPOSITO', 'OMITIDO')
                  AND (COALESCE(p.secuencia, 'Imprimir') != 'Retira_Deposito' OR COALESCE(p.estado_logistico, '') = 'PENDIENTE')
            ),
            pedidos_listos_reservados AS (
                SELECT 
                    COALESCE(bcc_plr.componente_articulo_id, a_plr.numero, ba_plr.articulo_id::text, src_plr.articulo_numero, pd.articulo) as articulo_numero,
                    SUM(COALESCE(pd.cantidad, 0) * COALESCE(bcc_plr.cantidad, 1)) as cantidad_reservada
                FROM todos_presupuestos_activos tpa
                ${joinClause.replace(/\bpc\b/g, 'tpa')}
                LEFT JOIN LATERAL (
                    SELECT a_inner.numero
                    FROM public.articulos a_inner
                    WHERE a_inner.codigo_barras = pd.articulo OR a_inner.numero = pd.articulo
                    ORDER BY (a_inner.codigo_barras = pd.articulo) DESC
                    LIMIT 1
                ) a_plr ON true
                LEFT JOIN LATERAL (
                    SELECT ba_inner.articulo_id
                    FROM public.bunker_articulos ba_inner
                    WHERE ba_inner.articulo_id::text = pd.articulo
                       OR ba_inner.codigo_barras::text = pd.articulo
                       OR (a_plr.numero IS NOT NULL AND ba_inner.articulo_id::text = a_plr.numero)
                    ORDER BY (ba_inner.articulo_id::text = pd.articulo) DESC
                    LIMIT 1
                ) ba_plr ON true
                LEFT JOIN LATERAL (
                    SELECT src_inner.articulo_numero
                    FROM public.stock_real_consolidado src_inner
                    WHERE src_inner.codigo_barras = pd.articulo
                       OR src_inner.articulo_numero = pd.articulo
                    ORDER BY (src_inner.codigo_barras = pd.articulo) DESC
                    LIMIT 1
                ) src_plr ON true
                LEFT JOIN public.bunker_combos_componentes bcc_plr
                       ON UPPER(BTRIM(bcc_plr.combo_articulo_id)) = UPPER(BTRIM(COALESCE(ba_plr.articulo_id::text, a_plr.numero, pd.articulo)))
                WHERE pd.articulo IS NOT NULL AND TRIM(pd.articulo) != ''
                  AND COALESCE(pd.es_saldo_ingrediente, false) = false
                  AND tpa.secuencia IN ('Pedido_Listo', 'Standby', 'Retira_Deposito')
                GROUP BY COALESCE(bcc_plr.componente_articulo_id, a_plr.numero, ba_plr.articulo_id::text, src_plr.articulo_numero, pd.articulo)
            ),
            demanda_global_activa AS (
                SELECT 
                    COALESCE(bcc_dga.componente_articulo_id, a_dga.numero, ba_dga.articulo_id::text, src_dga.articulo_numero, pd.articulo) as articulo_numero,
                    SUM(COALESCE(pd.cantidad, 0) * COALESCE(bcc_dga.cantidad, 1)) as demanda_total_activa,
                    COUNT(DISTINCT tpa.id) as total_pedidos_demandantes
                FROM todos_presupuestos_activos tpa
                ${joinClause.replace(/\bpc\b/g, 'tpa')}
                LEFT JOIN LATERAL (
                    SELECT a_inner.numero
                    FROM public.articulos a_inner
                    WHERE a_inner.codigo_barras = pd.articulo OR a_inner.numero = pd.articulo
                    ORDER BY (a_inner.codigo_barras = pd.articulo) DESC
                    LIMIT 1
                ) a_dga ON true
                LEFT JOIN LATERAL (
                    SELECT ba_inner.articulo_id
                    FROM public.bunker_articulos ba_inner
                    WHERE ba_inner.articulo_id::text = pd.articulo
                       OR ba_inner.codigo_barras::text = pd.articulo
                       OR (a_dga.numero IS NOT NULL AND ba_inner.articulo_id::text = a_dga.numero)
                    ORDER BY (ba_inner.articulo_id::text = pd.articulo) DESC
                    LIMIT 1
                ) ba_dga ON true
                LEFT JOIN LATERAL (
                    SELECT src_inner.articulo_numero
                    FROM public.stock_real_consolidado src_inner
                    WHERE src_inner.codigo_barras = pd.articulo
                       OR src_inner.articulo_numero = pd.articulo
                    ORDER BY (src_inner.codigo_barras = pd.articulo) DESC
                    LIMIT 1
                ) src_dga ON true
                LEFT JOIN public.bunker_combos_componentes bcc_dga
                       ON UPPER(BTRIM(bcc_dga.combo_articulo_id)) = UPPER(BTRIM(COALESCE(ba_dga.articulo_id::text, a_dga.numero, pd.articulo)))
                WHERE pd.articulo IS NOT NULL AND TRIM(pd.articulo) != ''
                  AND COALESCE(pd.es_saldo_ingrediente, false) = false
                  AND tpa.secuencia IN ('Imprimir', 'Imprimir_Modificado', 'Armar_Pedido')
                GROUP BY COALESCE(bcc_dga.componente_articulo_id, a_dga.numero, ba_dga.articulo_id::text, src_dga.articulo_numero, pd.articulo)
            ),
            articulos_por_presupuesto AS (
                SELECT 
                    pc.cliente_id_int,
                    ${presupuestoIdFieldMain} as presupuesto_id,
                    pc.id as presupuesto_id_local,
                    pc.id_presupuesto_ext,
                    pc.fecha as presupuesto_fecha,
                    pc.secuencia,
                    pc.estado as presupuesto_estado,
                    pc.aviso_retiro_enviado_at,
                    pc.aviso_retiro_detalle,
                    pc.esta_facturado,
                    pc.origen_factura_canal,
                    COALESCE(bcc_app.componente_articulo_id, pd.articulo) as articulo_numero,
                    SUM(COALESCE(pd.cantidad, 0) * COALESCE(bcc_app.cantidad, 1)) as cantidad,
                    BOOL_OR(COALESCE(pd.es_saldo_ingrediente, false)) as es_saldo_ingrediente,
                    SUM(COALESCE(pd.kilos_saldo, 0)) as kilos_saldo
                FROM presupuestos_confirmados pc
                ${joinClause}
                LEFT JOIN LATERAL (
                    SELECT ba_c.articulo_id
                    FROM public.bunker_articulos ba_c
                    WHERE ba_c.articulo_id::text = pd.articulo OR ba_c.codigo_barras::text = pd.articulo
                    ORDER BY (ba_c.articulo_id::text = pd.articulo) DESC
                    LIMIT 1
                ) ba_app ON true
                LEFT JOIN public.bunker_combos_componentes bcc_app
                       ON UPPER(BTRIM(bcc_app.combo_articulo_id)) = UPPER(BTRIM(COALESCE(ba_app.articulo_id::text, pd.articulo)))
                WHERE pd.articulo IS NOT NULL AND TRIM(pd.articulo) != ''
                GROUP BY pc.cliente_id_int, ${presupuestoIdFieldMain}, pc.id, pc.id_presupuesto_ext, pc.fecha, pc.secuencia, pc.estado, pc.aviso_retiro_enviado_at, pc.aviso_retiro_detalle, pc.esta_facturado, pc.origen_factura_canal, COALESCE(bcc_app.componente_articulo_id, pd.articulo)
            )
            SELECT 
                app.cliente_id_int as cliente_id,
                COALESCE(
                    NULLIF(TRIM(c.nombre || ' ' || COALESCE(c.apellido, '')), ''),
                    NULLIF(TRIM(c.nombre), ''),
                    NULLIF(TRIM(c.apellido), ''),
                    'Cliente ' || app.cliente_id_int
                ) as cliente_nombre,
                COUNT(DISTINCT app.articulo_numero) as total_articulos,
                COUNT(DISTINCT app.presupuesto_id) as total_presupuestos,
                JSON_AGG(
                    JSON_BUILD_OBJECT(
                        'presupuesto_id', app.presupuesto_id,
                        'id_presupuesto_local', app.presupuesto_id_local,
                        'id_presupuesto_ext', app.id_presupuesto_ext,
                        'presupuesto_fecha', app.presupuesto_fecha,
                        'secuencia', app.secuencia,
                        'presupuesto_estado', app.presupuesto_estado,
                        'aviso_retiro_enviado_at', app.aviso_retiro_enviado_at,
                        'aviso_retiro_detalle', app.aviso_retiro_detalle,
                        'esta_facturado', app.esta_facturado,
                        'origen_factura_canal', app.origen_factura_canal,
                        'articulo_numero', app.articulo_numero,
                        'codigo_barras', COALESCE(
                            NULLIF(NULLIF(TRIM(src.codigo_barras), ''), app.articulo_numero),
                            NULLIF(NULLIF(TRIM(a.codigo_barras), ''), app.articulo_numero),
                            NULLIF(NULLIF(TRIM(ba.codigo_barras::text), ''), app.articulo_numero),
                            NULLIF(TRIM(src.codigo_barras), ''),
                            NULLIF(TRIM(a.codigo_barras), ''),
                            NULLIF(TRIM(ba.codigo_barras::text), ''),
                            ''
                        ),
                        'descripcion', COALESCE(
                            NULLIF(TRIM(ba.descripcion_generada), ''),
                            NULLIF(TRIM(ba.descripcion), ''),
                            NULLIF(TRIM(a.nombre), ''),
                            NULLIF(TRIM(ing.nombre), ''),
                            app.articulo_numero
                        ),
                        'pedido_total', ROUND(app.cantidad::numeric, 3),
                        'es_saldo_ingrediente', app.es_saldo_ingrediente,
                        'kilos_saldo', ROUND(COALESCE(app.kilos_saldo, 0)::numeric, 3),
                        'stock_disponible', ROUND(GREATEST(0, (CASE 
                            WHEN src.es_pack = true AND src.pack_hijo_codigo IS NOT NULL AND src.pack_unidades > 0 
                            THEN FLOOR(ROUND(GREATEST(0, COALESCE(hijo.stock_consolidado, 0) - COALESCE(plr_hijo.cantidad_reservada, 0)), 4) / src.pack_unidades)
                            ELSE ROUND(GREATEST(0, COALESCE(src.stock_consolidado, 0) - COALESCE(plr.cantidad_reservada, 0)), 4)
                        END))::numeric, 2),
                        'faltante', CASE 
                            WHEN ing.id IS NOT NULL OR app.es_saldo_ingrediente = true THEN 0
                            ELSE ROUND(GREATEST(0, app.cantidad - 
                                GREATEST(0, (CASE 
                                    WHEN src.es_pack = true AND src.pack_hijo_codigo IS NOT NULL AND src.pack_unidades > 0 
                                    THEN FLOOR(ROUND(GREATEST(0, COALESCE(hijo.stock_consolidado, 0) - COALESCE(plr_hijo.cantidad_reservada, 0)), 4) / src.pack_unidades)
                                    ELSE ROUND(GREATEST(0, COALESCE(src.stock_consolidado, 0) - COALESCE(plr.cantidad_reservada, 0)), 4)
                                END))
                            )::numeric, 2)
                        END,
                        'demanda_global', ROUND(COALESCE(dga.demanda_total_activa, app.cantidad)::numeric, 2),
                        'pedidos_demandantes', COALESCE(dga.total_pedidos_demandantes, 1),
                        'en_disputa', CASE 
                            WHEN ing.id IS NOT NULL OR app.es_saldo_ingrediente = true THEN false
                            WHEN app.cantidad <= GREATEST(0, (CASE 
                                    WHEN src.es_pack = true AND src.pack_hijo_codigo IS NOT NULL AND src.pack_unidades > 0 
                                    THEN FLOOR(ROUND(GREATEST(0, COALESCE(hijo.stock_consolidado, 0) - COALESCE(plr_hijo.cantidad_reservada, 0)), 4) / src.pack_unidades)
                                    ELSE ROUND(GREATEST(0, COALESCE(src.stock_consolidado, 0) - COALESCE(plr.cantidad_reservada, 0)), 4)
                                END))
                                AND COALESCE(dga.demanda_total_activa, app.cantidad) > GREATEST(0, (CASE 
                                    WHEN src.es_pack = true AND src.pack_hijo_codigo IS NOT NULL AND src.pack_unidades > 0 
                                    THEN FLOOR(ROUND(GREATEST(0, COALESCE(hijo.stock_consolidado, 0) - COALESCE(plr_hijo.cantidad_reservada, 0)), 4) / src.pack_unidades)
                                    ELSE ROUND(GREATEST(0, COALESCE(src.stock_consolidado, 0) - COALESCE(plr.cantidad_reservada, 0)), 4)
                                END))
                            THEN true
                            ELSE false
                        END,
                        'estado_stock', CASE 
                            WHEN ing.id IS NOT NULL THEN 'KIT'
                            WHEN app.es_saldo_ingrediente = true THEN 'COMPLETO'
                            WHEN (app.cantidad - GREATEST(0, (CASE 
                                    WHEN src.es_pack = true AND src.pack_hijo_codigo IS NOT NULL AND src.pack_unidades > 0 
                                    THEN FLOOR(ROUND(GREATEST(0, COALESCE(hijo.stock_consolidado, 0) - COALESCE(plr_hijo.cantidad_reservada, 0)), 4) / src.pack_unidades)
                                    ELSE ROUND(GREATEST(0, COALESCE(src.stock_consolidado, 0) - COALESCE(plr.cantidad_reservada, 0)), 4)
                                END))) > 0 THEN 'FALTANTE'
                            WHEN COALESCE(dga.demanda_total_activa, app.cantidad) > GREATEST(0, (CASE 
                                    WHEN src.es_pack = true AND src.pack_hijo_codigo IS NOT NULL AND src.pack_unidades > 0 
                                    THEN FLOOR(ROUND(GREATEST(0, COALESCE(hijo.stock_consolidado, 0) - COALESCE(plr_hijo.cantidad_reservada, 0)), 4) / src.pack_unidades)
                                    ELSE ROUND(GREATEST(0, COALESCE(src.stock_consolidado, 0) - COALESCE(plr.cantidad_reservada, 0)), 4)
                                END))
                            THEN 'EN_DISPUTA'
                            ELSE 'COMPLETO'
                        END,
                        'es_ingrediente', CASE WHEN ing.id IS NOT NULL THEN true ELSE false END,
                        'es_pack', src.es_pack,
                        'pack_hijo_codigo', src.pack_hijo_codigo,
                        'pack_unidades', src.pack_unidades,
                        'stock_hijo', hijo.stock_consolidado,
                        'snapshot_motivo', ps.motivo,
                        'snapshot_numero_impresion', ps.numero_impresion,
                        'snapshot_secuencia', ps.secuencia_en_snapshot
                    ) ORDER BY app.presupuesto_fecha DESC, app.presupuesto_id, app.articulo_numero
                ) as articulos
            FROM articulos_por_presupuesto app
            LEFT JOIN public.clientes c ON c.cliente_id = app.cliente_id_int
            LEFT JOIN LATERAL (
                SELECT a_inner.numero, a_inner.codigo_barras, a_inner.nombre
                FROM public.articulos a_inner
                WHERE a_inner.codigo_barras = app.articulo_numero OR a_inner.numero = app.articulo_numero
                ORDER BY (a_inner.codigo_barras = app.articulo_numero) DESC
                LIMIT 1
            ) a ON true
            LEFT JOIN LATERAL (
                SELECT ba_inner.articulo_id, ba_inner.codigo_barras, ba_inner.descripcion_generada, ba_inner.descripcion
                FROM public.bunker_articulos ba_inner
                WHERE ba_inner.articulo_id::text = app.articulo_numero
                   OR ba_inner.codigo_barras::text = app.articulo_numero
                   OR (a.numero IS NOT NULL AND ba_inner.articulo_id::text = a.numero)
                ORDER BY (ba_inner.articulo_id::text = app.articulo_numero) DESC
                LIMIT 1
            ) ba ON true
            LEFT JOIN LATERAL (
                SELECT src_inner.articulo_numero, src_inner.codigo_barras, src_inner.stock_consolidado, src_inner.es_pack, src_inner.pack_hijo_codigo, src_inner.pack_unidades
                FROM public.stock_real_consolidado src_inner
                WHERE src_inner.codigo_barras = app.articulo_numero
                   OR src_inner.articulo_numero = app.articulo_numero
                   OR (a.numero IS NOT NULL AND src_inner.articulo_numero = a.numero)
                   OR (ba.articulo_id IS NOT NULL AND src_inner.articulo_numero = ba.articulo_id::text)
                ORDER BY (src_inner.codigo_barras = app.articulo_numero) DESC
                LIMIT 1
            ) src ON true
            LEFT JOIN LATERAL (
                SELECT hijo_inner.articulo_numero, hijo_inner.codigo_barras, hijo_inner.stock_consolidado
                FROM public.stock_real_consolidado hijo_inner
                WHERE src.pack_hijo_codigo IS NOT NULL
                  AND (hijo_inner.codigo_barras = src.pack_hijo_codigo OR hijo_inner.articulo_numero = src.pack_hijo_codigo)
                LIMIT 1
            ) hijo ON true
            LEFT JOIN LATERAL (
                SELECT ing_inner.id, ing_inner.codigo, ing_inner.nombre
                FROM public.ingredientes ing_inner
                WHERE a.numero IS NULL AND ba.articulo_id IS NULL
                  AND (ing_inner.id::text = app.articulo_numero OR ing_inner.codigo::text = app.articulo_numero)
                LIMIT 1
            ) ing ON true
            LEFT JOIN demanda_global_activa dga ON dga.articulo_numero = COALESCE(a.numero, ba.articulo_id::text, src.articulo_numero, app.articulo_numero)
            LEFT JOIN pedidos_listos_reservados plr ON plr.articulo_numero = COALESCE(a.numero, ba.articulo_id::text, src.articulo_numero, app.articulo_numero)
            LEFT JOIN pedidos_listos_reservados plr_hijo ON plr_hijo.articulo_numero = COALESCE(hijo.articulo_numero, src.pack_hijo_codigo)
            LEFT JOIN public.presupuestos_snapshots ps ON ps.id_presupuesto = app.presupuesto_id_local AND ps.activo = true
            GROUP BY app.cliente_id_int, c.nombre, c.apellido
            ORDER BY (CASE WHEN app.cliente_id_int >= 9000 THEN 0 ELSE 1 END) ASC, cliente_nombre;
        `;
        
        const params = [estado, fecha, cliente_id ? parseInt(cliente_id) : null, ids || null];
        console.log('🔍 [PROD_PED] Ejecutando consulta con parámetros:', params);
        
        const result = await pool.query(query, params);
        
        // Preparar respuesta base
        let response = {
            success: true,
            data: [],
            total_clientes: 0,
            filtros: { fecha, cliente_id, estado },
            timestamp: new Date().toISOString()
        };

        // Si hay resultados, procesarlos
        if (result.rows.length > 0) {
            // Log de conversiones pack aplicadas (antes de limpiar campos)
            let totalArticulosPack = 0;
            result.rows.forEach(cliente => {
                const articulosPack = cliente.articulos.filter(art => art.es_pack === true);
                totalArticulosPack += articulosPack.length;
                
                articulosPack.forEach(art => {
                    const stockOriginal = art.stock_hijo || 0;
                    const stockConvertido = art.stock_disponible;
                    console.log(`🧩 [PACK] ${art.articulo_numero}: hijo=${art.pack_hijo_codigo} stock=${stockOriginal} unidades=${art.pack_unidades} → effective=${stockConvertido}`);
                });
            });
            
            if (totalArticulosPack > 0) {
                console.log(`🧩 [PACK] Conversiones aplicadas a ${totalArticulosPack} artículos pack en pedidos por cliente`);
            }
            
            // Calcular indicador de estado para cada cliente y limpiar campos internos
            // IMPORTANTE: Usar valores redondeados para clasificación de estado
            const clientesConIndicador = result.rows.map(cliente => {
                const articulos = cliente.articulos;
                let completos = 0;
                let parciales = 0;
                let faltantes = 0;
                
                articulos.forEach(art => {
                    // Los valores ya vienen redondeados del SQL, usarlos directamente
                    const faltanteRedondeado = parseFloat(art.faltante) || 0;
                    const stockRedondeado = parseFloat(art.stock_disponible) || 0;
                    
                    if (faltanteRedondeado === 0) {
                        completos++;
                    } else if (stockRedondeado > 0) {
                        parciales++;
                    } else {
                        faltantes++;
                    }
                });
                
                let indicador_estado;
                if (faltantes > 0) {
                    indicador_estado = 'FALTANTES';
                } else if (parciales > 0) {
                    indicador_estado = 'PARCIAL';
                } else {
                    indicador_estado = 'COMPLETO';
                }
                
                // Limpiar campos internos de pack de cada artículo
                const articulosLimpios = articulos.map(art => {
                    const { es_pack, pack_hijo_codigo, pack_unidades, stock_hijo, ...articuloLimpio } = art;
                    return articuloLimpio;
                });
                
                return {
                    ...cliente,
                    articulos: articulosLimpios,
                    indicador_estado
                };
            });

            // Enriquecer clientes de Nodo Barrial con metadatos individuales por Vecino ('NB-...') y Canasto ('CAN-...')
            const codigosPedidosVecinos = [];
            const codigosCanastosNodos = [];
            clientesConIndicador.forEach(cli => {
                (cli.articulos || []).forEach(art => {
                    const pExt = String(art.id_presupuesto_ext || art.presupuesto_id || '').trim();
                    if (pExt.startsWith('NB-')) {
                        codigosPedidosVecinos.push(pExt);
                    } else if (pExt.startsWith('CAN-')) {
                        codigosCanastosNodos.push(pExt);
                    }
                });
            });

            if (codigosPedidosVecinos.length > 0 || codigosCanastosNodos.length > 0) {
                try {
                    const mapaVecinos = codigosPedidosVecinos.length > 0
                        ? await obtenerMetadataPedidosVecinosPorCodigos(codigosPedidosVecinos)
                        : {};
                    Object.values(mapaVecinos).forEach(mv => {
                        if (mv && mv.codigo_canasto) codigosCanastosNodos.push(mv.codigo_canasto);
                    });
                    const mapaArbolNodos = codigosCanastosNodos.length > 0
                        ? await obtenerArbolCanastosPorCodigos(codigosCanastosNodos)
                        : {};

                    clientesConIndicador.forEach(cli => {
                        const vecinosCli = {};
                        const canastosCli = {};
                        (cli.articulos || []).forEach(art => {
                            const pExt = String(art.id_presupuesto_ext || art.presupuesto_id || '').trim();
                            if (pExt && mapaVecinos[pExt]) {
                                const vn = mapaVecinos[pExt];
                                vecinosCli[pExt] = vn;
                                const secActual = String(art.secuencia || '').trim();
                                const esRetiroDepHito3EnRuta = (
                                    ['Pedido_Listo', 'Retira_Deposito'].includes(secActual) &&
                                    String(vn.abastecimiento_modo || '').trim().toLowerCase() === 'retiro_deposito' &&
                                    Number(vn.hito_tracking_actual) === 3 &&
                                    (vn.en_hoja_ruta === true || vn.incluido_reparto_manual === true)
                                );
                                if (esRetiroDepHito3EnRuta) {
                                    art.secuencia_db = secActual;
                                    art.secuencia = 'En_Reparto_Nodo';
                                    art.en_reparto_nodo_pendiente_confirmacion = true;
                                }
                                const codCan = vn.codigo_canasto;
                                if (codCan && mapaArbolNodos[codCan]) {
                                    canastosCli[codCan] = mapaArbolNodos[codCan];
                                }
                            } else if (pExt && mapaArbolNodos[pExt]) {
                                canastosCli[pExt] = mapaArbolNodos[pExt];
                            }
                        });
                        if (Object.keys(vecinosCli).length > 0 || Object.keys(canastosCli).length > 0) {
                            cli.es_nodo_barrial = true;
                            cli.vecinos_nodos = vecinosCli;
                            cli.canastos_nodos = canastosCli;
                        }
                    });
                } catch (errArbol) {
                    console.warn('[PROD_PED] Error enriqueciendo árbol de Nodos:', errArbol.message);
                }
            }

            response.data = clientesConIndicador;
            response.total_clientes = clientesConIndicador.length;
        } else {
            response.message = 'No se encontraron pedidos confirmados para la fecha especificada';
        }

        // Agregar información de debug si no hay resultados o si se solicita explícitamente
        if (result.rows.length === 0 || debug === 'true') {
            console.log(`[PROD_PED] Generando información de debug...`);
            
            try {
                // 1. Top 10 estados normalizados
                const estadosQuery = `
                    SELECT 
                        REPLACE(LOWER(TRIM(estado)), ' ', '') AS estado_norm, 
                        COUNT(*) as count
                    FROM public.presupuestos 
                    WHERE activo = true 
                      AND fecha::date <= $1::date 
                    GROUP BY 1 
                    ORDER BY 2 DESC 
                    LIMIT 10
                `;
                const estadosResult = await pool.query(estadosQuery, [fecha]);

                // 2. Conteos de JOIN según modo detectado
                let joinCounts = {};
                
                if (joinInfo.existeExt) {
                    const extQuery = `
                        SELECT COUNT(*) as count
                        FROM public.presupuestos p 
                        JOIN public.presupuestos_detalles pd ON pd.id_presupuesto_ext = p.id_presupuesto_ext 
                        WHERE p.activo = true 
                          AND p.fecha::date <= $1::date
                    `;
                    const extResult = await pool.query(extQuery, [fecha]);
                    joinCounts.join_por_ext = parseInt(extResult.rows[0].count);
                }

                if (joinInfo.existeId) {
                    const idQuery = `
                        SELECT COUNT(*) as count
                        FROM public.presupuestos p 
                        JOIN public.presupuestos_detalles pd ON pd.id_presupuesto = p.id 
                        WHERE p.activo = true 
                          AND p.fecha::date <= $1::date
                    `;
                    const idResult = await pool.query(idQuery, [fecha]);
                    joinCounts.join_por_id = parseInt(idResult.rows[0].count);
                }

                response.debug = {
                    modo_join_usado: joinInfo.modo,
                    columnas_detectadas: {
                        id_presupuesto_ext: joinInfo.existeExt,
                        id_presupuesto: joinInfo.existeId
                    },
                    estados_normalizados: estadosResult.rows,
                    conteos_join: joinCounts,
                    estado_buscado: estado,
                    fecha_limite: fecha,
                    fuente_descripcion: 'articulos.nombre (tabla articulos)',
                    fuente_stock: 'stock_real_consolidado.stock_consolidado',
                    estrategia_mapeo_articulo: 'Por codigo_barras (presupuestos_detalles.articulo = articulos.codigo_barras = stock_real_consolidado.codigo_barras)'
                };

            } catch (debugError) {
                console.error('[PROD_PED] Error generando debug:', debugError);
                response.debug = {
                    error: 'No se pudo generar información de debug',
                    detalle: debugError.message
                };
            }
        }
        
        console.log(`✅ [PROD_PED] Consulta exitosa: ${response.total_clientes} clientes encontrados`);
        
        res.json(response);
        
    } catch (error) {
        console.error('❌ [PROD_PED] Error al obtener pedidos por cliente:', error);
        res.status(500).json({
            success: false,
            error: 'Error interno del servidor',
            message: error.message,
            timestamp: new Date().toISOString()
        });
    }
};

/**
 * Asigna artículos faltantes a un carro de producción
 */
const asignarFaltantes = async (req, res) => {
    try {
        console.log('🔍 [PROD_PED] Iniciando asignación de faltantes...');
        
        const { usuario_id, cliente_id, articulos_faltantes, observaciones } = req.body;
        
        // Validaciones
        if (!usuario_id || isNaN(parseInt(usuario_id))) {
            return res.status(400).json({
                success: false,
                error: 'Datos invalidos',
                details: 'usuario_id es requerido y debe ser un número',
                timestamp: new Date().toISOString()
            });
        }
        
        if (!cliente_id || isNaN(parseInt(cliente_id))) {
            return res.status(400).json({
                success: false,
                error: 'Datos invalidos',
                details: 'cliente_id es requerido y debe ser un número',
                timestamp: new Date().toISOString()
            });
        }
        
        if (!articulos_faltantes || !Array.isArray(articulos_faltantes) || articulos_faltantes.length === 0) {
            return res.status(400).json({
                success: false,
                error: 'Datos invalidos',
                details: 'articulos_faltantes es requerido y debe ser un array no vacío',
                timestamp: new Date().toISOString()
            });
        }
        
        console.log('📋 [PROD_PED] Datos recibidos:', { usuario_id, cliente_id, articulos_count: articulos_faltantes.length });
        
        // Verificar que el usuario existe
        const usuarioQuery = `
            SELECT id, nombre_completo 
            FROM public.usuarios 
            WHERE id = $1 AND activo = true
        `;
        const usuarioResult = await pool.query(usuarioQuery, [parseInt(usuario_id)]);
        
        if (usuarioResult.rows.length === 0) {
            console.log('❌ [PROD_PED] Usuario no encontrado:', usuario_id);
            return res.status(404).json({
                success: false,
                error: 'Usuario no encontrado',
                usuario_id: parseInt(usuario_id),
                timestamp: new Date().toISOString()
            });
        }
        
        const usuario = usuarioResult.rows[0];
        console.log('✅ [PROD_PED] Usuario encontrado:', usuario.nombre_completo);
        
        // Separar artículos producibles/fraccionables vs Envasado de Origen sin receta (evita fallo de receta faltante)
        const skusSolicitados = Array.from(new Set(
            articulos_faltantes.map(a => String(a.articulo_numero || '').trim().toUpperCase()).filter(Boolean)
        ));
        const metaRecetasRes = skusSolicitados.length > 0
            ? await pool.query(
                `SELECT UPPER(BTRIM(s.sku)) AS sku_upper,
                        EXISTS(SELECT 1 FROM public.recetas r WHERE UPPER(BTRIM(r.articulo_numero)) = UPPER(BTRIM(s.sku))) AS tiene_receta,
                        COALESCE(ba.no_producido_por_lambda, src.no_producido_por_lambda, false) AS no_producido_por_lambda,
                        (SELECT nac.modalidad_operativa FROM public.nodos_articulos_catalogo nac WHERE UPPER(BTRIM(nac.sku_nodo)) = UPPER(BTRIM(s.sku)) AND nac.activo = true LIMIT 1) AS modalidad_operativa
                 FROM UNNEST($1::text[]) AS s(sku)
                 LEFT JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(s.sku))
                 LEFT JOIN public.stock_real_consolidado src ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(s.sku))`,
                [skusSolicitados]
            )
            : { rows: [] };
        const mapaMetaSku = new Map(metaRecetasRes.rows.map(r => [String(r.sku_upper), r]));

        const articulosParaCarro = [];
        const articulosPickingDirectoSinReceta = [];
        for (const art of articulos_faltantes) {
            const skuKey = String(art.articulo_numero || '').trim().toUpperCase();
            const meta = mapaMetaSku.get(skuKey);
            const sinRecetaOrigen = meta && !meta.tiene_receta && (
                Boolean(meta.no_producido_por_lambda) ||
                String(meta.modalidad_operativa || '').toUpperCase() === 'ENVASADO_ORIGEN'
            );
            if (sinRecetaOrigen) {
                articulosPickingDirectoSinReceta.push({
                    articulo_numero: art.articulo_numero,
                    descripcion: art.descripcion || art.articulo_numero,
                    cantidad_faltante: art.cantidad_faltante,
                    motivo: 'ENVASADO_ORIGEN_SIN_RECETA'
                });
            } else {
                articulosParaCarro.push(art);
            }
        }

        if (articulosParaCarro.length === 0) {
            return res.status(200).json({
                success: true,
                carro_id: null,
                articulos_asignados: 0,
                articulos_picking_directo: articulosPickingDirectoSinReceta,
                usuario_asignado: usuario.nombre_completo,
                message: 'Los artículos seleccionados son Envasado de Origen (sin receta de fraccionado). Se gestionan por picking directo o reposición de stock.',
                timestamp: new Date().toISOString()
            });
        }

        // Crear carro de producción
        const { crearCarro, agregarArticulo } = require('./carro');
        
        const carroId = await crearCarro(parseInt(usuario_id), false, 'interna');
        console.log('✅ [PROD_PED] Carro creado con ID:', carroId);
        
        // Agregar artículos al carro
        let articulosAsignados = 0;
        for (const articulo of articulosParaCarro) {
            try {
                await agregarArticulo(
                    carroId,
                    articulo.articulo_numero,
                    articulo.descripcion || articulo.articulo_numero,
                    articulo.cantidad_faltante,
                    parseInt(usuario_id)
                );
                articulosAsignados++;
                console.log(`✅ [PROD_PED] Artículo agregado: ${articulo.articulo_numero} x${articulo.cantidad_faltante}`);
            } catch (artError) {
                console.error(`❌ [PROD_PED] Error agregando artículo ${articulo.articulo_numero}:`, artError);
            }
        }
        
        console.log(`✅ [PROD_PED] Asignación completada: ${articulosAsignados}/${articulosParaCarro.length} artículos`);

        if (articulosAsignados > 0) {
            notificarInicioPreparacionCarroNodo({
                cliente_id,
                articulos: articulosParaCarro,
                operario: usuario.nombre_completo,
                carro_id: carroId
            }).catch(() => {});
        }
        
        res.status(201).json({
            success: true,
            carro_id: carroId,
            articulos_asignados: articulosAsignados,
            articulos_picking_directo: articulosPickingDirectoSinReceta,
            usuario_asignado: usuario.nombre_completo,
            message: articulosPickingDirectoSinReceta.length > 0
                ? `Faltantes asignados al carro (${articulosPickingDirectoSinReceta.length} artículo/s Envasado de Origen excluidos de explosión de receta para picking directo).`
                : 'Faltantes asignados correctamente al carro de produccion',
            timestamp: new Date().toISOString()
        });
        
    } catch (error) {
        console.error('❌ [PROD_PED] Error al asignar faltantes:', error);
        res.status(500).json({
            success: false,
            error: 'Error interno del servidor',
            message: error.message,
            timestamp: new Date().toISOString()
        });
    }
};

/**
 * Obtiene artículos consolidados desde presupuestos confirmados (vista por artículo)
 */
const obtenerPedidosArticulos = async (req, res) => {
    try {
        console.log('🔍 [PROD_ART] Iniciando consulta de artículos consolidados...');
        
        const { 
            fecha = new Date().toISOString().split('T')[0], 
            q, // filtro de búsqueda por texto
            estado_filtro, // todos, faltantes, completos, parciales
            incluir_completos,
            debug
        } = req.query;
        
        // Validaciones (reusar las mismas)
        if (fecha && !fecha.match(/^\d{4}-\d{2}-\d{2}$/)) {
            console.log('❌ [PROD_ART] Fecha inválida:', fecha);
            return res.status(400).json({
                success: false,
                error: 'Fecha inválida. Use formato YYYY-MM-DD',
                timestamp: new Date().toISOString()
            });
        }
        
        console.log('📋 [PROD_ART] Parámetros:', { fecha, q, estado_filtro, debug });
        
        // Detectar modo de JOIN (reusar helper existente)
        const joinInfo = await detectarModoJoin(pool);
        console.log(`[PROD_ART] Modo JOIN detectado:`, joinInfo);

        if (!joinInfo.modo) {
            return res.status(500).json({
                success: false,
                message: 'No se pudo determinar el modo de JOIN para presupuestos_detalles'
            });
        }

        // Construir JOIN dinámicamente (reusar lógica existente)
        let joinClause;
        if (joinInfo.modo === 'ext') {
            joinClause = 'JOIN public.presupuestos_detalles pd ON pd.id_presupuesto_ext = pc.id_presupuesto_ext';
        } else {
            joinClause = 'JOIN public.presupuestos_detalles pd ON pd.id_presupuesto = pc.id';
        }
        
        // Query consolidada por artículo con exclusión de ítems derivados
        const query = `
            WITH articulos_derivados_compra AS (
                SELECT DISTINCT
                    fpc.codigo_barras as codigo_barras_derivado,
                    fpc.articulo_numero as articulo_numero_derivado,
                    fpc.id_presupuesto_local
                FROM public.faltantes_pendientes_compra fpc
                JOIN public.presupuestos p_fpc ON p_fpc.id = fpc.id_presupuesto_local
                WHERE fpc.estado = 'En espera'
                  AND p_fpc.activo = true
            ),
            presupuestos_confirmados AS (
                SELECT 
                    p.id,
                    p.id_presupuesto_ext,
                    p.id_cliente,
                    p.fecha,
                    COALESCE(p.secuencia, 'Imprimir') as secuencia,
                    CAST(p.id_cliente AS integer) as cliente_id_int
                FROM public.presupuestos p
                WHERE p.activo = true 
                  AND (
                      REPLACE(LOWER(TRIM(p.estado)), ' ', '') = REPLACE(LOWER($1), ' ', '')
                      OR (REPLACE(LOWER(TRIM($1)), ' ', '') = 'presupuesto/orden' AND p.estado IN ('Facturado', 'Administrativa NC', 'Enviado a Facturación'))
                      OR p.estado = 'Retira por Deposito'
                      OR (p.secuencia = 'Retira_Deposito' AND COALESCE(p.estado_logistico, '') = 'PENDIENTE')
                  )
                  AND p.fecha::date <= $2::date
                  AND COALESCE(p.archivado, false) = false
                  AND COALESCE(p.tipo_comprobante, '') != 'Orden de Retiro'
                  AND COALESCE(p.secuencia, 'Imprimir') NOT IN ('Asignado_Ruta', 'En_Reparto_Nodo', 'Entregado', 'Finalizado', 'Cancelado')
                  AND COALESCE(p.estado_logistico, '') NOT IN ('EN_REPARTO_NODO', 'ENTREGADO', 'ENTREGADO_DEPOSITO', 'OMITIDO')
                  AND (COALESCE(p.secuencia, 'Imprimir') != 'Retira_Deposito' OR COALESCE(p.estado_logistico, '') = 'PENDIENTE')
            ),
            articulos_consolidados AS (
                SELECT 
                    COALESCE(a_ac.numero, ba_ac.articulo_id::text, src_ac.articulo_numero, pd.articulo) as articulo_numero,
                    SUM(COALESCE(pd.cantidad, 0)) as pedido_total,
                    COUNT(DISTINCT pc.id) as total_pedidos,
                    (ARRAY_AGG(pc.id))[1] as presupuesto_id_local,
                    (ARRAY_AGG(pc.id_presupuesto_ext))[1] as id_presupuesto_ext
                FROM presupuestos_confirmados pc
                ${joinClause}
                LEFT JOIN LATERAL (
                    SELECT a_inner.numero, a_inner.codigo_barras
                    FROM public.articulos a_inner
                    WHERE a_inner.codigo_barras = pd.articulo OR a_inner.numero = pd.articulo
                    ORDER BY (a_inner.codigo_barras = pd.articulo) DESC
                    LIMIT 1
                ) a_ac ON true
                LEFT JOIN LATERAL (
                    SELECT ba_inner.articulo_id, ba_inner.codigo_barras
                    FROM public.bunker_articulos ba_inner
                    WHERE ba_inner.articulo_id::text = pd.articulo
                       OR ba_inner.codigo_barras::text = pd.articulo
                       OR (a_ac.numero IS NOT NULL AND ba_inner.articulo_id::text = a_ac.numero)
                    ORDER BY (ba_inner.articulo_id::text = pd.articulo) DESC
                    LIMIT 1
                ) ba_ac ON true
                LEFT JOIN LATERAL (
                    SELECT src_inner.articulo_numero, src_inner.codigo_barras
                    FROM public.stock_real_consolidado src_inner
                    WHERE src_inner.codigo_barras = pd.articulo OR src_inner.articulo_numero = pd.articulo
                    ORDER BY (src_inner.codigo_barras = pd.articulo) DESC
                    LIMIT 1
                ) src_ac ON true
                LEFT JOIN articulos_derivados_compra adc 
                    ON (
                        adc.codigo_barras_derivado = pd.articulo
                        OR adc.articulo_numero_derivado = pd.articulo
                        OR (a_ac.numero IS NOT NULL AND (adc.articulo_numero_derivado = a_ac.numero OR adc.codigo_barras_derivado = a_ac.codigo_barras))
                        OR (ba_ac.articulo_id IS NOT NULL AND (adc.articulo_numero_derivado = ba_ac.articulo_id::text OR adc.codigo_barras_derivado = ba_ac.codigo_barras::text))
                    )
                    AND adc.id_presupuesto_local = pc.id
                WHERE pd.articulo IS NOT NULL 
                  AND TRIM(pd.articulo) != ''
                  AND COALESCE(pd.es_saldo_ingrediente, false) = false
                  AND pc.secuencia NOT IN ('Pedido_Listo', 'Retira_Deposito')
                  AND adc.id_presupuesto_local IS NULL
                GROUP BY COALESCE(a_ac.numero, ba_ac.articulo_id::text, src_ac.articulo_numero, pd.articulo)
            ),
            pedidos_listos AS (
                SELECT 
                    COALESCE(a_pl.numero, ba_pl.articulo_id::text, src_pl.articulo_numero, pd.articulo) as articulo_numero,
                    SUM(COALESCE(pd.cantidad, 0)) as cantidad_en_pedidos_listos
                FROM presupuestos_confirmados pc
                ${joinClause}
                LEFT JOIN LATERAL (
                    SELECT a_inner.numero
                    FROM public.articulos a_inner
                    WHERE a_inner.codigo_barras = pd.articulo OR a_inner.numero = pd.articulo
                    ORDER BY (a_inner.codigo_barras = pd.articulo) DESC
                    LIMIT 1
                ) a_pl ON true
                LEFT JOIN LATERAL (
                    SELECT ba_inner.articulo_id
                    FROM public.bunker_articulos ba_inner
                    WHERE ba_inner.articulo_id::text = pd.articulo
                       OR ba_inner.codigo_barras::text = pd.articulo
                       OR (a_pl.numero IS NOT NULL AND ba_inner.articulo_id::text = a_pl.numero)
                    ORDER BY (ba_inner.articulo_id::text = pd.articulo) DESC
                    LIMIT 1
                ) ba_pl ON true
                LEFT JOIN LATERAL (
                    SELECT src_inner.articulo_numero
                    FROM public.stock_real_consolidado src_inner
                    WHERE src_inner.codigo_barras = pd.articulo OR src_inner.articulo_numero = pd.articulo
                    ORDER BY (src_inner.codigo_barras = pd.articulo) DESC
                    LIMIT 1
                ) src_pl ON true
                WHERE pd.articulo IS NOT NULL 
                  AND TRIM(pd.articulo) != ''
                  AND COALESCE(pd.es_saldo_ingrediente, false) = false
                  AND pc.secuencia IN ('Pedido_Listo', 'Standby', 'Retira_Deposito')
                GROUP BY COALESCE(a_pl.numero, ba_pl.articulo_id::text, src_pl.articulo_numero, pd.articulo)
            ),
            valores_redondeados AS (
                SELECT 
                    COALESCE(
                        NULLIF(NULLIF(TRIM(src.codigo_barras), ''), ac.articulo_numero),
                        NULLIF(NULLIF(TRIM(a.codigo_barras), ''), ac.articulo_numero),
                        NULLIF(NULLIF(TRIM(ba.codigo_barras::text), ''), ac.articulo_numero),
                        NULLIF(TRIM(src.codigo_barras), ''),
                        NULLIF(TRIM(a.codigo_barras), ''),
                        NULLIF(TRIM(ba.codigo_barras::text), ''),
                        ac.articulo_numero
                    ) as codigo_barras_original,
                    ac.pedido_total,
                    ac.total_pedidos,
                    COALESCE(
                        NULLIF(TRIM(ba.descripcion_generada), ''),
                        NULLIF(TRIM(ba.descripcion), ''),
                        NULLIF(TRIM(src.descripcion), ''),
                        NULLIF(TRIM(a.nombre), ''),
                        NULLIF(TRIM(ing.nombre), ''),
                        ac.articulo_numero
                    ) as descripcion,
                    COALESCE(a.numero, ba.articulo_id, ac.articulo_numero) as articulo_numero_alfanumerico,
                    ROUND(ac.pedido_total::numeric, 2) as pedido_total_redondeado,
                    ROUND(GREATEST(0, 
                        (CASE 
                            WHEN src.es_pack = true AND src.pack_hijo_codigo IS NOT NULL AND src.pack_unidades > 0 
                            THEN FLOOR(ROUND(COALESCE(hijo.stock_consolidado, 0), 4) / src.pack_unidades)
                            ELSE ROUND(COALESCE(src.stock_consolidado, 0), 4)
                        END) - COALESCE(pl.cantidad_en_pedidos_listos, 0)
                    )::numeric, 2) as stock_disponible_redondeado,
                    CASE 
                        WHEN ing.id IS NOT NULL THEN 0
                        ELSE ROUND(GREATEST(0, ac.pedido_total - 
                            GREATEST(0,
                                (CASE 
                                    WHEN src.es_pack = true AND src.pack_hijo_codigo IS NOT NULL AND src.pack_unidades > 0 
                                    THEN FLOOR(ROUND(COALESCE(hijo.stock_consolidado, 0), 4) / src.pack_unidades)
                                    ELSE ROUND(COALESCE(src.stock_consolidado, 0), 4)
                                END) - COALESCE(pl.cantidad_en_pedidos_listos, 0)
                            )
                        )::numeric, 2)
                    END as faltante_redondeado,
                    CASE WHEN ing.id IS NOT NULL THEN true ELSE false END as es_ingrediente,
                    COALESCE(ba.no_producido_por_lambda, src.no_producido_por_lambda, false) AS no_producido_por_lambda,
                    EXISTS (
                        SELECT 1 FROM public.recetas r_chk
                        WHERE UPPER(BTRIM(r_chk.articulo_numero)) = UPPER(BTRIM(COALESCE(a.numero, ba.articulo_id::text, src.articulo_numero, ac.articulo_numero)))
                    ) AS tiene_receta,
                    (
                        SELECT nac_m.modalidad_operativa
                        FROM public.nodos_articulos_catalogo nac_m
                        WHERE UPPER(BTRIM(nac_m.sku_nodo)) = UPPER(BTRIM(COALESCE(a.numero, ba.articulo_id::text, src.articulo_numero, ac.articulo_numero)))
                          AND nac_m.activo = true
                        LIMIT 1
                    ) AS modalidad_operativa_nodo,
                    src.es_pack,
                    src.pack_hijo_codigo,
                    src.pack_unidades,
                    hijo.stock_consolidado as stock_hijo,
                    ac.presupuesto_id_local as id_presupuesto_local,
                    ac.id_presupuesto_ext
                FROM articulos_consolidados ac
                LEFT JOIN pedidos_listos pl ON pl.articulo_numero = ac.articulo_numero
                LEFT JOIN LATERAL (
                    SELECT a_inner.numero, a_inner.codigo_barras, a_inner.nombre
                    FROM public.articulos a_inner
                    WHERE a_inner.codigo_barras = ac.articulo_numero OR a_inner.numero = ac.articulo_numero
                    ORDER BY (a_inner.numero = ac.articulo_numero) DESC
                    LIMIT 1
                ) a ON true
                LEFT JOIN LATERAL (
                    SELECT ba_inner.articulo_id, ba_inner.codigo_barras, ba_inner.descripcion_generada, ba_inner.descripcion,
                           COALESCE(ba_inner.no_producido_por_lambda, false) AS no_producido_por_lambda
                    FROM public.bunker_articulos ba_inner
                    WHERE ba_inner.articulo_id::text = ac.articulo_numero
                       OR ba_inner.codigo_barras::text = ac.articulo_numero
                       OR (a.numero IS NOT NULL AND ba_inner.articulo_id::text = a.numero)
                    ORDER BY (ba_inner.articulo_id::text = ac.articulo_numero) DESC
                    LIMIT 1
                ) ba ON true
                LEFT JOIN LATERAL (
                    SELECT src_inner.articulo_numero, src_inner.codigo_barras, src_inner.descripcion, src_inner.stock_consolidado, src_inner.es_pack, src_inner.pack_hijo_codigo, src_inner.pack_unidades,
                           COALESCE(src_inner.no_producido_por_lambda, false) AS no_producido_por_lambda
                    FROM public.stock_real_consolidado src_inner
                    WHERE src_inner.codigo_barras = ac.articulo_numero
                       OR src_inner.articulo_numero = ac.articulo_numero
                       OR (a.numero IS NOT NULL AND src_inner.articulo_numero = a.numero)
                       OR (ba.articulo_id IS NOT NULL AND src_inner.articulo_numero = ba.articulo_id::text)
                    ORDER BY (src_inner.articulo_numero = ac.articulo_numero) DESC
                    LIMIT 1
                ) src ON true
                LEFT JOIN LATERAL (
                    SELECT hijo_inner.stock_consolidado
                    FROM public.stock_real_consolidado hijo_inner
                    WHERE src.pack_hijo_codigo IS NOT NULL
                      AND (hijo_inner.codigo_barras = src.pack_hijo_codigo OR hijo_inner.articulo_numero = src.pack_hijo_codigo)
                    LIMIT 1
                ) hijo ON true
                LEFT JOIN LATERAL (
                    SELECT ing_inner.id, ing_inner.codigo, ing_inner.nombre
                    FROM public.ingredientes ing_inner
                    WHERE a.numero IS NULL AND ba.articulo_id IS NULL
                      AND (ing_inner.id::text = ac.articulo_numero OR ing_inner.codigo::text = ac.articulo_numero)
                    LIMIT 1
                ) ing ON true
            )
            SELECT 
                vr.articulo_numero_alfanumerico as articulo_numero,
                vr.codigo_barras_original as codigo_barras,
                vr.descripcion,
                vr.pedido_total_redondeado as pedido_total,
                vr.stock_disponible_redondeado as stock_disponible,
                vr.faltante_redondeado as faltante,
                CASE 
                    WHEN vr.faltante_redondeado = 0 THEN 'COMPLETO'
                    WHEN vr.stock_disponible_redondeado = 0 THEN 'FALTANTE'
                    ELSE 'PARCIAL'
                END as estado,
                vr.total_pedidos,
                vr.no_producido_por_lambda,
                vr.tiene_receta,
                vr.modalidad_operativa_nodo,
                vr.es_pack,
                vr.pack_hijo_codigo,
                vr.pack_unidades,
                vr.stock_hijo,
                vr.id_presupuesto_local,
                vr.id_presupuesto_ext,
                COALESCE(r_hijo.articulo_sugerido_numero, r_padre.articulo_sugerido_numero) as articulo_sugerido_numero,
                COALESCE(asug_hijo.nombre, asug_padre.nombre) as articulo_sugerido_nombre,
                COALESCE(asug_hijo.codigo_barras, asug_padre.codigo_barras) as articulo_sugerido_codigo_barras,
                ROUND(GREATEST(0, COALESCE(
                    CASE 
                        WHEN src_sug_hijo.es_pack = true AND src_sug_hijo.pack_hijo_codigo IS NOT NULL AND src_sug_hijo.pack_unidades > 0 
                        THEN FLOOR(ROUND(COALESCE(hijo_sug_hijo.stock_consolidado, 0), 4) / src_sug_hijo.pack_unidades)
                        WHEN src_sug_padre.es_pack = true AND src_sug_padre.pack_hijo_codigo IS NOT NULL AND src_sug_padre.pack_unidades > 0 
                        THEN FLOOR(ROUND(COALESCE(hijo_sug_padre.stock_consolidado, 0), 4) / src_sug_padre.pack_unidades)
                        ELSE ROUND(COALESCE(src_sug_hijo.stock_consolidado, src_sug_padre.stock_consolidado, 0), 4)
                    END, 0
                ))::numeric, 2) as articulo_sugerido_stock,
                COALESCE(sug_meta.kilos_unidad, 0)::numeric(12,4) as articulo_sugerido_kilos_unidad,
                COALESCE(sug_meta.tiene_receta, false) as articulo_sugerido_tiene_receta,
                COALESCE(sug_meta.es_bulto_primario, false) as articulo_sugerido_es_bulto_primario,
                COALESCE(sug_meta.es_puente_o_mix, false) as articulo_sugerido_es_puente_o_mix,
                COALESCE(sug_meta.es_bulto_directo, false) as articulo_sugerido_es_bulto_directo
            FROM valores_redondeados vr
            LEFT JOIN LATERAL (
                SELECT numero FROM public.articulos
                WHERE codigo_barras = vr.pack_hijo_codigo OR numero = vr.pack_hijo_codigo
                ORDER BY (numero = vr.pack_hijo_codigo) DESC
                LIMIT 1
            ) a_hijo ON vr.pack_hijo_codigo IS NOT NULL
            LEFT JOIN LATERAL (
                SELECT articulo_sugerido_numero FROM public.recetas
                WHERE articulo_numero = a_hijo.numero
                LIMIT 1
            ) r_hijo ON a_hijo.numero IS NOT NULL
            LEFT JOIN LATERAL (
                SELECT articulo_sugerido_numero FROM public.recetas
                WHERE articulo_numero = vr.articulo_numero_alfanumerico
                LIMIT 1
            ) r_padre ON true
            LEFT JOIN LATERAL (
                SELECT numero, nombre, codigo_barras FROM public.articulos
                WHERE numero = r_hijo.articulo_sugerido_numero
                LIMIT 1
            ) asug_hijo ON r_hijo.articulo_sugerido_numero IS NOT NULL
            LEFT JOIN LATERAL (
                SELECT numero, nombre, codigo_barras FROM public.articulos
                WHERE numero = r_padre.articulo_sugerido_numero
                LIMIT 1
            ) asug_padre ON r_padre.articulo_sugerido_numero IS NOT NULL
            LEFT JOIN LATERAL (
                SELECT es_pack, pack_hijo_codigo, pack_unidades, stock_consolidado FROM public.stock_real_consolidado
                WHERE codigo_barras = asug_hijo.codigo_barras OR articulo_numero = asug_hijo.numero
                ORDER BY (articulo_numero = asug_hijo.numero) DESC
                LIMIT 1
            ) src_sug_hijo ON asug_hijo.numero IS NOT NULL
            LEFT JOIN LATERAL (
                SELECT es_pack, pack_hijo_codigo, pack_unidades, stock_consolidado FROM public.stock_real_consolidado
                WHERE codigo_barras = asug_padre.codigo_barras OR articulo_numero = asug_padre.numero
                ORDER BY (articulo_numero = asug_padre.numero) DESC
                LIMIT 1
            ) src_sug_padre ON asug_padre.numero IS NOT NULL
            LEFT JOIN LATERAL (
                SELECT stock_consolidado FROM public.stock_real_consolidado
                WHERE codigo_barras = src_sug_hijo.pack_hijo_codigo OR articulo_numero = src_sug_hijo.pack_hijo_codigo
                ORDER BY (articulo_numero = src_sug_hijo.pack_hijo_codigo) DESC
                LIMIT 1
            ) hijo_sug_hijo ON src_sug_hijo.pack_hijo_codigo IS NOT NULL
            LEFT JOIN LATERAL (
                SELECT stock_consolidado FROM public.stock_real_consolidado
                WHERE codigo_barras = src_sug_padre.pack_hijo_codigo OR articulo_numero = src_sug_padre.pack_hijo_codigo
                ORDER BY (articulo_numero = src_sug_padre.pack_hijo_codigo) DESC
                LIMIT 1
            ) hijo_sug_padre ON src_sug_padre.pack_hijo_codigo IS NOT NULL
            LEFT JOIN LATERAL (
                SELECT
                    sug.sug_num,
                    ba_sug.kilos_unidad,
                    (rec_sug.id IS NOT NULL) AS tiene_receta,
                    EXISTS (
                        SELECT 1
                        FROM public.ingrediente_bunker_articulos iba
                        WHERE UPPER(TRIM(iba.bunker_articulo_id)) = UPPER(TRIM(sug.sug_num))
                          AND COALESCE(iba.es_vinculo_costo_primario, false) = true
                    ) AS es_bulto_primario,
                    (
                        COALESCE(ba_sug.familia_id, 0) = 42
                        OR UPPER(TRIM(sug.sug_num)) LIKE 'PROD%'
                        OR LOWER(COALESCE(asug_hijo.nombre, asug_padre.nombre, '')) LIKE '%articulo puente%'
                        OR LOWER(COALESCE(asug_hijo.nombre, asug_padre.nombre, '')) LIKE '%artículo puente%'
                        OR LOWER(COALESCE(asug_hijo.nombre, asug_padre.nombre, '')) LIKE '%unidad productiva%'
                        OR EXISTS (
                            SELECT 1
                            FROM public.articulos_produccion_externa_relacion aper
                            WHERE UPPER(TRIM(COALESCE(aper.articulo_produccion_codigo, ''))) = UPPER(TRIM(sug.sug_num))
                               OR UPPER(TRIM(COALESCE(aper.articulo_kilo_codigo, ''))) = UPPER(TRIM(sug.sug_num))
                               OR UPPER(TRIM(COALESCE(aper.articulo_premezcla_codigo, ''))) = UPPER(TRIM(sug.sug_num))
                        )
                        OR (
                            rec_sug.id IS NOT NULL
                            AND (
                                (
                                    SELECT COUNT(*)
                                    FROM public.receta_ingredientes ri
                                    LEFT JOIN public.ingredientes ing ON ing.id = ri.ingrediente_id
                                    WHERE ri.receta_id = rec_sug.id
                                      AND COALESCE(ing.es_insumo, false) = false
                                      AND COALESCE(ing.rol_ingrediente, 'MATERIA_PRIMA') <> 'INSUMO_EMPAQUE'
                                ) > 1
                                OR EXISTS (
                                    SELECT 1
                                    FROM public.receta_ingredientes ri
                                    INNER JOIN public.ingrediente_composicion ic ON ic.mix_id = ri.ingrediente_id
                                    WHERE ri.receta_id = rec_sug.id
                                )
                            )
                        )
                    ) AS es_puente_o_mix,
                    (
                        sug.sug_num IS NOT NULL
                        AND NOT (
                            COALESCE(ba_sug.familia_id, 0) = 42
                            OR UPPER(TRIM(sug.sug_num)) LIKE 'PROD%'
                            OR LOWER(COALESCE(asug_hijo.nombre, asug_padre.nombre, '')) LIKE '%articulo puente%'
                            OR LOWER(COALESCE(asug_hijo.nombre, asug_padre.nombre, '')) LIKE '%artículo puente%'
                            OR LOWER(COALESCE(asug_hijo.nombre, asug_padre.nombre, '')) LIKE '%unidad productiva%'
                            OR EXISTS (
                                SELECT 1
                                FROM public.articulos_produccion_externa_relacion aper
                                WHERE UPPER(TRIM(COALESCE(aper.articulo_produccion_codigo, ''))) = UPPER(TRIM(sug.sug_num))
                                   OR UPPER(TRIM(COALESCE(aper.articulo_kilo_codigo, ''))) = UPPER(TRIM(sug.sug_num))
                                   OR UPPER(TRIM(COALESCE(aper.articulo_premezcla_codigo, ''))) = UPPER(TRIM(sug.sug_num))
                            )
                            OR (
                                rec_sug.id IS NOT NULL
                                AND (
                                    (
                                        SELECT COUNT(*)
                                        FROM public.receta_ingredientes ri
                                        LEFT JOIN public.ingredientes ing ON ing.id = ri.ingrediente_id
                                        WHERE ri.receta_id = rec_sug.id
                                          AND COALESCE(ing.es_insumo, false) = false
                                          AND COALESCE(ing.rol_ingrediente, 'MATERIA_PRIMA') <> 'INSUMO_EMPAQUE'
                                    ) > 1
                                    OR EXISTS (
                                        SELECT 1
                                        FROM public.receta_ingredientes ri
                                        INNER JOIN public.ingrediente_composicion ic ON ic.mix_id = ri.ingrediente_id
                                        WHERE ri.receta_id = rec_sug.id
                                    )
                                )
                            )
                        )
                    ) AS es_bulto_directo
                FROM (SELECT COALESCE(r_hijo.articulo_sugerido_numero, r_padre.articulo_sugerido_numero) AS sug_num) sug
                LEFT JOIN public.bunker_articulos ba_sug
                    ON UPPER(TRIM(ba_sug.articulo_id)) = UPPER(TRIM(sug.sug_num))
                LEFT JOIN LATERAL (
                    SELECT id
                    FROM public.recetas r_s
                    WHERE UPPER(TRIM(r_s.articulo_numero)) = UPPER(TRIM(sug.sug_num))
                    ORDER BY r_s.fecha_creacion DESC NULLS LAST, r_s.id DESC
                    LIMIT 1
                ) rec_sug ON sug.sug_num IS NOT NULL
                WHERE sug.sug_num IS NOT NULL
            ) sug_meta ON COALESCE(r_hijo.articulo_sugerido_numero, r_padre.articulo_sugerido_numero) IS NOT NULL
            WHERE ($3::boolean = true OR vr.faltante_redondeado > 0)
            ORDER BY (CASE WHEN vr.articulo_numero_alfanumerico LIKE 'NB-%' THEN 0 ELSE 1 END) ASC, vr.articulo_numero_alfanumerico;
        `;
        
        const mostrarCompletos = Boolean(
            incluir_completos === 'true' ||
            ['todos', 'completo', 'completos'].includes(String(estado_filtro || '').toLowerCase().trim())
        );
        const params = ['presupuesto/orden', fecha, mostrarCompletos];
        console.log('🔍 [PROD_ART] Ejecutando consulta con parámetros:', params);
        
        const result = await pool.query(query, params);
        
        // Log de sugerencias encontradas
        const articulosConSugerencia = result.rows.filter(art => art.articulo_sugerido_numero);
        if (articulosConSugerencia.length > 0) {
            console.log(`💡 [SUGERENCIAS] ${articulosConSugerencia.length} artículos con sugerencia configurada:`);
            articulosConSugerencia.forEach(art => {
                console.log(`💡 [SUGERENCIAS] ${art.articulo_numero} → ${art.articulo_sugerido_numero} (${art.articulo_sugerido_nombre})`);
            });
        }
        
        // Aplicar filtros adicionales
        let articulos = result.rows;
        
        // Filtro por texto (q) y búsqueda en stock_real_consolidado para artículos no pedidos
        if (q && q.trim()) {
            const filtroTexto = q.trim().toLowerCase();
            
            // Filtrar artículos que ya están en presupuestos
            articulos = articulos.filter(art => 
                art.articulo_numero.toLowerCase().includes(filtroTexto) ||
                art.descripcion.toLowerCase().includes(filtroTexto)
            );
            
            // Si buscamos por código de barras exacto y NO está en los resultados, buscar en stock_real_consolidado
            const busquedaExacta = q.trim();
            const yaExiste = articulos.some(art => art.articulo_numero === busquedaExacta);
            
            if (!yaExiste) {
                console.log(`🔍 [PROD_ART] Artículo ${busquedaExacta} no está en presupuestos, buscando en stock_real_consolidado...`);
                
                const stockQuery = `
                    SELECT 
                        COALESCE(a.numero, src.codigo_barras) as articulo_numero,
                        src.codigo_barras as codigo_barras,
                        COALESCE(
                            NULLIF(TRIM(src.descripcion), ''),
                            src.codigo_barras
                        ) as descripcion,
                        0 as pedido_total,
                        ROUND(GREATEST(0, COALESCE(
                            CASE 
                                WHEN src.es_pack = true AND src.pack_hijo_codigo IS NOT NULL AND src.pack_unidades > 0 
                                THEN FLOOR(ROUND(COALESCE(hijo.stock_consolidado, 0), 4) / src.pack_unidades)
                                ELSE ROUND(src.stock_consolidado, 4)
                            END, 0
                        ))::numeric, 2) as stock_disponible,
                        0 as faltante,
                        'COMPLETO' as estado,
                        src.es_pack,
                        src.pack_hijo_codigo,
                        src.pack_unidades,
                        hijo.stock_consolidado as stock_hijo
                    FROM public.stock_real_consolidado src
                    LEFT JOIN public.stock_real_consolidado hijo ON (hijo.codigo_barras = src.pack_hijo_codigo OR hijo.articulo_numero = src.pack_hijo_codigo)
                    LEFT JOIN public.articulos a ON a.codigo_barras = src.codigo_barras
                    WHERE src.codigo_barras = $1 OR src.articulo_numero = $1
                    LIMIT 1
                `;
                
                const stockResult = await pool.query(stockQuery, [busquedaExacta]);
                
                if (stockResult.rows.length > 0) {
                    console.log(`✅ [PROD_ART] Artículo ${busquedaExacta} encontrado en stock_real_consolidado`);
                    articulos.push(stockResult.rows[0]);
                } else {
                    console.log(`❌ [PROD_ART] Artículo ${busquedaExacta} no encontrado en stock_real_consolidado`);
                }
            }
        }
        
        // Filtro por estado
        if (estado_filtro && estado_filtro !== 'todos') {
            articulos = articulos.filter(art => 
                art.estado.toLowerCase() === estado_filtro.toLowerCase()
            );
        }
        
        // Calcular totales
        const totales = articulos.reduce((acc, art) => {
            switch (art.estado) {
                case 'COMPLETO':
                    acc.completos++;
                    break;
                case 'PARCIAL':
                    acc.parciales++;
                    break;
                case 'FALTANTE':
                    acc.faltantes++;
                    break;
            }
            return acc;
        }, { faltantes: 0, parciales: 0, completos: 0 });
        
        // Preparar respuesta
        let response = {
            success: true,
            data: articulos,
            totales: totales,
            total_articulos: articulos.length,
            filtros: { fecha, q, estado_filtro },
            timestamp: new Date().toISOString()
        };

        // Agregar información de debug si se solicita
        if (debug === 'true') {
            console.log(`[PROD_ART] Generando información de debug...`);
            
            response.debug = {
                modo_join_usado: joinInfo.modo,
                fuente_descripcion: 'articulos.nombre (tabla articulos)',
                fuente_stock: 'stock_real_consolidado.stock_consolidado',
                estrategia_mapeo_articulo: 'Por codigo_barras (presupuestos_detalles.articulo = articulos.codigo_barras = stock_real_consolidado.codigo_barras)',
                total_antes_filtros: result.rows.length,
                filtros_aplicados: {
                    texto: q ? `"${q}"` : 'ninguno',
                    estado: estado_filtro || 'todos'
                }
            };
        }
        
        // Log de conversiones pack aplicadas
        const articulosPack = articulos.filter(art => art.es_pack === true);
        if (articulosPack.length > 0) {
            console.log(`🧩 [PACK] Conversiones aplicadas a ${articulosPack.length} artículos pack:`);
            articulosPack.forEach(art => {
                const stockOriginal = art.stock_hijo || 0;
                const stockConvertido = art.stock_disponible;
                console.log(`🧩 [PACK] ${art.articulo_numero}: hijo=${art.pack_hijo_codigo} stock=${stockOriginal} unidades=${art.pack_unidades} → effective=${stockConvertido}`);
            });
        }

        // Limpiar campos internos del response SOLO si no se solicita explícitamente incluirlos
        // IMPORTANTE: Mantener campos de sugerencias (articulo_sugerido_*)
        const includePack = req.query.include_pack === 'true';
        
        if (!includePack) {
            articulos = articulos.map(art => {
                const { 
                    es_pack, 
                    pack_hijo_codigo, 
                    pack_unidades, 
                    stock_hijo, 
                    ...articuloLimpio 
                } = art;
                return articuloLimpio;
            });
        }
        
        // Log de verificación de campos de sugerencias en respuesta
        const articulosConSugerenciaEnRespuesta = articulos.filter(art => art.articulo_sugerido_numero);
        if (articulosConSugerenciaEnRespuesta.length > 0) {
            console.log(`💡 [SUGERENCIAS-RESPONSE] ${articulosConSugerenciaEnRespuesta.length} artículos con sugerencia en respuesta final:`);
            articulosConSugerenciaEnRespuesta.forEach(art => {
                console.log(`💡 [SUGERENCIAS-RESPONSE] ${art.articulo_numero} → ${art.articulo_sugerido_numero} (${art.articulo_sugerido_nombre}) stock=${art.articulo_sugerido_stock}`);
            });
        }

        // Actualizar response con datos (limpios o con pack según parámetro)
        response.data = articulos;
        
        console.log(`✅ [PROD_ART] Consulta exitosa: ${articulos.length} artículos encontrados`);
        console.log(`📊 [PROD_ART] Totales: ${totales.faltantes} faltantes, ${totales.parciales} parciales, ${totales.completos} completos`);
        
        // [PEDIDOS-ART] Log de muestra para diagnóstico
        if (articulos.length > 0) {
            const muestra = articulos[0];
            console.log('[PEDIDOS-ART] resp item =>', {
                numero: muestra.articulo_numero,
                barras: muestra.codigo_barras,
                desc: muestra.descripcion?.substring(0, 30)
            });
        }
        
        res.json(response);
        
    } catch (error) {
        console.error('❌ [PROD_ART] Error al obtener artículos consolidados:', error);
        res.status(500).json({
            success: false,
            error: 'Error interno del servidor',
            message: error.message,
            timestamp: new Date().toISOString()
        });
    }
};

/**
 * Actualiza el mapeo de pack para un artículo
 * Acepta nombres de campos nuevos (padre_articulo, hijo_articulo) y legacy (padre_codigo_barras, hijo_codigo_barras)
 */
const actualizarPackMapping = async (req, res) => {
    try {
        console.log('🧩 [PACK-MAP] Iniciando actualización de mapeo pack...');
        
        // ✅ COMPATIBILIDAD: Aceptar ambos formatos de nombres
        // Formato OFICIAL (nuevo): padre_articulo, hijo_articulo
        // Formato LEGACY (compatibilidad): padre_codigo_barras, hijo_codigo_barras
        const padreArticulo = req.body.padre_articulo || req.body.padre_codigo_barras;
        const hijoArticulo = req.body.hijo_articulo !== undefined ? req.body.hijo_articulo : req.body.hijo_codigo_barras;
        const unidades = req.body.unidades;
        
        // Validación padre requerido
        if (!padreArticulo || typeof padreArticulo !== 'string' || !padreArticulo.trim()) {
            return res.status(400).json({
                success: false,
                error: 'padre_articulo es requerido y debe ser un string válido'
            });
        }
        
        console.log('📋 [PACK-MAP] Datos recibidos:', { 
            padre: padreArticulo, 
            hijo: hijoArticulo, 
            unidades,
            formato_usado: req.body.padre_articulo ? 'nuevo (padre_articulo)' : 'legacy (padre_codigo_barras)'
        });
        
        // Determinar si es guardar o quitar mapeo
        const esQuitarMapeo = hijoArticulo === null || hijoArticulo === undefined;
        
        if (esQuitarMapeo) {
            // QUITAR MAPEO - Buscar padre por codigo_barras o por articulo_numero
            console.log('🗑️ [PACK-MAP] Quitando mapeo pack...');
            
            const query = `
                UPDATE public.stock_real_consolidado
                SET es_pack = FALSE,
                    pack_hijo_codigo = NULL,
                    pack_unidades = NULL,
                    codigo_barras = COALESCE(codigo_barras, $1)
                WHERE codigo_barras = $1 
                   OR articulo_numero = $1
                   OR articulo_numero = (
                       SELECT numero FROM public.articulos 
                       WHERE codigo_barras = $1 
                       LIMIT 1
                   )
            `;
            
            const result = await pool.query(query, [padreArticulo.trim()]);
            
            try {
                await pool.query(`
                    UPDATE public.bunker_articulos
                    SET es_pack = FALSE,
                        pack_hijo_codigo = NULL,
                        pack_unidades = 1
                    WHERE articulo_id = $1 
                       OR articulo_id = (SELECT numero FROM public.articulos WHERE codigo_barras = $1 LIMIT 1)
                `, [padreArticulo.trim()]);
            } catch (bunkerSyncErr) {
                console.warn('⚠️ [PACK-MAP] Advertencia al quitar en bunker_articulos:', bunkerSyncErr.message);
            }
            
            console.log(`🧩 [PACK-MAP] padre=${padreArticulo} mapeo=ELIMINADO (rowCount=${result.rowCount})`);
            
            if (result.rowCount === 0) {
                return res.status(404).json({
                    success: false,
                    error: 'padre no encontrado en stock_real_consolidado'
                });
            }
            
            return res.json({ success: true, message: 'Mapeo pack eliminado correctamente' });
            
        } else {
            // GUARDAR/ACTUALIZAR MAPEO
            console.log('💾 [PACK-MAP] Guardando/actualizando mapeo pack...');
            
            // Validaciones para guardar
            if (!hijoArticulo || typeof hijoArticulo !== 'string' || !hijoArticulo.trim()) {
                return res.status(400).json({
                    success: false,
                    error: 'hijo_articulo es requerido y debe ser un string válido'
                });
            }
            
            if (!unidades || !Number.isInteger(Number(unidades)) || Number(unidades) <= 0) {
                return res.status(400).json({
                    success: false,
                    error: 'unidades debe ser un entero mayor a 0'
                });
            }
            
            const unidadesInt = parseInt(unidades);
            const hijoCodigoTrim = hijoArticulo.trim();
            const padreCodigoTrim = padreArticulo.trim();
            
            // ✅ VALIDACIÓN 1: Verificar que padre !== hijo (circularidad directa)
            if (padreCodigoTrim === hijoCodigoTrim) {
                console.log(`❌ [PACK-MAP] Circularidad directa detectada: padre=${padreCodigoTrim} === hijo=${hijoCodigoTrim}`);
                return res.status(400).json({
                    success: false,
                    error: 'No se puede configurar un artículo como pack de sí mismo'
                });
            }
            
            // Verificar que existe el hijo en stock_real_consolidado o articulos o bunker_articulos
            const verificarHijoQuery = `
                SELECT codigo_barras, articulo_numero, es_pack, pack_hijo_codigo
                FROM public.stock_real_consolidado 
                WHERE codigo_barras = $1 OR articulo_numero = $1
            `;
            
            const hijoResult = await pool.query(verificarHijoQuery, [hijoCodigoTrim]);
            
            if (hijoResult.rows.length === 0) {
                console.log(`❌ [PACK-MAP] Hijo no encontrado: ${hijoCodigoTrim}`);
                return res.status(400).json({
                    success: false,
                    error: `El artículo hijo '${hijoCodigoTrim}' no existe en el sistema`
                });
            }
            
            const hijoData = hijoResult.rows[0];
            console.log(`✅ [PACK-MAP] Hijo verificado: ${hijoCodigoTrim}`, { es_pack: hijoData.es_pack, pack_hijo_codigo: hijoData.pack_hijo_codigo });
            
            // ✅ VALIDACIÓN 2: Verificar ciclo directo (hijo ya tiene al padre como su hijo)
            if (hijoData.es_pack && (hijoData.pack_hijo_codigo === padreCodigoTrim || hijoData.pack_hijo_codigo === hijoData.articulo_numero)) {
                console.log(`❌ [PACK-MAP] Ciclo directo detectado: ${padreCodigoTrim} → ${hijoCodigoTrim} → ${padreCodigoTrim}`);
                return res.status(400).json({
                    success: false,
                    error: 'No se puede crear esta relación porque generaría una dependencia circular'
                });
            }
            
            // Actualizar mapeo pack - Buscar padre por codigo_barras o por articulo_numero desde tabla articulos
            const updateQuery = `
                UPDATE public.stock_real_consolidado
                SET es_pack = TRUE,
                    pack_hijo_codigo = $2,
                    pack_unidades = $3,
                    codigo_barras = COALESCE(codigo_barras, $1)
                WHERE codigo_barras = $1 
                   OR articulo_numero = $1
                   OR articulo_numero = (
                       SELECT numero FROM public.articulos 
                       WHERE codigo_barras = $1 
                       LIMIT 1
                   )
            `;
            
            const result = await pool.query(updateQuery, [padreCodigoTrim, hijoCodigoTrim, unidadesInt]);
            
            try {
                await pool.query(`
                    UPDATE public.bunker_articulos
                    SET es_pack = TRUE,
                        pack_hijo_codigo = $2,
                        pack_unidades = $3
                    WHERE articulo_id = $1 
                       OR articulo_id = (SELECT numero FROM public.articulos WHERE codigo_barras = $1 LIMIT 1)
                `, [padreCodigoTrim, hijoCodigoTrim, unidadesInt]);
            } catch (bunkerSyncErr) {
                console.warn('⚠️ [PACK-MAP] Advertencia al sincronizar en bunker_articulos:', bunkerSyncErr.message);
            }
            
            console.log(`🧩 [PACK-MAP] padre=${padreCodigoTrim} hijo=${hijoCodigoTrim} unidades=${unidadesInt} (rowCount=${result.rowCount})`);
            
            if (result.rowCount === 0) {
                return res.status(404).json({
                    success: false,
                    error: 'padre no encontrado en stock_real_consolidado'
                });
            }
            
            return res.json({ 
                success: true, 
                message: 'Mapeo pack guardado correctamente',
                mapeo: {
                    padre: padreCodigoTrim,
                    hijo: hijoCodigoTrim,
                    unidades: unidadesInt
                }
            });
        }
        
    } catch (error) {
        console.error('❌ [PACK-MAP] Error al actualizar mapeo pack:', error);
        res.status(500).json({
            success: false,
            error: 'Error interno del servidor',
            message: error.message
        });
    }
};

/**
 * Descuenta de forma atómica e idempotente los insumos de empaque al completar un pedido ('Pedido_Listo')
 * e imputa su costo Neto + IVA en `nodos_pedidos_vecinos` si corresponde antes de sincronizar liquidaciones.
 */
async function registrarEmpaquesYStockPedidoListo(presupuestosRows = [], opciones = {}) {
    const lista = Array.isArray(presupuestosRows) ? presupuestosRows : [];
    if (lista.length === 0) return [];

    const bolsasCantRaw = opciones.empaque_bolsas_cantidad;
    const tieneBolsasParam = bolsasCantRaw !== undefined && bolsasCantRaw !== null && bolsasCantRaw !== '';
    const bolsasCant = tieneBolsasParam ? Math.max(0, Math.round(Number(bolsasCantRaw) || 0)) : null;
    const empaqueModOverride = String(opciones.empaque_modalidad_override || '').trim().toUpperCase();
    const empaqueInsumoOverride = opciones.empaque_insumo_id_override ? Number(opciones.empaque_insumo_id_override) : null;
    const forzarConsumoReal = Boolean(opciones.forzar_consumo_real);
    const extrasInput = Array.isArray(opciones.empaque_insumos) ? opciones.empaque_insumos : [];
    const origen = String(opciones.origen_cierre || 'VERIFICACION_CONTINUA').trim().slice(0, 40) || 'VERIFICACION_CONTINUA';

    const client = await pool.connect();
    const registrados = [];
    try {
        await client.query('BEGIN');

        for (const pRow of lista) {
            const pId = Number(pRow.id);
            const pExt = String(pRow.id_presupuesto_ext || '').trim();
            if (!pId) continue;

            // Idempotencia estricta: no duplicar egresos si ya hay empaques asentados para este presupuesto
            const yaReg = await client.query(
                `SELECT id, ingrediente_id, cantidad, movimiento_ingrediente_id
                 FROM public.presupuestos_empaques_insumos
                 WHERE presupuesto_id = $1`,
                [pId]
            );
            if (yaReg.rows.length > 0) {
                registrados.push({ presupuesto_id: pId, idempotente: true, items: yaReg.rows });
                continue;
            }

            const npvRes = await client.query(
                `SELECT npv.*,
                        nm.slug AS nodo_slug, nm.config_empaque,
                        ep.costo_flete_lamda AS postal_costo_flete_lamda,
                        ep.costo_envio_cliente AS postal_costo_envio_cliente,
                        COALESCE(ep.cobertura_fiscal_flete, 0) AS postal_cobertura_fiscal_flete
                 FROM public.nodos_pedidos_vecinos npv
                 JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
                 LEFT JOIN public.nodos_pedidos_envios_postales ep ON ep.pedido_id = npv.id
                 WHERE npv.presupuesto_id_local = $1
                    OR ($2 <> '' AND npv.codigo_pedido = $2)
                 LIMIT 1
                 FOR UPDATE OF npv`,
                [pId, pExt]
            );
            const npv = npvRes.rows[0] || null;
            const egresosPorIngrediente = new Map();
            let calcEmpNodo = null;

            if (npv) {
                const cfgEmp = await resolverConfigEmpaqueVivaNodo(client, {
                    slug: npv.nodo_slug,
                    config_empaque: npv.config_empaque
                });
                let cantUsada = 0;
                if (tieneBolsasParam) {
                    cantUsada = bolsasCant;
                } else if (cfgEmp.insumo_id && extrasInput.length > 0) {
                    const matchEx = extrasInput.find(x => Number(x?.ingrediente_id || 0) === Number(cfgEmp.insumo_id));
                    cantUsada = matchEx ? Math.max(0, Math.round(Number(matchEx.cantidad || 0))) : 0;
                }
                calcEmpNodo = calcularImporteEmpaquePedido(cfgEmp, cantUsada, npv.nodo_slug, {
                    modalidad_override: empaqueModOverride,
                    insumo_id_override: empaqueInsumoOverride,
                    forzar_consumo_real: forzarConsumoReal
                });

                if (calcEmpNodo.cantidad_usada > 0 && calcEmpNodo.insumo_id) {
                    egresosPorIngrediente.set(Number(calcEmpNodo.insumo_id), {
                        cantidad: calcEmpNodo.cantidad_usada,
                        modalidad: calcEmpNodo.modalidad,
                        costo_unitario_neto: calcEmpNodo.costo_unitario_neto,
                        alicuota_iva_pct: calcEmpNodo.alicuota_iva_pct,
                        iva_monto: calcEmpNodo.iva_empaque,
                        costo_total_final: calcEmpNodo.costo_empaque_lamda
                    });
                }

                const nuevaGananciaEmp = calcularUtilidadNetaOrdenNodo(npv, {
                    empaque_modalidad: calcEmpNodo.modalidad,
                    costo_empaque_lamda: calcEmpNodo.costo_empaque_lamda
                });
                await client.query(
                    `UPDATE public.nodos_pedidos_vecinos
                     SET empaque_modalidad = $2,
                         empaque_insumo_id = $3,
                         empaque_cantidad_usada = $4,
                         empaque_cantidad_facturada = $5,
                         costo_empaque_neto = $6,
                         iva_empaque = $7,
                         costo_empaque_lamda = $8,
                         ganancia_total_gestor = $9,
                         updated_at = NOW()
                     WHERE id = $1::int`,
                    [
                        npv.id,
                        calcEmpNodo.modalidad,
                        calcEmpNodo.insumo_id,
                        calcEmpNodo.cantidad_usada,
                        calcEmpNodo.cantidad_facturada,
                        calcEmpNodo.costo_empaque_neto,
                        calcEmpNodo.iva_empaque,
                        calcEmpNodo.costo_empaque_lamda,
                        nuevaGananciaEmp
                    ]
                );
            }

            // Sumar insumos extra explícitos (ej. pedidos tradicionales donde se pistoleó un insumo)
            for (const ex of extrasInput) {
                const ingId = Number(ex?.ingrediente_id || 0);
                const cantEx = Number(ex?.cantidad || 0);
                if (!ingId || !Number.isFinite(cantEx) || cantEx <= 0) continue;
                if (egresosPorIngrediente.has(ingId)) continue;
                egresosPorIngrediente.set(ingId, {
                    cantidad: Number(cantEx.toFixed(3)),
                    modalidad: npv ? 'EXTRA_MESA' : 'LAMDA_MANUAL',
                    costo_unitario_neto: null,
                    alicuota_iva_pct: 21,
                    iva_monto: null,
                    costo_total_final: null
                });
            }

            const itemsRegistrados = [];
            for (const [ingId, spec] of egresosPorIngrediente.entries()) {
                const ingRes = await client.query(
                    `SELECT id, codigo, nombre, COALESCE(stock_actual, 0) AS stock_actual,
                            COALESCE(costo_patron, 0) AS costo_patron,
                            COALESCE(es_insumo, false) AS es_insumo
                     FROM public.ingredientes
                     WHERE id = $1
                     LIMIT 1
                     FOR UPDATE`,
                    [ingId]
                );
                if (ingRes.rows.length === 0 || !ingRes.rows[0].es_insumo) {
                    continue;
                }
                const ing = ingRes.rows[0];
                const stockAnt = Number(ing.stock_actual || 0);
                const costoUnit = spec.costo_unitario_neto !== null
                    ? Number(spec.costo_unitario_neto)
                    : Number(ing.costo_patron || 0);
                const ivaPct = Number(spec.alicuota_iva_pct ?? 21);
                const ivaMonto = spec.iva_monto !== null
                    ? Number(spec.iva_monto)
                    : Number((spec.cantidad * costoUnit * (ivaPct / 100)).toFixed(2));
                const totalFinal = spec.costo_total_final !== null
                    ? Number(spec.costo_total_final)
                    : Number(((spec.cantidad * costoUnit) + ivaMonto).toFixed(2));

                const refLabel = npv?.codigo_pedido || pExt || `Presup #${pId}`;
                const mov = await registrarMovimientoIngrediente({
                    ingrediente_id: ing.id,
                    kilos: -Number(spec.cantidad),
                    tipo: 'egreso',
                    carro_id: null,
                    observaciones: `Empaque pedido ${refLabel} (${ing.nombre})`,
                    stock_anterior: stockAnt
                }, client);

                const insEmp = await client.query(
                    `INSERT INTO public.presupuestos_empaques_insumos (
                        presupuesto_id, id_presupuesto_ext, pedido_vecino_id, nodo_id,
                        ingrediente_id, cantidad, modalidad_empaque,
                        costo_unitario_neto, alicuota_iva_pct, iva_monto, costo_total_final,
                        movimiento_ingrediente_id, origen
                     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
                     RETURNING *`,
                    [
                        pId,
                        pExt || null,
                        npv ? npv.id : null,
                        npv ? npv.nodo_id : null,
                        ing.id,
                        spec.cantidad,
                        spec.modalidad,
                        costoUnit,
                        ivaPct,
                        ivaMonto,
                        totalFinal,
                        mov.id,
                        origen
                    ]
                );
                const postIngEmp = await client.query(
                    `SELECT COALESCE(stock_actual, 0)::numeric(14,3) AS stock_actual
                     FROM public.ingredientes WHERE id = $1 LIMIT 1`,
                    [ing.id]
                );
                const stockRestanteEmp = postIngEmp.rows[0]
                    ? Number(Number(postIngEmp.rows[0].stock_actual).toFixed(2))
                    : Number((stockAnt - Number(spec.cantidad)).toFixed(2));
                itemsRegistrados.push({
                    ...insEmp.rows[0],
                    stock_restante: stockRestanteEmp,
                    alerta_reserva: stockRestanteEmp <= 30,
                    umbral_reserva: 30
                });
            }

            if (npv || itemsRegistrados.length > 0) {
                registrados.push({
                    presupuesto_id: pId,
                    pedido_vecino_id: npv ? npv.id : null,
                    empaque_nodo: calcEmpNodo,
                    items: itemsRegistrados
                });
            }
        }

        await client.query('COMMIT');
        return registrados;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

/**
 * Revierte atómicamente los movimientos de inventario y cargos de empaque no debitados en CC
 * cuando un pedido retrocede de `Pedido_Listo` hacia `Armar_Pedido` o `Imprimir`.
 */
async function revertirEmpaquesAlReabrirPedido(presupuestosRows = []) {
    const ids = Array.from(new Set((presupuestosRows || []).map(r => Number(r.id)).filter(Boolean)));
    if (ids.length === 0) return { revertidos: 0, movimientos_eliminados: 0 };

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const regRes = await client.query(
            `SELECT id, presupuesto_id, pedido_vecino_id, movimiento_ingrediente_id
             FROM public.presupuestos_empaques_insumos
             WHERE presupuesto_id = ANY($1::int[])
             FOR UPDATE`,
            [ids]
        );
        const movIds = regRes.rows
            .map(r => Number(r.movimiento_ingrediente_id))
            .filter(n => Number.isInteger(n) && n > 0);

        let movimientosEliminados = 0;
        if (movIds.length > 0) {
            // Al eliminar el movimiento, `trigger_actualizar_stock` devuelve automáticamente el stock
            const delMov = await client.query(
                `DELETE FROM public.ingredientes_movimientos
                 WHERE id = ANY($1::int[])
                 RETURNING id`,
                [movIds]
            );
            movimientosEliminados = delMov.rowCount;
        }

        if (regRes.rows.length > 0) {
            await client.query(
                `DELETE FROM public.presupuestos_empaques_insumos
                 WHERE presupuesto_id = ANY($1::int[])`,
                [ids]
            );
        }

        await client.query(
            `UPDATE public.nodos_pedidos_vecinos
             SET empaque_modalidad = NULL,
                 empaque_insumo_id = NULL,
                 empaque_cantidad_usada = 0,
                 empaque_cantidad_facturada = 0,
                 costo_empaque_neto = 0.00,
                 iva_empaque = 0.00,
                 costo_empaque_lamda = 0.00,
                 ganancia_total_gestor = CASE
                     WHEN COALESCE(es_cortesia, false) = true OR UPPER(COALESCE(estado_pago, '')) = 'CORTESIA_BONIFICADA' THEN 0
                     ELSE ROUND((COALESCE(total_vecino, 0) - COALESCE(total_base_lamda, 0) - COALESCE(retencion_fiscal_margen, 0) - COALESCE(costo_flete_lamda, 0))::numeric, 2)
                 END,
                 updated_at = NOW()
             WHERE presupuesto_id_local = ANY($1::int[])
               AND COALESCE(debito_cta_cte_registrado, false) = false`,
            [ids]
        );

        await client.query('COMMIT');
        return {
            revertidos: regRes.rowCount,
            movimientos_eliminados: movimientosEliminados
        };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

/**
 * Actualiza la secuencia de uno o varios presupuestos
 * 🔧 CORRECCIÓN: Cuando se marca como "Retira_Deposito", también actualiza estado y estado_logistico
 */
const actualizarSecuenciaPresupuestos = async (req, res) => {
    try {
        console.log('🔄 [SECUENCIA] Iniciando actualización de secuencia...');
        
        const {
            presupuestos_ids,
            nueva_secuencia,
            empaque_bolsas_cantidad,
            empaque_modalidad_override,
            empaque_insumo_id_override,
            forzar_consumo_real,
            empaque_insumos,
            origen_cierre
        } = req.body;
        
        // Validaciones
        if (!presupuestos_ids || !Array.isArray(presupuestos_ids) || presupuestos_ids.length === 0) {
            return res.status(400).json({
                success: false,
                error: 'presupuestos_ids es requerido y debe ser un array no vacío',
                timestamp: new Date().toISOString()
            });
        }
        
        const secuenciasValidas = ['Imprimir', 'Imprimir_Modificado', 'Armar_Pedido', 'Pedido_Listo', 'Retira_Deposito'];
        if (!nueva_secuencia || !secuenciasValidas.includes(nueva_secuencia)) {
            return res.status(400).json({
                success: false,
                error: `nueva_secuencia debe ser uno de: ${secuenciasValidas.join(', ')}`,
                timestamp: new Date().toISOString()
            });
        }
        
        console.log('📋 [SECUENCIA] Datos recibidos:', { 
            presupuestos_count: presupuestos_ids.length, 
            nueva_secuencia 
        });

        // Bloqueo estricto anti-armado para pedidos de Nodos en Standby (esperando transferencia, corte vencido o pausados)
        const lockCheckRes = await pool.query(
            `SELECT p.id, npv.codigo_pedido, npv.estado_operativo, npv.medio_pago,
                    npv.impactado_cta_cte_pago, npv.estado_pago
             FROM public.presupuestos p
             JOIN public.nodos_pedidos_vecinos npv ON (npv.presupuesto_id_local = p.id OR npv.codigo_pedido = p.id_presupuesto_ext)
             WHERE (p.id_presupuesto_ext = ANY($1::text[]) OR p.id::text = ANY($1::text[]))
               AND p.activo = true
               AND (
                   COALESCE(npv.estado_operativo, '') = 'SUSPENDIDO_NODO'
                   OR (
                       UPPER(COALESCE(npv.medio_pago, 'TRANSFERENCIA')) <> 'EFECTIVO'
                       AND COALESCE(npv.impactado_cta_cte_pago, false) = false
                       AND UPPER(COALESCE(npv.estado_pago, '')) NOT IN ('CONCILIADO_BANCO_LAMDA', 'COBRADO_EFECTIVO_GESTOR')
                       AND COALESCE(npv.estado_operativo, '') NOT IN ('ARMADO_EN_CANASTO', 'EN_PODER_GESTOR', 'EN_CAMINO_VECINO', 'ENTREGADO_VECINO')
                   )
               )`,
            [presupuestos_ids.map(x => String(x))]
        );
        if (lockCheckRes.rows.length > 0) {
            const bl = lockCheckRes.rows[0];
            return res.status(409).json({
                success: false,
                code: 'NODO_STANDBY_LOCK',
                error: String(bl.estado_operativo || '').toUpperCase() === 'SUSPENDIDO_NODO'
                    ? `Bloqueado: el pedido ${bl.codigo_pedido} está PAUSADO por el Nodo y no puede enviarse a "${nueva_secuencia}".`
                    : `Bloqueado: el pedido ${bl.codigo_pedido} espera conciliación bancaria (${bl.estado_pago}) y no puede pasar a "${nueva_secuencia}".`,
                timestamp: new Date().toISOString()
            });
        }
        
        // Bloqueo por Doble Candado Adaptativo: impedir pasar a Armar_Pedido / Pedido_Listo / Retira_Deposito si espera liberación de crédito
        if (['Armar_Pedido', 'Pedido_Listo', 'Retira_Deposito'].includes(nueva_secuencia)) {
            const { asegurarEsquemaCreditoAnticipado } = require('../../shared/creditoAnticipadoSchemaHelper');
            await asegurarEsquemaCreditoAnticipado(pool);
            const credLockRes = await pool.query(
                `SELECT p.id, p.id_presupuesto_ext, p.estado_liberacion_credito
                 FROM public.presupuestos p
                 WHERE (p.id_presupuesto_ext = ANY($1::text[]) OR p.id::text = ANY($1::text[]))
                   AND p.activo = true
                   AND p.estado_liberacion_credito = 'PENDIENTE_LIBERACION'`,
                [presupuestos_ids.map(x => String(x))]
            );
            if (credLockRes.rows.length > 0) {
                const cl = credLockRes.rows[0];
                return res.status(409).json({
                    success: false,
                    code: 'CREDITO_PENDIENTE_LIBERACION',
                    error: `Bloqueado: el presupuesto #${cl.id} espera acreditación de transferencia (encuadre de Cuenta Corriente o Pago Anticipado) o autorización de Dirección antes de pasar a "${nueva_secuencia}".`,
                    timestamp: new Date().toISOString()
                });
            }
        }

        const idsAsStr = presupuestos_ids.map(x => String(x));
        const esCierreVerificacion = ['verificacion_continua', 'verificacion_manual', 'modal_armar_pedido']
            .includes(String(origen_cierre || '').trim().toLowerCase());
        let idsParaRetiraDeposito = [];
        let idsParaPedidoListo = [...presupuestos_ids];

        if (nueva_secuencia === 'Pedido_Listo' && esCierreVerificacion) {
            const modoNodoRes = await pool.query(
                `SELECT p.id, p.id_presupuesto_ext, nm.perfil_operativo, nm.modulos_activos
                 FROM public.presupuestos p
                 JOIN public.nodos_pedidos_vecinos npv
                   ON (npv.presupuesto_id_local = p.id OR npv.codigo_pedido = p.id_presupuesto_ext)
                 JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
                 WHERE (p.id_presupuesto_ext = ANY($1::text[]) OR p.id::text = ANY($1::text[]))
                   AND p.activo = true`,
                [idsAsStr]
            );
            const setRetiraDepKeys = new Set();
            for (const rowM of modoNodoRes.rows) {
                const modInfo = resolverModulosActivosNodo(rowM);
                if (modInfo.abastecimiento_modo === 'retiro_deposito') {
                    setRetiraDepKeys.add(String(rowM.id));
                    if (rowM.id_presupuesto_ext) setRetiraDepKeys.add(String(rowM.id_presupuesto_ext));
                }
            }
            if (setRetiraDepKeys.size > 0) {
                idsParaRetiraDeposito = presupuestos_ids.filter(idRaw => setRetiraDepKeys.has(String(idRaw)));
                idsParaPedidoListo = presupuestos_ids.filter(idRaw => !setRetiraDepKeys.has(String(idRaw)));
            }
        }

        // 🔧 CORRECCIÓN: Determinar si necesitamos actualizar estado y estado_logistico
        let rowsActualizados = [];
        let rowsRetiraDep = [];
        let rowsPedidoListo = [];

        if (nueva_secuencia === 'Retira_Deposito' || (nueva_secuencia === 'Pedido_Listo' && idsParaRetiraDeposito.length > 0)) {
            const idsTargetRetira = nueva_secuencia === 'Retira_Deposito' ? presupuestos_ids : idsParaRetiraDeposito;
            if (idsTargetRetira.length > 0) {
                console.log('🏪 [RETIRA-DEPOSITO] Actualizando secuencia + estado + estado_logistico');
                const resRetira = await pool.query(
                    `UPDATE public.presupuestos
                     SET secuencia = $1,
                         estado = $2,
                         estado_logistico = $3,
                         fecha_actualizacion = CURRENT_TIMESTAMP AT TIME ZONE 'America/Argentina/Buenos_Aires'
                     WHERE (id_presupuesto_ext = ANY($4::text[]) OR id::text = ANY($4::text[]))
                       AND activo = true
                     RETURNING id, id_presupuesto_ext, secuencia, estado, estado_logistico`,
                    ['Retira_Deposito', 'Retira por Deposito', 'PENDIENTE', idsTargetRetira]
                );
                rowsRetiraDep = resRetira.rows;
                rowsActualizados.push(...resRetira.rows);
            }
        }

        if (nueva_secuencia === 'Pedido_Listo' && idsParaPedidoListo.length > 0) {
            console.log('📦 [PEDIDO-LISTO] Actualizando secuencia + estado + estado_logistico para Logística');
            const resListo = await pool.query(
                `UPDATE public.presupuestos
                 SET secuencia = $1,
                     estado = $2,
                     estado_logistico = $3,
                     fecha_actualizacion = CURRENT_TIMESTAMP AT TIME ZONE 'America/Argentina/Buenos_Aires'
                 WHERE (id_presupuesto_ext = ANY($4::text[]) OR id::text = ANY($4::text[]))
                   AND activo = true
                 RETURNING id, id_presupuesto_ext, secuencia, estado, estado_logistico`,
                ['Pedido_Listo', 'Presupuesto/Orden', 'PENDIENTE_ASIGNAR', idsParaPedidoListo]
            );
            rowsPedidoListo = resListo.rows;
            rowsActualizados.push(...resListo.rows);
        } else if (nueva_secuencia !== 'Retira_Deposito' && nueva_secuencia !== 'Pedido_Listo') {
            const resOtros = await pool.query(
                `UPDATE public.presupuestos
                 SET secuencia = $1,
                     fecha_actualizacion = CURRENT_TIMESTAMP AT TIME ZONE 'America/Argentina/Buenos_Aires'
                 WHERE (id_presupuesto_ext = ANY($2::text[]) OR id::text = ANY($2::text[]))
                   AND activo = true
                 RETURNING id, id_presupuesto_ext, secuencia`,
                [nueva_secuencia, presupuestos_ids]
            );
            rowsActualizados.push(...resOtros.rows);
        }

        const result = {
            rowCount: rowsActualizados.length,
            rows: rowsActualizados
        };
        const secuenciaEfectivaGlobal = (nueva_secuencia === 'Pedido_Listo' && rowsRetiraDep.length > 0 && rowsPedidoListo.length === 0)
            ? 'Retira_Deposito'
            : nueva_secuencia;
        
        console.log(`✅ [SECUENCIA] Actualizados: ${result.rowCount} presupuestos (efectiva: ${secuenciaEfectivaGlobal})`);

        let empaquesRegistrados = [];
        let empaquesRevertidos = null;
        if (result.rowCount > 0) {
            const tieneEmpaquePayload = (empaque_bolsas_cantidad !== undefined && empaque_bolsas_cantidad !== null && empaque_bolsas_cantidad !== '') ||
                (Array.isArray(empaque_insumos) && empaque_insumos.length > 0);
            if (nueva_secuencia === 'Pedido_Listo' || (nueva_secuencia === 'Retira_Deposito' && tieneEmpaquePayload)) {
                empaquesRegistrados = await registrarEmpaquesYStockPedidoListo(result.rows, {
                    empaque_bolsas_cantidad,
                    empaque_modalidad_override,
                    empaque_insumo_id_override,
                    forzar_consumo_real,
                    empaque_insumos,
                    origen_cierre
                });
            } else if (['Armar_Pedido', 'Imprimir', 'Imprimir_Modificado'].includes(nueva_secuencia)) {
                empaquesRevertidos = await revertirEmpaquesAlReabrirPedido(result.rows);
            }
        }
        
        let nodosSyncResumen = null;
        if (result.rowCount > 0) {
            try {
                if (nueva_secuencia === 'Pedido_Listo' && rowsRetiraDep.length > 0) {
                    const syncParts = [];
                    if (rowsRetiraDep.length > 0) {
                        const idsRet = Array.from(new Set(rowsRetiraDep.map(r => String(r.id_presupuesto_ext || r.id))));
                        syncParts.push(await sincronizarCambioSecuenciaDesdeLamda(idsRet, 'Retira_Deposito'));
                    }
                    if (rowsPedidoListo.length > 0) {
                        const idsLst = Array.from(new Set(rowsPedidoListo.map(r => String(r.id_presupuesto_ext || r.id))));
                        syncParts.push(await sincronizarCambioSecuenciaDesdeLamda(idsLst, 'Pedido_Listo'));
                    }
                    nodosSyncResumen = {
                        pedidos_procesados: syncParts.reduce((a, b) => a + Number(b?.pedidos_procesados || 0), 0),
                        zebra_resultados: syncParts.flatMap(s => s?.zebra_resultados || []),
                        promovidos_logistica_local: syncParts.flatMap(s => s?.promovidos_logistica_local || [])
                    };
                } else {
                    const idsSinc = Array.from(new Set([
                        ...presupuestos_ids.map(x => String(x)),
                        ...result.rows.map(r => String(r.id_presupuesto_ext || r.id))
                    ]));
                    nodosSyncResumen = await sincronizarCambioSecuenciaDesdeLamda(idsSinc, nueva_secuencia);
                }
            } catch (errNodoSync) {
                console.warn('⚠️ [SECUENCIA] Advertencia sincronizando secuencia con Nodo Barrial:', errNodoSync.message);
            }
        }
        
        if ((nueva_secuencia === 'Retira_Deposito' || nueva_secuencia === 'Pedido_Listo') && result.rowCount > 0) {
            const tipoOperacion = secuenciaEfectivaGlobal === 'Retira_Deposito' ? 'RETIRA-DEPOSITO' : 'PEDIDO-LISTO';
            console.log(`✅ [${tipoOperacion}] Campos actualizados correctamente:`);
            result.rows.forEach(row => {
                console.log(`   - Presupuesto ${row.id_presupuesto_ext}:`);
                console.log(`     * secuencia: ${row.secuencia}`);
                console.log(`     * estado: ${row.estado}`);
                console.log(`     * estado_logistico: ${row.estado_logistico}`);
            });
        }
        
        if (result.rowCount === 0) {
            return res.status(404).json({
                success: false,
                error: 'No se encontraron presupuestos activos con los IDs proporcionados',
                timestamp: new Date().toISOString()
            });
        }
        
        res.json({
            success: true,
            actualizados: result.rowCount,
            nueva_secuencia: secuenciaEfectivaGlobal,
            secuencia_final: secuenciaEfectivaGlobal,
            nueva_secuencia_solicitada: nueva_secuencia,
            presupuestos: result.rows,
            empaques_registrados: empaquesRegistrados,
            empaques_revertidos: empaquesRevertidos,
            nodos_sync: nodosSyncResumen,
            message: `${result.rowCount} presupuesto(s) actualizado(s) a secuencia "${secuenciaEfectivaGlobal}"`,
            timestamp: new Date().toISOString()
        });
        
    } catch (error) {
        console.error('❌ [SECUENCIA] Error al actualizar secuencia:', error);
        res.status(500).json({
            success: false,
            error: 'Error interno del servidor',
            message: error.message,
            timestamp: new Date().toISOString()
        });
    }
};

module.exports = {
    obtenerPedidosPorCliente,
    obtenerPedidosArticulos,
    asignarFaltantes,
    actualizarPackMapping,
    actualizarSecuenciaPresupuestos
};
