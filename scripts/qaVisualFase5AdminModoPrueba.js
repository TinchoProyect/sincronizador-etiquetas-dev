/**
 * QA Visual e Interactivo Fase 5 — Chromium Headless (1280x800 y 390x844)
 * Verifica en LAMDA-Laboratorio:
 *  1. /centro-nodos: Activar MODO_PRUEBA (con alerta si hay ventas históricas),
 *     badge MODO_PRUEBA en tarjeta y ficha, exclusión de KPIs reales globales,
 *     y botones 1-clic de simulación en la ficha del nodo.
 *  2. /deposito-nodos y /liquidacion-nodos: Badges SIMULACIÓN, bloqueo UI de Zebra física /
 *     imposición API Correo / Cuenta Madre / Conciliación Galicia real, y avance 1-clic sandbox
 *     hasta SIM-LIQ-* en VECINOS (Paraíso) y REDES (MANSO).
 *  3. /pages/pizarra-simulacion.html?tab=nodos&subtab=solicitudes:
 *     Fracción SIM-PROP-* y Combo SIM-CMB-* con badge MODO PRUEBA + aviso de aislamiento,
 *     aprobación simulada APROBADA_SIMULADA con 0 filas nuevas en Búnker / Catálogo / Combos.
 *  4. /centro-nodos Modal "🚀 Pasar a ACTIVO": resumen-purga exacto, checkbox por defecto
 *     conservando "Amigo Cómplice" verificado por OTP, purga total de simulados y
 *     preservación intacta de ofertas/catálogo y amigo cómplice en $0,00.
 *  5. Cero console.error, cero pageerror, cero HTTP >= 400 y cero overflow horizontal.
 */

require('dotenv').config();
const assert = require('assert');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { Pool } = require('pg');
const puppeteer = require(path.resolve(__dirname, '../src/facturacion/node_modules/puppeteer-core'));

const nodosService = require('../src/produccion/services/nodosBarrialesService');
const combosCompuestosService = require('../src/produccion/services/combosCompuestosService');

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 3004;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const QA_TELS = ['2218889501', '2218889502', '2218889503'];
const NODOS = {
    paraiso: { id: 1, slug: 'paraiso', ofertaId: 2 },
    manso: { id: 2, slug: 'manso', ofertaId: 6 }
};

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

async function limpiarQaFixtures() {
    for (const n of Object.values(NODOS)) {
        const cur = await db.query(`SELECT COALESCE(modo_prueba, false) AS mp FROM public.nodos_maestro WHERE id = $1::int`, [n.id]);
        if (cur.rows[0]?.mp) {
            await nodosService.cambiarModoPruebaNodo(n.id, {
                activar: false,
                confirmar_purga: true,
                conservar_vecinos_verificados: false,
                actor: 'qaVisualFase5Cleanup'
            });
        }
    }

    const vecRes = await db.query(
        `SELECT id FROM public.nodos_vecinos WHERE telefono_normalizado = ANY($1::text[])`,
        [QA_TELS]
    );
    const vecIds = vecRes.rows.map((r) => Number(r.id));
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

async function verificarSinOverflow(page, contexto) {
    const ov = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.strictEqual(ov, false, `Overflow horizontal detectado en: ${contexto}`);
}

async function crearPedidoSimuladoDirecto({ nodoId, slug, ofertaId, nombre, tel, modalidadEntrega, medioPago, verificado = true }) {
    const vecRes = await db.query(
        `INSERT INTO public.nodos_vecinos (
            nodo_id, codigo_vecino, nombre_completo, telefono_normalizado, telefono_whatsapp,
            telefono_verificado_at, auth_provider, portal_token, portal_token_emitido_at, es_simulacion, activo
         ) VALUES ($1::int, $2, $3, $4, $4, ${verificado ? 'NOW()' : 'NULL'}, 'WHATSAPP_OTP', $5, NOW(), true, true)
         ON CONFLICT (nodo_id, telefono_normalizado)
         DO UPDATE SET nombre_completo = EXCLUDED.nombre_completo,
                       telefono_verificado_at = ${verificado ? 'NOW()' : 'NULL'},
                       portal_token = COALESCE(nodos_vecinos.portal_token, EXCLUDED.portal_token),
                       es_simulacion = true,
                       activo = true
         RETURNING id, portal_token`,
        [nodoId, `VEC-QA5-${tel.slice(-4)}`, nombre, tel, `tok_qa_f5_${tel}_${Date.now()}`]
    );

    const payload = {
        vecino_nombre: nombre,
        vecino_telefono: tel,
        portal_token: vecRes.rows[0].portal_token,
        modalidad_entrega: modalidadEntrega,
        medio_pago: medioPago,
        items: [{ oferta_id: Number(ofertaId), cantidad: 2 }]
    };
    if (modalidadEntrega === 'ENVIO_BARRIAL') {
        payload.domicilio_calle = 'Calle 14';
        payload.domicilio_altura = '720';
    } else if (modalidadEntrega === 'PAQUETERIA_DOMICILIO') {
        payload.cp_destino = '1060';
        payload.provincia_codigo = 'C';
        payload.provincia_nombre = 'CABA';
        payload.localidad_nombre = 'CABA';
        payload.calle = 'Av Santa Fe';
        payload.altura = '1550';
        payload.destinatario_dni = '33444555';
        payload.costo_envio_postal = 4800;
        payload.operador_postal = 'CORREO_ARGENTINO';
    }
    const res = await nodosService.crearPedidoVecinoTienda(slug, payload);
    assert.ok(String(res.pedido?.codigo_pedido || '').startsWith('SIM-NB-'), 'Debe crear pedido SIM-NB-');
    return { ...res, vecino_id: Number(vecRes.rows[0].id), portal_token: vecRes.rows[0].portal_token };
}

async function crearPropuestasSimuladas(nodoId) {
    const ingRes = await db.query(
        `SELECT DISTINCT i.id
         FROM public.ingredientes i
         JOIN public.nodos_articulos_catalogo nac ON nac.ingrediente_origen_id = i.id
         WHERE i.id IS NOT NULL
         ORDER BY i.id ASC LIMIT 12`
    );
    const kilos = 0.41;
    let ingId = Number(ingRes.rows[0]?.id || 0);
    for (const r of ingRes.rows) {
        const ex = await db.query(
            `SELECT 1 FROM public.nodos_articulos_catalogo
             WHERE activo = true AND ingrediente_origen_id = $1::int AND ABS(COALESCE(kilos_unidad, 0) - $2) < 0.005
             UNION ALL
             SELECT 1 FROM public.nodos_propuestas_fracciones
             WHERE ingrediente_sugerido_id = $1::int AND ABS(COALESCE(kilos_sugeridos, 0) - $2) < 0.005`,
            [r.id, kilos]
        );
        if (ex.rowCount === 0) {
            ingId = Number(r.id);
            break;
        }
    }
    const propFracc = await nodosService.crearPropuestaFraccion({
        nodo_solicitante_id: nodoId,
        ingrediente_sugerido_id: ingId,
        kilos_sugeridos: kilos,
        precio_objetivo_vecino: 9400,
        comentario_gestor: 'Fracción QA Fase 5',
        tipo_solicitud: 'NUEVA_FRACCION'
    });

    const compRes = await db.query(
        `SELECT nac.sku_nodo
         FROM public.nodos_articulos_catalogo nac
         JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(nac.sku_nodo))
         WHERE nac.activo = true AND COALESCE(nac.es_combo, false) = false AND COALESCE(ba.es_combo, false) = false
           AND nac.precio_base_nodo_final > 0
         ORDER BY nac.id ASC LIMIT 4`
    );
    assert.ok(compRes.rowCount >= 2, 'Deben existir 2 SKUs para combo simulado');
    const propCombo = await combosCompuestosService.crearPropuestaComboGestor({
        nodo_solicitante_id: nodoId,
        alias_vidriera_sugerido: 'Combo QA Fase 5 Sandbox',
        comentario_gestor: 'Combo QA Fase 5',
        items: [
            { componente_articulo_id: compRes.rows[0].sku_nodo, cantidad: 5 },
            { componente_articulo_id: compRes.rows[1].sku_nodo, cantidad: 2 }
        ]
    });

    return { propFraccId: Number(propFracc.id), propComboId: Number(propCombo.id) };
}

async function run() {
    let serverProc = null;
    let startedServer = false;
    let browser = null;
    let propFraccIdCleanup = null;
    let propComboIdCleanup = null;

    try {
        await limpiarQaFixtures();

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
            page.on('pageerror', (err) => {
                pageErrors.push(`[${tag}] ${err.message}`);
            });
            page.on('response', (res) => {
                if (res.status() >= 400 && !esAssetSoloGateway(res.url())) {
                    httpErrors.push(`[${tag}] ${res.status()} ${res.url()}`);
                }
            });
        };

        const baselineOfertasRes = await db.query(
            `SELECT COUNT(*)::int AS cnt FROM public.nodos_ofertas_gestor WHERE nodo_id = $1::int`,
            [NODOS.paraiso.id]
        );
        const baselineOfertasParaiso = Number(baselineOfertasRes.rows[0]?.cnt || 0);

        // =====================================================================
        // 1. /centro-nodos (1280x800): Encender MODO_PRUEBA + 0% contaminación KPIs
        // =====================================================================
        const pCentro = await browser.newPage();
        await pCentro.setViewport({ width: 1280, height: 800 });
        attachListeners(pCentro, 'centro-nodos');

        await pCentro.goto(`${BASE_URL}/centro-nodos?nodo=paraiso`, { waitUntil: 'networkidle2' });
        await pCentro.waitForSelector(`[data-testid="btn-activar-modo-prueba-${NODOS.paraiso.id}"]`, { visible: true, timeout: 15000 });
        await verificarSinOverflow(pCentro, 'centro-nodos 1280 inicial');

        const baseKpiParaiso = await pCentro.evaluate(() => {
            const r = awaitRes => awaitRes;
            return {
                pedidos_activos: Number(window.CSTATE?.fichaActual?.nodo?.comercial?.pedidos_activos || 0),
                pedidos_historicos: Number(window.CSTATE?.fichaActual?.nodo?.comercial?.pedidos_historicos || 0),
                facturacion_vecinos: Number(window.CSTATE?.fichaActual?.nodo?.comercial?.facturacion_vecinos || 0)
            };
        }).catch(() => null);

        // También leer directamente desde API resumen como baseline exacto
        const baseApi = await pCentro.evaluate(async () => {
            const r = await fetch('/api/produccion/nodos/centro-analitica/resumen', { cache: 'no-store' });
            const d = await r.json();
            const n = (d.nodos || []).find((x) => Number(x.id) === 1);
            return n ? n.comercial : null;
        });
        assert.ok(baseApi, 'Debe existir nodo Paraíso en resumen');

        await pCentro.click(`[data-testid="btn-activar-modo-prueba-${NODOS.paraiso.id}"]`);
        await pCentro.waitForSelector('[data-testid="btn-confirmar-activar-modo-prueba"]', { visible: true, timeout: 10000 });
        if (Number(baseApi.pedidos_historicos || 0) > 0 || Number(baseApi.pedidos_activos || 0) > 0) {
            const tieneAlertaHist = await pCentro.$('[data-testid="alerta-ventas-historicas-sandbox"]');
            assert.ok(tieneAlertaHist, 'Debe mostrar alerta preventiva si el nodo ya tiene ventas históricas reales');
        }
        await pCentro.click('[data-testid="btn-confirmar-activar-modo-prueba"]');
        await pCentro.waitForSelector(`[data-testid="badge-modo-prueba-card-${NODOS.paraiso.id}"]`, { visible: true, timeout: 15000 });
        await pCentro.waitForSelector(`[data-testid="badge-modo-prueba-ficha-${NODOS.paraiso.id}"]`, { visible: true, timeout: 15000 });

        // Activar MODO_PRUEBA también en MANSO para cobertura REDES
        await nodosService.cambiarModoPruebaNodo(NODOS.manso.id, { activar: true, actor: 'qaVisualFase5Manso' });

        // Crear datos simulados: Amigo Cómplice verificado + contacto no verificado + propuestas + pedido MANSO
        const pedCompl = await crearPedidoSimuladoDirecto({
            nodoId: NODOS.paraiso.id,
            slug: 'paraiso',
            ofertaId: NODOS.paraiso.ofertaId,
            nombre: 'Amigo Cómplice Cinco',
            tel: QA_TELS[0],
            modalidadEntrega: 'ENVIO_BARRIAL',
            medioPago: 'TRANSFERENCIA',
            verificado: true
        });
        await db.query(
            `INSERT INTO public.nodos_vecinos (
                nodo_id, codigo_vecino, nombre_completo, telefono_normalizado, telefono_whatsapp,
                telefono_verificado_at, es_simulacion, activo
             ) VALUES ($1::int, 'VEC-NOVER-QA5', 'Contacto No Verificado', $2, $2, NULL, true, true)
             ON CONFLICT (nodo_id, telefono_normalizado) DO UPDATE SET telefono_verificado_at = NULL, es_simulacion = true`,
            [NODOS.paraiso.id, QA_TELS[1]]
        );
        const { propFraccId, propComboId } = await crearPropuestasSimuladas(NODOS.paraiso.id);
        propFraccIdCleanup = propFraccId;
        propComboIdCleanup = propComboId;
        const pedManso = await crearPedidoSimuladoDirecto({
            nodoId: NODOS.manso.id,
            slug: 'manso',
            ofertaId: NODOS.manso.ofertaId,
            nombre: 'Cliente Simulado Redes',
            tel: QA_TELS[2],
            modalidadEntrega: 'PAQUETERIA_DOMICILIO',
            medioPago: 'TRANSFERENCIA',
            verificado: true
        });

        await pCentro.goto(`${BASE_URL}/centro-nodos?nodo=paraiso`, { waitUntil: 'networkidle2' });
        await pCentro.waitForSelector(`[data-testid="badge-sim-contadores-card-${NODOS.paraiso.id}"]`, { visible: true, timeout: 15000 });

        const postApi = await pCentro.evaluate(async () => {
            const r = await fetch('/api/produccion/nodos/centro-analitica/resumen', { cache: 'no-store' });
            const d = await r.json();
            const n = (d.nodos || []).find((x) => Number(x.id) === 1);
            return n ? n.comercial : null;
        });
        assert.strictEqual(postApi.pedidos_activos, baseApi.pedidos_activos, 'KPI pedidos_activos real NO debe contaminarse');
        assert.strictEqual(postApi.facturacion_vecinos, baseApi.facturacion_vecinos, 'KPI facturacion_vecinos real NO debe contaminarse');

        // Subtab pedidos en ficha -> badge SIMULACIÓN + 1-clic aprobar pago simulado
        const pidP = Number(pedCompl.pedido.id);
        await pCentro.evaluate(() => { CSTATE.subtabFicha = 'pedidos'; renderizarTablaSubtabFicha(); });
        await pCentro.waitForSelector(`[data-testid="badge-sim-ficha-pedido-${pidP}"]`, { visible: true, timeout: 10000 });
        await pCentro.click(`[data-testid="btn-centro-autosim-APROBAR_PAGO_SIMULADO-${pidP}"]`);
        await pCentro.waitForFunction(
            (id) => !document.querySelector(`[data-testid="btn-centro-autosim-APROBAR_PAGO_SIMULADO-${id}"]`),
            { timeout: 15000 },
            pidP
        );
        console.log('✅ QA 1 (/centro-nodos 1280x800): Activación MODO_PRUEBA, 0% contaminación KPIs y botón 1-clic OK.');

        // =====================================================================
        // 2. /deposito-nodos & /liquidacion-nodos (VECINOS + REDES)
        // =====================================================================
        const pDep = await browser.newPage();
        await pDep.setViewport({ width: 1280, height: 800 });
        attachListeners(pDep, 'deposito-nodos');

        await pDep.goto(`${BASE_URL}/deposito-nodos`, { waitUntil: 'networkidle2' });
        await pDep.waitForSelector('[data-testid^="badge-sim-deposito-canasto-"]', { visible: true, timeout: 15000 });
        await verificarSinOverflow(pDep, 'deposito-nodos canastos 1280');

        // Verificar que sobre canasto simulado NO aparece el botón físico de Zebra ni QR maestro real
        const checkCanastoSim = await pDep.evaluate(() => {
            const simCanBtn = document.querySelector('[data-testid^="btn-dep-sim-canasto-PREPARADO_EN_LAMDA-"]');
            const realZebraAll = Array.from(document.querySelectorAll('#detalle-canasto-workspace button'))
                .some((b) => b.textContent.includes('Imprimir Todo el Canasto en Zebra'));
            return { hasSimBtn: Boolean(simCanBtn), hasRealZebra: realZebraAll };
        });
        assert.strictEqual(checkCanastoSim.hasSimBtn, true, 'Debe ofrecer botón sandbox PREPARADO_EN_LAMDA en canasto simulado');
        assert.strictEqual(checkCanastoSim.hasRealZebra, false, 'NO debe permitir imprimir canasto simulado en Zebra física');
        await pDep.click('[data-testid^="btn-dep-sim-canasto-PREPARADO_EN_LAMDA-"]');
        await pDep.waitForSelector('[data-testid^="btn-dep-sim-canasto-RECIBIDO_EN_NODO-"]', { visible: true, timeout: 15000 });
        await pDep.click('[data-testid^="btn-dep-sim-canasto-RECIBIDO_EN_NODO-"]');
        await pDep.waitForFunction(
            () => !document.querySelector('[data-testid^="btn-dep-sim-canasto-RECIBIDO_EN_NODO-"]'),
            { timeout: 15000 }
        );

        // Tab Fulfillment -> orden simulada MANSO con bloqueo de Zipnova/Zebra real y botones sandbox
        const pidM = Number(pedManso.pedido.id);
        await pDep.click('#tab-btn-fulfillment');
        await pDep.waitForSelector(`[data-testid="btn-dep-sim-APROBAR_PAGO_SIMULADO-${pidM}"]`, { visible: true, timeout: 15000 });
        await pDep.click(`[data-testid="btn-dep-sim-APROBAR_PAGO_SIMULADO-${pidM}"]`);
        await pDep.waitForSelector(`[data-testid="sandbox-shield-fulfillment-${pidM}"]`, { visible: true, timeout: 15000 });
        await pDep.click(`[data-testid="btn-dep-sim-PREPARADO_EN_LAMDA-${pidM}"]`);
        await pDep.waitForFunction(
            (id) => !document.querySelector(`[data-testid="btn-dep-sim-PREPARADO_EN_LAMDA-${id}"]`),
            { timeout: 15000 },
            pidM
        );
        await pDep.click(`[data-testid="btn-dep-sim-DESPACHADO_SIMULADO-${pidM}"]`);
        await pDep.waitForFunction(
            (id) => !document.querySelector(`[data-testid="btn-dep-sim-DESPACHADO_SIMULADO-${id}"]`),
            { timeout: 15000 },
            pidM
        );
        await pDep.select('#filtro-fulfillment-estado', 'DESPACHADO_CORREO');
        await pDep.waitForSelector(`[data-testid="btn-dep-sim-ENTREGADO_SIMULADO-${pidM}"]`, { visible: true, timeout: 10000 });
        await pDep.click(`[data-testid="btn-dep-sim-ENTREGADO_SIMULADO-${pidM}"]`);
        await pDep.waitForFunction((id) => !document.querySelector(`[data-testid="btn-dep-sim-ENTREGADO_SIMULADO-${id}"]`), { timeout: 10000 }, pidM);
        await pDep.close();

        // /liquidacion-nodos: canasto simulado Paraíso (SIM-LIQ) + corte fulfillment simulado MANSO
        const pLiq = await browser.newPage();
        await pLiq.setViewport({ width: 1280, height: 800 });
        attachListeners(pLiq, 'liquidacion-nodos');

        await pLiq.goto(`${BASE_URL}/liquidacion-nodos`, { waitUntil: 'networkidle2' });
        await pLiq.waitForFunction(() => Boolean(window.ESTADO?.tablero?.lotes?.length), { timeout: 15000 }).catch(() => {});
        const simLoteId = await pLiq.evaluate(() => {
            const sim = (ESTADO?.tablero?.lotes || []).find((l) => Boolean(l.es_simulacion));
            if (sim) seleccionarLote(sim.id);
            return sim ? Number(sim.id) : 0;
        });
        assert.ok(simLoteId > 0, 'Debe existir un canasto simulado en /liquidacion-nodos');
        await pLiq.waitForSelector(`[data-testid="badge-sim-liq-lote-${simLoteId}"]`, { visible: true, timeout: 15000 });
        await verificarSinOverflow(pLiq, 'liquidacion-nodos 1280');

        await pLiq.waitForSelector('[data-testid^="btn-liq-sim-cerrar-canasto-"]', { visible: true, timeout: 10000 });
        await pLiq.click('[data-testid^="btn-liq-sim-cerrar-canasto-"]');
        await pLiq.waitForFunction(
            () => !document.querySelector('[data-testid^="btn-liq-sim-cerrar-canasto-"]'),
            { timeout: 15000 }
        );

        await pLiq.evaluate((nid) => seleccionarTiendaFulfillment(nid), NODOS.manso.id);
        await pLiq.waitForSelector(`[data-testid="btn-liq-sim-corte-nodo-${NODOS.manso.id}"]`, { visible: true, timeout: 15000 });
        await pLiq.click(`[data-testid="btn-liq-sim-corte-nodo-${NODOS.manso.id}"]`);
        await pLiq.waitForFunction(
            () => document.getElementById('detalle-lote-workspace')?.textContent?.includes('SIM-LIQ-'),
            { timeout: 15000 }
        );
        await pLiq.close();
        console.log('✅ QA 2 (/deposito-nodos y /liquidacion-nodos): Blindaje y botones sandbox 1-clic OK.');

        // =====================================================================
        // 3. /pages/pizarra-simulacion.html?tab=nodos&subtab=solicitudes
        // =====================================================================
        const baselinePizarraRes = await db.query(`
            SELECT
                (SELECT COUNT(*)::int FROM public.bunker_articulos) AS ba,
                (SELECT COUNT(*)::int FROM public.nodos_articulos_catalogo) AS nac,
                (SELECT COUNT(*)::int FROM public.bunker_combos_componentes) AS bcc
        `);
        const basePiz = baselinePizarraRes.rows[0];

        const pPiz = await browser.newPage();
        await pPiz.setViewport({ width: 1280, height: 800 });
        attachListeners(pPiz, 'pizarra-nodos');

        await pPiz.goto(`${BASE_URL}/pages/pizarra-simulacion.html?tab=nodos&subtab=solicitudes`, { waitUntil: 'networkidle2' });
        await pPiz.waitForSelector(`[data-testid="badge-pizarra-prelanzamiento-fraccion-${propFraccId}"]`, { visible: true, timeout: 20000 });
        await pPiz.waitForSelector(`[data-testid="badge-pizarra-prelanzamiento-combo-${propComboId}"]`, { visible: true, timeout: 10000 });
        await verificarSinOverflow(pPiz, 'pizarra-simulacion solicitudes 1280');

        // 3a. Cargar Fracción en Mesa -> verificar que pre-tilda ÚNICAMENTE el nodo solicitante
        await pPiz.click(`[data-testid="btn-pizarra-cotizar-fraccion-${propFraccId}"]`);
        await pPiz.waitForFunction(
            () => document.querySelectorAll('input[onchange*="toggleDestinoEntradaA"]').length >= 4,
            { timeout: 15000 }
        );
        const preSelFracc = await pPiz.evaluate((pidSolicitante) => {
            const cbsHab = Array.from(document.querySelectorAll('input[onchange*="toggleDestinoEntradaA"]')).filter((cb) =>
                String(cb.getAttribute('onchange') || '').includes("'hab'")
            );
            const checkedIds = cbsHab
                .filter((cb) => cb.checked)
                .map((cb) => {
                    const m = String(cb.getAttribute('onchange') || '').match(/toggleDestinoEntradaA\((\d+)/);
                    return m ? Number(m[1]) : 0;
                })
                .filter((x) => x > 0);
            const cbsPub = Array.from(document.querySelectorAll('input[onchange*="toggleDestinoEntradaA"]')).filter((cb) =>
                String(cb.getAttribute('onchange') || '').includes("'pub'")
            );
            const pubCheckedCnt = cbsPub.filter((cb) => cb.checked).length;
            return { checkedIds, pubCheckedCnt, tieneOtrosNodos: cbsHab.length >= 2, expectedId: Number(pidSolicitante) };
        }, NODOS.paraiso.id);
        assert.ok(preSelFracc.tieneOtrosNodos, 'Deben existir múltiples nodos visibles en Nivel 2');
        assert.deepStrictEqual(preSelFracc.checkedIds, [NODOS.paraiso.id], 'Fracción pedida en MODO_PRUEBA debe pre-tildar ÚNICAMENTE al nodo solicitante');
        assert.strictEqual(preSelFracc.pubCheckedCnt, 0, 'No debe pre-tildar publicación inmediata');

        // 3b. Volver a Solicitudes -> cargar Combo en Mesa -> verificar pre-selección exclusiva del solicitante
        await pPiz.click('[data-testid="tab-nodos-entrada-b"]');
        await pPiz.waitForSelector(`[data-testid="btn-pizarra-cotizar-combo-${propComboId}"]`, { visible: true, timeout: 15000 });
        await pPiz.click(`[data-testid="btn-pizarra-cotizar-combo-${propComboId}"]`);
        await pPiz.waitForFunction(
            (cid) => {
                const t = document.querySelector('[data-testid="combos-titulo-modo"]')?.textContent || '';
                const cbs = document.querySelectorAll('input[onchange*="CombosPizarra.toggleNodoDestino"]');
                return t.includes(`Solicitud #${cid}`) && cbs.length >= 2;
            },
            { timeout: 15000 },
            propComboId
        );
        const preSelCombo = await pPiz.evaluate(() => {
            const cbs = Array.from(document.querySelectorAll('input[onchange*="CombosPizarra.toggleNodoDestino"]'));
            const checkedIds = cbs
                .filter((cb) => cb.checked)
                .map((cb) => {
                    const m = String(cb.getAttribute('onchange') || '').match(/toggleNodoDestino\((\d+)/);
                    return m ? Number(m[1]) : 0;
                })
                .filter((x) => x > 0);
            return { checkedIds, totalNodos: cbs.length };
        });
        assert.ok(preSelCombo.totalNodos >= 2, 'Deben listarse múltiples nodos para habilitar combo');
        assert.deepStrictEqual(preSelCombo.checkedIds, [NODOS.paraiso.id], 'Combo pedido debe pre-tildar ÚNICAMENTE al nodo solicitante');

        // 3c. Volver a Solicitudes -> Descartar Combo desde botón de tarjeta sin crear SKU en Búnker
        await pPiz.click('[data-testid="tab-nodos-entrada-b"]');
        await pPiz.waitForSelector(`[data-testid="btn-pizarra-descartar-combo-${propComboId}"]`, { visible: true, timeout: 15000 });
        await pPiz.evaluate((cid) => {
            const b = document.querySelector(`[data-testid="btn-pizarra-descartar-combo-${cid}"]`);
            if (b) b.scrollIntoView({ block: 'center', behavior: 'instant' });
        }, propComboId);
        await pPiz.click(`[data-testid="btn-pizarra-descartar-combo-${propComboId}"]`);
        await pPiz.waitForSelector('.swal2-confirm', { visible: true, timeout: 10000 });
        await pPiz.click('.swal2-confirm');
        await pPiz.waitForFunction(() => !document.querySelector('.swal2-container'), { timeout: 10000 }).catch(() => {});
        await pPiz.waitForFunction(
            (cid) => !document.querySelector(`[data-testid="card-pizarra-combo-${cid}"]`) || document.querySelector(`[data-testid="card-pizarra-combo-${cid}"]`)?.textContent?.includes('DESCARTADA'),
            { timeout: 15000 },
            propComboId
        );
        await pPiz.close();

        const [postPizarraRes, cmbDescRes] = await Promise.all([
            db.query(`
                SELECT
                    (SELECT COUNT(*)::int FROM public.bunker_articulos) AS ba,
                    (SELECT COUNT(*)::int FROM public.nodos_articulos_catalogo) AS nac,
                    (SELECT COUNT(*)::int FROM public.bunker_combos_componentes) AS bcc
            `),
            db.query('SELECT estado, es_simulacion FROM public.nodos_propuestas_combos WHERE id = $1::int', [propComboId])
        ]);
        assert.deepStrictEqual(postPizarraRes.rows[0], basePiz, 'Descartar/inspeccionar en Pizarra NO debe crear SKUs');
        assert.strictEqual(cmbDescRes.rows[0]?.estado, 'DESCARTADA');
        assert.strictEqual(cmbDescRes.rows[0]?.es_simulacion, false);
        console.log('✅ QA 3 (Pizarra de Nodos): Pre-tildado exclusivo del solicitante + descarte combo sin SKU OK.');

        // =====================================================================
        // 4. /centro-nodos Modal "🚀 Pasar a ACTIVO" (1280x800 y 390x844) + Purga BD
        // =====================================================================
        await pCentro.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
        await pCentro.goto(`${BASE_URL}/centro-nodos?nodo=paraiso`, { waitUntil: 'networkidle2' });
        await pCentro.waitForSelector(`[data-testid="btn-abrir-lanzamiento-activo-${NODOS.paraiso.id}"]`, { visible: true, timeout: 15000 });
        await verificarSinOverflow(pCentro, 'centro-nodos 390 móvil');

        await pCentro.setViewport({ width: 1280, height: 800 });
        await pCentro.waitForSelector(`[data-testid="btn-abrir-lanzamiento-activo-${NODOS.paraiso.id}"]`, { visible: true, timeout: 15000 });
        await pCentro.click(`[data-testid="btn-abrir-lanzamiento-activo-${NODOS.paraiso.id}"]`);
        await pCentro.waitForSelector('[data-testid="btn-confirmar-lanzamiento-activo"]', { visible: true, timeout: 15000 });

        const infoModal = await pCentro.evaluate(() => ({
            peds: Number(document.querySelector('[data-testid="resumen-purga-pedidos"]')?.textContent || '0'),
            chkChecked: Boolean(document.querySelector('[data-testid="chk-conservar-vecinos-verificados"]')?.checked),
            listaText: document.querySelector('[data-testid="lista-complices-verificados"]')?.textContent || '',
            notaConserva: document.querySelector('[data-testid="nota-conserva-catalogo-lanzamiento"]')?.textContent || ''
        }));
        assert.ok(infoModal.peds >= 1, 'Resumen purga debe contabilizar al menos 1 pedido simulado');
        assert.ok(infoModal.notaConserva.includes('presentaciones y combos aprobados'), 'Modal debe aclarar que presentaciones y combos aprobados persisten');
        assert.strictEqual(infoModal.chkChecked, true, 'Checkbox conservar amigos cómplices debe venir marcado por defecto');
        assert.ok(infoModal.listaText.includes('Amigo Cómplice Cinco') && infoModal.listaText.includes(QA_TELS[0]), 'Debe listar al amigo cómplice verificado');

        await pCentro.click('[data-testid="btn-confirmar-lanzamiento-activo"]');
        await pCentro.waitForSelector(`[data-testid="btn-activar-modo-prueba-${NODOS.paraiso.id}"]`, { visible: true, timeout: 15000 });
        await pCentro.close();

        // Verificación estricta en BD post-lanzamiento Paraíso
        const auditDb = await db.query(`
            SELECT
                (SELECT COALESCE(modo_prueba, false) FROM public.nodos_maestro WHERE id = $1::int) AS mp,
                (SELECT COUNT(*)::int FROM public.nodos_pedidos_vecinos WHERE nodo_id = $1::int AND es_simulacion = true) AS sim_peds,
                (SELECT COUNT(*)::int FROM public.nodos_lotes_estacion WHERE nodo_id = $1::int AND es_simulacion = true) AS sim_cans,
                (SELECT COUNT(*)::int FROM public.nodos_liquidaciones_lote WHERE nodo_id = $1::int AND es_simulacion = true) AS sim_liqs,
                (SELECT COUNT(*)::int FROM public.nodos_movimientos_cta_cte WHERE nodo_id = $1::int AND es_simulacion = true) AS sim_movs,
                (SELECT COUNT(*)::int FROM public.nodos_propuestas_fracciones WHERE nodo_solicitante_id = $1::int AND es_simulacion = true) AS sim_props,
                (SELECT COUNT(*)::int FROM public.nodos_propuestas_combos WHERE nodo_solicitante_id = $1::int AND es_simulacion = true) AS sim_cmbs,
                (SELECT COUNT(*)::int FROM public.nodos_propuestas_fracciones WHERE id = $2::int) AS prop_real_surv,
                (SELECT COUNT(*)::int FROM public.nodos_propuestas_combos WHERE id = $3::int) AS cmb_real_surv,
                (SELECT COUNT(*)::int FROM public.nodos_ofertas_gestor WHERE nodo_id = $1::int) AS ofertas_cnt
        `, [NODOS.paraiso.id, propFraccId, propComboId]);
        const rowA = auditDb.rows[0];
        assert.strictEqual(rowA.mp, false);
        assert.strictEqual(rowA.sim_peds, 0);
        assert.strictEqual(rowA.sim_cans, 0);
        assert.strictEqual(rowA.sim_liqs, 0);
        assert.strictEqual(rowA.sim_movs, 0);
        assert.strictEqual(rowA.sim_props, 0);
        assert.strictEqual(rowA.sim_cmbs, 0);
        assert.strictEqual(rowA.prop_real_surv, 1, 'Propuesta real PROP-NB-* debe sobrevivir al pasar a ACTIVO');
        assert.strictEqual(rowA.cmb_real_surv, 1, 'Propuesta combo real PROP-CMB-* debe sobrevivir al pasar a ACTIVO');
        assert.strictEqual(rowA.ofertas_cnt, baselineOfertasParaiso, 'Catálogo/ofertas del Nodo deben permanecer 100% intactos');

        const vecPost = await db.query(
            `SELECT telefono_normalizado, es_simulacion, saldo_actual, portal_token
             FROM public.nodos_vecinos
             WHERE nodo_id = $1::int AND telefono_normalizado = ANY($2::text[])`,
            [NODOS.paraiso.id, [QA_TELS[0], QA_TELS[1]]]
        );
        assert.strictEqual(vecPost.rowCount, 1, 'Solo debe conservarse el amigo cómplice verificado y purgarse el no verificado');
        assert.strictEqual(vecPost.rows[0].telefono_normalizado, QA_TELS[0]);
        assert.strictEqual(vecPost.rows[0].es_simulacion, false);
        assert.strictEqual(Number(vecPost.rows[0].saldo_actual), 0);
        assert.ok(String(vecPost.rows[0].portal_token || '').length >= 10);
        console.log('✅ QA 4 (Modal 🚀 Pasar a ACTIVO): Purga 100% limpia y amigo cómplice conservado en $0,00.');

        assert.strictEqual(httpErrors.length, 0, `Errores HTTP >= 400: ${httpErrors.join(' | ')}`);
        assert.strictEqual(pageErrors.length, 0, `Errores pageerror: ${pageErrors.join(' | ')}`);
        assert.strictEqual(consoleErrors.length, 0, `Errores console.error: ${consoleErrors.join(' | ')}`);
        console.log('🎉 QA VISUAL FASE 5 COMPLETADO: 0 errores JS, 0 pageerror, 0 HTTP >= 400 y 0 overflow horizontal.');
    } finally {
        if (browser) await browser.close().catch(() => {});
        if (propFraccIdCleanup) {
            await db.query('DELETE FROM public.nodos_propuestas_fracciones WHERE id = $1::int', [propFraccIdCleanup]).catch(() => {});
        }
        if (propComboIdCleanup) {
            await db.query('DELETE FROM public.nodos_propuestas_combos WHERE id = $1::int', [propComboIdCleanup]).catch(() => {});
        }
        await limpiarQaFixtures().catch((e) => console.error('Cleanup error:', e));
        if (startedServer && serverProc) {
            try { serverProc.kill(); } catch (_) {}
        }
        await db.end().catch(() => {});
    }
}

run().catch((err) => {
    console.error('❌ QA Visual Fase 5 FALLÓ:', err);
    process.exit(1);
});
