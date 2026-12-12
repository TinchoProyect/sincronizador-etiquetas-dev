/**
 * QA Visual Chromium — Todos los Caminos de Invitación y Compartir Tienda en MODO_PRUEBA vs ACTIVO
 * Verifica en LAMDA-Laboratorio (sobre Pulpha id=23, sin F5 y con navegación móvil + desktop):
 *  1. /centro-nodos?nodo=pulpha (1280x800):
 *     - ACTIVO: gestor_y_tienda y solo_tienda limpios.
 *     - Activar MODO_PRUEBA sin F5: modal hidrata estado fresco con bloque completo Admin -> Gestor
 *       y solo_tienda marca blanca.
 *  2. /gestor/pulpha (390x844) en MODO_PRUEBA = true:
 *     - Menú lateral ("Invitar amigos a probar", "Copiar invitación de prueba").
 *     - Kit de difusión (modo tienda + modo oferta): mensaje 100% marca blanca (0 menciones "lamda"),
 *       claro y cercano ("queda en la nada", WhatsApp, sin compra real/cargos/compromiso).
 *  3. /tienda/pulpha (390x844) en MODO_PRUEBA = true:
 *     - Drawer menú: botón [data-testid="drawer-btn-compartir-tienda"] y mensaje marca blanca
 *       idéntico en espíritu y contenido al del Gestor (0 menciones "lamda").
 *  4. Pasar a ACTIVO sin F5 en /centro-nodos -> verificar reversión limpia en /centro-nodos,
 *     /gestor/pulpha y /tienda/pulpha.
 *  5. 0 console.error, 0 pageerror, 0 HTTP >= 400 y 0 overflow horizontal.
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

        const attachListeners = (page, tag) => {
            page.on('console', (msg) => {
                if (msg.type() === 'error') {
                    const txt = msg.text();
                    const locUrl = msg.location && msg.location().url;
                    if (txt.includes('status of 404') && esAssetSoloGateway(locUrl)) return;
                    consoleErrors.push(`[${tag}] ${txt}${locUrl ? ` (${locUrl})` : ''}`);
                }
            });
            page.on('pageerror', (err) => pageErrors.push(`[${tag}] ${err.message}`));
            page.on('response', (res) => {
                if (res.status() >= 400 && !esAssetSoloGateway(res.url())) {
                    httpErrors.push(`[${tag}] ${res.status()} ${res.url()}`);
                }
            });
        };

        const verificarOverflow = async (page, label) => {
            const ov = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
            assert.strictEqual(ov, false, `Overflow horizontal en ${label}`);
        };

        // 1. /centro-nodos?nodo=pulpha (ACTIVO -> MODO_PRUEBA sin F5)
        const pCentro = await browser.newPage();
        await pCentro.setViewport({ width: 1280, height: 800 });
        attachListeners(pCentro, 'centro-nodos');
        await pCentro.goto(`${BASE_URL}/centro-nodos?nodo=pulpha`, { waitUntil: 'networkidle2' });
        await pCentro.waitForSelector(`[data-testid="btn-enviar-invitacion-gestor-${PULPHA_ID}"]`, { visible: true, timeout: 15000 });
        await verificarOverflow(pCentro, 'centro-nodos 1280');

        const leerEstadoModalCentro = async () => {
            await pCentro.waitForSelector('#lomni-input-mensaje', { visible: true, timeout: 15000 });
            return pCentro.evaluate(() => ({
                badgeModoPrueba: Boolean(document.querySelector('[data-testid="lomni-badge-modo-prueba"]')),
                bannerModoPrueba: Boolean(document.querySelector('[data-testid="lomni-banner-modo-prueba"]')),
                tituloGestorPill: document.querySelector('button.lomni-pill-tpl[data-tpl="gestor_y_tienda"]')?.textContent?.trim() || '',
                tituloTiendaPill: document.querySelector('button.lomni-pill-tpl[data-tpl="solo_tienda"]')?.textContent?.trim() || '',
                asunto: document.querySelector('#lomni-input-asunto')?.value || '',
                mensaje: document.querySelector('#lomni-input-mensaje')?.value || ''
            }));
        };

        await pCentro.click(`[data-testid="btn-enviar-invitacion-gestor-${PULPHA_ID}"]`);
        const estActivo1 = await leerEstadoModalCentro();
        assert.strictEqual(estActivo1.badgeModoPrueba, false);
        assert.strictEqual(estActivo1.bannerModoPrueba, false);
        assert.ok(!estActivo1.asunto.includes('MODO PRUEBA'));
        assert.ok(estActivo1.mensaje.includes('Bienvenido/a a Pulpha'));
        assert.ok(!estActivo1.mensaje.includes('MODO PRUEBA'));
        assert.ok(!estActivo1.mensaje.includes('cómplices'));
        await pCentro.evaluate(() => window.cerrarModalEnvioOmnicanalNodo());
        console.log('✅ 1. /centro-nodos ACTIVO (modo_prueba = false): invitación limpia.');

        await pCentro.click(`[data-testid="btn-activar-modo-prueba-${PULPHA_ID}"]`);
        await pCentro.waitForSelector('[data-testid="btn-confirmar-activar-modo-prueba"]', { visible: true, timeout: 10000 });
        await pCentro.click('[data-testid="btn-confirmar-activar-modo-prueba"]');
        await pCentro.waitForSelector(`[data-testid="badge-modo-prueba-ficha-${PULPHA_ID}"]`, { visible: true, timeout: 15000 });

        await pCentro.click(`[data-testid="btn-enviar-invitacion-gestor-${PULPHA_ID}"]`);
        await pCentro.waitForSelector('[data-testid="lomni-badge-modo-prueba"]', { visible: true, timeout: 15000 });
        const estSandboxGestor = await leerEstadoModalCentro();
        assert.strictEqual(estSandboxGestor.badgeModoPrueba, true);
        assert.strictEqual(estSandboxGestor.bannerModoPrueba, true);
        assert.ok(estSandboxGestor.asunto.includes('[MODO PRUEBA]'));
        assert.ok(estSandboxGestor.mensaje.includes('Estado actual: MODO PRUEBA'));
        assert.ok(estSandboxGestor.mensaje.includes('luz verde total para probar sin miedo'));
        assert.ok(estSandboxGestor.mensaje.includes('cómplices'));
        assert.ok(estSandboxGestor.mensaje.includes('$0,00'));

        await pCentro.click('button.lomni-pill-tpl[data-tpl="solo_tienda"]');
        const estSandboxSoloTienda = await leerEstadoModalCentro();
        assert.ok(estSandboxSoloTienda.mensaje.includes('Pulpha') && estSandboxSoloTienda.mensaje.includes('Modo Prueba'));
        assert.ok(estSandboxSoloTienda.mensaje.includes('queda en la nada'));
        assert.strictEqual(/lamda/i.test(estSandboxSoloTienda.mensaje), false, 'solo_tienda debe ser 100% marca blanca');
        await pCentro.evaluate(() => window.cerrarModalEnvioOmnicanalNodo());
        console.log('✅ 2. /centro-nodos MODO_PRUEBA sin F5: gestor_y_tienda + solo_tienda OK.');

        // 2. /gestor/pulpha (390x844) en MODO_PRUEBA = true
        const pGestor = await browser.newPage();
        await pGestor.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
        attachListeners(pGestor, 'gestor-pulpha');
        await pGestor.goto(`${BASE_URL}/gestor/pulpha?token=gestor_pulpha_2026_privado`, { waitUntil: 'networkidle2' });
        await pGestor.waitForSelector('[data-testid="btn-portada-difundir-tienda"]', { visible: true, timeout: 15000 });
        await verificarOverflow(pGestor, 'gestor/pulpha 390');

        await pGestor.click('[data-testid="btn-gestor-menu-hamburguesa"]');
        await pGestor.waitForSelector('[data-testid="menu-item-difundir"]', { visible: true, timeout: 10000 });
        const menuTextosSandbox = await pGestor.evaluate(() => ({
            difundirTitle: document.querySelector('[data-testid="menu-item-difundir"] .gdrawer-item-title')?.textContent?.trim() || '',
            copiarTitle: document.querySelector('[data-testid="menu-item-compartir-link"] .gdrawer-item-title')?.textContent?.trim() || ''
        }));
        await pGestor.evaluate(() => cerrarMenuGestor());
        assert.ok(menuTextosSandbox.difundirTitle.includes('Invitar amigos a probar'));
        assert.ok(menuTextosSandbox.copiarTitle.includes('Copiar invitación de prueba'));

        await pGestor.click('[data-testid="btn-portada-difundir-tienda"]');
        await pGestor.waitForSelector('#difusion-texto-textarea', { visible: true, timeout: 10000 });
        const textoGestorTiendaSandbox = await pGestor.$eval('#difusion-texto-textarea', (el) => el.value);
        assert.ok(textoGestorTiendaSandbox.includes('Pulpha') && textoGestorTiendaSandbox.includes('Modo Prueba'));
        assert.ok(textoGestorTiendaSandbox.includes('entrar con tu WhatsApp'));
        assert.ok(textoGestorTiendaSandbox.includes('queda en la nada'));
        assert.ok(textoGestorTiendaSandbox.includes('no genera compra real, ni cargos ni compromiso'));
        assert.strictEqual(/lamda/i.test(textoGestorTiendaSandbox), false, 'Texto gestor->amigo NO debe mencionar LAMDA');

        await pGestor.evaluate(() => cambiarModoDifusionTienda('oferta'));
        const textoGestorOfertaSandbox = await pGestor.$eval('#difusion-texto-textarea', (el) => el.value);
        assert.ok(textoGestorOfertaSandbox.includes('Pulpha') && textoGestorOfertaSandbox.includes('Modo Prueba'));
        assert.ok(textoGestorOfertaSandbox.includes('queda en la nada'));
        assert.strictEqual(/lamda/i.test(textoGestorOfertaSandbox), false, 'Texto oferta->amigo NO debe mencionar LAMDA');
        await pGestor.evaluate(() => cerrarModalReciboGestor());
        console.log('✅ 3. /gestor/pulpha MODO_PRUEBA: Kit Difusión (tienda + oferta) y menú 100% marca blanca.');

        // 3. /tienda/pulpha (390x844) en MODO_PRUEBA = true
        const pTienda = await browser.newPage();
        await pTienda.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
        attachListeners(pTienda, 'tienda-pulpha');
        await pTienda.goto(`${BASE_URL}/tienda/pulpha`, { waitUntil: 'networkidle2' });
        await pTienda.waitForSelector('#btn-open-drawer', { visible: true, timeout: 15000 });
        await pTienda.click('#btn-open-drawer');
        await pTienda.waitForSelector('[data-testid="drawer-btn-compartir-tienda"]', { visible: true, timeout: 10000 });
        await verificarOverflow(pTienda, 'tienda/pulpha 390 drawer');

        const infoTiendaSandbox = await pTienda.evaluate(() => ({
            btnLabel: document.querySelector('[data-testid="drawer-btn-compartir-tienda"]')?.textContent?.trim() || '',
            msgShare: window.construirMensajeCompartirTiendaPublica()
        }));
        assert.ok(infoTiendaSandbox.btnLabel.includes('Modo Prueba'));
        assert.ok(infoTiendaSandbox.msgShare.includes('Pulpha') && infoTiendaSandbox.msgShare.includes('Modo Prueba'));
        assert.ok(infoTiendaSandbox.msgShare.includes('queda en la nada'));
        assert.strictEqual(/lamda/i.test(infoTiendaSandbox.msgShare), false, 'Compartir desde tienda NO debe mencionar LAMDA');
        await pTienda.click('#btn-close-drawer');
        console.log('✅ 4. /tienda/pulpha MODO_PRUEBA: botón drawer y mensaje marca blanca unificado OK.');

        // 4. Reversión a ACTIVO sin F5 -> validar /centro-nodos, /gestor/pulpha y /tienda/pulpha limpios
        await pCentro.bringToFront();
        await pCentro.waitForSelector(`[data-testid="btn-abrir-lanzamiento-activo-${PULPHA_ID}"]`, { visible: true, timeout: 15000 });
        await pCentro.click(`[data-testid="btn-abrir-lanzamiento-activo-${PULPHA_ID}"]`);
        await pCentro.waitForSelector('[data-testid="btn-confirmar-lanzamiento-activo"]', { visible: true, timeout: 10000 });
        await pCentro.click('[data-testid="btn-confirmar-lanzamiento-activo"]');
        await pCentro.waitForSelector(`[data-testid="btn-activar-modo-prueba-${PULPHA_ID}"]`, { visible: true, timeout: 15000 });

        await pCentro.click(`[data-testid="btn-enviar-invitacion-gestor-${PULPHA_ID}"]`);
        const estActivo2 = await leerEstadoModalCentro();
        assert.strictEqual(estActivo2.badgeModoPrueba, false);
        assert.ok(!estActivo2.mensaje.includes('MODO PRUEBA'));
        await pCentro.close();

        await pGestor.bringToFront();
        await pGestor.goto(`${BASE_URL}/gestor/pulpha?token=gestor_pulpha_2026_privado`, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await pGestor.waitForSelector('[data-testid="btn-portada-difundir-tienda"]', { visible: true, timeout: 15000 });
        await pGestor.click('[data-testid="btn-portada-difundir-tienda"]');
        await pGestor.waitForSelector('#difusion-texto-textarea', { visible: true, timeout: 10000 });
        const textoGestorActivo = await pGestor.$eval('#difusion-texto-textarea', (el) => el.value);
        assert.ok(!textoGestorActivo.toUpperCase().includes('MODO PRUEBA'));
        assert.ok(!textoGestorActivo.includes('queda en la nada'));
        await pGestor.close();

        await pTienda.bringToFront();
        await pTienda.goto(`${BASE_URL}/tienda/pulpha`, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await pTienda.waitForSelector('#btn-open-drawer', { visible: true, timeout: 15000 });
        await pTienda.click('#btn-open-drawer');
        await pTienda.waitForSelector('[data-testid="drawer-btn-compartir-tienda"]', { visible: true, timeout: 10000 });
        const infoTiendaActiva = await pTienda.evaluate(() => ({
            btnLabel: document.querySelector('[data-testid="drawer-btn-compartir-tienda"]')?.textContent?.trim() || '',
            msgShare: window.construirMensajeCompartirTiendaPublica()
        }));
        assert.ok(infoTiendaActiva.btnLabel.includes('Compartir esta tienda'));
        assert.ok(!infoTiendaActiva.msgShare.toUpperCase().includes('MODO PRUEBA'));
        await pTienda.close();
        console.log('✅ 5. Reversión a ACTIVO: 3 pantallas regresan a copy comercial normal.');

        assert.strictEqual(httpErrors.length, 0, `Errores HTTP >= 400: ${httpErrors.join(' | ')}`);
        assert.strictEqual(pageErrors.length, 0, `Errores pageerror: ${pageErrors.join(' | ')}`);
        assert.strictEqual(consoleErrors.length, 0, `Errores console.error: ${consoleErrors.join(' | ')}`);

        console.log('\n--- TEXTO FINAL ADMIN -> GESTOR (MODO PRUEBA) ---\n' + estSandboxGestor.mensaje);
        console.log('\n--- TEXTO FINAL GESTOR / TIENDA -> AMIGO CÓMPLICE (MODO PRUEBA) ---\n' + textoGestorTiendaSandbox);
        console.log('\n🎉 QA VISUAL INVITACIÓN + COMPARTIR TIENDA MODO_PRUEBA COMPLETADO: 0 errores JS, 0 HTTP >= 400 y 0 overflow.');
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
