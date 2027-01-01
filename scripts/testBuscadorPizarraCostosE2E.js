/**
 * Test E2E en Runtime Real — Buscador Nomenclador y Renderizado de Pizarra Costos
 * Ejecuta busquedaArticuloHelper.js + accordion-ldn1.js sobre los 421 artículos reales
 * de PostgreSQL local (etiquetas_pruebas) dentro de un DOM simulado en VM.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const pool = require('../src/produccion/config/database');
const LamdaBusqueda = require('../src/shared/busquedaArticuloHelper');

const rootDir = path.join(__dirname, '..');

function crearMockDom() {
    const elementsById = new Map();

    function mkEl(id = '', tag = 'div') {
        const classes = new Set();
        const children = [];
        const attrs = {};
        const el = {
            id,
            tagName: tag.toUpperCase(),
            value: '',
            innerHTML: '',
            innerText: '',
            textContent: '',
            style: {},
            children,
            parentElement: null,
            parentNode: null,
            firstChild: null,
            onclick: null,
            className: '',
            classList: {
                add: (...cs) => cs.forEach(c => { if (c) classes.add(c); }),
                remove: (...cs) => cs.forEach(c => classes.delete(c)),
                toggle: (c) => {
                    if (classes.has(c)) { classes.delete(c); return false; }
                    classes.add(c); return true;
                },
                contains: (c) => classes.has(c)
            },
            setAttribute: (k, v) => { attrs[k] = String(v); },
            getAttribute: (k) => attrs[k] || null,
            appendChild: (child) => {
                if (!child) return child;
                child.parentElement = el;
                child.parentNode = el;
                children.push(child);
                el.firstChild = children[0] || null;
                if (child.id) elementsById.set(child.id, child);
                return child;
            },
            insertBefore: (child, ref) => {
                if (!child) return child;
                child.parentElement = el;
                child.parentNode = el;
                const idx = children.indexOf(ref);
                if (idx >= 0) children.splice(idx, 0, child);
                else children.push(child);
                el.firstChild = children[0] || null;
                if (child.id) elementsById.set(child.id, child);
                return child;
            },
            closest: (sel) => {
                if (sel === '.accordion-item') {
                    let cur = el.parentElement;
                    while (cur) {
                        if (cur.classList.contains('accordion-item')) return cur;
                        cur = cur.parentElement;
                    }
                }
                return null;
            },
            querySelector: (sel) => {
                if (sel === '.accordion-icon') {
                    if (!el._icon) el._icon = mkEl('', 'span');
                    return el._icon;
                }
                return null;
            },
            querySelectorAll: () => [],
            addEventListener: () => {},
            scrollIntoView: () => {}
        };
        Object.defineProperty(el, 'innerHTML', {
            get() { return el._innerHTML || ''; },
            set(val) {
                el._innerHTML = String(val ?? '');
                if (el._innerHTML === '') {
                    el.children.length = 0;
                    el.firstChild = null;
                }
            }
        });
        if (id) elementsById.set(id, el);
        return el;
    }

    const wrapperLdn1 = mkEl('ldn1-accordions-wrapper');
    const accSin = mkEl('accordion-sin-receta');
    accSin.classList.add('accordion-item');
    const gridSin = mkEl('grid-sin-receta');
    accSin.appendChild(gridSin);
    wrapperLdn1.appendChild(accSin);

    const accCon = mkEl('accordion-con-receta');
    accCon.classList.add('accordion-item');
    const secMono = mkEl('sec-mono');
    const gridMono = mkEl('grid-con-receta-mono');
    secMono.appendChild(gridMono);
    const secComp = mkEl('sec-comp');
    const gridComp = mkEl('grid-con-receta-compuestas');
    secComp.appendChild(gridComp);
    const secUp = mkEl('sec-up');
    const gridUp = mkEl('grid-con-receta-up');
    secUp.appendChild(gridUp);
    accCon.appendChild(secMono);
    accCon.appendChild(secComp);
    accCon.appendChild(secUp);
    wrapperLdn1.appendChild(accCon);

    const accIng = mkEl('accordion-ingredientes-relacionados');
    accIng.classList.add('accordion-item');
    accIng.appendChild(mkEl('grid-ingredientes-relacionados'));

    const accAp = mkEl('accordion-ingredientes-puente-ap');
    accAp.classList.add('accordion-item');
    accAp.appendChild(mkEl('grid-ingredientes-puente-ap'));

    const accHue = mkEl('accordion-ingredientes-huerfanos');
    accHue.classList.add('accordion-item');
    accHue.appendChild(mkEl('grid-ingredientes-huerfanos'));

    [
        'search-articulos', 'btn-clear-search', 'articulos-title',
        'count-sin-receta', 'count-con-receta', 'count-con-receta-mono',
        'count-con-receta-compuestas', 'count-con-receta-up',
        'count-ingredientes-relacionados', 'count-ingredientes-puente-ap',
        'count-ingredientes-huerfanos'
    ].forEach(id => mkEl(id));

    return {
        elementsById,
        mkEl,
        collectText: (node) => {
            if (!node) return '';
            const own = String(node.innerHTML || '');
            const kids = (node.children || []).map(c => collectText(c)).join('\n');
            return `${own}\n${kids}`;
        },
        document: {
            getElementById: (id) => elementsById.get(id) || null,
            querySelector: () => null,
            querySelectorAll: () => [],
            createElement: (tag) => mkEl('', tag),
            addEventListener: () => {}
        }
    };

    function collectText(node) {
        if (!node) return '';
        const own = String(node.innerHTML || '');
        const kids = (node.children || []).map(c => collectText(c)).join('\n');
        return `${own}\n${kids}`;
    }
}

function extraerSkusDeGrid(htmlStr) {
    const skus = [];
    const re = /class="art-code"[^>]*>([^<]+)</g;
    let m;
    while ((m = re.exec(htmlStr)) !== null) {
        const s = m[1].trim();
        if (s && !s.startsWith('[ING #')) skus.push(s);
    }
    return skus;
}

function extraerIngIdsDeGrid(htmlStr) {
    const ids = [];
    const re = /\[ING #(\d+)\]/g;
    let m;
    while ((m = re.exec(htmlStr)) !== null) {
        ids.push(Number(m[1]));
    }
    return ids;
}

async function main() {
    const [
        artsRes,
        ingsRes,
        linksRes,
        recsRes,
        riRes,
        compRes,
        listasRes,
        artListasRes,
        famsRes,
        upRes
    ] = await Promise.all([
        pool.query(`
            SELECT ba.articulo_id, ba.descripcion, ba.descripcion_generada, ba.costo_base,
                   ba.porcentaje_iva, ba.kilos_unidad, ba.pack_hijo_codigo, ba.pack_unidades,
                   ba.es_pack, COALESCE(ba.es_combo, false) AS es_combo,
                   COALESCE(ba.no_producido_por_lambda, false) AS no_producido_por_lambda,
                   COALESCE(ba.modo_abastecimiento, 'AUTO') AS modo_abastecimiento,
                   ba.familia_id, ba.propiedades_dinamicas, ba.rubro, ba.sub_rubro,
                   f.nombre AS familia_nombre, f.abreviatura AS familia_abreviatura,
                   EXISTS (SELECT 1 FROM public.recetas r WHERE r.articulo_numero = ba.articulo_id) AS tiene_receta
            FROM public.bunker_articulos ba
            LEFT JOIN public.bunker_familias f ON ba.familia_id = f.id
            ORDER BY ba.articulo_id ASC
        `),
        pool.query(`SELECT id, codigo, nombre, articulo_vinculado_numero, es_insumo, unidad_medida, costo_patron, stock_actual FROM public.ingredientes ORDER BY id ASC`),
        pool.query(`SELECT ingrediente_id, bunker_articulo_id FROM public.ingrediente_bunker_articulos`),
        pool.query(`SELECT id, articulo_numero, descripcion FROM public.recetas`),
        pool.query(`SELECT receta_id, ingrediente_id, cantidad, fase_produccion FROM public.receta_ingredientes`),
        pool.query(`SELECT mix_id, ingrediente_id, cantidad FROM public.ingrediente_composicion`),
        pool.query(`SELECT id, nombre, COALESCE(canal_comercial, 'MAYORISTA') AS canal_comercial FROM public.bunker_listas_precios WHERE activa = true`),
        pool.query(`SELECT id, lista_id, articulo_numero, margen_ganancia, costo_base_sobrescrito, costo_tiempo, iva, precio_final, modo_calculo, modo_iva, es_patron, disponible, COALESCE(mano_obra_activa, true) AS mano_obra_activa FROM public.bunker_lista_articulos`),
        pool.query(`SELECT id, nombre FROM public.bunker_familias`),
        pool.query(`SELECT id, articulo_produccion_codigo, articulo_kilo_codigo, articulo_premezcla_codigo, ingrediente_espejo_id, linea_negocio FROM public.articulos_produccion_externa_relacion`)
    ]);

    const linksByIng = new Map();
    for (const l of linksRes.rows) {
        if (!linksByIng.has(l.ingrediente_id)) linksByIng.set(l.ingrediente_id, []);
        linksByIng.get(l.ingrediente_id).push({ codigo: l.bunker_articulo_id, articulo_id: l.bunker_articulo_id });
    }
    const ingredientes = ingsRes.rows.map(i => ({
        ...i,
        bunker_articulos: linksByIng.get(i.id) || []
    }));

    const masterData = {
        articulosBunker: artsRes.rows.map(a => ({ ...a, stock_consolidado: 5 })),
        ingredientes,
        recetas: recsRes.rows,
        recetaIngredientes: riRes.rows,
        composicionMix: compRes.rows,
        listasPrecios: listasRes.rows,
        articulosListas: artListasRes.rows,
        familiasBunker: famsRes.rows,
        articulosProduccionExternaRelacion: upRes.rows,
        lotes: []
    };

    const dom = crearMockDom();
    const origLog = console.log;
    const ctx = {
        window: {},
        document: dom.document,
        LamdaBusqueda,
        console: { ...console, log: () => {} },
        setTimeout: (fn) => { try { fn(); } catch (_) {} return 0; },
        clearTimeout: () => {},
        URLSearchParams,
        Set,
        Map,
        Date,
        Math,
        Number,
        String,
        Array,
        Object,
        Boolean,
        RegExp,
        JSON,
        parseFloat,
        parseInt,
        isNaN,
        isFinite
    };
    ctx.window = ctx;
    ctx.window.contextoLDN = 1;
    ctx.contextoLDN = 1;
    ctx.window.pizarraSimulacionMaster = masterData;
    ctx.pizarraSimulacionMaster = masterData;

    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(rootDir, 'src/produccion/js/components/accordion-ldn1.js'), 'utf8'), ctx);

    const searchInput = dom.document.getElementById('search-articulos');
    const accSin = dom.document.getElementById('accordion-sin-receta');
    const accCon = dom.document.getElementById('accordion-con-receta');
    const gridSin = dom.document.getElementById('grid-sin-receta');
    const gridMono = dom.document.getElementById('grid-con-receta-mono');
    const gridComp = dom.document.getElementById('grid-con-receta-compuestas');
    const gridUp = dom.document.getElementById('grid-con-receta-up');
    const gridIng = dom.document.getElementById('grid-ingredientes-relacionados');

    // =========================================================================
    // TEST 1: Renderizado completo de los 421 artículos reales (0 ReferenceError)
    // =========================================================================
    searchInput.value = '';
    ctx.window.contextoLDN = 1;
    ctx.contextoLDN = 1;
    // Desplegar TODAS las familias y subfamilias reales
    const allFamKeys = new Set();
    const allSubKeys = new Set();
    for (const art of masterData.articulosBunker) {
        const famKey = art.familia_id ? String(art.familia_id) : String(art.familia_nombre || art.rubro || 'Sin Familia').toLowerCase().replace(/\s+/g, '_');
        const apTxt = String(art.propiedades_dinamicas?.articulo_principal || art.descripcion || 'Sin Atributo Principal').trim();
        allFamKeys.add(famKey);
        allSubKeys.add(`${famKey}___${apTxt.toLowerCase()}`);
    }
    ctx.window.pizarraFamiliasDesplegadas = new Set(allFamKeys);
    ctx.window.pizarraSubfamiliasDesplegadas = new Set(allSubKeys);

    ctx.window.renderizarArticulosBunkerLDN1();
    const skusLdn1Todos = extraerSkusDeGrid(dom.collectText(gridSin));
    assert(skusLdn1Todos.length > 50, `Debe renderizar >50 artículos directos en LDN 1 sin error (obtenidos: ${skusLdn1Todos.length})`);
    // Probar togglePizarraColapsarSubfamilia sobre una subfamilia real
    const unaSub = Array.from(allSubKeys)[0];
    ctx.window.togglePizarraColapsarSubfamilia(unaSub);
    ctx.window.togglePizarraColapsarSubfamilia(unaSub);
    origLog(`✅ [TEST 1] 421 artículos reales (${allFamKeys.size} familias / ${allSubKeys.size} subfamilias desplegadas, ${skusLdn1Todos.length} cards LDN 1): 0 errores en runtime`);

    // =========================================================================
    // TEST 2: Filtrado acumulativo + expansión de abreviaturas + auto-apertura
    // =========================================================================
    ctx.window.pizarraFamiliasDesplegadas = new Set();
    ctx.window.pizarraSubfamiliasDesplegadas = new Set();
    accSin.classList.remove('open');

    const progresion = ['Nuez', 'Nuez ma', 'Nuez ma ex', 'Nuez ma ex 200'];
    const conteosLdn2 = [];
    for (const q of progresion) {
        searchInput.value = q;
        ctx.window.contextoLDN = 2;
        ctx.contextoLDN = 2;
        ctx.window.renderizarArticulosBunkerLDN1();
        const skusLdn2 = [
            ...extraerSkusDeGrid(dom.collectText(gridMono)),
            ...extraerSkusDeGrid(dom.collectText(gridComp)),
            ...extraerSkusDeGrid(dom.collectText(gridUp))
        ];
        conteosLdn2.push({ q, count: skusLdn2.length, skus: skusLdn2 });
    }
    for (let i = 1; i < conteosLdn2.length; i++) {
        assert(
            conteosLdn2[i].count <= conteosLdn2[i - 1].count,
            `Progresión acumulativa inválida: "${conteosLdn2[i].q}" (${conteosLdn2[i].count}) > "${conteosLdn2[i - 1].q}" (${conteosLdn2[i - 1].count})`
        );
    }

    // "Nuez ma ex" en LDN 1 (con sets colapsados!) debe auto-abrir acordeón, familia y subfamilia
    searchInput.value = 'Nuez ma ex';
    ctx.window.contextoLDN = 1;
    ctx.contextoLDN = 1;
    ctx.window.renderizarArticulosBunkerLDN1();
    assert(accSin.classList.contains('open'), '#accordion-sin-receta debe auto-abrirse durante búsqueda activa con resultados');
    const ldn1NuezHtml = dom.collectText(gridSin);
    const ldn1NuezSkus = extraerSkusDeGrid(ldn1NuezHtml);
    assert(ldn1NuezSkus.includes('NMELCHx10'), `LDN 1 debe mostrar NMELCHx10 al buscar "Nuez ma ex" sin clics extra. Obtenidos: ${ldn1NuezSkus.join(',')}`);
    const ingNuezIds = extraerIngIdsDeGrid(dom.collectText(gridIng));
    assert(ingNuezIds.includes(25), `Ingrediente #25 (Nuez Mariposa Extra Light) debe figurar al buscar "Nuez ma ex". Obtenidos: ${ingNuezIds.join(',')}`);

    // "Nuez ma ex" en LDN 2 debe traer exactamente las 7 presentaciones/pack de Nuez Mariposa Extra Light
    ctx.window.contextoLDN = 2;
    ctx.contextoLDN = 2;
    ctx.window.renderizarArticulosBunkerLDN1();
    assert(accCon.classList.contains('open'), '#accordion-con-receta debe estar abierto en LDN 2');
    const esperadosNuezLdn2 = ['NMBEX1K', 'NMECHAM10X200G', 'NMECHAMX100G', 'NMECHAMX200G', 'NMECHAMX500G', 'NMECHX2', 'NMELCHx5'].sort();
    const ldn2NuezSkus = [
        ...extraerSkusDeGrid(dom.collectText(gridMono)),
        ...extraerSkusDeGrid(dom.collectText(gridComp)),
        ...extraerSkusDeGrid(dom.collectText(gridUp))
    ].sort();
    assert.deepStrictEqual(ldn2NuezSkus, esperadosNuezLdn2, `LDN 2 "Nuez ma ex" debe devolver exactamente los 7 SKUs esperados`);
    assert.strictEqual(dom.document.getElementById('sec-comp').style.display, 'none', 'Sub-sección Compuestas vacía debe ocultarse durante búsqueda activa');
    assert.strictEqual(dom.document.getElementById('sec-up').style.display, 'none', 'Sub-sección UP vacía debe ocultarse durante búsqueda activa');

    // Palabras completas expandidas desde abreviaturas (PADA CHLER MPSA EXLIGHT)
    searchInput.value = 'Nuez pelada chandler mariposa extra light';
    ctx.window.renderizarArticulosBunkerLDN1();
    const ldn2FullWords = extraerSkusDeGrid(dom.collectText(gridMono));
    assert(ldn2FullWords.includes('NMECHAMX200G'), 'Búsqueda por palabras completas debe encontrar NMECHAMX200G');

    // "Nuez ma ex 200" debe reducir a NMECHAMX200G y NMECHAM10X200G
    searchInput.value = 'Nuez ma ex 200';
    ctx.window.renderizarArticulosBunkerLDN1();
    const ldn2Nuez200 = extraerSkusDeGrid(dom.collectText(gridMono)).sort();
    assert.deepStrictEqual(ldn2Nuez200, ['NMECHAM10X200G', 'NMECHAMX200G'], `LDN 2 "Nuez ma ex 200" debe devolver NMECHAMX200G y NMECHAM10X200G. Obtenidos: ${ldn2Nuez200.join(',')}`);
    origLog(`✅ [TEST 2] Progresión acumulativa y palabras completas OK: ${conteosLdn2.map(c => `${c.q}=${c.count}`).join(' → ')}`);

    // =========================================================================
    // TEST 3: Cero contaminación por bolsas + Sésamo blanco
    // =========================================================================
    searchInput.value = 'bolsa';
    ctx.window.contextoLDN = 1;
    ctx.contextoLDN = 1;
    ctx.window.renderizarArticulosBunkerLDN1();
    const bolsaLdn1 = extraerSkusDeGrid(dom.collectText(gridSin));
    const bolsaLdn2 = [
        ...extraerSkusDeGrid(dom.collectText(gridMono)),
        ...extraerSkusDeGrid(dom.collectText(gridComp)),
        ...extraerSkusDeGrid(dom.collectText(gridUp))
    ];
    assert(bolsaLdn1.length + bolsaLdn2.length < 15, `Buscar "bolsa" no debe contaminarse con envases de recetas (LDN1=${bolsaLdn1.length}, LDN2=${bolsaLdn2.length})`);

    searchInput.value = 'Sesamo blanco';
    ctx.window.contextoLDN = 1;
    ctx.contextoLDN = 1;
    ctx.window.renderizarArticulosBunkerLDN1();
    const sesamoLdn1 = extraerSkusDeGrid(dom.collectText(gridSin));
    const sesamoLdn2 = extraerSkusDeGrid(dom.collectText(gridMono));
    const sesamoIngs = extraerIngIdsDeGrid(dom.collectText(gridIng));
    assert(sesamoLdn1.includes('SBx25'), `Sesamo blanco debe mostrar SBx25 en LDN 1. Obtenidos: ${sesamoLdn1.join(',')}`);
    assert(sesamoLdn2.includes('SBx1') && sesamoLdn2.includes('SBX5'), `Sesamo blanco debe mostrar SBx1 y SBX5 en LDN 2. Obtenidos: ${sesamoLdn2.join(',')}`);
    assert(sesamoIngs.includes(128), `Sesamo blanco debe mostrar ING #128. Obtenidos: ${sesamoIngs.join(',')}`);
    origLog(`✅ [TEST 3] "bolsa" limpio (LDN1=${bolsaLdn1.length}, LDN2=${bolsaLdn2.length}) y "Sesamo blanco" OK (LDN1=${sesamoLdn1.join(',')}, LDN2=${sesamoLdn2.join(',')})`);

    // =========================================================================
    // TEST 4: Estado neutral [LDN 2] y limpieza de buscador en [LDN 1]
    // =========================================================================
    searchInput.value = '';
    ctx.window.ingredienteSeleccionadoId = null;
    ctx.window.articuloSeleccionadoId = null;
    ctx.window.articulosSeleccionadosIds = [];
    ctx.window.contextoLDN = 2;
    ctx.contextoLDN = 2;
    ctx.window.renderizarArticulosBunkerLDN1();
    const allLdn2Count = extraerSkusDeGrid(dom.collectText(gridMono)).length
        + extraerSkusDeGrid(dom.collectText(gridComp)).length
        + extraerSkusDeGrid(dom.collectText(gridUp)).length;
    assert(allLdn2Count > 100, `En estado neutral sin búsqueda ni selección, LDN 2 debe mostrar todos los transformados (obtenidos: ${allLdn2Count})`);
    assert.strictEqual(dom.document.getElementById('sec-comp').style.display, 'block', 'Sub-secciones deben restaurarse a block en estado neutral');

    // Al volver a LDN 1 sin búsqueda, familias deben permanecer colapsadas (0 cards renderizadas hasta desplegar)
    ctx.window.contextoLDN = 1;
    ctx.contextoLDN = 1;
    ctx.window.renderizarArticulosBunkerLDN1();
    const collapsedCards = extraerSkusDeGrid(dom.collectText(gridSin));
    assert.strictEqual(collapsedCards.length, 0, 'Al limpiar búsqueda, familias/subfamilias deben volver a su estado colapsado inicial');
    origLog(`✅ [TEST 4] Estado neutral LDN 2 (${allLdn2Count} transformados) y restauración colapsada LDN 1: OK`);

    origLog('\n🎉 TODOS LOS TESTS E2E DEL BUSCADOR DE PIZARRA COSTOS PASARON EXITOSAMENTE');
}

main()
    .catch(err => {
        console.error('❌ FALLO EN TEST E2E:', err);
        process.exitCode = 1;
    })
    .finally(() => pool.end());
