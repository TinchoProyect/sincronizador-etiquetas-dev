'use strict';

require('dotenv').config();
const assert = require('assert');
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const express = require('express');
let puppeteer;
try {
  puppeteer = require(path.resolve(__dirname, '../src/facturacion/node_modules/puppeteer-core'));
} catch (_) {
  puppeteer = require('puppeteer');
}
const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

// Blindaje obligatorio: solo correr en etiquetas_pruebas
const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
if (dbName !== 'etiquetas_pruebas') {
  console.error(`❌ Este script solo puede correr contra etiquetas_pruebas (actual: ${dbName})`);
  process.exit(1);
}
process.env.LAMDA_MODO_LABORATORIO = 'true';

const db = require('../src/produccion/config/database');
const nodosBarrialesService = require('../src/produccion/services/nodosBarrialesService');
const nodosAnaliticaService = require('../src/produccion/services/nodosAnaliticaService');
const nodosBarrialesRoutes = require('../src/produccion/routes/nodosBarrialesRoutes');
const { esApiPublicaNodoPermitida } = require('../src/produccion/config/nodosPublicHostPolicy');

async function crearServidorE2E() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use((req, res, next) => {
    const isPub = req.headers['x-forwarded-host'] === 'tienda.lamdaser.com';
    if (isPub && req.path.startsWith('/api/produccion/nodos/')) {
      if (!esApiPublicaNodoPermitida(req.method, req.path)) {
        return res.status(403).json({ ok: false, error: 'Ruta bloqueada en host público.' });
      }
    }
    next();
  });
  app.use('/api/produccion/nodos', nodosBarrialesRoutes);
  app.get('/shared/cobertura-barrial-helper.js', (_req, res) => res.sendFile(path.join(__dirname, '../src/shared/coberturaBarrialHelper.js')));
  app.get('/shared/cobertura-barrial-editor.js', (_req, res) => res.sendFile(path.join(__dirname, '../src/shared/coberturaBarrialEditor.js')));
  app.get('/shared/franja-horaria-helper.js', (_req, res) => res.sendFile(path.join(__dirname, '../src/shared/franjaHorariaHelper.js')));
  app.get('/shared/geo-poligono-helper.js', (_req, res) => res.sendFile(path.join(__dirname, '../src/shared/geoPoligonoHelper.js')));
  app.get('/shared/apariencia-tienda-schema.js', (_req, res) => res.sendFile(path.join(__dirname, '../src/shared/aparienciaTiendaSchema.js')));
  app.get('/shared/nodos-retiro-mapa-helper.js', (_req, res) => res.sendFile(path.join(__dirname, '../src/shared/nodosRetiroMapaHelper.js')));
  app.use('/js', express.static(path.join(__dirname, '../src/produccion/js')));
  app.get('/lamda-cloud-runtime.js', (_req, res) => res.type('application/javascript').send('window.LAMDA_CLOUD_RUNTIME = true;'));
  app.get('/centro-nodos', (_req, res) => res.sendFile(path.join(__dirname, '../src/produccion/pages/centro-nodos-analitica.html')));
  app.get('/clientes-nodos', (_req, res) => res.sendFile(path.join(__dirname, '../src/produccion/pages/nodos-clientes-finales.html')));
  app.get('/gestor/:slug', (_req, res) => res.sendFile(path.join(__dirname, '../src/produccion/pages/nodo-panel-gestor.html')));

  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function httpJson(url, opts = {}) {
  const res = await fetch(url, opts);
  let json = null;
  try { json = await res.json(); } catch (_) {}
  return { status: res.status, ok: res.ok, json };
}

(async () => {
  await nodosBarrialesService.asegurarEsquemaNodosBarriales();
  const { server, baseUrl } = await crearServidorE2E();
  let browser = null;

  const suf = Date.now().toString().slice(-6);
  const testVisitorId = `vis_qa_rescate_${suf}`;
  const testOrphanTel = `2218${suf}`;
  const testOrphanNombre = 'Medica Sin Telemetria';
  const testOrphanChallenge = `c2v_orph_${crypto.randomBytes(8).toString('hex')}`;
  const testNoVisCartId = `vis_qa_novis_${suf}`;
  const testTel10 = `2219${suf}`; // 10 dígitos sintéticos
  const testNombre = 'Doctora Prueba Rescate';
  const testChallengeToken = `c2v_qa_${crypto.randomBytes(8).toString('hex')}`;
  let testPedidoId = null;
  let testVecinoId = null;
  let testOrphanPedidoId = null;
  let testOrphanVecinoId = null;
  let nodoParaiso = null;
  let nodoOtro = null;
  let ofertaTest = null;

  try {
    // 0. Resolver Paraíso y una oferta publicada con stock (o usar modo prueba temporal si hiciera falta)
    const nodosRes = await db.query(
      `SELECT id, slug, nombre_marca, gestor_token, modo_prueba, latitud, longitud
       FROM public.nodos_maestro
       WHERE COALESCE(activo, true) = true
       ORDER BY (LOWER(slug) = 'paraiso') DESC, id ASC`
    );
    assert(nodosRes.rows.length >= 1, 'Debe existir al menos 1 nodo activo (Paraíso)');
    nodoParaiso = nodosRes.rows.find(n => n.slug.toLowerCase() === 'paraiso') || nodosRes.rows[0];
    nodoOtro = nodosRes.rows.find(n => Number(n.id) !== Number(nodoParaiso.id)) || null;

    if (!nodoParaiso.gestor_token) {
      await nodosBarrialesService.rotarGestorTokenNodo(nodoParaiso.id);
      const tRes = await db.query('SELECT gestor_token FROM public.nodos_maestro WHERE id = $1', [nodoParaiso.id]);
      nodoParaiso.gestor_token = tRes.rows[0].gestor_token;
    }

    const ofRes = await db.query(
      `SELECT nog.id AS oferta_id, nog.precio_venta_vecino, nac.sku_nodo,
              COALESCE(ba.descripcion_generada, nac.nombre_publico) AS nombre_oficial
       FROM public.nodos_ofertas_gestor nog
       JOIN public.nodos_articulos_catalogo nac ON nac.id = nog.articulo_catalogo_id
       LEFT JOIN public.bunker_articulos ba ON UPPER(ba.articulo_id) = UPPER(nac.sku_nodo)
       WHERE nog.nodo_id = $1::int
         AND nac.activo = true
         AND COALESCE(nog.habilitado_lamda, true) = true
         AND COALESCE(nog.publicado_tienda, false) = true
       ORDER BY (UPPER(nac.sku_nodo) = 'MFSX1') DESC, nog.id ASC
       LIMIT 1`,
      [nodoParaiso.id]
    );
    assert(ofRes.rows.length > 0, 'Paraíso debe tener al menos una oferta publicada');
    ofertaTest = ofRes.rows[0];
    console.log(`ℹ️ Usando Nodo ${nodoParaiso.slug} (id=${nodoParaiso.id}) y oferta [${ofertaTest.sku_nodo}] oferta_id=${ofertaTest.oferta_id}`);

    // 1. Simular visitante con carrito abierto SIN vecino_id / vecino_nombre pero con challenge WABA VERIFICADO
    await db.query(
      `INSERT INTO public.nodos_tienda_visitantes (visitor_id, ultimo_nodo_id, es_admin_gestor, rol_trafico, dispositivo_modo, sistema_operativo, ultimo_origen_trafico)
       VALUES ($1, $2::int, false, 'CLIENTE', 'Celular', 'Android', 'Directo')
       ON CONFLICT (visitor_id) DO NOTHING`,
      [testVisitorId, nodoParaiso.id]
    );
    const itemsJson = [{
      oferta_id: Number(ofertaTest.oferta_id),
      sku: ofertaTest.sku_nodo,
      nombre: ofertaTest.nombre_oficial,
      cantidad: 3,
      precio: Number(ofertaTest.precio_venta_vecino),
      subtotal: Number(ofertaTest.precio_venta_vecino) * 3
    }];
    await db.query(
      `INSERT INTO public.nodos_tienda_carritos_activos (
          visitor_id, nodo_id, vecino_id, vecino_nombre, vecino_telefono, telefono_normalizado,
          rol_trafico, es_admin_gestor, estado, unidades, subtotal, items_json,
          ultimo_paso_checkout, es_simulacion, abierto_at, actualizado_at
       ) VALUES (
          $1, $2::int, NULL, NULL, NULL, NULL,
          'CLIENTE', false, 'ABANDONADO', 3, $3::numeric, $4::jsonb,
          'verificar_whatsapp', false, NOW(), NOW()
       )`,
      [testVisitorId, nodoParaiso.id, Number(ofertaTest.precio_venta_vecino) * 3, JSON.stringify(itemsJson)]
    );
    await db.query(
      `INSERT INTO public.nodos_auth_challenges (
          nodo_id, tipo, estado, token_publico, codigo_corto, secreto_hash,
          telefono_normalizado, nombre_sugerido, visitor_id, es_simulacion, expira_at, verificado_at
       ) VALUES (
          $1::int, 'WABA_CLICK_TO_VERIFY', 'VERIFICADO', $2, $3, 'qa_hash',
          $4, $5, $6, false, NOW() + INTERVAL '30 minutes', NOW()
       )`,
      [nodoParaiso.id, testChallengeToken, `QA${suf.slice(-4)}`, testTel10, testNombre, testVisitorId]
    );

    const radar = await nodosAnaliticaService.obtenerRadarAnaliticaNodos({ nodo_id: nodoParaiso.id, audiencia: 'clientes', incluir_simulacion: 'true' });
    const cartRadar = (radar.carritos_sin_cerrar || []).find(c => c.visitor_id === testVisitorId);
    assert(cartRadar, 'Radar debe incluir el carrito abierto de prueba');
    assert.strictEqual(cartRadar.vecino_nombre, testNombre, 'Radar debe recuperar nombre_sugerido desde nodos_auth_challenges');
    assert.strictEqual(cartRadar.telefono_normalizado, testTel10, 'Radar debe recuperar telefono_normalizado desde nodos_auth_challenges');
    console.log('✅ TEST 1A: obtenerRadarAnaliticaNodos recupera nombre y WhatsApp desde nodos_auth_challenges');

    const actGestor = await nodosAnaliticaService.obtenerActividadDiariaGestorNodo(nodoParaiso.id, { dias: 7 });
    let cartGestor = null;
    for (const d of (actGestor.dias || [])) {
      const hit = (d.carritos_sin_cerrar || []).find(c => c.visitor_id === testVisitorId);
      if (hit) { cartGestor = hit; break; }
    }
    assert(cartGestor, 'Actividad diaria del Gestor debe incluir el carrito abierto de prueba');
    assert.strictEqual(cartGestor.es_identificado, true, 'Carrito del gestor debe figurar como identificado');
    assert.strictEqual(cartGestor.cliente_nombre, testNombre, 'Gestor debe ver nombre real de la compradora');
    assert.strictEqual(cartGestor.cliente_telefono, testTel10, 'Gestor debe ver WhatsApp real de la compradora');
    console.log('✅ TEST 1B: obtenerActividadDiariaGestor recupera nombre y WhatsApp desde nodos_auth_challenges');

    // 1C: Validación WABA huérfana (sin fila en nodos_tienda_carritos_activos ni en nodos_vecinos)
    await db.query(
      `INSERT INTO public.nodos_auth_challenges (
          nodo_id, tipo, estado, token_publico, codigo_corto, secreto_hash,
          telefono_normalizado, nombre_sugerido, visitor_id, es_simulacion, expira_at, verificado_at
       ) VALUES (
          $1::int, 'WABA_CLICK_TO_VERIFY', 'VERIFICADO', $2, $3, 'qa_hash',
          $4, $5, NULL, false, NOW() + INTERVAL '30 minutes', NOW()
       )`,
      [nodoParaiso.id, testOrphanChallenge, `OR${suf.slice(-4)}`, testOrphanTel, testOrphanNombre]
    );
    const radarOrph = await nodosAnaliticaService.obtenerRadarAnaliticaNodos({ nodo_id: nodoParaiso.id, audiencia: 'clientes', incluir_simulacion: 'true' });
    const orphEntry = (radarOrph.carritos_sin_cerrar || []).find(c => c.telefono_normalizado === testOrphanTel);
    assert(orphEntry && orphEntry.estado_carrito === 'VALIDACION_SIN_PEDIDO', 'Radar debe mostrar validaciones WABA huérfanas sin pedido');
    assert.strictEqual(orphEntry.vecino_nombre, testOrphanNombre);
    const actOrph = await nodosAnaliticaService.obtenerActividadDiariaGestorNodo(nodoParaiso.id, { dias: 7 });
    let orphGestor = null;
    for (const d of (actOrph.dias || [])) {
      const hit = (d.carritos_sin_cerrar || []).find(c => c.cliente_telefono === testOrphanTel);
      if (hit) { orphGestor = hit; break; }
    }
    assert(orphGestor && orphGestor.es_intento_validacion_sin_carrito === true, 'Actividad Gestor debe mostrar validación WABA huérfana');
    console.log('✅ TEST 1C: Validación WABA huérfana sin telemetría aparece en Radar y en Actividad Gestor');

    // 1D: clasificarVisitanteManualDesdeCentro crea visitante faltante si existe en carritos_activos
    await db.query(
      `INSERT INTO public.nodos_tienda_carritos_activos (
          visitor_id, nodo_id, rol_trafico, es_admin_gestor, estado, unidades, subtotal, items_json, es_simulacion, abierto_at, actualizado_at
       ) VALUES ($1, $2::int, 'CLIENTE', false, 'ABANDONADO', 1, 1000, '[]'::jsonb, false, NOW(), NOW())`,
      [testNoVisCartId, nodoParaiso.id]
    );
    const clasRes = await nodosAnaliticaService.clasificarVisitanteManualDesdeCentro(testNoVisCartId, { rol_trafico: 'LAMDA_SUPERADMIN' });
    assert.strictEqual(clasRes.ok, true);
    const visCreated = await db.query('SELECT es_admin_gestor, rol_trafico FROM public.nodos_tienda_visitantes WHERE visitor_id = $1', [testNoVisCartId]);
    assert(visCreated.rows.length === 1 && visCreated.rows[0].es_admin_gestor === true, 'clasificarVisitanteManualDesdeCentro debe crear fila en nodos_tienda_visitantes si faltaba');
    console.log('✅ TEST 1D: clasificarVisitanteManualDesdeCentro reclasifica carrito sin visitante previo (sin 404)');

    // 1E: Reclasificar ida y vuelta (Marcar interno con teléfono -> oculto en clientes pero contado en carritos_admin -> visible en todos -> Marcar cliente quita teléfono y restaura)
    const internosPre1E = await nodosAnaliticaService.obtenerTelefonosInternosPrueba(db, { forzar: true });
    try {
      const markInt = await nodosAnaliticaService.clasificarVisitanteManualDesdeCentro(testVisitorId, {
        rol_trafico: 'LAMDA_SUPERADMIN',
        agregar_telefono_interno: true
      });
      assert.strictEqual(markInt.ok, true);
      assert.strictEqual(markInt.telefono_agregado_a_internos, true, 'Debe agregar teléfono a internos al marcar interno');

      const radarOculto = await nodosAnaliticaService.obtenerRadarAnaliticaNodos({ nodo_id: nodoParaiso.id, audiencia: 'clientes', incluir_simulacion: 'true' });
      assert(!(radarOculto.carritos_sin_cerrar || []).some(c => c.visitor_id === testVisitorId), 'En Solo Clientes Reales el carrito marcado interno no debe listarse');
      assert(Number(radarOculto.resumen_audiencias?.carritos_admin || 0) >= 1, 'resumen_audiencias.carritos_admin debe advertir que hay >=1 carrito interno oculto');

      const radarTodos = await nodosAnaliticaService.obtenerRadarAnaliticaNodos({ nodo_id: nodoParaiso.id, audiencia: 'todos', incluir_simulacion: 'true' });
      const hitTodos = (radarTodos.carritos_sin_cerrar || []).find(c => c.visitor_id === testVisitorId);
      assert(hitTodos && hitTodos.es_admin_gestor === true, 'En audiencia=todos debe verse el carrito con es_admin_gestor=true');

      const markCli = await nodosAnaliticaService.clasificarVisitanteManualDesdeCentro(testVisitorId, {
        rol_trafico: 'CLIENTE'
      });
      assert.strictEqual(markCli.ok, true);
      assert.strictEqual(markCli.telefono_quitado_de_internos, true, 'Al marcar cliente debe quitar el teléfono de telefonos_internos_prueba');

      const internosPost1E = await nodosAnaliticaService.obtenerTelefonosInternosPrueba(db, { forzar: true });
      assert(!internosPost1E.some(t => nodosAnaliticaService.telefonosCoinciden(t.telefono_normalizado, testTel10)), 'El teléfono no debe quedar en telefonos_internos_prueba');

      const radarRestaurado = await nodosAnaliticaService.obtenerRadarAnaliticaNodos({ nodo_id: nodoParaiso.id, audiencia: 'clientes', incluir_simulacion: 'true' });
      assert((radarRestaurado.carritos_sin_cerrar || []).some(c => c.visitor_id === testVisitorId), 'El carrito debe volver a aparecer en Solo Clientes Reales tras revertir');

      // Subcaso huérfano: marcar teléfono huérfano en internos -> contado en carritos_admin -> visible en todos -> revertir con ch_orphan_<id>
      const chOrphRow = await db.query('SELECT id FROM public.nodos_auth_challenges WHERE token_publico = $1 LIMIT 1', [testOrphanChallenge]);
      const orphanVid = `ch_orphan_${chOrphRow.rows[0].id}`;
      const markOrphInt = await nodosAnaliticaService.clasificarVisitanteManualDesdeCentro(orphanVid, {
        rol_trafico: 'LAMDA_SUPERADMIN',
        agregar_telefono_interno: true
      });
      assert.strictEqual(markOrphInt.telefono_agregado_a_internos, true, 'Debe permitir marcar interno un ch_orphan con teléfono');
      const rOrphCli = await nodosAnaliticaService.obtenerRadarAnaliticaNodos({ nodo_id: nodoParaiso.id, audiencia: 'clientes', incluir_simulacion: 'true' });
      assert(!(rOrphCli.carritos_sin_cerrar || []).some(c => c.telefono_normalizado === testOrphanTel), 'Huérfano interno no debe aparecer en clientes');
      assert(Number(rOrphCli.resumen_audiencias?.carritos_admin || 0) >= 1, 'Huérfano interno debe sumarse a carritos_admin');
      const rOrphAll = await nodosAnaliticaService.obtenerRadarAnaliticaNodos({ nodo_id: nodoParaiso.id, audiencia: 'todos', incluir_simulacion: 'true' });
      assert((rOrphAll.carritos_sin_cerrar || []).some(c => c.telefono_normalizado === testOrphanTel && c.es_admin_gestor === true), 'Huérfano interno debe aparecer en todos con es_admin_gestor=true');
      const markOrphCli = await nodosAnaliticaService.clasificarVisitanteManualDesdeCentro(orphanVid, { rol_trafico: 'CLIENTE' });
      assert.strictEqual(markOrphCli.telefono_quitado_de_internos, true, 'Al marcar cliente un ch_orphan debe quitar el teléfono de internos');
      console.log('✅ TEST 1E: Ciclo interno <-> cliente (incluye teléfonos internos, carritos_admin y ch_orphan_*) verificado');
    } finally {
      await nodosAnaliticaService.guardarTelefonosInternosPrueba(internosPre1E, db);
    }

    // 2. Verificar bloqueo 403 en host público para /admin/:nodoId/pedidos/asistido y rescate exitoso en host interno
    const pubBlockAdmin = await httpJson(`${baseUrl}/api/produccion/nodos/admin/${nodoParaiso.id}/pedidos/asistido`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-host': 'tienda.lamdaser.com' },
      body: JSON.stringify({ vecino_nombre: testNombre, vecino_telefono: testTel10, items: [{ oferta_id: ofertaTest.oferta_id, cantidad: 1 }] })
    });
    assert.strictEqual(pubBlockAdmin.status, 403, 'Endpoint admin pedido asistido debe devolver 403 en host público');

    const rescueRes = await httpJson(`${baseUrl}/api/produccion/nodos/admin/${nodoParaiso.id}/pedidos/asistido`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visitor_id: testVisitorId,
        vecino_nombre: testNombre,
        vecino_telefono: testTel10,
        modalidad_entrega: 'ENVIO_BARRIAL',
        domicilio_a_confirmar: true,
        medio_pago: 'TRANSFERENCIA',
        items: [{ oferta_id: Number(ofertaTest.oferta_id), cantidad: 3 }]
      })
    });
    assert.strictEqual(rescueRes.status, 200, `Rescate admin debe responder 200 (obtuvo ${rescueRes.status}: ${JSON.stringify(rescueRes.json)})`);
    assert(rescueRes.json.pedido?.id, 'Debe devolver pedido creado');
    assert.strictEqual(rescueRes.json.wa_url, undefined, 'Admin pedido asistido NO debe devolver wa_url (Regla 5)');
    testPedidoId = Number(rescueRes.json.pedido.id);
    testVecinoId = Number(rescueRes.json.pedido.vecino_id);

    const vecPost = await db.query('SELECT telefono_verificado_at, pendiente_verificacion_otp, latitud, longitud FROM public.nodos_vecinos WHERE id = $1', [testVecinoId]);
    assert(vecPost.rows[0].telefono_verificado_at, 'La ficha creada debe heredar telefono_verificado_at del challenge WABA verificado');
    assert.strictEqual(vecPost.rows[0].pendiente_verificacion_otp, false, 'pendiente_verificacion_otp debe ser false tras heredar verificación WABA');
    assert.strictEqual(vecPost.rows[0].latitud, null, 'Domicilio a confirmar debe quedar sin latitud inicialmente');

    const cartPost = await db.query('SELECT estado, pedido_id_convertido FROM public.nodos_tienda_carritos_activos WHERE visitor_id = $1 AND nodo_id = $2', [testVisitorId, nodoParaiso.id]);
    assert.strictEqual(cartPost.rows[0].estado, 'CONVERTIDO', 'Carrito abierto debe pasar a CONVERTIDO');
    assert.strictEqual(Number(cartPost.rows[0].pedido_id_convertido), testPedidoId, 'Carrito debe vincular pedido_id_convertido');

    const mapaPre = await httpJson(`${baseUrl}/api/produccion/nodos/clientes-finales/mapa?nodo_id=${nodoParaiso.id}`);
    assert(mapaPre.json.sin_ubicacion.some(x => Number(x.vecino_id) === testVecinoId), 'Cliente recién rescatado debe figurar en sin_ubicacion del mapa');
    console.log(`✅ TEST 2: Rescate admin creó pedido #${rescueRes.json.pedido.codigo_pedido}, heredó WA verificado, convirtió carrito y apareció en sin_ubicacion`);

    // 2B: Rescatar validación WABA huérfana y verificar que desaparece de carritos_sin_cerrar
    const orphRescue = await httpJson(`${baseUrl}/api/produccion/nodos/admin/${nodoParaiso.id}/pedidos/asistido`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vecino_nombre: testOrphanNombre,
        vecino_telefono: testOrphanTel,
        modalidad_entrega: 'ENVIO_BARRIAL',
        domicilio_a_confirmar: true,
        medio_pago: 'TRANSFERENCIA',
        items: [{ oferta_id: Number(ofertaTest.oferta_id), cantidad: 1 }]
      })
    });
    assert.strictEqual(orphRescue.status, 200, `Rescate WABA huérfana debe responder 200 (${orphRescue.status})`);
    testOrphanPedidoId = Number(orphRescue.json.pedido.id);
    testOrphanVecinoId = Number(orphRescue.json.pedido.vecino_id);
    const radarOrphPost = await nodosAnaliticaService.obtenerRadarAnaliticaNodos({ nodo_id: nodoParaiso.id, audiencia: 'clientes', incluir_simulacion: 'true' });
    assert(!(radarOrphPost.carritos_sin_cerrar || []).some(c => c.telefono_normalizado === testOrphanTel), 'Validación WABA huérfana debe desaparecer tras convertirla en pedido');
    console.log(`✅ TEST 2B: Rescate WABA huérfana creó #${orphRescue.json.pedido.codigo_pedido} y salió de carritos_sin_cerrar`);

    // 3. Gestor Titular fija el pin desde host público con x-gestor-token
    const noTok = await httpJson(`${baseUrl}/api/produccion/nodos/gestor/${nodoParaiso.id}/vecinos/${testVecinoId}/ubicacion`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-host': 'tienda.lamdaser.com' },
      body: JSON.stringify({ latitud: -34.9185, longitud: -57.9512 })
    });
    assert([401, 403].includes(noTok.status), `Sin token debe bloquearse (${noTok.status})`);

    if (nodoOtro) {
      const wrongNode = await httpJson(`${baseUrl}/api/produccion/nodos/gestor/${nodoOtro.id}/vecinos/${testVecinoId}/ubicacion`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-host': 'tienda.lamdaser.com', 'x-nodo-gestor-token': nodoParaiso.gestor_token },
        body: JSON.stringify({ latitud: -34.9185, longitud: -57.9512 })
      });
      assert([401, 403].includes(wrongNode.status), `Token de Paraíso no debe editar clientes de otro Nodo (obtuvo ${wrongNode.status})`);
    }

    const gestorPinRes = await httpJson(`${baseUrl}/api/produccion/nodos/gestor/${nodoParaiso.id}/vecinos/${testVecinoId}/ubicacion`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-host': 'tienda.lamdaser.com', 'x-nodo-gestor-token': nodoParaiso.gestor_token },
      body: JSON.stringify({ latitud: -34.9185123, longitud: -57.9512345, direccion_entrega: 'Calle 45 1234' })
    });
    assert.strictEqual(gestorPinRes.status, 200, `Gestor ubicacion debe responder 200 (obtuvo ${gestorPinRes.status}: ${JSON.stringify(gestorPinRes.json)})`);
    assert.strictEqual(gestorPinRes.json.gps_verificado_gestor, true);
    assert(gestorPinRes.json.pedidos_sincronizados >= 1, 'Debe sincronizar el pedido abierto');

    const [vG, dG, pG] = await Promise.all([
      db.query('SELECT latitud, longitud, gps_origen, gps_verificado_gestor, direccion_calle FROM public.nodos_vecinos WHERE id = $1', [testVecinoId]),
      db.query('SELECT latitud, longitud, gps_origen, calle, altura FROM public.nodos_vecinos_domicilios WHERE vecino_id = $1 AND es_predeterminado = true', [testVecinoId]),
      db.query('SELECT latitud, longitud, gps_origen, direccion_entrega FROM public.nodos_pedidos_vecinos WHERE id = $1', [testPedidoId])
    ]);
    assert.strictEqual(vG.rows[0].gps_origen, 'GESTOR_MAPA');
    assert.strictEqual(vG.rows[0].gps_verificado_gestor, true);
    assert(dG.rows.length === 1 && dG.rows[0].gps_origen === 'GESTOR_MAPA', 'Debe crear/actualizar domicilio predeterminado en nodos_vecinos_domicilios');
    assert.strictEqual(pG.rows[0].gps_origen, 'GESTOR_MAPA');
    assert(String(pG.rows[0].direccion_entrega || '').includes('Calle 45 1234'), `direccion_entrega esperada conteniendo 'Calle 45 1234', obtuvo: ${pG.rows[0].direccion_entrega}`);
    console.log('✅ TEST 3: Gestor Titular fijó pin y dirección sincronizando las 3 tablas vía host público + GESTOR_TOKEN');

    // 4. Admin LAMDA corrige el pin (y se bloquea en host público)
    const pubBlockAdmPin = await httpJson(`${baseUrl}/api/produccion/nodos/clientes-finales/${testVecinoId}/ubicacion`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-host': 'tienda.lamdaser.com' },
      body: JSON.stringify({ latitud: -34.9201, longitud: -57.9551 })
    });
    assert.strictEqual(pubBlockAdmPin.status, 403, 'Admin pin debe devolver 403 en host público');

    const admPinRes = await httpJson(`${baseUrl}/api/produccion/nodos/clientes-finales/${testVecinoId}/ubicacion`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ latitud: -34.9201555, longitud: -57.9551777, direccion_entrega: 'Calle 47 890', entrecalles_referencia: 'Portón azul' })
    });
    assert.strictEqual(admPinRes.status, 200, `Admin ubicacion debe responder 200 (${admPinRes.status})`);
    const [vA, dA, pA] = await Promise.all([
      db.query('SELECT gps_origen, direccion_calle FROM public.nodos_vecinos WHERE id = $1', [testVecinoId]),
      db.query('SELECT gps_origen, calle, altura FROM public.nodos_vecinos_domicilios WHERE vecino_id = $1 AND es_predeterminado = true', [testVecinoId]),
      db.query('SELECT gps_origen, direccion_entrega FROM public.nodos_pedidos_vecinos WHERE id = $1', [testPedidoId])
    ]);
    assert.strictEqual(vA.rows[0].gps_origen, 'ADMIN_LAMDA_MAPA');
    assert.strictEqual(dA.rows[0].gps_origen, 'ADMIN_LAMDA_MAPA');
    assert.strictEqual(pA.rows[0].gps_origen, 'ADMIN_LAMDA_MAPA');
    assert(String(pA.rows[0].direccion_entrega || '').includes('Calle 47 890'), `direccion_entrega esperada conteniendo 'Calle 47 890', obtuvo: ${pA.rows[0].direccion_entrega}`);

    const mapaPost = await httpJson(`${baseUrl}/api/produccion/nodos/clientes-finales/mapa?nodo_id=${nodoParaiso.id}`);
    assert(mapaPost.json.ubicados.some(x => Number(x.vecino_id) === testVecinoId), 'Cliente debe figurar en ubicados tras corregir pin');
    console.log('✅ TEST 4: Admin LAMDA corrigió pin sincronizando las 3 tablas y actualizando Mapa de Clientes');

    // 5. QA Visual Headless Chromium (0 errores JS + 0 wa.me/mailto en admin)
    console.log('ℹ️ Iniciando Chromium Headless...');
    const launchOpts = { headless: 'new', timeout: 30000, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] };
    if (require('fs').existsSync(CHROME_PATH)) launchOpts.executablePath = CHROME_PATH;
    browser = await puppeteer.launch(launchOpts);
    console.log('ℹ️ Chromium iniciado.');
    const page = await browser.newPage();
    console.log('ℹ️ Pestaña creada.');
    page.setDefaultTimeout(15000);
    await page.setViewport({ width: 1280, height: 860 });
    const jsErrors = [];
    page.on('pageerror', e => { console.error('PAGEERROR:', e.message); jsErrors.push(e.message); });
    page.on('console', m => { if (m.type() === 'error') console.error('CONSOLE_ERR:', m.text()); });

    // 5A. /clientes-nodos?vista=mapa
    console.log('ℹ️ Navegando a /clientes-nodos?vista=mapa ...');
    await page.goto(`${baseUrl}/clientes-nodos?vista=mapa`, { waitUntil: 'domcontentloaded' });
    console.log('ℹ️ DOM cargado en /clientes-nodos.');
    await page.waitForSelector('#sec-mapa-clientes', { timeout: 12000 });
    await page.waitForFunction(() => Boolean(state?.mapaData && document.getElementById('clientes-leaflet-map')), { timeout: 12000 });
    console.log('ℹ️ mapaData cargado en /clientes-nodos.');
    const waLinksClientes = await page.evaluate(() => document.querySelectorAll('a[href*="wa.me"], a[href*="api.whatsapp.com"], a[href^="mailto:"]').length);
    assert.strictEqual(waLinksClientes, 0, '/clientes-nodos no debe tener enlaces wa.me ni mailto');

    await page.evaluate((vid) => { abrirModalUbicacionClienteAdmin(vid); }, testVecinoId);
    await page.waitForSelector('#adm-pin-leaflet-map', { timeout: 8000 });
    await page.click('.swal2-cancel');
    console.log('✅ TEST 5A: /clientes-nodos?vista=mapa renderiza mapa y modal de edición de pin (0 wa.me/mailto)');

    // 5B. /centro-nodos (Swal cargado + abrir modal real + buscador de catálogo + 0 wa.me/mailto)
    console.log('ℹ️ Navegando a /centro-nodos ...');
    await page.goto(`${baseUrl}/centro-nodos`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof abrirModalArmarPedidoCarritoCentro === 'function' && typeof window.Swal === 'function' && Array.isArray(CSTATE?.nodos) && CSTATE.nodos.length > 0, { timeout: 12000 });
    await page.evaluate(() => { abrirModalArmarPedidoCarritoCentro('ficha', null); });
    await page.waitForSelector('.swal2-popup #cr-cat-search', { timeout: 10000 });
    await page.click('.swal2-cancel');
    const waLinksCentro = await page.evaluate(() => document.querySelectorAll('a[href*="wa.me"], a[href*="api.whatsapp.com"], a[href^="mailto:"]').length);
    assert.strictEqual(waLinksCentro, 0, '/centro-nodos no debe tener enlaces wa.me ni mailto');
    console.log('✅ TEST 5B: /centro-nodos carga SweetAlert2, abre modal de pedido asistido con buscador #cr-cat-search y 0 wa.me/mailto');

    // 5C. /gestor/paraiso (Clientes -> Mapa de clientes, Pedidos -> Corregir pin, Pedido Asistido -> Domicilio a confirmar)
    console.log('ℹ️ Navegando a /gestor/paraiso ...');
    await page.setViewport({ width: 390, height: 844 });
    await page.evaluateOnNewDocument((nid, tok) => {
      try { localStorage.setItem(`lamda_gestor_token_nodo_${nid}`, tok); } catch (_) {}
    }, nodoParaiso.id, nodoParaiso.gestor_token);
    await page.goto(`${baseUrl}/gestor/${encodeURIComponent(nodoParaiso.slug)}?token=${encodeURIComponent(nodoParaiso.gestor_token)}&t=${encodeURIComponent(nodoParaiso.gestor_token)}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(GSTATE?.nodo?.id && Array.isArray(GSTATE?.ofertas)), { timeout: 12000 });
    await page.evaluate(() => {
      abrirSeccionGestor('pedidos');
      abrirModalPedidoAsistidoGestor({ modo: 'PEDIDO_DIRECTO', domicilio_a_confirmar: true });
    });
    await page.waitForSelector('#modal-pedido-asistido-gestor', { timeout: 8000 });
    const hasChkConfirmar = await page.evaluate(() => typeof toggleMapaPedidoAsistidoGestor === 'function' && typeof abrirModalPinCompradorGestor === 'function' && typeof cambiarVistaCompradoresGestor === 'function');
    assert.strictEqual(hasChkConfirmar, true, 'Panel gestor debe exponer las funciones de mapa y pin de comprador');
    await page.evaluate(() => {
      cerrarModalPedidoAsistidoGestor();
      abrirSeccionGestor('compradores');
    });
    await page.waitForSelector('[data-testid="btn-gestor-clientes-mapa"]', { timeout: 8000 });
    await page.click('[data-testid="btn-gestor-clientes-mapa"]');
    await page.waitForSelector('[data-testid="card-mapa-clientes-gestor"]', { timeout: 8000 });
    console.log('✅ TEST 5C: /gestor/paraiso renderiza Mapa de clientes y funciones de pin/rescate en móvil 390x844');

    assert.strictEqual(jsErrors.length, 0, `Errores JS detectados: ${jsErrors.join(' | ')}`);
    console.log('\n🎉 TODOS LOS TESTS E2E + CHROMIUM HEADLESS PASARON (0 errores JS)');
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) {
      try { server.closeAllConnections?.(); } catch (_) {}
      await new Promise(r => {
        const t = setTimeout(r, 1500);
        server.close(() => { clearTimeout(t); r(); });
      });
    }
    // Limpieza estricta de datos de prueba
    try {
      for (const pid of [testPedidoId, testOrphanPedidoId].filter(Boolean)) {
        await db.query('DELETE FROM public.nodos_pedidos_avisos_pago WHERE pedido_id = $1', [pid]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = $1', [pid]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pedidos_items WHERE pedido_id = $1', [pid]).catch(() => {});
        await db.query('DELETE FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id = $1', [pid]).catch(() => {});
        await db.query('DELETE FROM public.nodos_movimientos_cta_cte WHERE pedido_vecino_id = $1', [pid]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pedidos_vecinos WHERE id = $1', [pid]).catch(() => {});
      }
      for (const vid of [testVecinoId, testOrphanVecinoId].filter(Boolean)) {
        await db.query('DELETE FROM public.nodos_vecinos_movimientos_cc WHERE vecino_id = $1', [vid]).catch(() => {});
        await db.query('DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id = $1', [vid]).catch(() => {});
        await db.query('DELETE FROM public.nodos_vecinos WHERE id = $1', [vid]).catch(() => {});
      }
      await db.query('DELETE FROM public.nodos_auth_challenges WHERE token_publico IN ($1, $2)', [testChallengeToken, testOrphanChallenge]).catch(() => {});
      await db.query('DELETE FROM public.nodos_tienda_carritos_activos WHERE visitor_id IN ($1, $2)', [testVisitorId, testNoVisCartId]).catch(() => {});
      await db.query('DELETE FROM public.nodos_tienda_eventos WHERE visitor_id IN ($1, $2)', [testVisitorId, testNoVisCartId]).catch(() => {});
      await db.query('DELETE FROM public.nodos_tienda_visitantes WHERE visitor_id IN ($1, $2)', [testVisitorId, testNoVisCartId]).catch(() => {});
    } catch (_) {}
    await db.end?.().catch(() => {});
  }
})().then(() => {
  process.exit(0);
}).catch(err => {
  console.error('❌ FALLO EN VERIFICACION E2E:', err);
  process.exit(1);
});
