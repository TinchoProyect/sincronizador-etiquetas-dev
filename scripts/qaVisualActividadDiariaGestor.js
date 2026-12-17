'use strict';

/**
 * QA Visual, Matemático y de Seguridad — Tablero / Resumen Diario de Actividad (Panel Gestor)
 * -------------------------------------------------------------------------------------------
 * Verifica en Chromium Headless (`390x844` y `1280x800`) y contra `etiquetas_pruebas`:
 *  1. Micro-fix gateway :3005: `GET /shared/nodos-retiro-mapa-helper.js?v=retiro_gps_v1` -> 200 JS válido.
 *  2. Seguridad e isolating:
 *     - Token de Ágape intentando leer Paraíso -> 403 GESTOR_WRONG_NODE.
 *     - Sin token simulando host público -> 401 GESTOR_TOKEN_REQUIRED.
 *     - Cero IPs / user-agents en JSON de `actividad-diaria`.
 *  3. Exactitud matemática determinista sobre Paraíso (`id=1`, sin retiro físico, `modo_prueba=false`):
 *     - 1 cliente registrado con compra real + 1 pedido ANULADO (excluido).
 *     - 2 visitantes anónimos (1 multi-día en Hoy y hace 2 días) -> +3 personas únicas (+1 reg, +2 anón), +1 recurrente.
 *     - Colapso de prefijos consecutivos en `busqueda_lupa` (`"qaxz"`, `"qaxzm"`, `"qaxzmix"`) + `"qaxzchia"` -> +2 búsquedas reales; prefijos intermedios nunca aparecen.
 *     - Producto con `nombre_vidriera_personalizado` distinto -> `[SKU] Nombre oficial LAMDA` + `"En tu tienda: ..."`.
 *     - Carrito sin cerrar real (+1) vs ruido excluido (`LAMDA_SUPERADMIN`, `NODO_GESTOR`, `BOT`, `es_simulacion=true`, carrito admin) -> +0 impacto.
 *     - 7 días exactos en `7d`, 14 días exactos en `14d` (incluyendo filas neutras `act-dia-cero-*` no clickeables).
 *     - `📍 Cómo llegar` (`[data-testid="act-badge-como-llegar"]`) OCULTO en Paraíso (`permitir_retiro_nodo=false`).
 *  4. Nodo con retiro físico (Ágape `id=41`, `permitir_retiro_nodo=true`):
 *     - `📍 Cómo llegar` y `📲 Acceso directo` VISIBLES con incremento exacto (+1 cada uno).
 *  5. Nodo en `modo_prueba = true` (Pulpha `id=23`, restaurado en `finally`):
 *     - Tarjeta en portada visible, banner `[data-testid="act-banner-modo-prueba"]` visible, eventos/pedidos `es_simulacion=true` suman +0.
 *  6. 0 console.error, 0 pageerror, 0 HTTP >= 400 locales y 0 overflow horizontal en 390x844 y 1280x800.
 */

require('dotenv').config();
const assert = require('assert');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const puppeteer = require(path.resolve(__dirname, '../src/facturacion/node_modules/puppeteer-core'));

const db = require('../src/produccion/config/database');
const { colapsarBusquedasLupaPorVisitante } = require('../src/produccion/services/nodosAnaliticaService');

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PROD_PORT = 3004;
const LOG_PORT = 3005;
const PROD_URL = `http://127.0.0.1:${PROD_PORT}`;
const LOG_URL = `http://127.0.0.1:${LOG_PORT}`;
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

function isPortListening(port) {
    return new Promise((resolve) => {
        const s = net.createConnection({ host: '127.0.0.1', port });
        s.once('connect', () => { s.destroy(); resolve(true); });
        s.once('error', () => { s.destroy(); resolve(false); });
    });
}

async function esperarServidor(url, maxMs = 45000) {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
        try {
            const r = await fetch(url);
            if (r.ok || r.status === 200 || r.status === 401) return true;
        } catch (_) {}
        await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error(`Servidor no respondió a tiempo en ${url}`);
}

async function verificarSinOverflow(page, contexto) {
    const ov = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.strictEqual(ov, false, `Overflow horizontal detectado en: ${contexto}`);
}

function conectarListenersPagina(page, baseUrl, consoleErrors, pageErrors, httpErrors) {
    const esIgnorable = (url) => {
        const u = String(url || '');
        if (!u.startsWith(baseUrl)) return true;
        return u.includes('favicon.ico') || u.includes('/mobile/apple-touch-icon-lab.png');
    };
    page.on('console', (msg) => {
        if (msg.type() === 'error') {
            const txt = msg.text();
            const locUrl = msg.location && msg.location().url;
            if (txt.includes('status of 404') && esIgnorable(locUrl)) return;
            if (locUrl && !locUrl.startsWith(baseUrl)) return;
            consoleErrors.push(`${txt}${locUrl ? ` (${locUrl})` : ''}`);
        }
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('response', (res) => {
        if (res.status() >= 400 && !esIgnorable(res.url())) {
            httpErrors.push(`${res.status()} ${res.url()}`);
        }
    });
}

async function capturarBaselineTablas() {
    const [vis, ev, cart, ped, vec] = await Promise.all([
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_tienda_visitantes'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_tienda_eventos'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_tienda_carritos_activos'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_pedidos_vecinos'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_vecinos')
    ]);
    return {
        nodos_tienda_visitantes: vis.rows[0].c,
        nodos_tienda_eventos: ev.rows[0].c,
        nodos_tienda_carritos_activos: cart.rows[0].c,
        nodos_pedidos_vecinos: ped.rows[0].c,
        nodos_vecinos: vec.rows[0].c
    };
}

async function run() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    if (dbName !== 'etiquetas_pruebas') {
        throw new Error(`Abortado: debe correr EXCLUSIVAMENTE sobre etiquetas_pruebas (actual: ${dbName}).`);
    }

    // Unit check del colapsador de prefijos lupa
    const colapsados = colapsarBusquedasLupaPorVisitante([
        { id: 1, created_at: '2026-12-17T10:00:00Z', fecha_iso: '2026-12-17', visitor_id: 'v1', session_id: 's1', termino_busqueda: 'al' },
        { id: 2, created_at: '2026-12-17T10:00:03Z', fecha_iso: '2026-12-17', visitor_id: 'v1', session_id: 's1', termino_busqueda: 'almo' },
        { id: 3, created_at: '2026-12-17T10:00:06Z', fecha_iso: '2026-12-17', visitor_id: 'v1', session_id: 's1', termino_busqueda: 'almohaditas' },
        { id: 4, created_at: '2026-12-17T10:00:25Z', fecha_iso: '2026-12-17', visitor_id: 'v1', session_id: 's1', termino_busqueda: 'almohad' },
        { id: 5, created_at: '2026-12-17T10:00:40Z', fecha_iso: '2026-12-17', visitor_id: 'v1', session_id: 's1', termino_busqueda: 'chia' }
    ], 90000);
    assert.strictEqual(colapsados.length, 2, 'Colapso unitario debe devolver 2 términos');
    assert.deepStrictEqual(colapsados.map(x => x.termino), ['almohaditas', 'chia']);
    console.log('✅ Unit test colapsarBusquedasLupaPorVisitante OK.');

    const nodosRes = await db.query(
        `SELECT id, slug, gestor_token, permitir_retiro_nodo, COALESCE(modo_prueba, false) AS modo_prueba
         FROM public.nodos_maestro
         WHERE id IN (1, 23, 41)
         ORDER BY id`
    );
    const nodoParaiso = nodosRes.rows.find(n => Number(n.id) === 1);
    const nodoPulpha = nodosRes.rows.find(n => Number(n.id) === 23);
    const nodoAgape = nodosRes.rows.find(n => Number(n.id) === 41);
    assert.ok(nodoParaiso && nodoPulpha && nodoAgape, 'Deben existir Paraíso (1), Pulpha (23) y Ágape (41)');

    const ofertaParaisoRes = await db.query(
        `SELECT nog.id, nog.nombre_vidriera_personalizado, nac.sku_nodo,
                COALESCE(ba.descripcion_generada, nac.nomenclatura_bunker, nac.nombre_publico) AS nombre_oficial
         FROM public.nodos_ofertas_gestor nog
         JOIN public.nodos_articulos_catalogo nac ON nac.id = nog.articulo_catalogo_id
         LEFT JOIN public.bunker_articulos ba ON UPPER(ba.articulo_id) = UPPER(nac.sku_nodo)
         WHERE nog.nodo_id = 1 AND nog.publicado_tienda = true
         ORDER BY nog.id ASC
         LIMIT 1`
    );
    assert.strictEqual(ofertaParaisoRes.rows.length, 1, 'Paraíso debe tener al menos 1 oferta publicada');
    const ofertaParaiso = ofertaParaisoRes.rows[0];
    const origNombreVidriera = ofertaParaiso.nombre_vidriera_personalizado;
    const origPulphaModoPrueba = Boolean(nodoPulpha.modo_prueba);

    const baseline = await capturarBaselineTablas();
    const visitorIdsLimpiar = [];
    const vecinoIdsLimpiar = [];
    const pedidoIdsLimpiar = [];
    const eventoIdsLimpiar = [];

    let prodProc = null;
    let logProc = null;
    let startedProd = false;
    let startedLog = false;
    let browser = null;
    let tryError = null;
    const consoleErrors = [];
    const pageErrors = [];
    const httpErrors = [];

    try {
        if (!(await isPortListening(PROD_PORT))) {
            let tail = '';
            prodProc = spawn(process.execPath, ['src/produccion/app.js'], {
                cwd: path.resolve(__dirname, '..'),
                env: {
                    ...process.env,
                    LAMDA_MODO_LABORATORIO: 'true',
                    PRODUCCION_PORT: String(PROD_PORT),
                    NODOS_PUBLIC_BASE_URL: PROD_URL
                },
                stdio: ['ignore', 'pipe', 'pipe']
            });
            prodProc.stdout.on('data', d => { tail = (tail + d.toString()).slice(-2000); });
            prodProc.stderr.on('data', d => { tail = (tail + d.toString()).slice(-2000); });
            startedProd = true;
            try {
                await esperarServidor(`${PROD_URL}/api/produccion/nodos/ping-movil`, 60000);
            } catch (e) {
                throw new Error(`PRODUCCION no inició: ${e.message}\n${tail}`);
            }
        }

        if (!(await isPortListening(LOG_PORT))) {
            let tail = '';
            logProc = spawn(process.execPath, ['src/logistica/app.js'], {
                cwd: path.resolve(__dirname, '..'),
                env: {
                    ...process.env,
                    LAMDA_MODO_LABORATORIO: 'true',
                    LOGISTICA_PORT: String(LOG_PORT)
                },
                stdio: ['ignore', 'pipe', 'pipe']
            });
            logProc.stdout.on('data', d => { tail = (tail + d.toString()).slice(-2000); });
            logProc.stderr.on('data', d => { tail = (tail + d.toString()).slice(-2000); });
            startedLog = true;
            try {
                await esperarServidor(`${LOG_URL}/shared/nodos-retiro-mapa-helper.js`, 60000);
            } catch (e) {
                throw new Error(`LOGISTICA no inició: ${e.message}\n${tail}`);
            }
        }

        // =====================================================================
        // CASO 1: Micro-fix gateway :3005 /shared/nodos-retiro-mapa-helper.js
        // =====================================================================
        const helperResp = await fetch(`${LOG_URL}/shared/nodos-retiro-mapa-helper.js?v=retiro_gps_v1`);
        assert.strictEqual(helperResp.status, 200, 'Gateway :3005 debe responder 200 para /shared/nodos-retiro-mapa-helper.js');
        const helperJs = await helperResp.text();
        assert.ok(helperJs.includes('NodosRetiroMapaHelper'), 'El archivo servido en :3005 debe contener NodosRetiroMapaHelper');
        new Function(helperJs);
        console.log('✅ Caso 1: Micro-fix gateway :3005 /shared/nodos-retiro-mapa-helper.js -> 200 OK.');

        // =====================================================================
        // CASO 2: Seguridad (403 cruzado entre nodos, 401 sin token en host público)
        // =====================================================================
        const crossResp = await fetch(`${PROD_URL}/api/produccion/nodos/gestor/1/actividad-diaria?t=${encodeURIComponent(nodoAgape.gestor_token)}`);
        assert.strictEqual(crossResp.status, 403, 'Token de Ágape no debe consultar actividad de Paraíso (403)');
        const crossJson = await crossResp.json();
        assert.strictEqual(crossJson.code, 'GESTOR_WRONG_NODE');

        const unauthPubResp = await fetch(`${PROD_URL}/api/produccion/nodos/gestor/1/actividad-diaria`, {
            headers: { 'x-forwarded-host': 'tienda.lamdaser.com' }
        });
        assert.strictEqual(unauthPubResp.status, 401, 'Host público sin token debe devolver 401');
        console.log('✅ Caso 2: Aislamiento de token entre nodos (403) y fail-closed público (401) OK.');

        // Capturar baselines de API antes de sembrar datos controlados
        const fetchActApi = async (nodo, dias = 14) => {
            const r = await fetch(`${PROD_URL}/api/produccion/nodos/gestor/${nodo.id}/actividad-diaria?dias=${dias}&t=${encodeURIComponent(nodo.gestor_token)}`);
            assert.strictEqual(r.status, 200, `actividad-diaria nodo ${nodo.id} debe responder 200`);
            return await r.json();
        };
        const preParaiso = await fetchActApi(nodoParaiso, 14);
        const preAgape = await fetchActApi(nodoAgape, 7);
        const prePulpha = await fetchActApi(nodoPulpha, 7);

        // =====================================================================
        // CASO 3: Semilla controlada en Paraíso (`id=1`, sin retiro, modo_prueba=false)
        // =====================================================================
        await db.query(
            `UPDATE public.nodos_ofertas_gestor SET nombre_vidriera_personalizado = $1 WHERE id = $2`,
            ['Vidriera QA Especial Almendra', ofertaParaiso.id]
        );

        const tsTag = Date.now();
        const vidReg = `qa_act_reg_${tsTag}`;
        const vidAnon1 = `qa_act_anon1_${tsTag}`;
        const vidAnon2 = `qa_act_anon2_${tsTag}`;
        const vidSuper = `qa_act_sup_${tsTag}`;
        const vidGestor = `qa_act_gest_${tsTag}`;
        const vidBot = `qa_act_bot_${tsTag}`;
        const vidSim = `qa_act_sim_${tsTag}`;
        visitorIdsLimpiar.push(vidReg, vidAnon1, vidAnon2, vidSuper, vidGestor, vidBot, vidSim);

        const vecIns = await db.query(
            `INSERT INTO public.nodos_vecinos (nodo_id, nombre_completo, telefono_whatsapp, telefono_normalizado, activo, es_simulacion)
             VALUES (1, 'Cliente QA Verificado', '5492219998877', '2219998877', true, false)
             RETURNING id`
        );
        const vecId = Number(vecIns.rows[0].id);
        vecinoIdsLimpiar.push(vecId);

        const pedOkIns = await db.query(
            `INSERT INTO public.nodos_pedidos_vecinos
               (codigo_pedido, nodo_id, vecino_id, vecino_nombre, vecino_telefono, fecha_entrega_label,
                modalidad_entrega, medio_pago, estado_pago, estado_operativo, subtotal_productos_vecino, total_vecino, ganancia_total_gestor, es_simulacion, created_at)
             VALUES ($1, 1, $2, 'Cliente QA Verificado', '2219998877', 'Jueves QA', 'ENVIO_BARRIAL', 'TRANSFERENCIA',
                     'PENDIENTE_TRANSFERENCIA', 'CONFIRMADO_VECINO', 15000, 15000, 2500, false, NOW())
             RETURNING id`,
            [`QA-OK-${tsTag}`, vecId]
        );
        pedidoIdsLimpiar.push(Number(pedOkIns.rows[0].id));

        const pedAnulIns = await db.query(
            `INSERT INTO public.nodos_pedidos_vecinos
               (codigo_pedido, nodo_id, vecino_id, vecino_nombre, vecino_telefono, fecha_entrega_label,
                modalidad_entrega, medio_pago, estado_pago, estado_operativo, subtotal_productos_vecino, total_vecino, ganancia_total_gestor, es_simulacion, created_at)
             VALUES ($1, 1, $2, 'Cliente QA Verificado', '2219998877', 'Jueves QA', 'ENVIO_BARRIAL', 'TRANSFERENCIA',
                     'ANULADO', 'ANULADO', 99000, 99000, 9000, false, NOW())
             RETURNING id`,
            [`QA-ANUL-${tsTag}`, vecId]
        );
        pedidoIdsLimpiar.push(Number(pedAnulIns.rows[0].id));

        // Visitantes en nodos_tienda_visitantes
        await db.query(
            `INSERT INTO public.nodos_tienda_visitantes
               (visitor_id, primer_nodo_id, ultimo_nodo_id, vecino_id, vecino_nombre, vecino_telefono, telefono_normalizado,
                es_admin_gestor, rol_trafico, dispositivo_modo, sistema_operativo, es_simulacion)
             VALUES
               ($1, 1, 1, $8, 'Cliente QA Verificado', '2219998877', '2219998877', false, 'CLIENTE', 'Celular', 'Android', false),
               ($2, 1, 1, NULL, NULL, NULL, NULL, false, 'CLIENTE', 'Celular', 'Android', false),
               ($3, 1, 1, NULL, NULL, NULL, NULL, false, 'CLIENTE', 'PC', 'Windows PC', false),
               ($4, 1, 1, NULL, NULL, NULL, NULL, true, 'LAMDA_SUPERADMIN', 'Celular', 'Android', false),
               ($5, 1, 1, NULL, NULL, NULL, NULL, true, 'NODO_GESTOR', 'Celular', 'Android', false),
               ($6, 1, 1, NULL, NULL, NULL, NULL, false, 'BOT', 'Bot/IA', 'Bot', false),
               ($7, 1, 1, NULL, NULL, NULL, NULL, false, 'CLIENTE', 'Celular', 'Android', true)`,
            [vidReg, vidAnon1, vidAnon2, vidSuper, vidGestor, vidBot, vidSim, vecId]
        );

        const insEv = async ({ vid, sess = 's1', vecinoId = null, tipo, admin = false, rol = 'CLIENTE', bot = false, sim = false, disp = 'Celular', cat = null, term = null, ofertaId = null, sku = null, prod = null, codPed = null, offsetSql = "INTERVAL '0 minutes'" }) => {
            const r = await db.query(
                `INSERT INTO public.nodos_tienda_eventos
                   (created_at, nodo_id, nodo_slug, visitor_id, session_id, vecino_id, tipo_evento,
                    es_admin_gestor, es_ia_bot, es_simulacion, rol_trafico, dispositivo_modo,
                    categoria_nombre, termino_busqueda, oferta_id, sku_nodo, producto_nombre, codigo_pedido, ip_origen, user_agent)
                 VALUES (NOW() - (${offsetSql}), 1, 'paraiso', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, '190.0.0.1', 'QA-Agent')
                 RETURNING id`,
                [vid, sess, vecinoId, tipo, admin, bot, sim, rol, disp, cat, term, ofertaId, sku, prod, codPed]
            );
            eventoIdsLimpiar.push(Number(r.rows[0].id));
        };

        // Eventos reales hoy
        await insEv({ vid: vidReg, vecinoId: vecId, tipo: 'vista_tienda', offsetSql: "INTERVAL '10 minutes'" });
        await insEv({ vid: vidReg, vecinoId: vecId, tipo: 'vista_producto', ofertaId: ofertaParaiso.id, sku: ofertaParaiso.sku_nodo, prod: ofertaParaiso.nombre_oficial, offsetSql: "INTERVAL '9 minutes'" });
        await insEv({ vid: vidReg, vecinoId: vecId, tipo: 'carrito_agregar', ofertaId: ofertaParaiso.id, sku: ofertaParaiso.sku_nodo, prod: ofertaParaiso.nombre_oficial, offsetSql: "INTERVAL '8 minutes'" });
        await insEv({ vid: vidReg, vecinoId: vecId, tipo: 'pedido_confirmado', codPed: `QA-OK-${tsTag}`, offsetSql: "INTERVAL '7 minutes'" });

        // Anónimo 1: visita hace 2 días y hoy (multi-día -> recurrente) + prefijos de lupa
        await insEv({ vid: vidAnon1, sess: 's_old', tipo: 'vista_tienda', offsetSql: "INTERVAL '2 days'" });
        await insEv({ vid: vidAnon1, sess: 's_old', tipo: 'categoria_seleccionada', cat: 'QACatEspecial', offsetSql: "INTERVAL '2 days'" });
        await insEv({ vid: vidAnon1, sess: 's_hoy', tipo: 'vista_tienda', offsetSql: "INTERVAL '5 minutes'" });
        await insEv({ vid: vidAnon1, sess: 's_hoy', tipo: 'busqueda_lupa', term: 'qaxz', offsetSql: "INTERVAL '4 minutes 50 seconds'" });
        await insEv({ vid: vidAnon1, sess: 's_hoy', tipo: 'busqueda_lupa', term: 'qaxzm', offsetSql: "INTERVAL '4 minutes 47 seconds'" });
        await insEv({ vid: vidAnon1, sess: 's_hoy', tipo: 'busqueda_lupa', term: 'qaxzmix', offsetSql: "INTERVAL '4 minutes 44 seconds'" });

        // Anónimo 2 (PC): busca qaxzchia + arma carrito sin cerrar + clic mapa (debe quedar oculto en Paraíso)
        await insEv({ vid: vidAnon2, sess: 's_pc', disp: 'PC', tipo: 'vista_tienda', offsetSql: "INTERVAL '3 minutes'" });
        await insEv({ vid: vidAnon2, sess: 's_pc', disp: 'PC', tipo: 'busqueda_lupa', term: 'qaxzchia', offsetSql: "INTERVAL '2 minutes 30 seconds'" });
        await insEv({ vid: vidAnon2, sess: 's_pc', disp: 'PC', tipo: 'carrito_agregar', ofertaId: ofertaParaiso.id, sku: ofertaParaiso.sku_nodo, prod: ofertaParaiso.nombre_oficial, offsetSql: "INTERVAL '2 minutes'" });
        await insEv({ vid: vidAnon2, sess: 's_pc', disp: 'PC', tipo: 'mapa_como_llegar_clic', offsetSql: "INTERVAL '1 minute'" });

        // Carrito real sin cerrar + carrito admin excluido
        await db.query(
            `INSERT INTO public.nodos_tienda_carritos_activos
               (visitor_id, nodo_id, rol_trafico, es_admin_gestor, es_simulacion, estado, unidades, subtotal, ultimo_paso_checkout, items_json, abierto_at, actualizado_at)
             VALUES
               ($1, 1, 'CLIENTE', false, false, 'ABANDONADO', 1, 19500, 'datos_entrega', $3::jsonb, NOW(), NOW()),
               ($2, 1, 'LAMDA_SUPERADMIN', true, false, 'EN_TIENDA', 3, 88888, 'pago', $3::jsonb, NOW(), NOW())`,
            [
                vidAnon2,
                vidSuper,
                JSON.stringify([{ oferta_id: ofertaParaiso.id, sku: ofertaParaiso.sku_nodo, nombre: ofertaParaiso.nombre_oficial, cantidad: 1, subtotal: 19500 }])
            ]
        );

        // Ruido que NO debe sumar nada
        await insEv({ vid: vidSuper, admin: true, rol: 'LAMDA_SUPERADMIN', tipo: 'vista_tienda' });
        await insEv({ vid: vidSuper, admin: true, rol: 'LAMDA_SUPERADMIN', tipo: 'busqueda_lupa', term: 'ruidoadmin' });
        await insEv({ vid: vidGestor, admin: true, rol: 'NODO_GESTOR', tipo: 'vista_tienda' });
        await insEv({ vid: vidBot, bot: true, rol: 'BOT', tipo: 'vista_tienda' });
        await insEv({ vid: vidSim, sim: true, rol: 'CLIENTE', tipo: 'vista_tienda' });
        await insEv({ vid: vidSim, sim: true, rol: 'CLIENTE', tipo: 'pedido_confirmado', codPed: `SIM-${tsTag}` });

        const postParaiso = await fetchActApi(nodoParaiso, 14);
        assert.strictEqual(postParaiso.nodo.mostrar_como_llegar, false, 'Paraíso no debe exponer mostrar_como_llegar');
        assert.strictEqual(postParaiso.dias.length, 14, 'En 14d debe devolver exactamente 14 días');
        const postParaiso7 = await fetchActApi(nodoParaiso, 7);
        assert.strictEqual(postParaiso7.dias.length, 7, 'En 7d debe devolver exactamente 7 días');

        // Verificar que no haya IPs ni User-Agents en la respuesta
        const rawJsonStr = JSON.stringify(postParaiso);
        assert.ok(!rawJsonStr.includes('190.0.0.1'), 'No debe filtrar ip_origen');
        assert.ok(!rawJsonStr.includes('QA-Agent'), 'No debe filtrar user_agent');
        assert.ok(!rawJsonStr.includes('ruidoadmin'), 'No debe incluir búsquedas de LAMDA_SUPERADMIN');

        // Verificar deltas exactos en resumen_periodo (14d)
        const dPers = postParaiso.resumen_periodo.personas_unicas - preParaiso.resumen_periodo.personas_unicas;
        const dReg = postParaiso.resumen_periodo.clientes_registrados_unicos - preParaiso.resumen_periodo.clientes_registrados_unicos;
        const dAnon = postParaiso.resumen_periodo.publico_general_unico - preParaiso.resumen_periodo.publico_general_unico;
        const dRec = postParaiso.resumen_periodo.personas_recurrentes_periodo - preParaiso.resumen_periodo.personas_recurrentes_periodo;
        const dBusq = postParaiso.resumen_periodo.busquedas_reales - preParaiso.resumen_periodo.busquedas_reales;
        const dPed = postParaiso.resumen_periodo.pedidos_confirmados - preParaiso.resumen_periodo.pedidos_confirmados;
        const dMonto = postParaiso.resumen_periodo.monto_pedidos - preParaiso.resumen_periodo.monto_pedidos;
        const dCarts = postParaiso.resumen_periodo.carritos_sin_cerrar_count - preParaiso.resumen_periodo.carritos_sin_cerrar_count;

        assert.strictEqual(dPers, 3, 'Delta personas únicas debe ser 3');
        assert.strictEqual(dReg, 1, 'Delta clientes registrados debe ser 1');
        assert.strictEqual(dAnon, 2, 'Delta público general debe ser 2');
        assert.strictEqual(dRec, 1, 'Delta recurrentes multi-día debe ser 1');
        assert.strictEqual(dBusq, 2, 'Delta búsquedas reales colapsadas debe ser 2');
        assert.strictEqual(dPed, 1, 'Delta pedidos confirmados debe ser 1 (excluye ANULADO y SIM)');
        assert.strictEqual(dMonto, 15000, 'Delta monto pedidos debe ser 15000');
        assert.strictEqual(dCarts, 1, 'Delta carritos sin cerrar debe ser 1 (excluye carrito admin)');
        assert.strictEqual(postParaiso.resumen_periodo.como_llegar_clics, 0, 'Como llegar debe ser 0 cuando permitir_retiro_nodo=false');

        // Verificar búsquedas de hoy en Paraíso: qaxzmix y qaxzchia presentes, qaxz / qaxzm ausentes
        const hoyTerminos = (postParaiso.hoy.top_busquedas || []).map(x => x.termino);
        assert.ok(hoyTerminos.includes('qaxzmix'), 'Debe aparecer término final qaxzmix');
        assert.ok(hoyTerminos.includes('qaxzchia'), 'Debe aparecer término qaxzchia');
        assert.ok(!hoyTerminos.includes('qaxz') && !hoyTerminos.includes('qaxzm'), 'Prefijos intermedios no deben aparecer');

        // Verificar producto con nombre oficial + nombre vidriera
        const prodMatch = (postParaiso.hoy.top_productos || []).find(p => p.sku === ofertaParaiso.sku_nodo);
        assert.ok(prodMatch, 'Debe aparecer el producto testeado');
        assert.strictEqual(prodMatch.nombre_oficial_lamda, ofertaParaiso.nombre_oficial);
        assert.strictEqual(prodMatch.nombre_vidriera, 'Vidriera QA Especial Almendra');
        console.log('✅ Caso 3A: Exactitud matemática, aislamiento, colapso lupa, exclusión ruido y producto Regla 7 OK.');

        // =====================================================================
        // CASO 4: Ágape (`id=41`, permitir_retiro_nodo=true) + Pulpha (`id=23`, modo_prueba=true)
        // =====================================================================
        const vidAgape = `qa_act_agape_${tsTag}`;
        visitorIdsLimpiar.push(vidAgape);
        await db.query(
            `INSERT INTO public.nodos_tienda_visitantes (visitor_id, primer_nodo_id, ultimo_nodo_id, es_admin_gestor, rol_trafico, es_simulacion)
             VALUES ($1, 41, 41, false, 'CLIENTE', false)`,
            [vidAgape]
        );
        const evAg1 = await db.query(
            `INSERT INTO public.nodos_tienda_eventos (created_at, nodo_id, nodo_slug, visitor_id, tipo_evento, es_admin_gestor, es_ia_bot, es_simulacion, rol_trafico)
             VALUES (NOW(), 41, 'agape', $1, 'mapa_como_llegar_clic', false, false, false, 'CLIENTE'),
                    (NOW(), 41, 'agape', $1, 'pwa_instalada', false, false, false, 'CLIENTE')
             RETURNING id`,
            [vidAgape]
        );
        evAg1.rows.forEach(r => eventoIdsLimpiar.push(Number(r.id)));

        const postAgape = await fetchActApi(nodoAgape, 7);
        assert.strictEqual(postAgape.nodo.mostrar_como_llegar, true, 'Ágape debe tener mostrar_como_llegar=true');
        assert.strictEqual(postAgape.resumen_periodo.como_llegar_clics - preAgape.resumen_periodo.como_llegar_clics, 1);
        assert.strictEqual(postAgape.resumen_periodo.pwa_instaladas - preAgape.resumen_periodo.pwa_instaladas, 1);

        // Pulpha en modo_prueba = true con evento y pedido simulado -> +0
        await db.query(`UPDATE public.nodos_maestro SET modo_prueba = true WHERE id = 23`);
        const vidPul = `qa_act_pul_${tsTag}`;
        visitorIdsLimpiar.push(vidPul);
        await db.query(
            `INSERT INTO public.nodos_tienda_visitantes (visitor_id, primer_nodo_id, ultimo_nodo_id, es_admin_gestor, rol_trafico, es_simulacion)
             VALUES ($1, 23, 23, false, 'CLIENTE', true)`,
            [vidPul]
        );
        const evPul = await db.query(
            `INSERT INTO public.nodos_tienda_eventos (created_at, nodo_id, nodo_slug, visitor_id, tipo_evento, es_admin_gestor, es_ia_bot, es_simulacion, rol_trafico)
             VALUES (NOW(), 23, 'pulpha', $1, 'vista_tienda', false, false, true, 'CLIENTE') RETURNING id`,
            [vidPul]
        );
        evPul.rows.forEach(r => eventoIdsLimpiar.push(Number(r.id)));

        const postPulpha = await fetchActApi(nodoPulpha, 7);
        assert.strictEqual(postPulpha.nodo.modo_prueba, true);
        assert.strictEqual(postPulpha.resumen_periodo.personas_unicas, prePulpha.resumen_periodo.personas_unicas, 'Simulaciones no deben sumar personas');
        assert.strictEqual(postPulpha.resumen_periodo.pedidos_confirmados, prePulpha.resumen_periodo.pedidos_confirmados, 'Simulaciones no deben sumar pedidos');
        console.log('✅ Caso 4: Ágape (Cómo llegar + PWA) y Pulpha (modo_prueba=true excluye simulaciones) OK.');

        // =====================================================================
        // CASO 5: UI Headless Chromium (`390x844` y `1280x800`) en Panel Gestor
        // =====================================================================
        browser = await puppeteer.launch({
            executablePath: CHROME_PATH,
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
        });

        // 5A. Paraíso Móvil 390x844 & Desktop 1280x800
        const ctxP = await browser.createBrowserContext();
        const pageP = await ctxP.newPage();
        conectarListenersPagina(pageP, PROD_URL, consoleErrors, pageErrors, httpErrors);
        await pageP.setUserAgent(MOBILE_UA);
        await pageP.setViewport({ width: 390, height: 844 });

        await pageP.goto(`${PROD_URL}/gestor/paraiso?t=${encodeURIComponent(nodoParaiso.gestor_token)}`, { waitUntil: 'networkidle2' });
        await pageP.waitForSelector('[data-testid="gestor-card-actividad"]', { timeout: 15000 });
        await verificarSinOverflow(pageP, 'gestor/paraiso portada 390x844');

        // Verificar orden: debajo de btn-portada-difundir-tienda y arriba de gestor-card-postventa
        const posOk = await pageP.evaluate(() => {
            const btnDif = document.querySelector('[data-testid="btn-portada-difundir-tienda"]');
            const cardAct = document.querySelector('[data-testid="gestor-card-actividad"]');
            const cardPv = document.querySelector('[data-testid="gestor-card-postventa"]');
            if (!btnDif || !cardAct || !cardPv) return false;
            return (btnDif.compareDocumentPosition(cardAct) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
                && (cardAct.compareDocumentPosition(cardPv) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
        });
        assert.strictEqual(posOk, true, 'La tarjeta Actividad debe ubicarse entre Difundir y Opiniones/Reclamos');

        // Abrir menú hamburguesa y verificar ítem espejo
        await pageP.click('#btn-gestor-menu');
        await pageP.waitForSelector('[data-testid="menu-item-actividad"]', { timeout: 5000 });
        await pageP.click('[data-testid="menu-item-actividad"]');
        await pageP.waitForSelector('[data-testid="act-kpi-grid"]', { timeout: 10000 });
        await verificarSinOverflow(pageP, 'gestor/paraiso #actividad 7d 390x844');

        const paraisoDom7d = await pageP.evaluate(() => {
            const bodyTxt = document.body.innerText || '';
            return {
                hasComoLlegar: Boolean(document.querySelector('[data-testid="act-badge-como-llegar"]')),
                hasBannerPrueba: Boolean(document.querySelector('[data-testid="act-banner-modo-prueba"]')),
                totalFilasDias: document.querySelectorAll('[data-testid^="act-dia-btn-"], [data-testid^="act-dia-cero-"]').length,
                tieneClienteQa: bodyTxt.includes('Cliente QA Verificado'),
                tieneVidriera: bodyTxt.includes('Vidriera QA Especial Almendra'),
                tieneQaxzmix: bodyTxt.includes('qaxzmix'),
                tienePrefijoIntermedio: /\b"qaxz"\b/.test(bodyTxt) || /\b"qaxzm"\b/.test(bodyTxt)
            };
        });
        assert.strictEqual(paraisoDom7d.hasComoLlegar, false, 'Paraíso no debe mostrar badge Cómo llegar');
        assert.strictEqual(paraisoDom7d.hasBannerPrueba, false, 'Paraíso en vivo no debe mostrar banner Modo Prueba');
        assert.strictEqual(paraisoDom7d.totalFilasDias, 7, 'Vista 7 días debe renderizar exactamente 7 filas');
        assert.strictEqual(paraisoDom7d.tieneClienteQa, true, 'Debe mostrar cliente registrado del día');
        assert.strictEqual(paraisoDom7d.tieneVidriera, true, 'Debe mostrar "En tu tienda: Vidriera QA Especial Almendra"');
        assert.strictEqual(paraisoDom7d.tieneQaxzmix, true, 'Debe mostrar búsqueda colapsada qaxzmix');
        assert.strictEqual(paraisoDom7d.tienePrefijoIntermedio, false, 'No debe mostrar prefijos intermedios en DOM');

        // Cambiar a tab 14 días -> 14 filas y desktop 1280x800 sin overflow
        await pageP.click('[data-testid="act-tab-14d"]');
        await pageP.waitForFunction(() => !GSTATE.actividadCargando && document.querySelectorAll('[data-testid^="act-dia-btn-"], [data-testid^="act-dia-cero-"]').length === 14, { timeout: 10000 });
        await verificarSinOverflow(pageP, 'gestor/paraiso #actividad 14d 390x844');

        // Cambiar a tab Hoy
        await pageP.click('[data-testid="act-tab-hoy"]');
        await pageP.waitForSelector('[data-testid="act-dia-hoy-activo"]', { timeout: 8000 });
        await verificarSinOverflow(pageP, 'gestor/paraiso #actividad hoy 390x844');

        await pageP.setViewport({ width: 1280, height: 800 });
        await pageP.click('[data-testid="act-tab-7d"]');
        await pageP.waitForFunction(() => !GSTATE.actividadCargando && document.querySelectorAll('[data-testid^="act-dia-btn-"], [data-testid^="act-dia-cero-"]').length === 7, { timeout: 10000 });
        await verificarSinOverflow(pageP, 'gestor/paraiso #actividad 7d 1280x800');
        await ctxP.close();
        console.log('✅ Caso 5A: UI Panel Gestor Paraíso (390x844 y 1280x800, 7d/14d/Hoy, Regla 7) OK.');

        // 5B. Ágape (#actividad en 390x844 -> badge Cómo llegar visible)
        const ctxA = await browser.createBrowserContext();
        const pageA = await ctxA.newPage();
        conectarListenersPagina(pageA, PROD_URL, consoleErrors, pageErrors, httpErrors);
        await pageA.setUserAgent(MOBILE_UA);
        await pageA.setViewport({ width: 390, height: 844 });
        await pageA.goto(`${PROD_URL}/gestor/agape?t=${encodeURIComponent(nodoAgape.gestor_token)}#actividad`, { waitUntil: 'networkidle2' });
        await pageA.waitForSelector('[data-testid="act-badge-como-llegar"]', { timeout: 15000 });
        await verificarSinOverflow(pageA, 'gestor/agape #actividad 390x844');
        const agapeBadges = await pageA.evaluate(() => ({
            comoLlegarTxt: document.querySelector('[data-testid="act-badge-como-llegar"]')?.innerText || '',
            pwaTxt: document.querySelector('[data-testid="act-badge-pwa"]')?.innerText || ''
        }));
        assert.ok(agapeBadges.comoLlegarTxt.includes('Cómo llegar'), 'Ágape debe mostrar badge Cómo llegar');
        assert.ok(agapeBadges.pwaTxt.includes('Acceso directo'), 'Ágape debe mostrar badge Acceso directo');
        await ctxA.close();
        console.log('✅ Caso 5B: UI Panel Gestor Ágape (Cómo llegar + Acceso directo visibles) OK.');

        // 5C. Pulpha (modo_prueba=true -> tarjeta visible en portada + banner Modo Prueba en #actividad)
        const ctxM = await browser.createBrowserContext();
        const pageM = await ctxM.newPage();
        conectarListenersPagina(pageM, PROD_URL, consoleErrors, pageErrors, httpErrors);
        await pageM.setUserAgent(MOBILE_UA);
        await pageM.setViewport({ width: 390, height: 844 });
        await pageM.goto(`${PROD_URL}/gestor/pulpha?t=${encodeURIComponent(nodoPulpha.gestor_token)}`, { waitUntil: 'networkidle2' });
        await pageM.waitForSelector('[data-testid="gestor-card-actividad"]', { timeout: 15000 });
        await verificarSinOverflow(pageM, 'gestor/pulpha portada modo_prueba 390x844');
        await pageM.click('[data-testid="gestor-card-actividad"]');
        await pageM.waitForSelector('[data-testid="act-banner-modo-prueba"]', { timeout: 10000 });
        await verificarSinOverflow(pageM, 'gestor/pulpha #actividad modo_prueba 390x844');
        const bannerTxt = await pageM.$eval('[data-testid="act-banner-modo-prueba"]', el => el.innerText || '');
        assert.ok(bannerTxt.includes('Tienda en Modo Prueba'), 'Debe mostrar el banner de Modo Prueba');
        await ctxM.close();
        console.log('✅ Caso 5C: UI Panel Gestor Pulpha (Modo Prueba tarjeta + banner) OK.');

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
        if (startedProd && prodProc) {
            try { prodProc.kill(); } catch (_) {}
        }
        if (startedLog && logProc) {
            try { logProc.kill(); } catch (_) {}
        }

        // Restaurar configuración modificada en oferta y nodo Pulpha
        await db.query(
            `UPDATE public.nodos_ofertas_gestor SET nombre_vidriera_personalizado = $1 WHERE id = $2`,
            [origNombreVidriera, ofertaParaiso.id]
        ).catch(() => {});
        await db.query(
            `UPDATE public.nodos_maestro SET modo_prueba = $1 WHERE id = 23`,
            [origPulphaModoPrueba]
        ).catch(() => {});

        if (pedidoIdsLimpiar.length > 0) {
            await db.query('DELETE FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])', [pedidoIdsLimpiar]).catch(() => {});
        }
        if (eventoIdsLimpiar.length > 0) {
            await db.query('DELETE FROM public.nodos_tienda_eventos WHERE id = ANY($1::bigint[])', [eventoIdsLimpiar]).catch(() => {});
        }
        if (visitorIdsLimpiar.length > 0) {
            await db.query('DELETE FROM public.nodos_tienda_carritos_activos WHERE visitor_id = ANY($1::text[])', [visitorIdsLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.nodos_tienda_eventos WHERE visitor_id = ANY($1::text[])', [visitorIdsLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.nodos_tienda_visitantes WHERE visitor_id = ANY($1::text[])', [visitorIdsLimpiar]).catch(() => {});
        }
        if (vecinoIdsLimpiar.length > 0) {
            await db.query('DELETE FROM public.nodos_vecinos WHERE id = ANY($1::int[])', [vecinoIdsLimpiar]).catch(() => {});
        }

        if (!tryError) {
            const post = await capturarBaselineTablas();
            for (const k of Object.keys(baseline)) {
                assert.strictEqual(post[k], baseline[k], `Cleanup incompleto en ${k}: esperado ${baseline[k]}, actual ${post[k]}`);
            }
            console.log('✅ Cleanup 100% exacto en etiquetas_pruebas verificado.');
        }
        await db.end().catch(() => {});
    }
}

run()
    .then(() => {
        console.log('🎉 QA VISUAL ACTIVIDAD DIARIA GESTOR COMPLETADO CON ÉXITO.');
        process.exit(0);
    })
    .catch((err) => {
        console.error('❌ FALLÓ QA VISUAL ACTIVIDAD DIARIA GESTOR:', err);
        process.exit(1);
    });
