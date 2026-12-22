#!/usr/bin/env node
/**
 * Verificación integral en Modo Laboratorio (`etiquetas_pruebas`) con BEGIN ... ROLLBACK
 * y 0 envíos externos:
 * 1. Selección automática determinista (`DESGLOSAR_ARCA` / `ARCA` / `APROBACION_ARCA` vs
 *    `DESGLOSAR_INTERNA` / `INTERNA` / `APROBACION_INTERNA` vs `BONIFICAR`) según `salvavidas_modo`
 *    y origen fiscal de las capas abiertas.
 * 2. Renderizado real del PDF de Recibo con saldo a favor negativo (`-4594.43`) sin imprimir
 *    "Cuenta al día ($ 0,00)" y mostrando "Saldo a favor del cliente".
 * 3. Formato de fecha `YYYYMMDD` en huso horario Argentina para asientos a las `23:59 ART`.
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const PDFDocument = require('pdfkit');

// Blindaje estricto: forzar Laboratorio ANTES de requerir pools/servicios
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.LAMDA_MODO_LABORATORIO = 'true';
if (!process.env.DB_PASSWORD) process.env.DB_PASSWORD = 'taKionga';

require('dotenv').config();
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.LAMDA_MODO_LABORATORIO = 'true';

if (process.env.DB_NAME !== 'etiquetas_pruebas') {
    console.error('❌ ABORTADO: Este verificador solo puede ejecutarse contra etiquetas_pruebas.');
    process.exit(1);
}

const { pool } = require('../src/logistica/config/database');
const composicionSaldoService = require('../src/logistica/services/composicionSaldoService');
const salvavidasService = require('../src/logistica/services/salvavidasService');
const cuentaCorrienteController = require('../src/logistica/controllers/cuentaCorrienteController');

/**
 * Extrae el texto legible de todos los streams FlateDecode de un Buffer PDF generado por PDFKit.
 * Decodifica literales PDF entre paréntesis (...) o hex <...> (PDFKit usa ambos según fuente/encoding).
 */
function extraerTextoPdf(pdfBuffer) {
    const raw = pdfBuffer.toString('latin1');
    const chunks = [];
    const reStream = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let m;
    while ((m = reStream.exec(raw)) !== null) {
        const compBuf = Buffer.from(m[1], 'latin1');
        let content = '';
        try {
            content = zlib.inflateSync(compBuf).toString('latin1');
        } catch (_) {
            content = m[1];
        }
        // Decodificar operadores Tj / TJ: strings literales (...) y strings hex <...>
        const tokens = content.match(/\((?:\\.|[^\\()])*\)|<[0-9a-fA-F]+>/g) || [];
        let line = '';
        for (const tok of tokens) {
            if (tok.startsWith('(')) {
                line += tok
                    .slice(1, -1)
                    .replace(/\\([()\\])/g, '$1')
                    .replace(/\\n/g, '\n')
                    .replace(/\\r/g, '\r');
            } else if (tok.startsWith('<') && tok.endsWith('>')) {
                const hex = tok.slice(1, -1);
                // PDFKit WinAnsi hex strings: 2 chars per byte (or 4 chars UTF-16BE if >00ff)
                if (hex.length % 2 === 0) {
                    const b = Buffer.from(hex, 'hex');
                    line += b.toString('latin1');
                }
            }
        }
        if (line.trim()) chunks.push(line);
    }
    return chunks.join('\n').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ');
}

async function run() {
    const client = await pool.connect();
    const codigoTest = `CB-TEST-${Date.now()}`;
    let clienteId = null;

    try {
        // Verificar que realmente estamos conectados a etiquetas_pruebas
        const dbCheck = await client.query('SELECT current_database() AS db');
        assert.strictEqual(dbCheck.rows[0].db, 'etiquetas_pruebas', 'Debe estar conectado a etiquetas_pruebas');
        console.log(`✅ Conectado exclusivamente a DB de Laboratorio: ${dbCheck.rows[0].db}`);

        await client.query('BEGIN');

        // Insertar cliente temporal para pruebas deterministas
        const resCli = await client.query(
            `INSERT INTO public.bunker_clientes (
                codigo_bunker_cliente, cliente_nombre, razon_social, cuit_cuil,
                condicion_iva, preferencia_facturacion, salvavidas_modo, salvavidas_cupo_cortesias_anual, salvavidas_cortesias_usadas_anio
             ) VALUES ($1, 'Test Financiacion Lab', 'TEST FINANCIACION LAB S.A.', '20111111112',
                       'Responsable Inscripto', 'PREGUNTAR', 'ACTIVO', 3, 0)
             RETURNING id`,
            [codigoTest]
        );
        clienteId = resCli.rows[0].id;

        const resCC = await client.query(
            `INSERT INTO public.factura_cuentas_corrientes (
                codigo_bunker_cliente, nombre_cuenta, moneda, saldo, estado
             ) VALUES ($1, 'Cuenta Principal', 'ARS', 100000.00, 'ACTIVA')
             RETURNING id`,
            [codigoTest]
        );
        const ccId = resCC.rows[0].id;

        const fechaVencida = new Date(Date.now() - 25 * 24 * 60 * 60 * 1000);

        // Factura A ARCA de prueba (sin emitir realmente, solo fila en DB dentro de BEGIN...ROLLBACK)
        // Se pasa emitida_en explícito con fecha vencida porque resolverPuntoCero prioriza f.emitida_en (default NOW())
        const resFacArca = await client.query(
            `INSERT INTO public.factura_facturas (
                cliente_id, tipo_cbte, pto_vta, cbte_nro, concepto, fecha_emision, emitida_en,
                doc_tipo, doc_nro, condicion_iva_id, imp_neto, imp_iva, imp_total,
                estado, cae, requiere_afip, serie_interna
             ) VALUES (999999, 1, 32, 999001, 1, $1::date, $2,
                       80, '20111111112', 1, 82644.63, 17355.37, 100000.00,
                       'APROBADA', '79999000000001', TRUE, NULL)
             RETURNING id`,
            [fechaVencida.toISOString().slice(0, 10), fechaVencida]
        );
        const facArcaId = resFacArca.rows[0].id;

        // Factura Interna X0090 de prueba
        const resFacInt = await client.query(
            `INSERT INTO public.factura_facturas (
                cliente_id, tipo_cbte, pto_vta, nro_interno, concepto, fecha_emision, emitida_en,
                doc_tipo, doc_nro, condicion_iva_id, imp_neto, imp_iva, imp_total,
                estado, cae, requiere_afip, serie_interna
             ) VALUES (999999, 6, 90, 999002, 1, $1::date, $2,
                       80, '20111111112', 1, 41322.31, 8677.69, 50000.00,
                       'APROBADA_LOCAL', NULL, FALSE, 'X')
             RETURNING id`,
            [fechaVencida.toISOString().slice(0, 10), fechaVencida]
        );
        const facIntId = resFacInt.rows[0].id;

        // ESCENARIO A: salvavidas_modo = ACTIVO + deuda ARCA (25 días)
        const resMovArca = await client.query(
            `INSERT INTO public.factura_cuenta_corriente_movimientos (
                cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                tipo_comprobante, comprobante_id, descripcion, fecha_movimiento
             ) VALUES ($1, 'DEBITO', 100000.00, 100000.00, 'FACTURA', $2, 'Factura A 0032-00999001 (CAE: 79999000000001)', $3)
             RETURNING id`,
            [ccId, facArcaId, fechaVencida]
        );
        const movArcaId = resMovArca.rows[0].id;

        const simA = await composicionSaldoService.simularImputacionPago(ccId, 103025.00, client);
        const salvA = await salvavidasService.calcularSimulacionCuenta(ccId, { persistir_sombra: false }, client);
        assert.strictEqual(simA.politica_imputacion_default.debe_cobrar_financiacion, true, 'Escenario A debe cobrar financiación');
        assert.strictEqual(simA.politica_imputacion_default.modo_banco, 'DESGLOSAR_ARCA', 'Escenario A banco debe ser DESGLOSAR_ARCA');
        assert.strictEqual(simA.politica_imputacion_default.modo_cc, 'ARCA', 'Escenario A CC debe ser ARCA');
        assert.strictEqual(simA.politica_imputacion_default.modo_efectivo, 'APROBACION_ARCA', 'Escenario A efectivo debe ser APROBACION_ARCA');
        assert.strictEqual(salvA.politica_imputacion_default.modo_banco, 'DESGLOSAR_ARCA', 'Escenario A salvavidas debe coincidir');
        console.log('✅ Escenario A (ACTIVO + deuda ARCA) -> DESGLOSAR_ARCA / ARCA / APROBACION_ARCA');

        // ESCENARIO B: salvavidas_modo = ACTIVO + deuda 100% Interna X0090 (25 días)
        await client.query(`DELETE FROM public.factura_cuenta_corriente_movimientos WHERE id = $1`, [movArcaId]);
        await client.query(`UPDATE public.factura_cuentas_corrientes SET saldo = 50000.00 WHERE id = $1`, [ccId]);
        await client.query(
            `INSERT INTO public.factura_cuenta_corriente_movimientos (
                cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                tipo_comprobante, comprobante_id, descripcion, fecha_movimiento
             ) VALUES ($1, 'DEBITO', 50000.00, 50000.00, 'FACTURA', $2, 'Fac X0090-00999002', $3)`,
            [ccId, facIntId, fechaVencida]
        );

        const simB = await composicionSaldoService.simularImputacionPago(ccId, 51512.50, client);
        const salvB = await salvavidasService.calcularSimulacionCuenta(ccId, { persistir_sombra: false }, client);
        assert.strictEqual(simB.politica_imputacion_default.debe_cobrar_financiacion, true, 'Escenario B debe cobrar financiación');
        assert.strictEqual(simB.politica_imputacion_default.modo_banco, 'DESGLOSAR_INTERNA', 'Escenario B banco debe ser DESGLOSAR_INTERNA');
        assert.strictEqual(simB.politica_imputacion_default.modo_cc, 'INTERNA', 'Escenario B CC debe ser INTERNA');
        assert.strictEqual(simB.politica_imputacion_default.modo_efectivo, 'APROBACION_INTERNA', 'Escenario B efectivo debe ser APROBACION_INTERNA');
        assert.strictEqual(salvB.politica_imputacion_default.modo_banco, 'DESGLOSAR_INTERNA', 'Escenario B salvavidas debe coincidir');
        console.log('✅ Escenario B (ACTIVO + deuda 100% Interna X) -> DESGLOSAR_INTERNA / INTERNA / APROBACION_INTERNA');

        // ESCENARIO C: salvavidas_modo = ACTIVO + deuda mixta (Interna X + ARCA) -> prioriza ARCA
        await client.query(`UPDATE public.factura_cuentas_corrientes SET saldo = 150000.00 WHERE id = $1`, [ccId]);
        await client.query(
            `INSERT INTO public.factura_cuenta_corriente_movimientos (
                cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                tipo_comprobante, comprobante_id, descripcion, fecha_movimiento
             ) VALUES ($1, 'DEBITO', 100000.00, 150000.00, 'FACTURA', $2, 'Factura A 0032-00999001 (CAE: 79999000000001)', $3)`,
            [ccId, facArcaId, fechaVencida]
        );

        const simC = await composicionSaldoService.simularImputacionPago(ccId, 154537.50, client);
        assert.strictEqual(simC.politica_imputacion_default.modo_banco, 'DESGLOSAR_ARCA', 'Escenario C deuda mixta debe priorizar DESGLOSAR_ARCA');
        assert.strictEqual(simC.politica_imputacion_default.modo_cc, 'ARCA', 'Escenario C deuda mixta debe priorizar ARCA');
        assert.strictEqual(simC.politica_imputacion_default.modo_efectivo, 'APROBACION_ARCA', 'Escenario C deuda mixta debe priorizar APROBACION_ARCA');
        console.log('✅ Escenario C (ACTIVO + deuda mixta Interna+ARCA) -> prioriza ARCA');

        // ESCENARIO D: salvavidas_modo = HEREDAR_LISTA / SOMBRA -> mantiene BONIFICAR por defecto
        for (const modoNoActivo of ['HEREDAR_LISTA', 'SOMBRA']) {
            await client.query(`UPDATE public.bunker_clientes SET salvavidas_modo = $1 WHERE id = $2`, [modoNoActivo, clienteId]);
            const simD = await composicionSaldoService.simularImputacionPago(ccId, 150000.00, client);
            const salvD = await salvavidasService.calcularSimulacionCuenta(ccId, { persistir_sombra: false }, client);
            assert.strictEqual(simD.politica_imputacion_default.debe_cobrar_financiacion, false, `${modoNoActivo} no debe forzar cobro`);
            assert.strictEqual(simD.politica_imputacion_default.modo_banco, 'BONIFICAR', `${modoNoActivo} banco debe ser BONIFICAR`);
            assert.strictEqual(simD.politica_imputacion_default.modo_cc, 'BONIFICAR', `${modoNoActivo} CC debe ser BONIFICAR`);
            assert.strictEqual(simD.politica_imputacion_default.modo_efectivo, 'BONIFICAR', `${modoNoActivo} efectivo debe ser BONIFICAR`);
            assert.strictEqual(salvD.politica_imputacion_default.modo_banco, 'BONIFICAR', `${modoNoActivo} salvavidas debe ser BONIFICAR`);
        }
        console.log('✅ Escenario D (HEREDAR_LISTA y SOMBRA) -> mantiene BONIFICAR por defecto');

        await client.query('ROLLBACK');
        console.log('✅ ROLLBACK ejecutado: 0 registros modificados en etiquetas_pruebas');

        // Verificar que el cliente temporal no existe tras ROLLBACK
        const checkGone = await client.query(`SELECT COUNT(*)::int AS cnt FROM public.bunker_clientes WHERE codigo_bunker_cliente = $1`, [codigoTest]);
        assert.strictEqual(checkGone.rows[0].cnt, 0, 'El ROLLBACK debe eliminar el cliente temporal');

        // PRUEBA 2: Fecha en huso horario Argentina para 23:59 ART (que en UTC es día siguiente 02:59Z)
        const { formatearFechaArchivoArgentina, dibujarReciboPDF, dibujarPoliticasFinanciacionPDF } = cuentaCorrienteController._testHelpers;
        assert.strictEqual(formatearFechaArchivoArgentina('2026-12-01T23:59:00-03:00'), '20261201', '23:59 ART debe formatear 20261201');
        assert.strictEqual(formatearFechaArchivoArgentina('2026-12-02T02:59:00.000Z'), '20261201', '02:59Z (=23:59 ART) debe formatear 20261201');
        console.log('✅ Prueba fecha Argentina 23:59 ART -> 20261201 (nunca 20261202)');

        const renderConSpy = (drawFn, margins, ...args) => new Promise((resolve, reject) => {
            const doc = new PDFDocument({ size: 'A4', margins });
            const chunks = [];
            const calls = [];
            const rects = [];
            let pages = 1;
            doc.on('pageAdded', () => { pages++; });
            const origText = doc.text.bind(doc);
            const origRoundedRect = doc.roundedRect.bind(doc);
            doc.text = function (str, x, y, opts) {
                const startY = typeof y === 'number' ? y : doc.y;
                const res = origText(str, x, y, opts);
                calls.push({
                    x: typeof x === 'number' ? Math.round(x * 10) / 10 : null,
                    y: Math.round(startY * 10) / 10,
                    endY: Math.round(doc.y * 10) / 10,
                    text: String(str)
                });
                return res;
            };
            doc.roundedRect = function (x, y, w, h, r) {
                rects.push({
                    x: Math.round(x * 10) / 10,
                    y: Math.round(y * 10) / 10,
                    w: Math.round(w * 10) / 10,
                    h: Math.round(h * 10) / 10,
                    bottom: Math.round((y + h) * 10) / 10
                });
                return origRoundedRect(x, y, w, h, r);
            };
            doc.on('data', c => chunks.push(c));
            doc.on('end', () => {
                const buf = Buffer.concat(chunks);
                resolve({ buf, pages, calls, rects, text: extraerTextoPdf(buf) });
            });
            doc.on('error', reject);
            drawFn(doc, ...args);
            doc.end();
        });

        const renderReciboBuffer = (mov) => renderConSpy(
            dibujarReciboPDF,
            { top: 40, bottom: 25, left: 40, right: 40 },
            mov
        );
        const renderPoliticasBuffer = (ctx) => renderConSpy(
            dibujarPoliticasFinanciacionPDF,
            { top: 32, bottom: 22, left: 38, right: 38 },
            ctx
        );

        // PRUEBA 3: Renderizado real del PDF de Recibo con saldo a favor (-4594.43) y bonificación
        const movFavor = {
            id: 894,
            cuenta_corriente_id: 59,
            tipo_movimiento: 'CREDITO',
            monto: '186000.00',
            saldo_resultante: '-4594.43',
            saldo_actual: '-4594.43',
            tipo_comprobante: 'COBRO_BANCARIO',
            descripcion: 'Cobro Bancario Galicia [Mov: 71686]',
            fecha_movimiento: '2026-12-01T23:59:00-03:00',
            codigo_bunker_cliente: 'CB-0055',
            razon_social: 'DI PIETRO, FERNANDO ADRIAN',
            cuit: '23202943659',
            metadatos: {
                tipo_pago: 'Transferencia Bancaria',
                nro_operacion: '71686',
                movimiento_bancario_id: 71686,
                financiacion_bonificada: true,
                financiacion_bonificada_con_iva: 4172.93
            },
            salvavidas_info: {
                reglas_aplicadas: { habilitado: true, tasa_servicio_financiero: 3, cortesias_disponibles_anio: 2, cupo_cortesias_anual: 3 },
                financiacion_total_con_iva: 0,
                saldo_total_proyectado_con_iva: -4594.43,
                comprobantes: [],
                imputaciones_por_movimiento: {
                    '894': {
                        tiene_financiacion_imputada: false,
                        tiene_financiacion_bonificada: true,
                        financiacion_bonificada_neta: 3448.70,
                        financiacion_bonificada_iva: 724.23,
                        financiacion_bonificada_con_iva: 4172.93,
                        detalles_comprobantes: [{
                            comprobante_descripcion: 'Factura A 0032-00000176',
                            dias_al_pago: 19,
                            con_financiacion_bonificada: true
                        }]
                    }
                }
            }
        };

        const spyFavor = await renderReciboBuffer(movFavor);
        const txtFavor = spyFavor.text;
        const joinedFavor = spyFavor.calls.map(c => c.text).join(' ');
        assert.strictEqual(spyFavor.pages, 1, 'Recibo saldo a favor debe entrar en 1 página A4');
        assert.ok(txtFavor.includes('SALDO A FAVOR RESULTANTE'), 'PDF saldo a favor debe mostrar título SALDO A FAVOR RESULTANTE');
        assert.ok(txtFavor.includes('Saldo a favor del cliente'), 'PDF saldo a favor debe incluir "Saldo a favor del cliente"');
        assert.ok(txtFavor.includes('4.594,43'), 'PDF saldo a favor debe incluir 4.594,43');
        assert.ok(!txtFavor.includes('Cuenta al d'), 'PDF saldo a favor NO debe imprimir "Cuenta al día ($ 0,00)"');
        assert.ok(!joinedFavor.includes('saldada en $ 0,00'), 'PDF saldo a favor NO debe imprimir "saldada en $ 0,00"');
        assert.ok(joinedFavor.includes('Saldo a favor del cliente'), 'PDF saldo a favor debe informar saldo a favor');
        assert.ok(!joinedFavor.includes('Salvavidas') && !joinedFavor.includes('Trimestral') && !joinedFavor.includes('Sombra'), 'PDF saldo a favor no debe contener jerga interna');
        assert.ok(txtFavor.includes('1/12/2026') || txtFavor.includes('01/12/2026'), 'PDF debe mostrar fecha de emisión 01/12/2026 en ART');
        console.log('✅ Prueba 0475/CB-0055 Recibo saldo a favor (-$4.594,43): muestra "Saldo a favor del cliente" y NO muestra "$ 0,00"');

        // PRUEBA 4: Control saldo exactamente en cero ($0,00) + PDF Políticas 0475 / BONIFICAR
        const movCero = {
            ...movFavor,
            id: 895,
            saldo_resultante: '0.00',
            saldo_actual: '0.00',
            salvavidas_info: {
                ...movFavor.salvavidas_info,
                saldo_total_proyectado_con_iva: 0,
                imputaciones_por_movimiento: {
                    '895': movFavor.salvavidas_info.imputaciones_por_movimiento['894']
                }
            }
        };
        const spyCero = await renderReciboBuffer(movCero);
        const txtCero = spyCero.text;
        const joinedCero = spyCero.calls.map(c => c.text).join(' ');
        assert.strictEqual(spyCero.pages, 1, 'Recibo en cero debe entrar en 1 página A4');
        assert.ok(txtCero.includes('SALDO DE CUENTA RESULTANTE'), 'PDF en cero debe mostrar título SALDO DE CUENTA RESULTANTE');
        assert.ok(txtCero.includes('Cuenta al d') && txtCero.includes('0,00'), 'PDF en cero debe mostrar "Cuenta al día ($ 0,00)"');
        assert.ok(joinedCero.includes('Cuenta al día ($ 0,00)'), 'PDF en cero debe informar "Cuenta al día ($ 0,00)"');
        assert.ok(!joinedCero.includes('Salvavidas') && !joinedCero.includes('Trimestral'), 'PDF en cero no debe mostrar jerga interna');

        const spyPol475 = await renderPoliticasBuffer({
            cc: { id: 59, codigo_bunker_cliente: 'CB-0055', razon_social: 'DI PIETRO, FERNANDO ADRIAN', cliente_nombre: 'DI PIETRO, FERNANDO ADRIAN', cuit: '23202943659', saldo: -4594.43 },
            movActual: { id: 894, monto: '186000.00' },
            comp: {
                saldo_actual: -4594.43,
                salvavidas_modo: 'ACTIVO',
                financiacion_historica_bonificada_total: 9172.93,
                pagos_con_financiacion_bonificada: [
                    { pago_mov_id: 700, capital_cancelado_total: 150000, financiacion_bonificada_con_iva: 5000.00, detalles_comprobantes: [{ comprobante_descripcion: 'Factura A 0032-00000150', dias_al_pago: 18, con_financiacion_bonificada: true }] },
                    { pago_mov_id: 894, capital_cancelado_total: 181405.57, financiacion_bonificada_neta: 3448.70, financiacion_bonificada_iva: 724.23, financiacion_bonificada_con_iva: 4172.93, tiene_financiacion_bonificada: true, detalles_comprobantes: [{ comprobante_descripcion: 'Factura A 0032-00000176', dias_al_pago: 19, con_financiacion_bonificada: true }] }
                ],
                imputaciones_por_movimiento: {
                    '894': {
                        pago_mov_id: 894, capital_cancelado_total: 181405.57, tiene_financiacion_bonificada: true,
                        financiacion_bonificada_neta: 3448.70, financiacion_bonificada_iva: 724.23, financiacion_bonificada_con_iva: 4172.93,
                        detalles_comprobantes: [{ comprobante_descripcion: 'Factura A 0032-00000176', dias_al_pago: 19, con_financiacion_bonificada: true }]
                    }
                }
            },
            salv: { reglas_aplicadas: { salvavidas_modo: 'ACTIVO', cortesias_disponibles_anio: 2, cupo_cortesias_anual: 3 }, financiacion_total_con_iva: 0, capas_simuladas: [] }
        });
        assert.strictEqual(spyPol475.pages, 1, 'PDF Políticas 0475 debe entrar en 1 página A4');
        const txtPol475 = spyPol475.calls.map(c => c.text).join(' ');
        assert.ok(txtPol475.includes('BONIFICACIÓN 100% APLICADA HOY'), 'PDF Políticas 0475 debe incluir título de bonificación');
        assert.ok(txtPol475.includes('4.172,93 BONIFICADOS'), 'PDF Políticas 0475 debe mostrar el monto bonificado HOY (4.172,93) y no el acumulado (9.172,93)');
        assert.ok(!txtPol475.includes('9.172,93'), 'PDF Políticas 0475 NO debe mezclar el acumulado histórico (9.172,93)');
        assert.ok(txtPol475.includes('SALDO A FAVOR') && txtPol475.includes('4.594,43'), 'PDF Políticas 0475 debe reflejar el saldo a favor resultante');
        assert.ok(!/trimestral|1 cada 3/i.test(txtPol475), 'PDF Políticas 0475 no debe mencionar trimestral ni 1 cada 3 meses');
        assert.ok(/a[ñn]o calendario/i.test(txtPol475), 'PDF Políticas 0475 debe aclarar comodines por año calendario');
        const caseRect475 = spyPol475.rects[spyPol475.rects.length - 4];
        const bottomRect475 = spyPol475.rects[spyPol475.rects.length - 1];
        const bulletCall475 = spyPol475.calls.find(c => c.text.includes('se calculó una financiación de'));
        const pieCall475 = spyPol475.calls.find(c => c.text.includes('Administración y Finanzas LAMDA'));
        assert.ok(bulletCall475 && bulletCall475.endY <= bottomRect475.y, `PDF Políticas 0475 sin solapamiento bullet->caja inferior (${bulletCall475?.endY} <= ${bottomRect475.y})`);
        const insideBottom475 = spyPol475.calls.filter(c => c.y >= bottomRect475.y && c.y < pieCall475.y);
        assert.ok(insideBottom475.every(c => c.endY <= bottomRect475.bottom && c.endY <= caseRect475.bottom), 'PDF Políticas 0475 textos deben quedar dentro de sus cajas');
        assert.ok(caseRect475.bottom < pieCall475.y, 'PDF Políticas 0475 caja inferior debe terminar antes del pie');
        console.log('✅ Prueba 0475/CB-0055 BONIFICAR ($0,00 y Políticas): montos exactos y 0 solapamientos geométricos');

        // PRUEBA 5: Escenario 0034 (CB-0005 - Sucesión de Ricabarra / Sopresatta) / DESGLOSAR_ARCA en Borrador (solo lectura sobre etiquetas_pruebas)
        await client.query('BEGIN TRANSACTION READ ONLY');
        const ccCb0005Res = await client.query(`SELECT id, saldo FROM public.factura_cuentas_corrientes WHERE codigo_bunker_cliente = 'CB-0005' AND nombre_cuenta = 'Cuenta Principal' LIMIT 1`);
        if (ccCb0005Res.rows.length > 0) {
            const cc0005Id = ccCb0005Res.rows[0].id;
            const comp0034Actual = await composicionSaldoService.calcularComposicionSaldo(cc0005Id, client);
            const salv0034 = await salvavidasService.calcularSimulacionCuenta(cc0005Id, { persistir_sombra: false, fechaCorte: '2026-12-04' }, client);
            if (Array.isArray(comp0034Actual.capas) && comp0034Actual.capas.length > 0) {
                const sim0034 = await composicionSaldoService.simularImputacionPago(cc0005Id, 113934.73, client, { fechaCorte: '2026-12-04' });
                assert.strictEqual(sim0034.politica_imputacion_default.modo_banco, 'DESGLOSAR_ARCA', 'CB-0005 debe preseleccionar DESGLOSAR_ARCA');
                assert.strictEqual(sim0034.capital_cancelado_total, 111770.85, 'CB-0005 capital cancelado debe ser 111770.85');
                assert.strictEqual(sim0034.financiacion_con_iva_cancelada, 2163.88, 'CB-0005 financiación cancelada debe ser 2163.88');
                assert.strictEqual(sim0034.financiacion_activa_con_iva, 2205.78, 'CB-0005 financiación devengada total debe ser 2205.78');
                assert.ok(Array.isArray(salv0034.capas_simuladas) && salv0034.capas_simuladas.length === 1, 'CB-0005 debe tener 1 capa simulada abierta');
            } else {
                console.log('ℹ️ CB-0005 ya está saldado (saldo=0) en este snapshot de etiquetas_pruebas; validando PDFs 5A/5B con datos de escenario 0034.');
            }

            // 5A. Recibo PDF simulando el estado posterior a DESGLOSAR_ARCA en Borrador
            const movDesglose0034 = {
                id: 903,
                cuenta_corriente_id: cc0005Id,
                tipo_movimiento: 'CREDITO',
                monto: '111770.85',
                saldo_resultante: '2163.88',
                saldo_actual: '2163.88',
                tipo_comprobante: 'COBRO_BANCARIO',
                descripcion: 'Cobro Bancario [Mov: 99999] — Cancelación Capital s/ Factura A 0032-00000181 (Parte de transf. $ 113.934,73)',
                fecha_movimiento: '2026-12-05T02:59:00.000Z',
                codigo_bunker_cliente: 'CB-0005',
                razon_social: 'SUCESION DE RICABARRA ALEJANDRO HUMBERTO',
                cuit: '20142503019',
                metadatos: {
                    tipo_pago: 'Transferencia Bancaria',
                    banco_origen: 'Transferencia Bancaria',
                    nro_operacion: '99999',
                    movimiento_bancario_id: 99999,
                    es_pago_capital_separado: true,
                    es_desglose_separado_en_cc: true,
                    monto_total_sobre: 113934.73,
                    capital_cancelado_sobre: 111770.85,
                    financiacion_neta_sobre: 1788.33,
                    financiacion_iva_sobre: 375.55,
                    financiacion_con_iva_sobre: 2163.88,
                    financiacion_facturada_id: 501,
                    financiacion_facturada_nro: 'Factura A Pto. 0032 (Pend. CAE en ARCA #501)',
                    financiacion_facturada_modo: 'APROBACION_ARCA'
                },
                salvavidas_info: {
                    saldo_contable_real: 2163.88,
                    financiacion_total: 34.62,
                    financiacion_iva: 7.27,
                    financiacion_total_con_iva: 41.89,
                    saldo_total_proyectado_con_iva: 2205.77,
                    reglas_aplicadas: { habilitado: true, salvavidas_modo: 'ACTIVO', tasa_servicio_financiero: 3, cortesias_disponibles_anio: 2, cupo_cortesias_anual: 3 },
                    capas_simuladas: [{
                        descripcion: 'Factura A 0032-00000181 (CAE: 86463325255939)',
                        monto_original: 113934.73,
                        capital_pendiente: 2163.88,
                        monto_pendiente: 2163.88,
                        antiguedad_dias: 16,
                        interes_financiacion: 34.62,
                        iva_financiacion: 7.27,
                        interes_financiacion_con_iva: 41.89
                    }],
                    imputaciones_por_movimiento: {
                        '903': {
                            pago_mov_id: 903,
                            monto_pago_total: 113934.73,
                            capital_cancelado_total: 111770.85,
                            financiacion_neta_cancelada: 1788.33,
                            financiacion_iva_cancelada: 375.55,
                            financiacion_con_iva_cancelada: 2163.88,
                            tiene_financiacion_imputada: true,
                            financiacion_facturada: true,
                            modo_facturacion: 'APROBACION_ARCA',
                            factura_financiacion_descripcion: 'Factura A Pto. 0032 (Pend. CAE en ARCA #501) — Servicio Financiación 16d (Transf. [Mov: 99999])',
                            detalles_comprobantes: [{
                                comprobante_descripcion: 'Factura A 0032-00000181 (CAE: 86463325255939)',
                                dias_al_pago: 16,
                                con_financiacion: true,
                                capital_remanente_comprobante: 2163.88
                            }]
                        }
                    }
                }
            };
            const spyRec0034 = await renderReciboBuffer(movDesglose0034);
            assert.strictEqual(spyRec0034.pages, 1, 'Recibo 0034/DESGLOSAR_ARCA debe entrar en 1 página A4');
            const joinedRec0034 = spyRec0034.calls.map(c => c.text).join(' ');
            assert.ok(joinedRec0034.includes('TOTAL RECIBIDO E IMPUTADO') && joinedRec0034.includes('113.934,73'), 'Recibo 0034 debe mostrar total recibido $113.934,73');
            assert.ok(joinedRec0034.includes('Cancelación de comprobantes (mercadería)') && joinedRec0034.includes('111.770,85'), 'Recibo 0034 debe desglosar capital $111.770,85');
            assert.ok(joinedRec0034.includes('Servicio de Financiación') && joinedRec0034.includes('2.163,88'), 'Recibo 0034 debe desglosar financiación $2.163,88');
            assert.ok(joinedRec0034.includes('Factura de Financiación ARCA (en emisión)'), 'Recibo 0034 debe mostrar leyenda amigable de factura ARCA en emisión');
            assert.ok(!joinedRec0034.includes('Pend. CAE') && !joinedRec0034.includes('#501'), 'Recibo 0034 no debe exponer jerga interna Pend. CAE ni #501');
            assert.ok(!joinedRec0034.includes('Banco de origen: Transferencia Bancaria'), 'Recibo 0034 no debe duplicar Banco de origen == Tipo pago');
            assert.ok(joinedRec0034.includes('2.205,77') && joinedRec0034.includes('2.163,88') && joinedRec0034.includes('41,89'), 'Recibo 0034 debe mostrar remanente $2.163,88 + $41,89 = $2.205,77');
            assert.ok(joinedRec0034.includes('RESUMEN DE IMPUTACIÓN') && joinedRec0034.includes('Factura A 0032-00000181'), 'Bloque RESUMEN DE IMPUTACIÓN debe detallar la capa pendiente 0032-00000181');
            assert.ok(!joinedRec0034.includes('saldada en $ 0,00'), 'Recibo 0034 JAMÁS debe decir saldada en $ 0,00');
            const detBox0034 = spyRec0034.rects[spyRec0034.rects.length - 2];
            const pieRec0034 = spyRec0034.calls.find(c => c.text.includes('constancia oficial'));
            const insideDet0034 = spyRec0034.calls.filter(c => c.y >= detBox0034.y && c.y < pieRec0034.y);
            assert.ok(insideDet0034.every(c => c.endY <= detBox0034.bottom), 'Recibo 0034: todos los textos del bloque de continuidad deben caber dentro de su caja');
            assert.ok(detBox0034.bottom < pieRec0034.y, `Recibo 0034: caja de detalle (${detBox0034.bottom}) debe terminar antes del pie (${pieRec0034.y})`);

            // 5B. PDF de Políticas (Preview previo + Post DESGLOSAR_ARCA)
            const salv0034Pdf = (Array.isArray(salv0034.capas_simuladas) && salv0034.capas_simuladas.length > 0)
                ? salv0034
                : movDesglose0034.salvavidas_info;
            const spyPolPrev0034 = await renderPoliticasBuffer({
                cc: { id: cc0005Id, codigo_bunker_cliente: 'CB-0005', razon_social: 'SUCESION DE RICABARRA ALEJANDRO HUMBERTO', cliente_nombre: 'Sopresatta', cuit: '20142503019', saldo: 113934.73 },
                movActual: null,
                comp: comp0034Actual,
                salv: salv0034Pdf
            });
            assert.strictEqual(spyPolPrev0034.pages, 1, 'PDF Políticas Preview 0034 debe entrar en 1 página A4');
            const txtPolPrev0034 = spyPolPrev0034.calls.map(c => c.text).join(' ');
            assert.ok(txtPolPrev0034.includes('0032-00000181'), 'PDF Políticas Preview 0034 debe tomar la capa vigente 0032-00000181');
            assert.ok(!txtPolPrev0034.includes('0032-00000149'), 'PDF Políticas Preview 0034 NO debe usar factura vieja 0032-00000149');
            assert.ok(!txtPolPrev0034.includes('BONIFICACIÓN 100% APLICADA HOY') && !txtPolPrev0034.includes('CUENTA EN $ 0,00'), 'PDF Políticas Preview 0034 (ACTIVO) NO debe decir bonificado ni cuenta en $0');

            const spyPolPost0034 = await renderPoliticasBuffer({
                cc: { id: cc0005Id, codigo_bunker_cliente: 'CB-0005', razon_social: 'SUCESION DE RICABARRA ALEJANDRO HUMBERTO', cliente_nombre: 'Sopresatta', cuit: '20142503019', saldo: 2163.88 },
                movActual: movDesglose0034,
                comp: {
                    ...comp0034Actual,
                    saldo_actual: 2163.88,
                    imputaciones_por_movimiento: movDesglose0034.salvavidas_info.imputaciones_por_movimiento
                },
                salv: movDesglose0034.salvavidas_info
            });
            assert.strictEqual(spyPolPost0034.pages, 1, 'PDF Políticas Post DESGLOSAR_ARCA 0034 debe entrar en 1 página A4');
            const txtPolPost0034 = spyPolPost0034.calls.map(c => c.text).join(' ');
            assert.ok(txtPolPost0034.includes('0032-00000181') && txtPolPost0034.includes('111.770,85') && txtPolPost0034.includes('2.163,88'), 'PDF Políticas Post 0034 debe detallar desglose exacto');
            assert.ok(!txtPolPost0034.includes('BONIFICACIÓN 100% APLICADA HOY') && !txtPolPost0034.includes('CUENTA EN $ 0,00'), 'PDF Políticas Post 0034 NO debe afirmar bonificación ni cuenta en $0');
            for (const [tag, sp] of [['Preview 0034', spyPolPrev0034], ['Post 0034', spyPolPost0034]]) {
                const cBox = sp.rects[sp.rects.length - 4];
                const bBox = sp.rects[sp.rects.length - 1];
                const pie = sp.calls.find(c => c.text.includes('Administración y Finanzas LAMDA'));
                const beforeBottom = sp.calls.filter(c => c.y >= cBox.y + 17 && c.y < bBox.y);
                assert.ok(beforeBottom.every(c => c.endY <= bBox.y), `${tag}: bullets deben terminar antes de la caja inferior`);
                const insideBottom = sp.calls.filter(c => c.y >= bBox.y && c.y < pie.y);
                assert.ok(insideBottom.every(c => c.endY <= bBox.bottom && c.endY <= cBox.bottom), `${tag}: texto de caja inferior debe quedar dentro de la caja`);
                assert.ok(cBox.bottom < pie.y, `${tag}: caja inferior debe terminar antes del pie`);
            }
            console.log('✅ Prueba 0034/CB-0005 DESGLOSAR_ARCA en Borrador: Recibo + Políticas consistentes y 0 solapamientos');
        } else {
            console.log('ℹ️ CB-0005 no presente en etiquetas_pruebas; se omite verificación viva de CC #1.');
        }
        await client.query('ROLLBACK');

        // PRUEBA 6: Lógica pura de proyección dinámica del modal bancario (cuentas-bancarias.js)
        const bankSrc = fs.readFileSync(path.join(__dirname, '../src/facturacion/pages/cuentas-bancarias.js'), 'utf8');
        const idxProy = bankSrc.indexOf('function calcularProyeccionModalBanco(');
        const idxNext = bankSrc.indexOf('function aplicarProyeccionEnDomModalBanco(');
        assert.ok(idxProy !== -1 && idxNext > idxProy, 'calcularProyeccionModalBanco debe existir en cuentas-bancarias.js');
        const fnProySrc = bankSrc.slice(idxProy, idxNext);
        const currencyFormatterMock = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const calcularProyeccionModalBanco = new Function('currencyFormatter', `${fnProySrc}; return calcularProyeccionModalBanco;`)(currencyFormatterMock);

        const simMock0034 = { capital_cancelado_total: 111770.85, financiacion_con_iva_cancelada: 2163.88 };
        const pBonif = calcularProyeccionModalBanco({ saldo: 113934.73, montoMov: 113934.73, esDebito: false, sim: simMock0034, finActivaConIva: 2205.78, modoSeleccionado: 'BONIFICAR' });
        assert.strictEqual(pBonif.saldoProyectado, 0, 'Modal BONIFICAR debe proyectar 0');
        assert.strictEqual(pBonif.label, '$0.00 (Al Día)');
        assert.strictEqual(pBonif.permitirAjusteAuto, false);
        assert.strictEqual(pBonif.diagnosticoPago.codigo, 'SOLO_CAPITAL', 'Pago igual al capital de deuda debe diagnosticarse SOLO_CAPITAL');

        // Sobre-pago en BONIFICAR (pago trae capital + financiación incluida y se elige bonificar)
        const pBonifFav = calcularProyeccionModalBanco({ saldo: 100000, montoMov: 103025, esDebito: false, sim: { capital_cancelado_total: 100000, financiacion_con_iva_cancelada: 3025 }, finActivaConIva: 3025, modoSeleccionado: 'BONIFICAR' });
        assert.strictEqual(pBonifFav.diagnosticoPago.codigo, 'INCLUYE_FINANCIACION');
        assert.strictEqual(pBonifFav.saldoProyectado, -3025);
        assert.ok(pBonifFav.label.includes('A FAVOR') && pBonifFav.label.includes('3.025,00'), 'Sobre-pago al bonificar debe mostrar A FAVOR exacto');
        assert.strictEqual(pBonifFav.permitirAjusteAuto, false, 'Sobre-pago al bonificar jamás debe habilitar ajuste automático');

        // Redondeo chico <= $100 sí habilita ajuste automático
        const pRedondeo = calcularProyeccionModalBanco({ saldo: 100000, montoMov: 99985, esDebito: false, sim: { capital_cancelado_total: 99985, financiacion_con_iva_cancelada: 0 }, finActivaConIva: 0, modoSeleccionado: 'BONIFICAR' });
        assert.strictEqual(pRedondeo.permitirAjusteAuto, true, 'Redondeo chico ($15 <= $100) debe habilitar ajuste automático');

        for (const modoD of ['DESGLOSAR_INTERNA', 'DESGLOSAR_ARCA']) {
            const pDesg = calcularProyeccionModalBanco({ saldo: 113934.73, montoMov: 113934.73, esDebito: false, sim: simMock0034, finActivaConIva: 2205.78, modoSeleccionado: modoD });
            assert.strictEqual(pDesg.saldoProyectado, 2163.88, `Modal ${modoD} debe proyectar 2163.88`);
            assert.ok(pDesg.label.includes('DEBE') && pDesg.label.includes('2.163,88'), `Modal ${modoD} debe mostrar DEBE $2.163,88`);
            assert.strictEqual(pDesg.permitirAjusteAuto, false, `Modal ${modoD} debe deshabilitar Ajuste Automático`);

            const pDesgDif = calcularProyeccionModalBanco({ saldo: 113934.73, montoMov: 113930.00, esDebito: false, sim: { capital_cancelado_total: 111766.21, financiacion_con_iva_cancelada: 2163.79 }, finActivaConIva: 2205.78, modoSeleccionado: modoD });
            assert.strictEqual(pDesgDif.permitirAjusteAuto, false, `Modal ${modoD} con diferencia también debe resguardar Ajuste Automático`);
        }
        console.log('✅ Prueba proyección dinámica modal bancario: BONIFICAR vs DESGLOSAR_INTERNA vs DESGLOSAR_ARCA');

        console.log('\n🎉 TODAS LAS VERIFICACIONES PASARON CON ÉXITO EN LABORATORIO.');
    } finally {
        try { await client.query('ROLLBACK'); } catch (_) {}
        client.release();
        await pool.end();
    }
}

run().catch((err) => {
    console.error('❌ FALLÓ LA VERIFICACIÓN:', err);
    process.exit(1);
});
