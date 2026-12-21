/**
 * Controlador de facturas
 * Maneja las requests HTTP relacionadas con facturas
 */

const facturaService = require('../services/facturaService');
const presupuestoFacturaService = require('../services/presupuestoFacturaService');
const validadorAfipService = require('../services/validadorAfipService');
const { pool } = require('../config/database');
const { comaAPunto, puntoAComa } = require('../utils/decimales');
const {
    SQL_ES_SERVICIO_FINANCIACION,
    obtenerDatosTrazabilidadFinanciacion,
    generarTrazabilidadFinanciacionPdfBuffer
} = require('../services/trazabilidadFinanciacionPdfService');

console.log('🔍 [FACTURACION-CTRL] Cargando controlador de facturas...');

/**
 * Crear borrador de factura
 * POST /facturacion/facturas
 * Implementa idempotencia por presupuesto_id
 */
const crearFactura = async (req, res) => {
    console.log('📝 [FACTURACION-CTRL] POST /facturas - Crear borrador');
    console.log('📊 [FACTURACION-CTRL] Datos recibidos:');
    console.log(`   - presupuesto_id: ${req.body.presupuesto_id}`);
    console.log(`   - usar_facturador_nuevo: ${req.body.usar_facturador_nuevo}`);
    console.log(`   - fecha_presupuesto: ${req.body.fecha_presupuesto}`);
    console.log(`   - precio_modo: ${req.body.precio_modo}`);
    console.log(`   - items: ${req.body.items?.length || 0}`);

    try {
        if (req.body.es_nota_credito && req.body.factura_asociada_id) {
            console.log(`📝 [FACTURACION-CTRL] Autocompletando cliente y tipo_cbte desde factura original ${req.body.factura_asociada_id}`);
            const checkFacturaOriginal = `SELECT cliente_id, doc_tipo, doc_nro, condicion_iva_id, tipo_cbte, pto_vta, concepto, receptor_snapshot_json FROM factura_facturas WHERE id = $1`;
            const resultOriginal = await pool.query(checkFacturaOriginal, [req.body.factura_asociada_id]);

            if (resultOriginal.rows.length > 0) {
                const fOrig = resultOriginal.rows[0];
                req.body.cliente = {
                    cliente_id: fOrig.cliente_id,
                    doc_tipo: fOrig.doc_tipo,
                    doc_nro: fOrig.doc_nro,
                    condicion_iva_id: fOrig.condicion_iva_id
                };
                if (!req.body.receptor_snapshot_json && fOrig.receptor_snapshot_json) {
                    req.body.receptor_snapshot_json = fOrig.receptor_snapshot_json;
                }
                if (!req.body.pto_vta) req.body.pto_vta = fOrig.pto_vta || 32;
                if (!req.body.concepto) req.body.concepto = fOrig.concepto || 1;
                if (!req.body.tipo_cbte) {
                    const origTipo = parseInt(fOrig.tipo_cbte, 10);
                    req.body.tipo_cbte = origTipo === 1 ? 3 : (origTipo === 6 ? 8 : (origTipo === 11 ? 13 : 8));
                }
            }
        }

        const factura = await facturaService.crearBorrador(req.body);

        // Verificar si es respuesta de idempotencia
        if (factura._idempotente) {
            console.log('⚠️ [FACTURACION-CTRL] Idempotencia detectada - Factura ya existe');
            console.log(`   - factura_id: ${factura.id}`);
            console.log(`   - estado: ${factura.estado}`);

            // Remover flags internos antes de enviar respuesta
            const { _idempotente, _mensaje, ...facturaLimpia } = factura;

            return res.status(409).json({
                success: true,
                idempotente: true,
                message: _mensaje,
                data: {
                    id: facturaLimpia.id,
                    estado: facturaLimpia.estado,
                    presupuesto_id: facturaLimpia.presupuesto_id,
                    imp_total: facturaLimpia.imp_total,
                    created_at: facturaLimpia.created_at
                }
            });
        }

        // Factura nueva creada
        console.log('✅ [FACTURACION-CTRL] Borrador creado exitosamente');
        console.log(`   - factura_id: ${factura.id}`);
        console.log(`   - estado: ${factura.estado}`);
        console.log(`   - imp_total: ${factura.imp_total}`);

        res.status(201).json({
            success: true,
            message: 'Borrador de factura creado exitosamente',
            data: {
                id: factura.id,
                estado: factura.estado,
                tipo_cbte: factura.tipo_cbte,
                pto_vta: factura.pto_vta,
                presupuesto_id: factura.presupuesto_id,
                cliente_id: factura.cliente_id,
                imp_neto: factura.imp_neto,
                imp_iva: factura.imp_iva,
                imp_total: factura.imp_total,
                requiere_afip: factura.requiere_afip,
                serie_interna: factura.serie_interna,
                created_at: factura.created_at
            }
        });

    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error creando borrador:', error.message);
        console.error('❌ [FACTURACION-CTRL] Stack:', error.stack);

        res.status(400).json({
            success: false,
            error: 'Error creando borrador de factura',
            message: error.message,
            detalles: process.env.NODE_ENV === 'development' ? error.stack : undefined
        });
    }
};

/**
 * Actualizar borrador de factura
 * PUT /facturacion/facturas/:id
 */
const actualizarFactura = async (req, res) => {
    const { id } = req.params;
    console.log(`📝 [FACTURACION-CTRL] PUT /facturas/${id} - Actualizar borrador`);
    console.log('📊 [FACTURACION-CTRL] Datos recibidos:', req.body);

    try {
        // Verificar que la factura existe y está en BORRADOR
        const checkQuery = 'SELECT estado, es_venta_nodo_b2c, receptor_snapshot_json FROM factura_facturas WHERE id = $1';
        const checkResult = await pool.query(checkQuery, [parseInt(id)]);

        if (checkResult.rows.length === 0) {
            console.error('❌ [FACTURACION-CTRL] Factura no encontrada');
            return res.status(404).json({
                success: false,
                error: 'Factura no encontrada'
            });
        }

        const facturaActualRow = checkResult.rows[0];
        const estado = facturaActualRow.estado;
        if (estado !== 'BORRADOR' && estado !== 'RECHAZADA') {
            console.error(`❌ [FACTURACION-CTRL] Factura no es borrador ni rechazada (estado: ${estado})`);
            return res.status(400).json({
                success: false,
                error: 'Solo se pueden editar facturas en estado BORRADOR o RECHAZADA',
                estado_actual: estado
            });
        }

        console.log('✅ [FACTURACION-CTRL] Factura es BORRADOR o RECHAZADA, procediendo a actualizar');

        // Construir query de actualización dinámica
        const camposPermitidos = [
            'requiere_afip',
            'serie_interna',
            'doc_tipo',
            'doc_nro',
            'condicion_iva_id',
            'cliente_id',
            'fecha_emision',
            'concepto',
            'tipo_cbte',
            'factura_asociada_id',
            'stock_descontado'
        ];

        const updates = [];
        const valores = [];
        let paramIndex = 1;

        const bodyMut = { ...(req.body || {}) };
        if (bodyMut.receptor_snapshot_json && typeof bodyMut.receptor_snapshot_json === 'object') {
            const snapPrev = (facturaActualRow.receptor_snapshot_json && typeof facturaActualRow.receptor_snapshot_json === 'object')
                ? facturaActualRow.receptor_snapshot_json
                : {};
            const snapIn = bodyMut.receptor_snapshot_json;
            const snapMerged = {
                ...snapPrev,
                ...snapIn
            };
            if (facturaActualRow.es_venta_nodo_b2c && Object.prototype.hasOwnProperty.call(snapIn, 'dni')) {
                const digits = String(snapIn.dni || '').replace(/\D/g, '');
                if (digits.length === 11) {
                    snapMerged.dni = digits;
                    snapMerged.doc_tipo = 80;
                    snapMerged.doc_nro = digits;
                    bodyMut.doc_tipo = 80;
                    bodyMut.doc_nro = digits;
                } else if (digits.length >= 7 && digits.length <= 8 && !/^0+$/.test(digits)) {
                    snapMerged.dni = digits;
                    snapMerged.doc_tipo = 96;
                    snapMerged.doc_nro = digits;
                    bodyMut.doc_tipo = 96;
                    bodyMut.doc_nro = digits;
                } else {
                    snapMerged.dni = '';
                    snapMerged.doc_tipo = 99;
                    snapMerged.doc_nro = '0';
                    bodyMut.doc_tipo = 99;
                    bodyMut.doc_nro = '0';
                }
            }
            updates.push(`receptor_snapshot_json = $${paramIndex}::jsonb`);
            valores.push(JSON.stringify(snapMerged));
            paramIndex++;
        }

        // Agregar campos a actualizar
        for (const campo of camposPermitidos) {
            if (Object.prototype.hasOwnProperty.call(bodyMut, campo)) {
                updates.push(`${campo} = $${paramIndex}`);
                valores.push(bodyMut[campo]);
                paramIndex++;
                console.log(`   - Actualizando ${campo}: ${bodyMut[campo]}`);
            }
        }

        if (updates.length === 0) {
            console.warn('⚠️ [FACTURACION-CTRL] No hay campos para actualizar');
            return res.status(400).json({
                success: false,
                error: 'No se proporcionaron campos para actualizar'
            });
        }

        // Agregar updated_at
        updates.push(`updated_at = NOW()`);

        // Agregar ID al final
        valores.push(parseInt(id));

        // Ejecutar actualización
        const updateQuery = `
            UPDATE factura_facturas 
            SET ${updates.join(', ')}
            WHERE id = $${paramIndex}
            RETURNING *
        `;

        console.log('🔍 [FACTURACION-CTRL] Query:', updateQuery);
        console.log('🔍 [FACTURACION-CTRL] Valores:', valores);

        const resultado = await pool.query(updateQuery, valores);

        if (resultado.rows.length === 0) {
            console.error('❌ [FACTURACION-CTRL] No se pudo actualizar la factura');
            return res.status(500).json({
                success: false,
                error: 'Error actualizando factura'
            });
        }

        const facturaActualizada = resultado.rows[0];
        console.log('✅ [FACTURACION-CTRL] Factura actualizada exitosamente');
        console.log(`   - ID: ${facturaActualizada.id}`);
        console.log(`   - requiere_afip: ${facturaActualizada.requiere_afip}`);
        console.log(`   - doc_tipo: ${facturaActualizada.doc_tipo}`);
        console.log(`   - doc_nro: ${facturaActualizada.doc_nro}`);
        console.log(`   - condicion_iva_id: ${facturaActualizada.condicion_iva_id}`);

        res.status(200).json({
            success: true,
            message: 'Factura actualizada exitosamente',
            data: facturaActualizada
        });

    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error actualizando:', error.message);
        console.error('❌ [FACTURACION-CTRL] Stack:', error.stack);

        res.status(400).json({
            success: false,
            error: 'Error actualizando factura',
            message: error.message
        });
    }
};

/**
 * Emitir factura
 * POST /facturacion/facturas/:id/emitir
 */
const emitirFactura = async (req, res) => {
    const { id } = req.params;
    console.log(`📤 [FACTURACION-CTRL] POST /facturas/${id}/emitir - Emitir factura`);

    try {
        const factura = await facturaService.emitir(parseInt(id));

        console.log('✅ [FACTURACION-CTRL] Factura emitida - Estado:', factura.estado);

        res.status(200).json({
            success: true,
            message: 'Factura emitida exitosamente',
            data: factura
        });

    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error emitiendo:', error.message);

        res.status(400).json({
            success: false,
            error: 'Error emitiendo factura',
            message: error.message || 'Error al emitir factura',
            detalle: error.message
        });
    }
};

/**
 * Obtener factura por ID
 * GET /facturacion/facturas/:id
 */
const obtenerFactura = async (req, res) => {
    const { id } = req.params;
    console.log(`🔍 [FACTURACION-CTRL] GET /facturas/${id} - Obtener factura`);

    try {
        const factura = await facturaService.obtenerPorId(parseInt(id));

        console.log('✅ [FACTURACION-CTRL] Factura obtenida');

        res.status(200).json({
            success: true,
            data: factura
        });

    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error obteniendo factura:', error.message);

        res.status(404).json({
            success: false,
            error: 'Factura no encontrada',
            message: error.message
        });
    }
};

/**
 * Listar facturas con filtros
 * GET /facturacion/facturas
 */
const listarFacturas = async (req, res) => {
    console.log('🔍 [FACTURACION-CTRL] GET /facturas - Listar facturas');
    console.log('📊 [FACTURACION-CTRL] Query params:', req.query);

    try {
        const {
            presupuesto_id,
            fecha_desde,
            fecha_hasta,
            estado,
            tipo_cbte,
            cliente_id,
            cliente,
            tipo_circuito,
            nodo_origen,
            limit = 50,
            offset = 0
        } = req.query;

        // Construir query con filtros (retornando razon_social)
        let query = `
            SELECT 
                f.*,
                bc.id as bunker_cliente_id,
                CASE
                    WHEN f.es_venta_nodo_b2c = true THEN COALESCE(NULLIF(TRIM(f.receptor_snapshot_json->>'nombre'), ''), 'Consumidor Final')
                    ELSE COALESCE(NULLIF(TRIM(f.receptor_snapshot_json->>'razon_social'), ''), NULLIF(TRIM(f.receptor_snapshot_json->>'nombre'), ''), NULLIF(TRIM(bc.razon_social), ''), NULLIF(TRIM(bc.cliente_nombre), ''), NULLIF(TRIM(c.apellido), ''), NULLIF(TRIM(c.nombre), ''))
                END as razon_social,
                CASE
                    WHEN f.es_venta_nodo_b2c = true THEN NULLIF(TRIM(f.receptor_snapshot_json->>'dni'), '')
                    ELSE COALESCE(NULLIF(TRIM(f.receptor_snapshot_json->>'dni'), ''), NULLIF(TRIM(bc.dni), ''), NULLIF(NULLIF(TRIM(c.dni), '0'), ''))
                END as cliente_dni,
                CASE
                    WHEN f.es_venta_nodo_b2c = true THEN NULLIF(TRIM(f.receptor_snapshot_json->>'dni'), '')
                    ELSE COALESCE(NULLIF(TRIM(f.receptor_snapshot_json->>'cuit_cuil'), ''), NULLIF(TRIM(bc.cuit_cuil), ''), NULLIF(TRIM(c.cuit), ''), NULLIF(TRIM(bc.dni), ''), NULLIF(NULLIF(TRIM(c.dni), '0'), ''))
                END as cliente_cuit,
                CASE
                    WHEN f.es_venta_nodo_b2c = true THEN NULLIF(TRIM(f.receptor_snapshot_json->>'direccion'), '')
                    ELSE COALESCE(NULLIF(TRIM(f.receptor_snapshot_json->>'domicilio_fiscal'), ''), NULLIF(TRIM(f.receptor_snapshot_json->>'direccion'), ''), NULLIF(TRIM(bc.domicilio_fiscal), ''), NULLIF(TRIM(c.domicilio), ''))
                END as cliente_domicilio,
                COALESCE(NULLIF(TRIM(f.receptor_snapshot_json->>'provincia'), ''), NULLIF(TRIM(bc.provincia), ''), NULLIF(TRIM(c.provincia), '')) as cliente_provincia,
                CASE
                    WHEN f.es_venta_nodo_b2c = true THEN COALESCE(NULLIF(TRIM(f.receptor_snapshot_json->>'condicion_iva'), ''), 'Consumidor Final')
                    ELSE COALESCE(NULLIF(TRIM(f.receptor_snapshot_json->>'condicion_iva'), ''), NULLIF(TRIM(bc.condicion_iva), ''), NULLIF(TRIM(c.condicion_iva), ''))
                END as cliente_condicion_iva,
                CASE
                    WHEN f.es_venta_nodo_b2c = true THEN NULLIF(TRIM(f.receptor_snapshot_json->>'telefono'), '')
                    ELSE COALESCE(NULLIF(TRIM(bc.whatsapp_facturas), ''), NULLIF(TRIM(bc_madre.whatsapp_facturas), ''), c.celular, c.telefono)
                END as whatsapp_facturas,
                CASE
                    WHEN f.es_venta_nodo_b2c = true THEN NULLIF(TRIM(f.receptor_snapshot_json->>'email'), '')
                    ELSE COALESCE(NULLIF(TRIM(bc.email_facturas), ''), NULLIF(TRIM(bc_madre.email_facturas), ''))
                END as email_facturas,
                COALESCE(bc.canal_envio_preferido, 'whatsapp') as canal_envio_preferido,
                COALESCE(nm_b2c.nombre_marca, NULLIF(TRIM(f.emisor_nodo_snapshot_json->>'nombre_marca'), '')) as nodo_nombre_marca,
                COALESCE(nm_b2c.slug, NULLIF(TRIM(f.emisor_nodo_snapshot_json->>'slug'), '')) as nodo_slug,
                nm_b2c.gestor_telefono as nodo_gestor_telefono,
                nm_b2c.gestor_email as nodo_gestor_email,
                npv_b2c.total_base_lamda as nodo_total_base_lamda,
                npv_b2c.retencion_fiscal_margen as nodo_retencion_fiscal_margen,
                npv_b2c.ganancia_total_gestor as nodo_ganancia_total_gestor,
                npv_b2c.lote_canasto_id as nodo_lote_canasto_id,
                nle_b2c.codigo_canasto as nodo_codigo_canasto,
                COALESCE(nle_b2c.debito_cta_cte_registrado, false) as nodo_debito_cta_cte_registrado,
                COALESCE(nle_b2c.liquidacion_cerrada, false) as nodo_liquidacion_cerrada,
                COALESCE(can_stats.total_activos, 0)::int as nodo_canasto_total_pedidos,
                COALESCE(can_stats.entregados, 0)::int as nodo_canasto_pedidos_entregados,
                COALESCE(can_stats.pagos_ok, 0)::int as nodo_canasto_pedidos_pagos,
                (
                    nle_b2c.id IS NOT NULL
                    AND COALESCE(nle_b2c.liquidacion_cerrada, false) = false
                    AND COALESCE(can_stats.total_activos, 0) > 0
                    AND COALESCE(can_stats.entregados, 0) = COALESCE(can_stats.total_activos, 0)
                    AND COALESCE(can_stats.pagos_ok, 0) = COALESCE(can_stats.total_activos, 0)
                ) as nodo_canasto_listo_cerrar_liquidacion,
                ${SQL_ES_SERVICIO_FINANCIACION} as es_servicio_financiacion,
                COALESCE(
                    f.costo_estimado_total,
                    (
                        SELECT SUM(COALESCE(ffi.costo_total, 0))
                        FROM factura_factura_items ffi
                        WHERE ffi.factura_id = f.id
                    ),
                    0
                ) as costo_estimado
            FROM factura_facturas f
            LEFT JOIN clientes c ON f.cliente_id = c.cliente_id
            LEFT JOIN bunker_clientes bc ON 
                (CASE 
                    WHEN bc.lomas_soft_id ~ '^\\d+$' THEN bc.lomas_soft_id::integer 
                    ELSE NULL 
                END) = f.cliente_id
            LEFT JOIN LATERAL (
                SELECT nm.cliente_madre_bunker_id
                FROM public.nodos_maestro nm
                WHERE nm.bunker_cliente_id = bc.id
                  AND nm.usar_cuenta_madre_unificada = true
                  AND nm.cliente_madre_bunker_id IS NOT NULL
                ORDER BY nm.id ASC
                LIMIT 1
            ) nm_madre ON true
            LEFT JOIN public.bunker_clientes bc_madre ON bc_madre.id = nm_madre.cliente_madre_bunker_id
            LEFT JOIN public.nodos_maestro nm_b2c ON nm_b2c.id = f.nodo_id
            LEFT JOIN public.nodos_pedidos_vecinos npv_b2c ON npv_b2c.id = f.pedido_nodo_id
            LEFT JOIN public.nodos_lotes_estacion nle_b2c ON nle_b2c.id = npv_b2c.lote_canasto_id
            LEFT JOIN LATERAL (
                SELECT
                    COUNT(*)::int AS total_activos,
                    COUNT(*) FILTER (
                        WHERE COALESCE(p2.estado_operativo, '') IN ('ENTREGADO_VECINO', 'ENTREGADO_AL_VECINO', 'ENTREGADO_AL_GESTOR', 'ENTREGADO')
                           OR UPPER(COALESCE(p2.secuencia_operativa_lamda, '')) = 'ENTREGADO'
                           OR COALESCE(p2.hito_tracking_actual, 0) >= 6
                    )::int AS entregados,
                    COUNT(*) FILTER (
                        WHERE COALESCE(p2.impactado_cta_cte_pago, false) = true
                           OR COALESCE(p2.es_cortesia, false) = true
                           OR COALESCE(p2.estado_pago, '') IN ('CONCILIADO_BANCO_LAMDA', 'COBRADO_EFECTIVO_GESTOR', 'CORTESIA_BONIFICADA')
                    )::int AS pagos_ok
                FROM public.nodos_pedidos_vecinos p2
                WHERE p2.lote_canasto_id = nle_b2c.id
                  AND COALESCE(p2.estado_operativo, '') NOT IN ('ANULADO', 'DEVUELTO_SIN_ENTREGAR')
            ) can_stats ON (nle_b2c.id IS NOT NULL)
            WHERE 1=1
        `;
        const params = [];
        let paramIndex = 1;

        // --- FILTRO PROVISIONAL ESTRICTO PARA HOMOLOGACIÓN ---
        // Si no piden ver pruebas, ocultamos todo lo anterior al ID 90 (o el que consideremos "real")
        // Actualmente tenemos basura hasta el 90 aprox. 
        if (req.query.es_prueba !== 'true') {
            // "Ocultar pruebas": solo mostrar facturas con id > 100 
            // (Ajustar este número al momento de salir a PROD real, ej: id > 150)
            query += ` AND f.id > 100`;
        }

        // Filtro por tipo de circuito
        if (tipo_circuito) {
            if (tipo_circuito === 'oficial') {
                query += ` AND f.pto_vta != 90`;
            } else if (tipo_circuito === 'interno') {
                query += ` AND f.pto_vta = 90`;
            }
            console.log(`   - Filtro tipo_circuito: ${tipo_circuito}`);
        }

        // Filtro por presupuesto_id (para verificar si ya existe factura)
        if (presupuesto_id) {
            query += ` AND f.presupuesto_id = $${paramIndex}`;
            params.push(parseInt(presupuesto_id));
            paramIndex++;
            console.log(`   - Filtro presupuesto_id: ${presupuesto_id}`);
        }

        // Filtro por fecha desde
        if (fecha_desde) {
            query += ` AND f.fecha_emision >= $${paramIndex}`;
            params.push(fecha_desde);
            paramIndex++;
            console.log(`   - Filtro fecha_desde: ${fecha_desde}`);
        }

        // Filtro por fecha hasta
        if (fecha_hasta) {
            query += ` AND f.fecha_emision <= $${paramIndex}`;
            params.push(fecha_hasta);
            paramIndex++;
            console.log(`   - Filtro fecha_hasta: ${fecha_hasta}`);
        }

        // Filtro por estado
        if (estado) {
            query += ` AND f.estado = $${paramIndex}`;
            params.push(estado);
            paramIndex++;
            console.log(`   - Filtro estado: ${estado}`);
        }

        // Filtro por tipo de comprobante
        if (tipo_cbte) {
            query += ` AND f.tipo_cbte = $${paramIndex}`;
            params.push(parseInt(tipo_cbte));
            paramIndex++;
            console.log(`   - Filtro tipo_cbte: ${tipo_cbte}`);
        }

        // Filtro por ID de cliente
        if (cliente_id) {
            query += ` AND f.cliente_id = $${paramIndex}`;
            params.push(parseInt(cliente_id));
            paramIndex++;
            console.log(`   - Filtro cliente_id: ${cliente_id}`);
        }

        // Filtro por origen (Directa LAMDA vs Nodos B2C)
        if (nodo_origen) {
            const origNorm = String(nodo_origen).trim().toUpperCase();
            if (origNorm === 'DIRECTA') {
                query += ` AND COALESCE(f.es_venta_nodo_b2c, false) = false`;
            } else if (origNorm === 'SOLO_NODOS') {
                query += ` AND f.es_venta_nodo_b2c = true`;
            } else if (/^\d+$/.test(origNorm)) {
                query += ` AND f.es_venta_nodo_b2c = true AND f.nodo_id = $${paramIndex}`;
                params.push(parseInt(origNorm, 10));
                paramIndex++;
            }
            console.log(`   - Filtro nodo_origen: ${nodo_origen}`);
        }

        // Filtro por búsqueda de texto de cliente (Razón social, nombre, receptor B2C, CUIT/DNI)
        if (cliente) {
            query += ` AND (
                COALESCE(bc.razon_social, bc.cliente_nombre, c.apellido) ILIKE $${paramIndex}
                OR f.doc_nro::text ILIKE $${paramIndex}
                OR (f.es_venta_nodo_b2c = true AND (
                    COALESCE(f.receptor_snapshot_json->>'nombre', '') ILIKE $${paramIndex}
                    OR COALESCE(f.emisor_nodo_snapshot_json->>'nombre_marca', '') ILIKE $${paramIndex}
                ))
            )`;
            params.push(`%${cliente}%`);
            paramIndex++;
            console.log(`   - Filtro cliente search: ${cliente}`);
        }

        // Ordenar y limitar
        query += ` ORDER BY f.created_at DESC LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
        params.push(parseInt(limit), parseInt(offset));

        const resultado = await pool.query(query, params);

        console.log(`✅ [FACTURACION-CTRL] ${resultado.rows.length} facturas obtenidas`);

        res.status(200).json({
            success: true,
            data: resultado.rows,
            total: resultado.rows.length,
            limit: parseInt(limit),
            offset: parseInt(offset)
        });

    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error listando facturas:', error.message);

        res.status(500).json({
            success: false,
            error: 'Error listando facturas',
            message: error.message
        });
    }
};

/**
 * Generar PDF de factura
 * POST /facturacion/facturas/:id/pdf
 */
const generarPDF = async (req, res) => {
    const { id } = req.params;
    console.log(`📄 [FACTURACION-CTRL] POST /facturas/${id}/pdf - Generar PDF`);

    try {
        // Obtener datos completos de la factura
        const factura = await facturaService.obtenerPorId(parseInt(id));

        if (!factura) {
            console.error('❌ [FACTURACION-CTRL] Factura no encontrada');
            return res.status(404).json({
                success: false,
                error: 'Factura no encontrada'
            });
        }

        console.log('✅ [FACTURACION-CTRL] Factura obtenida para PDF');

        // Obtener items de la factura
        const itemsQuery = `
            SELECT 
                i.id, 
                i.factura_id, 
                i.qty, 
                i.p_unit, 
                i.alic_iva_id, 
                i.imp_neto, 
                i.imp_iva, 
                i.orden, 
                i.articulo_id,
                i.created_at,
                COALESCE(
                    a.nombre, 
                    (SELECT nombre FROM public.articulos WHERE codigo_barras = REPLACE(i.descripcion, 'Devolución: ', '') OR numero = REPLACE(i.descripcion, 'Devolución: ', '') LIMIT 1),
                    i.descripcion
                ) as descripcion
            FROM public.factura_factura_items i
            LEFT JOIN public.articulos a ON (a.codigo_barras = i.descripcion OR a.numero = i.descripcion)
            WHERE i.factura_id = $1
            ORDER BY i.id ASC
        `;
        const itemsResult = await pool.query(itemsQuery, [parseInt(id)]);
        const items = itemsResult.rows;

        console.log(`📄 [FACTURACION-CTRL] ${items.length} items obtenidos para PDF`);

        // Importar generador de PDF y helper Marca Blanca
        const { generarPDF: generarPDFServicio } = require('../pdf/generador');
        const { construirTextoDespachoMarcaBlanca } = require('../services/nodoB2cFacturaHelper');

        const formatoSolicitado = String(req.query?.formato || req.body?.formato || '').trim().toLowerCase();
        const inlineMode = String(req.query?.inline || '') === '1';

        // Generar PDF (Ticket 80mm por defecto para ventas B2C de Nodos)
        const pdfBuffer = await generarPDFServicio(factura, items, { formato: formatoSolicitado });

        // Configurar headers de respuesta
        const fechaArchivo = new Date().toISOString().split('T')[0].replace(/-/g, '');
        const numeroComprobante = factura.cbte_nro ?
            `${String(factura.pto_vta).padStart(4, '0')}-${String(factura.cbte_nro).padStart(8, '0')}` :
            `BORRADOR-${factura.serie_interna}-${factura.nro_interno}`;

        let nombreArchivo = `factura-${numeroComprobante}-${fechaArchivo}.pdf`;
        if (factura.es_venta_nodo_b2c && formatoSolicitado !== 'a4') {
            const metaMb = construirTextoDespachoMarcaBlanca(factura, { nroComp: numeroComprobante });
            nombreArchivo = metaMb.filename;
        }

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `${inlineMode ? 'inline' : 'attachment'}; filename="${nombreArchivo}"`);

        console.log(`✅ [FACTURACION-CTRL] PDF generado exitosamente: ${nombreArchivo}`);

        // Enviar PDF
        res.send(pdfBuffer);

    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error generando PDF:', error.message);
        console.error('❌ [FACTURACION-CTRL] Stack:', error.stack);

        res.status(500).json({
            success: false,
            error: 'Error generando PDF',
            message: error.message
        });
    }
};

/**
 * Previsualización fiscal solo lectura de un presupuesto (Única Fuente de Verdad).
 * GET /facturacion/presupuestos/:id/previsualizacion-fiscal
 */
const previsualizarFiscalPresupuesto = async (req, res) => {
    const { id } = req.params;
    try {
        const data = await presupuestoFacturaService.evaluarPrevisualizacionFiscalPresupuesto(parseInt(id, 10));
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        return res.status(200).json({
            success: true,
            data
        });
    } catch (error) {
        const status = error.statusCode || (String(error.message || '').includes('no encontrado') ? 404 : 400);
        console.error(`❌ [FACTURACION-CTRL] Error en previsualización fiscal de presupuesto ${id}:`, error.message);
        return res.status(status).json({
            success: false,
            error: 'Error en previsualización fiscal',
            message: error.message
        });
    }
};

/**
 * Facturar presupuesto (crear factura BORRADOR desde presupuesto)
 * POST /facturacion/presupuestos/:id/facturar
 */
const facturarPresupuesto = async (req, res) => {
    const { id } = req.params;
    console.log(`🔄 [FACTURACION-CTRL] POST /presupuestos/${id}/facturar - Facturar presupuesto`);

    try {
        // Crear factura desde presupuesto
        const resultado = await presupuestoFacturaService.facturarPresupuesto(parseInt(id));

        console.log('✅ [FACTURACION-CTRL] Factura creada desde presupuesto');
        console.log(`   - factura_id: ${resultado.facturaId}`);
        console.log(`   - items: ${resultado.itemsCount}`);
        console.log(`   - total: ${resultado.totales.imp_total}`);

        // Validar automáticamente
        console.log('🔍 [FACTURACION-CTRL] Validando factura automáticamente...');
        const validacion = await validadorAfipService.validarFacturaParaAfip(resultado.facturaId);

        res.status(201).json({
            success: true,
            message: 'Factura creada exitosamente desde presupuesto',
            data: {
                factura_id: resultado.facturaId,
                presupuesto_id: resultado.presupuestoId,
                totales: resultado.totales,
                items_count: resultado.itemsCount,
                validacion: {
                    ready_for_wsfe: validacion.readyForWSFE,
                    faltantes: validacion.faltantes,
                    advertencias: validacion.advertencias
                }
            }
        });

    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error facturando presupuesto:', error.message);
        console.error('❌ [FACTURACION-CTRL] Stack:', error.stack);

        // Verificar si es error de factura duplicada
        if (error.message.includes('Ya existe una factura')) {
            return res.status(409).json({
                success: false,
                error: 'Factura duplicada',
                message: error.message
            });
        }

        res.status(400).json({
            success: false,
            error: 'Error facturando presupuesto',
            message: error.message,
            detalles: process.env.NODE_ENV === 'development' ? error.stack : undefined
        });
    }
};

/**
 * Validar factura para AFIP (pre-WSFE)
 * GET /facturacion/facturas/:id/validar-afip
 */
const validarFacturaAfip = async (req, res) => {
    const { id } = req.params;
    console.log(`🔍 [FACTURACION-CTRL] GET /facturas/${id}/validar-afip - Validar para AFIP`);

    try {
        const validacion = await validadorAfipService.validarFacturaParaAfip(parseInt(id));

        console.log(`${validacion.readyForWSFE ? '✅' : '⚠️'} [FACTURACION-CTRL] Validación completada`);
        console.log(`   - ready_for_wsfe: ${validacion.readyForWSFE}`);
        console.log(`   - faltantes: ${validacion.faltantes.length}`);
        console.log(`   - advertencias: ${validacion.advertencias.length}`);

        res.status(200).json({
            success: true,
            data: validacion
        });

    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error validando factura:', error.message);

        res.status(400).json({
            success: false,
            error: 'Error validando factura',
            message: error.message
        });
    }
};

/**
 * Buscar devoluciones (Notas de Crédito) para conciliación
 * GET /facturacion/devoluciones
 */
const buscarDevoluciones = async (req, res) => {
    console.log('🔍 [FACTURACION-CTRL] GET /devoluciones - Buscar NC para conciliación');
    const { cliente, articulo, cantidad, fecha } = req.query;

    console.log('📊 [FACTURACION-CTRL] Parametros:', { cliente, articulo, cantidad, fecha });

    if (!cliente || !articulo) {
        return res.status(400).json({ error: 'Faltan parámetros: cliente y articulo son requeridos' });
    }

    try {
        // Query para buscar Notas de Crédito (tipo_cbte = 3, 8, 13, etc... o simplemente por string 'Nota de Crédito')
        // Asumiendo que tipo_cbte para NC A es 3, NC B es 8, NC C es 13.
        // O mejor, buscamos por items que coincidan con la descripción o código.

        // Estrategia: Buscar items de facturas que sean NC y contengan el articulo
        // Y que sean de ese cliente.
        // Fecha límite: 30 días hacia atrás desde la fecha provista.

        const fechaLimite = new Date(fecha);
        fechaLimite.setDate(fechaLimite.getDate() - 30);
        const fechaLimiteStr = fechaLimite.toISOString().split('T')[0];

        // 1. Buscamos Facturas NC del cliente en el rango de fecha
        // JOIN con items para buscar el articulo
        const query = `
            SELECT 
                f.id, f.fecha_emision, f.pto_vta, f.cbte_nro as numero_comprobante, f.imp_total, f.imp_neto,
                CASE 
                    WHEN f.tipo_cbte = 3 THEN 'Nota de Crédito A' 
                    WHEN f.tipo_cbte = 8 THEN 'Nota de Crédito B' 
                    WHEN f.tipo_cbte = 13 THEN 'Nota de Crédito C'
                    ELSE 'Nota de Crédito'
                END as tipo_comprobante,
                i.descripcion as item_descripcion, i.qty as item_cantidad
            FROM factura_facturas f
            JOIN factura_factura_items i ON f.id = i.factura_id
            WHERE 
                f.cliente_id = $1
                AND f.fecha_emision >= $2
                AND f.tipo_cbte IN (3, 8, 13) -- Códigos AFIP para N/C
                AND f.estado IN ('APROBADA', 'APROBADA_LOCAL')
                AND (i.descripcion ILIKE $3 OR i.descripcion ILIKE $4) -- Buscar por código o descripción parcial
            ORDER BY f.fecha_emision DESC
        `;

        // Parametro de busqueda flexible para el articulo
        const searchPattern = `%${articulo}%`;

        const result = await pool.query(query, [cliente, fechaLimiteStr, articulo, searchPattern]);

        console.log(`✅ [FACTURACION-CTRL] Encontradas ${result.rows.length} coincidencias`);

        res.json(result.rows);

    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error buscando devoluciones:', error.message);
        res.status(500).json({ error: 'Error interno buscando devoluciones' });
    }
};

console.log('✅ [FACTURACION-CTRL] Controlador de facturas cargado');

/**
 * Sincronizar comprobante (borrador) con su presupuesto actualizado
 * POST /facturacion/presupuestos/:id/sincronizar
 */
const sincronizarBorrador = async (req, res) => {
    const { id } = req.params;
    console.log(`🔄 [FACTURACION-CTRL] POST /presupuestos/${id}/sincronizar - Sincronizar borrador`);

    try {
        const result = await presupuestoFacturaService.sincronizarBorrador(id);

        res.status(200).json({
            success: true,
            message: 'Borrador de factura sincronizado exitosamente con el presupuesto',
            data: result
        });

    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error sincronizando borrador desde presupuesto:', error.message);
        console.error('❌ [FACTURACION-CTRL] Stack:', error.stack);

        res.status(400).json({
            success: false,
            error: 'Error sincronizando factura borrador',
            message: error.message
        });
    }
};

/**
 * Eliminar factura en estado BORRADOR
 * DELETE /facturacion/facturas/:id
 */
const eliminarBorrador = async (req, res) => {
    const { id } = req.params;
    console.log(`🗑️ [FACTURACION-CTRL] DELETE /facturas/${id} - Eliminar borrador`);

    try {
        // Verificar que la factura existe y está en BORRADOR (y que NO tenga CAE)
        const checkQuery = 'SELECT estado, cae FROM factura_facturas WHERE id = $1';
        const checkResult = await pool.query(checkQuery, [parseInt(id)]);

        if (checkResult.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Factura no encontrada' });
        }

        const f = checkResult.rows[0];
        if (f.cae) {
            return res.status(400).json({ success: false, error: 'Rechazado: La factura ya posee CAE y valor fiscal.' });
        }
        const estadosPermitidos = ['BORRADOR', 'RECHAZADA', 'ANULADA', 'APROBADA_LOCAL'];
        if (!estadosPermitidos.includes(f.estado)) {
            return res.status(400).json({ success: false, error: 'Solo se pueden eliminar facturas en estado BORRADOR, RECHAZADA, ANULADA o comprobantes locales.' });
        }

        // Obtener el presupuesto_id antes de eliminar para restaurar su estado
        const getPresupuestoIdQuery = 'SELECT presupuesto_id FROM factura_facturas WHERE id = $1';
        const getPresupuestoIdResult = await pool.query(getPresupuestoIdQuery, [parseInt(id)]);
        const presupuestoId = getPresupuestoIdResult.rows[0]?.presupuesto_id;

        // Eliminar items primero por foreign key
        await pool.query('DELETE FROM factura_factura_items WHERE factura_id = $1', [parseInt(id)]);
        // Desvincular pedido de nodo si existiera referencia directa
        await pool.query('UPDATE public.nodos_pedidos_vecinos SET factura_id = NULL WHERE factura_id = $1', [parseInt(id)]);
        // Eliminar factura
        await pool.query('DELETE FROM factura_facturas WHERE id = $1', [parseInt(id)]);

        // Si la factura estaba vinculada a un presupuesto, limpiar vinculación y restaurar estado (preservando Orden de Retiro)
        if (presupuestoId) {
            const restRes = await pool.query(
                `UPDATE public.presupuestos
                 SET factura_id = NULL,
                     estado = CASE
                         WHEN tipo_comprobante = 'Orden de Retiro' THEN 'Orden de Retiro'
                         ELSE 'Presupuesto/Orden'
                     END
                 WHERE id = $1
                 RETURNING estado`,
                [presupuestoId]
            );
            const estadoRestaurado = restRes.rows[0]?.estado || 'Presupuesto/Orden';
            console.log(`🔗 [FACTURACION-CTRL] Presupuesto ${presupuestoId} desvinculado y restaurado a '${estadoRestaurado}'`);
        }

        // Si fue una NC generada desde Mantenimiento, limpiar el movimiento y reabrir el movimiento origen
        try {
            const resMovNC = await pool.query(
                `SELECT id, observaciones FROM public.mantenimiento_movimientos WHERE observaciones LIKE '%[NC Generada ID: ' || $1 || ']%'`,
                [parseInt(id)]
            );
            for (const r of resMovNC.rows) {
                const match = r.observaciones?.match(/\[MovID:\s*(\d+)\]/);
                if (match) {
                    const sourceMovId = parseInt(match[1]);
                    await pool.query(
                        `UPDATE public.mantenimiento_movimientos SET estado = 'PENDIENTE' WHERE id = $1 AND estado = 'FINALIZADO'`,
                        [sourceMovId]
                    );
                    console.log(`🔄 [FACTURACION-CTRL] Movimiento origen #${sourceMovId} restaurado a PENDIENTE.`);
                }
            }
            await pool.query(
                `DELETE FROM public.mantenimiento_movimientos WHERE observaciones LIKE '%[NC Generada ID: ' || $1 || ']%'`,
                [parseInt(id)]
            );
        } catch (mErr) {
            console.warn('⚠️ [FACTURACION-CTRL] Advertencia al sincronizar eliminación con Mantenimiento:', mErr.message);
        }

        console.log(`✅ [FACTURACION-CTRL] Borrador #${id} eliminado exitosamente`);
        res.status(200).json({ success: true, message: 'Borrador eliminado exitosamente' });

    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error eliminando borrador:', error.message);
        res.status(500).json({ success: false, error: 'Error interno eliminando borrador' });
    }
};

/**
 * Cambiar circuito de borrador entre Oficial (ARCA) e Interno (Presupuesto Aprobado)
 * POST /facturacion/facturas/:id/cambiar-circuito
 */
const cambiarCircuito = async (req, res) => {
    const { id } = req.params;
    const { nuevo_circuito } = req.body; // 'interno' | 'oficial'

    console.log(`🔄 [FACTURACION-CTRL] POST /facturas/${id}/cambiar-circuito -> ${nuevo_circuito}`);

    try {
        if (!nuevo_circuito || !['interno', 'oficial'].includes(nuevo_circuito.toLowerCase())) {
            return res.status(400).json({ success: false, error: "Parámetro 'nuevo_circuito' inválido. Debe ser 'interno' u 'oficial'." });
        }

        const checkQuery = 'SELECT id, estado, cae, pto_vta, requiere_afip, es_venta_nodo_b2c, tipo_cbte, condicion_iva_id FROM factura_facturas WHERE id = $1';
        const checkResult = await pool.query(checkQuery, [parseInt(id)]);

        if (checkResult.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Factura no encontrada' });
        }

        const f = checkResult.rows[0];
        if (f.cae) {
            return res.status(400).json({ success: false, error: 'Rechazado: La factura ya posee CAE y valor fiscal. No puede cambiarse de circuito.' });
        }

        if (f.estado !== 'BORRADOR') {
            return res.status(400).json({ success: false, error: `Solo se pueden reasignar facturas en estado BORRADOR (estado actual: ${f.estado}).` });
        }

        const { PTO_VTA } = require('../config/afip');
        const esInterno = nuevo_circuito.toLowerCase() === 'interno';
        const nuevoPtoVta = esInterno ? 90 : (PTO_VTA || 32);
        const nuevoRequiereAfip = !esInterno;

        if (f.es_venta_nodo_b2c) {
            await pool.query(
                `UPDATE factura_facturas 
                 SET pto_vta = $1, requiere_afip = $2, tipo_cbte = 6, condicion_iva_id = 5, updated_at = NOW() 
                 WHERE id = $3`,
                [nuevoPtoVta, nuevoRequiereAfip, parseInt(id)]
            );
        } else {
            await pool.query(
                `UPDATE factura_facturas 
                 SET pto_vta = $1, requiere_afip = $2, updated_at = NOW() 
                 WHERE id = $3`,
                [nuevoPtoVta, nuevoRequiereAfip, parseInt(id)]
            );
        }

        console.log(`✅ [FACTURACION-CTRL] Factura #${id} movida a circuito ${nuevo_circuito} (Pto Vta ${nuevoPtoVta}, Requiere AFIP: ${nuevoRequiereAfip})`);

        res.status(200).json({
            success: true,
            message: `Borrador #${id} movido exitosamente al circuito ${esInterno ? 'Interno (Presupuesto Aprobado)' : 'Oficial (ARCA)'}.`,
            data: {
                id: parseInt(id),
                pto_vta: nuevoPtoVta,
                requiere_afip: nuevoRequiereAfip,
                circuito: nuevo_circuito
            }
        });

    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error al cambiar circuito de factura:', error.message);
        res.status(500).json({ success: false, error: 'Error interno al cambiar circuito de factura: ' + error.message });
    }
};

/**
 * Anular factura (genera y emite Nota de Crédito espejo)
 * POST /facturacion/facturas/:id/anular
 */
const anularFactura = async (req, res) => {
    const { id } = req.params;
    const usuario = req.body.usuario || 'Sistema';
    const moverStock = req.body.mover_stock !== false; // Default true, salvo que explícitamente se pase false

    console.log(`🚫 [FACTURACION-CTRL] POST /facturas/${id}/anular - Anular factura (Mover stock: ${moverStock})`);

    try {
        // 1. Crear borrador de Nota de Crédito espejo
        const ncId = await facturaService.anular(parseInt(id), usuario, moverStock);
        console.log(`✅ [FACTURACION-CTRL] Borrador de NC creado ID: ${ncId}. Procediendo a emitir...`);

        // 2. Emitir la Nota de Crédito
        const ncEmitida = await facturaService.emitir(ncId);
        console.log(`✅ [FACTURACION-CTRL] Nota de Crédito emitida ID: ${ncId}. Estado: ${ncEmitida.estado}`);

        res.status(200).json({
            success: true,
            message: 'Comprobante anulado exitosamente',
            data: ncEmitida
        });

    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error en anularFactura:', error.message);
        res.status(400).json({
            success: false,
            error: 'Error anulando factura',
            message: error.message
        });
    }
};

/**
 * Facturar presupuesto local (nace emitido localmente con Puesto 90 y sin AFIP)
 * POST /facturacion/presupuestos/:id/facturar-local
 */
const facturarPresupuestoLocal = async (req, res) => {
    const { id } = req.params;
    console.log(`🔄 [FACTURACION-CTRL] POST /presupuestos/${id}/facturar-local - Crear borrador local (Puesto 90)`);

    try {
        // 1. Crear borrador de factura con pto_vta: 90 y requiere_afip: false
        const resultado = await presupuestoFacturaService.facturarPresupuesto(parseInt(id), 90, false);
        console.log(`✅ [FACTURACION-CTRL] Factura local borrador creada con ID: ${resultado.facturaId}`);

        res.status(201).json({
            success: true,
            message: 'Borrador de presupuesto aprobado interno creado exitosamente',
            data: {
                factura_id: resultado.facturaId,
                presupuesto_id: resultado.presupuestoId,
                totales: resultado.totales,
                items_count: resultado.itemsCount
            }
        });

    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error facturando presupuesto local:', error.message);
        console.error('❌ [FACTURACION-CTRL] Stack:', error.stack);

        if (error.message.includes('Ya existe una factura')) {
            return res.status(409).json({
                success: false,
                error: 'Factura duplicada',
                message: error.message
            });
        }

        res.status(400).json({
            success: false,
            error: 'Error facturando presupuesto local',
            message: error.message
        });
    }
};

/**
 * Obtener factura heredada (Lomasoft) mapeada desde presupuesto
 * GET /facturacion/facturas/heredadas/:presupuestoId
 */
const obtenerFacturaHeredada = async (req, res) => {
    const { presupuestoId } = req.params;
    console.log(`🔍 [FACTURACION-CTRL] GET /facturas/heredadas/${presupuestoId} - Obtener factura heredada`);

    try {
        const pId = parseInt(presupuestoId);
        
        // 1. Obtener cabecera de presupuesto y datos del cliente
        const queryHeader = `
            SELECT 
                p.id, p.fecha, p.id_cliente, p.nota, p.descuento,
                bc.razon_social, bc.cuit_cuil, bc.codigo_bunker_cliente, bc.condicion_iva, bc.domicilio_fiscal, bc.provincia
            FROM public.presupuestos p
            LEFT JOIN public.bunker_clientes bc ON CAST(bc.lomas_soft_id AS INTEGER) = CAST(p.id_cliente AS INTEGER)
            WHERE p.id = $1
        `;
        const resHeader = await pool.query(queryHeader, [pId]);
        if (resHeader.rows.length === 0) {
            throw new Error(`Presupuesto heredado ID ${pId} no encontrado`);
        }
        const budget = resHeader.rows[0];

        // 2. Obtener items (Micro-Etapa 1: Lectura Dual codigo_barras OR numero SKU + bunker_articulos + ingredientes)
        const queryItems = `
            SELECT 
                d.id,
                COALESCE(
                    NULLIF(TRIM(art.codigo_barras), ''),
                    NULLIF(TRIM(ba.codigo_barras::text), ''),
                    d.articulo
                ) as codigo_barras,
                COALESCE(
                    ba.articulo_id::text,
                    art.numero::text,
                    CASE WHEN ing.id IS NOT NULL THEN ing.id::text ELSE NULL END,
                    d.articulo
                ) as articulo_numero,
                d.cantidad as qty,
                d.valor1 as imp_neto,
                d.precio1 as imp_total,
                d.iva1 as imp_iva,
                d.camp2 as tasa_iva,
                COALESCE(
                    NULLIF(TRIM(ba.descripcion_generada), ''),
                    NULLIF(TRIM(ba.descripcion), ''),
                    NULLIF(TRIM(art.nombre), ''),
                    NULLIF(TRIM(ing.nombre), ''),
                    'Artículo ' || d.articulo
                ) as descripcion
            FROM public.presupuestos_detalles d
            LEFT JOIN LATERAL (
                SELECT a_inner.numero, a_inner.codigo_barras, a_inner.nombre
                FROM public.articulos a_inner
                WHERE a_inner.codigo_barras = d.articulo OR a_inner.numero = d.articulo
                ORDER BY (a_inner.codigo_barras = d.articulo) DESC
                LIMIT 1
            ) art ON true
            LEFT JOIN LATERAL (
                SELECT ba_inner.articulo_id, ba_inner.codigo_barras, ba_inner.descripcion_generada, ba_inner.descripcion
                FROM public.bunker_articulos ba_inner
                WHERE ba_inner.articulo_id::text = d.articulo
                   OR ba_inner.codigo_barras::text = d.articulo
                   OR (art.numero IS NOT NULL AND ba_inner.articulo_id::text = art.numero)
                ORDER BY
                   (ba_inner.articulo_id::text = d.articulo) DESC,
                   (ba_inner.codigo_barras::text = d.articulo) DESC
                LIMIT 1
            ) ba ON true
            LEFT JOIN LATERAL (
                SELECT ing_inner.id, ing_inner.codigo, ing_inner.nombre
                FROM public.ingredientes ing_inner
                WHERE art.numero IS NULL
                  AND ba.articulo_id IS NULL
                  AND (ing_inner.id::text = d.articulo OR ing_inner.codigo::text = d.articulo)
                ORDER BY (ing_inner.id::text = d.articulo) DESC
                LIMIT 1
            ) ing ON true
            WHERE d.id_presupuesto = $1
            ORDER BY d.id ASC
        `;
        const resItems = await pool.query(queryItems, [pId]);
        const items = resItems.rows;

        // Calcular totales de la factura
        let impNeto = 0;
        let impIva = 0;
        let impTotal = 0;
        
        items.forEach(item => {
            impNeto += parseFloat(item.imp_neto) || 0;
            impIva += parseFloat(item.imp_iva) || 0;
            impTotal += parseFloat(item.imp_total) || 0;
            const quantity = parseFloat(item.qty) || 1;
            item.p_unit = (parseFloat(item.imp_neto) || 0) / quantity;

            // Determinar alic_iva_id basándose en tasa_iva
            const tasa = parseFloat(item.tasa_iva) || 0.21;
            if (tasa === 0.21) {
                item.alic_iva_id = 5; // 21%
            } else if (tasa === 0.105) {
                item.alic_iva_id = 4; // 10.5%
            } else if (tasa === 0) {
                item.alic_iva_id = 3; // 0%
            } else {
                item.alic_iva_id = 5; // default 21%
            }
        });

        const rawDesc = parseFloat(budget.descuento) || 0;
        const descuentoPorcentaje = rawDesc > 1 ? rawDesc / 100 : rawDesc;

        // 3. Estructurar el objeto factura mock
        const factura = {
            id: budget.id,
            pto_vta: budget.nota && budget.nota.includes('-0007-') ? 7 : (budget.nota && budget.nota.includes('-0002-') ? 2 : 2), 
            tipo_cbte: budget.nota && budget.nota.toUpperCase().includes('FAC A-') ? 1 : 11, 
            nro_interno: budget.id,
            cbte_nro: budget.id,
            fecha_emision: budget.fecha,
            razon_social: budget.razon_social || 'Cliente Histórico Lomasoft',
            cliente_cuit: budget.cuit_cuil || 'N/D',
            cliente_domicilio: budget.domicilio_fiscal || 'Sin Dirección',
            cliente_provincia: budget.provincia || 'Provincia',
            cliente_condicion_iva: budget.condicion_iva || 'Consumidor Final',
            fecha: budget.fecha,
            creado_en: budget.fecha,
            nro_cbte: budget.id,
            estado: 'APROBADA_LOCAL', 
            observaciones: 'Comprobante histórico migrado de Lomasoft',
            descuento: descuentoPorcentaje,
            imp_neto: impNeto * (1 - descuentoPorcentaje),
            imp_iva: impIva * (1 - descuentoPorcentaje),
            imp_total: impTotal * (1 - descuentoPorcentaje),
            cae: null,
            cae_vto: null,
            items: items,
            es_heredada: true 
        };

        res.status(200).json({
            success: true,
            data: factura
        });

    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error obteniendo factura heredada:', error.message);
        res.status(404).json({
            success: false,
            error: 'Factura heredada no encontrada',
            message: error.message
        });
    }
};

/**
 * Generar PDF para una factura heredada (Lomasoft)
 * POST /facturacion/facturas/heredadas/:presupuestoId/pdf
 */
const generarPDFHeredada = async (req, res) => {
    const { presupuestoId } = req.params;
    const { numero_factura } = req.query;
    console.log(`📄 [FACTURACION-CTRL] POST /facturas/heredadas/${presupuestoId}/pdf - Generar PDF Heredado`);

    try {
        const pId = parseInt(presupuestoId);
        
        // 1. Obtener cabecera de presupuesto y datos del cliente
        const queryHeader = `
            SELECT 
                p.id, p.fecha, p.id_cliente, p.nota, p.descuento,
                bc.razon_social, bc.cuit_cuil, bc.codigo_bunker_cliente, bc.condicion_iva, bc.domicilio_fiscal, bc.provincia
            FROM public.presupuestos p
            LEFT JOIN public.bunker_clientes bc ON CAST(bc.lomas_soft_id AS INTEGER) = CAST(p.id_cliente AS INTEGER)
            WHERE p.id = $1
        `;
        const resHeader = await pool.query(queryHeader, [pId]);
        if (resHeader.rows.length === 0) {
            throw new Error(`Presupuesto heredado ID ${pId} no encontrado`);
        }
        const budget = resHeader.rows[0];

        // 2. Obtener items (Micro-Etapa 1: Lectura Dual codigo_barras OR numero SKU + bunker_articulos + ingredientes)
        const queryItems = `
            SELECT 
                COALESCE(
                    NULLIF(TRIM(art.codigo_barras), ''),
                    NULLIF(TRIM(ba.codigo_barras::text), ''),
                    d.articulo
                ) as codigo_barras,
                COALESCE(
                    ba.articulo_id::text,
                    art.numero::text,
                    CASE WHEN ing.id IS NOT NULL THEN ing.id::text ELSE NULL END,
                    d.articulo
                ) as articulo_numero,
                d.cantidad,
                d.valor1 as precio_neto,
                d.precio1 as precio_total,
                d.iva1 as monto_iva,
                COALESCE(
                    NULLIF(TRIM(ba.descripcion_generada), ''),
                    NULLIF(TRIM(ba.descripcion), ''),
                    NULLIF(TRIM(art.nombre), ''),
                    NULLIF(TRIM(ing.nombre), ''),
                    'Artículo ' || d.articulo
                ) as articulo_nombre
            FROM public.presupuestos_detalles d
            LEFT JOIN LATERAL (
                SELECT a_inner.numero, a_inner.codigo_barras, a_inner.nombre
                FROM public.articulos a_inner
                WHERE a_inner.codigo_barras = d.articulo OR a_inner.numero = d.articulo
                ORDER BY (a_inner.codigo_barras = d.articulo) DESC
                LIMIT 1
            ) art ON true
            LEFT JOIN LATERAL (
                SELECT ba_inner.articulo_id, ba_inner.codigo_barras, ba_inner.descripcion_generada, ba_inner.descripcion
                FROM public.bunker_articulos ba_inner
                WHERE ba_inner.articulo_id::text = d.articulo
                   OR ba_inner.codigo_barras::text = d.articulo
                   OR (art.numero IS NOT NULL AND ba_inner.articulo_id::text = art.numero)
                ORDER BY
                   (ba_inner.articulo_id::text = d.articulo) DESC,
                   (ba_inner.codigo_barras::text = d.articulo) DESC
                LIMIT 1
            ) ba ON true
            LEFT JOIN LATERAL (
                SELECT ing_inner.id, ing_inner.codigo, ing_inner.nombre
                FROM public.ingredientes ing_inner
                WHERE art.numero IS NULL
                  AND ba.articulo_id IS NULL
                  AND (ing_inner.id::text = d.articulo OR ing_inner.codigo::text = d.articulo)
                ORDER BY (ing_inner.id::text = d.articulo) DESC
                LIMIT 1
            ) ing ON true
            WHERE d.id_presupuesto = $1
            ORDER BY d.id ASC
        `;
        const resItems = await pool.query(queryItems, [pId]);
        const items = resItems.rows;

        // 3. Generar PDF
        const PDFDocument = require('pdfkit');
        const fs = require('fs');
        const path = require('path');

        const doc = new PDFDocument({
            size: 'A4',
            margins: { top: 40, bottom: 40, left: 40, right: 40 },
            info: {
                Title: `Factura Heredada - ${numero_factura || budget.id}`,
                Author: 'pdfkit'
            }
        });

        const chunks = [];
        doc.on('data', chunk => chunks.push(chunk));
        
        const pdfBuffer = await new Promise((resolve, reject) => {
            doc.on('end', () => resolve(Buffer.concat(chunks)));
            doc.on('error', err => reject(err));

            const pageWidth = doc.page.width;
            const leftColumn = 40;
            const contentWidth = pageWidth - 80;

            const logoPath = path.join(__dirname, '..', 'img', 'logo_LAMDA_grande.png');
            let hasLogo = false;
            if (fs.existsSync(logoPath)) {
                doc.image(logoPath, leftColumn, 40, { width: 90 });
                hasLogo = true;
            } else {
                const logoPathAlt = path.join(__dirname, '..', '..', 'app-etiquetas', 'img', 'isotipo_L_LAMDA.png');
                if (fs.existsSync(logoPathAlt)) {
                    doc.image(logoPathAlt, leftColumn, 40, { width: 44 });
                    hasLogo = true;
                }
            }

            let companyY = 40 + (hasLogo ? 38 : 0);
            doc.fontSize(8).font('Helvetica').fillColor('#1e293b');
            doc.text('Dirección: Av. 19 Nº 406', leftColumn, companyY);
            doc.text('Condición frente al IVA: Responsable Inscripto', leftColumn, companyY + 9);
            doc.text('Tel / WA: 221-6615746', leftColumn, companyY + 18);
            doc.text('CUIT: 23-24892174-9', leftColumn, companyY + 27);

            const ptoVta = (numero_factura || '').includes('-0002-') ? 2 : ((numero_factura || '').includes('-0007-') ? 7 : 1);
            const esTipoE = (numero_factura || '').toUpperCase().includes('FAC E-') || (numero_factura || '').toUpperCase().includes('NC E-') || (numero_factura || '').toUpperCase().includes('ND E-');
            const noDiscriminaIva = (ptoVta === 2 || esTipoE) && ptoVta !== 1;

            const numStr = String(numero_factura || budget.id || '').toUpperCase();
            let letra = 'X';
            let codigoCbteText = 'DOC. DE CONTROL';

            if (numStr.includes('-0007-')) {
                if (numStr.includes('A-')) {
                    letra = 'A';
                    codigoCbteText = numStr.includes('NC') ? 'COD. 003' : (numStr.includes('ND') ? 'COD. 002' : 'COD. 001');
                } else if (numStr.includes('B-')) {
                    letra = 'B';
                    codigoCbteText = numStr.includes('NC') ? 'COD. 008' : (numStr.includes('ND') ? 'COD. 007' : 'COD. 006');
                }
            }
            
            const boxColor = ['A', 'B'].includes(letra) ? '#8e4785' : '#475569';

            const boxWidth = 32;
            const boxHeight = 32;
            const boxX = (pageWidth / 2) - (boxWidth / 2);
            const boxY = 40;
            doc.save();
            doc.rect(boxX, boxY, boxWidth, boxHeight).fillColor(boxColor).fill();
            doc.fontSize(18).font('Helvetica-Bold').fillColor('#ffffff').text(letra, boxX, boxY + 6, { width: boxWidth, align: 'center' });
            doc.restore();
            doc.fontSize(5.5).font('Helvetica-Bold').fillColor(boxColor).text(codigoCbteText, (pageWidth / 2) - 30, boxY + boxHeight + 4, { width: 60, align: 'center' });

            doc.moveTo(pageWidth / 2, boxY + boxHeight + 16)
               .lineTo(pageWidth / 2, 40 + 82)
               .strokeColor('#e2e8f0')
               .lineWidth(1)
               .stroke();

            let rightY = 40;
            doc.fontSize(11).font('Helvetica-Bold').fillColor('#1e293b').text('FACTURA HISTÓRICA', (pageWidth / 2) + 35, rightY);
            doc.fontSize(9).font('Helvetica-Bold').fillColor('#475569').text(`Nro: ${numero_factura || 'Sin Número'}`, (pageWidth / 2) + 35, rightY + 14);
            
            const fechaFmt = new Date(budget.fecha).toLocaleDateString('es-AR', {
                day: '2-digit',
                month: '2-digit',
                year: 'numeric'
            });
            doc.fontSize(8).font('Helvetica').fillColor('#64748b').text(`Fecha: ${fechaFmt}`, (pageWidth / 2) + 35, rightY + 26);
            doc.text(`Sistema de Origen: Lomasoft`, (pageWidth / 2) + 35, rightY + 35);
            doc.text(`Estado: Migrado / Histórico`, (pageWidth / 2) + 35, rightY + 44);

            let lineY = Math.max(companyY + 38, rightY + 56);
            doc.moveTo(leftColumn, lineY)
               .lineTo(pageWidth - leftColumn, lineY)
               .strokeColor('#475569')
               .lineWidth(1.5)
               .stroke();

            let clientY = lineY + 12;
            doc.save();
            doc.rect(leftColumn, clientY, contentWidth, 54).fillColor('#f8fafc').fill();
            doc.rect(leftColumn, clientY, contentWidth, 54).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
            doc.restore();

            doc.fontSize(7).font('Helvetica-Bold').fillColor('#64748b').text('DATOS DEL CLIENTE', leftColumn + 8, clientY + 6);
            doc.fontSize(10).font('Helvetica-Bold').fillColor('#1e293b').text(budget.razon_social || 'Cliente de Lomasoft', leftColumn + 8, clientY + 16);
            doc.fontSize(8).font('Helvetica').fillColor('#475569').text(`Código Búnker: ${budget.codigo_bunker_cliente || 'N/D'} (Lomasoft ID: ${budget.id_cliente})`, leftColumn + 8, clientY + 28);
            const cuitStr = budget.cuit_cuil ? `CUIT: ${budget.cuit_cuil}` : 'CUIT: N/D';
            doc.text(cuitStr, leftColumn + 8, clientY + 38);

            let tableTop = clientY + 70;
            doc.fontSize(9).font('Helvetica-Bold').fillColor('#1e293b').text('Detalle de Artículos Facturados', leftColumn, tableTop);
            
            let gridTop = tableTop + 14;
            doc.save();
            doc.rect(leftColumn, gridTop, contentWidth, 18).fillColor('#475569').fill();
            doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#ffffff');
            doc.text('Cód. Barra', leftColumn + 8, gridTop + 5, { width: 70 });
            doc.text('Descripción Artículo', leftColumn + 85, gridTop + 5, { width: 200 });
            doc.text('Cant.', leftColumn + 290, gridTop + 5, { width: 35, align: 'right' });
            doc.text(noDiscriminaIva ? 'Prec. Unit.' : 'Prec. Unit (Neto)', leftColumn + 335, gridTop + 5, { width: 75, align: 'right' });
            doc.text(noDiscriminaIva ? 'Subtotal' : 'Total con IVA', pageWidth - leftColumn - 88, gridTop + 5, { width: 80, align: 'right' });
            doc.restore();

            let yPos = gridTop + 18;
            let netTotal = 0;
            let vatTotal = 0;
            let grandTotal = 0;

            items.forEach((item, index) => {
                const cant = parseFloat(item.cantidad) || 0;
                const netPrice = parseFloat(item.precio_neto) || 0;
                const totalPrice = parseFloat(item.precio_total) || 0;
                const ivaVal = parseFloat(item.monto_iva) || 0;

                netTotal += netPrice;
                vatTotal += ivaVal;
                grandTotal += totalPrice;

                const rowBg = index % 2 === 0 ? '#f8fafc' : '#ffffff';
                doc.save();
                doc.rect(leftColumn, yPos, contentWidth, 16).fillColor(rowBg).fill();
                doc.restore();

                doc.fontSize(7.5).font('Helvetica').fillColor('#1e293b');
                doc.text(item.codigo_barras || '', leftColumn + 8, yPos + 4, { width: 70, lineBreak: false });
                doc.text(item.articulo_nombre || '', leftColumn + 85, yPos + 4, { width: 200, lineBreak: false });
                doc.text(String(cant), leftColumn + 290, yPos + 4, { width: 35, align: 'right' });
                
                const priceToShow = noDiscriminaIva ? (totalPrice / cant) : (netPrice / cant);
                const subtotalToShow = totalPrice;
                
                doc.text(new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(priceToShow), leftColumn + 335, yPos + 4, { width: 75, align: 'right' });
                doc.text(new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(subtotalToShow), pageWidth - leftColumn - 88, yPos + 4, { width: 80, align: 'right' });

                yPos += 16;
            });

            doc.rect(leftColumn, gridTop, contentWidth, (yPos - gridTop)).strokeColor('#cbd5e1').lineWidth(0.5).stroke();

            const rawDesc = parseFloat(budget.descuento) || 0;
            const descuentoPorcentaje = rawDesc > 1 ? rawDesc : rawDesc * 100;
            const descuentoDecimal = descuentoPorcentaje / 100;

            let totalsY = yPos + 12;
            const cardHeight = noDiscriminaIva ? (descuentoDecimal > 0 ? 36 : 24) : (descuentoDecimal > 0 ? 60 : 48);
            doc.save();
            doc.rect(pageWidth - leftColumn - 180, totalsY, 180, cardHeight).fillColor('#f8fafc').fill();
            doc.rect(pageWidth - leftColumn - 180, totalsY, 180, cardHeight).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
            doc.restore();

            doc.fontSize(8);
            let localY = totalsY + 6;
            if (!noDiscriminaIva) {
                doc.font('Helvetica').fillColor('#475569');
                if (descuentoDecimal > 0) {
                    doc.text('Subtotal Neto:', pageWidth - leftColumn - 172, localY);
                    doc.text(new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(netTotal), pageWidth - leftColumn - 95, localY, { width: 85, align: 'right' });
                    localY += 12;

                    const descNetoVal = netTotal * descuentoDecimal;
                    doc.text(`Desc. Neto (${descuentoPorcentaje.toFixed(0)}%):`, pageWidth - leftColumn - 172, localY);
                    doc.text(`-${new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(descNetoVal)}`, pageWidth - leftColumn - 95, localY, { width: 85, align: 'right' });
                    localY += 12;
                }

                const netFinalVal = netTotal * (1 - descuentoDecimal);
                doc.text('Neto Gravado:', pageWidth - leftColumn - 172, localY);
                doc.text(new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(netFinalVal), pageWidth - leftColumn - 95, localY, { width: 85, align: 'right' });
                localY += 12;

                const vatFinalVal = vatTotal * (1 - descuentoDecimal);
                doc.text('IVA Inscripto (21%):', pageWidth - leftColumn - 172, localY);
                doc.text(new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(vatFinalVal), pageWidth - leftColumn - 95, localY, { width: 85, align: 'right' });
                localY += 12;

                doc.moveTo(pageWidth - leftColumn - 172, localY).lineTo(pageWidth - leftColumn - 5, localY).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
                localY += 4;

                const grandFinalVal = grandTotal * (1 - descuentoDecimal);
                doc.font('Helvetica-Bold').fillColor('#1e293b');
                doc.text('TOTAL GENERAL:', pageWidth - leftColumn - 172, localY);
                doc.text(new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(grandFinalVal), pageWidth - leftColumn - 95, localY, { width: 85, align: 'right' });
            } else {
                doc.font('Helvetica').fillColor('#475569');
                if (descuentoDecimal > 0) {
                    doc.text('Subtotal:', pageWidth - leftColumn - 172, localY);
                    doc.text(new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(grandTotal), pageWidth - leftColumn - 95, localY, { width: 85, align: 'right' });
                    localY += 12;

                    const descTotalVal = grandTotal * descuentoDecimal;
                    doc.text(`Descuento (${descuentoPorcentaje.toFixed(0)}%):`, pageWidth - leftColumn - 172, localY);
                    doc.text(`-${new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(descTotalVal)}`, pageWidth - leftColumn - 95, localY, { width: 85, align: 'right' });
                    localY += 12;
                }

                const grandFinalVal = grandTotal * (1 - descuentoDecimal);
                doc.font('Helvetica-Bold').fillColor('#1e293b');
                doc.text('TOTAL:', pageWidth - leftColumn - 172, localY);
                doc.text(new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(grandFinalVal), pageWidth - leftColumn - 95, localY, { width: 85, align: 'right' });
            }

            let footerY = doc.page.height - 90;
            doc.moveTo(leftColumn, footerY - 5)
               .lineTo(pageWidth - leftColumn, footerY - 5)
               .strokeColor('#e2e8f0')
               .lineWidth(0.5)
               .stroke();

            doc.fontSize(7).font('Helvetica-Oblique').fillColor('#64748b');
            doc.text('Documento emitido históricamente por el sistema Lomasoft. Este documento no constituye una factura comercial válida actual frente a AFIP, se expone con fines informativos de cuenta corriente comercial.', leftColumn, footerY, { width: contentWidth, align: 'center' });
            doc.text('LAMDA - Prolijidad y Calidad en Gestión', leftColumn, footerY + 16, { width: contentWidth, align: 'center' });

            doc.end();
        });

        const fechaArchivo = new Date().toISOString().split('T')[0].replace(/-/g, '');
        const nombreArchivo = `factura-heredada-${presupuestoId}-${fechaArchivo}.pdf`;

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${nombreArchivo}"`);

        console.log(`✅ [FACTURACION-CTRL] PDF heredado generado exitosamente: ${nombreArchivo}`);
        res.send(pdfBuffer);

    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error generando PDF heredado:', error.message);
        res.status(500).json({
            success: false,
            error: 'Internal Server Error',
            message: error.message
        });
    }
};

const marcarEnviado = async (req, res) => {
    try {
        const { id } = req.params;
        const { canal } = req.body;

        await pool.query(
            `UPDATE public.factura_facturas 
             SET es_enviado = true, 
                 enviado_at = NOW(), 
                 enviado_canal = COALESCE($1, 'Manual/Despachado')
             WHERE id = $2`,
            [canal || 'Manual/Despachado', id]
        );

        res.json({
            success: true,
            message: `Factura #${id} marcada como enviada exitosamente.`
        });
    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error al marcar como enviada:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

const desmarcarEnviado = async (req, res) => {
    try {
        const { id } = req.params;

        await pool.query(
            `UPDATE public.factura_facturas 
             SET es_enviado = false, 
                 enviado_at = NULL, 
                 enviado_canal = NULL
             WHERE id = $1`,
            [id]
        );

        res.json({
            success: true,
            message: `Factura #${id} devuelta a pendientes de despachar.`
        });
    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error al desmarcar como enviada:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

const marcarEnviadoLote = async (req, res) => {
    try {
        const { ids, canal } = req.body;
        if (!ids || !Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ success: false, error: 'Lista de IDs requerida' });
        }

        await pool.query(
            `UPDATE public.factura_facturas 
             SET es_enviado = true, 
                 enviado_at = NOW(), 
                 enviado_canal = COALESCE($1, 'Manual/Despachado')
             WHERE id = ANY($2::int[])`,
            [canal || 'Manual/Despachado', ids.map(id => parseInt(id))]
        );

        res.json({
            success: true,
            message: `${ids.length} comprobantes marcados como despachados exitosamente.`
        });
    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error al marcar lote como enviado:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
};

/**
 * Diferir factura (pasar a PENDIENTE_FACTURACION)
 * POST /facturacion/facturas/:id/diferir
 */
const diferirFactura = async (req, res) => {
    const { id } = req.params;
    console.log(`⏳ [FACTURACION-CTRL] POST /facturas/${id}/diferir - Diferir factura`);

    try {
        const factura = await facturaService.diferir(parseInt(id), req.user?.usuario || 'OPERARIO');

        res.status(200).json({
            success: true,
            message: 'Factura diferida exitosamente. Mercadería descontada y cuenta corriente actualizada.',
            data: factura
        });
    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error al diferir factura:', error.message);
        res.status(400).json({
            success: false,
            error: 'Error al diferir factura',
            message: error.message
        });
    }
};

/**
 * Revertir factura diferida a borrador
 * POST /facturacion/facturas/:id/revertir-diferida
 */
const revertirDiferidaFactura = async (req, res) => {
    const { id } = req.params;
    console.log(`↩️ [FACTURACION-CTRL] POST /facturas/${id}/revertir-diferida - Revertir factura diferida`);

    try {
        const factura = await facturaService.revertirDiferida(parseInt(id));

        res.status(200).json({
            success: true,
            message: 'Factura revertida a borrador exitosamente. Stock y cuenta corriente restablecidos.',
            data: factura
        });
    } catch (error) {
        console.error('❌ [FACTURACION-CTRL] Error al revertir factura diferida:', error.message);
        res.status(400).json({
            success: false,
            error: 'Error al revertir factura diferida',
            message: error.message
        });
    }
};

/**
 * Diferir lote de facturas
 * POST /facturacion/facturas/diferir-lote
 */
const diferirLoteFacturas = async (req, res) => {
    const { ids } = req.body;
    console.log(`⏳ [FACTURACION-CTRL] POST /facturas/diferir-lote - IDs:`, ids);

    if (!Array.isArray(ids) || ids.length === 0) {
        return res.status(400).json({
            success: false,
            error: 'Debe proporcionar una lista de IDs de facturas'
        });
    }

    const resultados = [];
    const errores = [];

    for (const id of ids) {
        try {
            const factura = await facturaService.diferir(parseInt(id), req.user?.usuario || 'OPERARIO');
            resultados.push(factura);
        } catch (error) {
            errores.push({ id, error: error.message });
        }
    }

    res.status(200).json({
        success: errores.length === 0,
        message: `Procesadas ${resultados.length} de ${ids.length} facturas para diferir.`,
        data: resultados,
        errores
    });
};

/**
 * Obtener resumen JSON de Trazabilidad y Estado del Servicio de Financiación
 * GET /facturacion/facturas/:id/trazabilidad-financiacion
 */
const obtenerTrazabilidadFinanciacion = async (req, res) => {
    const { id } = req.params;
    try {
        const datos = await obtenerDatosTrazabilidadFinanciacion(parseInt(id, 10));
        return res.status(200).json({
            success: true,
            data: datos
        });
    } catch (error) {
        const status = error.statusCode || 500;
        console.error(`❌ [FACTURACION-CTRL] Error obteniendo trazabilidad de financiación para factura ${id}:`, error.message);
        return res.status(status).json({
            success: false,
            error: error.message
        });
    }
};

/**
 * Generar o previsualizar PDF "Trazabilidad y Estado del Servicio de Financiación"
 * GET /facturacion/facturas/:id/trazabilidad-financiacion-pdf
 */
const generarTrazabilidadFinanciacionPDF = async (req, res) => {
    const { id } = req.params;
    const isInline = req.query && (req.query.inline === '1' || req.query.inline === 'true');
    const dispType = isInline ? 'inline' : 'attachment';

    try {
        const { buffer, filename } = await generarTrazabilidadFinanciacionPdfBuffer(parseInt(id, 10));
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `${dispType}; filename="${filename}"`);
        return res.send(buffer);
    } catch (error) {
        const status = error.statusCode || 500;
        console.error(`❌ [FACTURACION-CTRL] Error generando PDF de trazabilidad de financiación para factura ${id}:`, error.message);
        return res.status(status).json({
            success: false,
            error: error.message
        });
    }
};

module.exports = {
    crearFactura,
    actualizarFactura,
    emitirFactura,
    diferirFactura,
    revertirDiferidaFactura,
    diferirLoteFacturas,
    obtenerFactura,
    obtenerFacturaHeredada,
    listarFacturas,
    generarPDF,
    generarPDFHeredada,
    obtenerTrazabilidadFinanciacion,
    generarTrazabilidadFinanciacionPDF,
    facturarPresupuesto,
    facturarPresupuestoLocal,
    previsualizarFiscalPresupuesto,
    sincronizarBorrador,
    validarFacturaAfip,
    buscarDevoluciones,
    eliminarBorrador,
    cambiarCircuito,
    anularFactura,
    marcarEnviado,
    desmarcarEnviado,
    marcarEnviadoLote
};
