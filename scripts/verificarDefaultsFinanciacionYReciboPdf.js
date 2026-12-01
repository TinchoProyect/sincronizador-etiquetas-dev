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
        const { formatearFechaArchivoArgentina, dibujarReciboPDF } = cuentaCorrienteController._testHelpers;
        assert.strictEqual(formatearFechaArchivoArgentina('2026-12-01T23:59:00-03:00'), '20261201', '23:59 ART debe formatear 20261201');
        assert.strictEqual(formatearFechaArchivoArgentina('2026-12-02T02:59:00.000Z'), '20261201', '02:59Z (=23:59 ART) debe formatear 20261201');
        console.log('✅ Prueba fecha Argentina 23:59 ART -> 20261201 (nunca 20261202)');

        const renderReciboBuffer = (mov) => new Promise((resolve, reject) => {
            const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 25, left: 40, right: 40 } });
            const chunks = [];
            doc.on('data', c => chunks.push(c));
            doc.on('end', () => resolve(Buffer.concat(chunks)));
            doc.on('error', reject);
            dibujarReciboPDF(doc, mov);
            doc.end();
        });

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

        const pdfFavorBuf = await renderReciboBuffer(movFavor);
        const txtFavor = extraerTextoPdf(pdfFavorBuf);
        assert.ok(txtFavor.includes('SALDO A FAVOR RESULTANTE'), 'PDF saldo a favor debe mostrar título SALDO A FAVOR RESULTANTE');
        assert.ok(txtFavor.includes('Saldo a favor del cliente'), 'PDF saldo a favor debe incluir "Saldo a favor del cliente"');
        assert.ok(txtFavor.includes('4.594,43'), 'PDF saldo a favor debe incluir 4.594,43');
        assert.ok(!txtFavor.includes('Cuenta al d'), 'PDF saldo a favor NO debe imprimir "Cuenta al día ($ 0,00)"');
        assert.ok(txtFavor.includes('1/12/2026') || txtFavor.includes('01/12/2026'), 'PDF debe mostrar fecha de emisión 01/12/2026 en ART');
        console.log('✅ Prueba PDF saldo a favor (-$4.594,43): muestra "Saldo a favor del cliente" y NO muestra "Cuenta al día ($ 0,00)"');

        // PRUEBA 4: Control saldo exactamente en cero ($0,00)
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
        const pdfCeroBuf = await renderReciboBuffer(movCero);
        const txtCero = extraerTextoPdf(pdfCeroBuf);
        assert.ok(txtCero.includes('SALDO DE CUENTA RESULTANTE'), 'PDF en cero debe mostrar título SALDO DE CUENTA RESULTANTE');
        assert.ok(txtCero.includes('Cuenta al d') && txtCero.includes('0,00'), 'PDF en cero debe mostrar "Cuenta al día ($ 0,00)"');
        console.log('✅ Prueba PDF control saldo $0,00: muestra correctamente "Cuenta al día ($ 0,00)"');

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
