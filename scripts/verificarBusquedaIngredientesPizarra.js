#!/usr/bin/env node
/**
 * Verificación Automatizada — Partición Exhaustiva y Búsqueda Soberana en Pizarra Costos
 * -----------------------------------------------------------------------------------------
 * 100% solo lectura sobre `etiquetas_pruebas` + simulación DOM de `pizarra-simulacion.html`
 * y `src/produccion/js/components/accordion-ldn1.js`.
 */
'use strict';

require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { Pool } = require('pg');

const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    database: 'etiquetas_pruebas',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'taKionga'
});

function crearDomSimulado() {
    const elementsById = new Map();

    function crearClassList(initial = []) {
        const set = new Set(initial);
        return {
            add: (...cls) => cls.forEach(c => set.add(c)),
            remove: (...cls) => cls.forEach(c => set.delete(c)),
            toggle: (c, force) => {
                if (force === true) { set.add(c); return true; }
                if (force === false) { set.delete(c); return false; }
                if (set.has(c)) { set.delete(c); return false; }
                set.add(c);
                return true;
            },
            contains: (c) => set.has(c),
            toArray: () => Array.from(set)
        };
    }

    function crearElemento(tagName = 'div', id = null) {
        const el = {
            tagName: String(tagName || 'div').toUpperCase(),
            id: id || '',
            value: '',
            innerText: '',
            _innerHTML: '',
            style: {},
            children: [],
            parentElement: null,
            attributes: {},
            className: '',
            classList: crearClassList(),
            onclick: null,
            appendChild(child) {
                child.parentElement = el;
                el.children.push(child);
                return child;
            },
            setAttribute(k, v) {
                el.attributes[k] = String(v);
                if (k === 'id') {
                    el.id = String(v);
                    elementsById.set(el.id, el);
                }
            },
            getAttribute(k) {
                return el.attributes[k] ?? null;
            },
            closest(selector) {
                if (!selector.startsWith('.')) return null;
                const cls = selector.slice(1);
                let cur = el.parentElement;
                while (cur) {
                    if (cur.classList.contains(cls) || String(cur.className || '').split(/\s+/).includes(cls)) {
                        return cur;
                    }
                    cur = cur.parentElement;
                }
                return null;
            },
            querySelector(selector) {
                return el.querySelectorAll(selector)[0] || null;
            },
            querySelectorAll(selector) {
                const res = [];
                const matchOne = (node, sel) => {
                    if (!sel.startsWith('.')) return false;
                    const cls = sel.slice(1);
                    return node.classList.contains(cls) || String(node.className || '').split(/\s+/).includes(cls);
                };
                const parts = selector.trim().split(/\s+/);
                if (parts.length === 1) {
                    const visit = (node) => {
                        for (const ch of node.children) {
                            if (matchOne(ch, parts[0])) res.push(ch);
                            visit(ch);
                        }
                    };
                    visit(el);
                    return res;
                }
                if (parts.length === 2 && parts[0].startsWith('#')) {
                    const root = elementsById.get(parts[0].slice(1));
                    return root ? root.querySelectorAll(parts[1]) : [];
                }
                return res;
            }
        };

        Object.defineProperty(el, 'innerHTML', {
            get() { return el._innerHTML; },
            set(v) {
                el._innerHTML = String(v ?? '');
                if (el._innerHTML === '') el.children = [];
            }
        });
        Object.defineProperty(el, 'className', {
            get() { return el.classList.toArray().join(' '); },
            set(v) {
                const prev = el.classList.toArray();
                prev.forEach(c => el.classList.remove(c));
                String(v || '').split(/\s+/).filter(Boolean).forEach(c => el.classList.add(c));
            }
        });

        if (id) elementsById.set(id, el);
        return el;
    }

    const registrarAcordeon = (accId, gridId, badgeId) => {
        const acc = crearElemento('div', accId);
        acc.classList.add('accordion-item');
        const icon = crearElemento('span');
        icon.classList.add('accordion-icon');
        icon.innerText = '▶️';
        acc.appendChild(icon);
        const grid = crearElemento('div', gridId);
        acc.appendChild(grid);
        const badge = crearElemento('span', badgeId);
        acc.appendChild(badge);
        return { acc, grid, badge, icon };
    };

    crearElemento('input', 'search-articulos');
    crearElemento('button', 'btn-clear-search');
    crearElemento('div', 'articulos-title');
    crearElemento('div', 'grid-con-receta-mono');
    crearElemento('div', 'grid-con-receta-compuestas');
    crearElemento('div', 'grid-con-receta-up');
    crearElemento('span', 'count-sin-receta');
    crearElemento('span', 'count-con-receta');
    crearElemento('span', 'count-con-receta-mono');
    crearElemento('span', 'count-con-receta-compuestas');
    crearElemento('span', 'count-con-receta-up');

    registrarAcordeon('accordion-sin-receta', 'grid-sin-receta', 'count-sin-receta');
    registrarAcordeon('accordion-con-receta', 'grid-con-receta', 'count-con-receta');
    registrarAcordeon('accordion-ingredientes-relacionados', 'grid-ingredientes-relacionados', 'count-ingredientes-relacionados');
    registrarAcordeon('accordion-ingredientes-puente-ap', 'grid-ingredientes-puente-ap', 'count-ingredientes-puente-ap');
    registrarAcordeon('accordion-ingredientes-huerfanos', 'grid-ingredientes-huerfanos', 'count-ingredientes-huerfanos');

    const rootDoc = {
        getElementById: (id) => elementsById.get(id) || null,
        createElement: (tag) => crearElemento(tag),
        querySelectorAll: (sel) => {
            const parts = sel.trim().split(/\s+/);
            if (parts.length === 2 && parts[0].startsWith('#')) {
                const r = elementsById.get(parts[0].slice(1));
                return r ? r.querySelectorAll(parts[1]) : [];
            }
            const out = [];
            for (const el of elementsById.values()) {
                if (sel.startsWith('.') && el.classList.contains(sel.slice(1))) out.push(el);
            }
            return out;
        }
    };

    return { document: rootDoc, elementsById };
}

function extraerBloqueFuncion(html, startPattern, endPattern) {
    const idxStart = html.indexOf(startPattern);
    assert(idxStart >= 0, `No se encontró ${startPattern} en pizarra-simulacion.html`);
    const idxEnd = html.indexOf(endPattern, idxStart);
    assert(idxEnd > idxStart, `No se encontró cierre ${endPattern} en pizarra-simulacion.html`);
    return html.slice(idxStart, idxEnd);
}

function cargarEntornoPizarra() {
    const { document } = crearDomSimulado();
    const store = new Map();
    const auditarLlamadas = [];

    const context = {
        console,
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        Set,
        Map,
        RegExp,
        JSON,
        parseFloat,
        parseInt,
        isNaN,
        isFinite,
        document,
        localStorage: {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => store.set(k, String(v)),
            removeItem: (k) => store.delete(k)
        },
        articuloSeleccionadoId: null,
        contextoLDN: 1,
        tostaderosConfigsLDN4: []
    };
    context.window = context;
    context.globalThis = context;
    context.renderizarArticulosBunker = () => context.renderizarArticulosBunkerLDN1();
    context.auditarIncidenciaLineasNegocio = (sku, ingId) => {
        auditarLlamadas.push({ sku, ingId });
    };

    const helperCode = fs.readFileSync(path.join(__dirname, '../src/shared/busquedaArticuloHelper.js'), 'utf8');
    const accordionCode = fs.readFileSync(path.join(__dirname, '../src/produccion/js/components/accordion-ldn1.js'), 'utf8');
    const htmlCode = fs.readFileSync(path.join(__dirname, '../src/produccion/pages/pizarra-simulacion.html'), 'utf8');
    const searchFunctionsCode = extraerBloqueFuncion(
        htmlCode,
        'function resetearSeleccionesParaBusquedaSoberana()',
        'window.limpiarBuscadorArticulos = limpiarBuscadorArticulos;'
    ) + '\nwindow.filtrarArticulos = filtrarArticulos;\nwindow.limpiarBuscadorArticulos = limpiarBuscadorArticulos;\n';

    vm.createContext(context);
    vm.runInContext(helperCode, context);
    vm.runInContext(accordionCode, context);
    vm.runInContext(searchFunctionsCode, context);

    return { context, document, auditarLlamadas };
}

async function cargarMasterDesdeDbPruebas() {
    const [ingRes, artRes, recRes, riRes, cmRes, famRes] = await Promise.all([
        pool.query(`
            SELECT i.id, i.codigo, i.nombre, i.descripcion, i.unidad_medida,
                   i.stock_actual, COALESCE(i.stock_bultos, 0) AS stock_bultos,
                   i.costo_patron, i.articulo_vinculado_numero, i.es_insumo,
                   i.rol_ingrediente, c.nombre AS categoria_nombre,
                   COALESCE((
                       SELECT json_agg(json_build_object(
                           'codigo', iba.bunker_articulo_id,
                           'descripcion', ba.descripcion,
                           'descripcion_generada', COALESCE(ba.descripcion_generada, ba.descripcion)
                       ))
                       FROM public.ingrediente_bunker_articulos iba
                       JOIN public.bunker_articulos ba ON iba.bunker_articulo_id = ba.articulo_id
                       WHERE iba.ingrediente_id = i.id
                   ), '[]'::json) AS bunker_articulos
            FROM public.ingredientes i
            LEFT JOIN public.categorias_ingredientes c ON c.id = i.categoria_id
            ORDER BY i.id ASC
        `),
        pool.query(`
            SELECT ba.articulo_id, ba.descripcion, ba.descripcion_generada, ba.costo_base,
                   ba.porcentaje_iva, ba.kilos_unidad, ba.pack_hijo_codigo, ba.pack_unidades,
                   ba.es_pack, ba.familia_id, ba.propiedades_dinamicas, ba.rubro, ba.sub_rubro,
                   f.nombre AS familia_nombre,
                   EXISTS (SELECT 1 FROM public.recetas r WHERE r.articulo_numero = ba.articulo_id) AS tiene_receta
            FROM public.bunker_articulos ba
            LEFT JOIN public.bunker_familias f ON f.id = ba.familia_id
        `),
        pool.query(`SELECT id, articulo_numero, descripcion FROM public.recetas`),
        pool.query(`SELECT receta_id, ingrediente_id, cantidad, fase_produccion FROM public.receta_ingredientes`),
        pool.query(`SELECT mix_id, ingrediente_id, cantidad FROM public.ingrediente_composicion`),
        pool.query(`SELECT id, nombre FROM public.bunker_familias`)
    ]);

    return {
        ingredientes: ingRes.rows,
        articulosBunker: artRes.rows,
        recetas: recRes.rows,
        recetaIngredientes: riRes.rows,
        composicionMix: cmRes.rows,
        familiasBunker: famRes.rows,
        listasPrecios: [],
        articulosListas: [],
        insumosListas: [],
        lotes: [],
        articulosProduccionExternaRelacion: []
    };
}

async function main() {
    console.log('🧪 Iniciando verificación de Partición y Búsqueda de Ingredientes en Pizarra...');
    const { context, document, auditarLlamadas } = cargarEntornoPizarra();

    // -------------------------------------------------------------------------
    // TEST 1: Catálogo real completo de etiquetas_pruebas (0 puntos ciegos, 0 duplicados)
    // -------------------------------------------------------------------------
    const masterDb = await cargarMasterDesdeDbPruebas();
    context.pizarraSimulacionMaster = masterDb;

    const partDb = context.particionarIngredientesPizarra(masterDb);
    const totalDbPart = partDb.materiasPrimasVinculadas.length + partDb.insumosPuenteAP.length + partDb.ingredientesHuerfanos.length;
    assert.strictEqual(
        totalDbPart,
        masterDb.ingredientes.length,
        `La suma de los 3 universos (${totalDbPart}) debe ser igual al 100% de ingredientes (${masterDb.ingredientes.length})`
    );
    const idsSetDb = new Set([
        ...partDb.materiasPrimasVinculadas.map(i => i.id),
        ...partDb.insumosPuenteAP.map(i => i.id),
        ...partDb.ingredientesHuerfanos.map(i => i.id)
    ]);
    assert.strictEqual(idsSetDb.size, masterDb.ingredientes.length, 'No puede haber ingredientes duplicados entre universos en etiquetas_pruebas');

    document.getElementById('search-articulos').value = '';
    context.renderizarArticulosBunkerLDN1();

    const acc3 = document.getElementById('accordion-ingredientes-relacionados');
    const badge3 = document.getElementById('count-ingredientes-relacionados');
    const badge4a = document.getElementById('count-ingredientes-puente-ap');
    const badge4b = document.getElementById('count-ingredientes-huerfanos');
    assert(!acc3.classList.contains('open'), 'Acordeón 3 debe permanecer replegado por defecto en estado neutral');
    assert.strictEqual(badge3.innerText, `${partDb.materiasPrimasVinculadas.length} insumo${partDb.materiasPrimasVinculadas.length !== 1 ? 's' : ''}`, 'Acordeón 3 debe mostrar badge real en estado neutral (no "Sin vínculo")');
    assert.strictEqual(badge4a.innerText, `${partDb.insumosPuenteAP.length} insumo${partDb.insumosPuenteAP.length !== 1 ? 's' : ''}`);
    assert.strictEqual(badge4b.innerText, `${partDb.ingredientesHuerfanos.length} insumo${partDb.ingredientesHuerfanos.length !== 1 ? 's' : ''}`);
    console.log(`✅ 1. Partición real etiquetas_pruebas: ${masterDb.ingredientes.length} = ${partDb.materiasPrimasVinculadas.length} (Acordeón 3) + ${partDb.insumosPuenteAP.length} (4-A) + ${partDb.ingredientesHuerfanos.length} (4-B), 0 duplicados`);

    // -------------------------------------------------------------------------
    // TEST 2: Escenario real Producción (#35 y #59 vinculados a PRx10) + foco residual
    // -------------------------------------------------------------------------
    const masterProdSim = {
        articulosBunker: [
            { articulo_id: 'PRx10', descripcion: 'Pasa de Uva Rubia x 10kg', descripcion_generada: 'Pasa Rubia x 10 kg', familia_id: 2, familia_nombre: 'Frutas Secas', tiene_receta: false, kilos_unidad: 10, stock_consolidado: 3 },
            { articulo_id: 'PUNx10', descripcion: 'Pasa de Uva Negra x 10kg', descripcion_generada: 'Pasa Negra x 10 kg', familia_id: 2, familia_nombre: 'Frutas Secas', tiene_receta: false, kilos_unidad: 10, stock_consolidado: 2 },
            { articulo_id: 'SIN_VINC', descripcion: 'Castaña Cajú Natural x 10kg', descripcion_generada: 'Castaña Caju x 10kg', familia_id: 1, familia_nombre: 'Frutos Secos', tiene_receta: false, kilos_unidad: 10, stock_consolidado: 1 },
            { articulo_id: 'PROD AP MIXSP', descripcion: 'Articulo Puente', descripcion_generada: 'PROD AP Mix Sin Pasas', familia_id: 42, familia_nombre: 'Produccion', tiene_receta: true, kilos_unidad: 1 },
            { articulo_id: 'PROD AP MIXCP', descripcion: 'Articulo Puente', descripcion_generada: 'PROD AP Mix Con Pasas', familia_id: 42, familia_nombre: 'Produccion', tiene_receta: true, kilos_unidad: 1 }
        ],
        ingredientes: [
            { id: 35, codigo: 98300775, nombre: 'Pasa Rubia', articulo_vinculado_numero: 'PRx10', bunker_articulos: [{ codigo: 'PRx10', descripcion_generada: 'Pasa Rubia x 10 kg' }], stock_actual: 5, costo_patron: 4200 },
            { id: 59, codigo: 98300799, nombre: 'Pasa Rubia 2', articulo_vinculado_numero: 'PRx10', bunker_articulos: [], stock_actual: 2, costo_patron: 4497.17 },
            { id: 60, codigo: 98300800, nombre: 'Pasa de Uva Negra', articulo_vinculado_numero: 'PUNx10', bunker_articulos: [], stock_actual: 8, costo_patron: 3800 },
            { id: 77, codigo: 98300816, nombre: 'Mix sin pasas (Simple)', articulo_vinculado_numero: 'PROD AP MIXSP', bunker_articulos: [], stock_actual: 0, costo_patron: 5100 },
            { id: 30, codigo: 98300853, nombre: 'Mix frutos secos con pasas (Simple)', articulo_vinculado_numero: 'PROD AP MIXCP', bunker_articulos: [], stock_actual: 0, costo_patron: 5500 },
            { id: 168, codigo: 98300999, nombre: 'Damazco Turco', articulo_vinculado_numero: null, bunker_articulos: [], stock_actual: 4, costo_patron: 7100 }
        ],
        recetas: [
            { id: 501, articulo_numero: 'PROD AP MIXSP' },
            { id: 502, articulo_numero: 'PROD AP MIXCP' }
        ],
        recetaIngredientes: [
            { receta_id: 501, ingrediente_id: 301, cantidad: 10 },
            { receta_id: 502, ingrediente_id: 302, cantidad: 10 }
        ],
        composicionMix: [
            { mix_id: 301, ingrediente_id: 168, cantidad: 1 },
            { mix_id: 302, ingrediente_id: 59, cantidad: 2 }
        ],
        familiasBunker: [{ id: 1, nombre: 'Frutos Secos' }, { id: 2, nombre: 'Frutas Secas' }, { id: 42, nombre: 'Produccion' }],
        listasPrecios: [],
        articulosListas: [],
        insumosListas: [],
        lotes: []
    };

    context.pizarraSimulacionMaster = masterProdSim;
    const partSim = context.particionarIngredientesPizarra(masterProdSim);
    assert.deepStrictEqual(Array.from(partSim.materiasPrimasVinculadas, i => i.id), [35, 59, 60]);
    assert.deepStrictEqual(Array.from(partSim.insumosPuenteAP, i => i.id), [77, 30]);
    assert.deepStrictEqual(Array.from(partSim.ingredientesHuerfanos, i => i.id), [168]);

    // Pre-setear selección residual que antes rompía el buscador
    context.ingredienteSeleccionadoId = 168;
    context.articuloSeleccionadoId = 'SIN_VINC';
    context.articulosSeleccionadosIds = ['SIN_VINC'];

    const searchInput = document.getElementById('search-articulos');
    const acc4a = document.getElementById('accordion-ingredientes-puente-ap');
    const acc4b = document.getElementById('accordion-ingredientes-huerfanos');
    const grid3 = document.getElementById('grid-ingredientes-relacionados');
    const grid4a = document.getElementById('grid-ingredientes-puente-ap');
    const grid4b = document.getElementById('grid-ingredientes-huerfanos');

    // 2A) Buscar "pasa"
    searchInput.value = 'pasa';
    context.filtrarArticulos();

    assert.strictEqual(context.ingredienteSeleccionadoId, null, 'filtrarArticulos() debe limpiar window.ingredienteSeleccionadoId residual');
    assert.strictEqual(context.articuloSeleccionadoId, null, 'filtrarArticulos() debe limpiar articuloSeleccionadoId previo');
    assert(acc3.classList.contains('open'), 'Acordeón 3 debe auto-abrirse al buscar "pasa"');
    assert(acc4a.classList.contains('open'), 'Acordeón 4-A debe auto-abrirse al buscar "pasa"');
    assert(!acc4b.classList.contains('open'), 'Acordeón 4-B debe auto-replegarse cuando no hay huérfanos para "pasa"');
    assert.strictEqual(badge3.innerText, '3 insumos');
    assert.strictEqual(badge4a.innerText, '2 insumos');
    assert.strictEqual(badge4b.innerText, '0 insumos');

    const htmlCards3 = grid3.children.map(c => c.innerHTML);
    assert(htmlCards3.some(h => h.includes('[ING #35]') && h.includes('Pasa Rubia')), 'Acordeón 3 debe mostrar #35 Pasa Rubia');
    const idxCard59 = htmlCards3.findIndex(h => h.includes('[ING #59]') && h.includes('Pasa Rubia 2'));
    assert(idxCard59 >= 0, 'Acordeón 3 debe mostrar #59 Pasa Rubia 2');
    assert(htmlCards3.some(h => h.includes('[ING #60]') && h.includes('Pasa de Uva Negra')), 'Acordeón 3 debe mostrar #60 Pasa de Uva Negra');
    for (const h of htmlCards3) {
        assert(h.includes('abrirModalSustitucionIngrediente('), 'Tarjetas de Acordeón 3 deben incluir botón "⇄ Dónde participa / Sustituir"');
        assert(!h.includes("abrirModalVinculacionEstructural(''"), 'Vincular Otro no debe recibir SKU vacío en búsqueda libre');
        assert(!h.includes(", '')"), 'Revocar Vínculo no debe recibir SKU vacío en búsqueda libre');
    }
    assert(htmlCards3[idxCard59].includes("abrirModalVinculacionEstructural('PRx10'") && htmlCards3[idxCard59].includes("revocarVinculoEstructural(59, 'PRx10')"));

    // Sin duplicados entre Acordeón 3 y Acordeón 4-A
    const ids3 = htmlCards3.map(h => h.match(/\[ING #(\d+)\]/)?.[1]);
    const ids4a = grid4a.children.map(c => c.innerHTML.match(/ING #(\d+)/)?.[1]);
    assert(ids4a.includes('77') && ids4a.includes('30'), 'Acordeón 4-A debe mostrar Mix sin pasas y Mix frutos secos con pasas');
    assert(ids3.every(id => !ids4a.includes(id)), 'No debe haber duplicados entre Acordeón 3 y Acordeón 4-A');

    // Clic en tarjeta #59 en Acordeón 3 durante búsqueda activa NO oculta resultados y audita en modo foco puntual (#59 sin PRx10)
    auditarLlamadas.length = 0;
    grid3.children[idxCard59].onclick();
    const card59Despues = grid3.children.find(c => c.innerHTML.includes('[ING #59]'));
    assert(card59Despues && card59Despues.classList.contains('active'), 'La tarjeta #59 debe quedar resaltada con clase active');
    assert.strictEqual(grid3.children.length, 3, 'Hacer clic en una tarjeta no debe borrar las demás tarjetas filtradas');
    assert.strictEqual(context.ingredienteSeleccionadoId, 59, 'Clic en tarjeta #59 debe activar foco estricto ingredienteSeleccionadoId = 59');
    assert.strictEqual(context.articuloSeleccionadoId, null, 'Clic en tarjeta #59 debe limpiar articuloSeleccionadoId');
    assert.strictEqual(context.articuloRaizTrazadoId, null, 'Clic en tarjeta #59 debe limpiar articuloRaizTrazadoId');
    assert.deepStrictEqual({ sku: auditarLlamadas[0]?.sku, ingId: auditarLlamadas[0]?.ingId }, { sku: null, ingId: 59 }, 'Debe invocar auditarIncidenciaLineasNegocio con foco estricto (null, 59) sin contaminar con PRx10');

    // 2B) Buscar "pasa ru 2"
    searchInput.value = 'pasa ru 2';
    context.filtrarArticulos();
    assert(acc3.classList.contains('open'), 'Acordeón 3 debe auto-abrirse con "pasa ru 2"');
    assert(!acc4a.classList.contains('open'), 'Acordeón 4-A debe auto-replegarse con "pasa ru 2"');
    assert(!acc4b.classList.contains('open'), 'Acordeón 4-B debe auto-replegarse con "pasa ru 2"');
    assert.strictEqual(badge3.innerText, '1 insumo');
    assert(grid3.children[0].innerHTML.includes('[ING #59]'), '"pasa ru 2" debe mostrar exactamente #59 Pasa Rubia 2');

    // 2C) Buscar "damasco" (equivalencia fonética hispana con #168 Damazco Turco)
    searchInput.value = 'damasco';
    context.filtrarArticulos();
    assert(!acc3.classList.contains('open'), 'Acordeón 3 debe auto-replegarse al buscar "damasco"');
    assert(!acc4a.classList.contains('open'), 'Acordeón 4-A debe auto-replegarse al buscar "damasco"');
    assert(acc4b.classList.contains('open'), 'Acordeón 4-B debe auto-abrirse al buscar "damasco"');
    assert.strictEqual(badge4b.innerText, '1 insumo');
    assert(grid4b.children[0].innerHTML.includes('ING #168'));

    // 2D) Limpiar búsqueda
    context.limpiarBuscadorArticulos();
    assert.strictEqual(searchInput.value, '');
    assert.strictEqual(context.ingredienteSeleccionadoId, null);
    assert(!acc3.classList.contains('open') && !acc4a.classList.contains('open') && !acc4b.classList.contains('open'), 'Los 3 acordeones deben replegarse al limpiar la búsqueda');
    assert.strictEqual(badge3.innerText, '3 insumos');
    assert.strictEqual(badge4a.innerText, '2 insumos');
    assert.strictEqual(badge4b.innerText, '1 insumo');

    // 2E) Foco contextual sin búsqueda sobre artículo SIN vínculo (SIN_VINC)
    context.articuloSeleccionadoId = 'SIN_VINC';
    context.articulosSeleccionadosIds = ['SIN_VINC'];
    context.deseleccionManual = false;
    context.renderizarArticulosBunkerLDN1();
    assert.strictEqual(badge3.innerText, '⚠️ Sin vínculo', 'En selección única de artículo sin vínculo debe conservar "⚠️ Sin vínculo"');
    assert(acc3.classList.contains('open'), 'Debe auto-abrir Acordeón 3 en selección única sin vínculo');
    assert(grid3.children[0].innerHTML.includes('Vincular Ingrediente de Fábrica'));

    console.log('✅ 2. Escenario Producción (foco residual #168 -> "pasa" / "pasa ru 2" / "damasco" / limpiar / foco sin vínculo): OK');
}

main()
    .catch((err) => {
        console.error('❌ Falló verificación:', err);
        process.exitCode = 1;
    })
    .finally(() => pool.end());
