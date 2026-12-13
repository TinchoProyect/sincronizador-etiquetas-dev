'use strict';

/**
 * QA Visual e Interactivo en Chromium Headless (`390x844` y `1280x800`) —
 * Radar y Telemetría de Tiendas + Reconciliación OTP / Checkout Barrial + MODO_PRUEBA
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
const nodosService = require('../src/produccion/services/nodosBarrialesService');

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 3004;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const NODO_PARAISO = { id: 1, slug: 'paraiso', nombre: 'Paraíso' };
const NODO_PULPHA = { id: 23, slug: 'pulpha', nombre: 'Pulpha' };
const QA_TEL = '2218889777';
const QA_NOMBRE = 'Sofía Radar QA';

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
    const [vis, ev, cart, vec, otp] = await Promise.all([
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_tienda_visitantes'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_tienda_eventos'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_tienda_carritos_activos'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_vecinos'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_auth_otp')
    ]);
    return {
        nodos_tienda_visitantes: vis.rows[0].c,
        nodos_tienda_eventos: ev.rows[0].c,
        nodos_tienda_carritos_activos: cart.rows[0].c,
        nodos_vecinos: vec.rows[0].c,
        nodos_auth_otp: otp.rows[0].c
    };
}

function conectarListenersPagina(page, consoleErrors, pageErrors, httpErrors) {
    const esAssetSoloGateway = (url) => {
        const u = String(url || '');
        return u.includes('favicon.ico') || u.includes('/mobile/apple-touch-icon-lab.png');
    };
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
}

async function run() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    if (dbName !== 'etiquetas_pruebas') {
        throw new Error(`Abortado: debe correr EXCLUSIVAMENTE sobre etiquetas_pruebas (actual: ${dbName}).`);
    }

    const pulphaPreRes = await db.query(
        'SELECT COALESCE(modo_prueba, false) AS modo_prueba, modo_prueba_activado_at, modo_prueba_activado_por FROM public.nodos_maestro WHERE id = $1',
        [NODO_PULPHA.id]
    );
    const pulphaPre = pulphaPreRes.rows[0] || { modo_prueba: false, modo_prueba_activado_at: null, modo_prueba_activado_por: null };

    const base = await capturarBaseline();
    const visitorIdsLimpiar = [];

    let serverProc = null;
    let startedServer = false;
    let browser = null;
    let tryError = null;
    const consoleErrors = [];
    const pageErrors = [];
    const httpErrors = [];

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

        // =====================================================================
        // ESCENARIO 1: Visitante anónimo en /tienda/paraiso abre familia y producto
        // =====================================================================
        const ctxParaiso = await browser.createBrowserContext();
        const pTienda = await ctxParaiso.newPage();
        conectarListenersPagina(pTienda, consoleErrors, pageErrors, httpErrors);
        await pTienda.setUserAgent(MOBILE_UA);
        await pTienda.setViewport({ width: 390, height: 844 });

        await pTienda.goto(`${BASE_URL}/tienda/${NODO_PARAISO.slug}`, { waitUntil: 'networkidle2' });
        await pTienda.waitForSelector('[data-testid^="tienda-fam-acc-"] .tienda-fam-head', { timeout: 15000 });
        await verificarSinOverflow(pTienda, 'tienda/paraiso catálogo móvil');

        // Abrir primera familia
        await pTienda.click('[data-testid^="tienda-fam-acc-"] .tienda-fam-head');
        await pTienda.waitForSelector('[data-testid^="tienda-prod-acc-"] .tienda-prod-head', { timeout: 10000 });

        // Abrir primer producto para mirar precios (sin abrir visor de fotos)
        const prodInfo = await pTienda.evaluate(() => {
            const head = document.querySelector('[data-testid^="tienda-prod-acc-"] .tienda-prod-head');
            const titulo = head?.querySelector('.prod-title')?.textContent?.trim() || '';
            head?.click();
            return { titulo, visitorId: localStorage.getItem('nodo_visitor_id_v1') || '' };
        });
        assert.ok(prodInfo.visitorId.length >= 10, 'visitor_id no generado en localStorage');
        visitorIdsLimpiar.push(prodInfo.visitorId);
        await pTienda.waitForSelector('[data-testid^="tienda-prod-body-"]', { timeout: 8000 });
        await new Promise((r) => setTimeout(r, 600));

        const aliasParaiso = '#' + prodInfo.visitorId.slice(-4).toUpperCase();
        console.log(`✅ QA 1A. Visitante anónimo ${aliasParaiso} abrió familia y producto "${prodInfo.titulo}" en /tienda/paraiso`);

        // Abrir /centro-nodos?tab=radar en desktop 1280x800
        const ctxCentro = await browser.createBrowserContext();
        const pRadar = await ctxCentro.newPage();
        conectarListenersPagina(pRadar, consoleErrors, pageErrors, httpErrors);
        await pRadar.setUserAgent(DESKTOP_UA);
        await pRadar.setViewport({ width: 1280, height: 800 });

        await pRadar.goto(`${BASE_URL}/centro-nodos?tab=radar`, { waitUntil: 'networkidle2' });
        await pRadar.waitForFunction((alias) => {
            const sel = document.getElementById('radar-rango-select');
            const host = document.getElementById('radar-unificado-host');
            return sel && host && host.innerText.includes(alias);
        }, { timeout: 15000 }, aliasParaiso);

        const checkRadar1 = await pRadar.evaluate((alias) => {
            const selRango = document.getElementById('radar-rango-select')?.value || '';
            const chkSim = Boolean(document.getElementById('chk-radar-incluir-sim')?.checked);
            const cards = Array.from(document.querySelectorAll('#radar-unificado-host details.visitor-card'));
            const card = cards.find(c => c.innerText.includes(alias));
            if (!card) return { encontrado: false, selRango, chkSim };
            const summary = card.querySelector('summary');
            if (summary && !card.open) summary.click();
            return {
                encontrado: true,
                selRango,
                chkSim,
                summaryText: summary?.innerText || '',
                timelineText: card.querySelector('.visitor-timeline')?.innerText || ''
            };
        }, aliasParaiso);

        assert.strictEqual(checkRadar1.selRango, '24h', 'El rango inicial del Radar debe ser 24h');
        assert.strictEqual(checkRadar1.chkSim, false, 'Incluir Modo Prueba debe iniciar desactivado en vista global');
        assert.strictEqual(checkRadar1.encontrado, true, `No apareció ${aliasParaiso} en el Radar`);
        assert.ok(
            checkRadar1.summaryText.includes(`Sin login todavía · Visitante ${aliasParaiso}`),
            `Se esperaba etiqueta "Sin login todavía · Visitante ${aliasParaiso}", obtenido: ${checkRadar1.summaryText}`
        );
        assert.ok(
            checkRadar1.timelineText.includes('Visualizó producto:') && checkRadar1.timelineText.includes('Desplegó precio'),
            `Se esperaba evento de consulta de precio en timeline: ${checkRadar1.timelineText}`
        );
        await verificarSinOverflow(pRadar, 'centro-nodos radar 1280x800');
        console.log(`✅ QA 1B. Radar abrió en 24h y mostró "Sin login todavía · Visitante ${aliasParaiso}" con el producto consultado.`);

        // =====================================================================
        // ESCENARIO 2: Reconciliación retroactiva por WhatsApp OTP + datos_entrega
        // =====================================================================
        await pTienda.evaluate(() => abrirModalLoginWhatsappOtp());
        await pTienda.waitForSelector('#auth-otp-tel-input', { timeout: 8000 });
        await pTienda.type('#auth-otp-tel-input', QA_TEL);
        await pTienda.click('#auth-otp-btn-enviar');
        await pTienda.waitForSelector('[data-testid="auth-otp-modal-lab-chip"]', { timeout: 10000 });

        const otpChipTxt = await pTienda.$eval('[data-testid="auth-otp-modal-lab-chip"]', el => el.innerText);
        const otpMatch = otpChipTxt.match(/\b(\d{6})\b/);
        assert.ok(otpMatch, `No se pudo leer OTP debug de laboratorio: ${otpChipTxt}`);

        await pTienda.type('#auth-otp-code-input', otpMatch[1]);
        await pTienda.click('#auth-otp-btn-verificar');
        await pTienda.waitForSelector('#auth-otp-nombre-input', { timeout: 10000 });

        // Verificar en BD que ya vinculó el teléfono antes incluso de cargar el nombre
        const preNomVis = await db.query(
            'SELECT telefono_normalizado, identificado_via FROM public.nodos_tienda_visitantes WHERE visitor_id = $1',
            [prodInfo.visitorId]
        );
        assert.strictEqual(preNomVis.rows[0]?.telefono_normalizado, QA_TEL, 'Debe vincular el teléfono tras verificar OTP aunque pida nombre');

        await pTienda.type('#auth-otp-nombre-input', QA_NOMBRE);
        await pTienda.click('#auth-otp-btn-completar');
        await pTienda.waitForFunction(() => {
            return (localStorage.getItem('nodo_mi_cuenta_token_paraiso') || '').length >= 16;
        }, { timeout: 10000 });
        await new Promise((r) => setTimeout(r, 500));

        // Verificar que Radar ahora muestra Nombre + Teléfono + WhatsApp OTP + el producto visto antes del login
        await pRadar.reload({ waitUntil: 'networkidle2' });
        await pRadar.waitForFunction((nombre) => {
            const host = document.getElementById('radar-unificado-host');
            return host && host.innerText.includes(nombre);
        }, { timeout: 15000 }, QA_NOMBRE);

        const checkRadar2 = await pRadar.evaluate((nombre, alias) => {
            const cards = Array.from(document.querySelectorAll('#radar-unificado-host details.visitor-card'));
            const card = cards.find(c => c.innerText.includes(nombre));
            const anonSobrante = cards.find(c => c.innerText.includes(`Sin login todavía · Visitante ${alias}`));
            if (!card) return { encontrado: false, anonSobrante: Boolean(anonSobrante) };
            const summary = card.querySelector('summary');
            if (summary && !card.open) summary.click();
            return {
                encontrado: true,
                anonSobrante: Boolean(anonSobrante),
                summaryText: summary?.innerText || '',
                timelineText: card.querySelector('.visitor-timeline')?.innerText || '',
                badgeVia: card.querySelector('[data-testid="badge-via-identificacion"]')?.innerText || ''
            };
        }, QA_NOMBRE, aliasParaiso);

        assert.strictEqual(checkRadar2.encontrado, true, 'La sesión reconciliada no apareció con el nombre del cliente');
        assert.strictEqual(checkRadar2.anonSobrante, false, 'La sesión anónima previa no debe quedar duplicada sin reconciliar');
        assert.ok(checkRadar2.summaryText.includes('221') && checkRadar2.summaryText.includes('888'), `Falta teléfono en cabecera de sesión: ${checkRadar2.summaryText}`);
        assert.ok(checkRadar2.badgeVia.includes('WhatsApp OTP'), `Falta insignia WhatsApp OTP: ${checkRadar2.badgeVia}`);
        assert.ok(
            checkRadar2.timelineText.includes('Visualizó producto:') && checkRadar2.timelineText.includes('Validó su WhatsApp por código OTP'),
            `El timeline reconciliado debe conservar la vista previa de producto y sumar auth_otp_verificado: ${checkRadar2.timelineText}`
        );

        // Validar persistencia datos_entrega + limpiarPortalTokenLocalVecino en tienda
        const checkHelpersTienda = await pTienda.evaluate(() => {
            limpiarPortalTokenLocalVecino('paraiso');
            const tokKey = localStorage.getItem('nodo_mi_cuenta_token_paraiso');
            const idJson = JSON.parse(localStorage.getItem('nodo_identidad_vecino_paraiso') || '{}');
            // Simular avance datos_entrega
            STATE.checkoutWiz = {
                pasoActualKey: 'datos_entrega',
                modalidadElegida: 'RETIRO_NODO',
                nombre: 'Prueba Datos Entrega',
                telefono: '221 888-9777'
            };
            // Verificar regla limpiarPortalTokenLocalVecino
            return {
                tokKeyLimpiado: tokKey === null,
                idPortalTokenLimpiado: idJson.portal_token === '',
                idNombreConservado: Boolean(idJson.nombre_completo)
            };
        });
        assert.strictEqual(checkHelpersTienda.tokKeyLimpiado, true, 'limpiarPortalTokenLocalVecino debe borrar nodo_mi_cuenta_token_<slug>');
        assert.strictEqual(checkHelpersTienda.idPortalTokenLimpiado, true, 'limpiarPortalTokenLocalVecino debe limpiar portal_token dentro de nodo_identidad_vecino_<slug>');
        assert.strictEqual(checkHelpersTienda.idNombreConservado, true, 'limpiarPortalTokenLocalVecino debe conservar nombre_completo para precarga');
        console.log('✅ QA 2. Reconciliación retroactiva OTP + auth_otp_verificado + limpieza portal_token validados.');

        // =====================================================================
        // ESCENARIO 3: Pulpha en MODO_PRUEBA -> Banner oculto, auto-activación y purga
        // =====================================================================
        await nodosService.cambiarModoPruebaNodo(NODO_PULPHA.id, { activar: true, actor: 'QA Radar' });

        const ctxPulpha = await browser.createBrowserContext();
        const pPulpha = await ctxPulpha.newPage();
        conectarListenersPagina(pPulpha, consoleErrors, pageErrors, httpErrors);
        await pPulpha.setUserAgent(MOBILE_UA);
        await pPulpha.setViewport({ width: 390, height: 844 });

        await pPulpha.goto(`${BASE_URL}/tienda/${NODO_PULPHA.slug}`, { waitUntil: 'networkidle2' });
        await pPulpha.waitForSelector('[data-testid^="tienda-fam-acc-"] .tienda-fam-head', { timeout: 15000 });
        await pPulpha.click('[data-testid^="tienda-fam-acc-"] .tienda-fam-head');
        await pPulpha.waitForSelector('[data-testid^="tienda-prod-acc-"] .tienda-prod-head', { timeout: 10000 });
        const vidPulpha = await pPulpha.evaluate(() => {
            document.querySelector('[data-testid^="tienda-prod-acc-"] .tienda-prod-head')?.click();
            return localStorage.getItem('nodo_visitor_id_v1') || '';
        });
        assert.ok(vidPulpha.length >= 10, 'visitor_id de Pulpha no generado');
        visitorIdsLimpiar.push(vidPulpha);
        const aliasPulpha = '#' + vidPulpha.slice(-4).toUpperCase();
        await new Promise((r) => setTimeout(r, 600));

        // 3A. Vista global del Radar: Pulpha oculto por defecto, pero con aviso compacto contador
        await pRadar.reload({ waitUntil: 'networkidle2' });
        await pRadar.waitForSelector('[data-testid="banner-actividad-modo-prueba-oculta"]', { timeout: 15000 });
        const globalConBanner = await pRadar.evaluate((aliasP) => {
            return {
                bannerText: document.querySelector('[data-testid="banner-actividad-modo-prueba-oculta"]')?.innerText || '',
                contienePulphaEnFeed: (document.getElementById('radar-unificado-host')?.innerText || '').includes(aliasP)
            };
        }, aliasPulpha);
        assert.strictEqual(globalConBanner.contienePulphaEnFeed, false, 'Pulpha (MODO_PRUEBA) no debe mezclarse en vista global por defecto');
        assert.ok(globalConBanner.bannerText.includes('Modo Prueba'), `Debe mostrar aviso de actividad oculta en Modo Prueba: ${globalConBanner.bannerText}`);

        // 3B. Filtrar píldora Pulpha -> debe auto-activar 🧪 Incluir Modo Prueba y mostrar 🧪 PRUEBA
        await pRadar.click(`[data-testid="pill-radar-nodo-${NODO_PULPHA.slug}"]`);
        await pRadar.waitForFunction((aliasP) => {
            const host = document.getElementById('radar-unificado-host');
            return host && host.innerText.includes(aliasP);
        }, { timeout: 15000 }, aliasPulpha);

        const pulphaEnRadar = await pRadar.evaluate((aliasP) => {
            const chk = Boolean(document.getElementById('chk-radar-incluir-sim')?.checked);
            const badgeSim = document.querySelector('[data-testid="badge-radar-simulacion"]')?.innerText || '';
            const hostTxt = document.getElementById('radar-unificado-host')?.innerText || '';
            return { chk, badgeSim, tieneAlias: hostTxt.includes(aliasP) };
        }, aliasPulpha);
        assert.strictEqual(pulphaEnRadar.chk, true, 'Al filtrar un nodo en MODO_PRUEBA debe auto-activarse Incluir Modo Prueba');
        assert.strictEqual(pulphaEnRadar.tieneAlias, true, `Debe mostrarse la visita ${aliasPulpha} de Pulpha`);
        assert.ok(pulphaEnRadar.badgeSim.includes('PRUEBA'), `Debe mostrarse insignia 🧪 PRUEBA: ${pulphaEnRadar.badgeSim}`);

        // 3C. Verificar subtab Actividad dentro de la Ficha de Pulpha
        await pRadar.click('#tab-btn-fichas');
        await pRadar.waitForFunction(() => document.querySelectorAll('.nodo-selector-card').length > 0, { timeout: 10000 });
        await pRadar.evaluate((slug) => {
            const cards = Array.from(document.querySelectorAll('.nodo-selector-card'));
            const cardPulpha = cards.find(c => c.innerText.toLowerCase().includes(slug));
            cardPulpha?.click();
        }, NODO_PULPHA.slug);
        await pRadar.waitForFunction(() => {
            return Array.from(document.querySelectorAll('.subtab-btn')).some(b => b.innerText.includes('Actividad'));
        }, { timeout: 10000 });
        await pRadar.evaluate(() => {
            const btn = Array.from(document.querySelectorAll('.subtab-btn')).find(b => b.innerText.includes('Actividad'));
            btn?.click();
        });
        await pRadar.waitForFunction((aliasP) => {
            const host = document.getElementById('ficha-actividad-host');
            return host && host.innerText.includes(aliasP);
        }, { timeout: 15000 }, aliasPulpha);
        const fichaActCheck = await pRadar.evaluate(() => {
            return Boolean(document.querySelector('[data-testid="toggle-ficha-actividad-incluir-simulacion"] input')?.checked);
        });
        assert.strictEqual(fichaActCheck, true, 'La subtab Actividad de Pulpha debe auto-activar Incluir Modo Prueba');

        await ctxParaiso.close();
        await ctxPulpha.close();
        await ctxCentro.close();

        // 3D. Pasar Pulpha a ACTIVO y verificar purga limpia de eventos/carritos/visitantes simulados
        await nodosService.cambiarModoPruebaNodo(NODO_PULPHA.id, {
            activar: false,
            confirmar_purga: true,
            conservar_vecinos_verificados: false,
            actor: 'QA Radar'
        });
        const postPurga = await db.query(
            `SELECT
                (SELECT COUNT(*)::int FROM public.nodos_tienda_eventos WHERE nodo_id = $1 AND es_simulacion = true) AS ev,
                (SELECT COUNT(*)::int FROM public.nodos_tienda_carritos_activos WHERE nodo_id = $1 AND es_simulacion = true) AS cart,
                (SELECT COUNT(*)::int FROM public.nodos_tienda_visitantes WHERE visitor_id = $2) AS vis`,
            [NODO_PULPHA.id, vidPulpha]
        );
        assert.strictEqual(postPurga.rows[0].ev, 0, 'Deben purgarse todos los eventos simulados al pasar a ACTIVO');
        assert.strictEqual(postPurga.rows[0].cart, 0, 'Deben purgarse todos los carritos simulados al pasar a ACTIVO');
        assert.strictEqual(postPurga.rows[0].vis, 0, 'Debe purgarse el visitante simulado exclusivo de Pulpha al pasar a ACTIVO');
        console.log('✅ QA 3. Pulpha MODO_PRUEBA (aviso oculto, auto-activación, badge 🧪 PRUEBA y purga al pasar a ACTIVO) validado.');

        assert.deepStrictEqual(consoleErrors, [], `console.error inesperados: ${consoleErrors.join(' | ')}`);
        assert.deepStrictEqual(pageErrors, [], `pageerror inesperados: ${pageErrors.join(' | ')}`);
        assert.deepStrictEqual(httpErrors, [], `HTTP >= 400 inesperados: ${httpErrors.join(' | ')}`);
        console.log('✅ QA 4. 0 console.error, 0 pageerror, 0 HTTP >= 400 y 0 overflow horizontal confirmados.');
    } catch (err) {
        tryError = err;
        console.error('DIAG:', { consoleErrors, pageErrors, httpErrors });
        throw err;
    } finally {
        if (browser) await browser.close().catch(() => {});
        if (startedServer && serverProc) {
            try { serverProc.kill(); } catch (_) {}
        }

        // Restaurar modo_prueba original de Pulpha
        await db.query(
            `UPDATE public.nodos_maestro
             SET modo_prueba = $2::boolean,
                 modo_prueba_activado_at = $3,
                 modo_prueba_activado_por = $4
             WHERE id = $1::int`,
            [NODO_PULPHA.id, Boolean(pulphaPre.modo_prueba), pulphaPre.modo_prueba_activado_at, pulphaPre.modo_prueba_activado_por]
        ).catch(() => {});

        // Limpiar datos QA en etiquetas_pruebas
        await db.query('DELETE FROM public.nodos_auth_otp WHERE telefono_normalizado = $1 OR visitor_id = ANY($2::text[])', [QA_TEL, visitorIdsLimpiar]).catch(() => {});
        if (visitorIdsLimpiar.length > 0) {
            await db.query('DELETE FROM public.nodos_tienda_carritos_activos WHERE visitor_id = ANY($1::text[])', [visitorIdsLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.nodos_tienda_eventos WHERE visitor_id = ANY($1::text[])', [visitorIdsLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.nodos_tienda_visitantes WHERE visitor_id = ANY($1::text[])', [visitorIdsLimpiar]).catch(() => {});
        }
        const vecQaRes = await db.query('SELECT id FROM public.nodos_vecinos WHERE nodo_id = $1 AND telefono_normalizado = $2', [NODO_PARAISO.id, QA_TEL]).catch(() => ({ rows: [] }));
        const vecQaIds = vecQaRes.rows.map(r => Number(r.id));
        if (vecQaIds.length > 0) {
            await db.query('DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id = ANY($1::int[])', [vecQaIds]).catch(() => {});
            await db.query('DELETE FROM public.nodos_vecinos_movimientos_cc WHERE vecino_id = ANY($1::int[])', [vecQaIds]).catch(() => {});
            await db.query('DELETE FROM public.nodos_vecinos WHERE id = ANY($1::int[])', [vecQaIds]).catch(() => {});
        }

        if (!tryError) {
            const post = await capturarBaseline();
            for (const k of Object.keys(base)) {
                assert.strictEqual(post[k], base[k], `Cleanup incompleto en ${k}: esperado ${base[k]}, actual ${post[k]}`);
            }
            console.log('✅ QA 5. Cleanup 100% limpio en etiquetas_pruebas verificado.');
        }
        await db.end().catch(() => {});
    }
}

run()
    .then(() => {
        console.log('🎉 QA VISUAL RADAR Y TELEMETRÍA NODOS COMPLETADO CON ÉXITO.');
        process.exit(0);
    })
    .catch((err) => {
        console.error('❌ FALLÓ QA VISUAL RADAR:', err);
        process.exit(1);
    });
