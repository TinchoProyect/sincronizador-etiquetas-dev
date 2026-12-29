#!/usr/bin/env node
'use strict';

/**
 * Verificación Integral en Modo Laboratorio (`etiquetas_pruebas`):
 *   - Doble Fecha Determinista en Notas de Crédito (Fecha Fiscal ARCA vs. Fecha Valor Retiro).
 *   - Resguardo preventivo de devoluciones físicas en Mantenimiento pendientes de NC.
 *   - Trazabilidad completa en `pagos_aplicados` y `imputaciones_por_movimiento`.
 *   - Fallback FIFO anclado a `fecha_valor_retiro` sin consumir Comodín Anual.
 *   - Invariancia absoluta de Regla N° 0 (`public.bunker_lista_articulos`).
 *
 * Blindaje: corre exclusivamente contra `etiquetas_pruebas` con ROLLBACK en todas las escrituras.
 */

process.env.DB_NAME = 'etiquetas_pruebas';
process.env.LAMDA_MODO_LABORATORIO = 'true';
if (!process.env.DB_PASSWORD) process.env.DB_PASSWORD = 'taKionga';

require('dotenv').config();
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.LAMDA_MODO_LABORATORIO = 'true';

const assert = require('assert');
const { Pool } = require('pg');

if (process.env.DB_NAME !== 'etiquetas_pruebas') {
    console.error('❌ ABORTADO: Solo puede ejecutarse contra etiquetas_pruebas.');
    process.exit(1);
}

const {
    resolverFechaValorRetiroNotaCredito,
    obtenerDevolucionesPendientesNCCliente
} = require('../src/shared/devolucionFechaValorHelper');
const ccFacturacionService = require('../src/facturacion/services/cuentaCorrienteService');
const composicionSaldoService = require('../src/logistica/services/composicionSaldoService');
const salvavidasService = require('../src/logistica/services/salvavidasService');

function ymdAR(val) {
    const d = val instanceof Date ? val : new Date(val);
    return d.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
}

function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
}

async function run() {
    console.log('========================================================================');
    console.log('🧪 VERIFICACIÓN FECHA VALOR RETIRO + RESGUARDO NC (etiquetas_pruebas)');
    console.log('========================================================================');

    const pool = new Pool({
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '5432', 10),
        database: 'etiquetas_pruebas',
        user: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || 'taKionga'
    });

    const r0Antes = (await pool.query(`
        SELECT COUNT(*)::int AS filas,
               COALESCE(SUM(COALESCE(precio_final, 0)), 0)::numeric(18,4) AS suma_precio_final
        FROM public.bunker_lista_articulos
    `)).rows[0];

    try {
        // ------------------------------------------------------------------
        // CASO 1: Históricos reales en etiquetas_pruebas (solo lectura)
        // ------------------------------------------------------------------
        console.log('\n--- CASO 1: Históricos reales (NC #535, #483, #514) y cuadre CC ---');
        const nc535 = await resolverFechaValorRetiroNotaCredito(pool, { facturaId: 535 });
        console.log('NC #535 ->', ymdAR(nc535.fecha_valor_retiro), nc535.tipo_fecha_valor_retiro, nc535.detalle);
        assert.strictEqual(ymdAR(nc535.fecha_valor_retiro), '2026-12-12', `NC #535 debe resolver 2026-12-12 (RT-42), obtuvo ${ymdAR(nc535.fecha_valor_retiro)}`);
        assert.strictEqual(nc535.tipo_fecha_valor_retiro, 'VALIDACION_CHOFER_RT');

        const nc483 = await resolverFechaValorRetiroNotaCredito(pool, { facturaId: 483 });
        console.log('NC #483 ->', ymdAR(nc483.fecha_valor_retiro), nc483.tipo_fecha_valor_retiro, nc483.detalle);
        assert.strictEqual(ymdAR(nc483.fecha_valor_retiro), '2026-11-18', `NC #483 debe resolver 2026-11-18 (RT-40), obtuvo ${ymdAR(nc483.fecha_valor_retiro)}`);
        assert.strictEqual(nc483.tipo_fecha_valor_retiro, 'VALIDACION_CHOFER_RT');

        const nc514 = await resolverFechaValorRetiroNotaCredito(pool, { facturaId: 514 });
        console.log('NC #514 ->', ymdAR(nc514.fecha_valor_retiro), nc514.tipo_fecha_valor_retiro, nc514.detalle);
        assert.strictEqual(ymdAR(nc514.fecha_valor_retiro), '2026-12-02', `NC #514 debe resolver 2026-12-02 (OR #8234936, acotado a fecha_emision NC), obtuvo ${ymdAR(nc514.fecha_valor_retiro)}`);
        assert.strictEqual(nc514.tipo_fecha_valor_retiro, 'FECHA_EMISION_NC');

        for (const ccId of [17, 19, 28, 59]) {
            const comp = await composicionSaldoService.calcularComposicionSaldo(ccId, pool);
            assert.ok(comp, `CC #${ccId} debe existir`);
            assert.strictEqual(Number(comp.discrepancia_matematica || 0), 0, `CC #${ccId} discrepancia_matematica debe ser 0 (fue ${comp.discrepancia_matematica})`);
            console.log(`  CC #${ccId} (${comp.codigo}): saldo=${comp.saldo_actual}, discrepancia=${comp.discrepancia_matematica}, capas=${comp.capas.length}`);
        }
        console.log('✅ CASO 1 OK.');

        // ------------------------------------------------------------------
        // CASO 2: Fer 475 / CB-0055 — Devolución en Mantenimiento pendiente NC
        // ------------------------------------------------------------------
        console.log('\n--- CASO 2: Fer (475 / CB-0055) en Mantenimiento pendiente NC ---');
        const c2 = await pool.connect();
        try {
            await c2.query('BEGIN');

            const orRes = await c2.query(`
                INSERT INTO public.presupuestos (
                    id_presupuesto_ext, id_cliente, fecha, tipo_comprobante, estado, estado_logistico,
                    origen_numero_factura, origen_punto_venta, fecha_entrega_real, activo
                ) VALUES ('TEST-OR-FV-2', '475', '2026-12-25', 'Orden de Retiro', 'Orden de Retiro', 'INGRESADO_LOCAL',
                          '225', '32', '2026-12-25T15:00:00-03:00', TRUE)
                RETURNING id
            `);
            const orId = orRes.rows[0].id;

            const mmRes = await c2.query(`
                INSERT INTO public.mantenimiento_movimientos (
                    id_presupuesto_origen, articulo_numero, cantidad, usuario,
                    tipo_movimiento, estado, observaciones, fecha_movimiento
                ) VALUES ($1, 'MFSSPx5', 1, 'TEST_LAB', 'INGRESO', 'PENDIENTE', 'Retiro en Hoja de Ruta TEST', '2026-12-26T10:00:00-03:00')
                RETURNING id
            `, [orId]);
            const movMantId = mmRes.rows[0].id;

            // 2a. Estado PENDIENTE_GENERAR_NC
            const comp2a = await composicionSaldoService.calcularComposicionSaldo(59, c2);
            const sim2a = await salvavidasService.calcularSimulacionCuenta(59, { persistir_sombra: false }, c2);
            assert.strictEqual(comp2a.devoluciones_pendientes_nc.tiene_pendientes, true, 'Debe detectar devolución pendiente NC');
            assert.strictEqual(sim2a.devoluciones_pendientes_nc.tiene_pendientes, true, 'Salvavidas debe propagar devoluciones_pendientes_nc');
            const item2a = comp2a.devoluciones_pendientes_nc.items.find(i => i.id_movimiento === movMantId);
            assert.ok(item2a, 'Debe incluir el movimiento simulado de MFSSPx5');
            assert.strictEqual(item2a.estado_nc, 'PENDIENTE_GENERAR_NC');
            assert.strictEqual(ymdAR(item2a.fecha_retiro), '2026-12-25');
            assert.strictEqual(round2(item2a.monto_estimado_con_iva), 66029.83, `Monto estimado debe ser 66029.83, fue ${item2a.monto_estimado_con_iva}`);
            console.log('  2a PENDIENTE_GENERAR_NC OK:', item2a.articulo_numero, item2a.monto_estimado_con_iva, ymdAR(item2a.fecha_retiro));

            // 2b. Estado BORRADOR_EN_FACTURACION
            const ncBorrRes = await c2.query(`
                INSERT INTO public.factura_facturas (
                    tipo_cbte, pto_vta, concepto, fecha_emision, cliente_id, doc_tipo, doc_nro,
                    condicion_iva_id, moneda, mon_cotiz, imp_neto, imp_iva, imp_trib, imp_total,
                    estado, presupuesto_id, factura_asociada_id, stock_descontado
                ) VALUES (3, 32, 1, '2026-12-29', 475, 80, '23202943659', 1, 'PES', 1,
                          54570.11, 11459.72, 0, 66029.83, 'BORRADOR', $1, 563, TRUE)
                RETURNING id
            `, [orId]);
            const ncBorrId = ncBorrRes.rows[0].id;

            await c2.query(`
                INSERT INTO public.mantenimiento_movimientos (
                    id_presupuesto_origen, articulo_numero, cantidad, usuario,
                    tipo_movimiento, estado, observaciones
                ) VALUES ($1, 'MFSSPx5', 1, 'SISTEMA', 'EMISION_NC', 'FINALIZADO', $2)
            `, [orId, `[NC Generada ID: ${ncBorrId}] [MovID: ${movMantId}] Emisión de NC Borrador. Cliente #475`]);

            const dev2b = await obtenerDevolucionesPendientesNCCliente(c2, {
                codigoBunkerCliente: 'CB-0055',
                lomasSoftId: '0475',
                saldoActual: 440078.94
            });
            const item2b = dev2b.items.find(i => i.id_movimiento === movMantId);
            assert.ok(item2b, 'Debe seguir detectándolo mientras la NC esté en BORRADOR');
            assert.strictEqual(item2b.estado_nc, 'BORRADOR_EN_FACTURACION');
            assert.strictEqual(item2b.nc_borrador_id, Number(ncBorrId));
            console.log('  2b BORRADOR_EN_FACTURACION OK: NC Borrador #' + ncBorrId);

            await c2.query('ROLLBACK');
        } catch (err) {
            await c2.query('ROLLBACK');
            throw err;
        } finally {
            c2.release();
        }
        console.log('✅ CASO 2 OK.');

        // ------------------------------------------------------------------
        // CASO 3: Fer 475 — Emisión NC días después sobre Factura 563 abierta (Etapa 4)
        // ------------------------------------------------------------------
        console.log('\n--- CASO 3: Fer (475) NC emitida 29/12 s/ Factura 563 abierta (retiro 25/12) ---');
        const c3 = await pool.connect();
        try {
            await c3.query('BEGIN');

            const sim3Antes = await salvavidasService.calcularSimulacionCuenta(59, {
                fechaCorte: '2027-01-08',
                persistir_sombra: false
            }, c3);
            const cap563Antes = round2(sim3Antes.capas_simuladas.find(c => String(c.comprobante_id) === '563').capital_pendiente);
            const cap513Antes = round2(sim3Antes.capas_simuladas.find(c => String(c.comprobante_id) === '513').capital_pendiente);
            const cap563Esperado = round2(cap563Antes - 66029.83);

            const orRes = await c3.query(`
                INSERT INTO public.presupuestos (
                    id_presupuesto_ext, id_cliente, fecha, tipo_comprobante, estado, estado_logistico,
                    origen_numero_factura, origen_punto_venta, fecha_entrega_real, activo
                ) VALUES ('TEST-OR-FV-3', '475', '2026-12-25', 'Orden de Retiro', 'Conciliado', 'INGRESADO_LOCAL',
                          '225', '32', '2026-12-25T15:00:00-03:00', TRUE)
                RETURNING id
            `);
            const orId = orRes.rows[0].id;

            const mmRes = await c3.query(`
                INSERT INTO public.mantenimiento_movimientos (
                    id_presupuesto_origen, articulo_numero, cantidad, usuario,
                    tipo_movimiento, estado, observaciones, fecha_movimiento
                ) VALUES ($1, 'MFSSPx5', 1, 'TEST_LAB', 'INGRESO', 'CONCILIADO', 'Retiro en Hoja de Ruta TEST', '2026-12-26T10:00:00-03:00')
                RETURNING id
            `, [orId]);
            const movMantId = mmRes.rows[0].id;

            const ncRes = await c3.query(`
                INSERT INTO public.factura_facturas (
                    tipo_cbte, pto_vta, cbte_nro, concepto, fecha_emision, cliente_id, doc_tipo, doc_nro,
                    condicion_iva_id, moneda, mon_cotiz, imp_neto, imp_iva, imp_trib, imp_total,
                    cae, resultado, estado, presupuesto_id, factura_asociada_id, stock_descontado
                ) VALUES (3, 32, 99991, 1, '2026-12-29', 475, 80, '23202943659', 1, 'PES', 1,
                          54570.11, 11459.72, 0, 66029.83, '79999000000001', 'A', 'APROBADA', $1, 563, TRUE)
                RETURNING *
            `, [orId]);
            const ncRow = ncRes.rows[0];

            await c3.query(`
                INSERT INTO public.mantenimiento_movimientos (
                    id_presupuesto_origen, articulo_numero, cantidad, usuario,
                    tipo_movimiento, estado, observaciones
                ) VALUES ($1, 'MFSSPx5', 1, 'SISTEMA', 'EMISION_NC', 'FINALIZADO', $2)
            `, [orId, `[NC Generada ID: ${ncRow.id}] [MovID: ${movMantId}] Emisión NC TEST. Cliente #475`]);

            await ccFacturacionService.registrarFactura(ncRow, c3);

            const movCcRes = await c3.query(`
                SELECT id, fecha_movimiento, metadatos
                FROM public.factura_cuenta_corriente_movimientos
                WHERE cuenta_corriente_id = 59 AND comprobante_id = $1
            `, [String(ncRow.id)]);
            assert.strictEqual(movCcRes.rows.length, 1);
            const movCc = movCcRes.rows[0];
            assert.strictEqual(ymdAR(movCc.fecha_movimiento), '2026-12-29', 'fecha_movimiento fiscal debe mantenerse en 2026-12-29');
            assert.strictEqual(ymdAR(movCc.metadatos.fecha_valor_retiro), '2026-12-25', 'metadatos.fecha_valor_retiro debe ser 2026-12-25');
            assert.strictEqual(movCc.metadatos.tipo_fecha_valor_retiro, 'RETIRO_HOJA_RUTA');

            const sim3 = await salvavidasService.calcularSimulacionCuenta(59, {
                fechaCorte: '2027-01-08',
                persistir_sombra: false
            }, c3);
            const comp3 = await composicionSaldoService.calcularComposicionSaldo(59, c3, { fechaCorte: '2027-01-08' });

            const capa563 = sim3.capas_simuladas.find(c => String(c.comprobante_id) === '563');
            const capa513 = sim3.capas_simuladas.find(c => String(c.comprobante_id) === '513');
            assert.ok(capa563 && capa513);
            assert.strictEqual(round2(capa563.capital_pendiente), cap563Esperado, `Factura 563 debe quedar en ${cap563Esperado}, quedó ${capa563.capital_pendiente}`);
            assert.strictEqual(round2(capa513.capital_pendiente), cap513Antes, `Factura 513 no debe verse afectada`);

            const esperadoIntNeto563 = round2(cap563Esperado * 0.001 * capa563.dias_asistencia_efectiva);
            assert.strictEqual(round2(capa563.interes_financiacion), esperadoIntNeto563, 'Financiación de 563 debe correr solo sobre capital remanente (sin los $66.029,83 devueltos)');

            const trazaPago563 = capa563.pagos_aplicados.find(p => String(p.pago_mov_id) === String(movCc.id));
            assert.ok(trazaPago563, 'pagos_aplicados de Factura 563 debe incluir la NC');
            assert.strictEqual(trazaPago563.es_nota_credito, true);
            assert.strictEqual(trazaPago563.imputacion_directa_factura_asociada, true);
            assert.strictEqual(ymdAR(trazaPago563.fecha_valor_retiro), '2026-12-25');

            const impMovNc = comp3.imputaciones_por_movimiento[String(movCc.id)];
            assert.ok(impMovNc && impMovNc.detalles_comprobantes.length === 1, 'imputaciones_por_movimiento de la NC debe contener el detalle');
            assert.strictEqual(comp3.devoluciones_pendientes_nc.tiene_pendientes, false, 'No debe quedar devolución pendiente tras aprobar la NC');
            assert.strictEqual(comp3.discrepancia_matematica, 0);

            console.log(`  Factura 563 cap_pend=${capa563.capital_pendiente}, dias=${capa563.dias_asistencia_efectiva}, fin_neta=${capa563.interes_financiacion} (esperado=${esperadoIntNeto563})`);
            console.log(`  Factura 513 cap_pend=${capa513.capital_pendiente} intacta, discrepancia=${comp3.discrepancia_matematica}`);
            await c3.query('ROLLBACK');
        } catch (err) {
            await c3.query('ROLLBACK');
            throw err;
        } finally {
            c3.release();
        }
        console.log('✅ CASO 3 OK.');

        // ------------------------------------------------------------------
        // CASO 4: Factura original ya saldada -> Fallback FIFO anclado a fecha_valor_retiro
        //         (sin quemar Comodín Anual cuando retiro fue Día 9 y emisión Día 13)
        // ------------------------------------------------------------------
        console.log('\n--- CASO 4: Fallback FIFO por NC (retiro Día 9, emisión Día 13 -> NO quema comodín) ---');
        const c4 = await pool.connect();
        try {
            await c4.query('BEGIN');

            // Crear nueva cuenta limpia aislada para probar la ventana exacta 9d vs 13d
            const cliTmpRes = await c4.query(`
                INSERT INTO public.bunker_clientes (
                    codigo_bunker_cliente, cliente_nombre, razon_social, lomas_soft_id,
                    cuit_cuil, condicion_iva, salvavidas_modo, salvavidas_cupo_cortesias_anual,
                    salvavidas_cortesias_usadas_anio, salvavidas_cortesias_anio
                ) VALUES ('CB-TEST-NCFV', 'Test Fecha Valor NC', 'Test Fecha Valor NC', '999888',
                          '20111222334', 'Responsable Inscripto', 'ACTIVO', 3, 0, 2026)
                RETURNING id
            `);
            assert.ok(cliTmpRes.rows[0].id);

            const ccTmpRes = await c4.query(`
                INSERT INTO public.factura_cuentas_corrientes (codigo_bunker_cliente, nombre_cuenta, moneda, saldo, saldo_apertura)
                VALUES ('CB-TEST-NCFV', 'Cuenta Principal', 'ARS', 0, 0)
                RETURNING id
            `);
            const ccTmpId = ccTmpRes.rows[0].id;

            // Factura 1 (entregada 2026-12-10, por $100.000) -> luego se paga completa el 2026-12-15
            const f1 = (await c4.query(`
                INSERT INTO public.factura_facturas (
                    tipo_cbte, pto_vta, cbte_nro, concepto, fecha_emision, emitida_en, cliente_id, doc_tipo, doc_nro,
                    condicion_iva_id, moneda, mon_cotiz, imp_neto, imp_iva, imp_trib, imp_total, cae, resultado, estado, stock_descontado
                ) VALUES (1, 32, 99901, 1, '2026-12-10', '2026-12-10T10:00:00-03:00', 999888, 80, '20111222334', 1, 'PES', 1,
                          82644.63, 17355.37, 0, 100000, '79999000000011', 'A', 'APROBADA', TRUE)
                RETURNING *
            `)).rows[0];
            await ccFacturacionService.registrarFactura(f1, c4);

            // Factura 2 (entregada 2026-12-16, por $50.000) -> Día 9 el 2026-12-25, Día 13 el 2026-12-29
            const f2 = (await c4.query(`
                INSERT INTO public.factura_facturas (
                    tipo_cbte, pto_vta, cbte_nro, concepto, fecha_emision, emitida_en, cliente_id, doc_tipo, doc_nro,
                    condicion_iva_id, moneda, mon_cotiz, imp_neto, imp_iva, imp_trib, imp_total, cae, resultado, estado, stock_descontado
                ) VALUES (1, 32, 99902, 1, '2026-12-16', '2026-12-16T10:00:00-03:00', 999888, 80, '20111222334', 1, 'PES', 1,
                          41322.31, 8677.69, 0, 50000, '79999000000012', 'A', 'APROBADA', TRUE)
                RETURNING *
            `)).rows[0];
            await ccFacturacionService.registrarFactura(f2, c4);

            // Pago total de Factura 1 el 2026-12-15
            await c4.query(`
                INSERT INTO public.factura_cuenta_corriente_movimientos (
                    cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                    tipo_comprobante, descripcion, fecha_movimiento
                ) VALUES ($1, 'CREDITO', 100000, 50000, 'COBRO_BANCARIO', 'Pago F1', '2026-12-15T12:00:00-03:00')
            `, [ccTmpId]);

            // Orden de Retiro vinculada a F1 retirada el 2026-12-25 por $50.000 (cierra F2 por FIFO!)
            const or4 = (await c4.query(`
                INSERT INTO public.presupuestos (
                    id_presupuesto_ext, id_cliente, fecha, tipo_comprobante, estado, estado_logistico,
                    origen_numero_factura, origen_punto_venta, fecha_entrega_real, activo
                ) VALUES ('TEST-OR-FV-4', '999888', '2026-12-25', 'Orden de Retiro', 'Conciliado', 'INGRESADO_LOCAL',
                          '99901', '32', '2026-12-25T15:00:00-03:00', TRUE)
                RETURNING id
            `)).rows[0].id;

            const nc4 = (await c4.query(`
                INSERT INTO public.factura_facturas (
                    tipo_cbte, pto_vta, cbte_nro, concepto, fecha_emision, emitida_en, cliente_id, doc_tipo, doc_nro,
                    condicion_iva_id, moneda, mon_cotiz, imp_neto, imp_iva, imp_trib, imp_total,
                    cae, resultado, estado, presupuesto_id, factura_asociada_id, stock_descontado
                ) VALUES (3, 32, 99903, 1, '2026-12-29', '2026-12-29T12:00:00-03:00', 999888, 80, '20111222334', 1, 'PES', 1,
                          41322.31, 8677.69, 0, 50000, '79999000000013', 'A', 'APROBADA', $1, $2, TRUE)
                RETURNING *
            `, [or4, f1.id])).rows[0];
            await ccFacturacionService.registrarFactura(nc4, c4);

            const comp4 = await composicionSaldoService.calcularComposicionSaldo(ccTmpId, c4, { fechaCorte: '2026-12-29' });
            assert.strictEqual(comp4.saldo_actual, 0, `Saldo final debe ser 0, fue ${comp4.saldo_actual}`);
            assert.strictEqual(comp4.comodines_usados_anio, 0, `La NC jamás debe consumir comodín anual (usados=${comp4.comodines_usados_anio})`);
            const f2Cancel = comp4.comprobantes_cancelados.find(x => String(x.comprobante_id) === String(f2.id));
            assert.ok(f2Cancel, 'Factura 2 debe figurar cancelada');
            assert.strictEqual(f2Cancel.uso_comodin, false);
            assert.strictEqual(f2Cancel.dias_al_cancelar, 9, `Factura 2 debe cerrarse al Día 9 (2026-12-25 retiro), se cerró al Día ${f2Cancel.dias_al_cancelar}`);
            assert.strictEqual(f2Cancel.tramo_cancelacion, 'GRACIA_NATURAL');
            console.log(`  F2 cancelada en día ${f2Cancel.dias_al_cancelar} (${f2Cancel.tramo_cancelacion}), comodines usados: ${comp4.comodines_usados_anio}`);

            await c4.query('ROLLBACK');
        } catch (err) {
            await c4.query('ROLLBACK');
            throw err;
        } finally {
            c4.release();
        }
        console.log('✅ CASO 4 OK.');

        // ------------------------------------------------------------------
        // Invariancia Regla N° 0 (bunker_lista_articulos)
        // ------------------------------------------------------------------
        const r0Despues = (await pool.query(`
            SELECT COUNT(*)::int AS filas,
                   COALESCE(SUM(COALESCE(precio_final, 0)), 0)::numeric(18,4) AS suma_precio_final
            FROM public.bunker_lista_articulos
        `)).rows[0];
        assert.strictEqual(r0Antes.filas, r0Despues.filas, 'Regla N° 0: filas de bunker_lista_articulos deben permanecer idénticas');
        assert.strictEqual(r0Antes.suma_precio_final, r0Despues.suma_precio_final, 'Regla N° 0: suma_precio_final debe permanecer idéntica');

        console.log('\n🎉 TODOS LOS CASOS PASARON AL 100% — Regla N° 0 intacta.');
    } finally {
        await pool.end();
    }
}

run().catch(err => {
    console.error('❌ FALLO EN VERIFICACIÓN:', err);
    process.exit(1);
});
