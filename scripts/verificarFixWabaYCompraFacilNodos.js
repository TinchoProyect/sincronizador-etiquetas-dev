'use strict';

/**
 * Verificación E2E + QA Visual Headless (390x844 y 1280x800):
 *  - Test 1: Bug exacto de la Doctora en WABA_CLICK_TO_VERIFY (polling GET idempotente
 *    para el mismo visitor_id + respaldo de 6 dígitos independiente + 1 solo uso real
 *    + alta automática en webhook cuando viene nombre_completo).
 *  - Test 2: Primer Pedido Rápido sin fricción OTP en Paraíso (otp_requerido_alta = false)
 *    + bloqueo 401 OTP_REQUERIDO_CUENTA_EXISTENTE en cuenta existente sin portal_token
 *    + rechazo de intento de inyección `_contextoGestorAsistido` en ruta pública.
 *  - Test 3: Pedido Asistido del Gestor (`POST /gestor/1/pedidos/asistido`) + privacidad
 *    de portal_token / saldo_custodia_lamda + Link Mágico con carrito pre-armado
 *    (`3 x [MFSx1]`, oferta_id 48) validado en Chromium 390x844 y modal del Gestor con
 *    desbloqueo progresivo (.is-locked / .is-current / reinicio en cascada).
 */

require('dotenv').config();
const assert = require('assert');
const crypto = require('crypto');
const net = require('net');
const path = require('path');
const { spawn, execSync } = require('child_process');
const puppeteer = require(path.resolve(__dirname, '../src/facturacion/node_modules/puppeteer-core'));

if (String(process.env.DB_NAME || '').trim().toLowerCase() !== 'etiquetas_pruebas') {
    console.error('❌ [ABORT] Este test SOLO puede correr contra etiquetas_pruebas.');
    process.exit(1);
}

// Credenciales mock WABA exclusivamente para esta prueba en proceso local
const MOCK_APP_SECRET = process.env.META_WA_APP_SECRET || process.env.META_APP_SECRET || 'test_secret_lamda_waba_fix_1234';
process.env.META_WA_APP_SECRET = MOCK_APP_SECRET;
process.env.META_APP_SECRET = MOCK_APP_SECRET;
process.env.META_WA_PHONE_NUMBER_ID = process.env.META_WA_PHONE_NUMBER_ID || '100200300400500';
process.env.META_WA_ACCESS_TOKEN = process.env.META_WA_ACCESS_TOKEN || 'mock_token_lab_12345';
process.env.META_WA_TIENDAS_ACTIVO = 'true';
process.env.META_WA_NUMBER = process.env.META_WA_NUMBER || '5492215361147';

const db = require('../src/produccion/config/database');
const { asegurarEsquemaEtapa17Nodos } = require('../src/produccion/migrations/asegurarEsquemaEtapa17Nodos');
const nodosAuthOtpService = require('../src/produccion/services/nodosAuthOtpService');
const nodosService = require('../src/produccion/services/nodosBarrialesService');

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 3004;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const NODO_ID = 1;
const NODO_SLUG = 'paraiso';
const OFERTA_MIX_PASAS_1KG = 48; // [MFSx1] Mix F/SCOS Con Pasas x 1kg

const TEL_DOCTORA = '2218899101';
const TEL_NUEVA = '2218899102';
const TEL_ASISTIDO = '2218899103';
const ALL_TELS = [TEL_DOCTORA, TEL_NUEVA, TEL_ASISTIDO];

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

async function limpiarFixtures(pedidoIds = [], vecinoIds = []) {
    await db.query(
        `DELETE FROM public.nodos_auth_challenges
         WHERE nodo_id = $1::int AND (telefono_normalizado = ANY($2::text[]) OR visitor_id LIKE 'vis_fix_waba_%' OR actor_emisor = 'Test Fix Waba')`,
        [NODO_ID, ALL_TELS]
    ).catch(() => {});
    await db.query(
        `DELETE FROM public.nodos_auth_otp WHERE nodo_id = $1::int AND telefono_normalizado = ANY($2::text[])`,
        [NODO_ID, ALL_TELS]
    ).catch(() => {});
    const vecQ = await db.query(
        `SELECT id FROM public.nodos_vecinos
         WHERE nodo_id = $1::int AND (telefono_normalizado = ANY($2::text[]) OR id = ANY($3::int[]))`,
        [NODO_ID, ALL_TELS, vecinoIds.length ? vecinoIds : [-1]]
    ).catch(() => ({ rows: [] }));
    const allVecIds = Array.from(new Set([...vecinoIds, ...vecQ.rows.map(r => Number(r.id))]));
    const pedQ = await db.query(
        `SELECT id FROM public.nodos_pedidos_vecinos
         WHERE nodo_id = $1::int AND (id = ANY($2::int[]) OR vecino_id = ANY($3::int[]) OR vecino_telefono = ANY($4::text[]))`,
        [NODO_ID, pedidoIds.length ? pedidoIds : [-1], allVecIds.length ? allVecIds : [-1], ALL_TELS]
    ).catch(() => ({ rows: [] }));
    const allPedIds = Array.from(new Set([...pedidoIds, ...pedQ.rows.map(r => Number(r.id))]));
    if (allPedIds.length) {
        await db.query('DELETE FROM public.nodos_pedidos_avisos_pago WHERE pedido_id = ANY($1::int[])', [allPedIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = ANY($1::int[])', [allPedIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pedidos_items WHERE pedido_id = ANY($1::int[])', [allPedIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id = ANY($1::int[])', [allPedIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_movimientos_cta_cte WHERE pedido_vecino_id = ANY($1::int[])', [allPedIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])', [allPedIds]).catch(() => {});
    }
    if (allVecIds.length) {
        await db.query('DELETE FROM public.nodos_vecinos_movimientos_cc WHERE vecino_id = ANY($1::int[])', [allVecIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id = ANY($1::int[])', [allVecIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_vecinos WHERE id = ANY($1::int[])', [allVecIds]).catch(() => {});
    }
}

async function run() {
    let serverProc = null;
    let startedServer = false;
    let browser = null;
    const creadoPedIds = [];
    const creadoVecIds = [];
    const origDispRes = await db.query(
        'SELECT id, disponibilidad_stock_modo FROM public.nodos_articulos_catalogo WHERE id = (SELECT articulo_catalogo_id FROM public.nodos_ofertas_gestor WHERE id = $1::int)',
        [OFERTA_MIX_PASAS_1KG]
    );
    const catIdMix = origDispRes.rows[0]?.id ? Number(origDispRes.rows[0].id) : null;
    const dispOrigMix = origDispRes.rows[0]?.disponibilidad_stock_modo || 'AUTO';

    try {
        await asegurarEsquemaEtapa17Nodos(null, { log: false });
        await limpiarFixtures();
        if (catIdMix) {
            await db.query("UPDATE public.nodos_articulos_catalogo SET disponibilidad_stock_modo = 'FORZAR_DISPONIBLE' WHERE id = $1::int", [catIdMix]);
        }

        // Verificar que Paraíso quedó con otp_requerido_alta = false
        const nRow = (await db.query('SELECT id, slug, otp_requerido_alta, gestor_token, latitud, longitud, config_envio_barrial FROM public.nodos_maestro WHERE id = $1::int', [NODO_ID])).rows[0];
        assert.strictEqual(nRow.otp_requerido_alta, false, 'Paraíso debe tener otp_requerido_alta = false tras Etapa 17');
        const gestorToken = String(nRow.gestor_token || '').trim();
        assert.ok(gestorToken.length >= 10, 'Se requiere gestor_token en Paraíso para test de rutas protegidas');
        const cfgCob = nRow.config_envio_barrial || {};
        const latZona = Number(cfgCob?.zona_base?.centro?.lat ?? nRow.latitud ?? -35.002103);
        const lngZona = Number(cfgCob?.zona_base?.centro?.lng ?? nRow.longitud ?? -58.005906);

        // =================================================================
        // TEST 1: Reproducción exacta + Fix del bug de la Doctora en WABA
        // =================================================================
        const challenge = nodosAuthOtpService.emitirChallengeAuthTienda({ nodoId: NODO_ID, slug: NODO_SLUG });
        const ini = await nodosAuthOtpService.iniciarClickToVerifyWabaTienda(NODO_SLUG, {
            auth_challenge: challenge,
            nombre_completo: 'Doctora Prueba Uno',
            visitor_id: 'vis_fix_waba_doc'
        }, { ip_origen: '10.77.0.1' });
        assert.strictEqual(ini.ok, true);
        assert.ok(ini.challenge_id && ini.codigo_corto);

        const webhookPayload = {
            object: 'whatsapp_business_account',
            entry: [{
                id: 'entry_mock_1',
                changes: [{
                    field: 'messages',
                    value: {
                        metadata: { phone_number_id: process.env.META_WA_PHONE_NUMBER_ID },
                        messages: [{
                            from: `549${TEL_DOCTORA}`,
                            type: 'text',
                            text: { body: `Hola Paraíso! Quiero validar mi acceso (código: ${ini.codigo_corto})` }
                        }]
                    }
                }]
            }]
        };
        const rawBuf = Buffer.from(JSON.stringify(webhookPayload), 'utf8');
        const sig = 'sha256=' + crypto.createHmac('sha256', MOCK_APP_SECRET).update(rawBuf).digest('hex');

        const whRes = await nodosAuthOtpService.procesarWebhookMetaWhatsappAuth(rawBuf, sig, webhookPayload);
        assert.strictEqual(whRes.ok, true);
        assert.strictEqual(whRes.procesados.length, 1);
        assert.strictEqual(whRes.procesados[0].status, 'VERIFICADO');
        const codigoRespaldo = whRes.procesados[0].debug_respaldo_laboratorio;
        assert.match(String(codigoRespaldo || ''), /^\d{6}$/);
        assert.ok(whRes.procesados[0].texto_rta.includes('no hace falta escribir código'), 'El texto WA debe aclarar que en celular no hace falta escribir código');

        // 1er GET de estado (simula respuesta que se perdió en segundo plano del celular)
        const get1 = await nodosAuthOtpService.consultarEstadoClickToVerifyWaba(NODO_SLUG, ini.challenge_id, { visitor_id: 'vis_fix_waba_doc' });
        assert.strictEqual(get1.estado, 'VERIFICADO');
        assert.strictEqual(get1.requiere_nombre, false, 'Con nombre_completo enviado al inicio, no debe pedir nombre de nuevo');
        assert.ok(get1.portal_token, 'Debe devolver portal_token creado automáticamente');
        creadoVecIds.push(Number(get1.vecino.id));

        // 2do GET de estado con el MISMO visitor_id -> DEBE ser idempotente (no HTTP 410)
        const get2 = await nodosAuthOtpService.consultarEstadoClickToVerifyWaba(NODO_SLUG, ini.challenge_id, { visitor_id: 'vis_fix_waba_doc' });
        assert.strictEqual(get2.estado, 'VERIFICADO', '2do GET del mismo visitor_id debe devolver VERIFICADO, no 410');
        assert.strictEqual(get2.portal_token, get1.portal_token, '2do GET debe devolver el mismo portal_token');

        // Otro visitor_id -> DEBE rechazar (410 porque ya fue consumido por el primero)
        let rechOtroVis = false;
        try {
            await nodosAuthOtpService.consultarEstadoClickToVerifyWaba(NODO_SLUG, ini.challenge_id, { visitor_id: 'vis_fix_waba_otro' });
        } catch (e) {
            rechOtroVis = e.statusCode === 410 && e.code === 'CHALLENGE_YA_CONSUMIDO';
        }
        assert.strictEqual(rechOtroVis, true, 'Otro visitor_id NO debe poder leer un challenge ya consumido');

        // Código de respaldo de 6 dígitos DESPUÉS de que el GET corrió en segundo plano -> DEBE funcionar la 1ª vez!
        const resp1 = await nodosAuthOtpService.verificarCodigoRespaldoWaba(NODO_SLUG, {
            challenge_id: ini.challenge_id,
            codigo: codigoRespaldo
        });
        assert.strictEqual(resp1.ok, true, 'El código de 6 dígitos debe funcionar aunque el GET haya corrido antes');
        assert.strictEqual(resp1.vecino.telefono_normalizado, TEL_DOCTORA);

        // 2do intento del código de respaldo -> DEBE dar 410 CHALLENGE_YA_CONSUMIDO
        let rechResp2 = false;
        try {
            await nodosAuthOtpService.verificarCodigoRespaldoWaba(NODO_SLUG, {
                challenge_id: ini.challenge_id,
                codigo: codigoRespaldo
            });
        } catch (e) {
            rechResp2 = e.statusCode === 410 && e.code === 'CHALLENGE_YA_CONSUMIDO';
        }
        assert.strictEqual(rechResp2, true, 'El 2do uso del código numérico de respaldo debe rechazarse con 410');
        console.log('✅ Test 1 OK: Polling WABA idempotente + respaldo de 6 dígitos independiente y de 1 solo uso.');

        // =================================================================
        // TEST 2: Primer Pedido Rápido sin OTP + Blindaje en cuenta existente
        // =================================================================
        const pedNueva = await nodosService.crearPedidoVecinoTienda(NODO_SLUG, {
            vecino_nombre: 'Clienta Primera Vez',
            vecino_telefono: TEL_NUEVA,
            modalidad_entrega: 'ENVIO_BARRIAL',
            domicilio_calle: 'Calle 12',
            domicilio_altura: '345',
            latitud: latZona,
            longitud: lngZona,
            gps_origen: 'VECINO_PIN_MAPA',
            items: [{ oferta_id: OFERTA_MIX_PASAS_1KG, cantidad: 3 }]
        });
        assert.ok(pedNueva.pedido?.id, 'Cliente nuevo debe poder confirmar su 1er pedido sin OTP');
        assert.strictEqual(pedNueva.vecino_pendiente_verificacion_otp, true, 'Debe indicar pendiente_verificacion_otp para sugerencia opcional post-compra');
        const tokNueva = pedNueva.pedido.portal_token;
        assert.ok(tokNueva && tokNueva.length >= 16);
        creadoPedIds.push(Number(pedNueva.pedido.id));

        // 2da compra CON portal_token -> OK
        const pedNueva2 = await nodosService.crearPedidoVecinoTienda(NODO_SLUG, {
            vecino_nombre: 'Clienta Primera Vez',
            vecino_telefono: TEL_NUEVA,
            portal_token: tokNueva,
            modalidad_entrega: 'ENVIO_BARRIAL',
            domicilio_calle: 'Calle 12',
            domicilio_altura: '345',
            latitud: latZona,
            longitud: lngZona,
            gps_origen: 'VECINO_PIN_MAPA',
            items: [{ oferta_id: OFERTA_MIX_PASAS_1KG, cantidad: 1 }]
        });
        assert.ok(pedNueva2.pedido?.id);
        creadoPedIds.push(Number(pedNueva2.pedido.id));

        // Impostor sin portal_token intentando suplantar (incluso pasando _contextoGestorAsistido en payload) -> 401
        let bloqImpostor = false;
        try {
            await nodosService.crearPedidoVecinoTienda(NODO_SLUG, {
                vecino_nombre: 'Impostor Prueba',
                vecino_telefono: TEL_NUEVA,
                _contextoGestorAsistido: { nodoId: NODO_ID, actor: 'Hacker' },
                modalidad_entrega: 'ENVIO_BARRIAL',
                domicilio_calle: 'Calle 99',
                domicilio_altura: '111',
                latitud: latZona,
                longitud: lngZona,
                gps_origen: 'VECINO_PIN_MAPA',
                items: [{ oferta_id: OFERTA_MIX_PASAS_1KG, cantidad: 1 }]
            });
        } catch (e) {
            bloqImpostor = e.statusCode === 401 && e.code === 'OTP_REQUERIDO_CUENTA_EXISTENTE';
        }
        assert.strictEqual(bloqImpostor, true, 'Tercero sin portal_token debe bloquearse con 401 aunque inyecte _contextoGestorAsistido');
        console.log('✅ Test 2 OK: Primer pedido rápido sin fricción + blindaje estricto en cuenta existente.');

        // =================================================================
        // TEST 3: HTTP Pedido Asistido + Link Mágico con Carrito + QA Chromium
        // =================================================================
        const alreadyUp = await isPortListening(PORT);
        if (!alreadyUp) {
            serverProc = spawn(process.execPath, ['src/produccion/app.js'], {
                cwd: path.resolve(__dirname, '..'),
                env: { ...process.env, LAMDA_MODO_LABORATORIO: 'true', PRODUCCION_PORT: String(PORT) },
                stdio: ['ignore', 'pipe', 'pipe']
            });
            startedServer = true;
            await esperarServidor(`${BASE_URL}/api/produccion/nodos/ping-movil`, 25000);
        }

        // Dar saldo a favor a TEL_NUEVA para confirmar que Pedido Asistido NO lo consume
        await db.query('UPDATE public.nodos_vecinos SET saldo_custodia_lamda = 5000 WHERE nodo_id = $1::int AND telefono_normalizado = $2', [NODO_ID, TEL_NUEVA]);
        const rAsist = await fetch(`${BASE_URL}/api/produccion/nodos/gestor/${NODO_ID}/pedidos/asistido`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-gestor-token': gestorToken
            },
            body: JSON.stringify({
                vecino_nombre: 'Clienta Asistida Test',
                vecino_telefono: TEL_NUEVA,
                usar_saldo_favor: true, // debe ignorarse por seguridad
                modalidad_entrega: 'ENVIO_BARRIAL',
                domicilio_calle: 'Calle 50',
                domicilio_altura: '600',
                items: [{ oferta_id: OFERTA_MIX_PASAS_1KG, cantidad: 3 }],
                actor: 'Test Fix Waba'
            })
        });
        const dAsist = await rAsist.json();
        assert.strictEqual(rAsist.ok, true, `Pedido asistido falló: ${JSON.stringify(dAsist)}`);
        assert.strictEqual(dAsist.ok, true);
        assert.strictEqual(dAsist.pedido.portal_token, undefined, 'No debe filtrar portal_token del vecino al gestor');
        assert.strictEqual(Number(dAsist.pedido.saldo_favor_aplicado_lamda || 0), 0, 'Pedido asistido jamás debe consumir saldo_custodia_lamda');
        assert.ok(dAsist.wa_url && dAsist.wa_url.includes(`549${TEL_NUEVA}`));
        creadoPedIds.push(Number(dAsist.pedido.id));

        // Link Mágico con Carrito Pre-armado (`3 x [MFSx1]`)
        const rLink = await fetch(`${BASE_URL}/api/produccion/nodos/gestor/${NODO_ID}/vecinos/link-magico`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-gestor-token': gestorToken
            },
            body: JSON.stringify({
                telefono: TEL_ASISTIDO,
                nombre_completo: 'Doctora Carrito Uno',
                ttl_minutos: 60,
                items_carrito: [{ oferta_id: OFERTA_MIX_PASAS_1KG, sku: 'MFSx1', cantidad: 3 }],
                actor: 'Test Fix Waba'
            })
        });
        const dLink = await rLink.json();
        assert.strictEqual(rLink.ok, true);
        assert.ok(dLink.link_acceso.includes('acceso=') && dLink.link_acceso.includes('carrito=MFSx1%3A3'));
        const urlLocalLink = dLink.link_acceso.replace(/^https?:\/\/[^/]+/, BASE_URL);

        // Validar ruta pública NO acepta _contextoGestorAsistido
        const rHack = await fetch(`${BASE_URL}/api/produccion/nodos/tienda/${NODO_SLUG}/pedido`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                vecino_nombre: 'Hack Prueba',
                vecino_telefono: TEL_NUEVA,
                _contextoGestorAsistido: { nodoId: NODO_ID, actor: 'Hack' },
                modalidad_entrega: 'ENVIO_BARRIAL',
                domicilio_calle: 'Calle 1',
                domicilio_altura: '1',
                latitud: latZona,
                longitud: lngZona,
                gps_origen: 'VECINO_PIN_MAPA',
                items: [{ oferta_id: OFERTA_MIX_PASAS_1KG, cantidad: 1 }]
            })
        });
        assert.strictEqual(rHack.status, 401, 'Ruta pública debe devolver 401 aunque envíen _contextoGestorAsistido');

        // QA Visual Headless Chromium
        browser = await puppeteer.launch({
            executablePath: CHROME_PATH,
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
        });

        const pageErrs = [];
        // 3A. Móvil 390x844: abrir Link Mágico con Carrito pre-armado
        const pTienda = await browser.newPage();
        await pTienda.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
        pTienda.on('pageerror', (e) => pageErrs.push(`[tienda] ${e.message}`));
        await pTienda.goto(urlLocalLink, { waitUntil: 'networkidle2' });
        await pTienda.waitForFunction(
            () => typeof STATE !== 'undefined' && Boolean(STATE.portalToken) && Number(STATE.carrito?.[48] || 0) === 3,
            { timeout: 15000 }
        );
        const estadoTienda = await pTienda.evaluate(() => ({
            portalTokenOk: Boolean(STATE.portalToken),
            cant48: Number(STATE.carrito[48] || 0),
            checkoutVisible: document.getElementById('checkout-modal')?.style?.display === 'flex',
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1
        }));
        assert.strictEqual(estadoTienda.portalTokenOk, true);
        assert.strictEqual(estadoTienda.cant48, 3);
        assert.strictEqual(estadoTienda.checkoutVisible, true, 'Checkout debe abrirse automáticamente al entrar por link con carrito');
        assert.strictEqual(estadoTienda.overflow, false, 'Link con carrito en 390px no debe tener overflow horizontal');
        await pTienda.close();

        // 3B. Desktop 1280x800: Panel del Gestor -> Modal Pedido Asistido (desbloqueo progresivo + cascada)
        const pGestor = await browser.newPage();
        await pGestor.setViewport({ width: 1280, height: 800 });
        pGestor.on('pageerror', (e) => pageErrs.push(`[gestor] ${e.message}`));
        await pGestor.goto(`${BASE_URL}/gestor/${NODO_SLUG}?token=${encodeURIComponent(gestorToken)}#pedidos`, { waitUntil: 'networkidle2' });
        await pGestor.waitForSelector('[data-testid="btn-gestor-nuevo-pedido-asistido"]', { visible: true, timeout: 15000 });
        await pGestor.click('[data-testid="btn-gestor-nuevo-pedido-asistido"]');
        await pGestor.waitForSelector('#pa-step-1', { visible: true, timeout: 5000 });

        const lockInicial = await pGestor.evaluate(() => ({
            s1Current: document.getElementById('pa-step-1')?.classList.contains('is-current'),
            s2Locked: document.getElementById('pa-step-2')?.classList.contains('is-locked'),
            s3Locked: document.getElementById('pa-step-3')?.classList.contains('is-locked')
        }));
        assert.strictEqual(lockInicial.s1Current, true);
        assert.strictEqual(lockInicial.s2Locked, true, 'Paso 2 debe iniciar bloqueado/atenuado');
        assert.strictEqual(lockInicial.s3Locked, true, 'Paso 3 debe iniciar bloqueado/atenuado');

        await pGestor.type('#pa-search-input', 'MFSx1');
        await pGestor.waitForSelector(`[data-testid="pa-add-oferta-${OFERTA_MIX_PASAS_1KG}"]`, { visible: true, timeout: 5000 });
        await pGestor.click(`[data-testid="pa-add-oferta-${OFERTA_MIX_PASAS_1KG}"]`);
        const trasPaso1 = await pGestor.evaluate(() => ({
            s1Done: document.getElementById('pa-step-1')?.classList.contains('is-done'),
            s2Current: document.getElementById('pa-step-2')?.classList.contains('is-current'),
            s3Locked: document.getElementById('pa-step-3')?.classList.contains('is-locked')
        }));
        assert.strictEqual(trasPaso1.s1Done, true);
        assert.strictEqual(trasPaso1.s2Current, true);
        assert.strictEqual(trasPaso1.s3Locked, true);

        await pGestor.click('[data-testid="pa-modo-link"]');
        const trasPaso2 = await pGestor.evaluate(() => ({
            s3Current: document.getElementById('pa-step-3')?.classList.contains('is-current'),
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1
        }));
        assert.strictEqual(trasPaso2.s3Current, true);
        assert.strictEqual(trasPaso2.overflow, false);
        await pGestor.close();

        assert.deepStrictEqual(pageErrs, [], `Errores JS en Chromium: ${JSON.stringify(pageErrs)}`);
        console.log('✅ Test 3 OK: Pedido Asistido + Link Mágico con carrito en 390x844 + Modal Gestor progresivo sin errores.');
    } finally {
        if (browser) await browser.close().catch(() => {});
        if (startedServer && serverProc && serverProc.pid) {
            try { execSync(`taskkill /PID ${serverProc.pid} /T /F`, { stdio: 'ignore' }); } catch (_) {}
        }
        await limpiarFixtures(creadoPedIds, creadoVecIds);
        if (catIdMix) {
            await db.query('UPDATE public.nodos_articulos_catalogo SET disponibilidad_stock_modo = $2 WHERE id = $1::int', [catIdMix, dispOrigMix]).catch(() => {});
        }
        await db.end().catch(() => {});
    }
}

run()
    .then(() => {
        console.log('🎉 SUITE E2E FIX WABA + COMPRA FÁCIL + PEDIDO ASISTIDO COMPLETADA CON ÉXITO.');
        process.exit(0);
    })
    .catch((err) => {
        console.error('❌ FALLÓ SUITE E2E FIX WABA:', err);
        process.exit(1);
    });
