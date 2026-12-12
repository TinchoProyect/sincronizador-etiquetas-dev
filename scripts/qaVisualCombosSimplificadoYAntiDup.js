'use strict';

/**
 * QA Visual e Interactivo en Chromium Headless (`1280x800` y `1440x900`) —
 * Mesa Simplificada de Combos + Pre-tildado Exclusivo + "1 SKU Canónico, N Habilitaciones" (1 clic)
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
const combosCompuestosService = require('../src/produccion/services/combosCompuestosService');

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 3004;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const NODO_A = { id: 2, slug: 'manso', nombre: 'MANSO' };       // ACTIVO
const NODO_B = { id: 1, slug: 'paraiso', nombre: 'Paraíso' };   // ACTIVO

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
    const [ba, art, rec, bcc, cat, of, dic, rel, pf, pc] = await Promise.all([
        db.query('SELECT COUNT(*)::int AS c FROM public.bunker_articulos'),
        db.query('SELECT COUNT(*)::int AS c FROM public.articulos'),
        db.query('SELECT COUNT(*)::int AS c FROM public.recetas'),
        db.query('SELECT COUNT(*)::int AS c FROM public.bunker_combos_componentes'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_articulos_catalogo'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_ofertas_gestor'),
        db.query('SELECT COUNT(*)::int AS c, COALESCE(MAX(id), 0)::int AS max_id FROM public.bunker_diccionario'),
        db.query('SELECT COUNT(*)::int AS c, COALESCE(MAX(id), 0)::int AS max_id FROM public.bunker_relacion_atributo_principal'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_propuestas_fracciones'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_propuestas_combos')
    ]);
    return {
        bunker_articulos: ba.rows[0].c,
        articulos: art.rows[0].c,
        recetas: rec.rows[0].c,
        bunker_combos_componentes: bcc.rows[0].c,
        nodos_articulos_catalogo: cat.rows[0].c,
        nodos_ofertas_gestor: of.rows[0].c,
        bunker_diccionario: dic.rows[0].c,
        bunker_relacion_atributo_principal: rel.rows[0].c,
        nodos_propuestas_fracciones: pf.rows[0].c,
        nodos_propuestas_combos: pc.rows[0].c,
        _maxDicId: dic.rows[0].max_id,
        _maxRelId: rel.rows[0].max_id
    };
}

async function run() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    if (dbName !== 'etiquetas_pruebas') {
        throw new Error(`Abortado: debe correr EXCLUSIVAMENTE sobre etiquetas_pruebas (actual: ${dbName}).`);
    }

    const base = await capturarBaseline();
    const skusLimpiar = [];
    const catIdsLimpiar = [];
    const propComboIdsLimpiar = [];
    const propFraccIdsLimpiar = [];

    let serverProc = null;
    let startedServer = false;
    let browser = null;
    let tryError = null;
    const consoleErrors = [];
    const pageErrors = [];
    const httpErrors = [];
    let page = null;

    try {
        // 1. Seed fixtures limpios
        const itemsCombo = [
            { componente_articulo_id: 'MCVX500G', cantidad: 1 },
            { componente_articulo_id: 'GSX500G', cantidad: 1 }
        ];
        const propComboA = await combosCompuestosService.crearPropuestaComboGestor({
            nodo_solicitante_id: NODO_A.id,
            items: itemsCombo,
            alias_vidriera_sugerido: 'Combo QA A 🧡',
            categoria_vidriera_sugerida: 'Combos QA'
        });
        propComboIdsLimpiar.push(Number(propComboA.id));

        const resCmbA = await combosCompuestosService.cotizarYAprobarCombo({
            propuesta_combo_id: propComboA.id,
            modo_precio_combo: 'COSTO_MAS_MARGEN',
            margen_lamda_pct: 25,
            segundos_armado: 60,
            insumo_envase_id: 175,
            tarifa_colaborador_id: 3
        });
        const comboSku = resCmbA.sku_oficial;
        const comboCatId = Number(resCmbA.catalogo.id);
        skusLimpiar.push(comboSku);
        catIdsLimpiar.push(comboCatId);

        const propComboB = await combosCompuestosService.crearPropuestaComboGestor({
            nodo_solicitante_id: NODO_B.id,
            items: itemsCombo,
            alias_vidriera_sugerido: 'Combo QA B ✨',
            categoria_vidriera_sugerida: 'Destacados QA'
        });
        propComboIdsLimpiar.push(Number(propComboB.id));
        const propComboBId = Number(propComboB.id);

        // Fracción existente en Nodo A -> pedida por Nodo B (habilitación 1 clic)
        const propFraccA = await nodosService.crearPropuestaFraccion({
            nodo_solicitante_id: NODO_A.id,
            ingrediente_sugerido_id: 76,
            kilos_sugeridos: 0.333,
            alias_vidriera_sugerido: 'Maní QA 333 A',
            tipo_solicitud: 'NUEVA_FRACCION'
        });
        propFraccIdsLimpiar.push(Number(propFraccA.id));

        const resFrA = await nodosService.cotizarYAprobarArticuloNodo({
            propuesta_id: propFraccA.id,
            ingrediente_origen_id: 76,
            kilos_unidad: 0.333,
            insumo_envase_id: 178,
            segundos_fraccionamiento: 60,
            tarifa_colaborador_id: 3,
            margen_lamda_pct: 25
        });
        const frSku = resFrA.articulo.sku_nodo;
        const frCatId = Number(resFrA.articulo.id);
        skusLimpiar.push(frSku);
        catIdsLimpiar.push(frCatId);

        const propFraccB = await nodosService.crearPropuestaFraccion({
            nodo_solicitante_id: NODO_B.id,
            ingrediente_sugerido_id: 76,
            kilos_sugeridos: 0.333,
            alias_vidriera_sugerido: 'Maní QA 333 B ✨',
            tipo_solicitud: 'NUEVA_FRACCION'
        });
        propFraccIdsLimpiar.push(Number(propFraccB.id));
        const propFraccBId = Number(propFraccB.id);

        // Fracción inédita pedida por Nodo A (ACTIVO) para verificar pre-tildado exclusivo fuera de Modo Prueba
        const propFraccNuevaAct = await nodosService.crearPropuestaFraccion({
            nodo_solicitante_id: NODO_A.id,
            ingrediente_sugerido_id: 76,
            kilos_sugeridos: 0.377,
            alias_vidriera_sugerido: 'Maní QA 377 Inédito',
            tipo_solicitud: 'NUEVA_FRACCION'
        });
        propFraccIdsLimpiar.push(Number(propFraccNuevaAct.id));
        const propFraccNuevaId = Number(propFraccNuevaAct.id);

        // 2. Arrancar servidor si no está escuchando en 3004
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

        const esAssetSoloGateway = (url) => {
            const u = String(url || '');
            return u.includes('favicon.ico') || u.includes('/mobile/apple-touch-icon-lab.png');
        };

        page = await browser.newPage();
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

        await page.setViewport({ width: 1280, height: 800 });
        await page.goto(`${BASE_URL}/pages/pizarra-simulacion.html?tab=nodos&subtab=solicitudes`, { waitUntil: 'networkidle2' });

        await page.waitForSelector(`[data-testid="banner-prop-existente-fraccion-${propFraccBId}"]`, { visible: true, timeout: 20000 });
        await page.waitForSelector(`[data-testid="btn-habilitar-existente-fraccion-${propFraccBId}"]`, { visible: true, timeout: 10000 });
        await page.waitForSelector(`[data-testid="banner-prop-existente-combo-${propComboBId}"]`, { visible: true, timeout: 10000 });
        await page.waitForSelector(`[data-testid="btn-habilitar-existente-combo-${propComboBId}"]`, { visible: true, timeout: 10000 });
        await verificarSinOverflow(page, 'Entrada B 1280x800');
        console.log('✅ QA 1. Entrada B banners de SKU existente + botones 1-clic visibles sin overflow en 1280x800.');

        // 3. Fracción inédita en nodo ACTIVO -> debe pre-tildar ÚNICAMENTE al nodo solicitante
        await page.waitForSelector(`[data-testid="btn-pizarra-cotizar-fraccion-${propFraccNuevaId}"]`, { visible: true, timeout: 10000 });
        await page.evaluate((fid) => {
            const btn = document.querySelector(`[data-testid="btn-pizarra-cotizar-fraccion-${fid}"]`);
            if (btn) btn.scrollIntoView({ block: 'center', behavior: 'instant' });
        }, propFraccNuevaId);
        await page.click(`[data-testid="btn-pizarra-cotizar-fraccion-${propFraccNuevaId}"]`);
        await page.waitForFunction(
            () => document.querySelectorAll('input[onchange*="toggleDestinoEntradaA"]').length >= 4,
            { timeout: 25000 }
        );
        const preSelAct = await page.evaluate(() => {
            const cbsHab = Array.from(document.querySelectorAll('input[onchange*="toggleDestinoEntradaA"]'))
                .filter(cb => String(cb.getAttribute('onchange') || '').includes("'hab'"));
            const checkedIds = cbsHab.filter(cb => cb.checked).map(cb => {
                const m = String(cb.getAttribute('onchange') || '').match(/toggleDestinoEntradaA\((\d+)/);
                return m ? Number(m[1]) : 0;
            }).filter(Boolean);
            const cbsPub = Array.from(document.querySelectorAll('input[onchange*="toggleDestinoEntradaA"]'))
                .filter(cb => String(cb.getAttribute('onchange') || '').includes("'pub'"));
            return { checkedIds, pubCheckedCnt: cbsPub.filter(cb => cb.checked).length };
        });
        assert.deepStrictEqual(preSelAct.checkedIds, [NODO_A.id], 'Solicitud nueva en nodo ACTIVO debe pre-tildar solo al nodo solicitante');
        assert.strictEqual(preSelAct.pubCheckedCnt, 0);
        console.log('✅ QA 2. Pre-tildado exclusivo del nodo solicitante verificado también en nodo ACTIVO.');

        // Esperar a que termine la sincronización asíncrona de anatomía de Entrada A antes de cambiar de pestaña
        await page.waitForNetworkIdle({ idleTime: 250, timeout: 10000 }).catch(() => {});

        // 4. Mesa simplificada de Combos en 1440x900 (abriendo desde [LDN 8] Combos)
        await page.setViewport({ width: 1440, height: 900 });
        await page.evaluate(() => {
            document.querySelector('#ldn-btn-8')?.click();
        });
        await page.waitForSelector(`[data-testid="btn-cargar-prop-combo-${propComboBId}"]`, { visible: true, timeout: 15000 });
        await page.evaluate((cid) => {
            const btn = document.querySelector(`[data-testid="btn-cargar-prop-combo-${cid}"]`);
            if (btn) { btn.scrollIntoView({ block: 'center', behavior: 'instant' }); btn.click(); }
        }, propComboBId);
        await page.waitForSelector('#combos-segundos-armado-input', { visible: true, timeout: 15000 });
        await verificarSinOverflow(page, 'Mesa Combos 1440x900');

        const domMesa = await page.evaluate(() => {
            const abrevInp = document.querySelector('#combo-abrev-input');
            const segsVal = document.querySelector('#combos-segundos-armado-input')?.value;
            const advEl = document.querySelector('[data-testid="combos-parametros-avanzados"]');
            const defVal = document.querySelector('#combo-definicion-input')?.value;
            const aliasBadge = document.querySelector('[data-testid="badge-alias-vidriera-propuesta-combo"]')?.textContent || '';
            const bannerDup = Boolean(document.querySelector('[data-testid="banner-combo-duplicado-existente"]'));
            const btnHabDup = Boolean(document.querySelector('[data-testid="btn-habilitar-combo-existente"]'));
            const nodosChk = Array.from(document.querySelectorAll('input[data-testid^="chk-combo-nodo-"]'))
                .filter(cb => cb.checked)
                .map(cb => Number(cb.getAttribute('data-testid').replace('chk-combo-nodo-', '')));
            return {
                abrevExiste: Boolean(abrevInp),
                segsVal,
                avanzadosExiste: Boolean(advEl),
                avanzadosAbierto: advEl ? advEl.open : null,
                defVal,
                aliasBadge,
                bannerDup,
                btnHabDup,
                nodosChk
            };
        });
        assert.strictEqual(domMesa.abrevExiste, false, '#combo-abrev-input NO debe existir en el DOM');
        assert.strictEqual(domMesa.segsVal, '60', '#combos-segundos-armado-input debe iniciar en 60s');
        assert.strictEqual(domMesa.avanzadosExiste, true);
        assert.strictEqual(domMesa.avanzadosAbierto, false, 'combos-parametros-avanzados debe iniciar colapsado');
        assert.strictEqual(domMesa.defVal, '', 'Alias con emoji del nodo NO debe copiarse al input oficial de definición');
        assert.ok(domMesa.aliasBadge.includes('Combo QA B'), 'Badge debe exhibir el alias sugerido por el nodo');
        assert.strictEqual(domMesa.bannerDup, true);
        assert.strictEqual(domMesa.btnHabDup, true);
        assert.deepStrictEqual(domMesa.nodosChk.sort((a, b) => a - b), [NODO_B.id, NODO_A.id].sort((a, b) => a - b));

        // Probar atajo de precio redondo -> recalcula margen dinámico sin congelar manual override
        const margenAntes = await page.$eval('#combos-margen-lamda-input', el => Number(el.value));
        await page.evaluate(() => {
            const inp = document.querySelector('#combos-precio-objetivo-input');
            inp.value = '18900';
            inp.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const margenDespues = await page.$eval('#combos-margen-lamda-input', el => Number(el.value));
        assert.notStrictEqual(margenDespues, margenAntes, 'Precio objetivo redondo debe recalcular el margen % dinámicamente');
        console.log(`✅ QA 3. Mesa de Combos simplificada verificada (sin Sigla SKU, default 60s, avanzados colapsado, margen dinámico ${margenAntes}% -> ${margenDespues}%).`);

        // 5. Clic 1-clic habilitar combo existente
        await page.evaluate(() => {
            const btn = document.querySelector('[data-testid="btn-habilitar-combo-existente"]');
            if (btn) { btn.scrollIntoView({ block: 'center', behavior: 'instant' }); btn.click(); }
        });
        await page.waitForSelector('.swal2-confirm', { visible: true, timeout: 15000 });
        await page.click('.swal2-confirm');
        await page.waitForFunction(() => !document.querySelector('.swal2-container'), { timeout: 10000 }).catch(() => {});

        const ofComboPost = (await db.query(
            `SELECT nodo_id, habilitado_lamda, nombre_vidriera_personalizado FROM public.nodos_ofertas_gestor WHERE articulo_catalogo_id = $1`,
            [comboCatId]
        )).rows;
        assert.strictEqual(ofComboPost.find(r => Number(r.nodo_id) === NODO_A.id)?.habilitado_lamda, true);
        assert.strictEqual(ofComboPost.find(r => Number(r.nodo_id) === NODO_A.id)?.nombre_vidriera_personalizado, 'Combo QA A 🧡');
        assert.strictEqual(ofComboPost.find(r => Number(r.nodo_id) === NODO_B.id)?.habilitado_lamda, true);
        assert.strictEqual(ofComboPost.find(r => Number(r.nodo_id) === NODO_B.id)?.nombre_vidriera_personalizado, 'Combo QA B ✨');

        // 6. Volver a Cotizador Nodos -> Entrada B -> Clic 1-clic habilitar fracción existente
        await page.evaluate(() => {
            document.querySelector('#ldn-btn-7')?.click();
        });
        await page.waitForSelector('[data-testid="tab-nodos-entrada-b"]', { visible: true, timeout: 15000 });
        await page.evaluate(() => {
            const tab = document.querySelector('[data-testid="tab-nodos-entrada-b"]');
            if (tab) { tab.scrollIntoView({ block: 'center', behavior: 'instant' }); tab.click(); }
        });
        await page.waitForSelector(`[data-testid="btn-habilitar-existente-fraccion-${propFraccBId}"]`, { visible: true, timeout: 15000 });
        await page.evaluate((fid) => {
            const btn = document.querySelector(`[data-testid="btn-habilitar-existente-fraccion-${fid}"]`);
            if (btn) { btn.scrollIntoView({ block: 'center', behavior: 'instant' }); btn.click(); }
        }, propFraccBId);
        await page.waitForSelector('.swal2-confirm', { visible: true, timeout: 15000 });
        await page.click('.swal2-confirm');
        await page.waitForFunction(() => !document.querySelector('.swal2-container'), { timeout: 10000 }).catch(() => {});

        const ofFrPost = (await db.query(
            `SELECT nodo_id, habilitado_lamda, nombre_vidriera_personalizado FROM public.nodos_ofertas_gestor WHERE articulo_catalogo_id = $1`,
            [frCatId]
        )).rows;
        assert.strictEqual(ofFrPost.find(r => Number(r.nodo_id) === NODO_A.id)?.habilitado_lamda, true);
        assert.strictEqual(ofFrPost.find(r => Number(r.nodo_id) === NODO_B.id)?.habilitado_lamda, true);
        assert.strictEqual(ofFrPost.find(r => Number(r.nodo_id) === NODO_B.id)?.nombre_vidriera_personalizado, 'Maní QA 333 B ✨');

        // Confirmar 0 duplicados nuevos en bunker_articulos respecto a los 2 SKUs ya sembrados (combo + fracción)
        const cntBaMid = (await db.query('SELECT COUNT(*)::int AS c FROM public.bunker_articulos')).rows[0].c;
        assert.strictEqual(cntBaMid, base.bunker_articulos + 2, 'Habilitar existente a Nodo B NO debe crear filas nuevas en bunker_articulos');
        console.log('✅ QA 4. Habilitación 1-clic en UI (Combo y Fracción) para Nodo B con 0 SKUs duplicados verificada.');

        assert.deepStrictEqual(consoleErrors, [], `console.error inesperados: ${consoleErrors.join(' | ')}`);
        assert.deepStrictEqual(pageErrors, [], `pageerror inesperados: ${pageErrors.join(' | ')}`);
        assert.deepStrictEqual(httpErrors, [], `HTTP >= 400 inesperados: ${httpErrors.join(' | ')}`);
        console.log('✅ QA 5. 0 console.error, 0 pageerror, 0 HTTP >= 400 y 0 overflow horizontal confirmados.');
    } catch (err) {
        tryError = err;
        if (page) {
            const snap = await page.evaluate(() => ({
                body: document.body?.innerText?.slice(0, 600),
                subtab: document.getElementById('nodos-subtab-content')?.innerText?.slice(0, 600)
            })).catch(() => ({}));
            console.error('DIAG:', { consoleErrors, pageErrors, httpErrors, ...snap });
        }
        throw err;
    } finally {
        if (browser) await browser.close().catch(() => {});
        if (startedServer && serverProc) {
            try { serverProc.kill(); } catch (_) {}
        }

        if (propComboIdsLimpiar.length) {
            await db.query('DELETE FROM public.nodos_propuestas_combos_items WHERE propuesta_combo_id = ANY($1::int[])', [propComboIdsLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.nodos_propuestas_combos WHERE id = ANY($1::int[])', [propComboIdsLimpiar]).catch(() => {});
        }
        if (propFraccIdsLimpiar.length) {
            await db.query('DELETE FROM public.nodos_propuestas_fracciones WHERE id = ANY($1::int[])', [propFraccIdsLimpiar]).catch(() => {});
        }
        if (catIdsLimpiar.length) {
            await db.query('DELETE FROM public.nodos_ofertas_gestor WHERE articulo_catalogo_id = ANY($1::int[])', [catIdsLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.nodos_articulos_catalogo WHERE id = ANY($1::int[])', [catIdsLimpiar]).catch(() => {});
        }
        if (skusLimpiar.length) {
            await db.query('DELETE FROM public.bunker_combos_componentes WHERE combo_articulo_id = ANY($1::text[])', [skusLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.receta_ingredientes WHERE receta_id IN (SELECT id FROM public.recetas WHERE articulo_sugerido_numero = ANY($1::text[]))', [skusLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.receta_articulos WHERE receta_id IN (SELECT id FROM public.recetas WHERE articulo_sugerido_numero = ANY($1::text[]))', [skusLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.recetas WHERE articulo_sugerido_numero = ANY($1::text[])', [skusLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.bunker_margenes WHERE articulo_id = ANY($1::text[])', [skusLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.bunker_lista_articulos WHERE articulo_numero = ANY($1::text[])', [skusLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.stock_real_consolidado WHERE articulo_numero = ANY($1::text[])', [skusLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.bunker_articulos WHERE articulo_id = ANY($1::text[])', [skusLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.articulos WHERE numero = ANY($1::text[])', [skusLimpiar]).catch(() => {});
        }
        if (base._maxRelId !== undefined) {
            await db.query('DELETE FROM public.bunker_relacion_atributo_principal WHERE id > $1', [base._maxRelId]).catch(() => {});
        }
        if (base._maxDicId !== undefined) {
            await db.query('DELETE FROM public.bunker_diccionario WHERE id > $1', [base._maxDicId]).catch(() => {});
        }

        if (!tryError) {
            const post = await capturarBaseline();
            for (const k of Object.keys(base)) {
                if (k.startsWith('_')) continue;
                assert.strictEqual(post[k], base[k], `Cleanup incompleto en ${k}: esperado ${base[k]}, actual ${post[k]}`);
            }
            console.log('✅ QA 6. Cleanup 100% limpio en etiquetas_pruebas verificado.');
        }
        await db.end().catch(() => {});
    }
}

run()
    .then(() => {
        console.log('🎉 QA VISUAL COMBOS SIMPLIFICADO & ANTI-DUPLICADOS COMPLETADO CON ÉXITO.');
        process.exit(0);
    })
    .catch((err) => {
        console.error('❌ FALLÓ QA VISUAL COMBOS:', err);
        process.exit(1);
    });
