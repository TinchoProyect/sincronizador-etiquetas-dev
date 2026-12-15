'use strict';

/**
 * Suite E2E Completa — Laboratorio (`desarrollo` / `etiquetas_pruebas`)
 * ---------------------------------------------------------------------
 * Verifica punta a punta:
 *  1) PWA Acceso Directo Marca Blanca por Nodo (Paraíso + Manso):
 *     - Hash ?v= idéntico entre SSR <link rel="manifest"> y manifest JSON / icons.
 *     - Doble visibilidad (portada + bloque principal ☰) sin lenguaje de descarga/instalación.
 *     - Descarte "Ahora no" en localStorage por 7 días aislado por slug.
 *     - Cero falso positivo cross-nodo en getInstalledRelatedApps().
 *     - Estado standalone / ya creado: portada oculta + estado discreto al final de ☰.
 *     - Guías visuales de 2 pasos (iOS Safari, iOS Chrome, iOS WebView, Android WebView).
 *  2) Cobertura Barrial Paraíso (Adentro vs Afuera del recuadro real):
 *     - /mi-libreta: ambito BARRIAL en nodos barriales, guarda afuera con badge rojo, legacy sin pin con badge ámbar.
 *     - Editor "Mis direcciones y horarios": polígono dibujado en mapa + alerta roja en vivo afuera + centrado en zona.
 *     - Checkout barrial: unificación libreta->checkout, bloqueo "Continuar" + motivo claro + sin botón retiro cuando permitir_retiro_nodo=false.
 *     - Paso mapa: badge y chip en rojo si cae afuera, habilitación al reubicar dentro.
 *     - Backend vinculante 422 FUERA_DE_ZONA_BARRIAL en POST /pedido y PUT /pedidos/:ref/entrega (y 422 COORDENADAS_ENTREGA_OBLIGATORIAS si sin pin).
 *     - Modal "Cambiar dirección u horario" en UI bloquea selección de dirección fuera de zona.
 */

const assert = require('assert');
const crypto = require('crypto');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

try {
    require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
} catch (_) {}

const dbNameActual = String(process.env.DB_NAME || '').trim().toLowerCase();
const modoLabActual = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
if (dbNameActual !== 'etiquetas_pruebas' || modoLabActual !== 'true') {
    console.error('❌ [TEST-PWA-COBERTURA] Bloqueado por seguridad: requiere LAMDA_MODO_LABORATORIO="true" y DB_NAME="etiquetas_pruebas".');
    process.exit(1);
}

const db = require('../src/produccion/config/database');
const puppeteer = require('puppeteer');

const TEL_TEST = '2218889955';
const NOMBRE_TEST = 'Vecino Prueba Cobertura';
const PIN_DENTRO_1 = { lat: -35.0010, lng: -58.0070 };
const PIN_DENTRO_2 = { lat: -35.0014, lng: -58.0068 };
const PIN_FUERA = { lat: -34.9205, lng: -57.9536 };

function afirmarSinMencionLamdaRecursivo(obj, ruta = 'root', clavesIgnorar = new Set()) {
    if (obj === null || obj === undefined) return;
    if (typeof obj === 'string') {
        assert.strictEqual(
            /\blamda\b/i.test(obj) || /lamda-lp/i.test(obj),
            false,
            `Violación Marca Blanca en ${ruta}: "${obj}"`
        );
        return;
    }
    if (Array.isArray(obj)) {
        obj.forEach((v, i) => afirmarSinMencionLamdaRecursivo(v, `${ruta}[${i}]`, clavesIgnorar));
        return;
    }
    if (typeof obj === 'object') {
        for (const [k, v] of Object.entries(obj)) {
            if (clavesIgnorar.has(k)) continue;
            assert.strictEqual(/\blamda\b/i.test(k), false, `Clave LAMDA en ${ruta}.${k}`);
            afirmarSinMencionLamdaRecursivo(v, `${ruta}.${k}`, clavesIgnorar);
        }
    }
}

async function obtenerPuertoLibre() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = addr && typeof addr === 'object' ? addr.port : 3198;
            srv.close(() => resolve(port));
        });
    });
}

async function esperarServidor(url, maxMs = 25000) {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
        try {
            const r = await fetch(url);
            if (r.ok) return true;
        } catch (_) {}
        await new Promise((r) => setTimeout(r, 350));
    }
    throw new Error(`Servidor no respondió a tiempo en ${url}`);
}

async function apiJson(baseUrl, method, urlPath, body = null, headersExtra = {}) {
    const headers = { 'Content-Type': 'application/json', ...headersExtra };
    const res = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers,
        body: body !== null ? JSON.stringify(body) : undefined
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
}

async function limpiarFixturesTest() {
    const vecQ = await db.query(
        `SELECT id FROM public.nodos_vecinos WHERE nodo_id = 1 AND (telefono_normalizado = $1 OR telefono_whatsapp = $1)`,
        [TEL_TEST]
    );
    const vecIds = vecQ.rows.map(r => Number(r.id));

    const pedQ = await db.query(
        `SELECT id, codigo_pedido, presupuesto_id_local
         FROM public.nodos_pedidos_vecinos
         WHERE nodo_id = 1 AND (vecino_telefono = $1 OR ($2::int[] IS NOT NULL AND vecino_id = ANY($2::int[])))`,
        [TEL_TEST, vecIds.length ? vecIds : [-1]]
    );
    for (const p of pedQ.rows) {
        if (p.presupuesto_id_local) {
            await db.query(`DELETE FROM public.presupuestos_detalles WHERE id_presupuesto = $1`, [p.presupuesto_id_local]).catch(() => {});
            await db.query(`DELETE FROM public.presupuestos WHERE id = $1`, [p.presupuesto_id_local]).catch(() => {});
        }
        await db.query(`DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = $1`, [p.id]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = $1`, [p.id]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = $1`, [p.id]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id = $1`, [p.id]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = $1`, [p.id]).catch(() => {});
    }

    if (vecIds.length > 0) {
        await db.query(`DELETE FROM public.nodos_tienda_carritos_activos WHERE vecino_id = ANY($1::int[])`, [vecIds]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id = ANY($1::int[])`, [vecIds]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_vecinos WHERE id = ANY($1::int[])`, [vecIds]).catch(() => {});
    }
    await db.query(`DELETE FROM public.nodos_auth_otp WHERE nodo_id = 1 AND telefono_normalizado = $1`, [TEL_TEST]).catch(() => {});
}

async function lanzarBrowser() {
    const fs = require('fs');
    const chromeSys = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    const opts = {
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    };
    if (fs.existsSync(chromeSys)) {
        opts.executablePath = chromeSys;
    }
    return puppeteer.launch(opts);
}

async function main() {
    let serverProc = null;
    let browser = null;
    let port = null;
    let baseUrl = '';
    const ofertasStockForzadoPrev = [];

    console.log('🧪 [TEST-PWA-COBERTURA] Iniciando suite E2E en etiquetas_pruebas...');

    try {
        await limpiarFixturesTest();

        // Asegurar polígono real de Paraíso activo en etiquetas_pruebas
        const nodoParaisoRes = await db.query(
            `SELECT id, slug, config_envio_barrial, permitir_retiro_nodo, permitir_reparto_propio
             FROM public.nodos_maestro WHERE id = 1 AND slug = 'paraiso' LIMIT 1`
        );
        assert.strictEqual(nodoParaisoRes.rows.length, 1, 'Debe existir nodo paraiso (id=1)');
        const cobParaiso = nodoParaisoRes.rows[0].config_envio_barrial || {};
        assert.strictEqual(Boolean(cobParaiso.cobertura_efectiva_activa), true, 'Paraíso debe tener cobertura_efectiva_activa=true en etiquetas_pruebas');

        // Elegir oferta publicada de Paraíso para prueba de pedido
        const ofRes = await db.query(
            `SELECT nog.id AS oferta_id, nog.precio_venta_vecino, nac.id AS cat_id, nac.disponibilidad_stock_modo
             FROM public.nodos_ofertas_gestor nog
             JOIN public.nodos_articulos_catalogo nac ON nac.id = nog.articulo_catalogo_id
             WHERE nog.nodo_id = 1 AND nog.publicado_tienda = true
             ORDER BY nog.id ASC LIMIT 1`
        );
        assert(ofRes.rows.length > 0, 'Paraíso debe tener al menos 1 oferta publicada');
        const ofertaTest = ofRes.rows[0];
        if (String(ofertaTest.disponibilidad_stock_modo || '').toUpperCase() !== 'FORZAR_DISPONIBLE') {
            ofertasStockForzadoPrev.push({ cat_id: ofertaTest.cat_id, modo: ofertaTest.disponibilidad_stock_modo });
            await db.query(
                `UPDATE public.nodos_articulos_catalogo SET disponibilidad_stock_modo = 'FORZAR_DISPONIBLE' WHERE id = $1`,
                [ofertaTest.cat_id]
            );
        }

        port = await obtenerPuertoLibre();
        baseUrl = `http://127.0.0.1:${port}`;
        let serverTail = '';
        serverProc = spawn(process.execPath, ['src/produccion/app.js'], {
            cwd: path.resolve(__dirname, '..'),
            env: {
                ...process.env,
                LAMDA_MODO_LABORATORIO: 'true',
                DB_NAME: 'etiquetas_pruebas',
                DB_PASSWORD: process.env.DB_PASSWORD || 'taKionga',
                PRODUCCION_PORT: String(port)
            },
            stdio: ['ignore', 'pipe', 'pipe']
        });
        serverProc.stdout.on('data', (d) => { serverTail = (serverTail + d.toString()).slice(-3000); });
        serverProc.stderr.on('data', (d) => { serverTail = (serverTail + d.toString()).slice(-3000); });

        try {
            await esperarServidor(`${baseUrl}/api/produccion/nodos/ping-movil`, 25000);
        } catch (errW) {
            throw new Error(`${errW.message}\n--- SERVER LOG ---\n${serverTail}`);
        }

        // =========================================================================
        // 1. VALIDACIÓN MANIFEST PWA POR NODO (HASH ?v= UNIFICADO + START_URL)
        // =========================================================================
        for (const slugCheck of ['paraiso', 'manso']) {
            const htmlResp = await fetch(`${baseUrl}/tienda/${slugCheck}`);
            assert.strictEqual(htmlResp.status, 200, `GET /tienda/${slugCheck} debe devolver 200`);
            const htmlTxt = await htmlResp.text();
            const mLink = htmlTxt.match(/<link[^>]*id=["']nodo-pwa-manifest["'][^>]*href=["']([^"']+)["']/i);
            assert(mLink && mLink[1], `SSR de ${slugCheck} debe incluir <link id="nodo-pwa-manifest">`);
            const mVerHtml = mLink[1].match(/[?&]v=([^&"']+)/);
            assert(mVerHtml && mVerHtml[1], `Manifest link SSR de ${slugCheck} debe traer ?v=`);

            const manResp = await fetch(`${baseUrl}/api/produccion/nodos/pwa/${slugCheck}/tienda.webmanifest`);
            assert.strictEqual(manResp.status, 200);
            const manJson = await manResp.json();
            assert.strictEqual(manJson.start_url, `/tienda/${slugCheck}?pwa=1`);
            assert.strictEqual(manJson.scope, `/tienda/${slugCheck}`);
            const relUrl = String(manJson.related_applications?.[0]?.url || '');
            const mVerJson = relUrl.match(/[?&]v=([^&]+)/);
            assert(mVerJson && mVerJson[1], `related_applications[0].url de ${slugCheck} debe traer ?v=`);
            assert.strictEqual(mVerHtml[1], mVerJson[1], `Hash ?v= del manifest SSR y JSON debe coincidir bit-a-bit en ${slugCheck}`);
            assert(manJson.icons.every(ic => String(ic.src || '').includes(`v=${mVerHtml[1]}`)), `Iconos de ${slugCheck} deben usar mismo ?v=`);
        }
        console.log('✅ [1/6] Manifest PWA por nodo (Paraíso y Manso): ?v= unificado, start_url y scope OK.');

        // =========================================================================
        // 2. CREAR VECINO SINTÉTICO PARAÍSO + PROBAR BACKEND LIBRETA (/mi-libreta)
        // =========================================================================
        const portalToken = crypto.randomBytes(24).toString('hex');
        const vecIns = await db.query(
            `INSERT INTO public.nodos_vecinos (
                nodo_id, nombre_completo, telefono_whatsapp, telefono_normalizado,
                portal_token, portal_token_emitido_at, ultimo_acceso_at, activo
             ) VALUES (1, $1, $2, $2, $3, NOW(), NOW(), true)
             RETURNING id`,
            [NOMBRE_TEST, TEL_TEST, portalToken]
        );
        const vecinoId = Number(vecIns.rows[0].id);

        // 2A. Guardar domicilio FUERA de zona en /mi-libreta (debe permitirlo y devolver ambito=BARRIAL + FUERA_DE_ZONA)
        const addFuera = await apiJson(baseUrl, 'POST', '/api/produccion/nodos/tienda/paraiso/mi-libreta', {
            alias: 'Trabajo',
            icono: 'TRABAJO',
            calle: 'Calle 12',
            altura: '850',
            localidad: 'La Plata',
            latitud: PIN_FUERA.lat,
            longitud: PIN_FUERA.lng,
            gps_origen: 'VECINO_PIN_MAPA'
        }, { 'x-portal-token': portalToken });
        assert.strictEqual(addFuera.status, 200, `POST /mi-libreta afuera falló: ${JSON.stringify(addFuera.json)}`);
        assert.strictEqual(addFuera.json.domicilio.ambito, 'BARRIAL', 'En nodo barrial debe guardarse con ambito BARRIAL');
        assert.strictEqual(addFuera.json.domicilio.cobertura_barrial.estado, 'FUERA_DE_ZONA');
        assert.strictEqual(addFuera.json.domicilio.cobertura_barrial.permitido, false);
        assert.strictEqual(addFuera.json.domicilio.cobertura_barrial.tiene_pin_gps, true);
        afirmarSinMencionLamdaRecursivo(addFuera.json, 'mi-libreta-fuera');
        const domFueraId = Number(addFuera.json.domicilio.id);

        // 2B. Guardar 2 domicilios DENTRO de zona
        const addDentro1 = await apiJson(baseUrl, 'POST', '/api/produccion/nodos/tienda/paraiso/mi-libreta', {
            alias: 'Casa',
            icono: 'CASA',
            calle: 'Calle 72',
            altura: '4320',
            localidad: 'La Plata',
            latitud: PIN_DENTRO_1.lat,
            longitud: PIN_DENTRO_1.lng,
            gps_origen: 'VECINO_PIN_MAPA',
            es_predeterminado: true
        }, { 'x-portal-token': portalToken });
        assert.strictEqual(addDentro1.status, 200);
        assert.strictEqual(addDentro1.json.domicilio.cobertura_barrial.estado, 'EN_ZONA_BASE');
        assert.strictEqual(addDentro1.json.domicilio.cobertura_barrial.permitido, true);
        const domDentro1Id = Number(addDentro1.json.domicilio.id);

        const addDentro2 = await apiJson(baseUrl, 'POST', '/api/produccion/nodos/tienda/paraiso/mi-libreta', {
            alias: 'Otro',
            icono: 'OTRO',
            calle: 'Calle 71',
            altura: '4350',
            localidad: 'La Plata',
            latitud: PIN_DENTRO_2.lat,
            longitud: PIN_DENTRO_2.lng,
            gps_origen: 'VECINO_PIN_MAPA'
        }, { 'x-portal-token': portalToken });
        assert.strictEqual(addDentro2.status, 200);
        assert.strictEqual(addDentro2.json.domicilio.cobertura_barrial.estado, 'EN_ZONA_BASE');
        const domDentro2Id = Number(addDentro2.json.domicilio.id);

        // 2C. Insertar domicilio histórico SIN pin (latitud: null)
        const insSinPin = await db.query(
            `INSERT INTO public.nodos_vecinos_domicilios (
                vecino_id, nodo_id, legacy_uid, ambito, alias, icono, es_predeterminado,
                tipo_domicilio, calle, altura, sin_numero, localidad, latitud, longitud, activo
             ) VALUES ($1, 1, 'dom_legacy_sinpin', 'BARRIAL', 'Casa Mamá', 'OTRO', false,
                       'CASA', 'Calle 7', '520', false, 'La Plata', NULL, NULL, true)
             RETURNING id`,
            [vecinoId]
        );
        const domSinPinId = Number(insSinPin.rows[0].id);

        const listLib = await apiJson(baseUrl, 'GET', '/api/produccion/nodos/tienda/paraiso/mi-libreta', null, { 'x-portal-token': portalToken });
        assert.strictEqual(listLib.status, 200);
        assert.strictEqual(listLib.json.domicilios.length, 4);
        const itemSinPin = listLib.json.domicilios.find(d => d.id === domSinPinId);
        assert.strictEqual(itemSinPin.tiene_pin_gps, false);
        assert.strictEqual(itemSinPin.cobertura_barrial.estado, 'SIN_COORDENADAS');
        afirmarSinMencionLamdaRecursivo(listLib.json, 'mi-libreta-list');
        console.log('✅ [2/6] Backend /mi-libreta: ambito BARRIAL, cobertura en vivo, fuera de zona permitido y legacy sin pin OK.');

        // =========================================================================
        // 3. BACKEND VINCULANTE 422 EN POST /pedido Y PUT /pedidos/:ref/entrega
        // =========================================================================
        const pedFueraRes = await apiJson(baseUrl, 'POST', '/api/produccion/nodos/tienda/paraiso/pedido', {
            vecino_nombre: NOMBRE_TEST,
            vecino_telefono: TEL_TEST,
            modalidad_entrega: 'ENVIO_BARRIAL',
            medio_pago: 'TRANSFERENCIA',
            tipo_domicilio: 'CASA',
            domicilio_calle: 'Calle 12',
            domicilio_altura: '850',
            latitud: PIN_FUERA.lat,
            longitud: PIN_FUERA.lng,
            gps_origen: 'VECINO_PIN_MAPA',
            items: [{ oferta_id: ofertaTest.oferta_id, cantidad: 1 }]
        }, { 'x-portal-token': portalToken });
        assert.strictEqual(pedFueraRes.status, 422, `POST /pedido afuera debía dar 422, dio ${pedFueraRes.status}`);
        assert.strictEqual(pedFueraRes.json.code, 'FUERA_DE_ZONA_BARRIAL');
        assert.strictEqual(/retiro/i.test(pedFueraRes.json.error || ''), false, 'No debe mencionar retiro cuando permitir_retiro_nodo=false');
        afirmarSinMencionLamdaRecursivo(pedFueraRes.json, 'ped-fuera-422');

        const pedOkRes = await apiJson(baseUrl, 'POST', '/api/produccion/nodos/tienda/paraiso/pedido', {
            vecino_nombre: NOMBRE_TEST,
            vecino_telefono: TEL_TEST,
            modalidad_entrega: 'ENVIO_BARRIAL',
            medio_pago: 'TRANSFERENCIA',
            tipo_domicilio: 'CASA',
            domicilio_calle: 'Calle 72',
            domicilio_altura: '4320',
            latitud: PIN_DENTRO_1.lat,
            longitud: PIN_DENTRO_1.lng,
            gps_origen: 'VECINO_PIN_MAPA',
            items: [{ oferta_id: ofertaTest.oferta_id, cantidad: 1 }]
        }, { 'x-portal-token': portalToken });
        assert.strictEqual(pedOkRes.status, 200, `POST /pedido adentro falló: ${JSON.stringify(pedOkRes.json)}`);
        const pedidoCreado = pedOkRes.json.pedido;
        assert.ok(pedidoCreado && pedidoCreado.tracking_token);

        // Intentar cambiar entrega de pedido pendiente al domicilio FUERA de zona -> 422 FUERA_DE_ZONA_BARRIAL
        const cambFuera = await apiJson(
            baseUrl,
            'PUT',
            `/api/produccion/nodos/tienda/paraiso/pedidos/${encodeURIComponent(pedidoCreado.tracking_token)}/entrega`,
            { domicilio_vecino_id: domFueraId },
            { 'x-portal-token': portalToken }
        );
        assert.strictEqual(cambFuera.status, 422, `PUT /entrega a domicilio afuera debía dar 422, dio ${cambFuera.status}`);
        assert.strictEqual(cambFuera.json.code, 'FUERA_DE_ZONA_BARRIAL');
        afirmarSinMencionLamdaRecursivo(cambFuera.json, 'entrega-fuera-422');

        // Intentar cambiar entrega de pedido pendiente al domicilio SIN pin -> 422 COORDENADAS_ENTREGA_OBLIGATORIAS
        const cambSinPin = await apiJson(
            baseUrl,
            'PUT',
            `/api/produccion/nodos/tienda/paraiso/pedidos/${encodeURIComponent(pedidoCreado.tracking_token)}/entrega`,
            { domicilio_vecino_id: domSinPinId },
            { 'x-portal-token': portalToken }
        );
        assert.strictEqual(cambSinPin.status, 422);
        assert.strictEqual(cambSinPin.json.code, 'COORDENADAS_ENTREGA_OBLIGATORIAS');

        // Cambiar entrega al segundo domicilio DENTRO de zona -> 200 OK
        const cambOk = await apiJson(
            baseUrl,
            'PUT',
            `/api/produccion/nodos/tienda/paraiso/pedidos/${encodeURIComponent(pedidoCreado.tracking_token)}/entrega`,
            { domicilio_vecino_id: domDentro2Id },
            { 'x-portal-token': portalToken }
        );
        assert.strictEqual(cambOk.status, 200, `PUT /entrega dentro falló: ${JSON.stringify(cambOk.json)}`);
        assert(String(cambOk.json.pedido.direccion_entrega || '').includes('71'), 'Debe actualizar direccion_entrega a Calle 71');
        console.log('✅ [3/6] Backend vinculante 422 en POST /pedido y PUT /entrega (fuera y sin pin) + cambio válido 200 OK.');

        // =========================================================================
        // 4. QA VISUAL PUPPETEER (390x844 MÓVIL) — PWA ACCESO DIRECTO
        // =========================================================================
        browser = await lanzarBrowser();
        const page = await browser.newPage();
        await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
        await page.setUserAgent('Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36');

        const pageErrors = [];
        page.on('pageerror', (err) => pageErrors.push(err.message));

        // 4A. Primera visita Paraíso (no standalone): doble visibilidad y cero lenguaje de descarga/instalación
        await page.goto(`${baseUrl}/tienda/paraiso`, { waitUntil: 'networkidle2' });
        await page.waitForSelector('#pwa-tienda-install-bar .pwa-hero-shortcut-title', { visible: true, timeout: 10000 });
        const heroInfo = await page.evaluate(() => {
            const bar = document.getElementById('pwa-tienda-install-bar');
            const txt = bar ? bar.innerText : '';
            return { visible: Boolean(bar && bar.style.display !== 'none'), txt };
        });
        assert.strictEqual(heroInfo.visible, true);
        assert(heroInfo.txt.includes('Crear acceso directo en mi pantalla'), `Copy hero inesperado: ${heroInfo.txt}`);
        assert(heroInfo.txt.includes('No descarga ningún programa'), 'Debe aclarar que no descarga ningún programa');
        assert.strictEqual(/\b(instala|instalar|instalaci[oó]n)\b/i.test(heroInfo.txt), false, `Lenguaje prohibido en hero: ${heroInfo.txt}`);

        // Abrir menú ☰ y verificar acceso en bloque principal (bajo Compartir)
        await page.click('#btn-open-drawer');
        await page.waitForSelector('[data-testid="drawer-btn-acceso-directo"]', { visible: true, timeout: 5000 });
        await new Promise(r => setTimeout(r, 300));
        const drawerOrderOk = await page.evaluate(() => {
            const comp = document.getElementById('drawer-btn-compartir-tienda');
            const slot = document.getElementById('drawer-pwa-action-slot');
            const box = document.getElementById('drawer-pwa-box');
            const posOk = Boolean(comp && slot && comp.parentElement === slot.parentElement &&
                Array.from(comp.parentElement.children).indexOf(slot) === Array.from(comp.parentElement.children).indexOf(comp) + 1);
            return {
                posOk,
                slotTxt: slot ? slot.innerText : '',
                boxDisplay: box ? box.style.display : 'none'
            };
        });
        assert.strictEqual(drawerOrderOk.posOk, true, 'El botón de acceso directo debe ubicarse debajo de Compartir en ☰');
        assert.strictEqual(drawerOrderOk.boxDisplay, 'none', '#drawer-pwa-box inferior no debe duplicar cuando no está instalada');
        assert.strictEqual(/\b(instala|instalar|instalaci[oó]n)\b/i.test(drawerOrderOk.slotTxt), false, `Lenguaje prohibido en drawer: ${drawerOrderOk.slotTxt}`);

        // Cerrar drawer y click "Ahora no" -> snooze 7 días solo para paraiso
        await page.evaluate(() => document.getElementById('btn-close-drawer')?.click());
        await new Promise(r => setTimeout(r, 300));
        await page.click('[data-testid="btn-pwa-hero-luego"]');
        const snoozeStored = await page.evaluate(() => localStorage.getItem('tienda_acceso_directo_snooze_v1_paraiso'));
        assert(snoozeStored && JSON.parse(snoozeStored).ts > 0, 'Debe persistir snooze en localStorage para paraiso');

        await page.reload({ waitUntil: 'networkidle2' });
        await page.waitForSelector('#products-grid', { timeout: 10000 });
        const heroDespuesReload = await page.evaluate(() => {
            const b = document.getElementById('pwa-tienda-install-bar');
            return b ? b.style.display : '';
        });
        assert.strictEqual(heroDespuesReload, 'none', 'Tras "Ahora no", portada debe permanecer oculta en Paraíso');

        // Verificar que en Manso la portada SÍ se muestra (snooze aislado por slug)
        await page.goto(`${baseUrl}/tienda/manso`, { waitUntil: 'networkidle2' });
        await page.waitForSelector('#pwa-tienda-install-bar .pwa-hero-shortcut-title', { visible: true, timeout: 10000 });

        // 4B. Volver a Paraíso sin snooze, inyectar falso positivo cross-nodo en getInstalledRelatedApps()
        await page.goto(`${baseUrl}/tienda/paraiso`, { waitUntil: 'networkidle2' });
        await page.evaluate(async () => {
            localStorage.removeItem('tienda_acceso_directo_snooze_v1_paraiso');
            navigator.getInstalledRelatedApps = async () => [
                { platform: 'webapp', url: location.origin + '/api/produccion/nodos/pwa/manso/tienda.webmanifest' },
                { platform: 'webapp', url: '' }
            ];
            await window.verificarEstadoRealAccesoDirectoTienda();
        });
        const heroConCrossNodo = await page.evaluate(() => document.getElementById('pwa-tienda-install-bar')?.style.display);
        assert.strictEqual(heroConCrossNodo, 'block', 'Falso positivo de Manso o url vacía NO debe ocultar acceso directo de Paraíso');

        // 4C. Simular modo standalone activo -> portada oculta + estado pasivo discreto al final de ☰
        await page.evaluate(() => {
            const origMm = window.matchMedia.bind(window);
            window.matchMedia = (q) => (String(q).includes('display-mode: standalone')
                ? { matches: true, media: q, addEventListener: () => {}, addListener: () => {} }
                : origMm(q));
            window.renderizarBarraPwaTienda();
        });
        const standaloneCheck = await page.evaluate(() => {
            document.getElementById('btn-open-drawer')?.click();
            const heroDisp = document.getElementById('pwa-tienda-install-bar')?.style.display;
            const slotDisp = document.getElementById('drawer-pwa-action-slot')?.style.display;
            const estadoEl = document.querySelector('[data-testid="drawer-pwa-estado-activo"]');
            const box = document.getElementById('drawer-pwa-box');
            const ok = Boolean(estadoEl) && box?.classList.contains('is-discreet') && heroDisp === 'none' && slotDisp === 'none';
            document.getElementById('btn-close-drawer')?.click();
            return { ok, texto: estadoEl ? estadoEl.innerText : '' };
        });
        assert.strictEqual(standaloneCheck.ok, true, 'En standalone debe ocultar portada/slot principal y mostrar estado pasivo discreto');
        assert(standaloneCheck.texto.includes('Ya estás usando el acceso directo de Paraíso'));

        // 4D. Verificar guías de 2 pasos por User-Agent (iOS Safari, iOS Chrome, iOS WebView, Android WebView)
        const casosUa = [
            { modo: 'ios_safari', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1', mustContain: 'Agregar a inicio' },
            { modo: 'ios_chrome', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/121.0.6167.138 Mobile/15E148 Safari/604.1', mustContain: 'Agregar a la pantalla principal' },
            { modo: 'ios_webview', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;Instagram 315.0]', mustContain: 'Abrir en Safari' },
            { modo: 'android_webview', ua: 'Mozilla/5.0 (Linux; Android 13; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/121.0.0.0 Mobile Safari/537.36 WhatsApp/2.24', mustContain: 'Abrir en Chrome' }
        ];
        for (const caso of casosUa) {
            await page.setUserAgent(caso.ua);
            await page.goto(`${baseUrl}/tienda/paraiso`, { waitUntil: 'networkidle2' });
            await page.evaluate(() => { localStorage.removeItem('tienda_acceso_directo_snooze_v1_paraiso'); window.renderizarBarraPwaTienda(); });
            await page.waitForSelector('[data-testid="btn-pwa-hero-agregar"]', { visible: true, timeout: 5000 });
            await page.click('[data-testid="btn-pwa-hero-agregar"]');
            await page.waitForSelector('[data-testid="pwa-guide-steps"]', { visible: true, timeout: 5000 });
            const guiaRes = await page.evaluate(() => {
                const stepsBox = document.querySelector('[data-testid="pwa-guide-steps"]');
                const card = document.getElementById('pwa-tienda-modal-content');
                return {
                    modo: stepsBox?.getAttribute('data-pwa-modo'),
                    pasosCount: stepsBox ? stepsBox.querySelectorAll('.pwa-guide-step').length : 0,
                    texto: card ? card.innerText : ''
                };
            });
            assert.strictEqual(guiaRes.modo, caso.modo, `Modo guía esperado ${caso.modo}, obtenido ${guiaRes.modo}`);
            assert.strictEqual(guiaRes.pasosCount, 2, `Guía ${caso.modo} debe tener 2 pasos`);
            assert(guiaRes.texto.includes(caso.mustContain), `Guía ${caso.modo} debe incluir "${caso.mustContain}"`);
            assert.strictEqual(/\b(instala|instalar|instalaci[oó]n)\b/i.test(guiaRes.texto), false, `Lenguaje prohibido en guía ${caso.modo}`);
        }
        console.log('✅ [4/6] Puppeteer PWA: doble visibilidad, snooze 7d, cross-nodo, standalone y guías 2 pasos OK.');

        // =========================================================================
        // 5. QA VISUAL PUPPETEER — MIS DIRECCIONES + CHECKOUT PARAÍSO + CAMBIAR ENTREGA
        // =========================================================================
        await page.setUserAgent('Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36');
        await page.goto(`${baseUrl}/tienda/paraiso`, { waitUntil: 'networkidle2' });
        await page.evaluate(({ tok, nom, tel }) => {
            localStorage.setItem('nodo_identidad_vecino_paraiso', JSON.stringify({
                portal_token: tok,
                nombre_completo: nom,
                telefono_normalizado: tel,
                telefono_display: tel
            }));
            localStorage.setItem('nodo_mi_cuenta_token_paraiso', tok);
        }, { tok: portalToken, nom: NOMBRE_TEST, tel: TEL_TEST });
        await page.reload({ waitUntil: 'networkidle2' });
        await page.waitForSelector('#products-grid', { timeout: 10000 });

        // 5A. Abrir "Mis direcciones y horarios" desde ☰
        await page.click('#btn-open-drawer');
        await page.waitForSelector('[data-testid="drawer-btn-mis-direcciones"]', { visible: true, timeout: 5000 });
        await new Promise(r => setTimeout(r, 300));
        await page.evaluate(() => document.querySelector('[data-testid="drawer-btn-mis-direcciones"]')?.click());
        await page.waitForSelector('[data-testid="modal-libreta-lista"]', { visible: true, timeout: 8000 });

        const badgesLibreta = await page.evaluate(({ idFuera, idDentro, idSinPin }) => {
            return {
                fuera: document.querySelector(`[data-testid="modal-libreta-cob-${idFuera}"]`)?.innerText || '',
                dentro: document.querySelector(`[data-testid="modal-libreta-cob-${idDentro}"]`)?.innerText || '',
                sinPin: document.querySelector(`[data-testid="modal-libreta-cob-${idSinPin}"]`)?.innerText || ''
            };
        }, { idFuera: domFueraId, idDentro: domDentro1Id, idSinPin: domSinPinId });
        assert(badgesLibreta.fuera.includes('Fuera de zona'), `Falta badge fuera de zona: ${badgesLibreta.fuera}`);
        assert(badgesLibreta.dentro.includes('En zona'), `Falta badge en zona: ${badgesLibreta.dentro}`);
        assert(badgesLibreta.sinPin.includes('Falta ubicar'), `Falta badge sin pin: ${badgesLibreta.sinPin}`);

        // Abrir "+ Agregar otra dirección" y verificar polígono + alerta en vivo al mover afuera y centrar en zona
        await page.click('[data-testid="modal-libreta-btn-agregar"]');
        await page.waitForSelector('#mc-libreta-leaflet-map', { visible: true, timeout: 5000 });
        await new Promise(r => setTimeout(r, 450));
        const editorPolyCount = await page.evaluate(() => document.querySelectorAll('#mc-libreta-leaflet-map path.leaflet-interactive').length);
        assert(editorPolyCount >= 1, 'El mapa de "Mis direcciones y horarios" debe dibujar el polígono de cobertura');

        await page.evaluate(({ lat, lng }) => {
            window._mcLibretaLeafletMap.setView([lat, lng], 15, { animate: false });
        }, PIN_FUERA);
        await page.waitForSelector('[data-testid="mc-ed-fuera-zona-alerta"]', { visible: true, timeout: 4000 });
        const btnGuardarTxtFuera = await page.$eval('#mc-ed-btn-guardar', el => el.innerText.trim());
        assert(btnGuardarTxtFuera.includes('fuera de zona'), `Botón guardar afuera debe avisar: ${btnGuardarTxtFuera}`);

        await page.click('[data-testid="mc-ed-btn-ver-zona"]');
        await page.waitForSelector('[data-testid="mc-ed-en-zona-alerta"]', { visible: true, timeout: 4000 });

        await page.evaluate(() => {
            window.cerrarEditorDireccionMiCuenta();
            window.cerrarModalMisDireccionesTienda();
        });

        // 5B. Agregar oferta al carrito y abrir Checkout en Paraíso
        await page.evaluate((ofId) => {
            if (typeof modificarCarrito === 'function') {
                modificarCarrito(ofId, 1);
            } else {
                STATE.carrito[ofId] = 1;
            }
            abrirAccionCarritoTienda();
        }, Number(ofertaTest.oferta_id));
        await page.waitForSelector('[data-testid="chk-libreta-domicilios"]', { visible: true, timeout: 8000 });

        // Seleccionar domicilio FUERA de zona en el checkout -> debe bloquear "Continuar" sin botón retiro
        const cardFueraSel = await page.evaluate(() => {
            const cards = Array.from(document.querySelectorAll('[data-testid^="chk-addr-card-"]'));
            const cardFuera = cards.find(c => c.innerText.includes('Calle 12'));
            if (!cardFuera) return null;
            cardFuera.click();
            return cardFuera.getAttribute('data-testid');
        });
        assert(cardFueraSel, 'El domicilio cargado en Mis direcciones debe aparecer en el checkout barrial');
        await page.waitForSelector('[data-testid="chk-libreta-fuera-zona-alerta"]', { visible: true, timeout: 4000 });
        const chkFueraInfo = await page.evaluate(() => ({
            disabled: document.getElementById('chk-btn-continuar')?.disabled,
            reason: document.getElementById('chk-footer-reason')?.innerText || '',
            tieneBtnRetiro: Boolean(document.querySelector('[data-testid="chk-libreta-btn-retiro"]'))
        }));
        assert.strictEqual(chkFueraInfo.disabled, true, 'Botón Continuar debe quedar deshabilitado si dirección elegida está fuera de zona');
        assert.strictEqual(chkFueraInfo.tieneBtnRetiro, false, 'Paraíso no tiene retiro habilitado; no debe mostrar botón Retiro');
        assert(chkFueraInfo.reason.includes('fuera de la zona'), `Motivo footer inesperado: ${chkFueraInfo.reason}`);

        // Ir al paso mapa ("Ajustar pin en el mapa"): badge/chip rojo + botón disabled, luego "Reubicar pin en zona" -> habilita
        await page.click('[data-testid="chk-libreta-btn-reubicar"]');
        await page.waitForSelector('[data-testid="chk-barrial-fuera-zona"]', { visible: true, timeout: 5000 });
        const mapaFueraUi = await page.evaluate(() => ({
            badgeTxt: document.getElementById('chk-ubicacion-guardada-badge')?.innerText || '',
            chipHasErr: document.getElementById('chk-map-hint-chip')?.classList.contains('error'),
            btnDisabled: document.getElementById('chk-btn-continuar')?.disabled,
            tieneSalirRetiro: Boolean(document.querySelector('[data-testid="chk-btn-salir-retiro"]'))
        }));
        assert(mapaFueraUi.badgeTxt.includes('Fuera de zona'), `Badge mapa debe indicar Fuera de zona: ${mapaFueraUi.badgeTxt}`);
        assert.strictEqual(mapaFueraUi.chipHasErr, true, 'Chip superior del mapa debe tener clase error');
        assert.strictEqual(mapaFueraUi.btnDisabled, true);
        assert.strictEqual(mapaFueraUi.tieneSalirRetiro, false);

        await page.click('[data-testid="chk-btn-centrar-zona"]');
        await page.waitForSelector('[data-testid="chk-barrial-en-zona-base"]', { visible: true, timeout: 5000 });
        const btnHabilitadoLuego = await page.$eval('#chk-btn-continuar', el => !el.disabled);
        assert.strictEqual(btnHabilitadoLuego, true, 'Al reubicar pin en zona debe habilitar Continuar');
        await page.evaluate(() => window.cerrarModalCheckout());

        // 5C. Verificar modal "Cambiar dirección u horario" en seguimiento bloqueando dirección fuera de zona
        await page.goto(`${baseUrl}/tienda/paraiso?codigo=${encodeURIComponent(pedidoCreado.codigo_pedido)}`, { waitUntil: 'networkidle2' });
        await page.evaluate(async (tokSeg) => {
            await window.abrirSeguimientoPorToken(tokSeg, false);
            await window.abrirModalCambiarEntregaPedido(tokSeg);
        }, pedidoCreado.tracking_token);
        await page.waitForSelector('[data-testid="modal-cambiar-lista"]', { visible: true, timeout: 8000 });
        await page.click(`[data-testid="modal-cambiar-card-${domFueraId}"]`);
        await page.waitForSelector('[data-testid="modal-cambiar-fuera-zona-alerta"]', { visible: true, timeout: 4000 });
        const btnCambGuardarDisabled = await page.$eval('#modal-cambiar-btn-guardar', el => el.disabled);
        assert.strictEqual(btnCambGuardarDisabled, true, 'Modal cambiar entrega debe bloquear guardado si la dirección elegida está fuera de zona');

        assert.strictEqual(pageErrors.length, 0, `Errores JS en página: ${pageErrors.join(' | ')}`);
        console.log('✅ [5/6] Puppeteer UI: Mis direcciones, polígono en editor, Checkout Paraíso y Cambiar entrega OK.');
        console.log('🎉 [6/6] SUITE E2E COMPLETA (PWA + COBERTURA PARAÍSO) APROBADA SIN ERRORES.');
    } finally {
        if (browser) await browser.close().catch(() => {});
        if (serverProc && !serverProc.killed) {
            try { serverProc.kill(); } catch (_) {}
        }
        await limpiarFixturesTest().catch(() => {});
        for (const prev of ofertasStockForzadoPrev) {
            await db.query(
                `UPDATE public.nodos_articulos_catalogo SET disponibilidad_stock_modo = $2 WHERE id = $1`,
                [prev.cat_id, prev.modo]
            ).catch(() => {});
        }
        await db.end().catch(() => {});
    }
}

main().catch((err) => {
    console.error('❌ [TEST-PWA-COBERTURA] FALLÓ:', err);
    process.exit(1);
});
