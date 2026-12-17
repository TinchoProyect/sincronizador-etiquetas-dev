'use strict';

/**
 * Verificación Automatizada + Headless en Laboratorio (`etiquetas_pruebas`):
 *  1. Gateway v3 (`http-proxy-middleware@3.0.5`) sirve `/gw/3002/pages/produccion.html`,
 *     `/gw/3002/js/produccion.js?v=9.0_reparto_nodos` y `/gw/3002/js/verificacion-continua.js?v=1.11_manos_libres_nodos`
 *     con headers `Cache-Control: no-store, no-cache...` reales, sin ETag y sin `(0)` en `.contador-secuencia`.
 *  2. Auto-saneamiento de `/api/system/auth/sync-cookie`:
 *     - Token vencido + cookie `lamda_cloud_jwt` válida -> HTTP 200 `{ ok: true, already_authenticated: true, clear_stale_local_token: true }`.
 *     - Token vencido sin cookie -> HTTP 401.
 *     - Token válido -> HTTP 200 + `Set-Cookie`.
 *     - En Chromium Headless sobre `http://127.0.0.1:3005/gw/3002/pages/produccion.html` con token vencido en
 *       `localStorage` + cookie válida: 0 console.error, 0 HTTP >= 400 en `:3005` y `localStorage.token === null`.
 *  3. Opción B (`Retira_Deposito` + Hito 3 + `en_hoja_ruta = true`):
 *     - Clasifica en `🛵 En Reparto de Nodos` (contador limpio sin paréntesis `baseline + 1`),
 *       fuera de `✅ Pedido Listo`, fuera de `🏪 Retira por Depósito` y fuera del Pool Logístico.
 *     - Al marcar `ENTREGADO`, consolida stock + CC 1 sola vez, cierra `presupuestos.secuencia = 'Entregado'`
 *       y devuelve el contador en pantalla a `baseline`.
 *  4. `alinearPresupuestoNB1007RetiraDepositoProduccion.js --dry-run` corre sin errores.
 */

require('dotenv').config();
const assert = require('assert');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const jwt = require('jsonwebtoken');
const puppeteer = require(path.resolve(__dirname, '../src/facturacion/node_modules/puppeteer-core'));

const db = require('../src/produccion/config/database');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const presupuestosModel = require('../src/logistica/models/presupuestosModel');
const { COOKIE_NAME, JWT_SECRET } = require('../src/shared/lamdaCloudAuthGuard');

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PROD_PORT = 3002;
const LOG_PORT = 3005;
const PROD_URL = `http://127.0.0.1:${PROD_PORT}`;
const LOG_URL = `http://127.0.0.1:${LOG_PORT}`;

function isPortListening(port) {
    return new Promise((resolve) => {
        const s = net.createConnection({ host: '127.0.0.1', port });
        s.once('connect', () => { s.destroy(); resolve(true); });
        s.once('error', () => { s.destroy(); resolve(false); });
    });
}

async function esperarServidor(url, maxMs = 60000) {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
        try {
            const r = await fetch(url);
            if (r.status > 0) return true;
        } catch (_) {}
        await new Promise(r => setTimeout(r, 400));
    }
    throw new Error(`Servidor no respondió a tiempo en ${url}`);
}

async function run() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    if (dbName !== 'etiquetas_pruebas') {
        throw new Error(`Abortado: debe ejecutarse EXCLUSIVAMENTE sobre etiquetas_pruebas (actual: ${dbName}).`);
    }

    const creados = { pedidosIds: [], presupuestosIds: [], canastosIds: [], vecinosIds: [] };
    let prodProc = null;
    let logProc = null;
    let startedProd = false;
    let startedLog = false;
    let browser = null;

    try {
        if (!(await isPortListening(PROD_PORT))) {
            let tail = '';
            prodProc = spawn(process.execPath, ['src/produccion/app.js'], {
                cwd: path.resolve(__dirname, '..'),
                env: { ...process.env, LAMDA_MODO_LABORATORIO: 'true', PRODUCCION_PORT: String(PROD_PORT), NODOS_PUBLIC_BASE_URL: LOG_URL },
                stdio: ['ignore', 'pipe', 'pipe']
            });
            prodProc.stdout.on('data', d => { tail = (tail + d.toString()).slice(-2000); });
            prodProc.stderr.on('data', d => { tail = (tail + d.toString()).slice(-2000); });
            startedProd = true;
            try {
                await esperarServidor(`${PROD_URL}/api/produccion/pedidos-por-cliente`, 60000);
            } catch (e) {
                throw new Error(`PRODUCCION no inició: ${e.message}\n${tail}`);
            }
        }

        if (!(await isPortListening(LOG_PORT))) {
            let tail = '';
            logProc = spawn(process.execPath, ['src/logistica/app.js'], {
                cwd: path.resolve(__dirname, '..'),
                env: { ...process.env, LAMDA_MODO_LABORATORIO: 'true', LOGISTICA_PORT: String(LOG_PORT), PRODUCCION_PROXY_TARGET: PROD_URL },
                stdio: ['ignore', 'pipe', 'pipe']
            });
            logProc.stdout.on('data', d => { tail = (tail + d.toString()).slice(-2000); });
            logProc.stderr.on('data', d => { tail = (tail + d.toString()).slice(-2000); });
            startedLog = true;
            try {
                await esperarServidor(`${LOG_URL}/health`, 60000);
            } catch (e) {
                throw new Error(`LOGISTICA no inició: ${e.message}\n${tail}`);
            }
        }

        const validTok = jwt.sign({ id: 2, usuario: 'Tincho', rol_id: 1, origen: 'test-e2e' }, JWT_SECRET, { expiresIn: '1h' });
        const expiredTok = jwt.sign({ id: 2, usuario: 'Tincho', rol_id: 1, origen: 'test-e2e' }, JWT_SECRET, { expiresIn: '-10s' });
        const cookieHdr = `${COOKIE_NAME}=${encodeURIComponent(validTok)}`;

        // =====================================================================
        // CASO 1: Proxy v3 Cache-Control: no-store y placeholders sin paréntesis
        // =====================================================================
        console.log('--- CASO 1: Gateway v3 no-store + versionado ?v= + placeholders 0 ---');
        const rHtml = await fetch(`${LOG_URL}/gw/3002/pages/produccion.html`, { headers: { Cookie: cookieHdr } });
        assert.strictEqual(rHtml.status, 200);
        const ccHtml = String(rHtml.headers.get('cache-control') || '').toLowerCase();
        assert.ok(ccHtml.includes('no-store') && ccHtml.includes('no-cache'), `Cache-Control inválido en HTML: ${ccHtml}`);
        assert.strictEqual(rHtml.headers.get('etag'), null, 'HTML proxied no debe exponer ETag');
        const htmlBody = await rHtml.text();
        assert.ok(htmlBody.includes('/js/produccion.js?v=9.0_reparto_nodos'), 'Debe referenciar produccion.js?v=9.0_reparto_nodos');
        assert.ok(htmlBody.includes('/js/verificacion-continua.js?v=1.11_manos_libres_nodos'), 'Debe referenciar verificacion-continua.js?v=1.11_manos_libres_nodos');
        assert.ok(htmlBody.includes('/lamda-cloud-runtime.js?v=20261217_sync_cookie_v2'), 'Debe referenciar lamda-cloud-runtime.js?v=20261217_sync_cookie_v2');
        assert.ok(!/class="contador-secuencia">\s*\(0\)\s*<\/span>/i.test(htmlBody), 'No debe quedar ningún placeholder (0) con paréntesis');

        for (const assetPath of [
            '/gw/3002/js/produccion.js?v=9.0_reparto_nodos',
            '/gw/3002/js/verificacion-continua.js?v=1.11_manos_libres_nodos'
        ]) {
            const rJs = await fetch(`${LOG_URL}${assetPath}`, { headers: { Cookie: cookieHdr } });
            assert.strictEqual(rJs.status, 200, `${assetPath} debe responder 200`);
            const ccJs = String(rJs.headers.get('cache-control') || '').toLowerCase();
            assert.ok(ccJs.includes('no-store') && ccJs.includes('no-cache'), `Cache-Control inválido en ${assetPath}: ${ccJs}`);
            assert.strictEqual(rJs.headers.get('etag'), null, `${assetPath} no debe exponer ETag`);
        }
        console.log('✅ Caso 1 OK.');

        // =====================================================================
        // CASO 2: API + Browser /api/system/auth/sync-cookie
        // =====================================================================
        console.log('--- CASO 2: /api/system/auth/sync-cookie sin 401 con cookie vigente ---');
        const rSyncStale = await fetch(`${LOG_URL}/api/system/auth/sync-cookie`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${expiredTok}`, Cookie: cookieHdr },
            body: JSON.stringify({ token: expiredTok })
        });
        assert.strictEqual(rSyncStale.status, 200, 'Token vencido + cookie válida debe responder 200');
        const jSyncStale = await rSyncStale.json();
        assert.strictEqual(jSyncStale.ok, true);
        assert.strictEqual(jSyncStale.already_authenticated, true);
        assert.strictEqual(jSyncStale.clear_stale_local_token, true);

        const rSyncInvalid = await fetch(`${LOG_URL}/api/system/auth/sync-cookie`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${expiredTok}` },
            body: JSON.stringify({ token: expiredTok })
        });
        assert.strictEqual(rSyncInvalid.status, 401, 'Token vencido sin cookie válida debe responder 401');

        const rSyncValid = await fetch(`${LOG_URL}/api/system/auth/sync-cookie`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${validTok}` },
            body: JSON.stringify({ token: validTok })
        });
        assert.strictEqual(rSyncValid.status, 200);
        const jSyncValid = await rSyncValid.json();
        assert.strictEqual(jSyncValid.ok, true);
        assert.ok(!jSyncValid.clear_stale_local_token);
        assert.ok(String(rSyncValid.headers.get('set-cookie') || '').includes(`${COOKIE_NAME}=`), 'Token válido debe emitir Set-Cookie');

        browser = await puppeteer.launch({
            executablePath: CHROME_PATH,
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
        });
        const ctx = await browser.createBrowserContext();
        const page = await ctx.newPage();
        await page.setViewport({ width: 1280, height: 800 });

        const consoleErrors = [];
        const pageErrors = [];
        const httpErrorsGw = [];
        const es404RecetaPreexistente = (url) =>
            String(url || '').includes('/api/produccion/receta-detalle') ||
            String(url || '').includes('/api/produccion/receta-sugerencia');

        const esRuidoReloadPack = (txt, loc) =>
            String(loc || '').includes('produccion-resumen-expandible.js') &&
            String(txt || '').includes('Error al obtener pack mapping') &&
            String(txt || '').includes('Failed to fetch');

        page.on('console', (msg) => {
            if (msg.type() === 'error') {
                const loc = msg.location()?.url || '';
                const txt = msg.text() || '';
                if (es404RecetaPreexistente(loc) && txt.includes('404')) return;
                if (esRuidoReloadPack(txt, loc)) return;
                if (!loc || loc.startsWith(LOG_URL)) {
                    consoleErrors.push(`${txt} (${loc})`);
                }
            }
        });
        page.on('pageerror', (err) => pageErrors.push(err.message));
        page.on('response', (res) => {
            const u = res.url();
            if (u.startsWith(LOG_URL) && res.status() >= 400 && !u.includes('favicon.ico')) {
                if (res.status() === 404 && es404RecetaPreexistente(u)) return;
                httpErrorsGw.push(`${res.status()} ${u}`);
            }
        });

        await page.setCookie({
            name: COOKIE_NAME,
            value: encodeURIComponent(validTok),
            url: LOG_URL,
            httpOnly: true,
            sameSite: 'Lax'
        });
        // En Modo Laboratorio `/lamda-cloud-runtime.js` antepone un preamble que siembra un JWT vigente en `localStorage.token`.
        // Por eso verificamos: (a) carga limpia de `/gw/3002/pages/produccion.html` con 0 errores y 0 HTTP >= 400, y
        // (b) ejecución en el navegador de `CLIENT_RUNTIME_SCRIPT` real (sin preamble Lab, como en Producción) con token vencido + cookie válida.
        await page.goto(`${LOG_URL}/health`, { waitUntil: 'domcontentloaded' });
        const runtimeFullJs = await (await fetch(`${LOG_URL}/lamda-cloud-runtime.js`, { headers: { Cookie: cookieHdr } })).text();
        const markerClient = '// 4B. Sincronizar token localStorage -> Cookie HttpOnly';
        const idx4b = runtimeFullJs.indexOf(markerClient);
        assert.ok(idx4b > 0, 'El runtime servido debe contener bloque 4B syncAuthCookieIfPresent');
        const idx5 = runtimeFullJs.indexOf('// 5. Franja de MODO LABORATORIO', idx4b);
        assert.ok(idx5 > idx4b, 'El runtime servido debe delimitar el cierre de 4B');
        const snippet4b = `(function(){ var originalFetch = window.fetch ? window.fetch.bind(window) : null;\n${runtimeFullJs.slice(idx4b, idx5)}\n})();`;

        await page.evaluate((t, code) => {
            localStorage.setItem('token', t);
            sessionStorage.removeItem('__lamda_cookie_synced__');
            // Ejecutar el bloque exacto 4B servido por /lamda-cloud-runtime.js
            (0, eval)(code);
        }, expiredTok, snippet4b);
        await page.waitForFunction(() => localStorage.getItem('token') === null, { timeout: 10000 });

        await page.goto(`${LOG_URL}/gw/3002/pages/produccion.html`, { waitUntil: 'networkidle2' });
        await page.waitForSelector('#contador-en-reparto-nodo', { timeout: 15000 });

        assert.deepStrictEqual(consoleErrors, [], `console.error inesperados: ${consoleErrors.join(' | ')}`);
        assert.deepStrictEqual(pageErrors, [], `pageerror inesperados: ${pageErrors.join(' | ')}`);
        assert.deepStrictEqual(httpErrorsGw, [], `HTTP >= 400 inesperados en :3005: ${httpErrorsGw.join(' | ')}`);

        const baseContadores = await page.evaluate(() => ({
            listo: Number(document.getElementById('contador-listo')?.textContent?.trim() || 0),
            retira: Number(document.getElementById('contador-retira')?.textContent?.trim() || 0),
            reparto: Number(document.getElementById('contador-en-reparto-nodo')?.textContent?.trim() || 0),
            badgesConParentesis: Array.from(document.querySelectorAll('.contador-secuencia'))
                .map(el => el.textContent.trim())
                .filter(txt => txt.includes('(') || txt.includes(')'))
        }));
        assert.deepStrictEqual(baseContadores.badgesConParentesis, [], `No deben quedar badges con paréntesis: ${JSON.stringify(baseContadores.badgesConParentesis)}`);
        console.log('✅ Caso 2 OK (0 errores consola, token vencido purgado, contadores limpios):', baseContadores);

        // =====================================================================
        // CASO 3: Opción B — Retira_Deposito + Hito 3 + en_hoja_ruta = true
        // =====================================================================
        console.log('--- CASO 3: Opción B (Retira_Deposito + Hito 3 + en_hoja_ruta=true -> En Reparto de Nodos) ---');
        const ofertaRes = await db.query(
            `SELECT nog.id AS oferta_id, nac.sku_nodo
             FROM public.nodos_ofertas_gestor nog
             JOIN public.nodos_articulos_catalogo nac ON nac.id = nog.articulo_catalogo_id
             WHERE nog.nodo_id = 1 AND nog.publicado_tienda = true
             ORDER BY nog.id ASC LIMIT 1`
        );
        assert.strictEqual(ofertaRes.rows.length, 1, 'Paraíso debe tener al menos 1 oferta publicada');
        const ofertaTest = ofertaRes.rows[0];
        const stockAntes = Number((await db.query('SELECT stock_consolidado FROM public.stock_real_consolidado WHERE articulo_numero = $1', [ofertaTest.sku_nodo])).rows[0].stock_consolidado);

        const tokVec = `qa_optb_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
        const vecIns = await db.query(
            `INSERT INTO public.nodos_vecinos (
               nodo_id, nombre_completo, telefono_whatsapp, telefono_normalizado,
               portal_token, portal_token_emitido_at, ultimo_acceso_at,
               telefono_verificado_at, pendiente_verificacion_otp, auth_provider, activo
             ) VALUES (1, 'Diego Prueba Reparto', '2218881122', '2218881122', $1, NOW(), NOW(), NOW(), false, 'TEST_E2E', true)
             RETURNING id, portal_token, nombre_completo, telefono_normalizado`,
            [tokVec]
        );
        const vec = vecIns.rows[0];
        creados.vecinosIds.push(Number(vec.id));

        const pedCre = await nodosService.crearPedidoVecinoTienda('paraiso', {
            vecino_nombre: vec.nombre_completo,
            vecino_telefono: vec.telefono_normalizado,
            portal_token: vec.portal_token,
            modalidad_entrega: 'ENVIO_BARRIAL',
            medio_pago: 'TRANSFERENCIA',
            domicilio_calle: 'Diagonal 74',
            domicilio_altura: '2540',
            latitud: -34.9347362,
            longitud: -57.9536103,
            gps_origen: 'SANEAMIENTO_DIRECCION_REAL',
            usar_saldo_favor: false,
            items: [{ oferta_id: ofertaTest.oferta_id, cantidad: 1 }]
        });
        const ped = pedCre.pedido;
        creados.pedidosIds.push(Number(ped.id));
        if (ped.lote_canasto_id) creados.canastosIds.push(Number(ped.lote_canasto_id));

        await nodosService.conciliarPagoPedidoVecino(ped.id, {
            medio_pago: 'TRANSFERENCIA',
            comprobante_referencia: `QA-OPTB-${ped.id}`,
            origen_disparo: 'TEST_E2E_LAB',
            omitir_whatsapp_automatico: true
        });
        await nodosService.sincronizarNodosConCircuitoOperativoLamda(null, { pedidoId: ped.id });
        const pedSync = (await db.query('SELECT * FROM public.nodos_pedidos_vecinos WHERE id = $1', [ped.id])).rows[0];
        assert.ok(pedSync.presupuesto_id_local, 'Debe tener presupuesto_id_local');
        creados.presupuestosIds.push(Number(pedSync.presupuesto_id_local));
        if (pedSync.lote_canasto_id && !creados.canastosIds.includes(Number(pedSync.lote_canasto_id))) {
            creados.canastosIds.push(Number(pedSync.lote_canasto_id));
        }

        // Dejar estado exacto de NB-1007 alineado a Retira_Deposito + Hito 3 + en_hoja_ruta = true (sin descontar stock ni CC todavía)
        await db.query(
            `UPDATE public.presupuestos
             SET secuencia = 'Retira_Deposito', estado = 'Retira por Deposito', estado_logistico = 'PENDIENTE'
             WHERE id = $1`,
            [pedSync.presupuesto_id_local]
        );
        await db.query(
            `UPDATE public.nodos_pedidos_vecinos
             SET hito_tracking_actual = 3,
                 estado_operativo = 'ARMADO_EN_CANASTO',
                 en_hoja_ruta = true,
                 incluido_reparto_manual = true,
                 stock_descontado_deposito = false,
                 secuencia_operativa_lamda = 'Retira_Deposito'
             WHERE id = $1`,
            [ped.id]
        );

        // Confirmar exclusión del Pool de Logística
        const poolLog = await presupuestosModel.obtenerPresupuestosDisponibles(db);
        assert.strictEqual(poolLog.some(x => Number(x.id) === Number(pedSync.presupuesto_id_local)), false, 'No debe aparecer en Pool Logística');

        // Verificar en Headless Chrome sobre /gw/3002/pages/produccion.html
        await page.reload({ waitUntil: 'networkidle2' });
        await page.waitForFunction(
            (espRep) => Number(document.getElementById('contador-en-reparto-nodo')?.textContent?.trim() || -1) === espRep,
            { timeout: 15000 },
            baseContadores.reparto + 1
        );
        const domDuranteRuta = await page.evaluate((cod) => {
            const cListo = Number(document.getElementById('contador-listo')?.textContent?.trim() || -1);
            const cRetira = Number(document.getElementById('contador-retira')?.textContent?.trim() || -1);
            const cReparto = Number(document.getElementById('contador-en-reparto-nodo')?.textContent?.trim() || -1);
            const txtReparto = document.getElementById('pedidos-en-reparto-nodo')?.innerText || '';
            const txtListo = document.getElementById('pedidos-listo')?.innerText || '';
            const txtRetira = document.getElementById('pedidos-retira')?.innerText || '';
            const badgesPar = Array.from(document.querySelectorAll('.contador-secuencia'))
                .map(el => el.textContent.trim())
                .filter(t => t.includes('(') || t.includes(')'));
            return { cListo, cRetira, cReparto, badgesPar, enReparto: txtReparto.includes(cod), enListo: txtListo.includes(cod), enRetira: txtRetira.includes(cod), txtReparto };
        }, pedSync.codigo_pedido);

        assert.strictEqual(domDuranteRuta.cListo, baseContadores.listo, 'Pedido Listo no debe aumentar');
        assert.strictEqual(domDuranteRuta.cRetira, baseContadores.retira, 'Retira por Depósito no debe aumentar');
        assert.strictEqual(domDuranteRuta.cReparto, baseContadores.reparto + 1, 'En Reparto de Nodos debe sumar +1 limpio');
        assert.deepStrictEqual(domDuranteRuta.badgesPar, [], 'Ningún badge debe tener paréntesis');
        assert.strictEqual(domDuranteRuta.enReparto, true, `#${pedSync.codigo_pedido} debe figurar en pedidos-en-reparto-nodo`);
        assert.strictEqual(domDuranteRuta.enListo, false, 'No debe aparecer en pedidos-listo');
        assert.strictEqual(domDuranteRuta.enRetira, false, 'No debe aparecer en pedidos-retira');
        assert.ok(domDuranteRuta.txtReparto.includes('En hoja de ruta (pendiente confirmar)'), `Badge vivo esperado en En Reparto: ${domDuranteRuta.txtReparto}`);

        // Verificar que aún NO descontó stock antes de que Matías confirme entrega
        const stockAntesEntrega = Number((await db.query('SELECT stock_consolidado FROM public.stock_real_consolidado WHERE articulo_numero = $1', [ofertaTest.sku_nodo])).rows[0].stock_consolidado);
        assert.strictEqual(stockAntesEntrega, stockAntes, 'En Hito 3 antes de confirmar entrega NO debe descontar stock todavía');

        // Confirmar "Ya lo entregué" -> consolida retiro 1 sola vez (stock + CC) y cierra Entregado
        const resEnt = await nodosService.actualizarEstadoEntregaVecinoPorGestor(1, ped.id, {
            accion: 'ENTREGADO',
            actor: 'Matías QA'
        });
        assert.strictEqual(resEnt.pedido?.estado_operativo, 'ENTREGADO_VECINO');
        assert.strictEqual(Number(resEnt.pedido?.hito_tracking_actual), 6);
        const stockPostEntrega = Number((await db.query('SELECT stock_consolidado FROM public.stock_real_consolidado WHERE articulo_numero = $1', [ofertaTest.sku_nodo])).rows[0].stock_consolidado);
        assert.strictEqual(stockPostEntrega, stockAntes - 1, 'Al confirmar entrega debe descontar stock exactamente 1 vez');
        const ccDebCnt = await db.query('SELECT COUNT(*)::int AS cnt FROM public.nodos_movimientos_cta_cte WHERE lote_canasto_id = $1 AND tipo_movimiento = $2', [pedSync.lote_canasto_id, 'DEBITO_RETIRO_LOTE']);
        assert.strictEqual(ccDebCnt.rows[0].cnt, 1, 'Debe registrar exactamente 1 DEBITO_RETIRO_LOTE en CC');
        const prPostEnt = (await db.query('SELECT secuencia, estado, estado_logistico FROM public.presupuestos WHERE id = $1', [pedSync.presupuesto_id_local])).rows[0];
        assert.strictEqual(prPostEnt.secuencia, 'Entregado');
        assert.strictEqual(prPostEnt.estado_logistico, 'ENTREGADO');

        // Recargar pantalla y confirmar vuelta al baseline
        await page.reload({ waitUntil: 'networkidle2' });
        await page.waitForFunction(
            (espRep) => Number(document.getElementById('contador-en-reparto-nodo')?.textContent?.trim() || -1) === espRep,
            { timeout: 15000 },
            baseContadores.reparto
        );
        assert.deepStrictEqual(consoleErrors, [], `console.error post-reload: ${consoleErrors.join(' | ')}`);
        assert.deepStrictEqual(pageErrors, [], `pageerror post-reload: ${pageErrors.join(' | ')}`);
        assert.deepStrictEqual(httpErrorsGw, [], `HTTP >= 400 post-reload: ${httpErrorsGw.join(' | ')}`);
        await ctx.close();
        console.log('✅ Caso 3 OK (Opción B en pantalla -> cierre Entrega 1 sola vez -> contador en baseline).');

        // =====================================================================
        // CASO 4: Dry-run del script alinearPresupuestoNB1007RetiraDepositoProduccion.js
        // =====================================================================
        console.log('--- CASO 4: Dry-run alinearPresupuestoNB1007RetiraDepositoProduccion.js ---');
        const { run: runAlignDry } = require('./alinearPresupuestoNB1007RetiraDepositoProduccion');
        // Ejecutar en subproceso para no cerrar nuestro pool compartido db
        const { execFileSync } = require('child_process');
        const dryOut = execFileSync(process.execPath, ['scripts/alinearPresupuestoNB1007RetiraDepositoProduccion.js', '--dry-run'], {
            cwd: path.resolve(__dirname, '..'),
            encoding: 'utf8'
        });
        assert.ok(dryOut.includes('Alineación presupuesto espejo 8234969 (NB-1007) — Modo: DRY-RUN'), `Salida inesperada dry-run: ${dryOut}`);
        assert.ok(typeof runAlignDry === 'function');
        console.log('✅ Caso 4 OK.');
    } finally {
        if (browser) await browser.close().catch(() => {});
        if (startedProd && prodProc) {
            try { prodProc.kill(); } catch (_) {}
        }
        if (startedLog && logProc) {
            try { logProc.kill(); } catch (_) {}
        }

        // Cleanup completo de etiquetas_pruebas
        try {
            const codigosPedidosLimpiar = new Set();
            if (creados.pedidosIds.length > 0) {
                for (const pid of creados.pedidosIds) {
                    const pRow = (await db.query('SELECT codigo_pedido, presupuesto_id_local, lote_canasto_id FROM public.nodos_pedidos_vecinos WHERE id = $1', [pid]).catch(() => ({ rows: [] }))).rows[0];
                    if (pRow?.codigo_pedido) codigosPedidosLimpiar.add(String(pRow.codigo_pedido).trim());
                    if (pRow?.presupuesto_id_local && !creados.presupuestosIds.includes(Number(pRow.presupuesto_id_local))) {
                        creados.presupuestosIds.push(Number(pRow.presupuesto_id_local));
                    }
                    if (pRow?.lote_canasto_id && !creados.canastosIds.includes(Number(pRow.lote_canasto_id))) {
                        creados.canastosIds.push(Number(pRow.lote_canasto_id));
                    }
                }
                await db.query('DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = ANY($1::int[])', [creados.pedidosIds]).catch(() => {});
                await db.query('DELETE FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id = ANY($1::int[])', [creados.pedidosIds]).catch(() => {});
                await db.query('DELETE FROM public.nodos_movimientos_cta_cte WHERE pedido_vecino_id = ANY($1::int[])', [creados.pedidosIds]).catch(() => {});
                await db.query('DELETE FROM public.nodos_pedidos_items WHERE pedido_id = ANY($1::int[])', [creados.pedidosIds]).catch(() => {});
                await db.query('DELETE FROM public.nodos_pagos_avisos WHERE pedido_id = ANY($1::int[])', [creados.pedidosIds]).catch(() => {});
                await db.query('DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = ANY($1::int[])', [creados.pedidosIds]).catch(() => {});
                await db.query('DELETE FROM public.nodos_visitantes_sesiones WHERE pedido_id = ANY($1::int[])', [creados.pedidosIds]).catch(() => {});
                await db.query('DELETE FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])', [creados.pedidosIds]).catch(() => {});
            }
            if (creados.presupuestosIds.length > 0) {
                const extRes = await db.query('SELECT id, id_presupuesto_ext FROM public.presupuestos WHERE id = ANY($1::int[])', [creados.presupuestosIds]).catch(() => ({ rows: [] }));
                const extCodigos = extRes.rows.map(r => r.id_presupuesto_ext).filter(Boolean);
                for (const c of extCodigos) codigosPedidosLimpiar.add(String(c).trim());
                await db.query('DELETE FROM public.entregas_eventos WHERE id_presupuesto = ANY($1::int[])', [creados.presupuestosIds]).catch(() => {});
                await db.query('DELETE FROM public.presupuestos_snapshots WHERE id_presupuesto = ANY($1::int[])', [creados.presupuestosIds]).catch(() => {});
                await db.query('DELETE FROM public.presupuestos_detalles WHERE id_presupuesto_local = ANY($1::int[])', [creados.presupuestosIds]).catch(() => {});
                if (extCodigos.length > 0) {
                    await db.query('DELETE FROM public.presupuestos_detalles WHERE id_presupuesto = ANY($1::text[])', [extCodigos]).catch(() => {});
                }
                await db.query('DELETE FROM public.zebra_print_queue WHERE presupuesto_id = ANY($1::int[])', [creados.presupuestosIds]).catch(() => {});
                await db.query('DELETE FROM public.presupuestos WHERE id = ANY($1::int[])', [creados.presupuestosIds]).catch(() => {});
            }
            const refsSvm = Array.from(codigosPedidosLimpiar);
            if (refsSvm.length > 0) {
                const svmDel = await db.query(
                    `DELETE FROM public.stock_ventas_movimientos
                     WHERE referencia_pedido_codigo = ANY($1::text[])
                     RETURNING articulo_numero, COALESCE(cantidad, 0)::numeric AS cant`,
                    [refsSvm]
                ).catch(() => ({ rows: [] }));
                for (const sm of svmDel.rows) {
                    await db.query(
                        `UPDATE public.stock_real_consolidado
                         SET stock_movimientos = COALESCE(stock_movimientos, 0) + ($1::numeric),
                             stock_consolidado = COALESCE(stock_lomasoft, 0) + (COALESCE(stock_movimientos, 0) + ($1::numeric)) + COALESCE(stock_ajustes, 0),
                             ultima_actualizacion = NOW()
                         WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))`,
                        [Number(sm.cant || 0), sm.articulo_numero]
                    ).catch(() => {});
                }
            }
            if (creados.canastosIds.length > 0) {
                for (const cid of creados.canastosIds) {
                    const cntC = await db.query('SELECT COUNT(*)::int AS c FROM public.nodos_pedidos_vecinos WHERE lote_canasto_id = $1', [cid]).catch(() => ({ rows: [{ c: 1 }] }));
                    if (cntC.rows[0].c === 0) {
                        const fcMovs = await db.query(
                            `DELETE FROM public.factura_cuenta_corriente_movimientos
                             WHERE tipo_comprobante = 'CANASTO_NODO'
                               AND COALESCE(metadatos->>'canasto_id', '') = $1
                             RETURNING cuenta_corriente_id, monto`,
                            [String(cid)]
                        ).catch(() => ({ rows: [] }));
                        for (const fm of fcMovs.rows) {
                            await db.query(
                                'UPDATE public.factura_cuentas_corrientes SET saldo_actual = COALESCE(saldo_actual, 0) - $1 WHERE id = $2',
                                [Number(fm.monto || 0), fm.cuenta_corriente_id]
                            ).catch(() => {});
                        }
                        await db.query('DELETE FROM public.nodos_movimientos_cta_cte WHERE lote_canasto_id = $1', [cid]).catch(() => {});
                        await db.query('DELETE FROM public.nodos_lotes_estacion WHERE id = $1', [cid]).catch(() => {});
                    }
                }
            }
            if (creados.vecinosIds.length > 0) {
                for (const vid of creados.vecinosIds) {
                    const cntV = await db.query('SELECT COUNT(*)::int AS c FROM public.nodos_pedidos_vecinos WHERE vecino_id = $1', [vid]).catch(() => ({ rows: [{ c: 1 }] }));
                    if (cntV.rows[0].c === 0) {
                        await db.query('DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id = $1', [vid]).catch(() => {});
                        await db.query('DELETE FROM public.nodos_visitantes_sesiones WHERE vecino_id = $1', [vid]).catch(() => {});
                        await db.query('DELETE FROM public.nodos_vecinos WHERE id = $1', [vid]).catch(() => {});
                    }
                }
            }
            console.log('🧹 Cleanup E2E finalizado.');
        } catch (cleanErr) {
            console.warn('⚠️ Aviso durante cleanup E2E:', cleanErr.message);
        }
        await db.end().catch(() => {});
    }
}

run()
    .then(() => {
        console.log('🎉 TODOS LOS CASOS E2E (PROXY v3 NO-STORE, SYNC-COOKIE Y OPCIÓN B) PASARON 100%.');
        process.exit(0);
    })
    .catch((err) => {
        console.error('❌ FALLO E2E:', err);
        process.exit(1);
    });
