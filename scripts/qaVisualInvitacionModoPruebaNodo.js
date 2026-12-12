/**
 * QA Visual Chromium — Invitación Omnicanal al Gestor en MODO_PRUEBA vs ACTIVO
 * Verifica en LAMDA-Laboratorio (/centro-nodos?nodo=pulpha, sin F5 entre cambios de modo):
 *  1. Con modo_prueba = false: mensaje comercial limpio sin avisos de entrenamiento ni ficción.
 *  2. Al activar MODO_PRUEBA en UI (sin F5) y abrir el modal de invitación:
 *     - Hidrata modo_prueba fresco desde /comunicaciones/nodo/:id/contexto?_ts=...
 *     - Muestra badge y banner 🧪 MODO PRUEBA en el modal.
 *     - Genera bloque explícito de luz verde total, compras ficticias sin stock real,
 *       amigos "cómplices" con WhatsApp, ganancias en vivo y reseteo a $0,00 antes del lanzamiento.
 *     - Plantilla solo_tienda también advierte MODO PRUEBA.
 *  3. Al pasar a ACTIVO desde UI (sin F5) y reabrir el modal: revierte a mensaje comercial limpio.
 *  4. 0 console.error, 0 pageerror, 0 HTTP >= 400 y 0 overflow horizontal.
 */

require('dotenv').config();
const assert = require('assert');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { Pool } = require('pg');
const puppeteer = require(path.resolve(__dirname, '../src/facturacion/node_modules/puppeteer-core'));

const nodosService = require('../src/produccion/services/nodosBarrialesService');

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 3004;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const PULPHA_ID = 23;

const db = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: +(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME || 'etiquetas_pruebas',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'taKionga'
});

function isPortListening(port) {
    return new Promise((resolve) => {
        const s = net.createConnection({ host: '127.0.0.1', port });
        s.once('connect', () => { s.destroy(); resolve(true); });
        s.once('error', () => { s.destroy(); resolve(false); });
    });
}

async function esperarServidor(url, maxMs = 25000) {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
        try {
            const r = await fetch(url);
            if (r.ok) return true;
        } catch (_) {}
        await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error(`Servidor no respondió a tiempo en ${url}`);
}

async function asegurarPulphaActivoLimpio() {
    const cur = await db.query(
        `SELECT COALESCE(modo_prueba, false) AS mp FROM public.nodos_maestro WHERE id = $1::int`,
        [PULPHA_ID]
    );
    if (cur.rows[0]?.mp) {
        await nodosService.cambiarModoPruebaNodo(PULPHA_ID, {
            activar: false,
            confirmar_purga: true,
            conservar_vecinos_verificados: true,
            actor: 'qaVisualInvitacionCleanup'
        });
    }
}

async function run() {
    let serverProc = null;
    let startedServer = false;
    let browser = null;

    try {
        await asegurarPulphaActivoLimpio();

        const alreadyUp = await isPortListening(PORT);
        if (!alreadyUp) {
            let serverLogTail = '';
            serverProc = spawn(process.execPath, ['src/produccion/app.js'], {
                cwd: path.resolve(__dirname, '..'),
                env: {
                    ...process.env,
                    LAMDA_MODO_LABORATORIO: 'true',
                    PRODUCCION_PORT: String(PORT),
                    NODOS_PUBLIC_BASE_URL: BASE_URL
                },
                stdio: ['ignore', 'pipe', 'pipe']
            });
            serverProc.stdout.on('data', (d) => { serverLogTail = (serverLogTail + d.toString()).slice(-2000); });
            serverProc.stderr.on('data', (d) => { serverLogTail = (serverLogTail + d.toString()).slice(-2000); });
            startedServer = true;
            try {
                await esperarServidor(`${BASE_URL}/api/produccion/nodos/ping-movil`, 25000);
            } catch (errWait) {
                throw new Error(`${errWait.message}\n--- SERVER TAIL ---\n${serverLogTail}`);
            }
        }

        browser = await puppeteer.launch({
            executablePath: CHROME_PATH,
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
        });

        const consoleErrors = [];
        const pageErrors = [];
        const httpErrors = [];

        const esAssetSoloGateway = (url) => {
            const u = String(url || '');
            return u.includes('favicon.ico') || u.includes('/mobile/apple-touch-icon-lab.png');
        };

        const page = await browser.newPage();
        await page.setViewport({ width: 1280, height: 800 });
        page.on('console', (msg) => {
            if (msg.type() === 'error') {
                const txt = msg.text();
                const locUrl = msg.location && msg.location().url;
                if (txt.includes('status of 404') && esAssetSoloGateway(locUrl)) return;
                consoleErrors.push(`${txt}${locUrl ? ` (${locUrl})` : ''}`);
            }
        });
        page.on('pageerror', (err) => pageErrors.push(err.message));
        page.on('response', (res) => {
            if (res.status() >= 400 && !esAssetSoloGateway(res.url())) {
                httpErrors.push(`${res.status()} ${res.url()}`);
            }
        });

        await page.goto(`${BASE_URL}/centro-nodos?nodo=pulpha`, { waitUntil: 'networkidle2' });
        await page.waitForSelector(`[data-testid="btn-enviar-invitacion-gestor-${PULPHA_ID}"]`, { visible: true, timeout: 15000 });

        const overflowInit = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        assert.strictEqual(overflowInit, false, 'Overflow horizontal en /centro-nodos?nodo=pulpha');

        const leerEstadoModal = async () => {
            await page.waitForSelector('#lomni-input-mensaje', { visible: true, timeout: 15000 });
            return page.evaluate(() => ({
                badgeModoPrueba: Boolean(document.querySelector('[data-testid="lomni-badge-modo-prueba"]')),
                bannerModoPrueba: Boolean(document.querySelector('[data-testid="lomni-banner-modo-prueba"]')),
                tituloGestorPill: document.querySelector('button.lomni-pill-tpl[data-tpl="gestor_y_tienda"]')?.textContent?.trim() || '',
                tituloTiendaPill: document.querySelector('button.lomni-pill-tpl[data-tpl="solo_tienda"]')?.textContent?.trim() || '',
                asunto: document.querySelector('#lomni-input-asunto')?.value || '',
                mensaje: document.querySelector('#lomni-input-mensaje')?.value || ''
            }));
        };

        // 1. ACTIVO (modo_prueba = false): copy comercial limpio
        await page.click(`[data-testid="btn-enviar-invitacion-gestor-${PULPHA_ID}"]`);
        const estActivo1 = await leerEstadoModal();
        assert.strictEqual(estActivo1.badgeModoPrueba, false);
        assert.strictEqual(estActivo1.bannerModoPrueba, false);
        assert.ok(!estActivo1.asunto.includes('MODO PRUEBA'));
        assert.ok(estActivo1.mensaje.includes('Bienvenido/a a Pulpha'));
        assert.ok(estActivo1.mensaje.includes('Panel Móvil de Gestor'));
        assert.ok(estActivo1.mensaje.includes('Tienda Pública Vecinal'));
        assert.ok(!estActivo1.mensaje.includes('MODO PRUEBA'));
        assert.ok(!estActivo1.mensaje.includes('cómplices'));

        await page.click('button.lomni-pill-tpl[data-tpl="solo_tienda"]');
        const estActivoTienda = await leerEstadoModal();
        assert.ok(!estActivoTienda.mensaje.includes('MODO PRUEBA'));
        await page.evaluate(() => window.cerrarModalEnvioOmnicanalNodo());
        console.log('✅ 1. ACTIVO (modo_prueba = false): invitación limpia sin bloque de entrenamiento.');

        // 2. Activar MODO_PRUEBA sin F5 y abrir modal inmediatamente
        await page.click(`[data-testid="btn-activar-modo-prueba-${PULPHA_ID}"]`);
        await page.waitForSelector('[data-testid="btn-confirmar-activar-modo-prueba"]', { visible: true, timeout: 10000 });
        await page.click('[data-testid="btn-confirmar-activar-modo-prueba"]');
        await page.waitForSelector(`[data-testid="badge-modo-prueba-ficha-${PULPHA_ID}"]`, { visible: true, timeout: 15000 });

        await page.click(`[data-testid="btn-enviar-invitacion-gestor-${PULPHA_ID}"]`);
        await page.waitForSelector('[data-testid="lomni-badge-modo-prueba"]', { visible: true, timeout: 15000 });
        const estSandbox = await leerEstadoModal();
        assert.strictEqual(estSandbox.badgeModoPrueba, true);
        assert.strictEqual(estSandbox.bannerModoPrueba, true);
        assert.ok(estSandbox.tituloGestorPill.includes('MODO PRUEBA'));
        assert.ok(estSandbox.asunto.includes('[MODO PRUEBA]'));
        assert.ok(estSandbox.mensaje.includes('Estado actual: MODO PRUEBA'));
        assert.ok(estSandbox.mensaje.includes('luz verde total para probar sin miedo'));
        assert.ok(estSandbox.mensaje.includes('cómplices'));
        assert.ok(estSandbox.mensaje.includes('No mueve stock ni dinero real'));
        assert.ok(estSandbox.mensaje.includes('$0,00'));
        assert.ok(estSandbox.mensaje.includes('Panel Móvil de Gestor'));
        assert.ok(estSandbox.mensaje.includes('Tienda Pública Vecinal'));

        await page.click('button.lomni-pill-tpl[data-tpl="solo_tienda"]');
        const estSandboxTienda = await leerEstadoModal();
        assert.ok(estSandboxTienda.asunto.includes('[MODO PRUEBA]'));
        assert.ok(estSandboxTienda.mensaje.includes('Estado actual: MODO PRUEBA'));
        await page.evaluate(() => window.cerrarModalEnvioOmnicanalNodo());
        console.log('✅ 2. MODO_PRUEBA activado sin F5: modal hidrata estado fresco con bloque de entrenamiento completo.');

        // 3. Pasar a ACTIVO sin F5 y verificar reversión inmediata a mensaje comercial
        await page.click(`[data-testid="btn-abrir-lanzamiento-activo-${PULPHA_ID}"]`);
        await page.waitForSelector('[data-testid="btn-confirmar-lanzamiento-activo"]', { visible: true, timeout: 10000 });
        await page.click('[data-testid="btn-confirmar-lanzamiento-activo"]');
        await page.waitForSelector(`[data-testid="btn-activar-modo-prueba-${PULPHA_ID}"]`, { visible: true, timeout: 15000 });

        await page.click(`[data-testid="btn-enviar-invitacion-gestor-${PULPHA_ID}"]`);
        const estActivo2 = await leerEstadoModal();
        assert.strictEqual(estActivo2.badgeModoPrueba, false);
        assert.strictEqual(estActivo2.bannerModoPrueba, false);
        assert.ok(!estActivo2.asunto.includes('MODO PRUEBA'));
        assert.ok(!estActivo2.mensaje.includes('MODO PRUEBA'));
        assert.ok(!estActivo2.mensaje.includes('cómplices'));
        console.log('✅ 3. Reversión a ACTIVO sin F5: modal vuelve inmediatamente a copy comercial limpio.');

        assert.strictEqual(httpErrors.length, 0, `Errores HTTP >= 400: ${httpErrors.join(' | ')}`);
        assert.strictEqual(pageErrors.length, 0, `Errores pageerror: ${pageErrors.join(' | ')}`);
        assert.strictEqual(consoleErrors.length, 0, `Errores console.error: ${consoleErrors.join(' | ')}`);
        console.log('🎉 QA VISUAL INVITACIÓN MODO_PRUEBA COMPLETADO: 0 errores JS, 0 HTTP >= 400 y 0 overflow.');
    } finally {
        if (browser) await browser.close().catch(() => {});
        await asegurarPulphaActivoLimpio().catch(() => {});
        if (startedServer && serverProc) {
            try { serverProc.kill(); } catch (_) {}
        }
        await db.end().catch(() => {});
    }
}

run().catch((err) => {
    console.error('❌ QA Visual Invitación FALLÓ:', err);
    process.exit(1);
});
