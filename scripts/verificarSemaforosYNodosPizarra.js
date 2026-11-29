#!/usr/bin/env node
/**
 * Verificación Integral: Semáforos de 4 Estados + Separación B2B vs. Canal Nodos + Redondeo Entero L8
 * ------------------------------------------------------------------------------------------------
 * 100% solo lectura: evalúa en VM las implementaciones reales de:
 *   - src/produccion/pages/pizarra-simulacion.html
 *   - src/produccion/js/components/accordion-ldn1.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT_DIR = path.resolve(__dirname, '..');

function extraerScriptsInline(html) {
    const regex = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
    const blocks = [];
    let m;
    while ((m = regex.exec(html)) !== null) {
        if (m[1] && m[1].trim()) blocks.push(m[1]);
    }
    return blocks;
}

function buildContext() {
    const domNodes = new Map();
    const getNode = (id) => {
        if (!domNodes.has(id)) {
            domNodes.set(id, {
                id,
                value: '',
                innerHTML: '',
                innerText: '',
                textContent: '',
                style: {},
                className: '',
                checked: false,
                classList: {
                    _set: new Set(),
                    add(c) { this._set.add(c); },
                    remove(c) { this._set.delete(c); },
                    toggle(c, f) { if (f) this._set.add(c); else this._set.delete(c); },
                    contains(c) { return this._set.has(c); }
                },
                dataset: {},
                children: [],
                appendChild(c) { this.children.push(c); return c; },
                querySelector() { return { appendChild() {}, innerHTML: '', style: {} }; },
                querySelectorAll() { return []; },
                closest() { return null; },
                addEventListener() {}
            });
        }
        return domNodes.get(id);
    };

    const swalCalls = [];
    const fetchCalls = [];
    let nextSwalResponse = { isConfirmed: false };
    let fixtureMaster = null;

    const ctx = {
        console: { log() {}, warn() {}, error() {}, info() {} },
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        Set,
        Map,
        Date,
        JSON,
        RegExp,
        Error,
        Symbol,
        parseFloat,
        parseInt,
        isNaN,
        isFinite,
        setTimeout,
        clearTimeout,
        requestAnimationFrame: (cb) => cb && cb(),
        encodeURIComponent,
        decodeURIComponent,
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
            createElement: (tag) => ({
                tag,
                id: '',
                className: '',
                style: {},
                innerHTML: '',
                children: [],
                appendChild(c) { this.children.push(c); return c; },
                querySelector() { return { appendChild() {}, innerHTML: '', style: {} }; },
                querySelectorAll() { return []; },
                addEventListener() {}
            }),
            addEventListener() {}
        },
        Swal: {
            DismissReason: { cancel: 'cancel', backdrop: 'backdrop', esc: 'esc' },
            fire: async (opts) => {
                swalCalls.push(opts);
                return typeof nextSwalResponse === 'function' ? nextSwalResponse(opts) : nextSwalResponse;
            },
            showLoading() {},
            close() {}
        },
        fetch: async (url, init = {}) => {
            fetchCalls.push({ url, init });
            if (url.includes('/simulacion/inicializar')) {
                return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(fixtureMaster)) };
            }
            if (url.includes('/lotes/pendientes-resumen')) {
                return { ok: true, status: 200, json: async () => ({ total: 0 }) };
            }
            if (url.includes('/costos-grafo/simular')) {
                const body = init.body ? JSON.parse(init.body) : {};
                const skus = body?.filtros?.articulos_incluidos || [];
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        ok: true,
                        cambios: {
                            catalogo_nodos: skus.map(s => ({ sku_nodo: s, precio_base_nodo_final_actual: 9482, precio_base_nodo_final_nuevo: 9861 })),
                            ofertas_nodos: skus.map(s => ({ sku_nodo: s, nodo_id: 1 }))
                        }
                    })
                };
            }
            return { ok: true, status: 200, json: async () => ({ success: true, ok: true }) };
        }
    };
    ctx.window = ctx;
    vm.createContext(ctx);

    return {
        ctx,
        domNodes,
        swalCalls,
        fetchCalls,
        setFixture: (f) => { fixtureMaster = f; },
        setSwalResponder: (fnOrVal) => { nextSwalResponse = fnOrVal; }
    };
}

function crearFixtureMaster() {
    return {
        listasPrecios: [
            { id: 1, nombre: 'Lista Nico', canal_comercial: 'MAYORISTA', activa: true },
            { id: 2, nombre: 'Berisso', canal_comercial: 'MAYORISTA', activa: true },
            { id: 6, nombre: 'Consumidor Final', canal_comercial: 'MAYORISTA', activa: true },
            { id: 8, nombre: 'Lista Base Nodos Barriales', canal_comercial: 'NODOS', activa: true }
        ],
        ingredientes: [
            { id: 35, nombre: 'Pasa Rubia', costo_patron: 5000, stock_actual: 10 },
            { id: 149, nombre: 'Almendras Guara', costo_patron: 12000, stock_actual: 10 },
            { id: 180, nombre: 'Bolsa 25x35', es_insumo: true, unidad_medida: 'Unidades', costo_patron: 75.45 },
            { id: 181, nombre: 'Bolsa 15x25', es_insumo: true, unidad_medida: 'Unidades', costo_patron: 45.96 },
            { id: 182, nombre: 'Bolsa 40x60', es_insumo: true, unidad_medida: 'Unidades', costo_patron: 213.80 },
            { id: 183, nombre: 'Bolsa 20x30', es_insumo: true, unidad_medida: 'Unidades', costo_patron: 71.54 },
            { id: 184, nombre: 'Pack Caja BF24', es_insumo: true, unidad_medida: 'Unidades', costo_patron: 715.91 },
            { id: 185, nombre: 'Pack BF3', es_insumo: true, unidad_medida: 'Unidades', costo_patron: 100.44 },
            { id: 186, nombre: 'Pack BF5', es_insumo: true, unidad_medida: 'Unidades', costo_patron: 136.76 },
            { id: 175, nombre: 'Bolsa 40x50', es_insumo: true, unidad_medida: 'Unidades', costo_patron: 250.38 },
            // Mixes LDN 3 (#30 y #125): B2B al día, solo Lista 8 atrasada
            { id: 30, nombre: 'Mix Frutos Secos Con Pasas (Mix)', costo_patron: 5977.34 },
            { id: 300, nombre: 'Mix Frutos Secos Con Pasas (Simple)', costo_patron: 5977.34, articulo_vinculado_numero: 'APMFS' },
            { id: 125, nombre: 'Mix Tropical (Mix)', costo_patron: 8266.41 },
            { id: 301, nombre: 'Mix Tropical (Simple)', costo_patron: 8266.41, articulo_vinculado_numero: 'APMFST' },
            // Mix LDN 3 suba (#201) y baja (#202)
            { id: 201, nombre: 'Mix Suba Test (Mix)', costo_patron: 4000.00 }, // componente subió -> sim 5000
            { id: 302, nombre: 'Mix Suba Test (Simple)', costo_patron: 4000.00, articulo_vinculado_numero: 'APSUBA' },
            { id: 202, nombre: 'Mix Baja Test (Mix)', costo_patron: 6000.00 }, // componente bajó -> sim 5000
            { id: 303, nombre: 'Mix Baja Test (Simple)', costo_patron: 6000.00, articulo_vinculado_numero: 'APBAJA' },
            // Mono LDN 2 para validar B2B al día + Solo Nodos / Suba / Baja
            { id: 500, nombre: 'Nuez Mariposa (Mono Test)', costo_patron: 10000.00, articulo_vinculado_numero: 'NUEZ10' },
            // Pre-Mezclas #109 Barritas y #134 Grana Flor (deben quedar AL_DIA con redondeo entero en L8)
            { id: 109, nombre: 'Mezcla Barrita', costo_patron: 8561.57 },
            { id: 141, nombre: 'Barrita 20 x 50 (1kg)', costo_patron: 15314.83, articulo_vinculado_numero: 'BFX50G' },
            { id: 134, nombre: 'Mezcla Grana de Flor', costo_patron: 8258.09 },
            { id: 122, nombre: 'Grana de Flor', costo_patron: 11874.39, articulo_vinculado_numero: 'GFGNFX1' },
            { id: 135, nombre: 'Aceite de Coco', costo_patron: 14300 },
            { id: 136, nombre: 'Miel', costo_patron: 6000 },
            { id: 55, nombre: 'Coco en Escamas', costo_patron: 10310.98 },
            { id: 26, nombre: 'Arandanos Pasas', costo_patron: 12214.54 },
            // Ingredientes para suba/baja del mix
            { id: 401, nombre: 'Insumo Subido', costo_patron: 5000 },
            { id: 402, nombre: 'Insumo Bajado', costo_patron: 5000 }
        ],
        composicionMix: [
            { mix_id: 30, ingrediente_id: 35, cantidad: 5 },
            { mix_id: 30, ingrediente_id: 149, cantidad: 5 }, // batch 10 -> 8500? Wait: override below so exact cost matches 5977.34
            { mix_id: 125, ingrediente_id: 149, cantidad: 10 },
            { mix_id: 201, ingrediente_id: 401, cantidad: 10 },
            { mix_id: 202, ingrediente_id: 402, cantidad: 10 },
            { mix_id: 109, ingrediente_id: 401, cantidad: 4 },
            { mix_id: 134, ingrediente_id: 401, cantidad: 6.9 }
        ],
        articulosBunker: [
            // Bulto mono
            { articulo_id: 'NUEZ10', descripcion_generada: 'Nuez Mariposa x 10kg', kilos_unidad: 10, costo_base: 100000, tiene_receta: false },
            { articulo_id: 'NUEZ1', descripcion_generada: 'Nuez Mariposa x 1kg', kilos_unidad: 1, costo_base: 10075.45, tiene_receta: true },
            // APs
            { articulo_id: 'APMFS', descripcion_generada: 'PROD AP MFS', kilos_unidad: 1, costo_base: 5977.34, tiene_receta: true },
            { articulo_id: 'APMFST', descripcion_generada: 'PROD AP MFST', kilos_unidad: 1, costo_base: 8266.41, tiene_receta: true },
            { articulo_id: 'APSUBA', descripcion_generada: 'PROD AP SUBA', kilos_unidad: 1, costo_base: 4000.00, tiene_receta: true },
            { articulo_id: 'APBAJA', descripcion_generada: 'PROD AP BAJA', kilos_unidad: 1, costo_base: 6000.00, tiene_receta: true },
            // Fracciones Mix #30 y #125
            { articulo_id: 'MFSx1', descripcion_generada: 'Mix F/SCOS C/Pasas x 1kg', kilos_unidad: 1, costo_base: 6052.79, tiene_receta: true, propiedades_dinamicas: { componente_costo_kilo_bd: 5977.34 } },
            { articulo_id: 'MFSTx1', descripcion_generada: 'Mix Tropical x 1kg', kilos_unidad: 1, costo_base: 8341.86, tiene_receta: true, propiedades_dinamicas: { componente_costo_kilo_bd: 8266.41 } },
            // Fracciones Suba / Baja
            { articulo_id: 'MSUBx1', descripcion_generada: 'Mix Suba x 1kg', kilos_unidad: 1, costo_base: 4075.45, tiene_receta: true },
            { articulo_id: 'MBAJx1', descripcion_generada: 'Mix Baja x 1kg', kilos_unidad: 1, costo_base: 6075.45, tiene_receta: true },
            // Pre-Mezclas y LDN 5 / LDN 6
            { articulo_id: 'MPB', descripcion_generada: 'Mezcla BARRA Flor x 4kg', kilos_unidad: 4, costo_base: 34496.66, tiene_receta: true },
            { articulo_id: 'BFX50G', descripcion_generada: 'PROD AP Barrita', kilos_unidad: 1, costo_base: 13098.16, tiene_receta: true },
            { articulo_id: 'BF24X50', descripcion_generada: 'Barrita x 24u', kilos_unidad: 1.2, costo_base: 19093.71, tiene_receta: true },
            { articulo_id: 'BF3X50', descripcion_generada: 'Barrita x 3u', kilos_unidad: 0.15, costo_base: 2397.66, tiene_receta: true },
            { articulo_id: 'BF5X50', descripcion_generada: 'Barrita x 5u', kilos_unidad: 0.25, costo_base: 3965.47, tiene_receta: true },
            { articulo_id: 'MPGDFX6,9', descripcion_generada: 'Mezcla GRANA Flor x 6.9kg', kilos_unidad: 6.9, costo_base: 57194.65, tiene_receta: true },
            { articulo_id: 'GFGNFX1', descripcion_generada: 'PROD AP Grana Flor', kilos_unidad: 1, costo_base: 11781.06, tiene_receta: true },
            { articulo_id: 'GDFX1', descripcion_generada: 'Grana Flor x 1kg', kilos_unidad: 1, costo_base: 11949.84, tiene_receta: true },
            { articulo_id: 'GDFX500G', descripcion_generada: 'Grana Flor x 500g', kilos_unidad: 0.5, costo_base: 6008.74, tiene_receta: true },
            { articulo_id: 'GDFX200G', descripcion_generada: 'Grana Flor x 200g', kilos_unidad: 0.2, costo_base: 2420.84, tiene_receta: true }
        ],
        recetas: [
            { id: 1001, articulo_numero: 'APMFS' },
            { id: 1002, articulo_numero: 'APMFST' },
            { id: 1003, articulo_numero: 'APSUBA' },
            { id: 1004, articulo_numero: 'APBAJA' },
            { id: 1011, articulo_numero: 'MFSx1' },
            { id: 1012, articulo_numero: 'MFSTx1' },
            { id: 1013, articulo_numero: 'MSUBx1' },
            { id: 1014, articulo_numero: 'MBAJx1' },
            { id: 1020, articulo_numero: 'NUEZ1' },
            { id: 1030, articulo_numero: 'MPB' },
            { id: 1031, articulo_numero: 'BF24X50' },
            { id: 1032, articulo_numero: 'BF3X50' },
            { id: 1033, articulo_numero: 'BF5X50' },
            { id: 1040, articulo_numero: 'MPGDFX6,9' },
            { id: 1041, articulo_numero: 'GDFX1' },
            { id: 1042, articulo_numero: 'GDFX500G' },
            { id: 1043, articulo_numero: 'GDFX200G' }
        ],
        recetaIngredientes: [
            { receta_id: 1001, ingrediente_id: 30, cantidad: 1 },
            { receta_id: 1002, ingrediente_id: 125, cantidad: 1 },
            { receta_id: 1003, ingrediente_id: 201, cantidad: 1 },
            { receta_id: 1004, ingrediente_id: 202, cantidad: 1 },
            { receta_id: 1011, ingrediente_id: 300, cantidad: 1 },
            { receta_id: 1011, ingrediente_id: 180, cantidad: 1 },
            { receta_id: 1012, ingrediente_id: 301, cantidad: 1 },
            { receta_id: 1012, ingrediente_id: 180, cantidad: 1 },
            { receta_id: 1013, ingrediente_id: 302, cantidad: 1 },
            { receta_id: 1013, ingrediente_id: 180, cantidad: 1 },
            { receta_id: 1014, ingrediente_id: 303, cantidad: 1 },
            { receta_id: 1014, ingrediente_id: 180, cantidad: 1 },
            { receta_id: 1020, ingrediente_id: 500, cantidad: 1 },
            { receta_id: 1020, ingrediente_id: 180, cantidad: 1 },
            { receta_id: 1030, ingrediente_id: 109, cantidad: 4 },
            { receta_id: 1030, ingrediente_id: 175, cantidad: 1 },
            { receta_id: 1031, ingrediente_id: 141, cantidad: 1.2 },
            { receta_id: 1031, ingrediente_id: 184, cantidad: 1 },
            { receta_id: 1032, ingrediente_id: 141, cantidad: 0.15 },
            { receta_id: 1032, ingrediente_id: 185, cantidad: 1 },
            { receta_id: 1033, ingrediente_id: 141, cantidad: 0.25 },
            { receta_id: 1033, ingrediente_id: 186, cantidad: 1 },
            { receta_id: 1040, ingrediente_id: 134, cantidad: 6.9 },
            { receta_id: 1040, ingrediente_id: 182, cantidad: 1 },
            { receta_id: 1041, ingrediente_id: 122, cantidad: 1 },
            { receta_id: 1041, ingrediente_id: 180, cantidad: 1 },
            { receta_id: 1042, ingrediente_id: 122, cantidad: 0.5 },
            { receta_id: 1042, ingrediente_id: 183, cantidad: 1 },
            { receta_id: 1043, ingrediente_id: 122, cantidad: 0.2 },
            { receta_id: 1043, ingrediente_id: 181, cantidad: 1 }
        ],
        insumosListas: [],
        lotes: [],
        familiasBunker: [],
        articulosProduccionExternaRelacion: [
            { articulo_produccion_codigo: 'BFXP', articulo_kilo_codigo: 'BFX50G', multiplicador_ingredientes: 1 },
            { articulo_produccion_codigo: 'GFGN', articulo_kilo_codigo: 'GFGNFX1', multiplicador_ingredientes: 10.2, ingredientes_custom: [{ ingrediente_id: 26, cantidad: 0.125 }, { ingrediente_id: 55, cantidad: 0.125 }] }
        ],
        tarifasRendimiento: [
            { articulo_numero: 'BFX50G', valor_por_unidad: 175 },
            { articulo_numero: 'BF24X50', valor_por_unidad: 4200 },
            { articulo_numero: 'GFGNFX1', valor_por_unidad: 1800 }
        ],
        mermasHistorial: [
            { up_codigo: 'GFGN', merma_porc: 7.5 }
        ],
        articulosListas: []
    };
}

function llenarPreciosExactos(master) {
    // Ajustar componentes exactos para que los costos batch den exactos:
    // Mix #30 -> 5977.34/kg, Mix #125 -> 8266.41/kg, Mix #201 (Suba) -> 5000/kg, Mix #202 (Baja) -> 5000/kg
    master.ingredientes.find(i => i.id === 30).costo_patron = 5977.34;
    master.ingredientes.find(i => i.id === 300).costo_patron = 5977.34;
    master.ingredientes.push({ id: 901, nombre: 'Comp30', costo_patron: 5977.34 });
    master.ingredientes.push({ id: 902, nombre: 'Comp125', costo_patron: 8266.41 });
    master.ingredientes.push({ id: 903, nombre: 'Comp109', costo_patron: 8561.57 });
    master.ingredientes.push({ id: 904, nombre: 'Comp134', costo_patron: 56980.845 / 6.9 });
    master.composicionMix = [
        { mix_id: 30, ingrediente_id: 901, cantidad: 10 },
        { mix_id: 125, ingrediente_id: 902, cantidad: 10 },
        { mix_id: 201, ingrediente_id: 401, cantidad: 10 }, // Insumo 5000 vs Mix BD 4000 => SUBA
        { mix_id: 202, ingrediente_id: 402, cantidad: 10 }, // Insumo 5000 vs Mix BD 6000 => BAJA
        { mix_id: 109, ingrediente_id: 903, cantidad: 4 },
        { mix_id: 134, ingrediente_id: 904, cantidad: 6.9 }
    ];

    const addLa = (sku, listaId, precioFinal, cbs, margen = 25, mo = 583.33, iva = 21, disp = true) => {
        master.articulosListas.push({
            id: master.articulosListas.length + 1,
            articulo_numero: sku,
            lista_id: listaId,
            precio_final: precioFinal,
            costo_base_sobrescrito: cbs,
            margen_ganancia: margen,
            costo_tiempo: mo,
            mano_obra_activa: true,
            iva,
            disponible: disp,
            es_patron: listaId === 1
        });
    };

    // APs (lista 1 mo=0)
    addLa('APMFS', 1, 5977.34 * 1.21, 5977.34, 0, 0);
    addLa('APMFST', 1, 8266.41 * 1.21, 8266.41, 0, 0);
    addLa('APSUBA', 1, 4000 * 1.21, 4000, 0, 0);
    addLa('APBAJA', 1, 6000 * 1.21, 6000, 0, 0);
    addLa('MPB', 1, 34496.66 * 1.21, 8624.165, 0, 1242.5);
    addLa('BFX50G', 1, 18530.94, 13098.16, 0, 2216.6667);
    addLa('MPGDFX6,9', 1, 57194.65 * 1.21, 8289.079, 0, 1166.67);
    addLa('GFGNFX1', 1, 14368.02, 11781.06, 0, 93.3333);

    // MFSx1: B2B Lista 1..6 al día (cbs 6052.79), Lista 8 Nodos atrasada (-$378.35 exacto)
    const pMfsL1 = Number((((6052.79 * 1.18) + 583.33) * 1.21).toFixed(2));
    const pMfsL2 = Number((((6052.79 * 1.40) + 583.33) * 1.21).toFixed(2));
    const pMfsL6 = Number((((6052.79 * 2.00) + 583.33) * 1.21).toFixed(2));
    addLa('MFSx1', 1, pMfsL1, 6052.79, 18, 583.33);
    addLa('MFSx1', 2, pMfsL2, 6052.79, 40, 583.33);
    addLa('MFSx1', 6, pMfsL6, 6052.79, 100, 583.33);
    addLa('MFSx1', 8, 9482.32, 5802.64, 25, 583.33); // objetivo round(((6052.79*1.25)+583.33)*1.21) = 9861 (+378.68)

    // MFSTx1: B2B Lista 1..6 al día (cbs 8341.86), Lista 8 Nodos atrasada (+$189.17)
    const pMfstL1 = Number((((8341.86 * 1.15) + 583.33) * 1.21).toFixed(2));
    const pMfstL6 = Number((((8341.86 * 1.80) + 583.33) * 1.21).toFixed(2));
    addLa('MFSTx1', 1, pMfstL1, 8341.86, 15, 583.33);
    addLa('MFSTx1', 2, pMfstL1, 8341.86, 15, 583.33, 21, false);
    addLa('MFSTx1', 6, pMfstL6, 8341.86, 80, 583.33);
    addLa('MFSTx1', 8, 13133.72, 8216.79, 25, 583.33); // objetivo round(((8341.86*1.25)+583.33)*1.21) = 13323 (+189.28)

    // MSUBx1 (Subió costo: BD 4075.45 vs Sim 5075.45) - presente en listas mayoristas 1, 2, 6
    addLa('MSUBx1', 1, Number((((4075.45 * 1.20) + 583.33) * 1.21).toFixed(2)), 4075.45, 20, 583.33);
    addLa('MSUBx1', 2, Number((((4075.45 * 1.20) + 583.33) * 1.21).toFixed(2)), 4075.45, 20, 583.33);
    addLa('MSUBx1', 6, Number((((4075.45 * 1.20) + 583.33) * 1.21).toFixed(2)), 4075.45, 20, 583.33);
    // MBAJx1 (Bajó costo: BD 6075.45 vs Sim 5075.45) - presente en listas mayoristas 1, 2, 6
    addLa('MBAJx1', 1, Number((((6075.45 * 1.20) + 583.33) * 1.21).toFixed(2)), 6075.45, 20, 583.33);
    addLa('MBAJx1', 2, Number((((6075.45 * 1.20) + 583.33) * 1.21).toFixed(2)), 6075.45, 20, 583.33);
    addLa('MBAJx1', 6, Number((((6075.45 * 1.20) + 583.33) * 1.21).toFixed(2)), 6075.45, 20, 583.33);

    // NUEZ1 (Mono LDN 2: B2B al día en 1, 2, 6; Lista 8 Nodos atrasada)
    const pNuezL1 = Number((((10075.45 * 1.25) + 583.33) * 1.21).toFixed(2));
    addLa('NUEZ1', 1, pNuezL1, 10075.45, 25, 583.33);
    addLa('NUEZ1', 2, pNuezL1, 10075.45, 25, 583.33);
    addLa('NUEZ1', 6, pNuezL1, 10075.45, 25, 583.33);
    addLa('NUEZ1', 8, 13000.00, 8000.00, 25, 583.33);

    // #109 Barritas & #134 Grana Flor en Producción (precios L8 redondeados a entero -> 0 falsos positivos)
    const addLdn56Art = (sku, cbBulto, cbsKg, m1, mo1, p8, m8, mo8) => {
        const pB2B = Number((((cbBulto * (1 + m1 / 100)) + mo1) * 1.21).toFixed(2));
        addLa(sku, 1, pB2B, cbsKg, m1, mo1);
        addLa(sku, 2, pB2B, cbsKg, m1, mo1);
        addLa(sku, 6, pB2B, cbsKg, m1, mo1);
        addLa(sku, 8, p8, cbsKg, m8, mo8);
    };
    addLdn56Art('BF24X50', 19093.71, 15911.4217, 15, 1166.67, 30291.00, 25, 1166.67);
    addLdn56Art('BF3X50', 2397.66, 15984.43, 15, 583.33, 4477.00, 30, 583.33);
    addLdn56Art('BF5X50', 3965.47, 15861.87, 15, 68.06, 5936.00, 22, 68.06);
    addLdn56Art('GDFX1', 11949.84, 11949.84, 15, 583.33, 18780.00, 25, 583.33);
    addLdn56Art('GDFX500G', 6008.74, 12017.47, 15, 583.33, 10158.00, 30, 583.33);
    addLdn56Art('GDFX200G', 2420.84, 12104.19, 15, 583.33, 4514.00, 30, 583.33);
}

async function main() {
    console.log('🧪 Iniciando verificación de Semáforos de 4 Estados y Separación B2B vs. Canal Nodos...');
    const pizarraHtml = fs.readFileSync(path.join(ROOT_DIR, 'src/produccion/pages/pizarra-simulacion.html'), 'utf8');
    const accordionCode = fs.readFileSync(path.join(ROOT_DIR, 'src/produccion/js/components/accordion-ldn1.js'), 'utf8');
    const helperCode = fs.readFileSync(path.join(ROOT_DIR, 'src/shared/busquedaArticuloHelper.js'), 'utf8');

    // 1. Verificar cache-buster y sintaxis de scripts inline + accordion-ldn1.js
    assert(pizarraHtml.includes('/js/components/accordion-ldn1.js?v=20261129_semaforos_nodos_pizarra'),
        'pizarra-simulacion.html debe incluir el nuevo cache-buster de accordion-ldn1.js');
    const inlineScripts = extraerScriptsInline(pizarraHtml);
    assert(inlineScripts.length > 0, 'Debe existir el bloque <script> principal en pizarra-simulacion.html');
    inlineScripts.forEach((src, i) => new vm.Script(src, { filename: `pizarra-inline-${i}.js` }));
    new vm.Script(accordionCode, { filename: 'accordion-ldn1.js' });

    const sb = buildContext();
    const master = crearFixtureMaster();
    llenarPreciosExactos(master);
    sb.setFixture(master);

    vm.runInContext(helperCode, sb.ctx);
    inlineScripts.forEach((src) => vm.runInContext(src, sb.ctx));
    vm.runInContext(accordionCode, sb.ctx);

    await sb.ctx.window.inicializarPizarra(true);

    // 2. Verificar los 4 estados de obtenerEstiloSemaforoPizarra
    const sAlDia = sb.ctx.window.obtenerEstiloSemaforoPizarra({ estaAlDia: true });
    const sSuba = sb.ctx.window.obtenerEstiloSemaforoPizarra({ estaAlDia: false, soloNodosPendiente: false, diffRef: 378.5 });
    const sBaja = sb.ctx.window.obtenerEstiloSemaforoPizarra({ estaAlDia: false, soloNodosPendiente: false, diffRef: -210.0 });
    const sNodos = sb.ctx.window.obtenerEstiloSemaforoPizarra({ estaAlDia: false, soloNodosPendiente: true, diffRef: 378.5 });

    assert.strictEqual(sAlDia.estado, 'AL_DIA');
    assert.strictEqual(sAlDia.icono, '🟢');
    assert.strictEqual(sSuba.estado, 'SUBA');
    assert.strictEqual(sSuba.icono, '🟠');
    assert.strictEqual(sSuba.flecha, '▲');
    assert.strictEqual(sBaja.estado, 'BAJA');
    assert.strictEqual(sBaja.icono, '🔵');
    assert.strictEqual(sBaja.flecha, '▼');
    assert.strictEqual(sBaja.color, '#38bdf8');
    assert.strictEqual(sNodos.estado, 'SOLO_NODOS');
    assert.strictEqual(sNodos.icono, '🏠');
    assert.strictEqual(sNodos.color, '#a78bfa');
    console.log('✅ 1. Sintaxis, cache-buster y helper 4 estados (AL_DIA / SUBA / BAJA / SOLO_NODOS): OK');

    // 3. Escenario real MFSx1 y MFSTx1: B2B al día + solo Lista 8 atrasada
    const mfsArt = master.articulosBunker.find(a => a.articulo_id === 'MFSx1');
    const mfstArt = master.articulosBunker.find(a => a.articulo_id === 'MFSTx1');
    const audMfs = sb.ctx.window.auditarArticuloHijoLDN4(mfsArt);
    const audMfst = sb.ctx.window.auditarArticuloHijoLDN4(mfstArt);

    assert.strictEqual(audMfs.estaAlDiaMayorista, true, 'MFSx1 debe tener B2B Mayorista 100% al día');
    assert.strictEqual(audMfs.soloNodosPendiente, true, 'MFSx1 debe marcar soloNodosPendiente=true');
    assert.strictEqual(audMfs.listasMayoristasDesactualizadas, 0);
    assert.strictEqual(audMfs.listasNodosDesactualizadas, 1);
    assert.strictEqual(audMfs.estadoSemaforo, 'SOLO_NODOS');
    assert.strictEqual(audMfst.estaAlDiaMayorista, true, 'MFSTx1 debe tener B2B Mayorista 100% al día');
    assert.strictEqual(audMfst.soloNodosPendiente, true, 'MFSTx1 debe marcar soloNodosPendiente=true');

    const audMix30 = sb.ctx.window.auditarEstadoSincronizacionMixLDN3(30);
    const audMix125 = sb.ctx.window.auditarEstadoSincronizacionMixLDN3(125);
    assert.strictEqual(audMix30.estaAlDiaMayorista, true);
    assert.strictEqual(audMix30.soloNodosPendiente, true);
    assert.strictEqual(audMix30.totalCambiosMayorista, 0);
    assert.strictEqual(audMix30.fraccionesSoloNodosPendientes, 1);
    assert.strictEqual(audMix30.estadoSemaforo, 'SOLO_NODOS');
    assert.strictEqual(audMix125.soloNodosPendiente, true);

    // 3b. renderizarMixes y bucle B2B vs Solo Nodos
    sb.ctx.window.filtroMixesLDN3 = null;
    sb.ctx.window.renderizarMixes();
    const mixesCont = sb.domNodes.get('container-mixes-list');
    const hdrNode = mixesCont.children.find(c => c.id === 'ldn3-unified-header');
    const hdrHtml = hdrNode ? hdrNode.innerHTML : '';
    assert(hdrHtml.includes('2 de') && hdrHtml.includes('cambios B2B pendientes'), 'Cabecera debe mostrar solo #201 y #202 (2 mixes B2B, no #30/#125)');
    assert(hdrHtml.includes('Solo Nodos (2)'), 'Cabecera/píldoras deben mostrar Solo Nodos (2) para #30 y #125');

    // Simular cierre de #201 y #202 -> verificar que lote B2B NO entra en bucle por #30/#125
    master.ingredientes.find(i => i.id === 401).costo_patron = 4000;
    master.ingredientes.find(i => i.id === 402).costo_patron = 6000;
    await sb.ctx.window.inicializarPizarra(true);

    sb.swalCalls.length = 0;
    await sb.ctx.window.sincronizarTodosLosMixesDesactualizadosLDN3();
    assert.strictEqual(sb.swalCalls.length, 1);
    const dbgMixes = [30, 125, 201, 202].map(id => {
        const a = sb.ctx.window.auditarEstadoSincronizacionMixLDN3(id);
        return `${id}:${a.estadoSemaforo}(may=${a.totalCambiosMayorista},nod=${a.fraccionesSoloNodosPendientes},${a.resumenDetalle})`;
    }).join(' | ');
    assert(sb.swalCalls[0].title.includes('B2B al Día'),
        `Lote B2B NO debe abrir cambios cuando solo queda Lista 8 (title="${sb.swalCalls[0].title}"; mixes=${dbgMixes})`);

    // Desde botón Solo Nodos sí debe listar #30 y #125 con checkbox premarcado
    sb.swalCalls.length = 0;
    sb.setSwalResponder({ isConfirmed: false });
    await sb.ctx.window.sincronizarTodosLosMixesDesactualizadosLDN3({ soloNodos: true });
    assert.strictEqual(sb.swalCalls.length, 1);
    assert(sb.swalCalls[0].title.includes('Canal Nodos en 2 Circuito(s)'), `Modo soloNodos debe abrir 2 circuitos Nodos`);
    assert(sb.swalCalls[0].html.includes('id="chk-nodos-mix-lote" checked'), 'Modo soloNodos debe premarcar chk-nodos-mix-lote');
    console.log('✅ 2. Escenario real MFSx1/MFSTx1 (SOLO_NODOS, fuera de lote B2B, 0 bucles mudos): OK');

    // 4. Redondeo entero Lista 8 elimina falsos positivos de #109 Barritas y #134 Grana Flor
    // Restaurar costo_patron 5000? Ojo: en #109 y #134 usamos 903/904 que ya coinciden con #109 y #134
    for (const skuOk of ['BF24X50', 'BF3X50', 'BF5X50', 'GDFX1', 'GDFX500G', 'GDFX200G']) {
        const art = master.articulosBunker.find(a => a.articulo_id === skuOk);
        const aHijo = sb.ctx.window.auditarArticuloHijoLDN4(art);
        assert.strictEqual(aHijo.estaAlDia, true, `${skuOk} con precio L8 redondeado al entero debe quedar estaAlDia=true (got lMay=${aHijo.listasMayoristasDesactualizadas}, lNod=${aHijo.listasNodosDesactualizadas}, maxDiffN=${aHijo.maxDiffNodos})`);
    }
    const aud109 = sb.ctx.window.auditarEstadoSincronizacionMixLDN3(109);
    const aud134 = sb.ctx.window.auditarEstadoSincronizacionMixLDN3(134);
    const aud5Direct = sb.ctx.window.auditarEstadoSincronizacionBarritasLDN5();
    const aud6FlorDirect = sb.ctx.window.auditarEstadoSincronizacionGranolaLDN6('FLOR');
    assert.strictEqual(aud5Direct.estaAlDia, true, `Barritas LDN 5 debe cerrar estaAlDia=true (got motivos=${aud5Direct.resumenDetalle})`);
    assert.strictEqual(aud6FlorDirect.estaAlDia, true, `Grana Flor LDN 6 debe cerrar estaAlDia=true (got motivos=${aud6FlorDirect.resumenDetalle})`);
    assert.strictEqual(aud109.estaAlDia, true, 'Pre-Mezcla #109 debe dar estaAlDia=true con L8 redondeada');
    assert.strictEqual(aud134.estaAlDia, true, 'Pre-Mezcla #134 debe dar estaAlDia=true con L8 redondeada');
    console.log('✅ 3. Redondeo entero Lista 8 (#109 Barritas y #134 Grana Flor = 0 falsos positivos): OK');

    // 5. Suba vs Baja en LDN 3 y Mono LDN 2 (auditarEstadoListasArticuloPizarra + auditarEstadoFraccionesMono)
    master.ingredientes.find(i => i.id === 401).costo_patron = 5000;
    master.ingredientes.find(i => i.id === 402).costo_patron = 5000;
    await sb.ctx.window.inicializarPizarra(true);

    const audSuba = sb.ctx.window.auditarEstadoSincronizacionMixLDN3(201);
    const audBaja = sb.ctx.window.auditarEstadoSincronizacionMixLDN3(202);
    assert.strictEqual(audSuba.estadoSemaforo, 'SUBA', 'Mix #201 (4000->5000) debe ser SUBA');
    assert.strictEqual(audBaja.estadoSemaforo, 'BAJA', 'Mix #202 (6000->5000) debe ser BAJA');

    // Mono LDN 2 NUEZ1 (B2B al día, Lista 8 atrasada)
    const estadoMonoNodos = sb.ctx.window.auditarEstadoFraccionesMono(500);
    assert.strictEqual(estadoMonoNodos.todosAlDiaMayorista, true);
    assert.strictEqual(estadoMonoNodos.soloNodosPendiente, true);
    assert.strictEqual(estadoMonoNodos.estadoSemaforo, 'SOLO_NODOS');
    assert.strictEqual(estadoMonoNodos.pendientes, 0, 'pendientes B2B debe ser 0 cuando solo falta Lista 8');
    assert.strictEqual(estadoMonoNodos.pendientesSoloNodos, 1);

    // Mono LDN 2 Suba y Baja simulando variación del bulto Nuez (#500 <-> NUEZ10)
    master.articulosBunker.find(a => a.articulo_id === 'NUEZ10').costo_base = 120000;
    master.ingredientes.find(i => i.id === 500).costo_patron = 12000;
    await sb.ctx.window.inicializarPizarra(true);
    const estadoMonoSuba = sb.ctx.window.auditarEstadoFraccionesMono(500);
    assert.strictEqual(estadoMonoSuba.estadoSemaforo, 'SUBA');

    master.articulosBunker.find(a => a.articulo_id === 'NUEZ10').costo_base = 80000;
    master.ingredientes.find(i => i.id === 500).costo_patron = 8000;
    await sb.ctx.window.inicializarPizarra(true);
    const estadoMonoBaja = sb.ctx.window.auditarEstadoFraccionesMono(500);
    assert.strictEqual(estadoMonoBaja.estadoSemaforo, 'BAJA');

    // renderBloqueOptInNodosPizarra: desmarcado por defecto, marcado solo con checkedByDefault=true
    const blkDefault = sb.ctx.window.renderBloqueOptInNodosPizarra({ tieneNodos: true, skusNodos: ['MFSx1'], ofertasCount: 3 }, 'chk-test');
    const blkChecked = sb.ctx.window.renderBloqueOptInNodosPizarra({ tieneNodos: true, skusNodos: ['MFSx1'], ofertasCount: 3 }, 'chk-test', { checkedByDefault: true });
    assert(!blkDefault.includes('checked'), 'Opt-in Nodos debe renderizarse desmarcado por defecto');
    assert(blkChecked.includes('id="chk-test" checked'), 'Opt-in Nodos debe renderizarse marcado cuando checkedByDefault=true');
    console.log('✅ 4. Semáforos SUBA/BAJA en LDN 3/LDN 2 + opt-in Nodos: OK');

    console.log('🎉 VERIFICACIÓN DE SEMÁFOROS Y CANAL NODOS EN PIZARRA COMPLETADA CON 0 ERRORES.');
}

main().catch((err) => {
    console.error('❌ FALLO EN VERIFICACIÓN DE SEMÁFOROS:', err);
    process.exit(1);
});
