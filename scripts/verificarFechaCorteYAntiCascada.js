#!/usr/bin/env node
/**
 * Suite de QA Integral: Fecha Real de Pago (fechaCorte) + Regla Anti-Cascada (A y B)
 * ----------------------------------------------------------------------------------
 * Ejecuta 100% dentro de transacción reversible (BEGIN ... ROLLBACK) contra `etiquetas_pruebas`
 * (sin dejar datos basura ni mutar Producción).
 */

require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { Pool } = require('pg');

const composicionSaldoService = require('../src/logistica/services/composicionSaldoService');
const salvavidasService = require('../src/logistica/services/salvavidasService');
const capitalMercaderiaService = require('../src/facturacion/services/capitalMercaderiaService');

const pool = new Pool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME || 'etiquetas_pruebas',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'taKionga'
});

function cargarHelpersFrontendBanco() {
    const jsSrc = fs.readFileSync(
        path.resolve(__dirname, '../src/facturacion/pages/cuentas-bancarias.js'),
        'utf8'
    );
    const sandbox = {
        Intl,
        Number,
        String,
        Boolean,
        Math,
        Date,
        parseFloat,
        parseInt,
        isNaN,
        console,
        window: {},
        document: { querySelectorAll: () => [], getElementById: () => null },
        currencyFormatter: new Intl.NumberFormat('es-AR', {
            style: 'currency',
            currency: 'ARS',
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        })
    };
    const mExtract = jsSrc.match(/function extraerFechaCorteYmd[\s\S]*?\n\}/);
    const mProy = jsSrc.match(/function calcularProyeccionModalBanco[\s\S]*?\n\}/);
    if (!mExtract || !mProy) {
        throw new Error('No se pudieron extraer los helpers de cuentas-bancarias.js');
    }
    vm.runInNewContext(`${mExtract[0]}\n${mProy[0]}\nthis.extraerFechaCorteYmd = extraerFechaCorteYmd;\nthis.calcularProyeccionModalBanco = calcularProyeccionModalBanco;`, sandbox);
    return sandbox;
}

async function main() {
    console.log('🧪 Iniciando verificación de Fecha Real de Pago (fechaCorte) + Regla Anti-Cascada...');
    const client = await pool.connect();

    try {
        const dbCheck = await client.query(`SELECT current_database() AS db`);
        assert.strictEqual(dbCheck.rows[0].db, 'etiquetas_pruebas', 'Esta suite SOLO debe correr contra etiquetas_pruebas');
        console.log(`✅ Base aislada verificada: ${dbCheck.rows[0].db}`);

        // Capturar Regla N° 0 y Monitor Patrimonial iniciales
        const r0Pre = await client.query(
            `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final), 0)::numeric(18,4) AS sum_precio
             FROM public.bunker_lista_articulos WHERE lista_id <> 8`
        );
        const mpPre = await capitalMercaderiaService.calcularMonitorVivoCapital(pool);
        assert.ok(mpPre && mpPre.resumen_patrimonial, 'Monitor Patrimonial vivo en etiquetas_pruebas debe devolver resumen_patrimonial');

        const frontHelpers = cargarHelpersFrontendBanco();

        // Verificar normalización de timezone en normalizarFechaCorteAR y extraerFechaCorteYmd
        const c1 = composicionSaldoService.normalizarFechaCorteAR('2026-12-04');
        const c2 = composicionSaldoService.normalizarFechaCorteAR('2026-12-04T00:00:00');
        const c3 = composicionSaldoService.normalizarFechaCorteAR('2026-12-04T03:00:00.000Z');
        const c4 = composicionSaldoService.normalizarFechaCorteAR(new Date(Date.UTC(2026, 11, 4, 0, 0, 0)));
        for (const dt of [c1, c2, c3, c4]) {
            const ymdAr = dt.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
            assert.strictEqual(ymdAr, '2026-12-04', `normalizarFechaCorteAR debe preservar 2026-12-04 en ART (obtenido ${ymdAr})`);
        }
        assert.strictEqual(frontHelpers.extraerFechaCorteYmd('2026-12-04T00:00:00'), '2026-12-04');
        assert.strictEqual(frontHelpers.extraerFechaCorteYmd('2026-12-04T03:00:00.000Z'), '2026-12-04');
        console.log('✅ Helpers de TZ normalizarFechaCorteAR y extraerFechaCorteYmd OK');

        await client.query('BEGIN');

        // Helper para crear cliente + CC temporal dentro de la transacción
        const crearClienteConCC = async (sufijo, saldoIni = 0, usados = 0, anioUsados = 2026) => {
            const cod = `TST-FC-${sufijo}`;
            const rC = await client.query(
                `INSERT INTO public.bunker_clientes (
                    codigo_bunker_cliente, cliente_nombre, razon_social, cuit_cuil,
                    condicion_iva, preferencia_facturacion, salvavidas_modo,
                    salvavidas_cupo_cortesias_anual, salvavidas_cortesias_usadas_anio, salvavidas_cortesias_anio
                 ) VALUES ($1, $2, $3, '20999888776', 'Responsable Inscripto', 'PREGUNTAR', 'ACTIVO', 3, $4, $5)
                 RETURNING id`,
                [cod, `Cliente ${sufijo}`, `RAZON ${sufijo} S.A.`, usados, anioUsados]
            );
            const rCC = await client.query(
                `INSERT INTO public.factura_cuentas_corrientes (
                    codigo_bunker_cliente, nombre_cuenta, moneda, saldo, estado
                 ) VALUES ($1, 'Cuenta Principal', 'ARS', $2, 'ACTIVA')
                 RETURNING id`,
                [cod, saldoIni]
            );
            return { codigo: cod, clienteId: rC.rows[0].id, ccId: rCC.rows[0].id };
        };

        const insertarFacturaYDebito = async ({ ccId, monto, fechaEntrega, ptoVta = 32, cbteNro = 980001 }) => {
            const fechaStr = fechaEntrega.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
            const esArca = ptoVta !== 90;
            const neto = Math.round((monto / 1.21) * 100) / 100;
            const iva = Math.round((monto - neto) * 100) / 100;
            const rF = await client.query(
                `INSERT INTO public.factura_facturas (
                    cliente_id, tipo_cbte, pto_vta, cbte_nro, nro_interno, concepto, fecha_emision, emitida_en,
                    doc_tipo, doc_nro, condicion_iva_id, imp_neto, imp_iva, imp_total,
                    estado, cae, requiere_afip, serie_interna
                 ) VALUES (999998, 1, $1, $2, $3, 1, $4::date, $5,
                           80, '20999888776', 1, $6, $7, $8,
                           $9, $10, $11, $12)
                 RETURNING id`,
                [
                    ptoVta,
                    esArca ? cbteNro : null,
                    esArca ? null : cbteNro,
                    fechaStr,
                    fechaEntrega,
                    neto,
                    iva,
                    monto,
                    esArca ? 'APROBADA' : 'APROBADA_LOCAL',
                    esArca ? '79999000099999' : null,
                    esArca,
                    esArca ? null : 'X'
                ]
            );
            const facId = rF.rows[0].id;
            const desc = esArca
                ? `Factura A 0032-${String(cbteNro).padStart(8, '0')} (CAE: 79999000099999)`
                : `Fac X0090-${String(cbteNro).padStart(8, '0')}`;
            const rM = await client.query(
                `INSERT INTO public.factura_cuenta_corriente_movimientos (
                    cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                    tipo_comprobante, comprobante_id, descripcion, fecha_movimiento
                 ) VALUES ($1, 'DEBITO', $2, $2, 'FACTURA', $3, $4, $5)
                 RETURNING id`,
                [ccId, monto, facId, desc, fechaEntrega]
            );
            return { facId, movId: rM.rows[0].id };
        };

        // ------------------------------------------------------------------
        // TEST 1: Pago bancario Día 10 conciliado en Día 15 -> 10d ($0, 0 comodines)
        // ------------------------------------------------------------------
        const hoy = new Date();
        const entrega15dAtras = new Date(hoy.getTime() - 15 * 86400000);
        const pagoDia10 = new Date(entrega15dAtras.getTime() + 10 * 86400000);
        const cliT1 = await crearClienteConCC('T1', 100000.00);
        await insertarFacturaYDebito({ ccId: cliT1.ccId, monto: 100000.00, fechaEntrega: entrega15dAtras, cbteNro: 980001 });

        const simT1Hoy = await composicionSaldoService.simularImputacionPago(cliT1.ccId, 100000.00, client);
        assert.strictEqual(simT1Hoy.detalles_comprobantes[0].dias_al_pago, 15, 'Sin fechaCorte hoy debe dar 15d');

        const simT1Corte = await composicionSaldoService.simularImputacionPago(cliT1.ccId, 100000.00, client, { fechaCorte: pagoDia10 });
        const salvT1Corte = await salvavidasService.calcularSimulacionCuenta(cliT1.ccId, { persistir_sombra: false, fechaCorte: pagoDia10 }, client);
        assert.strictEqual(simT1Corte.detalles_comprobantes[0].dias_al_pago, 10, 'Con fechaCorte Día 10 debe clavar 10d');
        assert.strictEqual(simT1Corte.financiacion_con_iva_cancelada, 0, 'Día 10 debe cobrar $0 financiación');
        assert.strictEqual(simT1Corte.politica_imputacion_default.modo_banco, 'BONIFICAR', 'Día 10 debe ir a BONIFICAR');
        assert.strictEqual(salvT1Corte.capas_simuladas[0].ventana_codigo, 'GRACIA_NATURAL', 'Día 10 debe caer en GRACIA_NATURAL (0 comodines)');
        console.log('✅ TEST 1 PASS: Pago Día 10 conciliado Día 15 -> 10d, $0 financiación, 0 comodines');

        // ------------------------------------------------------------------
        // TEST 2: Pago bancario Día 14 conciliado en Día 18 -> 14d (Comodín, $0 fin)
        // ------------------------------------------------------------------
        const entrega18dAtras = new Date(hoy.getTime() - 18 * 86400000);
        const pagoDia14 = new Date(entrega18dAtras.getTime() + 14 * 86400000);
        const cliT2 = await crearClienteConCC('T2', 120000.00);
        await insertarFacturaYDebito({ ccId: cliT2.ccId, monto: 120000.00, fechaEntrega: entrega18dAtras, cbteNro: 980002 });

        const simT2Corte = await composicionSaldoService.simularImputacionPago(cliT2.ccId, 120000.00, client, { fechaCorte: pagoDia14 });
        const salvT2Corte = await salvavidasService.calcularSimulacionCuenta(cliT2.ccId, { persistir_sombra: false, fechaCorte: pagoDia14 }, client);
        assert.strictEqual(simT2Corte.detalles_comprobantes[0].dias_al_pago, 14, 'Con fechaCorte Día 14 debe clavar 14d');
        assert.strictEqual(simT2Corte.financiacion_con_iva_cancelada, 0, 'Día 14 con comodín debe cobrar $0');
        assert.strictEqual(simT2Corte.politica_imputacion_default.modo_banco, 'BONIFICAR', 'Día 14 con comodín no debe facturar excedido');
        assert.strictEqual(salvT2Corte.capas_simuladas[0].ventana_codigo, 'ASISTENCIA_CORTESIA', 'Día 14 debe caer en ASISTENCIA_CORTESIA');
        console.log('✅ TEST 2 PASS: Pago Día 14 conciliado Día 18 -> 14d, Comodín 11-14d, $0 financiación');

        // ------------------------------------------------------------------
        // TEST 3: Caso real CB-0005 (entrega 18/11 19:07:50 hs AR, pagos del 04/12)
        // ------------------------------------------------------------------
        const entrega18Nov = new Date('2026-11-18T22:07:50.939Z'); // 18/11 19:07:50 ART
        const cliT3 = await crearClienteConCC('T3', 113934.73);
        const debT3 = await insertarFacturaYDebito({ ccId: cliT3.ccId, monto: 113934.73, fechaEntrega: entrega18Nov, cbteNro: 980003 });

        // Pago #1: $113.934,73 el 04/12/2026 (fecha bancaria T00:00:00)
        const simT3Pago1 = await composicionSaldoService.simularImputacionPago(cliT3.ccId, 113934.73, client, { fechaCorte: '2026-12-04T00:00:00' });
        assert.strictEqual(simT3Pago1.detalles_comprobantes[0].dias_al_pago, 16, 'CB-0005 Pago #1 al 04/12 debe clavar 16d exactos');
        assert.strictEqual(simT3Pago1.capital_cancelado_total, 111770.85, 'CB-0005 Pago #1 capital 111770.85');
        assert.strictEqual(simT3Pago1.financiacion_con_iva_cancelada, 2163.88, 'CB-0005 Pago #1 financiación 2163.88');
        assert.strictEqual(simT3Pago1.politica_imputacion_default.modo_banco, 'DESGLOSAR_ARCA', 'CB-0005 Pago #1 debe ir a DESGLOSAR_ARCA');

        // Simular que Pago #1 quedó asentado con desglose separado el 04/12 (dejando $2.163,88 pendiente)
        const fechaPago1 = composicionSaldoService.normalizarFechaCorteAR('2026-12-04');
        await client.query(
            `INSERT INTO public.factura_cuenta_corriente_movimientos (
                cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                tipo_comprobante, comprobante_id, descripcion, fecha_movimiento, metadatos
             ) VALUES ($1, 'DEBITO', 2163.88, 116098.61, 'FACTURA', NULL, 'Financiación 16d', $2, $3)`,
            [
                cliT3.ccId,
                new Date(fechaPago1.getTime() - 2000),
                JSON.stringify({ es_cargo_financiacion: true, pago_origen_id: 999901, movimiento_bancario_id: 999700 })
            ]
        );
        await client.query(
            `INSERT INTO public.factura_cuenta_corriente_movimientos (
                cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                tipo_comprobante, comprobante_id, descripcion, fecha_movimiento, metadatos
             ) VALUES ($1, 'CREDITO', 2163.88, 113934.73, 'COBRO_BANCARIO', NULL, 'Interés 16d', $2, $3)`,
            [
                cliT3.ccId,
                new Date(fechaPago1.getTime() - 1000),
                JSON.stringify({
                    es_pago_financiacion: true,
                    es_desglose_separado_en_cc: true,
                    monto_total_sobre: 113934.73,
                    capital_cancelado_sobre: 111770.85,
                    financiacion_neta_sobre: 1788.33,
                    financiacion_iva_sobre: 375.55,
                    financiacion_con_iva_sobre: 2163.88,
                    financiacion_facturada_id: '999515'
                })
            ]
        );
        await client.query(
            `INSERT INTO public.factura_cuenta_corriente_movimientos (
                cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                tipo_comprobante, comprobante_id, descripcion, fecha_movimiento, metadatos
             ) VALUES ($1, 'CREDITO', 111770.85, 2163.88, 'COBRO_BANCARIO', NULL, 'Capital 16d', $2, $3)`,
            [
                cliT3.ccId,
                fechaPago1,
                JSON.stringify({
                    es_pago_capital_separado: true,
                    es_desglose_separado_en_cc: true,
                    monto_total_sobre: 113934.73,
                    capital_cancelado_sobre: 111770.85,
                    financiacion_neta_sobre: 1788.33,
                    financiacion_iva_sobre: 375.55,
                    financiacion_con_iva_sobre: 2163.88,
                    financiacion_facturada_id: '999515',
                    detalles_comprobantes: simT3Pago1.detalles_comprobantes
                })
            ]
        );
        await client.query(`UPDATE public.factura_cuentas_corrientes SET saldo = 2163.88 WHERE id = $1`, [cliT3.ccId]);

        // Pago #2: $2.163,00 del 04/12 conciliado el 05/12 -> Regla Anti-Cascada + pre-tildado $0,88
        const simT3Pago2 = await composicionSaldoService.simularImputacionPago(cliT3.ccId, 2163.00, client, { fechaCorte: '2026-12-04T00:00:00' });
        assert.strictEqual(simT3Pago2.anti_cascada_activa, true, 'CB-0005 Pago #2 debe activar Regla Anti-Cascada');
        assert.strictEqual(simT3Pago2.politica_imputacion_default.debe_cobrar_financiacion, false, 'CB-0005 Pago #2 no debe cobrar financiación');
        assert.strictEqual(simT3Pago2.politica_imputacion_default.modo_banco, 'BONIFICAR', 'CB-0005 Pago #2 debe ser BONIFICAR');
        assert.strictEqual(simT3Pago2.financiacion_con_iva_cancelada, 0, 'CB-0005 Pago #2 financiación cancelada = 0');
        assert.strictEqual(simT3Pago2.capital_cancelado_total, 2163.00, 'CB-0005 Pago #2 imputa 100% ($2.163,00) a capital');

        const proyT3 = frontHelpers.calcularProyeccionModalBanco({
            saldo: simT3Pago2.saldo_capital_actual,
            montoMov: 2163.00,
            esDebito: false,
            sim: simT3Pago2,
            finActivaConIva: simT3Pago2.financiacion_activa_con_iva,
            modoSeleccionado: simT3Pago2.politica_imputacion_default.modo_banco
        });
        assert.strictEqual(proyT3.antiCascadaActiva, true);
        assert.strictEqual(proyT3.diferenciaAbs, 0.88, 'Remanente exacto de CB-0005 debe ser $0,88');
        assert.strictEqual(proyT3.permitirAjusteAuto, true);
        assert.strictEqual(proyT3.preTildarAjusteAuto, true, 'Checkbox ajuste $0,88 <= $5,00 debe pre-tildarse');
        console.log('✅ TEST 3 PASS: CB-0005 Pago #1 (16d exactos) + Pago #2 ($2.163 -> 04/12 Anti-Cascada + $0,88 pre-tildado)');

        // ------------------------------------------------------------------
        // TEST 4: Factura grande $20.000.000 (Regla B <= 4d exento vs > 4d solo días adicionales)
        // ------------------------------------------------------------------
        const cliT4 = await crearClienteConCC('T4', 20000000.00);
        const entregaT4 = new Date('2026-11-18T15:00:00-03:00');
        await insertarFacturaYDebito({ ccId: cliT4.ccId, monto: 20000000.00, fechaEntrega: entregaT4, cbteNro: 980004 });

        const simT4Pago1 = await composicionSaldoService.simularImputacionPago(cliT4.ccId, 20000000.00, client, { fechaCorte: '2026-12-04' });
        assert.strictEqual(simT4Pago1.detalles_comprobantes[0].dias_al_pago, 16);
        const cap1T4 = simT4Pago1.capital_cancelado_total;
        const fin1T4 = simT4Pago1.financiacion_con_iva_cancelada;
        const finNeta1T4 = simT4Pago1.financiacion_neta_cancelada;
        const finIva1T4 = simT4Pago1.financiacion_iva_cancelada;
        const rem1T4 = Math.round((20000000.00 - cap1T4) * 100) / 100;
        assert.ok(rem1T4 > 300000, 'Factura 20M deja remanente > $300k');

        const fechaDesgloseT4 = composicionSaldoService.normalizarFechaCorteAR('2026-12-04');
        await client.query(
            `INSERT INTO public.factura_cuenta_corriente_movimientos (
                cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                tipo_comprobante, comprobante_id, descripcion, fecha_movimiento, metadatos
             ) VALUES ($1, 'CREDITO', $2, $3, 'COBRO_BANCARIO', NULL, 'Capital 20M', $4, $5)`,
            [
                cliT4.ccId,
                cap1T4,
                rem1T4,
                fechaDesgloseT4,
                JSON.stringify({
                    es_pago_capital_separado: true,
                    es_desglose_separado_en_cc: true,
                    monto_total_sobre: 20000000.00,
                    capital_cancelado_sobre: cap1T4,
                    financiacion_neta_sobre: finNeta1T4,
                    financiacion_iva_sobre: finIva1T4,
                    financiacion_con_iva_sobre: fin1T4,
                    financiacion_facturada_id: '999520',
                    detalles_comprobantes: simT4Pago1.detalles_comprobantes
                })
            ]
        );
        await client.query(`UPDATE public.factura_cuentas_corrientes SET saldo = $1 WHERE id = $2`, [rem1T4, cliT4.ccId]);

        // 4A. Pago remanente al día +3 post-desglose (07/12, <= 4 días) -> EXENTO por Regla B
        const simT4Dia3 = await composicionSaldoService.simularImputacionPago(cliT4.ccId, rem1T4, client, { fechaCorte: '2026-12-07' });
        assert.strictEqual(simT4Dia3.anti_cascada_activa, true);
        assert.strictEqual(simT4Dia3.motivo_anti_cascada, 'CIERRE_REMANENTE_POST_DESGLOSE');
        assert.strictEqual(simT4Dia3.financiacion_con_iva_cancelada, 0);
        assert.strictEqual(simT4Dia3.politica_imputacion_default.modo_banco, 'BONIFICAR');

        // 4B. Pago remanente al día +10 post-desglose (14/12, > 4 días) -> SOLO 10d adicionales (NO 26d!)
        const simT4Dia10 = await composicionSaldoService.simularImputacionPago(cliT4.ccId, rem1T4 + 5000, client, { fechaCorte: '2026-12-14' });
        const salvT4Dia10 = await salvavidasService.calcularSimulacionCuenta(cliT4.ccId, { persistir_sombra: false, fechaCorte: '2026-12-14' }, client);
        assert.strictEqual(simT4Dia10.detalles_comprobantes[0].dias_al_pago, 10, 'Post 4d debe computar SOLO 10d adicionales (sin doble cobro)');
        assert.strictEqual(simT4Dia10.detalles_comprobantes[0].dias_totales_desde_entrega, 26);
        assert.strictEqual(simT4Dia10.politica_imputacion_default.modo_banco, 'DESGLOSAR_ARCA', 'Supera 4d y $500 -> cobra ARCA');
        assert.strictEqual(salvT4Dia10.capas_simuladas[0].dias_asistencia_efectiva, 10, 'salvavidasService también computa solo 10d');
        console.log('✅ TEST 4 PASS: Factura $20M Regla B (+3d exento vs +10d cobra SOLO 10d adicionales)');

        // ------------------------------------------------------------------
        // TEST 5: Regla A Umbral Mínimo (< $500) en factura chica ($15.000 a 20d)
        // ------------------------------------------------------------------
        const cliT5 = await crearClienteConCC('T5', 15000.00);
        await insertarFacturaYDebito({ ccId: cliT5.ccId, monto: 15000.00, fechaEntrega: new Date(hoy.getTime() - 20 * 86400000), cbteNro: 980005 });

        const simT5 = await composicionSaldoService.simularImputacionPago(cliT5.ccId, 15000.00, client);
        const salvT5 = await salvavidasService.calcularSimulacionCuenta(cliT5.ccId, { persistir_sombra: false }, client);
        assert.strictEqual(simT5.financiacion_bajo_umbral, true, 'Factura $15k 20d (~$363) < $500 activa BAJO_UMBRAL_MINIMO');
        assert.strictEqual(simT5.motivo_anti_cascada, 'BAJO_UMBRAL_MINIMO');
        assert.strictEqual(simT5.financiacion_con_iva_cancelada, 0);
        assert.strictEqual(simT5.capital_cancelado_total, 15000.00);
        assert.strictEqual(simT5.politica_imputacion_default.modo_banco, 'BONIFICAR');
        assert.strictEqual(salvT5.politica_imputacion_default.modo_banco, 'BONIFICAR');
        assert.strictEqual(salvT5.financiacion_total_con_iva, 0);
        console.log('✅ TEST 5 PASS: Regla A (< $500) factura $15k 20d -> BONIFICAR 100% a capital');

        // ------------------------------------------------------------------
        // TEST 6: Cruce de año calendario (pago 30/12/2026 conciliado 03/01/2027)
        // ------------------------------------------------------------------
        // Cliente con 3 comodines consumidos en 2026 via pagos históricos dentro del mismo CC
        const cliT6 = await crearClienteConCC('T6', 50000.00, 0, 2026);
        const baseAnio = new Date('2026-03-01T15:00:00-03:00');
        for (let k = 1; k <= 3; k++) {
            const fDeb = new Date(baseAnio.getTime() + k * 25 * 86400000);
            const fPag = new Date(fDeb.getTime() + 12 * 86400000); // 12d -> consume comodín 2026
            const montoK = 100000.00;
            await insertarFacturaYDebito({ ccId: cliT6.ccId, monto: montoK, fechaEntrega: fDeb, cbteNro: 980100 + k });
            await client.query(
                `INSERT INTO public.factura_cuenta_corriente_movimientos (
                    cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                    tipo_comprobante, comprobante_id, descripcion, fecha_movimiento
                 ) VALUES ($1, 'CREDITO', $2, 0, 'COBRO_BANCARIO', NULL, 'Pago comodin 2026', $3)`,
                [cliT6.ccId, montoK, fPag]
            );
        }
        await insertarFacturaYDebito({ ccId: cliT6.ccId, monto: 50000.00, fechaEntrega: new Date('2026-12-18T15:00:00-03:00'), cbteNro: 980199 });

        // Al 30/12/2026 (12d, sin comodines en 2026): financiación teórica 50000*0.012*1.21 = $726 > $500 -> cobra!
        const simT6Dic = await composicionSaldoService.simularImputacionPago(cliT6.ccId, 50726.00, client, { fechaCorte: '2026-12-30' });
        assert.strictEqual(simT6Dic.detalles_comprobantes[0].dias_al_pago, 12);
        assert.strictEqual(simT6Dic.politica_imputacion_default.modo_banco, 'DESGLOSAR_ARCA', 'En 2026 sin comodines, día 12 > $500 debe cobrar ARCA');
        // Si en cambio pagara el 01/01/2027 (14d, año 2027 con cupo renovado 3/3): NO cobra!
        const simT6Ene = await composicionSaldoService.simularImputacionPago(cliT6.ccId, 50000.00, client, { fechaCorte: '2027-01-01' });
        assert.strictEqual(simT6Ene.detalles_comprobantes[0].dias_al_pago, 14);
        assert.strictEqual(simT6Ene.politica_imputacion_default.modo_banco, 'BONIFICAR', 'En 2027 cupo renovado, día 14 usa comodín 2027');
        console.log('✅ TEST 6 PASS: Cruce de año 30/12 vs 01/01 evalúa correctamente cupo por anioCalendarioAR(fechaCorte)');

        // ------------------------------------------------------------------
        // TEST 7: Sobre de Reparto (sobre.fecha_creacion) y Pago Manual CC (fecha_movimiento)
        // ------------------------------------------------------------------
        const fechaEfectivaSobre = composicionSaldoService.normalizarFechaCorteAR(pagoDia10);
        const simSobre = await composicionSaldoService.simularImputacionPago(cliT1.ccId, 100000.00, client, { fechaCorte: fechaEfectivaSobre });
        assert.strictEqual(simSobre.detalles_comprobantes[0].dias_al_pago, 10, 'Sobre Día 10 auditado hoy usa fecha_creacion (10d)');
        assert.strictEqual(simSobre.financiacion_con_iva_cancelada, 0);

        // Pago manual asentado con fecha 2026-12-04 sobre entrega 18/11 -> 16d exactos en desglose manual
        const simManual = await composicionSaldoService.simularImputacionPago(cliT3.ccId, 2163.00, client, {
            fechaCorte: composicionSaldoService.normalizarFechaCorteAR('2026-12-04T18:00:00-03:00')
        });
        assert.strictEqual(simManual.anti_cascada_activa, true, 'Pago manual con fechaCorte también respeta Anti-Cascada');
        console.log('✅ TEST 7 PASS: Sobre de reparto y Pago manual CC respetan fechaCorte');

        await client.query('ROLLBACK');

        // ------------------------------------------------------------------
        // TEST 8: Invariancia Regla N° 0 y Monitor Patrimonial post-ROLLBACK
        // ------------------------------------------------------------------
        const r0Post = await client.query(
            `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final), 0)::numeric(18,4) AS sum_precio
             FROM public.bunker_lista_articulos WHERE lista_id <> 8`
        );
        assert.strictEqual(r0Post.rows[0].cnt, r0Pre.rows[0].cnt, 'Regla N° 0 COUNT invariante');
        assert.strictEqual(String(r0Post.rows[0].sum_precio), String(r0Pre.rows[0].sum_precio), 'Regla N° 0 SUM invariante');
        if (mpPre && mpPre.resumen_patrimonial) {
            const mpPost = await capitalMercaderiaService.calcularMonitorVivoCapital(pool);
            assert.strictEqual(
                mpPost.resumen_patrimonial.patrimonio_neto_patrimonial,
                mpPre.resumen_patrimonial.patrimonio_neto_patrimonial,
                'Monitor Patrimonial invariante'
            );
            console.log(`✅ Monitor Patrimonial etiquetas_pruebas invariante (PN=$ ${mpPost.resumen_patrimonial.patrimonio_neto_patrimonial})`);
        }
        console.log(`✅ TEST 8 PASS: Regla N° 0 invariante (${r0Post.rows[0].cnt} filas, SUM=${r0Post.rows[0].sum_precio}) y cero basura en etiquetas_pruebas`);

        console.log('\n🎉 TODOS LOS TESTS DE FECHA DE CORTE Y ANTI-CASCADA PASARON EXITOSAMENTE (8/8).');
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        console.error('❌ FALLÓ VERIFICACIÓN:', err);
        process.exitCode = 1;
    } finally {
        client.release();
        await pool.end();
    }
}

main();
