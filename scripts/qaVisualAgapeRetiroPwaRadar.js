'use strict';

/**
 * QA Visual e Interactivo en Chromium Headless (`390x844` y `1280x800`) —
 * Bloque A (Ágape Retiro Local + GPS Cómo llegar + Ocultar Mis Direcciones en nodos solo retiro),
 * Bloque B (PWA inmediata desde ingreso + Supresión si instalada + In-App Browsers WhatsApp/IG Android & iOS),
 * Bloque C (Telemetría de entorno/errores + Pulso vivo 60 min en Centro de Nodos) + Panel Gestor Ágape.
 *
 * Ejecuta EXCLUSIVAMENTE contra etiquetas_pruebas (LAMDA_MODO_LABORATORIO=true) con limpieza total en finally.
 */

require('dotenv').config();
const assert = require('assert');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const puppeteer = require(path.resolve(__dirname, '../src/facturacion/node_modules/puppeteer-core'));

const db = require('../src/produccion/config/database');

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 3004;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const IG_ANDROID_UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36 Instagram 310.0.0.0';
const IG_IOS_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/21A329 Instagram 310.0.0.0';

const EXPECTED_AGAPE_MAPS_URL = 'https://www.google.com/maps/dir/?api=1&destination=-34.88023141,-57.86859945';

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

async function verificarSinOverflow(page, contexto) {
    const ov = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.strictEqual(ov, false, `Overflow horizontal detectado en: ${contexto}`);
}

async function capturarBaseline() {
    const [vis, ev, cart] = await Promise.all([
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_tienda_visitantes'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_tienda_eventos'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_tienda_carritos_activos')
    ]);
    return {
        nodos_tienda_visitantes: vis.rows[0].c,
        nodos_tienda_eventos: ev.rows[0].c,
        nodos_tienda_carritos_activos: cart.rows[0].c
    };
}

function conectarListenersPagina(page, consoleErrors, pageErrors, httpErrors) {
    const esIgnorableLocal = (url) => {
        const u = String(url || '');
        if (!u.startsWith(BASE_URL)) return true; // tiles OSM / fuentes externas
        return u.includes('favicon.ico') || u.includes('/mobile/apple-touch-icon-lab.png');
    };
    page.on('console', (msg) => {
        if (msg.type() === 'error') {
            const txt = msg.text();
            const locUrl = msg.location && msg.location().url;
            if (txt.includes('status of 404') && esIgnorableLocal(locUrl)) return;
            if (locUrl && !locUrl.startsWith(BASE_URL)) return;
            consoleErrors.push(`${txt}${locUrl ? ` (${locUrl})` : ''}`);
        }
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('response', (res) => {
        if (res.status() >= 400 && !esIgnorableLocal(res.url())) {
            httpErrors.push(`${res.status()} ${res.url()}`);
        }
    });
}

async function run() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    if (dbName !== 'etiquetas_pruebas') {
        throw new Error(`Abortado: debe correr EXCLUSIVAMENTE sobre etiquetas_pruebas (actual: ${dbName}).`);
    }

    const agapeRowRes = await db.query("SELECT id, slug, gestor_token FROM public.nodos_maestro WHERE LOWER(slug) = 'agape' LIMIT 1");
    assert.strictEqual(agapeRowRes.rows.length, 1, 'No se encontró nodo agape en etiquetas_pruebas');
    const NODO_AGAPE = agapeRowRes.rows[0];

    const base = await capturarBaseline();
    const visitorIdsLimpiar = new Set();

    let serverProc = null;
    let startedServer = false;
    let browser = null;
    let tryError = null;
    const consoleErrors = [];
    const pageErrors = [];
    const httpErrors = [];

    const registrarVisitorDePagina = async (page) => {
        try {
            const vid = await page.evaluate(() => localStorage.getItem('nodo_visitor_id_v1') || '');
            if (vid) visitorIdsLimpiar.add(vid);
        } catch (_) {}
    };

    try {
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
                await esperarServidor(`${BASE_URL}/api/produccion/nodos/ping-movil`, 60000);
            } catch (errWait) {
                throw new Error(`${errWait.message}\n--- SERVER TAIL ---\n${serverLogTail}`);
            }
        }

        browser = await puppeteer.launch({
            executablePath: CHROME_PATH,
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
        });

        // =====================================================================
        // CASO 1: Ágape Portada, GPS, Horario Sábados y Ventana de Corte (390x844 & 1280x800)
        // =====================================================================
        const portalResp = await fetch(`${BASE_URL}/api/produccion/nodos/portal/agape`);
        assert.strictEqual(portalResp.status, 200, 'Portal /agape debe responder HTTP 200');
        const portalJson = await portalResp.json();
        assert.strictEqual(portalJson.ok, true);
        assert.strictEqual(portalJson.nodo.modulos_activos?.ocultar_franja_info_superior, false, 'ocultar_franja_info_superior debe ser false');
        assert.strictEqual(portalJson.nodo.apariencia?.franja_superior, 'VISIBLE', 'apariencia.franja_superior debe ser VISIBLE');
        assert.strictEqual(portalJson.nodo.maps_como_llegar_url, EXPECTED_AGAPE_MAPS_URL, 'maps_como_llegar_url debe apuntar a coordenadas exactas de Ágape');
        assert.strictEqual(portalJson.nodo.config_ventanas_corte?.[0]?.cierre_dia, 'Martes', 'Cierre debe ser Martes');
        assert.strictEqual(portalJson.nodo.config_ventanas_corte?.[0]?.cierre_hora, '22:00', 'Hora de cierre debe ser 22:00');
        const frSab = (portalJson.nodo.config_retiro_local?.horarios_franjas || []).find(f => /s[aá]bad/i.test(String(f?.dias || '')));
        assert.strictEqual(frSab?.horario, '09:00 a 13:30 y 16:00 a 21:00 hs', 'Horario sábados debe estar emprolijado');

        const ctxMob = await browser.createBrowserContext();
        const pageMob = await ctxMob.newPage();
        conectarListenersPagina(pageMob, consoleErrors, pageErrors, httpErrors);
        await pageMob.setUserAgent(MOBILE_UA);
        await pageMob.setViewport({ width: 390, height: 844 });

        await pageMob.goto(`${BASE_URL}/tienda/agape`, { waitUntil: 'networkidle2' });
        await pageMob.waitForSelector('#btn-portada-como-llegar', { timeout: 15000 });
        await registrarVisitorDePagina(pageMob);
        await verificarSinOverflow(pageMob, 'tienda/agape portada móvil 390x844');

        const portadaChecks = await pageMob.evaluate(() => {
            const btnGps = document.getElementById('btn-portada-como-llegar');
            const pwaBar = document.getElementById('pwa-tienda-install-bar');
            const franja = document.getElementById('tienda-franja-compacta');
            const waLineas = (window.NodosRetiroMapaHelper && typeof STATE !== 'undefined' && STATE?.nodo)
                ? window.NodosRetiroMapaHelper.construirLineasWhatsappRetiroLocal(STATE.nodo)
                : [];
            return {
                gpsVisible: btnGps ? getComputedStyle(btnGps).display !== 'none' : false,
                gpsHref: btnGps ? btnGps.getAttribute('href') : '',
                pwaVisible: pwaBar ? (getComputedStyle(pwaBar).display !== 'none' && pwaBar.innerText.trim().length > 0) : false,
                franjaOculta: franja ? getComputedStyle(franja).display === 'none' : true,
                waLineas
            };
        });
        assert.strictEqual(portadaChecks.gpsVisible, true, '#btn-portada-como-llegar debe estar visible');
        assert.strictEqual(portadaChecks.gpsHref, EXPECTED_AGAPE_MAPS_URL, '#btn-portada-como-llegar href incorrecto');
        assert.strictEqual(portadaChecks.franjaOculta, false, 'Franja superior debe estar visible');
        assert.strictEqual(portadaChecks.pwaVisible, true, '#pwa-tienda-install-bar debe estar visible inmediatamente al ingresar');
        assert.ok(portadaChecks.waLineas.some(l => l.includes(EXPECTED_AGAPE_MAPS_URL)), 'WhatsApp helper debe incluir deep-link GPS exacto');
        console.log('✅ Caso 1A (Móvil 390x844): Portada Ágape, GPS exacto, franja visible y PWA inmediata OK.');

        // Desktop 1280x800
        await pageMob.setViewport({ width: 1280, height: 800 });
        await pageMob.waitForTimeout?.(150).catch(() => new Promise(r => setTimeout(r, 150)));
        await verificarSinOverflow(pageMob, 'tienda/agape portada desktop 1280x800');
        await pageMob.setViewport({ width: 390, height: 844 });

        // =====================================================================
        // CASO 2: Modal Retiro + Drawer + Ocultar "Mis direcciones" en Ágape
        // =====================================================================
        await pageMob.click('#btn-chip-envios');
        await pageMob.waitForSelector('[data-testid="btn-modal-retiro-como-llegar"]', { timeout: 8000 });
        const modalChecks = await pageMob.evaluate(() => {
            const btnMap = document.querySelector('[data-testid="btn-modal-retiro-como-llegar"]');
            const btnCopy = document.querySelector('[data-testid="btn-modal-retiro-copiar-dir"]');
            return {
                mapHref: btnMap ? btnMap.getAttribute('href') : '',
                hasCopy: Boolean(btnCopy)
            };
        });
        assert.strictEqual(modalChecks.mapHref, EXPECTED_AGAPE_MAPS_URL, 'Modal Retiro Cómo llegar debe apuntar a GPS exacto');
        assert.strictEqual(modalChecks.hasCopy, true, 'Modal Retiro debe mostrar botón Copiar dirección');
        await pageMob.evaluate(() => { if (typeof cerrarModalEnviosTienda === 'function') cerrarModalEnviosTienda(); });

        // Simular comprador con libreta en sesión y verificar que "Mis direcciones" NO aparece en Ágape
        const sesionAgapeOk = await pageMob.evaluate(() => {
            if (typeof guardarIdentidadVecinoLocal === 'function') {
                guardarIdentidadVecinoLocal({
                    portal_token: 'qa_token_agape_1234567890',
                    domicilios_libreta: [{ id: 999, alias: 'Casa QA' }]
                }, 'agape');
            }
            if (typeof STATE !== 'undefined') {
                STATE.portalToken = 'qa_token_agape_1234567890';
                STATE.domiciliosLibreta = [{ id: 999, alias: 'Casa QA' }];
            }
            if (typeof renderizarDrawerNodoTienda === 'function') renderizarDrawerNodoTienda();
            return typeof compradorTieneSesionOLibretaTienda === 'function' ? compradorTieneSesionOLibretaTienda() : false;
        });
        assert.strictEqual(sesionAgapeOk, true, 'La sesión simulada en Ágape debe estar activa');
        await pageMob.click('#btn-open-drawer');
        await pageMob.waitForSelector('[data-testid="btn-drawer-como-llegar"]', { timeout: 8000 });
        const drawerChecks = await pageMob.evaluate(() => {
            const btnMap = document.querySelector('[data-testid="btn-drawer-como-llegar"]');
            const btnCopy = document.querySelector('[data-testid="btn-drawer-copiar-dir"]');
            const btnDirs = document.getElementById('drawer-btn-mis-direcciones');
            return {
                mapHref: btnMap ? btnMap.getAttribute('href') : '',
                hasCopy: Boolean(btnCopy),
                misDireccionesVisible: Boolean(btnDirs)
            };
        });
        assert.strictEqual(drawerChecks.mapHref, EXPECTED_AGAPE_MAPS_URL, 'Drawer Cómo llegar debe apuntar a GPS exacto');
        assert.strictEqual(drawerChecks.hasCopy, true, 'Drawer debe mostrar botón Copiar dirección');
        assert.strictEqual(drawerChecks.misDireccionesVisible, false, 'En Ágape (sin envíos), #drawer-btn-mis-direcciones debe estar oculto');
        console.log('✅ Caso 2: Modal Retiro, Drawer GPS + Copiar dirección y Mis direcciones oculto en Ágape OK.');

        // =====================================================================
        // CASO 4A: Supresión PWA cuando ya está instalada
        // =====================================================================
        await pageMob.evaluate(() => {
            if (typeof limpiarPortalTokenLocalVecino === 'function') limpiarPortalTokenLocalVecino('agape');
            localStorage.removeItem('nodo_identidad_vecino_agape');
            localStorage.removeItem('nodo_mi_cuenta_token_agape');
            if (typeof STATE !== 'undefined') {
                STATE.portalToken = '';
                STATE.domiciliosLibreta = [];
            }
            localStorage.setItem('tienda_pwa_instalada_confirmada_v2_agape', JSON.stringify({ ts: Date.now() }));
        });
        await pageMob.reload({ waitUntil: 'networkidle2' });
        await pageMob.waitForSelector('#tienda-franja-compacta', { timeout: 10000 });
        await registrarVisitorDePagina(pageMob);
        const pwaHiddenInstalled = await pageMob.evaluate(() => {
            const bar = document.getElementById('pwa-tienda-install-bar');
            return bar ? getComputedStyle(bar).display === 'none' : true;
        });
        assert.strictEqual(pwaHiddenInstalled, true, 'Cuando PWA ya está instalada, #pwa-tienda-install-bar debe ocultarse');
        await ctxMob.close();

        // =====================================================================
        // CASO 3: Regresión Paraíso ("Mis direcciones" SÍ visible cuando hay domicilio/envío)
        // =====================================================================
        const ctxPar = await browser.createBrowserContext();
        const pagePar = await ctxPar.newPage();
        conectarListenersPagina(pagePar, consoleErrors, pageErrors, httpErrors);
        await pagePar.setUserAgent(MOBILE_UA);
        await pagePar.setViewport({ width: 390, height: 844 });
        await pagePar.goto(`${BASE_URL}/tienda/paraiso`, { waitUntil: 'networkidle2' });
        await pagePar.waitForFunction(() => typeof STATE !== 'undefined' && Boolean(STATE.nodo?.slug === 'paraiso'), { timeout: 15000 });
        await registrarVisitorDePagina(pagePar);
        const sesionParaisoOk = await pagePar.evaluate(() => {
            if (typeof guardarIdentidadVecinoLocal === 'function') {
                guardarIdentidadVecinoLocal({
                    portal_token: 'qa_token_paraiso_1234567890',
                    domicilios_libreta: [{ id: 888, alias: 'Casa Paraíso QA' }]
                }, 'paraiso');
            }
            if (typeof STATE !== 'undefined') {
                STATE.portalToken = 'qa_token_paraiso_1234567890';
                STATE.domiciliosLibreta = [{ id: 888, alias: 'Casa Paraíso QA' }];
            }
            if (typeof renderizarDrawerNodoTienda === 'function') renderizarDrawerNodoTienda();
            return typeof compradorTieneSesionOLibretaTienda === 'function' ? compradorTieneSesionOLibretaTienda() : false;
        });
        assert.strictEqual(sesionParaisoOk, true, 'La sesión simulada en Paraíso debe estar activa');
        await pagePar.click('#btn-open-drawer');
        await pagePar.waitForSelector('#drawer-btn-mis-direcciones', { timeout: 8000 });
        const hasParaisoDirs = await pagePar.evaluate(() => Boolean(document.getElementById('drawer-btn-mis-direcciones')));
        assert.strictEqual(hasParaisoDirs, true, 'Paraíso (con envíos habilitados) debe mantener visible #drawer-btn-mis-direcciones');
        await ctxPar.close();
        console.log('✅ Caso 3: Regresión Paraíso (Mis direcciones visible) OK.');

        // =====================================================================
        // CASO 4B & 4C: In-App Browsers Android WebView (IG/WA) e iOS WebView
        // =====================================================================
        const ctxIgAnd = await browser.createBrowserContext();
        const pageIgAnd = await ctxIgAnd.newPage();
        conectarListenersPagina(pageIgAnd, consoleErrors, pageErrors, httpErrors);
        await pageIgAnd.setUserAgent(IG_ANDROID_UA);
        await pageIgAnd.setViewport({ width: 390, height: 844 });
        await pageIgAnd.goto(`${BASE_URL}/tienda/agape`, { waitUntil: 'networkidle2' });
        await pageIgAnd.waitForSelector('#btn-pwa-hero-agregar', { timeout: 15000 });
        await registrarVisitorDePagina(pageIgAnd);
        const igAndroidChecks = await pageIgAnd.evaluate(async () => {
            const heroBtn = document.getElementById('btn-pwa-hero-agregar');
            const heroHref = heroBtn ? (heroBtn.getAttribute('href') || '') : '';
            const heroTxt = heroBtn ? heroBtn.textContent.trim() : '';
            if (typeof instalarAccesoDirectoTienda === 'function') {
                await instalarAccesoDirectoTienda('qa_ig_android');
            }
            const modalChromeBtn = document.querySelector('[data-testid="btn-pwa-modal-abrir-chrome"]');
            const modalChromeHref = modalChromeBtn ? (modalChromeBtn.getAttribute('href') || '') : '';
            const modalCopyBtn = document.querySelector('[data-testid="btn-pwa-copiar-enlace-chrome"]');
            return {
                heroHref,
                heroTxt,
                modalChromeHref,
                hasCopyChrome: Boolean(modalCopyBtn)
            };
        });
        assert.ok(igAndroidChecks.heroHref.startsWith('intent://') && igAndroidChecks.heroHref.includes('package=com.android.chrome') && igAndroidChecks.heroHref.includes('S.browser_fallback_url=') && igAndroidChecks.heroHref.includes('instalar%3D1'), `Intent Chrome inválido en hero: ${igAndroidChecks.heroHref}`);
        assert.ok(igAndroidChecks.heroTxt.includes('Abrir en Chrome'), 'Hero debe ofrecer Abrir en Chrome');
        assert.ok(igAndroidChecks.modalChromeHref.startsWith('intent://') && igAndroidChecks.modalChromeHref.includes('instalar%3D1'), 'Modal Android WebView debe incluir intent a Chrome con instalar=1');
        assert.strictEqual(igAndroidChecks.hasCopyChrome, true, 'Modal Android WebView debe incluir botón copiar enlace');
        await ctxIgAnd.close();

        const ctxIgIos = await browser.createBrowserContext();
        const pageIgIos = await ctxIgIos.newPage();
        conectarListenersPagina(pageIgIos, consoleErrors, pageErrors, httpErrors);
        await pageIgIos.setUserAgent(IG_IOS_UA);
        await pageIgIos.setViewport({ width: 390, height: 844 });
        await pageIgIos.goto(`${BASE_URL}/tienda/agape`, { waitUntil: 'networkidle2' });
        await pageIgIos.waitForSelector('#btn-pwa-hero-agregar', { timeout: 15000 });
        await registrarVisitorDePagina(pageIgIos);
        const igIosChecks = await pageIgIos.evaluate(async () => {
            if (typeof instalarAccesoDirectoTienda === 'function') {
                await instalarAccesoDirectoTienda('qa_ig_ios');
            }
            const steps = document.querySelector('[data-testid="pwa-guide-steps"]');
            const copySafari = document.querySelector('[data-testid="btn-pwa-copiar-enlace-safari"]');
            return {
                modo: steps ? steps.getAttribute('data-pwa-modo') : '',
                stepsCount: steps ? steps.querySelectorAll('.pwa-guide-step').length : 0,
                hasCopySafari: Boolean(copySafari)
            };
        });
        assert.strictEqual(igIosChecks.modo, 'ios_webview', 'Debe detectar ios_webview');
        assert.strictEqual(igIosChecks.stepsCount, 2, 'Debe mostrar guía de 2 pasos iOS');
        assert.strictEqual(igIosChecks.hasCopySafari, true, 'Debe mostrar botón Copiar enlace para abrir en Safari');
        await ctxIgIos.close();
        console.log('✅ Caso 4: PWA inmediata, oculta al instalarse, Intent Android Chrome y guía + copiar iOS WebView OK.');

        // =====================================================================
        // CASO 5: Telemetría Bloque C + Pulso Vivo 60 min en Centro de Nodos
        // =====================================================================
        const qaVidTel = `qa_agape_radar_${Date.now()}`;
        visitorIdsLimpiar.add(qaVidTel);
        const enviarEvQa = async (tipo, detalle) => {
            const r = await fetch(`${BASE_URL}/api/produccion/nodos/tienda/agape/telemetria`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    tipo_evento: tipo,
                    visitor_id: qaVidTel,
                    session_id: 'ns_qa_agape',
                    entorno_navegador: 'WhatsApp_CCT',
                    detalle
                })
            });
            assert.strictEqual(r.status, 200, `Telemetría ${tipo} debe devolver 200`);
        };
        await enviarEvQa('mapa_como_llegar_clic', 'portada_qa');
        await enviarEvQa('pwa_install_clic', 'hero:android_cct');
        await enviarEvQa('js_error', 'qa_sim_error_60m');

        const radarApiRes = await fetch(`${BASE_URL}/api/produccion/nodos/centro-analitica/radar?rango=24h&audiencia=todos&nodo_id=${NODO_AGAPE.id}`);
        assert.strictEqual(radarApiRes.status, 200);
        const radarApiJson = await radarApiRes.json();
        assert.ok(radarApiJson.pulso_vivo_60m, 'API radar debe incluir pulso_vivo_60m');
        assert.ok(Number(radarApiJson.pulso_vivo_60m.errores_60m) >= 1, 'errores_60m debe reflejar error QA');
        assert.ok(Number(radarApiJson.pulso_vivo_60m.clics_como_llegar_60m) >= 1, 'clics_como_llegar_60m debe reflejar clic QA');
        assert.ok(Number(radarApiJson.pulso_vivo_60m.pwa_clics_60m) >= 1, 'pwa_clics_60m debe reflejar clic PWA QA');
        assert.ok((radarApiJson.pulso_vivo_60m.entornos_60m || []).some(e => e.entorno === 'WhatsApp_CCT'), 'entornos_60m debe incluir WhatsApp_CCT');

        const ctxCentro = await browser.createBrowserContext();
        const pageCentro = await ctxCentro.newPage();
        conectarListenersPagina(pageCentro, consoleErrors, pageErrors, httpErrors);
        await pageCentro.setUserAgent(DESKTOP_UA);
        await pageCentro.setViewport({ width: 1280, height: 800 });
        await pageCentro.goto(`${BASE_URL}/centro-nodos?tab=radar`, { waitUntil: 'networkidle2' });
        await pageCentro.waitForSelector('[data-testid="card-pulso-vivo-60m"]', { timeout: 15000 });
        await verificarSinOverflow(pageCentro, 'centro-nodos radar 1280x800');
        const pulsoDomTxt = await pageCentro.$eval('[data-testid="card-pulso-vivo-60m"]', el => el.innerText);
        assert.ok(pulsoDomTxt.includes('Pulso vivo / Errores últimos 60 min'), 'Card Pulso vivo 60m debe renderizar título esperado');
        await ctxCentro.close();
        console.log('✅ Caso 5: Telemetría Bloque C (WhatsApp_CCT + errores + clics) y Card Pulso vivo 60 min OK.');

        // =====================================================================
        // CASO 6: Panel Gestor Ágape Configuración GPS + Sin inputs duplicados
        // =====================================================================
        const ctxGestor = await browser.createBrowserContext();
        const pageGestor = await ctxGestor.newPage();
        conectarListenersPagina(pageGestor, consoleErrors, pageErrors, httpErrors);
        await pageGestor.setUserAgent(MOBILE_UA);
        await pageGestor.setViewport({ width: 390, height: 844 });
        const gestorUrl = NODO_AGAPE.gestor_token
            ? `${BASE_URL}/gestor/agape?t=${encodeURIComponent(NODO_AGAPE.gestor_token)}#logistica`
            : `${BASE_URL}/gestor/agape#logistica`;
        await pageGestor.goto(gestorUrl, { waitUntil: 'networkidle2' });
        await pageGestor.waitForSelector('#cfg-retiro-mapa-leaflet', { timeout: 15000 });
        await verificarSinOverflow(pageGestor, 'gestor/agape logistica 390x844');

        const gestorChecks = await pageGestor.evaluate(() => {
            return {
                countDirRetiro: document.querySelectorAll('#cfg-direccion-retiro').length,
                hasMostrarMapa: Boolean(document.getElementById('cfg-local-mostrar-mapa')),
                hasGoogleMapsUrl: Boolean(document.getElementById('cfg-local-google-maps-url')),
                hasLeafletBox: Boolean(document.getElementById('cfg-retiro-mapa-leaflet')),
                hasProbarBtn: Boolean(document.getElementById('btn-gestor-probar-maps'))
            };
        });
        assert.strictEqual(gestorChecks.countDirRetiro, 1, 'No debe haber inputs duplicados #cfg-direccion-retiro');
        assert.strictEqual(gestorChecks.hasMostrarMapa, true);
        assert.strictEqual(gestorChecks.hasGoogleMapsUrl, true);
        assert.strictEqual(gestorChecks.hasLeafletBox, true);
        assert.strictEqual(gestorChecks.hasProbarBtn, true);

        await pageGestor.setViewport({ width: 1280, height: 800 });
        await new Promise(r => setTimeout(r, 150));
        await verificarSinOverflow(pageGestor, 'gestor/agape logistica 1280x800');
        await ctxGestor.close();
        console.log('✅ Caso 6: Panel Gestor Ágape unificado con mini-mapa GPS, toggle y Probar Google Maps OK.');

        assert.deepStrictEqual(consoleErrors, [], `console.error inesperados: ${consoleErrors.join(' | ')}`);
        assert.deepStrictEqual(pageErrors, [], `pageerror inesperados: ${pageErrors.join(' | ')}`);
        assert.deepStrictEqual(httpErrors, [], `HTTP >= 400 locales inesperados: ${httpErrors.join(' | ')}`);
        console.log('✅ 0 console.error, 0 pageerror y 0 HTTP >= 400 locales confirmados.');
    } catch (err) {
        tryError = err;
        console.error('DIAG:', { consoleErrors, pageErrors, httpErrors });
        throw err;
    } finally {
        if (browser) await browser.close().catch(() => {});
        if (startedServer && serverProc) {
            try { serverProc.kill(); } catch (_) {}
        }

        const vidArr = Array.from(visitorIdsLimpiar);
        if (vidArr.length > 0) {
            await db.query('DELETE FROM public.nodos_tienda_carritos_activos WHERE visitor_id = ANY($1::text[])', [vidArr]).catch(() => {});
            await db.query('DELETE FROM public.nodos_tienda_eventos WHERE visitor_id = ANY($1::text[])', [vidArr]).catch(() => {});
            await db.query('DELETE FROM public.nodos_tienda_visitantes WHERE visitor_id = ANY($1::text[])', [vidArr]).catch(() => {});
        }

        if (!tryError) {
            const post = await capturarBaseline();
            for (const k of Object.keys(base)) {
                assert.strictEqual(post[k], base[k], `Cleanup incompleto en ${k}: esperado ${base[k]}, actual ${post[k]}`);
            }
            console.log('✅ Cleanup 100% exacto en etiquetas_pruebas verificado.');
        }
        await db.end().catch(() => {});
    }
}

run()
    .then(() => {
        console.log('🎉 QA VISUAL AGAPE RETIRO + PWA + RADAR COMPLETADO CON ÉXITO.');
        process.exit(0);
    })
    .catch((err) => {
        console.error('❌ FALLÓ QA VISUAL AGAPE:', err);
        process.exit(1);
    });
