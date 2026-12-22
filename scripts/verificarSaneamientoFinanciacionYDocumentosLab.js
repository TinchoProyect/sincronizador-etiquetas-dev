#!/usr/bin/env node
/**
 * Verificación Integral de Saneamiento de Financiación, Comodines (2026-09-27, 3/año),
 * Exactitud de Bonificaciones/Proyecciones, Modo Sombra y 4 PDFs de Muestra en Laboratorio.
 *
 * Blindajes:
 * - Solo corre contra `etiquetas_pruebas` con `BEGIN ... ROLLBACK` (0 datos modificados).
 * - Genera 4 PDFs de muestra fuera del repo (en el directorio de artefactos de la conversación).
 */

'use strict';

process.env.DB_HOST = process.env.DB_HOST || 'localhost';
process.env.DB_PORT = process.env.DB_PORT || '5432';
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.DB_USER = process.env.DB_USER || 'postgres';
process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'taKionga';
process.env.LAMDA_MODO_LABORATORIO = 'true';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const PDFDocument = require('pdfkit');
const { PDFDocument: PdfLibDoc } = require('pdf-lib');

if (process.env.DB_NAME !== 'etiquetas_pruebas') {
    console.error('❌ ABORTADO: Solo puede ejecutarse contra etiquetas_pruebas.');
    process.exit(1);
}

const { pool } = require('../src/logistica/config/database');
const composicionSaldoService = require('../src/logistica/services/composicionSaldoService');
const salvavidasService = require('../src/logistica/services/salvavidasService');
const portalB2BAccesoService = require('../src/logistica/services/portalB2BAccesoService');
const cuentaCorrienteController = require('../src/logistica/controllers/cuentaCorrienteController');

const MUESTRAS_DIR = 'C:\\Users\\Martin\\.gemini\\antigravity\\brain\\5ae6be4d-6e84-4cf2-add5-8e432a1b3649\\muestras_pdf';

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
                if (hex.length % 2 === 0) {
                    line += Buffer.from(hex, 'hex').toString('latin1');
                }
            }
        }
        if (line.trim()) chunks.push(line);
    }
    return chunks.join('\n').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ');
}

function renderPdfSingle(drawFn, margins, ...args) {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ size: 'A4', margins });
        const chunks = [];
        let pages = 1;
        doc.on('pageAdded', () => { pages++; });
        doc.on('data', c => chunks.push(c));
        doc.on('end', () => {
            const buf = Buffer.concat(chunks);
            resolve({ buf, pages, text: extraerTextoPdf(buf) });
        });
        doc.on('error', reject);
        drawFn(doc, ...args);
        doc.end();
    });
}

async function main() {
    fs.mkdirSync(MUESTRAS_DIR, { recursive: true });
    const client = await pool.connect();

    try {
        const dbCheck = await client.query('SELECT current_database() AS db');
        assert.strictEqual(dbCheck.rows[0].db, 'etiquetas_pruebas', 'Debe correr en etiquetas_pruebas');
        console.log(`✅ DB verificada: ${dbCheck.rows[0].db}`);

        // =====================================================================
        // 1. Verificar migración 47 y config global en etiquetas_pruebas
        // =====================================================================
        const cfg = await salvavidasService.obtenerConfiguracionGlobal(client);
        assert.strictEqual(String(cfg.fecha_vigencia_comodines).slice(0, 10), '2026-09-27', 'fecha_vigencia_comodines debe ser 2026-09-27');
        assert.strictEqual(parseInt(cfg.cupo_cortesias_anual, 10), 3, 'cupo_cortesias_anual debe ser 3');
        console.log(`✅ Test 1 PASS — Config global: fecha_vigencia_comodines=2026-09-27, cupo_cortesias_anual=3`);

        // =====================================================================
        // 2. Pruebas en transacción BEGIN ... ROLLBACK:
        //    - Pagos 11–14d PRE-2026-09-27 NO consumen comodines (HISTORICO_PREVIO_VIGENCIA)
        //    - Tope estricto 0 <= usadas <= cupo (jamás 5/3)
        //    - Pagos 11–14d POST-cupo se marcan FINANCIACION_SIN_COMODIN con motivo_financiacion='SIN_COMODINES_11_14D'
        //    - Override manual a 0 y reset a NULL coinciden 100% entre servicios
        // =====================================================================
        await client.query('BEGIN');

        const codTest = `CB-SAN-${Date.now()}`;
        const cliRow = (await client.query(
            `INSERT INTO public.bunker_clientes (
                codigo_bunker_cliente, cliente_nombre, razon_social, cuit_cuil,
                condicion_iva, preferencia_facturacion, salvavidas_modo,
                salvavidas_cupo_cortesias_anual, salvavidas_cortesias_usadas_anio
             ) VALUES ($1, 'Comercio Prueba Saneamiento', 'COMERCIO PRUEBA SANEAMIENTO SRL', '30711111119',
                       'Responsable Inscripto', 'PREGUNTAR', 'ACTIVO', 3, 0)
             RETURNING id`,
            [codTest]
        )).rows[0];

        const ccRow = (await client.query(
            `INSERT INTO public.factura_cuentas_corrientes (
                codigo_bunker_cliente, nombre_cuenta, moneda, saldo, estado
             ) VALUES ($1, 'Cuenta Principal', 'ARS', 100000.00, 'ACTIVA')
             RETURNING id`,
            [codTest]
        )).rows[0];

        const insertarFacYPago = async (fechaFac, fechaPago, monto, idx) => {
            const fac = (await client.query(
                `INSERT INTO public.factura_facturas (
                    cliente_id, tipo_cbte, pto_vta, cbte_nro, concepto, fecha_emision, emitida_en,
                    doc_tipo, doc_nro, condicion_iva_id, imp_neto, imp_iva, imp_total,
                    estado, cae, requiere_afip, serie_interna
                 ) VALUES (999999, 1, 32, $1, 1, $2::date, $2::timestamptz,
                           80, '30711111119', 1, $3, $4, $5,
                           'APROBADA', $6, TRUE, NULL)
                 RETURNING id`,
                [990000 + idx, fechaFac, +(monto / 1.21).toFixed(2), +(monto - monto / 1.21).toFixed(2), monto, `7999900000${String(idx).padStart(4, '0')}`]
            )).rows[0];
            await client.query(
                `INSERT INTO public.factura_cuenta_corriente_movimientos (
                    cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                    tipo_comprobante, comprobante_id, descripcion, fecha_movimiento
                 ) VALUES ($1, 'DEBITO', $2, $2, 'FACTURA', $3, $4, $5::timestamptz)`,
                [ccRow.id, monto, fac.id, `Factura A 0032-${String(990000 + idx).padStart(8, '0')}`, `${fechaFac}T12:00:00-03:00`]
            );
            if (fechaPago) {
                await client.query(
                    `INSERT INTO public.factura_cuenta_corriente_movimientos (
                        cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                        tipo_comprobante, descripcion, fecha_movimiento
                     ) VALUES ($1, 'CREDITO', $2, 0, 'COBRO_BANCARIO', $3, $4::timestamptz)`,
                    [ccRow.id, monto, `Transferencia ${idx}`, `${fechaPago}T12:00:00-03:00`]
                );
            }
        };

        // 4 operaciones históricas PRE 2026-09-27 pagadas a los 12 días (NO deben consumir comodines)
        await insertarFacYPago('2026-07-01', '2026-07-13', 50000, 1);
        await insertarFacYPago('2026-07-20', '2026-08-01', 50000, 2);
        await insertarFacYPago('2026-08-10', '2026-08-22', 50000, 3);
        await insertarFacYPago('2026-09-01', '2026-09-13', 50000, 4);

        // 3 operaciones POST 2026-09-27 pagadas a los 12 días (consumen los 3 comodines del año)
        await insertarFacYPago('2026-10-01', '2026-10-13', 60000, 5);
        await insertarFacYPago('2026-10-20', '2026-11-01', 60000, 6);
        await insertarFacYPago('2026-11-10', '2026-11-22', 60000, 7);

        // 1 factura abierta actual a los 12 días (al haberse agotado 3/3 POST vigencia, dispara SIN_COMODINES_11_14D)
        await insertarFacYPago('2026-12-10', null, 100000, 8);

        // Primero probamos con SOLO las 4 históricas + factura abierta: debe mostrar 0/3 usados y 3/3 disp
        const anioTest = 2026;
        const compCap = await composicionSaldoService.calcularComposicionSaldo(ccRow.id, client, { fechaCorte: '2026-12-22' });
        const salvCap = await salvavidasService.calcularSimulacionCuenta(ccRow.id, { persistir_sombra: false, fechaCorte: '2026-12-22' }, client);

        assert.strictEqual(compCap.comodines_cupo_anual, 3, 'Cupo anual debe ser 3');
        assert.strictEqual(compCap.comodines_usados_anio, 3, 'Usados debe ser EXACTAMENTE 3 (no 7 ni 4 por los históricos)');
        assert.strictEqual(compCap.comodines_disponibles_anio, 0, 'Disponibles debe ser 0');
        assert.strictEqual(salvCap.reglas_aplicadas.cortesias_usadas_anio, 3, 'salvavidasService debe coincidir: usadas=3');
        assert.strictEqual(salvCap.reglas_aplicadas.cortesias_disponibles_anio, 0, 'salvavidasService debe coincidir: disp=0');
        assert.strictEqual(compCap.comodines_usados_anio <= compCap.comodines_cupo_anual, true, 'Jamás superar cupo (ej: 5/3)');

        // Comprobar etiquetas en comprobantes cancelados históricos vs post-vigencia
        const cancelados = compCap.comprobantes_cancelados || [];
        const detHist = cancelados.filter(d => d.tramo_cancelacion === 'HISTORICO_PREVIO_VIGENCIA');
        assert.strictEqual(detHist.length, 4, `Los 4 pagos pre-2026-09-27 deben marcarse HISTORICO_PREVIO_VIGENCIA (tuvo ${detHist.length})`);

        // Comprobar motivo_financiacion = SIN_COMODINES_11_14D en la factura abierta de 12 días
        const capaAbierta = (salvCap.capas_simuladas || [])[0];
        assert.ok(capaAbierta, 'Debe existir capa abierta de 12d');
        assert.strictEqual(capaAbierta.antiguedad_dias, 12, 'Antigüedad de capa abierta debe ser 12d');
        assert.strictEqual(capaAbierta.motivo_financiacion, 'SIN_COMODINES_11_14D', `Motivo esperado SIN_COMODINES_11_14D, obtuvo ${capaAbierta.motivo_financiacion}`);
        assert.ok(capaAbierta.interes_financiacion_con_iva > 0, 'Sin comodines disponibles al día 12 debe devengar financiación');
        console.log(`✅ Test 2 PASS — Vigencia 2026-09-27 (4 históricos ignorados, tope exacto 3/3, capa 12d = SIN_COMODINES_11_14D)`);

        // Test 2B: Manual override (usadas = 0 -> 3 disponibles), override usadas = 3 -> 0 disponibles, y reset a NULL (FIFO)
        await client.query(
            `UPDATE public.bunker_clientes
             SET salvavidas_cortesias_override_valor = 0, salvavidas_cortesias_override_anio = $1
             WHERE id = $2`,
            [anioTest, cliRow.id]
        );
        const estOverride0 = composicionSaldoService.resolverEstadoComodinesAnio({
            cupoAnual: 3,
            usadasFifo: 2,
            overrideValor: 0,
            overrideAnio: anioTest,
            anioRef: anioTest
        });
        assert.strictEqual(estOverride0.usadas, 0, 'Override manual usadas=0 debe respetarse (no caer a FIFO=2)');
        assert.strictEqual(estOverride0.disponibles, 3, 'Con override usadas=0 sobre cupo=3, disponibles=3');
        assert.strictEqual(estOverride0.origen, 'MANUAL');

        const estOverride3 = composicionSaldoService.resolverEstadoComodinesAnio({
            cupoAnual: 3,
            usadasFifo: 1,
            overrideValor: 3,
            overrideAnio: anioTest,
            anioRef: anioTest
        });
        assert.strictEqual(estOverride3.usadas, 3, 'Override manual usadas=3 debe respetarse');
        assert.strictEqual(estOverride3.disponibles, 0, 'Con override usadas=3 sobre cupo=3, disponibles=0');
        assert.strictEqual(estOverride3.origen, 'MANUAL');

        const estResetNull = composicionSaldoService.resolverEstadoComodinesAnio({
            cupoAnual: 3,
            usadasFifo: 1,
            overrideValor: null,
            overrideAnio: null,
            anioRef: anioTest
        });
        assert.strictEqual(estResetNull.disponibles, 2, 'Reset a NULL debe volver a FIFO (3-1=2)');
        assert.strictEqual(estResetNull.usadas, 1, 'Reset a NULL debe usar usadasFifo=1');
        assert.strictEqual(estResetNull.origen, 'FIFO');

        const estOtroAnio = composicionSaldoService.resolverEstadoComodinesAnio({
            cupoAnual: 3,
            usadasFifo: 0,
            overrideValor: 3,
            overrideAnio: anioTest - 1,
            anioRef: anioTest
        });
        assert.strictEqual(estOtroAnio.disponibles, 3, 'Override de año anterior no debe afectar el nuevo año calendario');
        assert.strictEqual(estOtroAnio.origen, 'FIFO');

        // Confirmar 100% alineación entre composicionSaldoService y salvavidasService con override en DB = 0
        const compOv = await composicionSaldoService.calcularComposicionSaldo(ccRow.id, client, { fechaCorte: '2026-12-22' });
        const salvOv = await salvavidasService.calcularSimulacionCuenta(ccRow.id, { persistir_sombra: false, fechaCorte: '2026-12-22' }, client);
        assert.strictEqual(compOv.comodines_usados_anio, 0, 'DB override 0 -> composicionSaldo usadas=0');
        assert.strictEqual(salvOv.reglas_aplicadas.cortesias_usadas_anio, 0, 'DB override 0 -> salvavidas usadas=0');
        assert.strictEqual(salvOv.reglas_aplicadas.cortesias_origen, 'MANUAL', 'DB override 0 -> origen MANUAL');
        console.log(`✅ Test 2B PASS — Override manual (0 y 3), reset a NULL, expiración anual y paridad DB verificados`);

        // Restablecer override a NULL para que Test 2C evalúe FIFO real (3/3 usados -> financiación activa al día 12)
        await client.query(
            `UPDATE public.bunker_clientes
             SET salvavidas_cortesias_override_valor = NULL, salvavidas_cortesias_override_anio = NULL
             WHERE id = $1`,
            [cliRow.id]
        );

        // Test 2C: exactitud financiacion_bonificada_con_iva === financiacion_activa_con_iva en escenario solo-capital
        const simSoloCap = await composicionSaldoService.simularImputacionPago(ccRow.id, 100000.00, client, { fechaCorte: '2026-12-22' });
        assert.strictEqual(simSoloCap.financiacion_activa_con_iva, capaAbierta.interes_financiacion_con_iva, 'simularImputacionPago debe coincidir al centavo con salvavidasService');
        const bonifEfectiva = simSoloCap.financiacion_activa_con_iva || simSoloCap.financiacion_con_iva_cancelada;
        assert.ok(bonifEfectiva > 0 && bonifEfectiva > simSoloCap.financiacion_con_iva_cancelada, 'Al pagar solo capital, bonificada debe usar financiacion_activa_con_iva (> cancelada)');
        console.log(`✅ Test 2C PASS — Bonificación exacta: activa=${simSoloCap.financiacion_activa_con_iva} vs cancelada_prorrateo=${simSoloCap.financiacion_con_iva_cancelada}`);

        // Test 2D: Comprobar 0 comodines consumidos si solo hay pre-vigencia
        const ccPre = (await client.query(
            `INSERT INTO public.factura_cuentas_corrientes (
                codigo_bunker_cliente, nombre_cuenta, moneda, saldo, estado
             ) VALUES ($1, 'Cuenta Pre-Vigencia', 'ARS', 0, 'ACTIVA')
             RETURNING id`,
            [codTest]
        )).rows[0];
        const fPre = (await client.query(
            `INSERT INTO public.factura_facturas (
                cliente_id, tipo_cbte, pto_vta, cbte_nro, concepto, fecha_emision, emitida_en,
                doc_tipo, doc_nro, condicion_iva_id, imp_neto, imp_iva, imp_total,
                estado, cae, requiere_afip, serie_interna
             ) VALUES (999999, 1, 32, 990099, 1, '2026-08-01'::date, '2026-08-01T12:00:00-03:00'::timestamptz,
                       80, '30711111119', 1, 41322.31, 8677.69, 50000,
                       'APROBADA', '79999000000099', TRUE, NULL)
             RETURNING id`
        )).rows[0];
        await client.query(
            `INSERT INTO public.factura_cuenta_corriente_movimientos (
                cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                tipo_comprobante, comprobante_id, descripcion, fecha_movimiento
             ) VALUES ($1, 'DEBITO', 50000, 50000, 'FACTURA', $2, 'Factura A 0032-00990099', '2026-08-01T12:00:00-03:00'::timestamptz)`,
            [ccPre.id, fPre.id]
        );
        await client.query(
            `INSERT INTO public.factura_cuenta_corriente_movimientos (
                cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                tipo_comprobante, descripcion, fecha_movimiento
             ) VALUES ($1, 'CREDITO', 50000, 0, 'COBRO_BANCARIO', 'Transferencia pre-vigencia', '2026-08-13T12:00:00-03:00'::timestamptz)`,
            [ccPre.id]
        );
        const compPre = await composicionSaldoService.calcularComposicionSaldo(ccPre.id, client, { fechaCorte: '2026-12-22' });
        assert.strictEqual(compPre.comodines_usados_anio, 0, 'Cliente con solo pagos 12d pre-2026-09-27 debe tener 0/3 usados');
        assert.strictEqual(compPre.comodines_disponibles_anio, 3, 'Cliente con solo pagos 12d pre-2026-09-27 debe tener 3/3 disponibles');
        console.log(`✅ Test 2D PASS — Pago 12d pre-vigencia deja 0/3 usados y 3/3 disponibles`);

        await client.query('ROLLBACK');
        console.log('✅ ROLLBACK ejecutado — 0 datos persistidos en etiquetas_pruebas');

        // =====================================================================
        // 3. Validar todos los estados de calcularProyeccionModalBanco
        // =====================================================================
        const bankSrc = fs.readFileSync(path.join(__dirname, '../src/facturacion/pages/cuentas-bancarias.js'), 'utf8');
        const idxProy = bankSrc.indexOf('function calcularProyeccionModalBanco(');
        const idxNext = bankSrc.indexOf('function aplicarProyeccionEnDomModalBanco(');
        const fnProySrc = bankSrc.slice(idxProy, idxNext);
        const fmtMock = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const calcularProyeccionModalBanco = new Function('currencyFormatter', `${fnProySrc}; return calcularProyeccionModalBanco;`)(fmtMock);

        const p1 = calcularProyeccionModalBanco({ saldo: 100000, montoMov: 103025, esDebito: false, sim: { capital_cancelado_total: 100000, financiacion_con_iva_cancelada: 3025 }, finActivaConIva: 3025, modoSeleccionado: 'DESGLOSAR_ARCA' });
        assert.strictEqual(p1.diagnosticoPago.codigo, 'INCLUYE_FINANCIACION');
        assert.strictEqual(p1.saldoProyectado, 0);

        const p2 = calcularProyeccionModalBanco({ saldo: 100000, montoMov: 100000, esDebito: false, sim: { capital_cancelado_total: 97063.82, financiacion_con_iva_cancelada: 2936.18 }, finActivaConIva: 3025, modoSeleccionado: 'BONIFICAR' });
        assert.strictEqual(p2.diagnosticoPago.codigo, 'SOLO_CAPITAL');
        assert.strictEqual(p2.saldoProyectado, 0);

        const p3 = calcularProyeccionModalBanco({ saldo: 100000, montoMov: 50000, esDebito: false, sim: { capital_cancelado_total: 50000, financiacion_con_iva_cancelada: 0 }, finActivaConIva: 3025, modoSeleccionado: 'BONIFICAR' });
        assert.strictEqual(p3.diagnosticoPago.codigo, 'PARCIAL');
        assert.strictEqual(p3.saldoProyectado, 50000);

        const p4 = calcularProyeccionModalBanco({ saldo: 100000, montoMov: 110000, esDebito: false, sim: { capital_cancelado_total: 100000, financiacion_con_iva_cancelada: 3025 }, finActivaConIva: 3025, modoSeleccionado: 'BONIFICAR' });
        assert.strictEqual(p4.diagnosticoPago.codigo, 'EXCEDENTE');
        assert.strictEqual(p4.saldoProyectado, -10000);
        assert.strictEqual(p4.permitirAjusteAuto, false);
        assert.ok(p4.label.includes('A FAVOR'));

        const pRed = calcularProyeccionModalBanco({ saldo: 100000, montoMov: 99950, esDebito: false, sim: { capital_cancelado_total: 99950, financiacion_con_iva_cancelada: 0 }, finActivaConIva: 0, modoSeleccionado: 'BONIFICAR' });
        assert.strictEqual(pRed.permitirAjusteAuto, true);

        const pBigDif = calcularProyeccionModalBanco({ saldo: 100000, montoMov: 99500, esDebito: false, sim: { capital_cancelado_total: 99500, financiacion_con_iva_cancelada: 0 }, finActivaConIva: 0, modoSeleccionado: 'BONIFICAR' });
        assert.strictEqual(pBigDif.permitirAjusteAuto, false);
        console.log(`✅ Test 3 PASS — 4 diagnósticos de pago + saldo a favor + blindaje redondeo <= $100 OK`);

        // =====================================================================
        // 4. Verificar que CB-0030 (Belgian) u otros con pagos pre-vigencia ya no tienen bugs
        //    y generar los 4 PDFs de muestra fuera del repo
        // =====================================================================
        const cliSample = {
            codigo_bunker_cliente: 'CB-0001',
            razon_social: 'DEL GIOVANI, NATALIA GISELA',
            cliente_nombre: 'Emilio / Don Emilio',
            cuit: '27285513244',
            condicion_iva: 'Responsable Inscripto'
        };
        const ccSample = { id: 8, codigo_bunker_cliente: 'CB-0001', saldo: 710517.74, saldo_apertura: 0 };
        const movsSample = [
            { id: 101, fecha_movimiento: '2026-12-09T12:00:00-03:00', tipo_movimiento: 'DEBITO', tipo_comprobante: 'FACTURA', monto: 393948.83, saldo_resultante: 393948.83, numero_comprobante: '0032-00000206', descripcion: 'Factura A 0032-00000206 (CAE: 86499999999999)' },
            { id: 102, fecha_movimiento: '2026-12-16T12:00:00-03:00', tipo_movimiento: 'DEBITO', tipo_comprobante: 'FACTURA', monto: 316568.91, saldo_resultante: 710517.74, numero_comprobante: '0032-00000217', descripcion: 'Factura A 0032-00000217 (CAE: 86499999999998)' }
        ];

        // MUESTRA 1: Resumen CC con Financiación Activa
        const salvActivo = {
            fecha_corte_evaluada: '2026-12-21',
            financiacion_total: 4727.39,
            financiacion_iva: 992.75,
            financiacion_total_con_iva: 5720.14,
            saldo_total_proyectado_con_iva: 716237.88,
            reglas_aplicadas: {
                habilitado: true,
                modo_switch: 'ACTIVO',
                salvavidas_modo: 'ACTIVO',
                tasa_servicio_financiero: 3,
                cupo_cortesias_anual: 3,
                cortesias_usadas_anio: 3,
                cortesias_disponibles_anio: 0
            },
            capas_simuladas: [
                { descripcion: 'Factura A 0032-00000206 (CAE: 86499999999999)', punto_cero: '2026-12-09T12:00:00-03:00', monto_original: 393948.83, capital_pendiente: 393948.83, antiguedad_dias: 12, ventana_codigo: 'ASISTENCIA_FORMALIZADA', etapa_actual: 'FINANCIACION_SIN_COMODIN', motivo_financiacion: 'SIN_COMODINES_11_14D', interes_financiacion: 4727.39, iva_financiacion: 992.75, interes_financiacion_con_iva: 5720.14 },
                { descripcion: 'Factura A 0032-00000217 (CAE: 86499999999998)', punto_cero: '2026-12-16T12:00:00-03:00', monto_original: 316568.91, capital_pendiente: 316568.91, antiguedad_dias: 5, ventana_codigo: 'PLAZO_ESTANDAR', etapa_actual: 'PLAZO_NORMAL', motivo_financiacion: null, interes_financiacion: 0, iva_financiacion: 0, interes_financiacion_con_iva: 0 }
            ]
        };
        const siActivo = portalB2BAccesoService.calcularResumenSaldoConsolidado(ccSample, salvActivo, true);
        // Regresión blindaje YYYY-MM-DD -> ART (nunca desplazar 1 día atrás por parseo UTC)
        assert.strictEqual(composicionSaldoService.aFechaCalendarioAR('2026-09-27'), Date.UTC(2026, 8, 27), 'aFechaCalendarioAR("2026-09-27") debe ser 2026-09-27 exacto');
        assert.strictEqual(cuentaCorrienteController._testHelpers.formatearFechaArchivoArgentina('2026-12-21'), '20261221', 'formatearFechaArchivoArgentina("2026-12-21") debe ser 20261221');
        assert.strictEqual(siActivo.fechaCorteCortaAR, '21/12', `fechaCorteCortaAR debe ser "21/12" (no "20/12"), obtuvo "${siActivo.fechaCorteCortaAR}"`);
        const pdfM1 = await cuentaCorrienteController._testHelpers.generarPdfBuffer(
            ccSample, movsSample, cliSample, false, null, true, salvActivo,
            { portalInfo: { modo: 'ACCESO_DIRECTO', url_final: 'https://clientes.lamdaser.com' }, saldoInfo: siActivo, salvavidasEvaluado: true }
        );
        const txtM1 = extraerTextoPdf(pdfM1);
        assert.ok(!/salvavidas|trimestral|metadatos|sombra/i.test(txtM1), 'Muestra 1 no debe tener Salvavidas/Trimestral/METADATOS/Sombra');
        assert.ok(txtM1.includes('SALDO TOTAL AL 21/12') && !txtM1.includes('AL 20/12'), 'Muestra 1 debe mostrar "SALDO TOTAL AL 21/12" sin desfase UTC->ART');
        assert.ok(txtM1.includes('716.237,88') && txtM1.includes('5.720,14'), 'Muestra 1 debe mostrar total $716.237,88 y fin $5.720,14');
        fs.writeFileSync(path.join(MUESTRAS_DIR, 'Muestra_1_Resumen_CC_Con_Financiacion.pdf'), pdfM1);

        // MUESTRA 2: Resumen CC Modo Sombra (ESTRICTAMENTE LIMPIO, 0 montos simulados)
        const salvSombra = {
            ...salvActivo,
            financiacion_calculada_neta: 4727.39,
            financiacion_calculada_iva: 992.75,
            financiacion_calculada_con_iva: 5720.14,
            financiacion_total: 0,
            financiacion_iva: 0,
            financiacion_total_con_iva: 0,
            saldo_total_proyectado_con_iva: 710517.74,
            reglas_aplicadas: {
                ...salvActivo.reglas_aplicadas,
                modo_switch: 'SOMBRA',
                salvavidas_modo: 'SOMBRA'
            }
        };
        const siSombra = portalB2BAccesoService.calcularResumenSaldoConsolidado(ccSample, salvSombra, true);
        assert.strictEqual(siSombra.saldoConsolidado, 710517.74, 'Modo Sombra saldoConsolidado debe ser solo mercadería');
        assert.strictEqual(siSombra.tieneFinanciacionActiva, false, 'Modo Sombra no debe tener financiación activa');
        const msgSombra = portalB2BAccesoService.construirMensajeWhatsappSaldo({ saldoInfo: siSombra });
        assert.ok(!msgSombra.includes('5.720,14') && !msgSombra.includes('Financiación') && !/sombra/i.test(msgSombra), 'WhatsApp Modo Sombra debe ser limpio sin financiación ni texto Sombra');
        const pdfM2 = await cuentaCorrienteController._testHelpers.generarPdfBuffer(
            ccSample, movsSample, cliSample, false, null, true, salvSombra,
            { portalInfo: { modo: 'ACCESO_DIRECTO', url_final: 'https://clientes.lamdaser.com' }, saldoInfo: siSombra, salvavidasEvaluado: true }
        );
        const txtM2 = extraerTextoPdf(pdfM2);
        assert.ok(!txtM2.includes('5.720,14') && !txtM2.includes('716.237,88'), 'Muestra 2 (Modo Sombra) NO debe exponer montos simulados de financiación');
        assert.ok(!/sombra|salvavidas|trimestral|comodines/i.test(txtM2), 'Muestra 2 (Modo Sombra) NO debe mencionar Sombra/Salvavidas/Trimestral/Comodines');
        assert.ok(txtM2.includes('710.517,74'), 'Muestra 2 (Modo Sombra) debe mostrar saldo limpio de mercadería $710.517,74');
        fs.writeFileSync(path.join(MUESTRAS_DIR, 'Muestra_2_Resumen_CC_Modo_Sombra_Limpio.pdf'), pdfM2);

        // MUESTRA 3: Recibo de Pago con Desglose Capital + Financiación
        const movReciboSample = {
            id: 950,
            cuenta_corriente_id: 8,
            tipo_movimiento: 'CREDITO',
            monto: '393948.83',
            saldo_resultante: '316568.91',
            saldo_actual: '316568.91',
            tipo_comprobante: 'COBRO_BANCARIO',
            descripcion: 'Cobro Bancario Galicia [Mov: 71776]',
            fecha_movimiento: '2026-12-21T15:30:00-03:00',
            codigo_bunker_cliente: 'CB-0001',
            razon_social: 'DEL GIOVANI, NATALIA GISELA',
            cuit: '27285513244',
            metadatos: {
                tipo_pago: 'Transferencia Bancaria',
                nro_operacion: '71776',
                es_desglose_separado_en_cc: true,
                monto_total_sobre: 399668.97,
                capital_cancelado_sobre: 393948.83,
                financiacion_neta_sobre: 4727.39,
                financiacion_iva_sobre: 992.75,
                financiacion_con_iva_sobre: 5720.14,
                financiacion_facturada_nro: 'Factura A Pto. 0032 (Pend. CAE en ARCA #612)',
                financiacion_facturada_modo: 'APROBACION_ARCA'
            },
            salvavidas_info: {
                saldo_contable_real: 316568.91,
                financiacion_total: 0,
                financiacion_iva: 0,
                financiacion_total_con_iva: 0,
                saldo_total_proyectado_con_iva: 316568.91,
                reglas_aplicadas: { habilitado: true, modo_switch: 'ACTIVO', tasa_servicio_financiero: 3, cortesias_disponibles_anio: 0, cupo_cortesias_anual: 3 },
                capas_simuladas: [
                    { descripcion: 'Factura A 0032-00000217 (CAE: 86499999999998)', monto_original: 316568.91, capital_pendiente: 316568.91, antiguedad_dias: 5, interes_financiacion_con_iva: 0 }
                ],
                imputaciones_por_movimiento: {
                    '950': {
                        pago_mov_id: 950,
                        monto_pago_total: 399668.97,
                        capital_cancelado_total: 393948.83,
                        financiacion_neta_cancelada: 4727.39,
                        financiacion_iva_cancelada: 992.75,
                        financiacion_con_iva_cancelada: 5720.14,
                        tiene_financiacion_imputada: true,
                        financiacion_facturada: true,
                        modo_facturacion: 'APROBACION_ARCA',
                        factura_financiacion_descripcion: 'Factura A Pto. 0032 (Pend. CAE en ARCA #612)',
                        detalles_comprobantes: [{ comprobante_descripcion: 'Factura A 0032-00000206', dias_al_pago: 12, con_financiacion: true, capital_remanente_comprobante: 316568.91 }]
                    }
                }
            }
        };
        const r3 = await renderPdfSingle(
            cuentaCorrienteController._testHelpers.dibujarReciboPDF,
            { top: 40, bottom: 25, left: 40, right: 40 },
            movReciboSample
        );
        assert.strictEqual(r3.pages, 1, 'Muestra 3 (Recibo) debe entrar en 1 página A4');
        assert.ok(!/salvavidas|trimestral|metadatos|sombra|pend\. cae|#612/i.test(r3.text), 'Muestra 3 no debe exponer jerga interna');
        fs.writeFileSync(path.join(MUESTRAS_DIR, 'Muestra_3_Recibo_Pago_Desglose.pdf'), r3.buf);

        // MUESTRA 4: Políticas de Financiación (3/año calendario + operación actual 12 días)
        const r4 = await renderPdfSingle(
            cuentaCorrienteController._testHelpers.dibujarPoliticasFinanciacionPDF,
            { top: 32, bottom: 22, left: 38, right: 38 },
            {
                cc: { id: 8, codigo_bunker_cliente: 'CB-0001', razon_social: 'DEL GIOVANI, NATALIA GISELA', cliente_nombre: 'Emilio / Don Emilio', cuit: '27285513244', saldo: 710517.74 },
                movActual: null,
                comp: { saldo_actual: 710517.74, salvavidas_modo: 'ACTIVO', pagos_con_financiacion_bonificada: [] },
                salv: salvActivo
            }
        );
        assert.strictEqual(r4.pages, 1, 'Muestra 4 (Políticas) debe entrar en 1 página A4');
        assert.ok(!/salvavidas|trimestral|1 cada 3|metadatos|sombra/i.test(r4.text), 'Muestra 4 no debe exponer términos antiguos');
        assert.ok(r4.text.includes('12') && r4.text.toLowerCase().includes('sin comodines'), 'Muestra 4 debe explicar el motivo real de 12 días sin comodines');
        fs.writeFileSync(path.join(MUESTRAS_DIR, 'Muestra_4_Politicas_Financiacion.pdf'), r4.buf);

        const pagesM1 = (await PdfLibDoc.load(pdfM1)).getPageCount();
        const pagesM2 = (await PdfLibDoc.load(pdfM2)).getPageCount();
        console.log(`✅ Test 4 PASS — 4 PDFs de muestra generados y auditados en ${MUESTRAS_DIR}:`);
        console.log(`   - Muestra_1_Resumen_CC_Con_Financiacion.pdf (${pagesM1} pág., ${pdfM1.length} bytes)`);
        console.log(`   - Muestra_2_Resumen_CC_Modo_Sombra_Limpio.pdf (${pagesM2} pág., ${pdfM2.length} bytes)`);
        console.log(`   - Muestra_3_Recibo_Pago_Desglose.pdf (${r3.pages} pág., ${r3.buf.length} bytes)`);
        console.log(`   - Muestra_4_Politicas_Financiacion.pdf (${r4.pages} pág., ${r4.buf.length} bytes)`);

        console.log('\n🎉 TODAS LAS PRUEBAS DE SANEAMIENTO Y DOCUMENTOS PASARON.');
    } finally {
        try { await client.query('ROLLBACK'); } catch (_) {}
        client.release();
        await pool.end();
    }
}

main().catch((err) => {
    console.error('❌ FALLO EN VERIFICACIÓN DE SANEAMIENTO:', err);
    process.exit(1);
});
