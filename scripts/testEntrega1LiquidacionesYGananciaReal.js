/**
 * Suite E2E — Entrega 1 (Núcleo Financiero, 3 Escenarios, Liquidación Mixta, Ganancia Real LAMDA y Saneamiento NB-1006)
 * Modos:
 *   node scripts/testEntrega1LiquidacionesYGananciaReal.js              -> Corre todo y limpia al final
 *   node scripts/testEntrega1LiquidacionesYGananciaReal.js --keep-qa-ui -> Corre todo y deja 2 facturas + órdenes en Lab para QA visual en Chromium
 *   node scripts/testEntrega1LiquidacionesYGananciaReal.js --cleanup-qa -> Limpia únicamente fixtures previos NB-T1-E1-%
 */
require('dotenv').config();
const assert = require('assert');
const { execFileSync } = require('child_process');
const db = require('../src/produccion/config/database');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const { facturarPresupuesto, sincronizarBorrador } = require('../src/facturacion/services/presupuestoFacturaService');

const PROD_BASE = 'http://127.0.0.1:3002/api/produccion/nodos';
const FACT_BASE = 'http://127.0.0.1:3004/facturacion';
const LOG_BASE = 'http://127.0.0.1:3005/api/logistica';

const NODO_ID = 23; // Pulpha en etiquetas_pruebas
const PREFIX = 'NB-T1-E1-';
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

async function httpJson(url, opts = {}) {
    const res = await fetch(url, {
        ...opts,
        headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { json = { raw: text }; }
    return { status: res.status, ok: res.ok, data: json };
}

async function limpiarFixturesTest() {
    const client = await db.connect();
    try {
        await client.query('BEGIN');

        const pedsRes = await client.query(
            `SELECT id, codigo_pedido, presupuesto_id_local, liquidacion_id
             FROM public.nodos_pedidos_vecinos
             WHERE codigo_pedido LIKE $1`,
            [`${PREFIX}%`]
        );
        const pedIds = pedsRes.rows.map(r => Number(r.id));
        const presIds = pedsRes.rows.map(r => Number(r.presupuesto_id_local || 0)).filter(Boolean);
        const liqIds = [...new Set(pedsRes.rows.map(r => Number(r.liquidacion_id || 0)).filter(Boolean))];
        let liqCodes = [];
        if (liqIds.length > 0) {
            const lcRes = await client.query(`SELECT codigo_liquidacion FROM public.nodos_liquidaciones_lote WHERE id = ANY($1::int[])`, [liqIds]);
            liqCodes = lcRes.rows.map(r => r.codigo_liquidacion);
        }

        // Restaurar flag permitir_validacion_pago_manual de Pulpha a false
        await client.query(
            `UPDATE public.nodos_maestro
             SET modulos_activos = jsonb_set(COALESCE(modulos_activos, '{}'::jsonb), '{permitir_validacion_pago_manual}', 'false'::jsonb, true)
             WHERE id = $1`,
            [NODO_ID]
        );

        if (pedIds.length > 0 || presIds.length > 0) {
            // Eliminar facturas de prueba e items
            const facRes = await client.query(
                `SELECT id FROM public.factura_facturas
                 WHERE pedido_nodo_id = ANY($1::int[]) OR presupuesto_id = ANY($2::int[])`,
                [pedIds.length ? pedIds : [-1], presIds.length ? presIds : [-1]]
            );
            const facIds = facRes.rows.map(r => Number(r.id));
            if (facIds.length > 0) {
                await client.query(`DELETE FROM public.factura_factura_items WHERE factura_id = ANY($1::int[])`, [facIds]);
                await client.query(`DELETE FROM public.factura_facturas WHERE id = ANY($1::int[])`, [facIds]);
            }

            // Eliminar movimientos CC vinculados a nuestros pedidos/liquidaciones/pagos de prueba
            await client.query(
                `DELETE FROM public.factura_cuenta_corriente_movimientos
                 WHERE COALESCE(metadatos->>'codigo_pedido', '') LIKE $1
                    OR COALESCE(metadatos->>'referencia', '') LIKE 'PAGO-T1-E1-%'`,
                [`${PREFIX}%`]
            );
            // Recalcular saldo CB-NODO-005
            const ccRes = await client.query(`SELECT id FROM public.factura_cuentas_corrientes WHERE codigo_bunker_cliente = 'CB-NODO-005' LIMIT 1`);
            if (ccRes.rows.length > 0) {
                const ccId = Number(ccRes.rows[0].id);
                const infoCc = await client.query('SELECT saldo_apertura FROM public.factura_cuentas_corrientes WHERE id = $1', [ccId]);
                let acum = Number(infoCc.rows[0]?.saldo_apertura || 0);
                const movs = await client.query('SELECT id, tipo_movimiento, monto FROM public.factura_cuenta_corriente_movimientos WHERE cuenta_corriente_id = $1 ORDER BY fecha_movimiento ASC, id ASC', [ccId]);
                for (const m of movs.rows) {
                    acum = r2(acum + (m.tipo_movimiento === 'DEBITO' ? Number(m.monto) : -Number(m.monto)));
                    await client.query('UPDATE public.factura_cuenta_corriente_movimientos SET saldo_resultante = $1 WHERE id = $2', [acum, m.id]);
                }
                await client.query('UPDATE public.factura_cuentas_corrientes SET saldo = $1, actualizada_en = NOW() WHERE id = $2', [acum, ccId]);
            }

            await client.query(
                `DELETE FROM public.nodos_movimientos_cta_cte
                 WHERE pedido_vecino_id = ANY($1::int[])
                    OR referencia_externa LIKE 'PAGO-T1-E1-%'
                    OR (referencia_externa = ANY($2::text[]))
                    OR referencia_externa = 'REV-CORTESIA-NB-T1-E1-SANEAR'`,
                [pedIds.length ? pedIds : [-1], liqCodes.length ? liqCodes : ['__NONE__']]
            );
            await client.query(`DELETE FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id = ANY($1::int[])`, [pedIds.length ? pedIds : [-1]]);
            await client.query(`DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = ANY($1::int[])`, [pedIds.length ? pedIds : [-1]]);
            await client.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = ANY($1::int[])`, [pedIds.length ? pedIds : [-1]]);
            await client.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = ANY($1::int[])`, [pedIds.length ? pedIds : [-1]]);
            await client.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])`, [pedIds.length ? pedIds : [-1]]);
        }

        if (liqIds.length > 0) {
            await client.query(`DELETE FROM public.nodos_liquidaciones_lote WHERE id = ANY($1::int[])`, [liqIds]);
        }

        if (presIds.length > 0) {
            await client.query(`DELETE FROM public.presupuestos_detalles WHERE id_presupuesto = ANY($1::int[])`, [presIds]);
            await client.query(`DELETE FROM public.presupuestos WHERE id = ANY($1::int[])`, [presIds]);
        }

        await client.query('COMMIT');
        console.log(`🧹 Fixtures ${PREFIX}* limpiados (${pedIds.length} pedidos).`);
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
    }
}

async function crearPedidoPruebaPulpha(suffix, opts = {}) {
    const codigo = `${PREFIX}${suffix}`;
    const medioPago = opts.medio_pago || 'TRANSFERENCIA';
    const estadoPago = opts.estado_pago || 'PENDIENTE_TRANSFERENCIA';
    const client = await db.connect();
    try {
        await client.query('BEGIN');

        // Presupuesto espejo
        const presRes = await client.query(
            `INSERT INTO public.presupuestos (
                id_presupuesto_ext, id_cliente, estado, secuencia, tipo_comprobante, fecha, agente
             ) VALUES ($1, '9005', 'Standby', 'Standby', 'Orden Fulfillment Paquetería', CURRENT_DATE, 'Test Entrega 1')
             RETURNING id`,
            [codigo]
        );
        const presId = Number(presRes.rows[0].id);

        await client.query(
            `INSERT INTO public.presupuestos_detalles (id_presupuesto, id_presupuesto_ext, articulo, cantidad, valor1, precio1, camp1)
             VALUES ($1, $2, 'AYX1', 1, 2819, 2819, 2819), ($1, $2, 'AAIX1', 1, 2804, 2804, 2804)`,
            [presId, codigo]
        );

        const pedRes = await client.query(
            `INSERT INTO public.nodos_pedidos_vecinos (
                nodo_id, vecino_id, codigo_pedido, vecino_nombre, vecino_telefono,
                modalidad_entrega, fecha_entrega_label, medio_pago, estado_pago, estado_operativo,
                subtotal_productos_vecino, cargo_envio_barrial, total_vecino, total_base_lamda,
                ganancia_total_gestor, alicuota_iva_margen_pct, alicuota_iibb_margen_pct,
                retencion_iva_margen, retencion_iibb_margen, retencion_fiscal_margen,
                empaque_modalidad, empaque_insumo_id, empaque_cantidad_usada, empaque_cantidad_facturada,
                costo_empaque_neto, iva_empaque, costo_empaque_lamda,
                presupuesto_id_local, direccion_entrega, hito_tracking_actual, stock_descontado_fulfillment
             ) VALUES (
                $1, 130, $2, $3, '2216615746',
                'ENVIO_LOCAL_PROGRAMADO', 'Jueves QA', $4, $5, 'CONFIRMADO_VECINO',
                7591.00, 0.00, 7591.00, 5623.00,
                1185.00, 21.00, 4.00,
                341.00, 79.00, 420.00,
                'LAMDA_ESTANDAR', 199, 1, 1,
                300.00, 63.00, 363.00,
                $6, 'Calle 39 667, La Plata', 1, true
             ) RETURNING id`,
            [NODO_ID, codigo, opts.vecino_nombre || 'Edit Test Nuñez', medioPago, estadoPago, presId]
        );
        const pedidoId = Number(pedRes.rows[0].id);

        await client.query(
            `INSERT INTO public.nodos_pedidos_items (
                pedido_id, sku_nodo, nombre_publico, cantidad,
                precio_unitario_base_lamda, precio_unitario_vecino, subtotal_base_lamda, subtotal_vecino
             ) VALUES
             ($1, 'AYX1', 'Almendra Non Pareil x 1 kg', 1, 2819.00, 3806.00, 2819.00, 3806.00),
             ($1, 'AAIX1', 'Avena Arrollada Instantánea x 1 kg', 1, 2804.00, 3785.00, 2804.00, 3785.00)`,
            [pedidoId]
        );

        await client.query(
            `INSERT INTO public.nodos_pedidos_envios_postales (
                pedido_id, nodo_id, operador_postal, modalidad_postal,
                destinatario_nombre, destinatario_dni, cp_destino, provincia_nombre, localidad_nombre,
                calle, altura, costo_envio_cliente, costo_flete_lamda, estado_envio, proveedor_api
             ) VALUES (
                $1, $2, 'ENVIO_LOCAL_PROGRAMADO', 'DOMICILIO',
                $3, '24892174', '1900', 'Buenos Aires', 'La Plata',
                'Calle 39', '667', 0.00, 0.00, 'PENDIENTE', 'ENVIO_LOCAL_PROGRAMADO'
             )`,
            [pedidoId, NODO_ID, opts.vecino_nombre || 'Edit Test Nuñez']
        );

        await client.query('COMMIT');
        return { pedidoId, presId, codigo };
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
    }
}

async function run() {
    const args = process.argv.slice(2);
    if (args.includes('--cleanup-qa')) {
        await limpiarFixturesTest();
        return;
    }
    const keepQaUi = args.includes('--keep-qa-ui');

    // Siempre arrancar limpio
    await limpiarFixturesTest();

    // Capturar saldo inicial de CB-NODO-005
    const ccIniRes = await db.query(`SELECT id, saldo FROM public.factura_cuentas_corrientes WHERE codigo_bunker_cliente = 'CB-NODO-005' LIMIT 1`);
    assert(ccIniRes.rows.length > 0, 'CB-NODO-005 debe existir en Lab');
    const ccId = Number(ccIniRes.rows[0].id);
    const saldoInicialCc = r2(ccIniRes.rows[0].saldo);

    // Habilitar temporalmente permitir_validacion_pago_manual en Pulpha para test de cortesía
    await db.query(
        `UPDATE public.nodos_maestro
         SET modulos_activos = jsonb_set(COALESCE(modulos_activos, '{}'::jsonb), '{permitir_validacion_pago_manual}', 'true'::jsonb, true)
         WHERE id = $1`,
        [NODO_ID]
    );

    console.log(`\n🧪 [TEST] Saldo inicial CB-NODO-005 = $${saldoInicialCc.toFixed(2)}`);

    // -------------------------------------------------------------------------
    // ESCENARIO 1: Efectivo en mano Gestor -> +$6.406,00 en CB-NODO-005
    // -------------------------------------------------------------------------
    const pEfvo = await crearPedidoPruebaPulpha('EFVO', { medio_pago: 'EFECTIVO', estado_pago: 'COBRAR_EN_ENTREGA', vecino_nombre: 'Cliente Efectivo QA' });
    const resConcEfvo = await httpJson(`${PROD_BASE}/liquidacion/pedidos/${pEfvo.pedidoId}/conciliar-pago`, {
        method: 'POST',
        body: JSON.stringify({ medio_pago: 'EFECTIVO', comprobante_referencia: `REC-${pEfvo.codigo}`, responsable: 'QA' })
    });
    assert(resConcEfvo.ok, `Conciliar efectivo HTTP ${resConcEfvo.status}: ${JSON.stringify(resConcEfvo.data)}`);
    await nodosService.confirmarDespachoPostalPedido(pEfvo.pedidoId, { operador_postal: 'ENVIO_LOCAL_PROGRAMADO', numero_tracking: `ENV-${pEfvo.codigo}`, costo_flete_lamda: 0 });
    const ccAfter1 = r2((await db.query('SELECT saldo FROM public.factura_cuentas_corrientes WHERE id = $1', [ccId])).rows[0].saldo);
    assert.strictEqual(r2(ccAfter1 - saldoInicialCc), 6406.00, `Escenario 1 delta CC esperado +6406.00, obtenido ${r2(ccAfter1 - saldoInicialCc)}`);
    console.log('✅ Escenario 1 (Efectivo Gestor): +$6.406,00 en CB-NODO-005');

    // -------------------------------------------------------------------------
    // ESCENARIO 2: Transferencia Banco LAMDA -> -$7.591 + $6.406 = -$1.185,00
    // -------------------------------------------------------------------------
    const pTrf = await crearPedidoPruebaPulpha('TRF', { medio_pago: 'TRANSFERENCIA', estado_pago: 'PENDIENTE_TRANSFERENCIA', vecino_nombre: 'Cliente Transferencia QA' });
    const resConcTrf = await httpJson(`${PROD_BASE}/liquidacion/pedidos/${pTrf.pedidoId}/conciliar-pago`, {
        method: 'POST',
        body: JSON.stringify({ medio_pago: 'TRANSFERENCIA', titular_transferencia: 'CLIENTE TRANSF QA', comprobante_referencia: `TRF-${pTrf.codigo}`, responsable: 'QA' })
    });
    assert(resConcTrf.ok, `Conciliar transf HTTP ${resConcTrf.status}: ${JSON.stringify(resConcTrf.data)}`);
    await nodosService.confirmarDespachoPostalPedido(pTrf.pedidoId, { operador_postal: 'ENVIO_LOCAL_PROGRAMADO', numero_tracking: `ENV-${pTrf.codigo}`, costo_flete_lamda: 0 });
    const ccAfter2 = r2((await db.query('SELECT saldo FROM public.factura_cuentas_corrientes WHERE id = $1', [ccId])).rows[0].saldo);
    assert.strictEqual(r2(ccAfter2 - ccAfter1), -1185.00, `Escenario 2 delta CC esperado -1185.00, obtenido ${r2(ccAfter2 - ccAfter1)}`);
    console.log('✅ Escenario 2 (Transferencia LAMDA): -$1.185,00 neto en CB-NODO-005');

    // -------------------------------------------------------------------------
    // ESCENARIO 3: Cortesía (ATENCION_COMERCIAL) -> $0,00 impacto en CB-NODO-005
    // -------------------------------------------------------------------------
    const pCort = await crearPedidoPruebaPulpha('CORT', { medio_pago: 'TRANSFERENCIA', estado_pago: 'PENDIENTE_TRANSFERENCIA', vecino_nombre: 'Amiga Cortesía QA' });
    const resValCort = await httpJson(`${PROD_BASE}/pedidos/${pCort.pedidoId}/validar-pago-manual`, {
        method: 'POST',
        body: JSON.stringify({ motivo_codigo: 'ATENCION_COMERCIAL', observacion: 'Regalo prueba', actor: 'Martín' })
    });
    assert(resValCort.ok, `Validar cortesía HTTP ${resValCort.status}: ${JSON.stringify(resValCort.data)}`);
    await nodosService.confirmarDespachoPostalPedido(pCort.pedidoId, { operador_postal: 'ENVIO_LOCAL_PROGRAMADO', numero_tracking: `ENV-${pCort.codigo}`, costo_flete_lamda: 0 });
    const pedCortRow = (await db.query('SELECT estado_pago, es_cortesia, ganancia_total_gestor, retencion_fiscal_margen, movimiento_cc_id FROM public.nodos_pedidos_vecinos WHERE id = $1', [pCort.pedidoId])).rows[0];
    assert.strictEqual(pedCortRow.estado_pago, 'CORTESIA_BONIFICADA');
    assert.strictEqual(pedCortRow.es_cortesia, true);
    assert.strictEqual(r2(pedCortRow.ganancia_total_gestor), 0);
    assert.strictEqual(r2(pedCortRow.retencion_fiscal_margen), 0);
    assert.strictEqual(pedCortRow.movimiento_cc_id, null);
    const ccAfter3 = r2((await db.query('SELECT saldo FROM public.factura_cuentas_corrientes WHERE id = $1', [ccId])).rows[0].saldo);
    assert.strictEqual(ccAfter3, ccAfter2, `Escenario 3 delta CC esperado 0.00, obtenido ${r2(ccAfter3 - ccAfter2)}`);
    console.log('✅ Escenario 3 (Cortesía Bonificada): $0,00 impacto en CB-NODO-005');

    // -------------------------------------------------------------------------
    // CORTE MIXTO (3 escenarios juntos) -> GESTOR_RINDE_A_LAMDA $5.221,00 + Pago 1-Clic
    // -------------------------------------------------------------------------
    const resTableroPre = await httpJson(`${PROD_BASE}/liquidacion/tablero?nodo_id=${NODO_ID}`);
    assert(resTableroPre.ok);
    const tfPre = (resTableroPre.data.tiendas_fulfillment || []).find(t => Number(t.id) === NODO_ID);
    assert(tfPre, 'Pulpha debe figurar en tiendas_fulfillment');
    const ccPend = tfPre.cuadro_corte_pendiente;
    // Filtramos con precisión vía corte explícito sobre nuestros 3 pedidos para no contaminar si hubiese otros despachados en Lab
    const resCorte = await httpJson(`${PROD_BASE}/liquidacion/nodos/${NODO_ID}/corte-fulfillment`, {
        method: 'POST',
        body: JSON.stringify({ pedido_ids: [pEfvo.pedidoId, pTrf.pedidoId, pCort.pedidoId] })
    });
    assert(resCorte.ok, `Corte mixto HTTP ${resCorte.status}: ${JSON.stringify(resCorte.data)}`);
    const corte = resCorte.data.corte;
    assert.strictEqual(Number(corte.cantidad_ordenes), 3);
    assert.strictEqual(Number(corte.cantidad_ordenes_cortesia), 1);
    assert.strictEqual(r2(corte.total_transferencias_lamda), 7591.00);
    assert.strictEqual(r2(corte.total_efectivo_mano_gestor), 7591.00);
    assert.strictEqual(r2(corte.total_cortesias), 7591.00);
    assert.strictEqual(r2(corte.total_costo_empaque_neto), 600.00);
    assert.strictEqual(r2(corte.total_iva_empaque), 126.00);
    assert.strictEqual(r2(corte.total_costo_empaque_lamda), 726.00);
    assert.strictEqual(corte.direccion_compensacion, 'GESTOR_RINDE_A_LAMDA');
    assert.strictEqual(r2(corte.monto_compensacion_final), 5221.00, `Compensación mixta esperada 5221.00, obtenida ${corte.monto_compensacion_final}`);
    // Verificar invariante algebraica: delta CC generado por las 3 órdenes === +5221.00
    assert.strictEqual(r2(ccAfter3 - saldoInicialCc), 5221.00);
    console.log('✅ Corte Mixto (1 Transf + 1 Efvo + 1 Cortesía): GESTOR_RINDE_A_LAMDA $5.221,00 === delta CB-NODO-005');

    // Botón 1-Clic Registrar Pago / Rendición ($5.221,00) -> vuelve CB-NODO-005 exacto al saldo inicial!
    const resPago = await httpJson(`${PROD_BASE}/liquidacion/nodos/${NODO_ID}/registrar-pago-rendicion`, {
        method: 'POST',
        body: JSON.stringify({
            direccion: 'GESTOR_RINDE_A_LAMDA',
            monto: 5221.00,
            medio_pago: 'TRANSFERENCIA',
            referencia: `PAGO-T1-E1-${Date.now().toString().slice(-4)}`,
            liquidacion_id: corte.id
        })
    });
    assert(resPago.ok, `Pago/Rendición HTTP ${resPago.status}: ${JSON.stringify(resPago.data)}`);
    assert.strictEqual(r2(resPago.data.saldo_resultante), saldoInicialCc, `Saldo post-rendición debe volver a $${saldoInicialCc}, obtenido ${resPago.data.saldo_resultante}`);
    console.log(`✅ 1-Clic Registrar Pago / Rendición: saldo CB-NODO-005 restaurado a $${saldoInicialCc.toFixed(2)}`);

    // -------------------------------------------------------------------------
    // EJE 2: Facturación Ganancia Real LAMDA (Normal +$236,30 vs Cortesía -$4.189,85)
    // -------------------------------------------------------------------------
    const facNorm = await facturarPresupuesto(pTrf.presId, 90, false);
    const facNormId = Number(facNorm.facturaId);
    await sincronizarBorrador(pTrf.presId);
    const facCort = await facturarPresupuesto(pCort.presId, 90, false);
    const facCortId = Number(facCort.facturaId);

    // Emitir como APROBADA_LOCAL y marcar es_enviado = true para que luzca en Histórico / Mes actual y poder verificar endpoint GET /facturas
    for (const fId of [facNormId, facCortId]) {
        const resEmit = await httpJson(`${FACT_BASE}/facturas/${fId}/emitir`, { method: 'POST', body: JSON.stringify({}) });
        assert(resEmit.ok, `Emitir interno ${fId} HTTP ${resEmit.status}: ${JSON.stringify(resEmit.data)}`);
        await db.query(`UPDATE public.factura_facturas SET es_enviado = true WHERE id = $1`, [fId]);
    }

    const fNormRow = (await db.query('SELECT * FROM public.factura_facturas WHERE id = $1', [facNormId])).rows[0];
    const fCortRow = (await db.query('SELECT * FROM public.factura_facturas WHERE id = $1', [facCortId])).rows[0];

    assert.strictEqual(fNormRow.es_cortesia, false);
    assert.strictEqual(r2(fNormRow.costo_empaque_real), 300.00);
    assert.strictEqual(r2(fNormRow.costo_estimado_total), 4189.85);
    assert.strictEqual(r2(fNormRow.imp_iibb), 239.44);
    assert.strictEqual(r2(fNormRow.imp_dif_iva), 281.52);
    assert.strictEqual(r2(fNormRow.ganancia_sin_iibb_total), 517.82);
    assert.strictEqual(r2(fNormRow.ganancia_real_total), 236.30);
    assert.strictEqual(r2(fNormRow.liquidacion_nodo_monto), 1185.00);
    console.log('✅ Facturación Venta Normal Pulpha (crear + sincronizarBorrador): Ganancia Real = +$236,30 (Bolsa $300 neto, IIBB $239,44, DifIVA $281,52, Liq. Nodo $1.185,00)');

    assert.strictEqual(fCortRow.es_cortesia, true);
    assert.strictEqual(r2(fCortRow.costo_empaque_real), 300.00);
    assert.strictEqual(r2(fCortRow.costo_estimado_total), 4189.85);
    assert.strictEqual(r2(fCortRow.imp_iibb), 0.00);
    assert.strictEqual(r2(fCortRow.imp_dif_iva), 0.00);
    assert.strictEqual(r2(fCortRow.liquidacion_nodo_monto), 0.00);
    assert.strictEqual(r2(fCortRow.ganancia_real_total), -4189.85);
    console.log('✅ Facturación Cortesía Pulpha: Ganancia Real = -$4.189,85 ($0 IIBB/DifIVA/Liq. Nodo)');

    // Probar filtro API GET /facturas?tipo_circuito=interno&nodo_origen=23
    const resListNodo = await httpJson(`${FACT_BASE}/facturas?tipo_circuito=interno&nodo_origen=${NODO_ID}`);
    assert(resListNodo.ok && Array.isArray(resListNodo.data?.data));
    const idsList = resListNodo.data.data.map(x => Number(x.id));
    assert(idsList.includes(facNormId) && idsList.includes(facCortId), 'Filtro nodo_origen=23 debe devolver ambas facturas Pulpha');
    console.log('✅ GET /facturacion/facturas?nodo_origen=23 devuelve correctamente las facturas de Pulpha');

    // -------------------------------------------------------------------------
    // PASO 5: Validar idempotencia de scripts/sanearNB1006CortesiaProduccion.js sobre replica de caso legacy
    // -------------------------------------------------------------------------
    const pSan = await crearPedidoPruebaPulpha('SANEAR', { medio_pago: 'TRANSFERENCIA', estado_pago: 'PENDIENTE_TRANSFERENCIA', vecino_nombre: 'Replica NB-1006 Legacy' });
    await db.query(
        `UPDATE public.nodos_pedidos_vecinos
         SET estado_pago = 'COBRADO_EFECTIVO_GESTOR',
             es_cortesia = false,
             impactado_cta_cte_pago = true,
             validacion_pago_manual_json = '{"motivo_codigo":"ATENCION_COMERCIAL","motivo_label":"Atención comercial / Prueba"}'::jsonb
         WHERE id = $1`,
        [pSan.pedidoId]
    );
    await nodosService.confirmarDespachoPostalPedido(pSan.pedidoId, { operador_postal: 'ENVIO_LOCAL_PROGRAMADO', numero_tracking: `ENV-${pSan.codigo}`, costo_flete_lamda: 0 });
    const facSan = await facturarPresupuesto(pSan.presId, 90, false);
    const facSanId = Number(facSan.facturaId);
    // Simular estado viejo antes de nuestra entrega (costo_insumos_total = 0, es_cortesia = false)
    await db.query(
        `UPDATE public.factura_facturas
         SET es_cortesia = false, costo_empaque_real = 0, costo_insumos_total = 0, costo_estimado_total = 3889.85,
             imp_iibb = 303.64, imp_dif_iva = 623.08, ganancia_sin_iibb_total = 2080.06, ganancia_real_total = 1456.98
         WHERE id = $1`,
        [facSanId]
    );

    // Dry-run
    execFileSync('node', ['scripts/sanearNB1006CortesiaProduccion.js', '--dry-run', `--codigo=${pSan.codigo}`], { stdio: 'inherit' });
    // Aplicar 1ra vez
    execFileSync('node', ['scripts/sanearNB1006CortesiaProduccion.js', '--aplicar', `--codigo=${pSan.codigo}`], { stdio: 'inherit' });
    const saldoPostSan1 = r2((await db.query('SELECT saldo FROM public.factura_cuentas_corrientes WHERE id = $1', [ccId])).rows[0].saldo);
    assert.strictEqual(saldoPostSan1, saldoInicialCc, 'El saneamiento debe revertir los $6.406 y devolver el saldo exactamente al punto anterior');

    // Aplicar 2da vez (idempotencia)
    execFileSync('node', ['scripts/sanearNB1006CortesiaProduccion.js', '--aplicar', `--codigo=${pSan.codigo}`], { stdio: 'inherit' });
    const saldoPostSan2 = r2((await db.query('SELECT saldo FROM public.factura_cuentas_corrientes WHERE id = $1', [ccId])).rows[0].saldo);
    assert.strictEqual(saldoPostSan2, saldoInicialCc);
    const fSanRow = (await db.query('SELECT es_cortesia, costo_empaque_real, ganancia_real_total FROM public.factura_facturas WHERE id = $1', [facSanId])).rows[0];
    assert.strictEqual(fSanRow.es_cortesia, true);
    assert.strictEqual(r2(fSanRow.costo_empaque_real), 300.00);
    assert.strictEqual(r2(fSanRow.ganancia_real_total), -4189.85);
    console.log('✅ scripts/sanearNB1006CortesiaProduccion.js verificado (--dry-run + --aplicar + idempotencia 2da pasada)');

    if (!keepQaUi) {
        await limpiarFixturesTest();
    } else {
        console.log('👀 [--keep-qa-ui] Se conservan los fixtures NB-T1-E1-* temporalmente para QA visual en Chromium.');
    }

    console.log('\n🎉 TODOS LOS TESTS DE ENTREGA 1 PASARON AL CENTAVO.');
}

run()
    .then(() => process.exit(0))
    .catch(err => {
        console.error('❌ FALLO EN SUITE E2E ENTREGA 1:', err);
        process.exit(1);
    });
