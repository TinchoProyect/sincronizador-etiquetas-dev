'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const pool = require('../src/produccion/config/database');
const grafo = require('../src/produccion/services/costosGrafoService');

function crearSandboxPizarra() {
  const html = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'produccion', 'pages', 'pizarra-simulacion.html'),
    'utf8'
  );
  const accordionCode = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'produccion', 'js', 'components', 'accordion-ldn1.js'),
    'utf8'
  );
  const mainScript = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(m => m[1])
    .find(s => s.includes('function auditarEstadoSincronizacionMixLDN3'));
  assert(mainScript, 'No se encontró el script principal inline de pizarra-simulacion.html');

  const elements = new Map();
  const makeEl = (id = '') => ({
    id,
    innerHTML: '',
    innerText: '',
    textContent: '',
    title: '',
    value: '',
    className: '',
    style: {},
    dataset: {},
    attributes: {},
    children: [],
    classList: {
      _set: new Set(),
      add(...xs) { xs.forEach(x => this._set.add(x)); },
      remove(...xs) { xs.forEach(x => this._set.delete(x)); },
      contains(x) { return this._set.has(x); },
      toggle(x, force) {
        const next = force !== undefined ? Boolean(force) : !this._set.has(x);
        if (next) this._set.add(x); else this._set.delete(x);
        return next;
      }
    },
    addEventListener() {},
    removeEventListener() {},
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k] ?? null; },
    removeAttribute(k) { delete this.attributes[k]; },
    appendChild(child) { this.children.push(child); return child; },
    querySelector() { return null; },
    querySelectorAll() { return []; }
  });

  const sandbox = {
    console: { log: () => {}, warn: () => {}, error: console.error },
    Math, Number, String, Boolean, Array, Object, Set, Map, Date, JSON, RegExp, Error, Promise,
    parseFloat, parseInt, isNaN, isFinite,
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
    document: {
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, makeEl(id));
        return elements.get(id);
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => makeEl(tag),
      addEventListener: () => {},
      body: makeEl('body')
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(accordionCode, sandbox, { filename: 'accordion-ldn1.js' });
  vm.runInContext(mainScript, sandbox, { filename: 'pizarra-simulacion-inline.js' });

  return { sandbox, elements };
}

async function cargarMasterDesdeTx(client) {
  const [ings, comp, recs, recIngs, recArts, arts, listas, la, bli, upRels, combos] = await Promise.all([
    client.query(`SELECT * FROM public.ingredientes`),
    client.query(`SELECT mix_id, ingrediente_id, cantidad FROM public.ingrediente_composicion`),
    client.query(`SELECT id, articulo_numero, descripcion, enlazado_externo FROM public.recetas`),
    client.query(`SELECT receta_id, ingrediente_id, cantidad, fase_produccion FROM public.receta_ingredientes`),
    client.query(`SELECT receta_id, articulo_numero, cantidad FROM public.receta_articulos`),
    client.query(`
      SELECT ba.*,
             EXISTS(SELECT 1 FROM public.recetas r WHERE LOWER(BTRIM(r.articulo_numero)) = LOWER(BTRIM(ba.articulo_id))) AS tiene_receta
      FROM public.bunker_articulos ba
    `),
    client.query(`SELECT * FROM public.bunker_listas_precios ORDER BY id`),
    client.query(`SELECT * FROM public.bunker_lista_articulos`),
    client.query(`
      SELECT li.*,
             COALESCE(ing.costo_patron, ba.costo_base, li.costo_unitario_capturado, 0) AS costo_unitario_capturado
      FROM public.bunker_lista_insumos li
      LEFT JOIN public.ingredientes ing
        ON ing.id = (CASE WHEN li.insumo_articulo_numero ~ '^[0-9]+$' THEN li.insumo_articulo_numero::int ELSE NULL END)
      LEFT JOIN public.bunker_articulos ba
        ON LOWER(BTRIM(ba.articulo_id)) = LOWER(BTRIM(li.insumo_articulo_numero))
    `),
    client.query(`SELECT * FROM public.articulos_produccion_externa_relacion`),
    client.query(`SELECT * FROM public.bunker_combos_componentes`)
  ]);

  return {
    ingredientes: ings.rows,
    composicionMix: comp.rows,
    recetas: recs.rows,
    recetaIngredientes: recIngs.rows,
    recetaArticulos: recArts.rows,
    articulosBunker: arts.rows,
    listasPrecios: listas.rows,
    articulosListas: la.rows,
    insumosListas: bli.rows,
    articulosProduccionExternaRelacion: upRels.rows,
    combosComponentes: combos.rows,
    lotes: []
  };
}

async function hidratarSandbox(client, sandbox) {
  const master = await cargarMasterDesdeTx(client);
  sandbox.__masterTmp = master;
  vm.runInContext(`
    window.pizarraSimulacionMaster = window.__masterTmp;
    restaurarDatosEnMemoria();
  `, sandbox);
}

async function correrEnSavepoint(client, nombre, fn) {
  await client.query(`SAVEPOINT ${nombre}`);
  try {
    await fn();
  } finally {
    await client.query(`ROLLBACK TO SAVEPOINT ${nombre}`);
    await client.query(`RELEASE SAVEPOINT ${nombre}`);
  }
}

(async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Simular suba real de Nuez #25 -> Mix #31 pasa a $17.075,54
    await client.query(`UPDATE public.ingredientes SET costo_patron = 12557.02 WHERE id = 25`);

    const { sandbox, elements } = crearSandboxPizarra();

    // CASO 1: Fila en modo_calculo = 'MANUAL' en MFSPx300 Lista 6
    await correrEnSavepoint(client, 'sp_caso1', async () => {
      const precioManualFijo = 15555.00;
      await client.query(`
        UPDATE public.bunker_lista_articulos
        SET modo_calculo = 'MANUAL', precio_final = $1, costo_base_sobrescrito = 15000.00
        WHERE articulo_numero = 'MFSPx300' AND lista_id = 6
      `, [precioManualFijo]);

      await grafo.aplicarCascada(client, {
        tipo: 'INGREDIENTE',
        ingrediente_id: 31,
        nuevo_costo_patron: 17075.54
      }, {
        incluir_canal_nodos: true,
        solo_listas_activas: false,
        min_diff_precio: 0,
        origen_cambio: 'TEST_CASO1'
      });

      const rMan = await client.query(`
        SELECT precio_final, modo_calculo FROM public.bunker_lista_articulos
        WHERE articulo_numero = 'MFSPx300' AND lista_id = 6
      `);
      assert.strictEqual(String(rMan.rows[0].modo_calculo).toUpperCase(), 'MANUAL', 'Caso 1: debe conservar MANUAL');
      assert.strictEqual(Number(rMan.rows[0].precio_final), precioManualFijo, 'Caso 1: no debe pisar precio_final MANUAL');

      await hidratarSandbox(client, sandbox);
      const aud = vm.runInContext(`auditarEstadoSincronizacionMixLDN3(31)`, sandbox);
      assert.strictEqual(aud.estaAlDiaMayorista, true, `Caso 1: estaAlDiaMayorista debe ser true (detalles: ${aud.detallesAntesDespues.join(' | ')})`);
      assert.strictEqual(aud.estaAlDia, true, `Caso 1: estaAlDia debe ser true (totalCambios=${aud.totalCambios})`);
      console.log('✅ CASO 1 OK: Lista MANUAL preservada y 0 falsos pendientes en LDN 3.');
    });

    // CASO 2: Descalce pre-Ola A de iva / modo_iva en MFSPx300 Lista 6
    await correrEnSavepoint(client, 'sp_caso2', async () => {
      await client.query(`
        UPDATE public.bunker_lista_articulos
        SET iva = 10.50, modo_iva = 'MEDIO'
        WHERE articulo_numero = 'MFSPx300' AND lista_id = 6
      `);

      await grafo.aplicarCascada(client, {
        tipo: 'INGREDIENTE',
        ingrediente_id: 31,
        nuevo_costo_patron: 17075.54
      }, {
        incluir_canal_nodos: true,
        solo_listas_activas: false,
        min_diff_precio: 0,
        origen_cambio: 'TEST_CASO2'
      });

      const rIva = await client.query(`
        SELECT bla.iva, bla.modo_iva, ba.porcentaje_iva
        FROM public.bunker_lista_articulos bla
        JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(bla.articulo_numero))
        WHERE bla.articulo_numero = 'MFSPx300' AND bla.lista_id = 6
      `);
      assert.strictEqual(Number(rIva.rows[0].iva), Number(rIva.rows[0].porcentaje_iva), 'Caso 2: bla.iva debe autocurarse a ba.porcentaje_iva');
      assert.strictEqual(String(rIva.rows[0].modo_iva).toUpperCase(), 'COMPLETO', 'Caso 2: bla.modo_iva debe autocurarse a COMPLETO');

      await hidratarSandbox(client, sandbox);
      const aud = vm.runInContext(`auditarEstadoSincronizacionMixLDN3(31)`, sandbox);
      assert.strictEqual(aud.estaAlDia, true, `Caso 2: estaAlDia debe ser true (detalles: ${aud.detallesAntesDespues.join(' | ')})`);
      assert.strictEqual(aud.totalCambios, 0, 'Caso 2: totalCambios debe ser 0');
      console.log('✅ CASO 2 OK: Descalce pre-Ola A de iva/modo_iva autocurado y cierre en 0 pendientes.');
    });

    // CASO 3: Descalce de margen_ganancia en MFSPx300 Lista 8 vs nodos_articulos_catalogo.margen_lamda_pct
    await correrEnSavepoint(client, 'sp_caso3', async () => {
      await client.query(`
        UPDATE public.bunker_lista_articulos
        SET margen_ganancia = 18.00
        WHERE articulo_numero = 'MFSPx300' AND lista_id = 8
      `);

      await grafo.aplicarCascada(client, {
        tipo: 'INGREDIENTE',
        ingrediente_id: 31,
        nuevo_costo_patron: 17075.54
      }, {
        incluir_canal_nodos: true,
        solo_listas_activas: false,
        min_diff_precio: 0,
        origen_cambio: 'TEST_CASO3'
      });

      const rMarg = await client.query(`
        SELECT bla.margen_ganancia, nac.margen_lamda_pct
        FROM public.bunker_lista_articulos bla
        JOIN public.nodos_articulos_catalogo nac ON LOWER(BTRIM(nac.sku_nodo)) = LOWER(BTRIM(bla.articulo_numero))
        WHERE bla.articulo_numero = 'MFSPx300' AND bla.lista_id = 8
      `);
      assert.strictEqual(
        Number(rMarg.rows[0].margen_ganancia),
        Number(rMarg.rows[0].margen_lamda_pct),
        'Caso 3: margen_ganancia de Lista 8 debe alinearse a margen_lamda_pct'
      );

      await hidratarSandbox(client, sandbox);
      const aud = vm.runInContext(`auditarEstadoSincronizacionMixLDN3(31)`, sandbox);
      assert.strictEqual(aud.estaAlDia, true, `Caso 3: estaAlDia debe ser true (detalles: ${aud.detallesAntesDespues.join(' | ')})`);
      assert.strictEqual(aud.totalCambios, 0, 'Caso 3: totalCambios debe ser 0');
      console.log('✅ CASO 3 OK: margen_ganancia de Lista 8 alineado a margen_lamda_pct (25%) y 0 pendientes.');
    });

    // CASO 4: Pack Padre MFSP10X300 con costo_tiempo distinto en Lista 6 de MFSPx300 vs Lista 1
    await correrEnSavepoint(client, 'sp_caso4', async () => {
      await client.query(`
        UPDATE public.bunker_lista_articulos
        SET costo_tiempo = 999.00
        WHERE articulo_numero = 'MFSPx300' AND lista_id = 6
      `);
      await grafo.aplicarCascada(client, {
        tipo: 'INGREDIENTE',
        ingrediente_id: 31,
        nuevo_costo_patron: 17075.54
      }, {
        incluir_canal_nodos: true,
        solo_listas_activas: false,
        min_diff_precio: 0,
        origen_cambio: 'TEST_CASO4'
      });

      await hidratarSandbox(client, sandbox);
      const audPack = vm.runInContext(`
        const artPack = window.pizarraSimulacionMaster.articulosBunker.find(a => a.articulo_id === 'MFSP10X300');
        auditarArticuloHijoLDN4(artPack);
      `, sandbox);
      assert.strictEqual(audPack.estaAlDia, true, `Caso 4: MFSP10X300 debe quedar al día usando Lista 1 del hijo (diffCosto=${audPack.diffCosto}, listas=${audPack.listasDesactualizadas})`);
      const audMix = vm.runInContext(`auditarEstadoSincronizacionMixLDN3(31)`, sandbox);
      assert.strictEqual(audMix.estaAlDia, true, `Caso 4: Mix #31 debe quedar al día (detalles: ${audMix.detallesAntesDespues.join(' | ')})`);
      console.log('✅ CASO 4 OK: Pack Padre MFSP10X300 usa Lista 1 del hijo (paridad exacta con costosGrafoService).');
    });

    // CASO 5: soloNodosPendiente en tarjeta [MFSPXK], badge [LDN 3], pre-marcado en modal y cierre total
    await correrEnSavepoint(client, 'sp_caso5', async () => {
      await grafo.aplicarCascada(client, {
        tipo: 'INGREDIENTE',
        ingrediente_id: 31,
        nuevo_costo_patron: 17075.54
      }, {
        incluir_canal_nodos: false,
        solo_listas_activas: false,
        min_diff_precio: 0,
        origen_cambio: 'TEST_CASO5_B2B'
      });

      await hidratarSandbox(client, sandbox);
      const audAntes = vm.runInContext(`auditarEstadoSincronizacionMixLDN3(31)`, sandbox);
      assert.strictEqual(audAntes.soloNodosPendiente, true, 'Caso 5: soloNodosPendiente debe ser true');
      assert.strictEqual(audAntes.estaAlDiaMayorista, true, 'Caso 5: estaAlDiaMayorista debe ser true');
      assert(audAntes.skusSoloNodos.length > 0, 'Caso 5: skusSoloNodos debe listar SKUs');

      // Verificar badge de solapa [LDN 3]
      vm.runInContext(`auditarIncidenciaLineasNegocio(null, 25);`, sandbox);
      const badge3 = elements.get('ldn-badge-3');
      assert(badge3 && badge3.innerText.includes('Nodos'), `Caso 5: badge [LDN 3] debe indicar Nodos, obtuvo: "${badge3?.innerText}"`);

      // Verificar renderizado de tarjeta [MFSPXK]
      vm.runInContext(`renderizarArticulosPuente();`, sandbox);
      const apContainer = elements.get('articulos-puente-list') || elements.get('lista-articulos-puente');
      let apCardHtml = '';
      for (const el of elements.values()) {
        if (el.innerHTML && el.innerHTML.includes('MFSPXK')) apCardHtml += el.innerHTML;
        for (const ch of (el.children || [])) {
          if (ch.innerHTML && ch.innerHTML.includes('MFSPXK')) apCardHtml += ch.innerHTML;
        }
      }
      assert(apCardHtml.includes('Impactar en Nodos'), `Caso 5: tarjeta [MFSPXK] debe mostrar "Impactar en Nodos"`);
      assert(apCardHtml.includes('premarcarNodos: true'), `Caso 5: botón en [MFSPXK] debe pasar { premarcarNodos: true }`);

      // Verificar que el modal pre-tilda chk-nodos-mix-individual incluso sin premarcarNodos explícito
      let capturedModalHtml = '';
      sandbox.Swal.fire = async (opts) => {
        if (opts && typeof opts.html === 'string' && opts.html.includes('chk-nodos-mix-individual')) {
          capturedModalHtml = opts.html;
        }
        return { isConfirmed: false };
      };
      await vm.runInContext(`sincronizarCascadaCompletaMixLDN3(31, {})`, sandbox);
      assert(/id="chk-nodos-mix-individual"\s+checked/.test(capturedModalHtml), 'Caso 5: modal debe pre-tildar chk-nodos-mix-individual cuando soloNodosPendiente === true');

      // Aplicar Canal Nodos y confirmar cierre total en 0 pendientes
      await grafo.aplicarCascada(client, {
        tipo: 'INGREDIENTE',
        ingrediente_id: 31,
        nuevo_costo_patron: 17075.54
      }, {
        incluir_canal_nodos: true,
        solo_listas_activas: false,
        min_diff_precio: 0,
        origen_cambio: 'TEST_CASO5_NODOS'
      });

      await hidratarSandbox(client, sandbox);
      const audDespues = vm.runInContext(`auditarEstadoSincronizacionMixLDN3(31)`, sandbox);
      assert.strictEqual(audDespues.estaAlDia, true, `Caso 5: cierre total debe dar estaAlDia === true (${audDespues.detallesAntesDespues.join(' | ')})`);
      assert.strictEqual(audDespues.totalCambios, 0, 'Caso 5: totalCambios debe ser 0');
      console.log('✅ CASO 5 OK: Badge [LDN 3] Nodos, tarjeta [MFSPXK] Actualizar Nodos, modal pre-tildado y cierre total en 0 pendientes.');
    });

    console.log('\n🎉 TODOS LOS ESCENARIOS E2E (5/5) PASARON EXITOSAMENTE (ROLLBACK LIMPIO).');
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
})().catch(err => {
  console.error('❌ FALLO E2E:', err);
  process.exit(1);
});
