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
  assert(mainScript, 'No se encontró script inline en pizarra-simulacion.html');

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
    querySelector() { return makeEl('sub'); },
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

async function cargarMasterDesdeTx(client, radarOficial = null) {
  const [ings, comp, recs, recIngs, recArts, arts, listas, la, bli, upRels, combos] = await Promise.all([
    client.query(`SELECT * FROM public.ingredientes`),
    client.query(`SELECT mix_id, ingrediente_id, cantidad FROM public.ingrediente_composicion`),
    client.query(`SELECT DISTINCT ON (UPPER(BTRIM(articulo_numero))) id, articulo_numero, descripcion, enlazado_externo FROM public.recetas WHERE COALESCE(BTRIM(articulo_numero), '') <> '' ORDER BY UPPER(BTRIM(articulo_numero)), fecha_creacion DESC NULLS LAST, id DESC`),
    client.query(`SELECT receta_id, ingrediente_id, cantidad, fase_produccion FROM public.receta_ingredientes`),
    client.query(`SELECT receta_id, articulo_numero, cantidad FROM public.receta_articulos`),
    client.query(`
      SELECT ba.*,
             EXISTS(SELECT 1 FROM public.recetas r WHERE LOWER(BTRIM(r.articulo_numero)) = LOWER(BTRIM(ba.articulo_id))) AS tiene_receta
      FROM public.bunker_articulos ba
    `),
    client.query(`SELECT * FROM public.bunker_listas_precios ORDER BY id`),
    client.query(`SELECT DISTINCT ON (lista_id, UPPER(BTRIM(articulo_numero))) * FROM public.bunker_lista_articulos ORDER BY lista_id ASC, UPPER(BTRIM(articulo_numero)) ASC, COALESCE(disponible, false) DESC, updated_at DESC NULLS LAST, id DESC`),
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
    lotes: [],
    radarOficial
  };
}

async function hidratarSandbox(client, sandbox, radarOficial = null) {
  const master = await cargarMasterDesdeTx(client, radarOficial);
  sandbox.__masterTmp = master;
  vm.runInContext(`
    window.pizarraSimulacionMaster = window.__masterTmp;
    restaurarDatosEnMemoria();
    if (window.pizarraSimulacionMaster.radarOficial) {
      window.pizarraRadarOficial = window.pizarraSimulacionMaster.radarOficial;
      window.construirIndiceVeredictoRadarPizarra(window.pizarraSimulacionMaster.radarOficial);
    }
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
    const { sandbox, elements } = crearSandboxPizarra();

    // PILAR 1: Doble bolsa + receta duplicada en MFSPx5 + paridad Radar === Pizarra
    await correrEnSavepoint(client, 'sp_pilar1', async () => {
      const laMfsp1 = await client.query(
        `SELECT id, precio_final FROM public.bunker_lista_articulos WHERE UPPER(BTRIM(articulo_numero)) = 'MFSPX5' AND lista_id = 1 LIMIT 1`
      );
      assert(laMfsp1.rows.length === 1, 'MFSPx5 debe existir en Lista 1');
      const laId = laMfsp1.rows[0].id;
      const precioAntes = Number(laMfsp1.rows[0].precio_final);

      // Inyectar bolsa duplicada en bunker_lista_insumos (debe ignorarse en resolverInsumosLista porque la receta ya trae envase)
      await client.query(
        `INSERT INTO public.bunker_lista_insumos (lista_articulo_id, insumo_articulo_numero, cantidad, incluido, costo_unitario_capturado)
         VALUES ($1, '175', 1, true, 500)`,
        [laId]
      );

      // Verificar que simularCascada NO suma doble bolsa en MFSPx5
      const sim = await grafo.simularCascada(client, { tipo: 'FULL_GRAPH' }, { articulos_incluidos: ['MFSPx5'] });
      const rowL1 = (sim.cambios?.listas_b2b || []).find(r => r.lista_articulo_id === laId);
      assert(!rowL1 || Math.abs(Number(rowL1.precio_nuevo) - precioAntes) < 1.0, `Pilar 1: doble bolsa no debe inflar MFSPx5 (antes=${precioAntes}, sim=${rowL1?.precio_nuevo})`);

      // Simular micro-desfase de $0,04 en bunker_articulos.costo_base (no debe encender tarjeta ni contradecir Radar)
      await client.query(
        `UPDATE public.bunker_articulos SET costo_base = COALESCE(costo_base, 0) - 0.04 WHERE UPPER(BTRIM(articulo_id)) = 'MFSPX5'`
      );

      // Paridad Radar === Pizarra con radarOficial hidratado
      const radar = await grafo.obtenerRadarCostos(client, { incluirCatalogoSelectores: false });
      await hidratarSandbox(client, sandbox, radar);
      const audMix = vm.runInContext(`auditarEstadoSincronizacionMixLDN3(31)`, sandbox);
      const audMfsp = vm.runInContext(`auditarArticuloHijoLDN4(window.pizarraSimulacionMaster.articulosBunker.find(a => String(a.articulo_id).toUpperCase() === 'MFSPX5'))`, sandbox);
      const vMfsp = vm.runInContext(`window.consultarVeredictoOficialRadarSku('MFSPx5')`, sandbox);
      assert.strictEqual(vMfsp.vigente, true, 'Pilar 1: veredicto oficial debe estar vigente sin borrador en memoria');
      assert.strictEqual(vMfsp.mayoristasCount, 0, 'Pilar 1: MFSPx5 debe quedar con 0 pendientes mayoristas en Radar');
      assert.strictEqual(vMfsp.costoDesactualizado, false, 'Pilar 1: micro-desfase $0,04 sin impacto > $1 no debe marcar costoDesactualizado');
      assert.strictEqual(audMfsp.estaAlDia, true, 'Pilar 1: tarjeta MFSPx5 debe coincidir con Radar (al día)');
      assert.strictEqual(audMix.estaAlDia, true, 'Pilar 1: Pizarra LDN 3 debe coincidir con Radar (0 pendientes)');
      assert.strictEqual(audMix.estaAlDiaMayorista, true, 'Pilar 1: Pizarra LDN 3 debe coincidir con Radar (0 pendientes mayoristas)');
      console.log('✅ PILAR 1 OK: Doble bolsa neutralizada, micro-desfase $0,04 ignorado y paridad exacta Radar === Pizarra.');
    });

    // PILAR 2: Sin alarmas en dominó + sin etiquetas "Revisar e Impactar" / "Revisar Nodos" / "Falta subir"
    await correrEnSavepoint(client, 'sp_pilar2', async () => {
      // Desfasar solo MFSPx5 (cadena interna Mix #31 -> MFSPXK -> Simple #150 queda al día)
      await client.query(`
        UPDATE public.bunker_lista_articulos
        SET precio_final = precio_final - 500
        WHERE UPPER(BTRIM(articulo_numero)) = 'MFSPX5' AND lista_id = 1
      `);
      const radar = await grafo.obtenerRadarCostos(client, { incluirCatalogoSelectores: false });
      await hidratarSandbox(client, sandbox, radar);

      vm.runInContext(`
        window.ingredienteSeleccionadoId = 25;
        renderizarMixes();
        renderizarArticulosPuente();
        renderizarIngredientesSimples();
      `, sandbox);

      const mixContainer = elements.get('container-mixes-list');
      const apContainer = elements.get('container-articulos-puente-list');
      const simpleContainer = elements.get('container-ingredientes-simples-list');

      const allMixHtml = [mixContainer.innerHTML, ...mixContainer.children.map(c => c.innerHTML)].join('\n');
      const allApHtml = [apContainer.innerHTML, ...apContainer.children.map(c => c.innerHTML)].join('\n');
      const allSimpleHtml = [simpleContainer.innerHTML, ...simpleContainer.children.map(c => c.innerHTML)].join('\n');

      assert(!/Revisar e Impactar|Revisar Nodos|Falta subir/i.test(allMixHtml + allApHtml + allSimpleHtml), 'Pilar 2: no deben quedar textos confusos "Revisar e Impactar", "Revisar Nodos" ni "Falta subir"');
      assert(allApHtml.includes('✓ Al día') && allApHtml.includes('Puente al día'), 'Pilar 2: [MFSPXK] debe mostrar su estado propio al día con nota de 1 línea hacia abajo');
      assert(!allApHtml.includes('Actualizar precios'), 'Pilar 2: [MFSPXK] al día no debe mostrar botón naranja de actualizar precios');
      assert(allSimpleHtml.includes('✓ Al día') && allSimpleHtml.includes('Ingrediente al día'), 'Pilar 2: Simple #150 debe mostrar estado propio al día');
      assert(allMixHtml.includes('Fórmula al día'), 'Pilar 2: Mix #31 debe mostrar "Fórmula al día" cuando solo difiere presentación');
      assert(allApHtml.includes('<details class="pizarra-card-details"'), 'Pilar 2: [MFSPXK] debe plegar detalle técnico en <details>');
      console.log('✅ PILAR 2 OK: Verdad por eslabón, cero alarmas en dominó, tarjetas en 2 capas y lenguaje amigable.');
    });

    // PILAR 3: Auto-foco estricto al seleccionar ING #25 + modal corto plegando filas al día
    await correrEnSavepoint(client, 'sp_pilar3', async () => {
      await client.query(`
        UPDATE public.bunker_lista_articulos
        SET precio_final = precio_final - 500
        WHERE UPPER(BTRIM(articulo_numero)) = 'MFSPX5' AND lista_id = 1
      `);
      const radar = await grafo.obtenerRadarCostos(client, { incluirCatalogoSelectores: false });
      await hidratarSandbox(client, sandbox, radar);

      vm.runInContext(`
        window.filtroMixesLDN3 = 'todos';
        window._ldn3UltimaSigInsumoAutoFoco = '';
        window.ingredienteSeleccionadoId = 25;
        renderizarMixes();
      `, sandbox);

      const filtroPost = vm.runInContext(`window.filtroMixesLDN3`, sandbox);
      assert.strictEqual(filtroPost, 'insumo', `Pilar 3: al seleccionar ING #25 debe auto-enfocar filtro 'insumo', obtuvo '${filtroPost}'`);

      let modalHtml = '';
      sandbox.Swal.fire = async (opts) => {
        if (opts && typeof opts.html === 'string') modalHtml = opts.html;
        return { isConfirmed: false };
      };
      await vm.runInContext(`sincronizarCascadaCompletaMixLDN3(31, {})`, sandbox);
      assert(modalHtml.includes('Cadena interna al día'), 'Pilar 3: modal debe plegar cadena interna cuando está al día');
      assert(/Ver \d+ presentación\(es\) que ya están al día/.test(modalHtml), 'Pilar 3: modal debe plegar presentaciones ya al día dentro de <details>');
      assert(!modalHtml.includes('PostgreSQL'), 'Pilar 3: modal no debe usar jerga "PostgreSQL"');
      console.log('✅ PILAR 3 OK: Auto-foco estricto por insumo y modal corto con filas al día plegadas.');
    });

    // PILAR 4: Fila inactiva -100% no bloquea el SKU + aviso y checkbox para MANUAL activa
    await correrEnSavepoint(client, 'sp_pilar4', async () => {
      // Fila apagada con precio 0 en Lista 3 no debe bloquear Lista 1 activa
      await client.query(`
        UPDATE public.bunker_lista_articulos
        SET disponible = false, precio_final = 0, margen_ganancia = -100, costo_base_sobrescrito = 0
        WHERE UPPER(BTRIM(articulo_numero)) = 'MFSPX5' AND lista_id = 3
      `);
      const simCero = await grafo.simularCascada(client, { tipo: 'FULL_GRAPH' }, { articulos_incluidos: ['MFSPx5'] });
      const bloqueado = (simCero.alertas_costo_cero || []).some(a => String(a.sku).toUpperCase() === 'MFSPX5' && a.lista_id === 1);
      assert.strictEqual(bloqueado, false, 'Pilar 4: una fila inactiva -100% no debe envenenar Lista 1 activa');

      // Fila MANUAL activa en MFSPx5 Lista 6 debe mostrar nota amigable y checkbox en modal
      await client.query(`
        UPDATE public.bunker_lista_articulos
        SET disponible = true, modo_calculo = 'MANUAL ', precio_final = 99999
        WHERE UPPER(BTRIM(articulo_numero)) = 'MFSPX5' AND lista_id = 6
      `);
      const radar = await grafo.obtenerRadarCostos(client, { incluirCatalogoSelectores: false });
      await hidratarSandbox(client, sandbox, radar);

      let modalHtml = '';
      sandbox.Swal.fire = async (opts) => {
        if (opts && typeof opts.html === 'string') modalHtml = opts.html;
        return { isConfirmed: false };
      };
      await vm.runInContext(`sincronizarCascadaCompletaMixLDN3(31, {})`, sandbox);
      assert(modalHtml.includes('chk-sobrescribir-manuales-mix'), 'Pilar 4: modal debe mostrar checkbox opcional para precios fijos manuales (incluso con espacio en modo_calculo)');
      assert(modalHtml.includes('precio fijo manual protegidas'), 'Pilar 4: modal debe mostrar aviso amigable de listas manuales');
      console.log('✅ PILAR 4 OK: Fila inactiva -100% aislada y checkbox/aviso para MANUAL activa con .trim().');
    });

    console.log('\n🎉 TODOS LOS PILARES E2E (4/4) PASARON EXITOSAMENTE (ROLLBACK LIMPIO).');
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
})().catch(err => {
  console.error('❌ FALLO E2E 4 PILARES:', err);
  process.exit(1);
});
