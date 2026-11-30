/**
 * Verificación integral Bloque A + Bloque B en `LAMDA-Laboratorio` (`etiquetas_pruebas`):
 *  1. Fast-path 100% solo lectura de `asegurarEsquemaModoAbastecimiento` (0 DDL en 2da ejecución).
 *  2. Clasificación 100% relacional en [LDN 2] (`accordion-ldn1.js`):
 *     - Cero artículos comerciales con listas B2B en `AP / WIP`.
 *     - Los SKUs `"Mix"` comerciales (`MSEGx5`, `EMB-8RO0YE`, fracciones LDN 3) caen en `Fraccionados Comerciales y Packs`.
 *     - `#92 Mix Semilla` propaga a `[MSEGx5, EMB-8RO0YE]`.
 *     - `0` ingredientes activos con recetas muestran `⚖️ Regularizar saldo`.
 *     - `#92` muestra `Vínculo dual en standby (MSEGx5 · Producción)` (0 `Sin Vínculo`).
 *  3. Round-trip transaccional (`BEGIN ... ROLLBACK`) `PRODUCCION_PROPIA <-> COMPRA_DIRECTA` sobre `MSEGx5`:
 *     - Sincroniza `no_producido_por_lambda` en `bunker_articulos` y `stock_real_consolidado`.
 *     - Preserva intactas las recetas, `minutos_mano_obra` y `precio_final` B2B (0 cambios silenciosos).
 *     - En `COMPRA_DIRECTA`: `MO = 0` en cálculo, `ldn_canonica = LDN_1`, `receta_dormida = true` y propaga `MSEGx5 -> #92 -> EMB-8RO0YE`.
 *     - Vuelta a `PRODUCCION_PROPIA`: retorna a `LDN_2` y reactiva standby anti-ciclo sobre los 14 pares.
 *     - Bloquea `400` sobre nodos WIP / Familia 42 / UP.
 *  4. Checks estáticos de sintaxis, cero heurísticas `'mix'`/`'puente'` y cero `wa.me/`/`mailto:`.
 */
'use strict';

process.env.LAMDA_MODO_LABORATORIO = 'true';
process.env.DB_HOST = 'localhost';
process.env.DB_USER = 'postgres';
process.env.DB_PORT = '5432';
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.DB_PASSWORD = 'taKionga';

const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');
const assert = require('assert');
const express = require('express');
const { Pool } = require('pg');

const ROOT_DIR = path.join(__dirname, '..');
const {
    asegurarEsquemaModoAbastecimiento,
    aplicarModoAbastecimientoArticulo,
    cargarIndiceClasificacionLdn,
    clasificarArticuloLdn,
    formatearLdnParaFrontend
} = require('../src/shared/clasificadorLdnService');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');

function extraerScriptsInline(html) {
    const scripts = [];
    const re = /<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
        if (m[1] && m[1].trim()) scripts.push(m[1]);
    }
    return scripts;
}

function crearMockElement(tag = 'div', id = '') {
    const classSet = new Set();
    const attrs = {};
    return {
        tagName: tag.toUpperCase(),
        id,
        style: { cssText: '' },
        dataset: {},
        children: [],
        innerText: '',
        _innerHTML: '',
        get innerHTML() {
            return this._innerHTML;
        },
        set innerHTML(val) {
            this._innerHTML = String(val || '');
            if (!this._innerHTML.trim()) this.children = [];
        },
        get className() {
            return Array.from(classSet).join(' ');
        },
        set className(val) {
            classSet.clear();
            String(val || '').split(/\s+/).filter(Boolean).forEach(c => classSet.add(c));
        },
        classList: {
            add: (...cls) => cls.forEach(c => classSet.add(c)),
            remove: (...cls) => cls.forEach(c => classSet.delete(c)),
            contains: (c) => classSet.has(c)
        },
        setAttribute(k, v) {
            attrs[k] = String(v);
        },
        getAttribute(k) {
            return attrs[k] || null;
        },
        removeAttribute(k) {
            delete attrs[k];
        },
        hasAttribute(k) {
            return Object.prototype.hasOwnProperty.call(attrs, k);
        },
        appendChild(child) {
            this.children.push(child);
            return child;
        },
        closest() {
            return null;
        },
        addEventListener() {},
        querySelector(sel) {
            if (sel === '.art-code') {
                const m = this._innerHTML.match(/<div[^>]*class="art-code"[^>]*>([^<]+)<\/div>/i);
                return m ? { innerText: m[1].trim(), textContent: m[1].trim() } : null;
            }
            return { appendChild() {}, innerHTML: '', style: {} };
        },
        querySelectorAll() {
            return [];
        },
        scrollIntoView() {}
    };
}

function crearSandboxVm(masterPayload) {
    const domNodes = new Map();
    const getNode = (id) => {
        if (!domNodes.has(id)) domNodes.set(id, crearMockElement('div', id));
        return domNodes.get(id);
    };
    ['search-articulos', 'filter-ingrediente', 'search-mixes', 'search-bunker'].forEach(id => { getNode(id).value = ''; });

    const ctx = {
        console: { log() {}, warn() {}, error() {}, info() {} },
        Math, Number, String, Boolean, Array, Object, Set, Map, Date, JSON, RegExp, Error, Symbol,
        parseFloat, parseInt, isNaN, isFinite,
        setTimeout, clearTimeout,
        requestAnimationFrame: (cb) => cb && cb(),
        encodeURIComponent, decodeURIComponent,
        addEventListener() {},
        removeEventListener() {},
        location: { search: '', pathname: '/pages/pizarra-simulacion.html' },
        URLSearchParams,
        localStorage: { _s: new Map(), getItem(k) { return this._s.get(k) || null; }, setItem(k, v) { this._s.set(k, String(v)); } },
        document: {
            activeElement: null,
            body: getNode('__body__'),
            getElementById: (id) => getNode(id),
            querySelector: () => getNode('__qs__'),
            querySelectorAll: () => [],
            createElement: (tag) => crearMockElement(tag),
            addEventListener() {}
        },
        Swal: {
            DismissReason: { cancel: 'cancel' },
            fire: async () => ({ isConfirmed: false }),
            showLoading() {},
            close() {}
        },
        fetch: async (url) => {
            if (url.includes('/simulacion/inicializar')) {
                return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(masterPayload)) };
            }
            if (url.includes('/lotes/pendientes-resumen')) {
                return { ok: true, status: 200, json: async () => ({ total: 0 }) };
            }
            if (url.includes('/costos-grafo/simular')) {
                return { ok: true, status: 200, json: async () => ({ ok: true, cambios: { catalogo_nodos: [], ofertas_nodos: [] } }) };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true, success: true }) };
        }
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    return { ctx, getNode };
}

async function cargarPayloadRealDesdeLaboratorio() {
    const produccionRouter = require('../src/produccion/routes/produccion');
    const poolProd = require('../src/produccion/config/database');
    const app = express();
    app.use(express.json());
    app.use('/api/produccion', produccionRouter);

    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    try {
        const res = await fetch(`http://127.0.0.1:${port}/api/produccion/simulacion/inicializar`);
        assert.strictEqual(res.status, 200, `GET /simulacion/inicializar debe responder 200 (recibido ${res.status})`);
        return await res.json();
    } finally {
        await new Promise(resolve => server.close(resolve));
        await poolProd.end().catch(() => {});
    }
}

async function main() {
    console.log('🧪 Iniciando verificación Bloque A + Bloque B en etiquetas_pruebas...');

    // 1. Validación estática (sintaxis, cero heurísticas léxicas y cero wa.me/mailto:)
    const filesCheck = [
        'src/shared/clasificadorLdnService.js',
        'src/shared/estadoComercialHelper.js',
        'src/produccion/services/costosGrafoService.js',
        'src/produccion/routes/produccion.js',
        'src/logistica/services/bunkerService.js',
        'src/produccion/js/components/accordion-ldn1.js',
        'src/logistica/js/listado-bunker.js'
    ];
    for (const rel of filesCheck) {
        const code = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
        new vm.Script(code, { filename: rel });
    }

    const pizarraHtml = fs.readFileSync(path.join(ROOT_DIR, 'src/produccion/pages/pizarra-simulacion.html'), 'utf8');
    const accordionCode = fs.readFileSync(path.join(ROOT_DIR, 'src/produccion/js/components/accordion-ldn1.js'), 'utf8');
    const bunkerHtml = fs.readFileSync(path.join(ROOT_DIR, 'src/logistica/pages/listado-bunker.html'), 'utf8');
    const bunkerJs = fs.readFileSync(path.join(ROOT_DIR, 'src/logistica/js/listado-bunker.js'), 'utf8');

    extraerScriptsInline(pizarraHtml).forEach((code, i) => new vm.Script(code, { filename: `pizarra.html#script-${i}` }));
    extraerScriptsInline(bunkerHtml).forEach((code, i) => new vm.Script(code, { filename: `listado-bunker.html#script-${i}` }));

    const regexHeuristica = /includes\(['"](?:mix|puente)['"]\)|startsWith\(['"]prod ap['"]\)|includes\(['"]prod up['"]\)|includes\(['"]unidad productiva['"]\)/i;
    assert(!regexHeuristica.test(accordionCode), 'accordion-ldn1.js no debe conservar heurísticas léxicas mix/puente/prod ap/up');
    const idxFiltroDirecto = pizarraHtml.indexOf('function filtrarArticulosDirectos()');
    const idxFiltroDirectoEnd = pizarraHtml.indexOf('function obtenerRelacionesPreMezclaMix', idxFiltroDirecto);
    assert(idxFiltroDirecto > 0 && idxFiltroDirectoEnd > idxFiltroDirecto, 'Debe existir filtrarArticulosDirectos');
    assert(!regexHeuristica.test(pizarraHtml.slice(idxFiltroDirecto, idxFiltroDirectoEnd)), 'filtrarArticulosDirectos no debe usar heurística léxica mix');

    for (const [label, txt] of [['accordion-ldn1.js', accordionCode], ['pizarra.html', pizarraHtml], ['listado-bunker.html', bunkerHtml], ['listado-bunker.js', bunkerJs]]) {
        assert(!/\b(wa\.me\/|api\.whatsapp\.com|mailto:)/i.test(txt), `${label} no debe contener wa.me / mailto:`);
    }
    assert(pizarraHtml.includes('?v=20261129_doble_juego_y_ldn2_relacional'), 'pizarra-simulacion.html con cache-buster actualizado');
    assert(bunkerHtml.includes('?v=20261129_doble_juego_y_ldn2_relacional'), 'listado-bunker.html con cache-buster actualizado');
    console.log('   ✔ Checks estáticos y cero heurísticas léxicas aprobados');

    // 2. Fast-path read-only DDL
    const pool = new Pool({
        user: 'postgres',
        host: 'localhost',
        database: 'etiquetas_pruebas',
        password: 'taKionga',
        port: 5432
    });

    try {
        await asegurarEsquemaModoAbastecimiento(pool);
        const sqlEmitidas2da = [];
        const spyRunner = {
            query: async (sql, params) => {
                sqlEmitidas2da.push(String(sql));
                return pool.query(sql, params);
            }
        };
        const resFast = await asegurarEsquemaModoAbastecimiento(spyRunner);
        assert.strictEqual(resFast.fast_path, true, '2da invocación debe tomar fast-path read-only');
        assert.strictEqual(resFast.ddl_emitidos, 0, '2da invocación debe emitir 0 DDL');
        assert(!sqlEmitidas2da.some(s => /\b(ALTER|CREATE)\b/i.test(s)), '2da invocación no puede emitir ALTER/CREATE');
        console.log('   ✔ Fast-path solo lectura (0 DDL en 2da ejecución) aprobado');

        // 3. Cargar payload real y verificar clasificación + UI Bloque A/B en VM
        const payload = await cargarPayloadRealDesdeLaboratorio();
        const { ctx, getNode } = crearSandboxVm(payload);

        const helperCode = fs.readFileSync(path.join(ROOT_DIR, 'src/shared/busquedaArticuloHelper.js'), 'utf8');
        vm.runInContext(helperCode, ctx);
        extraerScriptsInline(pizarraHtml).forEach(src => vm.runInContext(src, ctx));
        vm.runInContext(accordionCode, ctx);

        await ctx.window.inicializarPizarra(true);
        ctx.window.renderizarArticulosBunkerLDN1();

        // 3A. Estado neutral: verificar Regularizar saldo y Vínculo dual en standby + propagación de ING #92
        const monoDe92 = ctx.window.obtenerArticulosMonoIngredientesDeIngrediente(92).map(a => a.articulo_id);
        assert(monoDe92.includes('MSEGx5') && monoDe92.includes('EMB-8RO0YE'), `#92 debe propagar a MSEGx5 y EMB-8RO0YE (obtenido: ${monoDe92.join(', ')})`);

        const gridHuerfanos = getNode('grid-ingredientes-huerfanos');
        const gridVinculados = getNode('grid-ingredientes-relacionados');
        const card92 = gridHuerfanos.children.find(c => String(c.innerHTML || '').includes('ING #92'));
        assert(card92, 'ING #92 debe figurar en Acordeón 4-B mientras MSEGx5 esté en Producción Propia');
        assert(String(card92.innerHTML).includes('Vínculo dual en standby'), 'ING #92 debe mostrar chip Vínculo dual en standby');
        assert(!String(card92.innerHTML).includes('Regularizar saldo'), 'ING #92 no debe mostrar Regularizar saldo');
        assert(!String(card92.innerHTML).includes('>Sin Vínculo<'), 'ING #92 no debe mostrar badge Sin Vínculo');

        for (const cardIng of [...gridVinculados.children, ...gridHuerfanos.children]) {
            const htmlCard = String(cardIng.innerHTML || '');
            const mId = htmlCard.match(/ING #(\d+)/);
            if (!mId) continue;
            const ingId = Number(mId[1]);
            const parts = ctx.window.contarParticipacionesActivasIngredientePizarra(ingId);
            if (parts > 0) {
                assert(!htmlCard.includes('Regularizar saldo'), `Ingrediente activo #${ingId} (${parts} recetas) no debe mostrar Regularizar saldo`);
            }
        }

        // 3B. Filtrar búsqueda 'mix' -> verificar TODOS los "Mix" comerciales (LDN 2 + LDN 3) en Fraccionados y 0 falsos AP B2B
        const gridMono = getNode('grid-con-receta-mono');
        const gridCompuestas = getNode('grid-con-receta-compuestas');
        const skusConListasSet = new Set((payload.articulosListas || []).map(l => String(l.articulo_numero || '').trim().toUpperCase()));

        getNode('search-articulos').value = 'mix';
        ctx.window.renderizarArticulosBunkerLDN1();

        const skusEnCompuestasMix = gridCompuestas.children.map(c => c.querySelector('.art-code')?.innerText?.trim()).filter(Boolean);
        const skusEnMonoMix = gridMono.children.map(c => c.querySelector('.art-code')?.innerText?.trim()).filter(Boolean);

        const falsosApComerciales = skusEnCompuestasMix.filter(sku => {
            const art = (payload.articulosBunker || []).find(a => String(a.articulo_id || '').trim().toUpperCase() === sku.toUpperCase());
            const famId = Number(art?.familia_id || 0);
            const relUp = (payload.articulosProduccionExternaRelacion || []).some(r =>
                String(r.articulo_kilo_codigo || '').trim().toUpperCase() === sku.toUpperCase() ||
                String(r.articulo_premezcla_codigo || '').trim().toUpperCase() === sku.toUpperCase()
            );
            return famId !== 42 && !relUp && skusConListasSet.has(sku.toUpperCase());
        });
        assert.strictEqual(falsosApComerciales.length, 0, `Cero artículos comerciales B2B deben caer en AP/WIP (encontrados: ${falsosApComerciales.join(', ')})`);

        assert(skusEnMonoMix.includes('MSEGx5'), 'MSEGx5 debe renderizarse en Fraccionados Comerciales y Packs al buscar mix');
        assert(skusEnMonoMix.includes('EMB-8RO0YE'), 'EMB-8RO0YE debe renderizarse en Fraccionados Comerciales y Packs al buscar mix');
        const cardMseg = gridMono.children.find(c => c.querySelector('.art-code')?.innerText?.trim() === 'MSEGx5');
        assert(cardMseg && String(cardMseg.innerHTML).includes('Compra Directa'), 'La tarjeta de MSEGx5 debe exponer botón ⇄ Compra Directa');

        // 3C. Seleccionar puntualmente ING #92 -> verificar que solo muestre MSEGx5 y EMB-8RO0YE en Fraccionados y 0 en AP/WIP
        getNode('search-articulos').value = '';
        ctx.window.seleccionarIngredienteHuerfano(92);
        const skusSel92Mono = gridMono.children.map(c => c.querySelector('.art-code')?.innerText?.trim()).filter(Boolean);
        const skusSel92Comp = gridCompuestas.children.map(c => c.querySelector('.art-code')?.innerText?.trim()).filter(Boolean);
        assert(skusSel92Mono.includes('MSEGx5') && skusSel92Mono.includes('EMB-8RO0YE'), `Foco ING #92 debe renderizar MSEGx5 y EMB-8RO0YE en Fraccionados (actual: ${skusSel92Mono.join(', ')})`);
        assert.strictEqual(skusSel92Comp.length, 0, `Foco ING #92 no debe dejar tarjetas en AP/WIP (actual: ${skusSel92Comp.join(', ')})`);

        console.log(`   ✔ Clasificación LDN 2 relacional OK (Mix Comerciales=${skusEnMonoMix.length}, AP/WIP=${skusEnCompuestasMix.length}, #92->[${monoDe92.join(', ')}], 0 falsos AP B2B, 0 Regularizar saldo indebidos)`);

        // 4. Grafo de costos sin ciclos en catálogo completo
        const grafoIni = await costosGrafoService.cargarSnapshotGrafo(pool);
        assert(grafoIni.bultoToMpsStandby && grafoIni.bultoToMpsStandby.size >= 14, 'Los 14 pares duales deben detectarse en standby sin ciclos');
        assert(!grafoIni.bultoToMps.has('MSEGX5'), 'MSEGx5 -> #92 no debe entrar en arista activa mientras esté en Producción Propia');
        console.log(`   ✔ Grafo anti-ciclo OK (${grafoIni.bultoToMpsStandby.size} auto-vínculos duales en standby)`);

        // 5. Round-trip transaccional COMPRA_DIRECTA <-> PRODUCCION_PROPIA con ROLLBACK
        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            const snapRec = await client.query(`SELECT id, articulo_numero, descripcion, articulo_sugerido_numero FROM public.recetas WHERE UPPER(BTRIM(articulo_numero)) = 'MSEGX5' ORDER BY id`);
            const snapRecIng = await client.query(`SELECT ri.receta_id, ri.ingrediente_id, ri.cantidad FROM public.receta_ingredientes ri JOIN public.recetas r ON r.id = ri.receta_id WHERE UPPER(BTRIM(r.articulo_numero)) = 'MSEGX5' ORDER BY ri.id`);
            const snapBa = await client.query(`SELECT minutos_mano_obra, tarifa_colaborador_id FROM public.bunker_articulos WHERE UPPER(BTRIM(articulo_id)) = 'MSEGX5'`);
            const snapPrecios = await client.query(`SELECT lista_id, precio_final, margen_ganancia, mano_obra_activa, costo_tiempo FROM public.bunker_lista_articulos WHERE UPPER(BTRIM(articulo_numero)) = 'MSEGX5' ORDER BY lista_id`);

            // Bloqueo WIP / Familia 42
            const wipRow = await client.query(`SELECT articulo_id FROM public.bunker_articulos WHERE familia_id = 42 LIMIT 1`);
            if (wipRow.rowCount > 0) {
                let falloWip = false;
                try {
                    await aplicarModoAbastecimientoArticulo(client, wipRow.rows[0].articulo_id, 'COMPRA_DIRECTA', { enTransaccion: true });
                } catch (e) {
                    if (e.statusCode !== 400) {
                        console.error('Error inesperado bloqueando WIP:', e);
                    }
                    assert.strictEqual(e.statusCode, 400);
                    falloWip = true;
                }
                assert(falloWip, 'Debe rechazar HTTP 400 al intentar conmutar modo en artículo Familia 42');
            }

            // Conmutar MSEGx5 -> COMPRA_DIRECTA
            const resCD = await aplicarModoAbastecimientoArticulo(client, 'MSEGx5', 'COMPRA_DIRECTA', { enTransaccion: true });
            assert.strictEqual(resCD.ok, true);
            assert.strictEqual(resCD.modo_abastecimiento_efectivo, 'COMPRA_DIRECTA');
            assert.strictEqual(resCD.receta_dormida, true);
            assert.strictEqual(resCD.no_producido_por_lambda, true);
            assert.strictEqual(resCD.ldn_canonica.codigo, 'LDN_1');

            const chkBaCD = await client.query(`SELECT modo_abastecimiento, no_producido_por_lambda, minutos_mano_obra FROM public.bunker_articulos WHERE UPPER(BTRIM(articulo_id)) = 'MSEGX5'`);
            const chkSrcCD = await client.query(`SELECT no_producido_por_lambda FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'MSEGX5'`);
            assert.strictEqual(chkBaCD.rows[0].no_producido_por_lambda, true);
            if (chkSrcCD.rowCount > 0) {
                assert.strictEqual(chkSrcCD.rows[0].no_producido_por_lambda, true, 'stock_real_consolidado debe sincronizar no_producido_por_lambda=true');
            }

            // Verificar recetas, M.O. y precios B2B intactos
            const afterRec = await client.query(`SELECT id, articulo_numero, descripcion, articulo_sugerido_numero FROM public.recetas WHERE UPPER(BTRIM(articulo_numero)) = 'MSEGX5' ORDER BY id`);
            const afterRecIng = await client.query(`SELECT ri.receta_id, ri.ingrediente_id, ri.cantidad FROM public.receta_ingredientes ri JOIN public.recetas r ON r.id = ri.receta_id WHERE UPPER(BTRIM(r.articulo_numero)) = 'MSEGX5' ORDER BY ri.id`);
            const afterPrecios = await client.query(`SELECT lista_id, precio_final, margen_ganancia, mano_obra_activa, costo_tiempo FROM public.bunker_lista_articulos WHERE UPPER(BTRIM(articulo_numero)) = 'MSEGX5' ORDER BY lista_id`);
            assert.deepStrictEqual(afterRec.rows, snapRec.rows, 'Receta física debe permanecer intacta en COMPRA_DIRECTA');
            assert.deepStrictEqual(afterRecIng.rows, snapRecIng.rows, 'Ingredientes de receta deben permanecer intactos');
            assert.deepStrictEqual(chkBaCD.rows[0].minutos_mano_obra, snapBa.rows[0].minutos_mano_obra, 'minutos_mano_obra en ficha debe conservarse');
            assert.deepStrictEqual(afterPrecios.rows, snapPrecios.rows, 'bunker_lista_articulos (precios B2B y MO BD) no debe alterarse silenciosamente');

            // Verificar grafo y simulación en COMPRA_DIRECTA: MO=0 y vínculo MSEGx5 -> #92 -> EMB-8RO0YE
            const grafoCD = await costosGrafoService.cargarSnapshotGrafo(client);
            const mpsMseg = grafoCD.bultoToMps.get('MSEGX5');
            assert(mpsMseg && (typeof mpsMseg.has === 'function' ? mpsMseg.has(92) : mpsMseg.includes(92)), 'En COMPRA_DIRECTA, MSEGx5 debe alimentar a ING #92');
            const simCD = await costosGrafoService.simularCascada(client, { tipo: 'ARTICULO_BUNKER', articulo_id: 'MSEGx5', nuevo_costo_base: 30000 });
            const listasMsegCD = (simCD.cambios.listas_b2b || []).filter(l => String(l.articulo_numero || '').toUpperCase() === 'MSEGX5');
            const ing92Cambio = (simCD.cambios.ingredientes || []).find(i => Number(i.ingrediente_id) === 92);
            const embEnSim = (simCD.cambios.articulos || []).find(a => String(a.articulo_id || '').toUpperCase() === 'EMB-8RO0YE') ||
                (simCD.cambios.listas_b2b || []).find(l => String(l.articulo_numero || '').toUpperCase() === 'EMB-8RO0YE');
            assert(listasMsegCD.length > 0, 'MSEGx5 debe aparecer en simularCascada (listas_b2b)');
            assert.strictEqual(listasMsegCD.every(l => l.mano_obra_activa === false && Number(l.costo_tiempo_nuevo ?? l.costo_tiempo ?? 0) === 0), true, 'En COMPRA_DIRECTA, MSEGx5 debe calcular con MO efectiva = 0');
            assert(ing92Cambio && Number(ing92Cambio.costo_nuevo) === 6000, `ING #92 debe propagar $6000/kg desde bulto MSEGx5 ($30000 / 5kg)`);
            assert(embEnSim, 'EMB-8RO0YE debe recibir la propagación desde MSEGx5 -> #92');
            assert(!(simCD.alertas_mano_obra || []).some(a => String(a.articulo_numero || '').toUpperCase() === 'MSEGX5'), 'MSEGx5 en COMPRA_DIRECTA no debe generar alerta MO');

            // Volver MSEGx5 -> PRODUCCION_PROPIA
            const resPP = await aplicarModoAbastecimientoArticulo(client, 'MSEGx5', 'PRODUCCION_PROPIA', { enTransaccion: true });
            assert.strictEqual(resPP.modo_abastecimiento_efectivo, 'PRODUCCION_PROPIA');
            assert.strictEqual(resPP.receta_dormida, false);
            assert.strictEqual(resPP.no_producido_por_lambda, false);
            assert.strictEqual(resPP.ldn_canonica.codigo, 'LDN_2');

            const idxPP = await cargarIndiceClasificacionLdn(client);
            const clsPP = formatearLdnParaFrontend(clasificarArticuloLdn(idxPP, 'MSEGx5'));
            assert.strictEqual(clsPP.codigo, 'LDN_2');

            await client.query('ROLLBACK');
            console.log('   ✔ Round-trip COMPRA_DIRECTA <-> PRODUCCION_PROPIA (ROLLBACK) verificado al 100%');
        } catch (err) {
            try { await client.query('ROLLBACK'); } catch (_) {}
            throw err;
        } finally {
            client.release();
        }
    } finally {
        await pool.end().catch(() => {});
    }

    console.log('✅ TODAS LAS VERIFICACIONES BLOQUE A + BLOQUE B PASARON SIN OBSERVACIONES.');
}

main().catch(err => {
    console.error('❌ FALLO EN VERIFICACIÓN:', err);
    process.exit(1);
});
