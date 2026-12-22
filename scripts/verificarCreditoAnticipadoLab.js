#!/usr/bin/env node
/**
 * Verificación End-to-End en Laboratorio:
 *  - Doble Candado Adaptativo (30d capas >= $15.000 + 1,5× vol. 180d piso $250.000)
 *  - Estado PENDIENTE_LIBERACION + bloqueo HTTP 409 antes de Armar_Pedido
 *  - Vía A: auto-destrabe por cobro en Cuenta Principal (re-evaluación en caliente)
 *  - Vía B: Pago Anticipado en 2 transferencias aislado del FIFO + guardia mutua + factura aislada
 *  - Vía C: desvinculación + Excepción de Dirección
 *  - Tono cliente (cero "armado", economía extrema en WA, Modo Sombra limpio)
 *  - 5 PDFs de muestra A4 verificando 1 SOLA PÁGINA (incluido Estado de Cuenta + 2 Opciones + Política 2×2)
 *
 * Blindaje: corre EXCLUSIVAMENTE contra `etiquetas_pruebas` y limpia todos los registros temporales.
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
const creditoAnticipadoService = require('../src/shared/creditoAnticipadoService');
const estadoCuentaPresupuestoService = require('../src/presupuestos/services/estadoCuentaPresupuestoService');
const helper = require('../src/shared/presupuestoEstadoCuentaHelper');
const whatsappMensajesService = require('../src/shared/whatsappMensajesService');
const emailService = require('../src/facturacion/services/emailService');
const ccFacturacionService = require('../src/facturacion/services/cuentaCorrienteService');
const pedidosPorCliente = require('../src/produccion/controllers/pedidosPorCliente');

const MUESTRAS_DIR = process.env.MUESTRAS_DIR || 'C:\\Users\\Martin\\.gemini\\antigravity\\brain\\fe8ae310-912b-466a-801e-73fd5955ec8f\\muestras_pdf';
const PORT_PRESU = 3003;

const REGEX_PROHIBIDAS_CLIENTE = /\b(salvavidas|sombra|trimestre|trimestral|deuda|atraso|mora|moros[oa]s?|punitori[oa]s?|inter[eé]s(?:es)?|armado|bloquead[oa]|suspendid[oa])\b/i;
const REGEX_RELLENO_WA = /\b(adjuntamos|adjunto|te adjunto|te enviamos|con el detalle de)\b/i;

function assertMensajeClienteSobrio(msg, etiqueta) {
    assert.strictEqual(typeof msg, 'string', `${etiqueta}: debe ser string`);
    assert.strictEqual(whatsappMensajesService.contieneEmoji(msg), false, `${etiqueta}: emoji`);
    assert.strictEqual(whatsappMensajesService.contieneUrl(msg), false, `${etiqueta}: URL`);
    assert.strictEqual(msg.includes('*'), false, `${etiqueta}: asterisco`);
    const lines = msg.trim().split('\n');
    assert.ok(lines.length <= 3, `${etiqueta}: >3 líneas (${lines.length}) -> ${msg}`);
    assert.ok(msg.trim().endsWith('Muchas gracias.'), `${etiqueta}: cierre`);
    assert.strictEqual(REGEX_RELLENO_WA.test(msg), false, `${etiqueta}: relleno -> ${msg}`);
    assert.strictEqual(REGEX_PROHIBIDAS_CLIENTE.test(msg), false, `${etiqueta}: término prohibido -> ${msg}`);
}

async function esperarServidor(url, timeoutMs = 25000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(url);
            if (res.ok) return true;
        } catch (_) {}
        await new Promise(r => setTimeout(r, 300));
    }
    throw new Error(`Timeout esperando ${url}`);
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

async function renderPdfYVerificar(browser, { id, query = '', pdfName, pngName = null, forbidRegex = null, requireTexts = [], expectPages = 1 }) {
    const page = await browser.newPage();
    await page.setViewport({ width: 900, height: 1272, deviceScaleFactor: 1.5 });
    await page.setExtraHTTPHeaders({ 'X-Lamda-Pdf-Render': '1' });
    const url = `http://127.0.0.1:${PORT_PRESU}/pages/imprimir-presupuesto.html?id=${id}${query ? '&' + query : ''}&headless_pdf=1`;
    await page.goto(url, { waitUntil: 'networkidle0', timeout: 30000 });
    await page.waitForFunction(() => window.__PRESUPUESTO_RENDER_READY === true, { timeout: 15000 });

    await page.evaluate(() => {
        ['lamda-system-top-banners', 'lamda-local-emergency-banner', 'lamda-subtle-env-watermark', 'lamda-zebra-queue-banner', 'lamda-orphan-audit-banner', 'lamda-lab-mode-banner'].forEach(elId => {
            const el = document.getElementById(elId);
            if (el) el.remove();
        });
        document.querySelectorAll('.no-print, .print-actions').forEach(el => { el.style.display = 'none'; });
    });

    const visibleText = await page.evaluate(() => {
        const el = document.getElementById('presupuesto-content');
        return el ? el.innerText : '';
    });

    if (forbidRegex) {
        const m = visibleText.match(forbidRegex);
        assert.strictEqual(m, null, `${pdfName}: texto prohibido "${m ? m[0] : ''}"`);
    }
    for (const req of requireTexts) {
        assert.ok(visibleText.includes(req), `${pdfName}: falta texto requerido "${req}"`);
    }

    const pdfPath = path.join(MUESTRAS_DIR, pdfName);
    const pdfBuf = await page.pdf({
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
        margin: { top: '0mm', right: '0mm', bottom: '0mm', left: '0mm' }
    });
    fs.writeFileSync(pdfPath, pdfBuf);
    const pdfDoc = await PDFDocument.load(pdfBuf);
    const pages = pdfDoc.getPageCount();
    assert.strictEqual(pages, expectPages, `${pdfName}: se esperaban ${expectPages} pág. y salieron ${pages}`);

    if (pngName) {
        await page.setViewport({ width: 900, height: 1272, deviceScaleFactor: 1.5 });
        await page.screenshot({ path: path.join(MUESTRAS_DIR, pngName), fullPage: true });
    }
    await page.close();
    return { path: pdfPath, pages, bytes: pdfBuf.length };
}

function makeMockRes() {
    const res = { statusCode: 200, body: null };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (obj) => { res.body = obj; return res; };
    return res;
}

async function main() {
    if (!fs.existsSync(MUESTRAS_DIR)) fs.mkdirSync(MUESTRAS_DIR, { recursive: true });
    await creditoAnticipadoService.asegurarEsquemaCreditoAnticipado(pool);

    const preCounts = (await pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM public.bunker_clientes) AS bc,
           (SELECT COUNT(*)::int FROM public.factura_cuentas_corrientes) AS cc,
           (SELECT COUNT(*)::int FROM public.presupuestos) AS p,
           (SELECT COUNT(*)::int FROM public.fin_movimientos_bancarios) AS mb,
           (SELECT COUNT(*)::int FROM public.presupuestos_cobros_anticipados) AS pca`
    )).rows[0];

    const preRegla0 = (await pool.query(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final), 0)::numeric(18,4) AS sum_precio
         FROM public.bunker_lista_articulos WHERE lista_id <> 8`
    )).rows[0];

    const temp = {
        bunkerIds: [],
        ccIds: [],
        movCcIds: [],
        movBankIds: [],
        presuIds: [],
        cobAntIds: [],
        factIds: []
    };
    let srvProc = null;
    let browser = null;

    try {
        // =====================================================================
        // TEST 1: Helper SSOT + Economía extrema WA + Cero "armado"
        // =====================================================================
        const ecBase = {
            tiene_cuenta: true,
            fecha_corte_ar: '22/12/2026',
            fecha_corte_corta_ar: '22/12',
            modo_switch: 'ACTIVO',
            es_modo_sombra: false,
            tiene_financiacion_habilitada: true,
            mostrar_financiacion: true,
            capas_abiertas: [],
            comodines: { mostrar: false, anio: 2026, cupo_anual: 3, usadas: 1, disponibles: 2 }
        };

        // 1a. Caso 0475 (Corte por monto, CC primero)
        const ec0475Mock = {
            ...ecBase,
            presupuesto_id: 8234985,
            saldo_capital: 299537.12,
            financiacion_con_iva: 6886.36,
            saldo_consolidado: 306423.48,
            evaluacion_credito: {
                cupo_vigente: 550000, cupo_origen: 'AUTOMATICO', dias_corte_antiguedad: 30,
                cant_capas_venc30: 0, monto_vencido_30d: 0, exento_corte_credito: false, nivel_riesgo: 'CORTE'
            }
        };
        const wa0475 = whatsappMensajesService.construirMensajePresupuesto({
            numero: 8234985, incluirEstadoCuenta: true, estadoCuenta: ec0475Mock, totalPresupuesto: 375455.49
        });
        assertMensajeClienteSobrio(wa0475, 'WA 0475 corte cupo');
        assert.strictEqual(
            wa0475,
            'Presupuesto Nº 8234985 ($ 375.455,49). Pendiente hoy (22/12): $ 306.423,48 · Total con este pedido: $ 681.878,97 (cupo $ 550.000,00).\nPara confirmar entrega, transferí a LAMDA.SER.MARTIN: desde $ 131.878,97 (a cuenta) o $ 375.455,49 (pago anticipado).\nMuchas gracias.'
        );

        // 1b. Caso >30d (Pago anticipado primero)
        const ecVencMock = {
            ...ecBase,
            presupuesto_id: 9001,
            saldo_capital: 498440.90,
            financiacion_con_iva: 21911.58,
            saldo_consolidado: 520352.48,
            evaluacion_credito: {
                cupo_vigente: 500000, cupo_origen: 'AUTOMATICO', dias_corte_antiguedad: 30,
                cant_capas_venc30: 2, monto_vencido_30d: 332126.18, exento_corte_credito: false, nivel_riesgo: 'CORTE'
            }
        };
        const waVenc = whatsappMensajesService.construirMensajePresupuesto({
            numero: 9001, incluirEstadoCuenta: true, estadoCuenta: ecVencMock, totalPresupuesto: 180000
        });
        assertMensajeClienteSobrio(waVenc, 'WA corte >30d');
        assert.strictEqual(
            waVenc,
            'Presupuesto Nº 9001 ($ 180.000,00). Pendiente hoy (22/12): $ 520.352,48 (comprobantes >30 días · cupo $ 500.000,00).\nPara confirmar entrega, transferí a LAMDA.SER.MARTIN: $ 180.000,00 (pago anticipado) o $ 332.126,18 (regularizar cuenta).\nMuchas gracias.'
        );

        // 1c. Sin deuda previa que excede cupo
        const ecSinDeudaMock = {
            ...ecBase,
            presupuesto_id: 9002,
            saldo_capital: 0,
            financiacion_con_iva: 0,
            saldo_consolidado: 0,
            mostrar_financiacion: false,
            evaluacion_credito: {
                cupo_vigente: 250000, cupo_origen: 'PISO_ESTANDAR', dias_corte_antiguedad: 30,
                cant_capas_venc30: 0, monto_vencido_30d: 0, exento_corte_credito: false, nivel_riesgo: 'CORTE'
            }
        };
        const waSinDeuda = whatsappMensajesService.construirMensajePresupuesto({
            numero: 9002, incluirEstadoCuenta: true, estadoCuenta: ecSinDeudaMock, totalPresupuesto: 400000
        });
        assertMensajeClienteSobrio(waSinDeuda, 'WA sin deuda excede cupo');
        assert.strictEqual(
            waSinDeuda,
            'Presupuesto Nº 9002 ($ 400.000,00 · cupo $ 250.000,00).\nPara confirmar entrega, transferí a LAMDA.SER.MARTIN: $ 150.000,00 (anticipo parcial) o $ 400.000,00 (pago anticipado).\nMuchas gracias.'
        );

        // 1d. Liberado por Pago Anticipado
        const waLibAnt = whatsappMensajesService.construirMensajePresupuesto({
            numero: 8234985, incluirEstadoCuenta: true,
            estadoCuenta: { ...ec0475Mock, estado_liberacion_credito: 'LIBERADO_ANTICIPADO', modalidad_cobro: 'PAGO_ANTICIPADO', cobro_anticipado_aplicado: 375455.49 },
            totalPresupuesto: 375455.49
        });
        assertMensajeClienteSobrio(waLibAnt, 'WA liberado anticipado');
        assert.strictEqual(
            waLibAnt,
            'Presupuesto Nº 8234985 ($ 375.455,49 · Pago anticipado acreditado).\nPedido liberado para entrega.\nMuchas gracias.'
        );

        // 1e. Email simulado con filas de cupo y 2 opciones
        const detEmail = helper.construirDetalleEmailEstadoCuenta(ec0475Mock, 375455.49);
        const resEmail = await emailService.enviarPresupuestoPdf(
            { cliente_nombre: 'DI PIETRO, FERNANDO ADRIAN', codigo_bunker_cliente: 'CB-0055' },
            Buffer.from('%PDF-1.4\n%test\n'),
            'fernandodipietro@yahoo.com.ar',
            '8234985',
            { mensajeTexto: wa0475, estadoCuentaDetalle: detEmail }
        );
        assert.strictEqual(resEmail.simulated, true);
        assert.ok(resEmail.htmlBody.includes('Cupo operativo en Cta. Cte.') && resEmail.htmlBody.includes('Encuadrar Cuenta Corriente') && resEmail.htmlBody.includes('Pago Anticipado de este pedido'));
        assert.ok(!/\barmado\b/i.test(resEmail.htmlBody.replace(/<[^>]+>/g, ' ')));

        console.log('✅ Test 1 PASS — Helper SSOT + Economía extrema WA + Tono cliente (0 "armado") + Email simulado');

        // =====================================================================
        // TEST 2: Caso testigo real 0475 + #8234985 desde etiquetas_pruebas
        // =====================================================================
        const ecReal = await estadoCuentaPresupuestoService.obtenerEstadoCuentaParaPresupuesto(8234985, pool);
        const proyReal = helper.calcularProyeccionEstadoCuenta(ecReal, ecReal.total_presupuesto_calculado);
        assert.strictEqual(ecReal.evaluacion_credito.cupo_vigente, 550000);
        assert.strictEqual(proyReal.saldoProyectado, 681878.97);
        assert.strictEqual(proyReal.liberacion.requiereLiberacion, true);
        assert.strictEqual(proyReal.liberacion.ordenEscenario, 'CC_PRIMERO');
        assert.strictEqual(proyReal.liberacion.minimoEncuadreCc, 131878.97);
        assert.strictEqual(proyReal.liberacion.opciones[0].monto, 131878.97);
        assert.strictEqual(proyReal.liberacion.opciones[1].monto, 356682.72);
        assert.strictEqual(proyReal.liberacion.opciones[1].badge, '5% OFF');
        console.log(`✅ Test 2 PASS — Real 0475 #8234985: cupo=$550.000, proy=$${proyReal.saldoProyectado}, Op1=$${proyReal.liberacion.opciones[0].monto}, Op2=$${proyReal.liberacion.opciones[1].monto}`);

        // =====================================================================
        // TEST 3: Ciclo operativo completo E2E (Bloqueo 409, Vía A, Vía B 2 transf., Aislamiento FIFO, Vía C)
        // =====================================================================
        const crearCliSint = async ({ sufijo, nombre, lomasId, modo = 'ACTIVO', saldoCC = 0, capas = [], limiteManual = null }) => {
            const cod = `CB-CR-${sufijo}`;
            const bc = (await pool.query(
                `INSERT INTO public.bunker_clientes (codigo_bunker_cliente, cliente_nombre, razon_social, lomas_soft_id, condicion_iva, salvavidas_modo, limite_credito_manual)
                 VALUES ($1, $2, $2, $3, 'Responsable Inscripto', $4, $5) RETURNING id`,
                [cod, nombre, lomasId, modo, limiteManual]
            )).rows[0];
            temp.bunkerIds.push(bc.id);
            const cc = (await pool.query(
                `INSERT INTO public.factura_cuentas_corrientes (codigo_bunker_cliente, nombre_cuenta, moneda, saldo, estado, saldo_apertura)
                 VALUES ($1, 'Cuenta Principal', 'ARS', $2, 'ACTIVA', 0) RETURNING id`,
                [cod, saldoCC]
            )).rows[0];
            temp.ccIds.push(cc.id);
            for (const c of capas) {
                const mv = (await pool.query(
                    `INSERT INTO public.factura_cuenta_corriente_movimientos (cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante, tipo_comprobante, descripcion, fecha_movimiento)
                     VALUES ($1, 'DEBITO', $2, $2, 'FACTURA', $3, NOW() - ($4::int * INTERVAL '1 day')) RETURNING id`,
                    [cc.id, c.monto, c.desc || 'Factura A 0032-00008888', c.dias]
                )).rows[0];
                temp.movCcIds.push(mv.id);
            }
            return { bcId: bc.id, cod, lomasId, ccId: cc.id };
        };
        const crearPresuSint = async ({ lomasId, sufijo, neto }) => {
            const p = (await pool.query(
                `INSERT INTO public.presupuestos (id_presupuesto_ext, id_cliente, fecha, estado, tipo_comprobante, descuento, activo, agente, secuencia)
                 VALUES ($1, $2, CURRENT_DATE, 'Presupuesto/Orden', 'Factura', 0, true, 'Martin', 'Imprimir') RETURNING id`,
                [`cr-${sufijo}`, lomasId]
            )).rows[0];
            temp.presuIds.push(p.id);
            await pool.query(
                `INSERT INTO public.presupuestos_detalles (id_presupuesto, id_presupuesto_ext, articulo, cantidad, valor1, precio1, camp2, descuento_adicional)
                 VALUES ($1, $2, 'AAIx5', 1, $3, $4, 0.210, 0)`,
                [p.id, `cr-${sufijo}`, neto, +(neto * 1.21).toFixed(2)]
            );
            return p.id;
        };
        const crearMovBanco = async ({ credito, concepto }) => {
            const cuentaB = (await pool.query(`SELECT id FROM public.fin_cuentas_bancarias ORDER BY id ASC LIMIT 1`)).rows[0];
            const mb = (await pool.query(
                `INSERT INTO public.fin_movimientos_bancarios (cuenta_id, fecha_movimiento, concepto, tipo_operacion, debito, credito, referencia, saldo_resultante, hash_dedup)
                 VALUES ($1, CURRENT_DATE, $2, 'CREDITO', 0, $3, 'TEST-CR', 1000000, $4) RETURNING id`,
                [cuentaB.id, concepto, credito, `test-cr-${Date.now()}-${Math.random()}`]
            )).rows[0];
            temp.movBankIds.push(mb.id);
            return mb.id;
        };

        // 3A: Cliente para ciclo completo (cupo manual $250.000, saldo $180.000 10d, pedido $121.000 -> proy $301.000)
        const cliE2e = await crearCliSint({
            sufijo: 'E2E', nombre: 'Comercio Ciclo E2E', lomasId: '987101', modo: 'SOMBRA',
            saldoCC: 180000, capas: [{ monto: 180000, dias: 10, desc: 'Factura A 0032-00008101' }], limiteManual: 250000
        });
        const pE2e = await crearPresuSint({ lomasId: '987101', sufijo: 'E2E', neto: 100000 });

        // Activar espera
        const actRes = await creditoAnticipadoService.activarEsperaLiberacion(pE2e, { responsable: 'Test E2E' }, pool);
        assert.strictEqual(actRes.estado_liberacion_credito, 'PENDIENTE_LIBERACION');
        assert.strictEqual(actRes.bloqueo_entrega, true);

        // Guarda HTTP 409 antes de Armar_Pedido
        const mockRes409 = makeMockRes();
        await pedidosPorCliente.actualizarSecuenciaPresupuestos(
            { body: { presupuestos_ids: [String(pE2e)], nueva_secuencia: 'Armar_Pedido' } },
            mockRes409
        );
        assert.strictEqual(mockRes409.statusCode, 409, 'Debe bloquear Armar_Pedido con 409');
        assert.strictEqual(mockRes409.body?.code, 'CREDITO_PENDIENTE_LIBERACION');

        // Vía A: Cobro de $55.000 a Cuenta Principal (> exceso $51.000) -> auto-destrabe LIBERADO_CC
        const movPagoCC = (await pool.query(
            `INSERT INTO public.factura_cuenta_corriente_movimientos (cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante, tipo_comprobante, descripcion, fecha_movimiento)
             VALUES ($1, 'CREDITO', 55000, 125000, 'PAGO_TRANSFERENCIA', 'Transferencia encuadre test', NOW()) RETURNING id`,
            [cliE2e.ccId]
        )).rows[0];
        temp.movCcIds.push(movPagoCC.id);
        await pool.query(`UPDATE public.factura_cuentas_corrientes SET saldo = 125000 WHERE id = $1`, [cliE2e.ccId]);

        const reevalA = await creditoAnticipadoService.reevaluarYDestrabarPedidosPendientesPorCliente(cliE2e.cod, pool, { movimientoCcId: movPagoCC.id });
        assert.strictEqual(reevalA.destrabados.length, 1);
        assert.strictEqual(reevalA.destrabados[0].presupuesto_id, pE2e);
        const pAfterA = (await pool.query(`SELECT estado_liberacion_credito, bloqueo_entrega FROM public.presupuestos WHERE id = $1`, [pE2e])).rows[0];
        assert.strictEqual(pAfterA.estado_liberacion_credito, 'LIBERADO_CC');
        assert.strictEqual(pAfterA.bloqueo_entrega, false);

        // Vía B: Pago Anticipado en 2 transferencias ($60.000 + $61.000 = $121.000) sobre nuevo pedido pAnt
        const pAnt = await crearPresuSint({ lomasId: '987101', sufijo: 'ANT', neto: 100000 });
        await creditoAnticipadoService.activarEsperaLiberacion(pAnt, { responsable: 'Test E2E' }, pool);
        const saldoCCAntes = (await pool.query(`SELECT saldo::numeric(14,2) AS s FROM public.factura_cuentas_corrientes WHERE id = $1`, [cliE2e.ccId])).rows[0].s;
        const movsCCAntes = (await pool.query(`SELECT COUNT(*)::int AS c FROM public.factura_cuenta_corriente_movimientos WHERE cuenta_corriente_id = $1`, [cliE2e.ccId])).rows[0].c;

        const mb1 = await crearMovBanco({ credito: 60000, concepto: 'TRANSF PARCIAL 1 TEST E2E' });
        const mb2 = await crearMovBanco({ credito: 61000, concepto: 'TRANSF PARCIAL 2 TEST E2E' });

        const v1 = await creditoAnticipadoService.vincularMovimientoBancarioAPedidoAnticipado({ movimientoBancarioId: mb1, presupuestoId: pAnt }, pool);
        assert.strictEqual(v1.liberado, false, '1ra transf parcial no debe liberar aún');
        assert.strictEqual(v1.faltante_anticipado, 61000);

        // Guardia mutua: intentar reutilizar mb1 debe lanzar 409
        await assert.rejects(
            () => creditoAnticipadoService.vincularMovimientoBancarioAPedidoAnticipado({ movimientoBancarioId: mb1, presupuestoId: pAnt }, pool),
            err => err.statusCode === 409
        );

        const v2 = await creditoAnticipadoService.vincularMovimientoBancarioAPedidoAnticipado({ movimientoBancarioId: mb2, presupuestoId: pAnt }, pool);
        assert.strictEqual(v2.liberado, true, '2da transf debe completar el 100% y liberar');
        assert.strictEqual(v2.estado_liberacion_credito, 'LIBERADO_ANTICIPADO');
        assert.strictEqual(v2.modalidad_cobro, 'PAGO_ANTICIPADO');

        // Verificar aislamiento total del FIFO y de Cuenta Principal
        const saldoCCDesp = (await pool.query(`SELECT saldo::numeric(14,2) AS s FROM public.factura_cuentas_corrientes WHERE id = $1`, [cliE2e.ccId])).rows[0].s;
        const movsCCDesp = (await pool.query(`SELECT COUNT(*)::int AS c FROM public.factura_cuenta_corriente_movimientos WHERE cuenta_corriente_id = $1`, [cliE2e.ccId])).rows[0].c;
        assert.strictEqual(saldoCCDesp, saldoCCAntes, 'Pago anticipado NO debe tocar saldo de Cuenta Principal');
        assert.strictEqual(movsCCDesp, movsCCAntes, 'Pago anticipado NO debe insertar movimientos en Cuenta Principal');

        // Verificar que registrarFactura NO debita Cuenta Principal cuando es PAGO_ANTICIPADO
        await ccFacturacionService.registrarFactura({
            id: 999888777, cliente_id: 987101, tipo_cbte: 1, pto_vta: 32, cbte_nro: 999999,
            imp_total: 121000, estado: 'APROBADA_LOCAL', presupuesto_id: pAnt, fecha_emision: new Date()
        }, pool);
        const movsCCPostFac = (await pool.query(`SELECT COUNT(*)::int AS c FROM public.factura_cuenta_corriente_movimientos WHERE cuenta_corriente_id = $1`, [cliE2e.ccId])).rows[0].c;
        assert.strictEqual(movsCCPostFac, movsCCAntes, 'Factura de pedido PAGO_ANTICIPADO NO debe debitar Cuenta Principal');

        // Vía C: Desvinculación vuelve a PENDIENTE_LIBERACION + Excepción Dirección destraba
        const desv = await creditoAnticipadoService.desvincularMovimientoBancarioDePedidoAnticipado(mb2, pool);
        assert.strictEqual(desv.estado_liberacion_credito, 'PENDIENTE_LIBERACION');
        assert.strictEqual(desv.bloqueo_entrega, true);
        const excDir = await creditoAnticipadoService.autorizarExcepcionDireccion(pAnt, { motivo: 'Acuerdo test' }, pool);
        assert.strictEqual(excDir.estado_liberacion_credito, 'EXCEPCION_DIRECCION');
        assert.strictEqual(excDir.bloqueo_entrega, false);

        console.log('✅ Test 3 PASS — Bloqueo 409, Vía A (auto-CC), Vía B (2 transf. + guardia mutua + FIFO/Factura aislados) y Vía C (desvinculación + excepción)');

        // =====================================================================
        // TEST 4: Levantar :3003 y generar 5 PDFs de muestra (TODOS 1 PÁGINA A4)
        // =====================================================================
        let srvTail = '';
        srvProc = spawn(process.execPath, [path.join(__dirname, '../src/presupuestos/app.js')], {
            cwd: path.join(__dirname, '..'),
            env: { ...process.env, DB_NAME: 'etiquetas_pruebas', LAMDA_MODO_LABORATORIO: 'true', PRESUPUESTOS_PORT: String(PORT_PRESU) },
            stdio: ['ignore', 'pipe', 'pipe']
        });
        srvProc.stdout.on('data', d => { srvTail = (srvTail + d.toString()).slice(-3000); });
        srvProc.stderr.on('data', d => { srvTail = (srvTail + d.toString()).slice(-3000); });
        try {
            await esperarServidor(`http://127.0.0.1:${PORT_PRESU}/health`, 25000);
        } catch (err) {
            console.error('--- LOG :3003 ---\n' + srvTail);
            throw err;
        }

        // Escenarios para PDFs C, D y E
        const cliVenc = await crearCliSint({
            sufijo: 'V30', nombre: 'Dietética Horizonte Demo', lomasId: '987102', modo: 'ACTIVO',
            saldoCC: 310000, capas: [{ monto: 310000, dias: 45, desc: 'Factura A 0032-00007701' }], limiteManual: 500000
        });
        const pVenc = await crearPresuSint({ lomasId: '987102', sufijo: 'V30', neto: 148760.33 }); // ~$180k

        const cliSinDeuda = await crearCliSint({
            sufijo: 'SD', nombre: 'Almacén Serrano Demo', lomasId: '987103', modo: 'ACTIVO',
            saldoCC: 0, capas: [], limiteManual: 250000
        });
        const pSinDeuda = await crearPresuSint({ lomasId: '987103', sufijo: 'SD', neto: 330578.51 }); // ~$400k

        const cliSombra = await crearCliSint({
            sufijo: 'SMB', nombre: 'Mercado Natural Demo', lomasId: '987104', modo: 'SOMBRA',
            saldoCC: 210000, capas: [{ monto: 210000, dias: 20, desc: 'Factura A 0032-00007702' }], limiteManual: 250000
        });
        const pSombra = await crearPresuSint({ lomasId: '987104', sufijo: 'SMB', neto: 100000 }); // $121k -> proy $331k

        const execPath = resolverChrome();
        browser = await puppeteer.launch({
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
            ...(execPath ? { executablePath: execPath } : {})
        });

        const forbidCliente = /\b(salvavidas|sombra|trimestre|trimestral|deuda|atraso|mora|inter[eé]s(?:es)?|armado|bloquead[oa]|suspendid[oa])\b/i;

        const mA = await renderPdfYVerificar(browser, {
            id: 8234985, query: 'saldo=true',
            pdfName: 'Muestra_A_0475_Cupo_y_Opciones_Liberacion.pdf',
            pngName: 'Muestra_A_0475_Cupo_y_Opciones_Liberacion.png',
            forbidRegex: forbidCliente,
            requireTexts: ['Cupo operativo en Cta. Cte.: $ 550.000,00', 'Encuadrar Cuenta Corriente', '131.878,97', 'Pago Anticipado de este pedido', '356.682,72', '5% OFF', 'LAMDA.SER.MARTIN'],
            expectPages: 1
        });

        const mB = await renderPdfYVerificar(browser, {
            id: 8234985, query: 'saldo=true&intereses=true',
            pdfName: 'Muestra_B_0475_Estado_Cuenta_Opciones_y_Politica_Financiacion_1Pag.pdf',
            pngName: 'Muestra_B_0475_Estado_Cuenta_Opciones_y_Politica_Financiacion_1Pag.png',
            forbidRegex: forbidCliente,
            requireTexts: ['Cupo operativo en Cta. Cte.: $ 550.000,00', 'SERVICIO Y CONDICIONES DE FINANCIACIÓN LAMDA', 'eCheq', '2 de 3'],
            expectPages: 1
        });

        const mC = await renderPdfYVerificar(browser, {
            id: pVenc, query: 'saldo=true',
            pdfName: 'Muestra_C_Corte_Antiguedad_30d_Pago_Anticipado_Primero.pdf',
            pngName: 'Muestra_C_Corte_Antiguedad_30d_Pago_Anticipado_Primero.png',
            forbidRegex: forbidCliente,
            requireTexts: ['Opción 1 · Pago Anticipado de este pedido', 'Opción 2 · Regularizar Cuenta Corriente', '500.000,00'],
            expectPages: 1
        });

        const mD = await renderPdfYVerificar(browser, {
            id: pSinDeuda, query: 'saldo=true',
            pdfName: 'Muestra_D_Sin_Deuda_Excede_Cupo.pdf',
            forbidRegex: forbidCliente,
            requireTexts: ['Opción 1 · Anticipo parcial del pedido', '150.000,00', 'Opción 2 · Pago Anticipado total', '400.000,00'],
            expectPages: 1
        });

        const mE = await renderPdfYVerificar(browser, {
            id: pSombra, query: 'saldo=true',
            pdfName: 'Muestra_E_Modo_Sombra_Con_Corte_Limpio.pdf',
            forbidRegex: /\b(salvavidas|sombra|trimestre|trimestral|deuda|atraso|mora|inter[eé]s(?:es)?|armado|comodin(?:es)?|financiaci[oó]n)\b/i,
            requireTexts: ['Cupo operativo en Cta. Cte.: $ 250.000,00', 'Encuadrar Cuenta Corriente', '81.000,00', '121.000,00'],
            expectPages: 1
        });

        console.log(`✅ Test 4 PASS — 5 PDFs de muestra generados (TODOS 1 PÁGINA A4) en ${MUESTRAS_DIR}:`);
        for (const [nom, info] of [
            ['Muestra_A_0475_Cupo_y_Opciones_Liberacion.pdf', mA],
            ['Muestra_B_0475_Estado_Cuenta_Opciones_y_Politica_Financiacion_1Pag.pdf', mB],
            ['Muestra_C_Corte_Antiguedad_30d_Pago_Anticipado_Primero.pdf', mC],
            ['Muestra_D_Sin_Deuda_Excede_Cupo.pdf', mD],
            ['Muestra_E_Modo_Sombra_Con_Corte_Limpio.pdf', mE]
        ]) {
            console.log(`   - ${nom} (${info.pages} pág., ${(info.bytes / 1024).toFixed(1)} KB)`);
        }

        // Limpiar todo dato sintético
        if (temp.presuIds.length) {
            await pool.query(`DELETE FROM public.presupuestos_cobros_anticipados WHERE presupuesto_id = ANY($1::int[])`, [temp.presuIds]);
            await pool.query(`DELETE FROM public.presupuestos_detalles WHERE id_presupuesto = ANY($1::int[])`, [temp.presuIds]);
            await pool.query(`DELETE FROM public.presupuestos WHERE id = ANY($1::int[])`, [temp.presuIds]);
        }
        if (temp.movBankIds.length) {
            await pool.query(`DELETE FROM public.fin_movimientos_bancarios WHERE id = ANY($1::int[])`, [temp.movBankIds]);
        }
        if (temp.movCcIds.length) {
            await pool.query(`DELETE FROM public.factura_cuenta_corriente_movimientos WHERE id = ANY($1::int[])`, [temp.movCcIds]);
        }
        if (temp.ccIds.length) {
            await pool.query(`DELETE FROM public.factura_cuentas_corrientes WHERE id = ANY($1::int[])`, [temp.ccIds]);
        }
        if (temp.bunkerIds.length) {
            await pool.query(`DELETE FROM public.bunker_clientes WHERE id = ANY($1::int[])`, [temp.bunkerIds]);
        }
        temp.presuIds = []; temp.movBankIds = []; temp.movCcIds = []; temp.ccIds = []; temp.bunkerIds = [];

        const postCounts = (await pool.query(
            `SELECT
               (SELECT COUNT(*)::int FROM public.bunker_clientes) AS bc,
               (SELECT COUNT(*)::int FROM public.factura_cuentas_corrientes) AS cc,
               (SELECT COUNT(*)::int FROM public.presupuestos) AS p,
               (SELECT COUNT(*)::int FROM public.fin_movimientos_bancarios) AS mb,
               (SELECT COUNT(*)::int FROM public.presupuestos_cobros_anticipados) AS pca`
        )).rows[0];
        assert.deepStrictEqual(postCounts, preCounts, 'No deben quedar registros sintéticos en etiquetas_pruebas');

        const postRegla0 = (await pool.query(
            `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final), 0)::numeric(18,4) AS sum_precio
             FROM public.bunker_lista_articulos WHERE lista_id <> 8`
        )).rows[0];
        assert.deepStrictEqual(postRegla0, preRegla0, 'Regla N° 0 intacta');

        console.log('🔒 Limpieza y Regla N° 0 verificadas — 0 residuos en etiquetas_pruebas');
        console.log('\n🎉 TODAS LAS PRUEBAS E2E DE DOBLE CANDADO Y PAGO ANTICIPADO PASARON.');
    } finally {
        if (temp.presuIds.length) {
            await pool.query(`DELETE FROM public.presupuestos_cobros_anticipados WHERE presupuesto_id = ANY($1::int[])`, [temp.presuIds]).catch(() => {});
            await pool.query(`DELETE FROM public.presupuestos_detalles WHERE id_presupuesto = ANY($1::int[])`, [temp.presuIds]).catch(() => {});
            await pool.query(`DELETE FROM public.presupuestos WHERE id = ANY($1::int[])`, [temp.presuIds]).catch(() => {});
        }
        if (temp.movBankIds.length) {
            await pool.query(`DELETE FROM public.fin_movimientos_bancarios WHERE id = ANY($1::int[])`, [temp.movBankIds]).catch(() => {});
        }
        if (temp.movCcIds.length) {
            await pool.query(`DELETE FROM public.factura_cuenta_corriente_movimientos WHERE id = ANY($1::int[])`, [temp.movCcIds]).catch(() => {});
        }
        if (temp.ccIds.length) {
            await pool.query(`DELETE FROM public.factura_cuentas_corrientes WHERE id = ANY($1::int[])`, [temp.ccIds]).catch(() => {});
        }
        if (temp.bunkerIds.length) {
            await pool.query(`DELETE FROM public.bunker_clientes WHERE id = ANY($1::int[])`, [temp.bunkerIds]).catch(() => {});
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
