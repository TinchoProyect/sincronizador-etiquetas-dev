'use strict';

require('dotenv').config();
process.env.DB_NAME = 'etiquetas_pruebas';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const db = require('../src/produccion/config/database');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');
const nodosBarrialesService = require('../src/produccion/services/nodosBarrialesService');
const nodosGobService = require('../src/produccion/services/nodosGobernanzaEscalableService');

const rootDir = path.join(__dirname, '..');

async function run() {
  console.log('\n=== TEST E2E MARGEN PRODUCTO NODOS + BUSCADOR MATRIZ + RADAR LABEL ===');

  const comboPadreSkus = (await db.query(`SELECT DISTINCT UPPER(BTRIM(combo_articulo_id)) AS sku FROM public.bunker_combos_componentes WHERE UPPER(BTRIM(componente_articulo_id)) IN ('BF24X50','BF5X50','BF3X50')`)).rows.map(r => r.sku);
  const skusBackup = Array.from(new Set(['BF24X50', 'BF5X50', 'BF3X50', ...comboPadreSkus]));
  const nacBackup = (await db.query(`SELECT id, sku_nodo, margen_lamda_pct, costo_puro_total, costo_insumo_kg, costo_insumo_fraccion, costo_mano_obra_aplicado, precio_base_nodo_neto, precio_base_nodo_final, precio_sugerido_vecino, merma_fraccionamiento_pct, costo_etiqueta_aplicado, iva_pct FROM public.nodos_articulos_catalogo WHERE UPPER(BTRIM(sku_nodo)) = ANY($1::text[])`, [skusBackup])).rows;
  const l8Backup = (await db.query(`SELECT id, precio_final, costo_base_sobrescrito, margen_ganancia, costo_tiempo, minutos_mano_obra, iva FROM public.bunker_lista_articulos WHERE lista_id = 8 AND UPPER(BTRIM(articulo_numero)) = ANY($1::text[])`, [skusBackup])).rows;
  const nogBackup = (await db.query(`SELECT id, nodo_id, articulo_catalogo_id, precio_base_nodo_snapshot, margen_gestor_pct, precio_venta_vecino, precio_venta_vecino_anterior, ganancia_unitaria_gestor, margen_lamda_override_pct, modo_fijacion_precio, alerta_cambio_costo FROM public.nodos_ofertas_gestor WHERE articulo_catalogo_id = ANY($1::int[])`, [nacBackup.map(r => Number(r.id))])).rows;

  try {
    // 1) Barritas BF24X50=30%, BF5X50=35%, BF3X50=45% -> impactan directo en las 7 tiendas
    const bySku = new Map(nacBackup.map(r => [String(r.sku_nodo).toUpperCase(), r]));
    const cat24 = bySku.get('BF24X50');
    const cat5 = bySku.get('BF5X50');
    const cat3 = bySku.get('BF3X50');
    assert(cat24 && cat5 && cat3, 'Deben existir BF24X50, BF5X50 y BF3X50 en nodos_articulos_catalogo');

    const r24 = await nodosGobService.cambiarEstadoActivoCatalogoNodo(cat24.id, { margen_lamda_pct: 30 });
    const r5 = await nodosGobService.cambiarEstadoActivoCatalogoNodo(cat5.id, { margen_lamda_pct: 35 });
    const r3 = await nodosGobService.cambiarEstadoActivoCatalogoNodo(cat3.id, { margen_lamda_pct: 45 });
    assert(r24.tiendas_actualizadas >= 7 && r24.tiendas_actualizadas % 7 === 0, `BF24X50 debe actualizar las 7 tiendas (y combos padres si existen), actualizó ${r24.tiendas_actualizadas}`);
    assert(r5.tiendas_actualizadas >= 7 && r5.tiendas_actualizadas % 7 === 0, `BF5X50 debe actualizar las 7 tiendas (y combos padres si existen), actualizó ${r5.tiendas_actualizadas}`);
    assert(r3.tiendas_actualizadas >= 7 && r3.tiendas_actualizadas % 7 === 0, `BF3X50 debe actualizar las 7 tiendas (y combos padres si existen), actualizó ${r3.tiendas_actualizadas}`);

    const ofsPost = (await db.query(`
      SELECT nac.sku_nodo, nog.nodo_id, nog.precio_base_nodo_snapshot, nog.margen_gestor_pct, nog.precio_venta_vecino
      FROM public.nodos_ofertas_gestor nog
      JOIN public.nodos_articulos_catalogo nac ON nac.id = nog.articulo_catalogo_id
      WHERE UPPER(BTRIM(nac.sku_nodo)) IN ('BF24X50','BF5X50','BF3X50')
      ORDER BY nac.sku_nodo, nog.nodo_id
    `)).rows;

    const p24 = ofsPost.filter(o => o.sku_nodo === 'BF24X50');
    const p5 = ofsPost.filter(o => o.sku_nodo === 'BF5X50');
    const p3 = ofsPost.filter(o => o.sku_nodo === 'BF3X50');
    assert.strictEqual(new Set(p24.map(o => Number(o.precio_base_nodo_snapshot))).size, 1, 'BF24X50 debe tener misma base (30%) en las 7 tiendas');
    assert.strictEqual(new Set(p5.map(o => Number(o.precio_base_nodo_snapshot))).size, 1, 'BF5X50 debe tener misma base (35%) en las 7 tiendas');
    assert.strictEqual(new Set(p3.map(o => Number(o.precio_base_nodo_snapshot))).size, 1, 'BF3X50 debe tener misma base (45%) en las 7 tiendas');

    const unit24 = Number(p24[0].precio_base_nodo_snapshot) / 24;
    const unit5 = Number(p5[0].precio_base_nodo_snapshot) / 5;
    const unit3 = Number(p3[0].precio_base_nodo_snapshot) / 3;
    assert(unit24 < unit5 && unit5 < unit3, `Precio por barrita debe crecer: 24u=$${unit24.toFixed(2)} < 5u=$${unit5.toFixed(2)} < 3u=$${unit3.toFixed(2)}`);

    const radar = await costosGrafoService.obtenerRadarCostos(db, { incluirCatalogoSelectores: false });
    const pendientesBarritas = (radar.puerta_nodos_estado?.por_nodo || [])
      .flatMap(n => n.ofertas || [])
      .filter(o => ['BF24X50', 'BF5X50', 'BF3X50'].includes(String(o.sku_nodo || '').toUpperCase()));
    assert.strictEqual(pendientesBarritas.length, 0, `Radar debe mostrar 0 pendientes para barritas, encontró ${pendientesBarritas.length}`);
    console.log(`✅ CASO 1 OK: BF24X50 (30%, $${unit24.toFixed(0)}/u) < BF5X50 (35%, $${unit5.toFixed(0)}/u) < BF3X50 (45%, $${unit3.toFixed(0)}/u) en las 7 tiendas, 0 pendientes en Radar.`);

    // 2) Override puntual en Paraíso (nodo 1) a 20% sobre BF24X50 -> solo Paraíso usa 20%, las otras 6 siguen en 30%
    const ofParaiso24 = nogBackup.find(o => Number(o.nodo_id) === 1 && Number(o.articulo_catalogo_id) === Number(cat24.id));
    await nodosBarrialesService.actualizarMargenesLamdaArticulosTienda(1, [{ oferta_id: ofParaiso24.id, margen_lamda_override_pct: 20 }]);
    const postOv = (await db.query(`SELECT nodo_id, precio_base_nodo_snapshot FROM public.nodos_ofertas_gestor WHERE articulo_catalogo_id = $1 ORDER BY nodo_id`, [cat24.id])).rows;
    const baseParaiso20 = Number(postOv.find(o => Number(o.nodo_id) === 1).precio_base_nodo_snapshot);
    const baseOtras30 = Number(postOv.find(o => Number(o.nodo_id) === 2).precio_base_nodo_snapshot);
    assert(baseParaiso20 < baseOtras30, `Paraíso con override 20% ($${baseParaiso20}) debe quedar por debajo de otras tiendas 30% ($${baseOtras30})`);
    for (const o of postOv.filter(x => Number(x.nodo_id) !== 1)) {
      assert.strictEqual(Number(o.precio_base_nodo_snapshot), baseOtras30, `Tienda #${o.nodo_id} debe conservar 30% ($${baseOtras30})`);
    }
    console.log(`✅ CASO 2 OK: Acuerdo puntual Paraíso 20% ($${baseParaiso20}) respetado sin afectar las otras 6 tiendas 30% ($${baseOtras30}).`);

    // 3) Buscador de Cotizador Nodos mantiene exactamente la misma instancia DOM de #matriz-search-input
    const nodosUiCode = fs.readFileSync(path.join(rootDir, 'src/produccion/js/components/nodosCotizadorPizarra.js'), 'utf8');
    const elements = new Map();
    const timers = [];
    const mkEl = (id = '') => {
      const el = {
        id, value: '', innerHTML: '', textContent: '', style: {}, selectionStart: 0, selectionEnd: 0,
        focus() {}, setSelectionRange() {}, setAttribute() {}, getAttribute() { return null; },
        addEventListener() {}, appendChild() {}, querySelector() { return null; }, querySelectorAll() { return []; }
      };
      if (id) elements.set(id, el);
      return el;
    };
    const sandbox = {
      console: { log: () => {}, warn: () => {}, error: console.error },
      Math, Number, String, Boolean, Array, Object, Set, Map, Date, JSON, RegExp, Error, Promise,
      parseFloat, parseInt, isNaN, isFinite, encodeURIComponent, decodeURIComponent,
      setTimeout: (fn) => { timers.push(fn); return timers.length; },
      clearTimeout: () => {},
      location: { protocol: 'http:', hostname: 'localhost', origin: 'http://localhost:3005' },
      URLSearchParams,
      fetch: async () => ({ ok: true, json: async () => ({ ok: true, items: [], total: 0, page: 1, total_pages: 1, ofertas_gestor: [], nodos: [], contadores: { nodos_activos: 7, catalogo_activos: 125, catalogo_total: 125 } }) }),
      document: {
        activeElement: null,
        getElementById: (id) => elements.get(id) || null,
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: (tag) => mkEl(tag),
        addEventListener() {}
      }
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(nodosUiCode, sandbox, { filename: 'nodosCotizadorPizarra.js' });

    const rootContainer = mkEl('nodos-cotizador-container');
    const subTabBody = mkEl('nodos-subtab-body');
    await sandbox.NodosPizarra.inicializar();
    // Simular existencia de input y host tal como los pinta renderizarVistaMatrizGobernanza
    assert(subTabBody.innerHTML.includes('id="matriz-search-input"'), 'Caso 3: debe renderizar #matriz-search-input');
    assert(subTabBody.innerHTML.includes('id="matriz-resultados-host"'), 'Caso 3: debe renderizar #matriz-resultados-host');
    const searchInputInst = mkEl('matriz-search-input');
    const hostInst = mkEl('matriz-resultados-host');
    const resumenInst = mkEl('matriz-resultados-resumen');
    sandbox.document.activeElement = searchInputInst;

    for (const q of ['b', 'ba', 'bar', 'barritas']) {
      searchInputInst.value = q;
      sandbox.NodosPizarra.onInputBusquedaMatriz(q);
      const lastTimer = timers[timers.length - 1];
      lastTimer();
      await new Promise(r => setImmediate(r));
      assert.strictEqual(elements.get('matriz-search-input'), searchInputInst, `Caso 3: #matriz-search-input no debe destruirse al buscar "${q}"`);
      assert.strictEqual(sandbox.document.activeElement, searchInputInst, `Caso 3: el foco debe permanecer en #matriz-search-input al buscar "${q}"`);
    }
    assert(hostInst.innerHTML.length > 0 && resumenInst.innerHTML.includes('Mostrando'), 'Caso 3: resultados y resumen deben actualizarse in-place');
    console.log('✅ CASO 3 OK: Buscador Cotizador Nodos conserva instancia DOM y foco al escribir "b → ba → bar → barritas".');

    // 4) Verificar etiqueta honesta del botón en consolaImpactoCascada.js
    const consolaCode = fs.readFileSync(path.join(rootDir, 'src/produccion/js/components/consolaImpactoCascada.js'), 'utf8');
    const matchFn = consolaCode.match(/function obtenerEtiquetaBotonImpactar\(\)\s*\{[\s\S]*?\n    \}/);
    assert(matchFn, 'Caso 4: no se encontró obtenerEtiquetaBotonImpactar');
    const evalCtx = {
      STATE: {
        simulacionActual: { ok: true },
        listasSeleccionadas: new Set([1, 2, 3, 5, 6, 7]),
        skusExcluidos: new Set(),
        incluirCanalNodos: true,
        nodosSeleccionados: new Set([1, 2, 3, 4, 5, 6, 7])
      },
      calcularResumenMayorista: () => ({ visibles: [] }),
      norm: (s) => String(s || '').trim().toUpperCase()
    };
    vm.createContext(evalCtx);
    vm.runInContext(matchFn[0], evalCtx);
    const lblSoloNodos = vm.runInContext(`obtenerEtiquetaBotonImpactar()`, evalCtx);
    assert.strictEqual(lblSoloNodos, '✅ Impactar en 7 Tiendas Nodos', `Caso 4: esperaba "✅ Impactar en 7 Tiendas Nodos", obtuvo "${lblSoloNodos}"`);

    evalCtx.calcularResumenMayorista = () => ({ visibles: [{ lista_id: 1, articulo_numero: 'ABC' }] });
    const lblMixto = vm.runInContext(`obtenerEtiquetaBotonImpactar()`, evalCtx);
    assert.strictEqual(lblMixto, '✅ Impactar Mayoristas + 7 Nodos', `Caso 4: esperaba mixto, obtuvo "${lblMixto}"`);
    console.log('✅ CASO 4 OK: Botón honesto en Radar ("Impactar en 7 Tiendas Nodos" sin mencionar Mayoristas cuando hay 0 cambios B2B).');

    console.log('\n🎉 TODOS LOS ESCENARIOS E2E (4/4) PASARON EXITOSAMENTE.');
  } finally {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      for (const r of nacBackup) {
        await client.query(`
          UPDATE public.nodos_articulos_catalogo
          SET margen_lamda_pct=$2, costo_puro_total=$3, costo_insumo_kg=$4, costo_insumo_fraccion=$5,
              costo_mano_obra_aplicado=$6, precio_base_nodo_neto=$7, precio_base_nodo_final=$8,
              precio_sugerido_vecino=$9, merma_fraccionamiento_pct=$10, costo_etiqueta_aplicado=$11, iva_pct=$12
          WHERE id=$1`,
          [r.id, r.margen_lamda_pct, r.costo_puro_total, r.costo_insumo_kg, r.costo_insumo_fraccion,
           r.costo_mano_obra_aplicado, r.precio_base_nodo_neto, r.precio_base_nodo_final,
           r.precio_sugerido_vecino, r.merma_fraccionamiento_pct, r.costo_etiqueta_aplicado, r.iva_pct]
        );
      }
      for (const r of l8Backup) {
        await client.query(`UPDATE public.bunker_lista_articulos SET precio_final=$2, costo_base_sobrescrito=$3, margen_ganancia=$4, costo_tiempo=$5, minutos_mano_obra=$6, iva=$7 WHERE id=$1`,
          [r.id, r.precio_final, r.costo_base_sobrescrito, r.margen_ganancia, r.costo_tiempo, r.minutos_mano_obra, r.iva]);
      }
      for (const r of nogBackup) {
        await client.query(`UPDATE public.nodos_ofertas_gestor SET precio_base_nodo_snapshot=$2, margen_gestor_pct=$3, precio_venta_vecino=$4, precio_venta_vecino_anterior=$5, ganancia_unitaria_gestor=$6, margen_lamda_override_pct=$7, modo_fijacion_precio=$8, alerta_cambio_costo=$9 WHERE id=$1`,
          [r.id, r.precio_base_nodo_snapshot, r.margen_gestor_pct, r.precio_venta_vecino, r.precio_venta_vecino_anterior, r.ganancia_unitaria_gestor, r.margen_lamda_override_pct, r.modo_fijacion_precio, r.alerta_cambio_costo]);
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Error restaurando snapshot:', e);
    } finally {
      client.release();
    }
    await db.end().catch(() => {});
  }
}

run().catch(err => {
  console.error('❌ FAIL:', err);
  process.exit(1);
});
