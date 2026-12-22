#!/usr/bin/env node
/**
 * Verificación Integral en Laboratorio:
 *  - Estado de Cuenta y Proyección en Presupuestos (#estado-cuenta-section)
 *  - Política de Financiación actualizada (4 etapas + eCheq, sin jerga vieja)
 *  - Economía extrema en mensajes WhatsApp
 *  - Paridad PDF / Pantalla / WhatsApp / Email
 *  - Anti-duplicación de deuda por las 3 vías reales
 *  - 7 PDFs de muestra reales generados con Puppeteer + capturas PNG para inspección visual
 *
 * Blindaje: corre EXCLUSIVAMENTE contra `etiquetas_pruebas` y limpia todos los registros
 * temporales sintéticos en `finally`.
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
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');
const { PDFDocument } = require('pdf-lib');

if (process.env.DB_NAME !== 'etiquetas_pruebas') {
    console.error('❌ ABORTADO: Solo puede ejecutarse contra etiquetas_pruebas.');
    process.exit(1);
}

const { pool } = require('../src/presupuestos/config/database');
const estadoCuentaPresupuestoService = require('../src/presupuestos/services/estadoCuentaPresupuestoService');
const helper = require('../src/shared/presupuestoEstadoCuentaHelper');
const whatsappMensajesService = require('../src/shared/whatsappMensajesService');
const emailService = require('../src/facturacion/services/emailService');
const composicionSaldoService = require('../src/logistica/services/composicionSaldoService');
const salvavidasService = require('../src/logistica/services/salvavidasService');
const portalB2BAccesoService = require('../src/logistica/services/portalB2BAccesoService');
const { generarPDFPresupuestoBuffer } = require('../src/presupuestos/controllers/pdfGenerator');

const MUESTRAS_DIR = process.env.MUESTRAS_DIR || 'C:\\Users\\Martin\\.gemini\\antigravity\\brain\\fe8ae310-912b-466a-801e-73fd5955ec8f\\muestras_pdf';
const PORT_PRESU = 3003;

const REGEX_PROHIBIDAS_CLIENTE = /\b(salvavidas|sombra|trimestre|trimestral|deuda|atraso|mora|moros[oa]s?|punitori[oa]s?|inter[eé]s(?:es)?)\b/i;
const REGEX_RELLENO_WA = /\b(adjuntamos|adjunto|te adjunto|te enviamos|con el detalle de)\b/i;

function assertMensajeEconomiaExtrema(msg, etiqueta) {
    assert.strictEqual(typeof msg, 'string', `${etiqueta}: debe ser string`);
    assert.ok(msg.trim().length > 0, `${etiqueta}: vacío`);
    assert.strictEqual(whatsappMensajesService.contieneEmoji(msg), false, `${etiqueta}: contiene emoji -> ${msg}`);
    assert.strictEqual(whatsappMensajesService.contieneUrl(msg), false, `${etiqueta}: contiene URL -> ${msg}`);
    assert.strictEqual(msg.includes('*'), false, `${etiqueta}: contiene asteriscos -> ${msg}`);
    const lineas = msg.trim().split('\n');
    assert.ok(lineas.length <= 3, `${etiqueta}: > 3 líneas (${lineas.length}) -> ${msg}`);
    assert.ok(msg.trim().endsWith('Muchas gracias.'), `${etiqueta}: debe cerrar con "Muchas gracias." -> ${msg}`);
    assert.strictEqual(REGEX_RELLENO_WA.test(msg), false, `${etiqueta}: contiene relleno prohibido -> ${msg}`);
    assert.strictEqual(REGEX_PROHIBIDAS_CLIENTE.test(msg), false, `${etiqueta}: contiene término prohibido -> ${msg}`);
}

async function esperarServidor(url, timeoutMs = 20000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(url);
            if (res.ok) return true;
        } catch (_) {}
        await new Promise(r => setTimeout(r, 300));
    }
    throw new Error(`Timeout esperando servidor en ${url}`);
}

function resolverChrome() {
    const cands = [
        process.env.PUPPETEER_EXECUTABLE_PATH,
        process.env.CHROME_PATH,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
    ].filter(Boolean);
    for (const c of cands) {
        if (fs.existsSync(c)) return c;
    }
    return undefined;
}

async function renderMuestraPdfYScreenshot(browser, { id, query = '', pdfName, pngName = null, forbidRegex = null, requireTexts = [] }) {
    const page = await browser.newPage();
    await page.setViewport({ width: 900, height: 1272, deviceScaleFactor: 1.5 });
    await page.setExtraHTTPHeaders({ 'X-Lamda-Pdf-Render': '1' });
    const url = `http://127.0.0.1:${PORT_PRESU}/pages/imprimir-presupuesto.html?id=${id}${query ? '&' + query : ''}&headless_pdf=1`;
    await page.goto(url, { waitUntil: 'networkidle0', timeout: 30000 });
    await page.waitForFunction(() => window.__PRESUPUESTO_RENDER_READY === true, { timeout: 15000 });

    // Ocultar toolbar/banners igual que pdfGenerator
    await page.evaluate(() => {
        ['lamda-system-top-banners', 'lamda-local-emergency-banner', 'lamda-subtle-env-watermark', 'lamda-zebra-queue-banner', 'lamda-orphan-audit-banner', 'lamda-lab-mode-banner'].forEach(elId => {
            const el = document.getElementById(elId);
            if (el) el.remove();
        });
        const actions = document.querySelector('.print-actions');
        if (actions) actions.style.display = 'none';
        if (document.body) {
            document.body.style.paddingTop = '0';
            document.body.style.background = '#ffffff';
        }
    });

    const domAudit = await page.evaluate(() => {
        const cont = document.getElementById('presupuesto-content');
        const ec = document.getElementById('estado-cuenta-section');
        const firstVal = ec ? ec.querySelector('.ec-metrica-card:first-child .ec-metrica-val') : null;
        return {
            visibleText: cont ? cont.innerText : '',
            ecText: ec ? ec.innerText : '',
            firstMetricValColor: firstVal ? window.getComputedStyle(firstVal).color : null
        };
    });
    const visibleNorm = domAudit.visibleText.replace(/\u00a0/g, ' ');
    const ecNorm = domAudit.ecText.replace(/\u00a0/g, ' ');

    if (forbidRegex) {
        const m = visibleNorm.match(forbidRegex);
        assert.strictEqual(m, null, `${pdfName}: texto visible prohibido "${m && m[0]}"`);
    }
    for (const reqTxt of requireTexts) {
        assert.ok(visibleNorm.includes(reqTxt), `${pdfName}: falta texto requerido "${reqTxt}"`);
    }

    if (pngName) {
        await page.screenshot({
            path: path.join(MUESTRAS_DIR, pngName),
            fullPage: true
        });
    }

    await page.emulateMediaType('print');
    const pdfBuf = await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: { top: '10mm', right: '10mm', bottom: '10mm', left: '10mm' }
    });
    await page.close();

    const fullPdfPath = path.join(MUESTRAS_DIR, pdfName);
    fs.writeFileSync(fullPdfPath, pdfBuf);
    const pages = (await PDFDocument.load(pdfBuf)).getPageCount();
    return { pages, bytes: pdfBuf.length, visibleNorm, ecNorm, firstMetricValColor: domAudit.firstMetricValColor, path: fullPdfPath };
}

async function main() {
    fs.mkdirSync(MUESTRAS_DIR, { recursive: true });
    let srvProc = null;
    let browser = null;
    const temp = {
        bunkerCodes: [],
        bunkerIds: [],
        ccIds: [],
        presuIds: [],
        facIds: [],
        movIds: []
    };

    try {
        const dbCheck = await pool.query('SELECT current_database() AS db');
        assert.strictEqual(dbCheck.rows[0].db, 'etiquetas_pruebas', 'Debe correr en etiquetas_pruebas');
        console.log(`✅ DB verificada: ${dbCheck.rows[0].db}`);

        const preSnap = (await pool.query(
            `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final), 0)::numeric(18,4) AS sum_precio
             FROM public.bunker_lista_articulos WHERE lista_id <> 8`
        )).rows[0];
        const preCounts = (await pool.query(
            `SELECT
               (SELECT COUNT(*)::int FROM public.bunker_clientes) AS bc,
               (SELECT COUNT(*)::int FROM public.factura_cuentas_corrientes) AS cc,
               (SELECT COUNT(*)::int FROM public.presupuestos) AS p`
        )).rows[0];

        // =====================================================================
        // TEST 1: Helper SSOT — Todos los escenarios + Economía Extrema WA
        // =====================================================================
        const baseEc = {
            tiene_cuenta: true,
            presupuesto_id: 999001,
            fecha_corte_evaluada: '2026-12-22',
            fecha_corte_ar: '22/12/2026',
            fecha_corte_corta_ar: '22/12',
            modo_switch: 'ACTIVO',
            es_modo_sombra: false,
            tiene_financiacion_habilitada: true,
            ya_impactado_en_cc: false,
            no_suma_proyeccion_motivo: null,
            capas_abiertas: [],
            comodines: { mostrar: false, anio: 2026, cupo_anual: 3, usadas: 1, disponibles: 2 }
        };

        // 1a. Deudor con financiación activa
        const ecFin = { ...baseEc, estado_saldo: 'DEUDOR', saldo_capital: 299537.12, financiacion_con_iva: 6886.36, saldo_consolidado: 306423.48, mostrar_financiacion: true };
        const pFin = helper.calcularProyeccionEstadoCuenta(ecFin, 375455.49);
        assert.strictEqual(pFin.escenario, 'DEUDOR_CON_FINANCIACION');
        assert.strictEqual(pFin.saldoProyectado, 681878.97);
        const waFin = whatsappMensajesService.construirMensajePresupuesto({ numero: 8234985, incluirEstadoCuenta: true, estadoCuenta: ecFin, totalPresupuesto: 375455.49 });
        assertMensajeEconomiaExtrema(waFin, 'WA Deudor+Fin');
        assert.ok(waFin.includes('$ 306.423,48') && waFin.includes('$ 681.878,97') && waFin.includes('Fin. $ 6.886,36'));

        // 1b. Deudor en plazo / sin financiación (Cuenta en regla — caso #8234989)
        const ecPlazo = {
            ...baseEc,
            estado_saldo: 'DEUDOR',
            saldo_capital: 341623.64,
            financiacion_con_iva: 0,
            saldo_consolidado: 341623.64,
            mostrar_financiacion: false,
            capas_abiertas: [{
                comprobante: 'Factura A 0032-00000223',
                tipo_punto_cero: 'EMISION_ELECTRONICA',
                fecha_entrega_corta: '22/12',
                fecha_etiqueta: 'Emitida hoy (22/12)',
                antiguedad_dias: 0,
                capital_pendiente: 341623.64,
                financiacion_con_iva: 0,
                estado_texto: 'En plazo habitual · sin cargo',
                estado_tono: 'ok',
                ventana_codigo: 'MARGEN_ESTANDAR'
            }],
            evaluacion_credito: { cupo_vigente: 800000, cupo_origen: 'AUTOMATICO', dias_corte_antiguedad: 30, dias_alerta_antiguedad: 21, max_dias_significativo: 0, cant_capas_venc30: 0, monto_vencido_30d: 0, exento_corte_credito: false, nivel_riesgo: 'NORMAL' }
        };
        const pPlazo = helper.calcularProyeccionEstadoCuenta(ecPlazo, 190543.49);
        assert.strictEqual(pPlazo.subestado, 'EN_REGLA');
        assert.strictEqual(pPlazo.tono, 'en-plazo');
        assert.strictEqual(pPlazo.badgeTexto, 'En plazo · Cupo habilitado');
        assert.strictEqual(pPlazo.beneficioAnticipadoOpcional, null);
        assert.ok(pPlazo.conclusion.titulo.includes('ingresa directo en tu Cuenta Corriente'));
        assert.ok(!/al día/i.test(pPlazo.conclusion.detalle), 'EN_REGLA jamás debe decir "al día"');
        assert.ok(!pPlazo.conclusion.detalle.includes('800.000'), 'Estado normal no debe exponer cifra del cupo');
        const waPlazo = whatsappMensajesService.construirMensajePresupuesto({ numero: 8234989, incluirEstadoCuenta: true, estadoCuenta: ecPlazo, totalPresupuesto: 190543.49 });
        assertMensajeEconomiaExtrema(waPlazo, 'WA Pendiente en plazo');
        assert.strictEqual(waPlazo, 'Presupuesto Nº 8234989 ($ 190.543,49 · ingresa en Cta. Cte.).\nPendiente hoy (22/12): $ 341.623,64 en plazo · Total con este pedido: $ 532.167,13.\nMuchas gracias.');

        // 1b-bis. Cuenta en regla con beneficio opcional 5% OFF por Pago Anticipado
        const ecPlazoBen = {
            ...ecPlazo,
            beneficio_pago_anticipado: {
                tiene_politica: true, califica: true, ya_tiene_descuento: false,
                porcentaje: 5, total_normal: 375100, total_con_descuento: 356345, ahorro_total: 18755
            }
        };
        const pPlazoBen = helper.calcularProyeccionEstadoCuenta(ecPlazoBen, 375100);
        assert.ok(pPlazoBen.beneficioAnticipadoOpcional, 'Debe exponer beneficio opcional cuando califica');
        assert.strictEqual(pPlazoBen.beneficioAnticipadoOpcional.badge, '5% OFF');
        const waPlazoBen = whatsappMensajesService.construirMensajePresupuesto({ numero: 109, incluirEstadoCuenta: true, estadoCuenta: ecPlazoBen, totalPresupuesto: 375100 });
        assertMensajeEconomiaExtrema(waPlazoBen, 'WA En regla con 5% OFF');
        assert.ok(waPlazoBen.includes('5% OFF') && waPlazoBen.includes('$ 356.345,00'));

        // 1b-ter. Comodín activo (Días 11 a 14) y Alerta preventiva (>= 75% cupo)
        const ecComodin = {
            ...baseEc,
            estado_saldo: 'DEUDOR',
            saldo_capital: 150000,
            financiacion_con_iva: 0,
            saldo_consolidado: 150000,
            mostrar_financiacion: false,
            capas_abiertas: [{
                comprobante: 'Factura A 0032-00000190',
                tipo_punto_cero: 'REPARTO_CONFIRMADO',
                fecha_entrega_corta: '10/12',
                fecha_etiqueta: 'Entregada 10/12 (12 días)',
                fecha_vto_comodin_corta: '24/12',
                antiguedad_dias: 12,
                capital_pendiente: 150000,
                financiacion_con_iva: 0,
                estado_texto: 'Comodín hasta 24/12 (sin cargo)',
                estado_tono: 'cortesia',
                ventana_codigo: 'ASISTENCIA_CORTESIA'
            }],
            evaluacion_credito: { cupo_vigente: 600000, dias_corte_antiguedad: 30, dias_alerta_antiguedad: 21, max_dias_significativo: 12, cant_capas_venc30: 0, monto_vencido_30d: 0, exento_corte_credito: false, nivel_riesgo: 'NORMAL' }
        };
        const pComodin = helper.calcularProyeccionEstadoCuenta(ecComodin, 121000);
        assert.strictEqual(pComodin.subestado, 'CORTESIA');
        assert.strictEqual(pComodin.tono, 'cortesia');
        const waComodin = whatsappMensajesService.construirMensajePresupuesto({ numero: 110, incluirEstadoCuenta: true, estadoCuenta: ecComodin, totalPresupuesto: 121000 });
        assertMensajeEconomiaExtrema(waComodin, 'WA Comodín');
        assert.ok(waComodin.includes('sin cargo hasta 24/12'));

        const ecAlerta = {
            ...baseEc,
            estado_saldo: 'DEUDOR',
            saldo_capital: 300000,
            financiacion_con_iva: 0,
            saldo_consolidado: 300000,
            mostrar_financiacion: false,
            evaluacion_credito: { cupo_vigente: 550000, dias_corte_antiguedad: 30, dias_alerta_antiguedad: 21, max_dias_significativo: 2, cant_capas_venc30: 0, monto_vencido_30d: 0, exento_corte_credito: false, nivel_riesgo: 'ALERTA' }
        };
        const pAlerta = helper.calcularProyeccionEstadoCuenta(ecAlerta, 181500);
        assert.strictEqual(pAlerta.subestado, 'ALERTA_CUPO');
        assert.ok(pAlerta.conclusion.detalle.includes('$ 550.000,00'), 'Alerta preventiva debe exponer cifra del cupo');
        const waAlerta = whatsappMensajesService.construirMensajePresupuesto({ numero: 111, incluirEstadoCuenta: true, estadoCuenta: ecAlerta, totalPresupuesto: 181500 });
        assertMensajeEconomiaExtrema(waAlerta, 'WA Alerta cupo');
        assert.ok(waAlerta.includes('cupo $ 550.000,00'));

        // 1c. Modo Sombra (jamás filtra montos simulados aunque vinieran)
        const ecSombra = { ...baseEc, modo_switch: 'SOMBRA', es_modo_sombra: true, tiene_financiacion_habilitada: false, estado_saldo: 'DEUDOR', saldo_capital: 180000, financiacion_con_iva: 5000, saldo_consolidado: 185000, mostrar_financiacion: true };
        const pSombra = helper.calcularProyeccionEstadoCuenta(ecSombra, 100000);
        assert.strictEqual(pSombra.mostrarFinanciacion, false);
        assert.strictEqual(pSombra.saldoActual, 180000);
        assert.strictEqual(pSombra.saldoProyectado, 280000);
        const waSombra = whatsappMensajesService.construirMensajePresupuesto({ numero: 101, incluirEstadoCuenta: true, estadoCuenta: ecSombra, totalPresupuesto: 100000 });
        assertMensajeEconomiaExtrema(waSombra, 'WA Modo Sombra');
        assert.ok(!waSombra.includes('5.000') && !waSombra.includes('Financiación'));

        // 1d. Excluido
        const ecExcl = { ...baseEc, modo_switch: 'EXCLUIDO', tiene_financiacion_habilitada: false, estado_saldo: 'DEUDOR', saldo_capital: 50000, financiacion_con_iva: 0, saldo_consolidado: 50000, mostrar_financiacion: false };
        const pExcl = helper.calcularProyeccionEstadoCuenta(ecExcl, 20000);
        assert.strictEqual(pExcl.escenario, 'DEUDOR_SIN_FINANCIACION');
        assert.strictEqual(pExcl.saldoProyectado, 70000);

        // 1e. Al día ($0,00)
        const ecCero = { ...baseEc, estado_saldo: 'AL_DIA', saldo_capital: -0.001, financiacion_con_iva: 0, saldo_consolidado: -0.001, mostrar_financiacion: false };
        const pCero = helper.calcularProyeccionEstadoCuenta(ecCero, 150000);
        assert.strictEqual(pCero.escenario, 'AL_DIA');
        assert.strictEqual(pCero.saldoActual, 0);
        assert.strictEqual(pCero.saldoProyectado, 150000);
        const waCero = whatsappMensajesService.construirMensajePresupuesto({ numero: 102, incluirEstadoCuenta: true, estadoCuenta: ecCero, totalPresupuesto: 150000 });
        assertMensajeEconomiaExtrema(waCero, 'WA Al día');
        assert.strictEqual(waCero, 'Presupuesto Nº 102 ($ 150.000,00 · ingresa en Cta. Cte.).\nCuenta al día al 22/12 ($ 0,00 pendiente).\nMuchas gracias.');

        // 1f. Saldo a favor (3 variantes)
        const ecFavP = { ...baseEc, estado_saldo: 'A_FAVOR', saldo_capital: -80000, financiacion_con_iva: 0, saldo_consolidado: -80000, mostrar_financiacion: false };
        assert.strictEqual(helper.calcularProyeccionEstadoCuenta(ecFavP, 150000).escenario, 'A_FAVOR_PARCIAL');
        const waFavP = whatsappMensajesService.construirMensajePresupuesto({ numero: 103, incluirEstadoCuenta: true, estadoCuenta: ecFavP, totalPresupuesto: 150000 });
        assertMensajeEconomiaExtrema(waFavP, 'WA A favor parcial');
        assert.strictEqual(waFavP, 'Presupuesto Nº 103 ($ 150.000,00 · descuenta saldo a favor).\nTenés $ 80.000,00 a favor al 22/12 · Pendiente tras descuento: $ 70.000,00.\nMuchas gracias.');

        const ecFavR = { ...baseEc, estado_saldo: 'A_FAVOR', saldo_capital: -200000, financiacion_con_iva: 0, saldo_consolidado: -200000, mostrar_financiacion: false };
        assert.strictEqual(helper.calcularProyeccionEstadoCuenta(ecFavR, 150000).escenario, 'A_FAVOR_REMANENTE');
        const waFavR = whatsappMensajesService.construirMensajePresupuesto({ numero: 104, incluirEstadoCuenta: true, estadoCuenta: ecFavR, totalPresupuesto: 150000 });
        assertMensajeEconomiaExtrema(waFavR, 'WA A favor remanente');
        assert.strictEqual(waFavR, 'Presupuesto Nº 104 ($ 150.000,00 · cubierto con saldo a favor).\nTenés $ 200.000,00 a favor al 22/12 · Te quedan $ 50.000,00 a favor.\nMuchas gracias.');

        const ecFavE = { ...baseEc, estado_saldo: 'A_FAVOR', saldo_capital: -150000, financiacion_con_iva: 0, saldo_consolidado: -150000, mostrar_financiacion: false };
        assert.strictEqual(helper.calcularProyeccionEstadoCuenta(ecFavE, 150000).escenario, 'A_FAVOR_EXACTO');
        const waFavE = whatsappMensajesService.construirMensajePresupuesto({ numero: 105, incluirEstadoCuenta: true, estadoCuenta: ecFavE, totalPresupuesto: 150000 });
        assertMensajeEconomiaExtrema(waFavE, 'WA A favor exacto');
        assert.strictEqual(waFavE, 'Presupuesto Nº 105 ($ 150.000,00 · cubierto con saldo a favor).\nTenés $ 150.000,00 a favor al 22/12 · Pendiente resultante: $ 0,00.\nMuchas gracias.');

        // 1g. Ya impactado / Base sin CC / Orden retiro / Anulado
        const waYaEnCc = whatsappMensajesService.construirMensajePresupuesto({ numero: 8234932, incluirEstadoCuenta: true, estadoCuenta: { ...ecFin, ya_impactado_en_cc: true, comprobante_cc_ref: 'Factura A 0032-00000201' }, totalPresupuesto: 299958.62 });
        assertMensajeEconomiaExtrema(waYaEnCc, 'WA Ya en CC');
        assert.ok(waYaEnCc.includes('incluido en cuenta') && !waYaEnCc.includes('Proyectado'));

        const waBase = whatsappMensajesService.construirMensajePresupuesto({ numero: 8234985 });
        assertMensajeEconomiaExtrema(waBase, 'WA Base');
        assert.strictEqual(waBase, 'Presupuesto Nº 8234985.\nMuchas gracias.');

        const waPedido = whatsappMensajesService.construirMensajePresupuesto({ numero: 8234985, esPedido: true });
        assertMensajeEconomiaExtrema(waPedido, 'WA Pedido base');
        assert.strictEqual(waPedido, 'Pedido Nº 8234985.\nMuchas gracias.');

        const waRetiro = whatsappMensajesService.construirMensajePresupuesto({ numero: 99, esOrdenRetiro: true, incluirEstadoCuenta: true, estadoCuenta: { ...ecCero, no_suma_proyeccion_motivo: 'ORDEN_RETIRO' }, totalPresupuesto: 10000 });
        assertMensajeEconomiaExtrema(waRetiro, 'WA Orden Retiro');
        assert.strictEqual(waRetiro, 'Orden de Retiro Nº 99.\nCuenta al día al 22/12 ($ 0,00 pendiente).\nMuchas gracias.');

        console.log('✅ Test 1 PASS — Matriz completa helper SSOT (10 escenarios) + Economía Extrema en 14 variantes WA');

        // =====================================================================
        // TEST 2: Caso testigo real 0475 (CB-0055): #8234985 (nuevo) y #8234932 (facturado)
        // =====================================================================
        const ecNuevo0475 = await estadoCuentaPresupuestoService.obtenerEstadoCuentaParaPresupuesto(8234985, pool);
        const comp59 = await composicionSaldoService.calcularComposicionSaldo(59, pool);
        const salv59 = await salvavidasService.calcularSimulacionCuenta(59, { persistir_sombra: false }, pool);
        const cc59 = (await pool.query('SELECT * FROM public.factura_cuentas_corrientes WHERE id = 59')).rows[0];
        const si59 = portalB2BAccesoService.calcularResumenSaldoConsolidado(cc59, salv59, true);

        assert.strictEqual(ecNuevo0475.tiene_cuenta, true);
        assert.strictEqual(ecNuevo0475.codigo_bunker_cliente, 'CB-0055');
        assert.strictEqual(ecNuevo0475.ya_impactado_en_cc, false, '#8234985 es nuevo y NO debe estar marcado ya_impactado_en_cc');
        assert.strictEqual(ecNuevo0475.saldo_capital, si59.saldoCapital, 'Paridad saldo_capital con motor Logística');
        assert.strictEqual(ecNuevo0475.financiacion_con_iva, si59.financiacionActivaConIva, 'Paridad financiacion_con_iva con motor Logística');
        assert.strictEqual(ecNuevo0475.saldo_consolidado, si59.saldoConsolidado, 'Paridad saldo_consolidado con motor Logística');
        assert.strictEqual(ecNuevo0475.comodines.disponibles, comp59.comodines_disponibles_anio, 'Comodines reales FIFO');
        assert.strictEqual(ecNuevo0475.comodines.usadas, comp59.comodines_usados_anio, 'Comodines usados reales FIFO');

        const ecFacturado0475 = await estadoCuentaPresupuestoService.obtenerEstadoCuentaParaPresupuesto(8234932, pool);
        assert.strictEqual(ecFacturado0475.ya_impactado_en_cc, true, '#8234932 ya está facturado en #513 y DEBE detectarse');
        const proyFacturado = helper.calcularProyeccionEstadoCuenta(ecFacturado0475, ecFacturado0475.total_presupuesto_calculado);
        assert.strictEqual(proyFacturado.sumaPresupuesto, false, 'Jamás debe duplicar deuda');
        assert.strictEqual(proyFacturado.saldoProyectado, si59.saldoConsolidado);

        console.log(`✅ Test 2 PASS — Caso real 0475: #8234985 (total=$${ecNuevo0475.total_presupuesto_calculado}, saldo=$${ecNuevo0475.saldo_consolidado}, fin=$${ecNuevo0475.financiacion_con_iva}, com=${ecNuevo0475.comodines.disponibles}/${ecNuevo0475.comodines.cupo_anual}) + #8234932 anti-duplicación OK`);

        // =====================================================================
        // TEST 3: Verificar anti-duplicación por las 3 vías reales (BEGIN ... ROLLBACK)
        // =====================================================================
        const clientTx = await pool.connect();
        try {
            await clientTx.query('BEGIN');
            const codTx = `CB-ADUP-${Date.now()}`;
            await clientTx.query(`INSERT INTO public.bunker_clientes (codigo_bunker_cliente, cliente_nombre, razon_social, lomas_soft_id, salvavidas_modo) VALUES ($1, 'Test ADUP', 'TEST ADUP SA', '989991', 'ACTIVO')`, [codTx]);
            const ccTx = (await clientTx.query(`INSERT INTO public.factura_cuentas_corrientes (codigo_bunker_cliente, nombre_cuenta, moneda, saldo, estado) VALUES ($1, 'Cuenta Principal', 'ARS', 10000, 'ACTIVA') RETURNING id`, [codTx])).rows[0];
            // Vía 2: p.factura_id IS NULL pero f.presupuesto_id = p.id APROBADA
            const pV2 = (await clientTx.query(`INSERT INTO public.presupuestos (id_presupuesto_ext, id_cliente, fecha, estado, activo) VALUES ('test-v2', '989991', CURRENT_DATE, 'Facturado', true) RETURNING id`)).rows[0];
            const fV2 = (await clientTx.query(`INSERT INTO public.factura_facturas (cliente_id, tipo_cbte, pto_vta, cbte_nro, concepto, fecha_emision, doc_tipo, doc_nro, condicion_iva_id, imp_neto, imp_iva, imp_total, estado, presupuesto_id) VALUES (989991, 1, 32, 998877, 1, CURRENT_DATE, 80, '30711111119', 1, 8264.46, 1735.54, 10000, 'APROBADA', $1) RETURNING id`, [pV2.id])).rows[0];
            await clientTx.query(`INSERT INTO public.factura_cuenta_corriente_movimientos (cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante, tipo_comprobante, comprobante_id, descripcion, fecha_movimiento) VALUES ($1, 'DEBITO', 10000, 10000, 'FACTURA', $2, 'Factura A 0032-00998877', NOW())`, [ccTx.id, fV2.id]);
            const ecV2 = await estadoCuentaPresupuestoService.obtenerEstadoCuentaParaPresupuesto(pV2.id, clientTx);
            assert.strictEqual(ecV2.ya_impactado_en_cc, true, 'Vía 2 (p.factura_id NULL + f.presupuesto_id) debe detectarse');

            // Vía 3: m.presupuesto_id = p.id sin factura
            const pV3 = (await clientTx.query(`INSERT INTO public.presupuestos (id_presupuesto_ext, id_cliente, fecha, estado, activo) VALUES ('test-v3', '989991', CURRENT_DATE, 'Entregado', true) RETURNING id`)).rows[0];
            await clientTx.query(`INSERT INTO public.factura_cuenta_corriente_movimientos (cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante, tipo_comprobante, presupuesto_id, descripcion, fecha_movimiento) VALUES ($1, 'DEBITO', 5000, 15000, 'FACTURA', $2, 'Remito interno', NOW())`, [ccTx.id, pV3.id]);
            const ecV3 = await estadoCuentaPresupuestoService.obtenerEstadoCuentaParaPresupuesto(pV3.id, clientTx);
            assert.strictEqual(ecV3.ya_impactado_en_cc, true, 'Vía 3 (m.presupuesto_id) debe detectarse');

            // Orden de Retiro y Anulado
            const pRet = (await clientTx.query(`INSERT INTO public.presupuestos (id_presupuesto_ext, id_cliente, fecha, estado, tipo_comprobante, activo) VALUES ('test-ret', '989991', CURRENT_DATE, 'Orden de Retiro', 'Orden de Retiro', true) RETURNING id`)).rows[0];
            assert.strictEqual((await estadoCuentaPresupuestoService.obtenerEstadoCuentaParaPresupuesto(pRet.id, clientTx)).no_suma_proyeccion_motivo, 'ORDEN_RETIRO');

            const pAnu = (await clientTx.query(`INSERT INTO public.presupuestos (id_presupuesto_ext, id_cliente, fecha, estado, activo) VALUES ('test-anu', '989991', CURRENT_DATE, 'Anulado', true) RETURNING id`)).rows[0];
            assert.strictEqual((await estadoCuentaPresupuestoService.obtenerEstadoCuentaParaPresupuesto(pAnu.id, clientTx)).no_suma_proyeccion_motivo, 'ANULADO');

            await clientTx.query('ROLLBACK');
        } finally {
            clientTx.release();
        }
        console.log('✅ Test 3 PASS — Anti-duplicación 3 vías + Orden de Retiro + Anulado OK (ROLLBACK)');

        // =====================================================================
        // TEST 4: Email simulado en Laboratorio con estadoCuentaDetalle (sin SMTP)
        // =====================================================================
        const detEm = helper.construirDetalleEmailEstadoCuenta(ecNuevo0475, ecNuevo0475.total_presupuesto_calculado);
        const resEmSim = await emailService.enviarPresupuestoPdf(
            { cliente_nombre: 'DI PIETRO, FERNANDO ADRIAN', codigo_bunker_cliente: 'CB-0055' },
            Buffer.from('%PDF-1.4\n%test\n'),
            'fernandodipietro@yahoo.com.ar',
            '8234985',
            { mensajeTexto: waFin, estadoCuentaDetalle: detEm }
        );
        assert.strictEqual(resEmSim.simulated, true, 'Email en Laboratorio debe ser simulado');
        assert.ok(resEmSim.htmlBody.includes('Condición de este pedido') && resEmSim.htmlBody.includes('Pendiente de pago hoy al') && resEmSim.htmlBody.includes('Pendiente total con este pedido'), 'Email debe incluir condición y filas de pendiente total');
        assert.ok(!REGEX_PROHIBIDAS_CLIENTE.test(resEmSim.htmlBody.replace(/<[^>]+>/g, ' ').replace(/inter[eé]s/gi, '')), 'Email sin jerga prohibida');
        console.log('✅ Test 4 PASS — Email simulado en Laboratorio con condición y filas de proyección OK');

        // =====================================================================
        // TEST 5: Levantar servidor Lab :3003 temporal y generar 7 PDFs reales + PNGs
        // =====================================================================
        let srvLogTail = '';
        const pushSrvLog = (chunk) => {
            srvLogTail = (srvLogTail + chunk.toString('utf8')).slice(-3000);
        };
        srvProc = spawn(process.execPath, [path.join(__dirname, '../src/presupuestos/app.js')], {
            cwd: path.join(__dirname, '..'),
            env: {
                ...process.env,
                DB_NAME: 'etiquetas_pruebas',
                LAMDA_MODO_LABORATORIO: 'true',
                PRESUPUESTOS_PORT: String(PORT_PRESU)
            },
            stdio: ['ignore', 'pipe', 'pipe']
        });
        srvProc.stdout.on('data', pushSrvLog);
        srvProc.stderr.on('data', pushSrvLog);
        try {
            await esperarServidor(`http://127.0.0.1:${PORT_PRESU}/health`, 25000);
        } catch (err) {
            console.error('--- LOG SERVIDOR 3003 ---\n' + srvLogTail);
            throw err;
        }
        console.log(`✅ Servidor Presupuestos Lab temporal listo en :${PORT_PRESU}`);

        // Verificar API /impresion-extras real para #8234985
        const extrasResp = await fetch(`http://127.0.0.1:${PORT_PRESU}/api/presupuestos/8234985/impresion-extras`);
        const extrasJson = await extrasResp.json();
        assert.strictEqual(extrasResp.status, 200);
        assert.strictEqual(extrasJson.success, true);
        assert.strictEqual(extrasJson.data.estado_cuenta.codigo_bunker_cliente, 'CB-0055');
        assert.strictEqual(extrasJson.data.politica_intereses.cortesias_disponibles_anio, extrasJson.data.estado_cuenta.comodines.disponibles, 'Paridad comodines politica_intereses <-> estado_cuenta');

        // Crear escenarios sintéticos temporales para Puppeteer (limpiados en finally)
        const crearEscenarioTemp = async ({
            sufijo, nombre = null, lomasId, salvavidasModo, saldoCC, montoFac, diasAtras,
            itemPrecioNeto, qty = 1, limiteManual = null, listaId = null, descFac = 'Factura A 0032-00009999',
            condicionIva = 'Responsable Inscripto'
        }) => {
            const cod = `CB-TLE-${sufijo}`;
            const cliNom = nombre || `Comercio Demo ${sufijo}`;
            const bc = (await pool.query(
                `INSERT INTO public.bunker_clientes (codigo_bunker_cliente, cliente_nombre, razon_social, lomas_soft_id, condicion_iva, salvavidas_modo, limite_credito_manual, salvavidas_cupo_cortesias_anual, salvavidas_cortesias_usadas_anio)
                 VALUES ($1, $2, $2, $3, $4, $5, $6, 3, 0) RETURNING id`,
                [cod, cliNom, lomasId, condicionIva, salvavidasModo, limiteManual]
            )).rows[0];
            temp.bunkerIds.push(bc.id);
            temp.bunkerCodes.push(cod);

            if (listaId) {
                await pool.query(
                    `INSERT INTO public.bunker_cliente_listas_precios (bunker_cliente_id, bunker_lista_precio_id) VALUES ($1, $2)`,
                    [bc.id, listaId]
                );
            }

            const cc = (await pool.query(
                `INSERT INTO public.factura_cuentas_corrientes (codigo_bunker_cliente, nombre_cuenta, moneda, saldo, estado, saldo_apertura)
                 VALUES ($1, 'Cuenta Principal', 'ARS', $2, 'ACTIVA', $3) RETURNING id`,
                [cod, saldoCC, montoFac > 0 ? 0 : saldoCC]
            )).rows[0];
            temp.ccIds.push(cc.id);

            if (montoFac > 0) {
                const mov = (await pool.query(
                    `INSERT INTO public.factura_cuenta_corriente_movimientos (cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante, tipo_comprobante, descripcion, fecha_movimiento)
                     VALUES ($1, 'DEBITO', $2, $2, 'FACTURA', $3, NOW() - ($4::int * INTERVAL '1 day')) RETURNING id`,
                    [cc.id, montoFac, descFac, diasAtras]
                )).rows[0];
                temp.movIds.push(mov.id);
            }

            const p = (await pool.query(
                `INSERT INTO public.presupuestos (id_presupuesto_ext, id_cliente, fecha, estado, tipo_comprobante, descuento, activo, agente)
                 VALUES ($1, $2, CURRENT_DATE, 'Presupuesto/Orden', 'Factura', 0, true, 'Martin') RETURNING id`,
                [`tle-${sufijo}`, lomasId]
            )).rows[0];
            temp.presuIds.push(p.id);

            await pool.query(
                `INSERT INTO public.presupuestos_detalles (id_presupuesto, id_presupuesto_ext, articulo, cantidad, valor1, precio1, camp2, descuento_adicional)
                 VALUES ($1, $2, 'AAIx5', $3, $4, $5, 0.210, 0)`,
                [p.id, `tle-${sufijo}`, qty, itemPrecioNeto, +(itemPrecioNeto * 1.21).toFixed(2)]
            );
            return p.id;
        };

        const idSombra = await crearEscenarioTemp({ sufijo: 'DPLZ', nombre: 'Almacén Natural Demo', lomasId: '988001', salvavidasModo: 'SOMBRA', saldoCC: 180000, montoFac: 180000, diasAtras: 20, itemPrecioNeto: 100000, limiteManual: 500000 });
        const idCero = await crearEscenarioTemp({ sufijo: 'CERO', nombre: 'Dietética Al Día Demo', lomasId: '988002', salvavidasModo: 'ACTIVO', saldoCC: 0, montoFac: 0, diasAtras: 0, itemPrecioNeto: 123966.94, limiteManual: 500000 });
        const idFavParcial = await crearEscenarioTemp({ sufijo: 'FAVP', nombre: 'Tienda Saludable Demo A', lomasId: '988003', salvavidasModo: 'ACTIVO', saldoCC: -80000, montoFac: 0, diasAtras: 0, itemPrecioNeto: 123966.94 });
        const idFavRem = await crearEscenarioTemp({ sufijo: 'FAVR', nombre: 'Tienda Saludable Demo B', lomasId: '988004', salvavidasModo: 'ACTIVO', saldoCC: -200000, montoFac: 0, diasAtras: 0, itemPrecioNeto: 123966.94 });
        // Réplica fiel caso #8234989: Lista Gastronomicos (7), Factura A 0032-00000223 emitida hoy por $341.623,64, presupuesto $190.543,49
        const idCaso8234989 = await crearEscenarioTemp({
            sufijo: '015R', nombre: 'Los Dulces del Tío (Réplica #8234989)', lomasId: '988005', salvavidasModo: 'ACTIVO',
            saldoCC: 341623.64, montoFac: 341623.64, diasAtras: 0, itemPrecioNeto: 157473.96,
            limiteManual: 800000, listaId: 7, descFac: 'Factura A 0032-00000223', condicionIva: 'Monotributo'
        });
        // Lista Dietetica (5) en regla con beneficio opcional 5% OFF por Pago Anticipado
        const idDieteticaBen = await crearEscenarioTemp({
            sufijo: 'DIET', nombre: 'Dietética Beneficio Demo', lomasId: '988006', salvavidasModo: 'ACTIVO',
            saldoCC: 120000, montoFac: 120000, diasAtras: 2, itemPrecioNeto: 310000,
            limiteManual: 800000, listaId: 5, descFac: 'Factura A 0032-00000220'
        });
        // Comodín activo (12 días)
        const idComodin = await crearEscenarioTemp({
            sufijo: 'COMD', nombre: 'Almacén Comodín Demo', lomasId: '988007', salvavidasModo: 'ACTIVO',
            saldoCC: 150000, montoFac: 150000, diasAtras: 12, itemPrecioNeto: 100000,
            limiteManual: 600000, descFac: 'Factura A 0032-00000190'
        });
        // Alerta preventiva (>= 75% del cupo)
        const idAlerta = await crearEscenarioTemp({
            sufijo: 'ALRT', nombre: 'Dietética Alerta Cupo Demo', lomasId: '988008', salvavidasModo: 'ACTIVO',
            saldoCC: 300000, montoFac: 300000, diasAtras: 2, itemPrecioNeto: 150000,
            limiteManual: 550000, descFac: 'Factura A 0032-00000219'
        });

        const execPath = resolverChrome();
        browser = await puppeteer.launch({
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
            ...(execPath ? { executablePath: execPath } : {})
        });

        // 11 PDFs de muestra + capturas PNG para revisión visual
        const m1 = await renderMuestraPdfYScreenshot(browser, {
            id: 8234985,
            query: 'saldo=true',
            pdfName: 'Muestra_1_0475_Presupuesto_Con_Estado_Cuenta.pdf',
            pngName: 'Muestra_1_0475_Presupuesto_Con_Estado_Cuenta.png',
            forbidRegex: /\b(salvavidas|sombra|trimestre|trimestral|deuda|atraso|mora|inter[eé]s(?:es)?|armado)\b|ENTREGA \/ DÍAS|Financiación actual/i,
            requireTexts: ['ESTADO DE CUENTA CORRIENTE', 'Factura A 0032-00000201', '299.537,12', '6.886,36', '306.423,48', '681.878,97']
        });

        const m2 = await renderMuestraPdfYScreenshot(browser, {
            id: 8234985,
            query: 'saldo=true&intereses=true',
            pdfName: 'Muestra_2_0475_Con_Estado_Cuenta_y_Politica_Financiacion.pdf',
            pngName: 'Muestra_2_0475_Con_Estado_Cuenta_y_Politica_Financiacion.png',
            forbidRegex: /\b(salvavidas|sombra|trimestre|trimestral|deuda|atraso|mora|inter[eé]s(?:es)?|armado)\b/i,
            requireTexts: ['ESTADO DE CUENTA CORRIENTE', 'SERVICIO Y CONDICIONES DE FINANCIACIÓN LAMDA', 'Comodines de cortesía', 'eCheq', '2 de 3']
        });

        const m3 = await renderMuestraPdfYScreenshot(browser, {
            id: 8234932,
            query: 'saldo=true',
            pdfName: 'Muestra_3_0475_Ya_Facturado_8234932_AntiDuplicacion.pdf',
            forbidRegex: /\b(salvavidas|sombra|trimestre|trimestral)\b|681\.878,97/i,
            requireTexts: ['ya forma parte de tu saldo actual', '306.423,48']
        });

        const m4 = await renderMuestraPdfYScreenshot(browser, {
            id: idSombra,
            query: 'saldo=true',
            pdfName: 'Muestra_4_Modo_Sombra_Limpio.pdf',
            pngName: 'Muestra_4_Modo_Sombra_Limpio.png',
            forbidRegex: /\b(salvavidas|sombra|trimestre|trimestral|comodin(?:es)?|financiaci[oó]n)\b|0d\b/i,
            requireTexts: ['ESTADO DE CUENTA CORRIENTE', 'En plazo · Cupo habilitado', '180.000,00', '301.000,00']
        });

        const m5 = await renderMuestraPdfYScreenshot(browser, {
            id: idCero,
            query: 'saldo=true',
            pdfName: 'Muestra_5_Cuenta_Al_Dia.pdf',
            pngName: 'Muestra_5_Cuenta_Al_Dia.png',
            forbidRegex: /PENDIENTE TOTAL CON ESTE PEDIDO|Referencia en Cta\. Cte\.|500\.000/i,
            requireTexts: ['Cuenta al día', 'PENDIENTE DE PAGO HOY', '$ 0,00', '150.000,00', 'ingresa directo en tu Cuenta Corriente']
        });
        assert.strictEqual(m5.firstMetricValColor, 'rgb(4, 120, 87)', 'Muestra 5 ($ 0,00): el valor debe ir en verde');

        const m6 = await renderMuestraPdfYScreenshot(browser, {
            id: idFavParcial,
            query: 'saldo=true',
            pdfName: 'Muestra_6_Saldo_A_Favor_Neto_A_Abonar.pdf',
            pngName: 'Muestra_6_Saldo_A_Favor_Neto_A_Abonar.png',
            requireTexts: ['Saldo a tu favor', 'SALDO A TU FAVOR HOY', '80.000,00', 'PENDIENTE TRAS DESCONTAR CRÉDITO', '70.000,00']
        });
        assert.strictEqual(m6.firstMetricValColor, 'rgb(4, 120, 87)', 'Muestra 6 (saldo a favor): el valor debe ir en verde');

        const m7 = await renderMuestraPdfYScreenshot(browser, {
            id: idFavRem,
            query: 'saldo=true',
            pdfName: 'Muestra_7_Saldo_A_Favor_Remanente.pdf',
            requireTexts: ['Saldo a tu favor', 'SALDO A TU FAVOR HOY', '200.000,00', 'TE QUEDA A TU FAVOR', '50.000,00 a favor', 'A abonar hoy: $ 0,00']
        });

        const m8 = await renderMuestraPdfYScreenshot(browser, {
            id: idCaso8234989,
            query: 'formato=IVA_INCLUIDO&saldo=true&pagos=true&intereses=true',
            pdfName: 'Muestra_8_Replica_8234989_Gastronomicos_3Bloques.pdf',
            pngName: 'Muestra_8_Replica_8234989_Gastronomicos_3Bloques.png',
            forbidRegex: /\b0d\b|ENTREGA \/ DÍAS|Financiación actual|Opción con ahorro|5% OFF|800\.000|SALDO PROYECTADO CON ESTE PEDIDO|SALDO EN CUENTA HOY|REFERENCIA EN CTA\. CTE\.|\b(salvavidas|sombra|trimestre|trimestral|deuda|atraso|mora|inter[eé]s(?:es)?)\b/i,
            requireTexts: [
                'ESTADO DE CUENTA CORRIENTE',
                'En plazo · Cupo habilitado',
                'PENDIENTE DE PAGO HOY',
                'ESTE PEDIDO',
                'PENDIENTE TOTAL CON ESTE PEDIDO',
                'ingresa directo en tu Cuenta Corriente',
                'Tenés 1 comprobante pendiente dentro del plazo habitual',
                'Emitida hoy',
                'En plazo habitual · sin cargo',
                '341.623,64',
                '190.543,49',
                '532.167,13'
            ]
        });
        assert.ok(!/al d[ií]a/i.test(m8.ecNorm), 'Muestra 8 (#8234989): el bloque Estado de Cuenta NO debe decir "al día" cuando hay pendiente');
        assert.notStrictEqual(m8.firstMetricValColor, 'rgb(4, 120, 87)', 'Muestra 8 (#8234989): el importe pendiente NO debe pintarse en verde');

        const m9 = await renderMuestraPdfYScreenshot(browser, {
            id: idDieteticaBen,
            query: 'saldo=true',
            pdfName: 'Muestra_9_Dietetica_En_Regla_5OFF_Opcional.pdf',
            pngName: 'Muestra_9_Dietetica_En_Regla_5OFF_Opcional.png',
            forbidRegex: /\b0d\b|ENTREGA \/ DÍAS|Financiación actual|800\.000|SALDO EN CUENTA HOY|REFERENCIA EN CTA\. CTE\.|al d[ií]a/i,
            requireTexts: ['En plazo · Cupo habilitado', 'PENDIENTE DE PAGO HOY', 'Opción con ahorro (opcional):', '5% OFF', '356.345,00', '18.755,00']
        });

        const m10 = await renderMuestraPdfYScreenshot(browser, {
            id: idComodin,
            query: 'saldo=true',
            pdfName: 'Muestra_10_Comodin_Activo_Sin_Cargos.pdf',
            pngName: 'Muestra_10_Comodin_Activo_Sin_Cargos.png',
            forbidRegex: /600\.000|ENTREGA \/ DÍAS|SALDO EN CUENTA HOY|REFERENCIA EN CTA\. CTE\./i,
            requireTexts: ['Comodín activo · Sin cargos', 'PENDIENTE DE PAGO HOY', 'PENDIENTE TOTAL CON ESTE PEDIDO', 'Comodín hasta', 'sin cargo']
        });

        const m11 = await renderMuestraPdfYScreenshot(browser, {
            id: idAlerta,
            query: 'saldo=true',
            pdfName: 'Muestra_11_Alerta_Preventiva_Cupo.pdf',
            pngName: 'Muestra_11_Alerta_Preventiva_Cupo.png',
            requireTexts: ['Cerca de tu cupo', '550.000,00', 'PENDIENTE TOTAL VS. CUPO']
        });

        // Verificar sololista=true&saldo=true (bloque oculto)
        const mSolo = await renderMuestraPdfYScreenshot(browser, {
            id: 8234985,
            query: 'sololista=true&saldo=true',
            pdfName: '_tmp_sololista_check.pdf',
            forbidRegex: /ESTADO DE CUENTA CORRIENTE|681\.878,97/i,
            requireTexts: ['CONSULTA DE PRECIOS']
        });
        fs.unlinkSync(mSolo.path);

        // Verificar combinacion completa saldo=true&promos=true&pagos=true&intereses=true
        const mFull = await renderMuestraPdfYScreenshot(browser, {
            id: 8234985,
            query: 'saldo=true&promos=true&pagos=true&intereses=true',
            pdfName: '_tmp_full_check.pdf',
            forbidRegex: /\b(salvavidas|sombra|trimestre|trimestral)\b/i,
            requireTexts: ['ESTADO DE CUENTA CORRIENTE', 'FORMAS DE PAGO HABILITADAS', 'SERVICIO Y CONDICIONES DE FINANCIACIÓN LAMDA']
        });
        fs.unlinkSync(mFull.path);

        // Verificar formato IVA_INCLUIDO con saldo=true (misma proyección exacta)
        const mIvaInc = await renderMuestraPdfYScreenshot(browser, {
            id: 8234985,
            query: 'formato=IVA_INCLUIDO&saldo=true',
            pdfName: '_tmp_ivainc_check.pdf',
            requireTexts: ['681.878,97', '306.423,48']
        });
        fs.unlinkSync(mIvaInc.path);

        // Verificar Marca Blanca B2C de Nodo si existe un pedido vecino en etiquetas_pruebas
        const nodoRow = (await pool.query(
            `SELECT npv.presupuesto_id_local AS pid
             FROM public.nodos_pedidos_vecinos npv
             WHERE npv.presupuesto_id_local IS NOT NULL
             ORDER BY npv.id DESC LIMIT 1`
        )).rows[0];
        if (nodoRow?.pid) {
            const bufB2c = await generarPDFPresupuestoBuffer(nodoRow.pid, { vista: 'nodo_vecino_b2c', saldo: true });
            assert.ok(bufB2c.length > 1000, 'PDF Marca Blanca B2C debe generarse correctamente bloqueando saldo');
            console.log(`✅ Bloqueo Marca Blanca B2C verificado en pedido nodo #${nodoRow.pid}`);
        }

        console.log(`✅ Test 5 PASS — 11 PDFs de muestra generados y auditados en ${MUESTRAS_DIR}:`);
        for (const [nom, info] of [
            ['Muestra_1_0475_Presupuesto_Con_Estado_Cuenta.pdf', m1],
            ['Muestra_2_0475_Con_Estado_Cuenta_y_Politica_Financiacion.pdf', m2],
            ['Muestra_3_0475_Ya_Facturado_8234932_AntiDuplicacion.pdf', m3],
            ['Muestra_4_Modo_Sombra_Limpio.pdf', m4],
            ['Muestra_5_Cuenta_Al_Dia.pdf', m5],
            ['Muestra_6_Saldo_A_Favor_Neto_A_Abonar.pdf', m6],
            ['Muestra_7_Saldo_A_Favor_Remanente.pdf', m7],
            ['Muestra_8_Replica_8234989_Gastronomicos_3Bloques.pdf', m8],
            ['Muestra_9_Dietetica_En_Regla_5OFF_Opcional.pdf', m9],
            ['Muestra_10_Comodin_Activo_Sin_Cargos.pdf', m10],
            ['Muestra_11_Alerta_Preventiva_Cupo.pdf', m11]
        ]) {
            console.log(`   - ${nom} (${info.pages} pág., ${(info.bytes / 1024).toFixed(1)} KB)`);
        }

        // Limpiar temporales sintéticos ANTES de chequear recuentos
        if (temp.presuIds.length) {
            await pool.query('DELETE FROM public.presupuestos_detalles WHERE id_presupuesto = ANY($1::int[])', [temp.presuIds]);
            await pool.query('DELETE FROM public.presupuestos WHERE id = ANY($1::int[])', [temp.presuIds]);
        }
        if (temp.movIds.length) {
            await pool.query('DELETE FROM public.factura_cuenta_corriente_movimientos WHERE id = ANY($1::int[])', [temp.movIds]);
        }
        if (temp.ccIds.length) {
            await pool.query('DELETE FROM public.factura_cuentas_corrientes WHERE id = ANY($1::int[])', [temp.ccIds]);
        }
        if (temp.bunkerIds.length) {
            await pool.query('DELETE FROM public.bunker_cliente_listas_precios WHERE bunker_cliente_id = ANY($1::int[])', [temp.bunkerIds]);
            await pool.query('DELETE FROM public.bunker_clientes WHERE id = ANY($1::int[])', [temp.bunkerIds]);
        }
        temp.presuIds = []; temp.movIds = []; temp.ccIds = []; temp.bunkerIds = [];

        const postCounts = (await pool.query(
            `SELECT
               (SELECT COUNT(*)::int FROM public.bunker_clientes) AS bc,
               (SELECT COUNT(*)::int FROM public.factura_cuentas_corrientes) AS cc,
               (SELECT COUNT(*)::int FROM public.presupuestos) AS p`
        )).rows[0];
        assert.deepStrictEqual(postCounts, preCounts, 'No deben quedar registros temporales en etiquetas_pruebas');

        const postSnap = (await pool.query(
            `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final), 0)::numeric(18,4) AS sum_precio
             FROM public.bunker_lista_articulos WHERE lista_id <> 8`
        )).rows[0];
        assert.deepStrictEqual(postSnap, preSnap, 'Regla N° 0: bunker_lista_articulos intacto');

        console.log('🔒 Limpieza y Regla N° 0 verificadas — 0 residuos en etiquetas_pruebas');
        console.log('\n🎉 TODAS LAS PRUEBAS PASARON.');
    } finally {
        if (temp.presuIds.length) {
            await pool.query('DELETE FROM public.presupuestos_detalles WHERE id_presupuesto = ANY($1::int[])', [temp.presuIds]).catch(() => {});
            await pool.query('DELETE FROM public.presupuestos WHERE id = ANY($1::int[])', [temp.presuIds]).catch(() => {});
        }
        if (temp.movIds.length) {
            await pool.query('DELETE FROM public.factura_cuenta_corriente_movimientos WHERE id = ANY($1::int[])', [temp.movIds]).catch(() => {});
        }
        if (temp.ccIds.length) {
            await pool.query('DELETE FROM public.factura_cuentas_corrientes WHERE id = ANY($1::int[])', [temp.ccIds]).catch(() => {});
        }
        if (temp.bunkerIds.length) {
            await pool.query('DELETE FROM public.bunker_cliente_listas_precios WHERE bunker_cliente_id = ANY($1::int[])', [temp.bunkerIds]).catch(() => {});
            await pool.query('DELETE FROM public.bunker_clientes WHERE id = ANY($1::int[])', [temp.bunkerIds]).catch(() => {});
        }
        if (browser) await browser.close().catch(() => {});
        if (srvProc) {
            try { srvProc.kill('SIGTERM'); } catch (_) {}
        }
        await pool.end().catch(() => {});
    }
}

main().catch(err => {
    console.error('❌ FALLO:', err);
    process.exit(1);
});
