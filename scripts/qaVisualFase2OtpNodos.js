/**
 * QA Visual Fase 2 — Chromium Headless (390x844 móvil y 1280x800 desktop)
 * Verifica en LAMDA-Laboratorio:
 *  - /tienda/paraiso desktop 1280x800: Login 2 pasos WhatsApp OTP, atributos inputmode/autocomplete,
 *    Mi Cuenta sin exponer portal_token en URL, "Cerrar sesión en este celular".
 *  - /tienda/paraiso móvil 390x844: Checkout wizard hasta paso fullscreen "verificar_whatsapp",
 *    atributos OTP, verificación in-flow y avance limpio sin overflow ni errores JS/HTTP.
 *  - /clientes-nodos desktop 1280x800: KPI cambios de teléfono, drawer de ficha,
 *    modal "Cambiar / Migrar WhatsApp" con resultado exitoso.
 */

require('dotenv').config();
const assert = require('assert');
const net = require('net');
const path = require('path');
const { spawn, execSync } = require('child_process');
const { Pool } = require('pg');
const puppeteer = require(path.resolve(__dirname, '../src/facturacion/node_modules/puppeteer-core'));

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 3004;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const QA_TELS = ['2218889001', '2218889002', '2218889003', '2218889004'];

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
        } catch (_) {
            // esperar
        }
        await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error(`Servidor no respondió a tiempo en ${url}`);
}

async function limpiarQaFixtures() {
    const vecinosRes = await db.query(
        `SELECT id FROM public.nodos_vecinos WHERE telefono_normalizado = ANY($1::text[])`,
        [QA_TELS]
    );
    const vecIds = vecinosRes.rows.map((r) => Number(r.id));
    await db.query(`DELETE FROM public.nodos_auth_otp WHERE telefono_normalizado = ANY($1::text[])`, [QA_TELS]);
    await db.query(
        `DELETE FROM public.nodos_vecinos_cambios_telefono
         WHERE telefono_anterior = ANY($1::text[]) OR telefono_nuevo = ANY($1::text[])` +
        (vecIds.length ? ` OR vecino_id = ANY($2::int[])` : ''),
        vecIds.length ? [QA_TELS, vecIds] : [QA_TELS]
    );
    if (vecIds.length) {
        await db.query(`DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id = ANY($1::int[])`, [vecIds]);
        await db.query(`DELETE FROM public.nodos_vecinos WHERE id = ANY($1::int[])`, [vecIds]);
    }
}

async function run() {
    let serverProc = null;
    let startedServer = false;
    let browser = null;

    try {
        await limpiarQaFixtures();

        const alreadyUp = await isPortListening(PORT);
        if (!alreadyUp) {
            let serverLogTail = '';
            serverProc = spawn(process.execPath, ['src/produccion/app.js'], {
                cwd: path.resolve(__dirname, '..'),
                env: { ...process.env, LAMDA_MODO_LABORATORIO: 'true', PRODUCCION_PORT: String(PORT) },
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

        const attachListeners = (page, tag) => {
            page.on('console', (msg) => {
                if (msg.type() === 'error') {
                    consoleErrors.push(`[${tag}] ${msg.text()}`);
                }
            });
            page.on('pageerror', (err) => {
                pageErrors.push(`[${tag}] ${err.message}`);
            });
            page.on('response', (res) => {
                if (res.status() >= 400 && !res.url().includes('favicon.ico')) {
                    httpErrors.push(`[${tag}] ${res.status()} ${res.url()}`);
                }
            });
        };

        // -----------------------------------------------------------------
        // 1. Desktop 1280x800: Login voluntario OTP + Mi Cuenta sin token en URL + Logout
        // -----------------------------------------------------------------
        const pageDesk = await browser.newPage();
        await pageDesk.setViewport({ width: 1280, height: 800 });
        attachListeners(pageDesk, 'desktop-tienda');

        await pageDesk.goto(`${BASE_URL}/tienda/paraiso`, { waitUntil: 'networkidle2' });
        await pageDesk.waitForSelector('#btn-ingresar-whatsapp', { visible: true, timeout: 15000 });

        const overflowDesk1 = await pageDesk.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        assert.strictEqual(overflowDesk1, false, 'No debe haber overflow horizontal en desktop tienda');

        await pageDesk.click('#btn-ingresar-whatsapp');
        await pageDesk.waitForSelector('#auth-otp-modal #auth-otp-tel-input', { visible: true, timeout: 5000 });

        await pageDesk.type('#auth-otp-tel-input', QA_TELS[0]);
        await pageDesk.click('#auth-otp-btn-enviar');

        await pageDesk.waitForSelector('#auth-otp-code-input', { visible: true, timeout: 10000 });
        const otpAttrsModal = await pageDesk.evaluate(() => {
            const el = document.getElementById('auth-otp-code-input');
            const chip = document.querySelector('[data-testid="auth-otp-modal-lab-chip"] span');
            return {
                inputMode: el ? el.getAttribute('inputmode') : null,
                autocomplete: el ? el.getAttribute('autocomplete') : null,
                labCode: chip ? chip.textContent.trim() : null
            };
        });
        assert.strictEqual(otpAttrsModal.inputMode, 'numeric', 'Modal OTP debe tener inputmode="numeric"');
        assert.strictEqual(otpAttrsModal.autocomplete, 'one-time-code', 'Modal OTP debe tener autocomplete="one-time-code"');
        assert.match(String(otpAttrsModal.labCode || ''), /^\d{6}$/, 'Lab chip debe mostrar código OTP de 6 dígitos');

        await pageDesk.type('#auth-otp-code-input', otpAttrsModal.labCode);
        await pageDesk.click('#auth-otp-btn-verificar');

        await pageDesk.waitForSelector('#auth-otp-nombre-input', { visible: true, timeout: 10000 });
        await pageDesk.type('#auth-otp-nombre-input', 'Qa Visual Alfa');
        await pageDesk.click('#auth-otp-btn-completar');

        await pageDesk.waitForSelector('#mc-btn-cerrar-sesion', { visible: true, timeout: 10000 });
        const urlMiCuenta = await pageDesk.evaluate(() => ({
            href: window.location.href,
            pathname: window.location.pathname,
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1
        }));
        assert.strictEqual(urlMiCuenta.pathname, '/tienda/paraiso/mi-cuenta', 'Debe navegar a /tienda/paraiso/mi-cuenta');
        assert.strictEqual(urlMiCuenta.href.includes('portal_token'), false, 'URL de Mi Cuenta no debe exponer portal_token');
        assert.strictEqual(urlMiCuenta.href.includes('token='), false, 'URL de Mi Cuenta no debe exponer token=');
        assert.strictEqual(urlMiCuenta.overflow, false, 'Mi Cuenta no debe tener overflow en desktop');

        await pageDesk.click('#mc-btn-cerrar-sesion');
        await pageDesk.waitForFunction(
            () => window.location.pathname === '/tienda/paraiso' && document.getElementById('btn-ingresar-whatsapp')?.textContent?.includes('Ingresar'),
            { timeout: 10000 }
        );
        console.log('✅ QA 1 (1280x800): Login 2 pasos OTP + Mi Cuenta sin token en URL + Logout.');
        await pageDesk.close();

        // -----------------------------------------------------------------
        // 2. Móvil 390x844: Checkout fullscreen con paso verificar_whatsapp
        // -----------------------------------------------------------------
        const pageMob = await browser.newPage();
        await pageMob.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
        attachListeners(pageMob, 'mobile-tienda');

        await pageMob.goto(`${BASE_URL}/tienda/paraiso`, { waitUntil: 'networkidle2' });
        await pageMob.evaluate(() => localStorage.clear());
        await pageMob.reload({ waitUntil: 'networkidle2' });

        await pageMob.waitForSelector('.tienda-fam-head, .tienda-prod-head', { visible: true, timeout: 15000 });
        const overflowMob1 = await pageMob.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        assert.strictEqual(overflowMob1, false, 'Catálogo móvil 390px no debe tener overflow horizontal');

        // Expandir acordeones en profundidad (producto -> subrama -> familia) hasta encontrar button.btn-add
        for (let intento = 0; intento < 15; intento += 1) {
            const btnVisible = await pageMob.$('button.btn-add');
            if (btnVisible) break;
            const clicked = await pageMob.evaluate(() => {
                const prod = Array.from(document.querySelectorAll('.tienda-prod-acc')).find(
                    (acc) => !acc.querySelector('.badge-sin-stock-tienda') && acc.getAttribute('data-open') !== 'true'
                );
                if (prod && prod.querySelector('.tienda-prod-head')) {
                    prod.querySelector('.tienda-prod-head').click();
                    return 'prod';
                }
                const sub = Array.from(document.querySelectorAll('.tienda-subrama-head')).find(
                    (el) => el.getAttribute('aria-expanded') === 'false'
                );
                if (sub) { sub.click(); return 'sub'; }
                const fam = Array.from(document.querySelectorAll('.tienda-fam-head')).find(
                    (el) => !el.disabled && el.getAttribute('aria-expanded') === 'false'
                );
                if (fam) { fam.click(); return 'fam'; }
                return null;
            });
            if (!clicked) break;
            await new Promise((r) => setTimeout(r, 150));
        }

        await pageMob.waitForSelector('button.btn-add', { visible: true, timeout: 10000 });
        await pageMob.click('button.btn-add');
        await pageMob.waitForFunction(() => Number(document.getElementById('bnav-cart-badge')?.textContent || '0') > 0, { timeout: 5000 });
        await pageMob.click('#bnav-carrito');

        await pageMob.waitForSelector('#chk-nombre', { visible: true, timeout: 5000 });
        const tieneRetiro = await pageMob.$('#chk-opt-retiro');
        if (tieneRetiro) {
            await pageMob.click('#chk-opt-retiro');
        }
        await pageMob.type('#chk-nombre', 'Qa Visual Beta');
        await pageMob.type('#chk-telefono', QA_TELS[1]);
        const tieneCalle = await pageMob.$('#chk-dom-calle');
        if (tieneCalle) {
            await pageMob.type('#chk-dom-calle', 'Calle QA');
            const tieneAltura = await pageMob.$('#chk-dom-altura');
            if (tieneAltura) await pageMob.type('#chk-dom-altura', '123');
        }

        await pageMob.waitForFunction(() => {
            const btn = document.getElementById('chk-btn-continuar');
            return btn && !btn.disabled;
        }, { timeout: 5000 });
        await pageMob.click('#chk-btn-continuar');

        await pageMob.waitForSelector('[data-testid="chk-otp-codigo"]', { visible: true, timeout: 10000 });
        await pageMob.waitForSelector('[data-testid="chk-otp-lab-chip"] span', { visible: true, timeout: 10000 });

        const chkOtpInfo = await pageMob.evaluate(() => {
            const el = document.querySelector('[data-testid="chk-otp-codigo"]');
            const chip = document.querySelector('[data-testid="chk-otp-lab-chip"] span');
            return {
                inputMode: el ? el.getAttribute('inputmode') : null,
                autocomplete: el ? el.getAttribute('autocomplete') : null,
                labCode: chip ? chip.textContent.trim() : null,
                overflow: document.documentElement.scrollWidth > window.innerWidth + 1
            };
        });
        assert.strictEqual(chkOtpInfo.inputMode, 'numeric', 'Checkout OTP debe tener inputmode="numeric"');
        assert.strictEqual(chkOtpInfo.autocomplete, 'one-time-code', 'Checkout OTP debe tener autocomplete="one-time-code"');
        assert.strictEqual(chkOtpInfo.overflow, false, 'Paso verificar_whatsapp en 390px no debe tener overflow');
        assert.match(String(chkOtpInfo.labCode || ''), /^\d{6}$/, 'Checkout OTP Lab chip debe mostrar 6 dígitos');

        await pageMob.type('[data-testid="chk-otp-codigo"]', chkOtpInfo.labCode);
        await pageMob.waitForFunction(() => {
            const btn = document.querySelector('[data-testid="chk-btn-continuar-otp"]');
            return btn && !btn.disabled;
        }, { timeout: 5000 });
        await pageMob.click('[data-testid="chk-btn-continuar-otp"]');

        await pageMob.waitForFunction(
            () => {
                const h = document.querySelector('.chk-wiz-question');
                const txt = h ? h.textContent : '';
                return Boolean(txt) && !txt.includes('Verificá tu WhatsApp');
            },
            { timeout: 10000 }
        );
        const postOtpCheck = await pageMob.evaluate(() => ({
            paso: window.STATE?.checkoutWiz?.pasoActualKey || null,
            heading: document.querySelector('.chk-wiz-question')?.textContent?.trim() || '',
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1
        }));
        assert.notStrictEqual(postOtpCheck.paso, 'verificar_whatsapp', 'Debe avanzar fuera de verificar_whatsapp');
        assert.strictEqual(postOtpCheck.overflow, false, 'Pantalla post-OTP en 390px no debe tener overflow');
        console.log('✅ QA 2 (390x844): Checkout fullscreen paso verificar_whatsapp + verificación in-flow OK.');
        await pageMob.close();

        // -----------------------------------------------------------------
        // 3. Desktop 1280x800: Admin /clientes-nodos (KPI + Drawer + Migración WhatsApp)
        // -----------------------------------------------------------------
        const pageAdmin = await browser.newPage();
        await pageAdmin.setViewport({ width: 1280, height: 800 });
        attachListeners(pageAdmin, 'admin-clientes-nodos');

        await pageAdmin.goto(`${BASE_URL}/clientes-nodos`, { waitUntil: 'networkidle2' });
        await pageAdmin.waitForSelector('#card-kpi-cambios-tel', { visible: true, timeout: 15000 });
        await pageAdmin.waitForFunction(
            () => Array.from(document.querySelectorAll('#tbody-clientes tr')).some((tr) => tr.textContent.includes('Qa Visual Alfa')),
            { timeout: 15000 }
        );
        const overflowAdmin = await pageAdmin.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        assert.strictEqual(overflowAdmin, false, 'Admin /clientes-nodos no debe tener overflow horizontal');

        await pageAdmin.evaluate(() => {
            const tr = Array.from(document.querySelectorAll('#tbody-clientes tr')).find((row) => row.textContent.includes('Qa Visual Alfa'));
            const btn = tr ? tr.querySelector('.btn-ficha') : null;
            if (!btn) throw new Error('Botón ficha de Qa Visual Alfa no encontrado');
            btn.click();
        });

        await pageAdmin.waitForSelector('#drawer-ficha.open [data-testid="btn-migrar-whatsapp"]', { visible: true, timeout: 10000 });
        await pageAdmin.click('#drawer-ficha [data-testid="btn-migrar-whatsapp"]');

        await pageAdmin.waitForSelector('.swal2-popup #mig-tel-nuevo', { visible: true, timeout: 5000 });
        await pageAdmin.type('#mig-tel-nuevo', QA_TELS[2]);
        await pageAdmin.type('#mig-motivo', 'QA visual migración línea');
        await pageAdmin.click('.swal2-confirm');

        await pageAdmin.waitForFunction(
            () => {
                const title = document.querySelector('.swal2-popup .swal2-title');
                return title && title.textContent.includes('WhatsApp migrado');
            },
            { timeout: 10000 }
        );
        await pageAdmin.click('.swal2-confirm');
        await pageAdmin.waitForFunction(() => !document.querySelector('.swal2-popup'), { timeout: 5000 });
        await pageAdmin.evaluate(() => {
            if (typeof cerrarDrawer === 'function') cerrarDrawer();
        });
        await pageAdmin.waitForFunction(() => !document.getElementById('drawer-ficha')?.classList.contains('open'), { timeout: 5000 });

        // Verificar modal de solicitudes pendientes también abre sin error
        await pageAdmin.click('#card-kpi-cambios-tel');
        await pageAdmin.waitForSelector('.swal2-popup', { visible: true, timeout: 5000 });
        await pageAdmin.click('.swal2-confirm');

        console.log('✅ QA 3 (1280x800): Admin /clientes-nodos KPI, ficha y migración WhatsApp OK.');
        await pageAdmin.close();

        assert.deepStrictEqual(consoleErrors, [], `Errores de consola detectados: ${JSON.stringify(consoleErrors)}`);
        assert.deepStrictEqual(pageErrors, [], `Errores JS no capturados: ${JSON.stringify(pageErrors)}`);
        assert.deepStrictEqual(httpErrors, [], `Errores HTTP >= 400 inesperados: ${JSON.stringify(httpErrors)}`);
        console.log('🎉 QA VISUAL CHROMIUM FASE 2 (MÓVIL + DESKTOP) COMPLETADO CON 0 ERRORES.');
    } finally {
        if (browser) {
            await browser.close().catch(() => {});
        }
        if (startedServer && serverProc && serverProc.pid) {
            try {
                execSync(`taskkill /PID ${serverProc.pid} /T /F`, { stdio: 'ignore' });
            } catch (_) {
                // ignorar
            }
        }
        await limpiarQaFixtures().catch(() => {});
        await db.end().catch(() => {});
    }
}

run()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error('❌ FALLÓ QA VISUAL FASE 2:', err);
        process.exit(1);
    });
