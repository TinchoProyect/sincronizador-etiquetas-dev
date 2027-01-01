'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const pool = require('../src/produccion/config/database');
const grafo = require('../src/produccion/services/costosGrafoService');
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
      innerText: '',
      textContent: '',
      style: {},
      dataset: {},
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
      removeAttribute: (k) => { delete attrs[k]; },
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
        if (sel === '.ldn3-collapsible-body') {
          if (!el._collapsibleBody) el._collapsibleBody = mkEl('', 'div');
          return el._collapsibleBody;
        }
        return null;
      },
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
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
  accSin.appendChild(mkEl('grid-sin-receta'));
  wrapperLdn1.appendChild(accSin);

  const accCon = mkEl('accordion-con-receta');
  accCon.classList.add('accordion-item');
  const secMono = mkEl('sec-mono'); secMono.appendChild(mkEl('grid-con-receta-mono'));
  const secComp = mkEl('sec-comp'); secComp.appendChild(mkEl('grid-con-receta-compuestas'));
  const secUp = mkEl('sec-up'); secUp.appendChild(mkEl('grid-con-receta-up'));
  accCon.appendChild(secMono); accCon.appendChild(secComp); accCon.appendChild(secUp);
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
    'count-ingredientes-huerfanos', 'contrast-section', 'contrast-art-header',
    'dashboard-container', 'nodos-cotizador-container', 'combos-ldn8-container',
    'left-panel', 'right-panel', 'container-mixes-list',
    'container-articulos-puente-list', 'container-ingredientes-simples-list'
  ].forEach(id => mkEl(id));

  function collectText(node) {
    if (!node) return '';
    const own = String(node.innerHTML || '');
    const kids = (node.children || []).map(c => collectText(c)).join('\n');
    return `${own}\n${kids}`;
  }

  return {
    elementsById,
    collectText,
    document: {
      getElementById: (id) => {
        if (!elementsById.has(id)) elementsById.set(id, mkEl(id));
        return elementsById.get(id);
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => mkEl('', tag),
      addEventListener: () => {},
      body: mkEl('body')
    }
  };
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

async function cargarMasterDesdeTx(client) {
  const [
    artsRes, ingsRes, linksRes, recsRes, riRes, recArtsRes,
    compRes, listasRes, artListasRes, bliRes, famsRes, upRes, combosRes
  ] = await Promise.all([
    client.query(`
      SELECT ba.*, f.nombre AS familia_nombre, f.abreviatura AS familia_abreviatura,
             EXISTS (SELECT 1 FROM public.recetas r WHERE LOWER(BTRIM(r.articulo_numero)) = LOWER(BTRIM(ba.articulo_id))) AS tiene_receta
      FROM public.bunker_articulos ba
      LEFT JOIN public.bunker_familias f ON ba.familia_id = f.id
      ORDER BY ba.articulo_id ASC
    `),
    client.query(`SELECT * FROM public.ingredientes ORDER BY id ASC`),
    client.query(`SELECT ingrediente_id, bunker_articulo_id, es_vinculo_costo_primario FROM public.ingrediente_bunker_articulos`),
    client.query(`SELECT DISTINCT ON (UPPER(BTRIM(articulo_numero))) id, articulo_numero, descripcion, enlazado_externo FROM public.recetas WHERE COALESCE(BTRIM(articulo_numero), '') <> '' ORDER BY UPPER(BTRIM(articulo_numero)), fecha_creacion DESC NULLS LAST, id DESC`),
    client.query(`SELECT receta_id, ingrediente_id, cantidad, fase_produccion FROM public.receta_ingredientes`),
    client.query(`SELECT receta_id, articulo_numero, cantidad FROM public.receta_articulos`),
    client.query(`SELECT mix_id, ingrediente_id, cantidad FROM public.ingrediente_composicion`),
    client.query(`SELECT id, nombre, COALESCE(canal_comercial, 'MAYORISTA') AS canal_comercial FROM public.bunker_listas_precios WHERE activa = true ORDER BY id ASC`),
    client.query(`SELECT DISTINCT ON (lista_id, UPPER(BTRIM(articulo_numero))) * FROM public.bunker_lista_articulos ORDER BY lista_id ASC, UPPER(BTRIM(articulo_numero)) ASC, COALESCE(disponible, false) DESC, updated_at DESC NULLS LAST, id DESC`),
    client.query(`
      SELECT li.*, COALESCE(ing.costo_patron, ba.costo_base, li.costo_unitario_capturado, 0) AS costo_unitario_capturado
      FROM public.bunker_lista_insumos li
      LEFT JOIN public.ingredientes ing
        ON ing.id = (CASE WHEN li.insumo_articulo_numero ~ '^[0-9]+$' THEN li.insumo_articulo_numero::int ELSE NULL END)
      LEFT JOIN public.bunker_articulos ba
        ON LOWER(BTRIM(ba.articulo_id)) = LOWER(BTRIM(li.insumo_articulo_numero))
    `),
    client.query(`SELECT id, nombre FROM public.bunker_familias`),
    client.query(`SELECT * FROM public.articulos_produccion_externa_relacion`),
    client.query(`SELECT * FROM public.bunker_combos_componentes`)
  ]);

  const linksByIng = new Map();
  for (const l of linksRes.rows) {
    if (!linksByIng.has(l.ingrediente_id)) linksByIng.set(l.ingrediente_id, []);
    linksByIng.get(l.ingrediente_id).push({
      codigo: l.bunker_articulo_id,
      articulo_id: l.bunker_articulo_id,
      bunker_articulo_id: l.bunker_articulo_id,
      es_vinculo_costo_primario: l.es_vinculo_costo_primario
    });
  }
  const ingredientes = ingsRes.rows.map(i => ({ ...i, bunker_articulos: linksByIng.get(i.id) || [] }));

  return {
    articulosBunker: artsRes.rows.map(a => ({ ...a, stock_consolidado: 5 })),
    ingredientes,
    recetas: recsRes.rows,
    recetaIngredientes: riRes.rows,
    recetaArticulos: recArtsRes.rows,
    composicionMix: compRes.rows,
    listasPrecios: listasRes.rows,
    articulosListas: artListasRes.rows,
    insumosListas: bliRes.rows,
    familiasBunker: famsRes.rows,
    articulosProduccionExternaRelacion: upRes.rows,
    combosComponentes: combosRes.rows,
    lotes: []
  };
}

async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const dom = crearMockDom();
    const html = fs.readFileSync(path.join(rootDir, 'src/produccion/pages/pizarra-simulacion.html'), 'utf8');
    const accordionCode = fs.readFileSync(path.join(rootDir, 'src/produccion/js/components/accordion-ldn1.js'), 'utf8');
    const consolaCode = fs.readFileSync(path.join(rootDir, 'src/produccion/js/components/consolaImpactoCascada.js'), 'utf8');
    const modalCostosCode = fs.readFileSync(path.join(rootDir, 'src/produccion/js/components/modalGestionCostos.js'), 'utf8');
    const mainScript = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)]
      .map(m => m[1])
      .find(s => s.includes('function auditarEstadoSincronizacionMixLDN3'));
    assert(mainScript, 'No se encontró script inline principal');

    const master = await cargarMasterDesdeTx(client);
    const radar = await grafo.obtenerRadarCostos(client, { incluirCatalogoSelectores: false });

    const ctx = {
      window: {},
      document: dom.document,
      LamdaBusqueda,
      console: { log: () => {}, warn: () => {}, error: console.error },
      setTimeout: () => 0,
      clearTimeout: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      location: { search: '', href: '' },
      URLSearchParams,
      fetch: async () => ({ ok: true, json: async () => ({}) }),
      Swal: { fire: async () => ({ isConfirmed: false }), close: () => {}, showLoading: () => {} },
      Math, Number, String, Boolean, Array, Object, Set, Map, Date, JSON, RegExp, Error, Promise,
      parseFloat, parseInt, isNaN, isFinite
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;

    vm.createContext(ctx);
    vm.runInContext(accordionCode, ctx, { filename: 'accordion-ldn1.js' });
    vm.runInContext(mainScript, ctx, { filename: 'pizarra-simulacion-inline.js' });

    ctx.__masterInit = master;
    ctx.__radarInit = radar;
    vm.runInContext(`
      window.pizarraSimulacionMaster = window.__masterInit;
      window.pizarraRadarOficial = window.__radarInit;
      restaurarDatosEnMemoria();
    `, ctx);

    const searchInput = dom.document.getElementById('search-articulos');
    const gridSin = dom.document.getElementById('grid-sin-receta');
    const gridIng = dom.document.getElementById('grid-ingredientes-relacionados');
    const gridMono = dom.document.getElementById('grid-con-receta-mono');
    const artTitle = dom.document.getElementById('articulos-title');

    // CASO 1: Buscar "nuez ma" en LDN 1 y seleccionar NMAMAF2X5 -> destaca #58 arriba y atenúa #25
    searchInput.value = 'nuez ma';
    vm.runInContext(`
      window.contextoLDN = 1;
      contextoLDN = 1;
      window.seleccionarArticuloMulti('NMAMAF2X5', null);
    `, ctx);

    const ldn1Html = dom.collectText(gridSin);
    assert(ldn1Html.includes('🔗 Ingrediente: [#58] Nuez Mariposa Light para Mix'), 'Caso 1: tarjeta NMAMAF2X5 debe mostrar píldora explícita del ingrediente [#58]');
    assert(gridIng.children.length >= 2, 'Caso 1: gridIng debe mostrar al menos #58 y #25 al buscar "nuez ma"');
    const primerIng = gridIng.children[0];
    assert.strictEqual(primerIng.id, 'ing-card-58', `Caso 1: primer ingrediente debe ser ing-card-58, obtuvo ${primerIng.id}`);
    assert(primerIng.innerHTML.includes('🎯 VINCULADO A [NMAMAF2X5]'), 'Caso 1: #58 debe exhibir badge 🎯 VINCULADO A [NMAMAF2X5]');
    assert.strictEqual(primerIng.style.border, '2px solid #10b981', 'Caso 1: #58 debe tener borde verde destacado');
    const ing25 = gridIng.children.find(c => c.id === 'ing-card-25');
    assert(ing25 && ing25.style.opacity === '0.48', `Caso 1: #25 (no vinculado a NMAMAF2X5) debe quedar atenuado (opacity 0.48), obtuvo ${ing25?.style?.opacity}`);

    // También buscando "ambar", #58 debe seguir apareciendo y primero
    searchInput.value = 'ambar';
    vm.runInContext(`window.renderizarArticulosBunkerLDN1();`, ctx);
    assert.strictEqual(gridIng.children[0]?.id, 'ing-card-58', 'Caso 1b: buscando "ambar" con NMAMAF2X5 seleccionado, #58 debe seguir apareciendo fijado primero');
    console.log('✅ CASO 1 OK: Píldora en card LDN 1, #58 fijado arriba con spotlight verde y #25 atenuado (incl. búsqueda "ambar").');

    // CASO 2: Pasar de LDN 1 a LDN 2 manteniendo "nuez ma" -> filtra directo a NMALX5, preserva raíz al clickear NMALX5 y permite limpiar foco
    searchInput.value = 'nuez ma';
    vm.runInContext(`
      window.contextoLDN = 1;
      contextoLDN = 1;
      window.seleccionarArticuloMulti('NMAMAF2X5', null);
      window.cambiarContextoLDN(2);
      window.renderizarArticulosBunkerLDN1();
    `, ctx);

    const skusLdn2 = extraerSkusDeGrid(dom.collectText(gridMono));
    assert.deepStrictEqual(skusLdn2, ['NMALX5'], `Caso 2: LDN 2 debe entrar filtrado a [NMALX5] sin mezclar Extra Light (#25), obtuvo: ${skusLdn2.join(',')}`);
    assert.strictEqual(gridIng.children.length, 1, 'Caso 2: en LDN 2 con NMAMAF2X5 enfocado debe mostrar solo #58');
    assert.strictEqual(gridIng.children[0].id, 'ing-card-58', 'Caso 2: en LDN 2 el ingrediente enfocado debe ser #58');
    assert(artTitle.innerHTML.includes('limpiarFocoArticuloLDN1EnLDN2'), 'Caso 2: header LDN 2 debe ofrecer botón ✕ Ver todos');

    // Clic en fracción NMALX5 dentro de LDN 2 no debe perder la raíz NMAMAF2X5
    vm.runInContext(`
      window.seleccionarArticulo('NMALX5');
      window.renderizarArticulosBunkerLDN1();
    `, ctx);
    assert.strictEqual(vm.runInContext(`window.articuloRaizTrazadoId`, ctx), 'NMAMAF2X5', 'Caso 2: clic en NMALX5 dentro de LDN 2 debe preservar articuloRaizTrazadoId=NMAMAF2X5');
    const skusLdn2PostClick = extraerSkusDeGrid(dom.collectText(gridMono));
    assert.deepStrictEqual(skusLdn2PostClick, ['NMALX5'], 'Caso 2: post-clic en NMALX5, LDN 2 sigue enfocado en [NMALX5]');

    // Limpiar foco restaura todas las coincidencias de "nuez ma"
    vm.runInContext(`window.limpiarFocoArticuloLDN1EnLDN2();`, ctx);
    const skusLdn2Todos = extraerSkusDeGrid(dom.collectText(gridMono));
    assert(skusLdn2Todos.length > 1, `Caso 2: limpiarFocoArticuloLDN1EnLDN2() debe restaurar todas las coincidencias de "nuez ma", obtuvo ${skusLdn2Todos.length}`);
    console.log(`✅ CASO 2 OK: Continuidad LDN 1 → LDN 2 (solo NMALX5 y #58), clic interno preserva foco y "✕ Ver todos" restaura (${skusLdn2Todos.length} SKUs).`);

    // CASO 3: Al volver #58 a $8.400/kg, restaurarDatosEnMemoria construye _pizarraRadarIndice ANTES del primer frame de LDN 3
    await client.query(`UPDATE public.ingredientes SET costo_patron = 8400.00 WHERE id = 58`);
    await client.query(`UPDATE public.bunker_articulos SET costo_base = 84000.00 WHERE UPPER(BTRIM(articulo_id)) = 'NMAMAF2X5'`);
    await grafo.aplicarCascada(client, {
      tipo: 'INGREDIENTE',
      ingrediente_id: 58,
      nuevo_costo_patron: 8400.00
    }, {
      incluir_canal_nodos: true,
      solo_listas_activas: false,
      min_diff_precio: 0,
      origen_cambio: 'TEST_FOCO_CASO3'
    });
    const master8400 = await cargarMasterDesdeTx(client);
    const radar8400 = await grafo.obtenerRadarCostos(client, { incluirCatalogoSelectores: false });

    ctx.__m8400 = master8400;
    ctx.__r8400 = radar8400;
    vm.runInContext(`
      window.pizarraSimulacionMaster = window.__m8400;
      window.pizarraRadarOficial = window.__r8400;
      contextoLDN = 3;
      window.contextoLDN = 3;
      window.ingredienteSeleccionadoId = 58;
      window.articuloRaizTrazadoId = null;
      restaurarDatosEnMemoria();
    `, ctx);

    const audMixes = vm.runInContext(`[30, 118, 124, 125].map(id => ({ id, alDia: auditarEstadoSincronizacionMixLDN3(id).estaAlDia }))`, ctx);
    for (const m of audMixes) {
      assert.strictEqual(m.alDia, true, `Caso 3: Mix #${m.id} debe figurar al día en el primer frame post-restauración`);
    }
    const indFirma = vm.runInContext(`window._pizarraRadarIndice?.valido === true && window._pizarraRadarIndice.firma === calcularFirmaCostosMasterPizarra(window.pizarraSimulacionMaster)`, ctx);
    assert.strictEqual(indFirma, true, 'Caso 3: _pizarraRadarIndice debe estar construido con firma vigente ANTES del render');
    console.log('✅ CASO 3 OK: Primer frame de LDN 3 ya tiene _pizarraRadarIndice vigente y los 4 mixes (#30, #118, #124, #125) al día.');

    // CASO 4: Verificar cableado de refresco instantáneo en consolaImpactoCascada.js y modalGestionCostos.js
    const idxApply = consolaCode.indexOf("fetch('/api/produccion/costos-grafo/aplicar'");
    assert(idxApply > 0, 'Caso 4: consolaImpactoCascada.js debe llamar /costos-grafo/aplicar');
    const sliceApply = consolaCode.slice(idxApply, idxApply + 900);
    const idxInitInApply = sliceApply.indexOf('window.inicializarPizarra(true)');
    const idxReloadRadarInApply = sliceApply.indexOf('await cargarRadarEnSegundoPlano()');
    assert(idxInitInApply > 0 && idxInitInApply < idxReloadRadarInApply, 'Caso 4: consolaImpactoCascada.js debe ejecutar inicializarPizarra(true) ANTES de cargarRadarEnSegundoPlano()');

    const idxConfirm = modalCostosCode.indexOf('async function confirmarImpacto');
    const modalTail = modalCostosCode.slice(modalCostosCode.indexOf('Refrescar en vivo la Pizarra Inteligente'), modalCostosCode.indexOf('FUNCIONES AUXILIARES PARA EL NIVEL 3'));
    const idxInitModal = modalTail.indexOf('await window.inicializarPizarra(true)');
    const idxSwalModal = modalTail.indexOf('await Swal.fire(');
    assert(idxInitModal >= 0 && idxSwalModal > idxInitModal, 'Caso 4: modalGestionCostos.js debe refrescar inicializarPizarra(true) ANTES de bloquear en Swal.fire');
    console.log('✅ CASO 4 OK: Refresco instantáneo cableado en consolaImpactoCascada.js y modalGestionCostos.js.');

    console.log('\n🎉 TODOS LOS ESCENARIOS E2E DE FOCO Y SYNC INMEDIATO (4/4) PASARON EXITOSAMENTE (ROLLBACK LIMPIO).');
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
}

main().catch(err => {
  console.error('❌ FALLO E2E FOCO/SYNC:', err);
  process.exit(1);
});
