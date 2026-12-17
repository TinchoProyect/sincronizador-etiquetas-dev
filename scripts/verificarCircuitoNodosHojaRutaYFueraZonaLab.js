/**
 * Suite E2E Headless en Modo Laboratorio (`etiquetas_pruebas`)
 * Valida los 5 escenarios integrados del circuito Depósito <-> Hoja de Ruta Gestor <-> Fuera de Zona:
 *  1. Manos Libres completo sobre pedido Nodo (NB-...) -> Retira_Deposito -> Iniciar Ruta (En_Reparto_Nodo + stock/CC 1 sola vez) -> Entregado.
 *  2. Estado exacto NB-1007 (Hito 3 + en_hoja_ruta = true) -> disparo de alerta en portada gestor + cierre en 1 toque ("Ya lo entregué").
 *  3. Blindaje GPS: centrarMapaEnZonaBarrialCheckout no fija pin, coherencia >800m para ENVIO_BARRIAL, detector pin sospechoso, y dry-run saneamiento.
 *  4. Flujo "Fuera de Zona a Coordinar" con pago bloqueado (PENDIENTE_APROBACION_ENVIO) -> aprobación del gestor -> habilitación de pago + CC.
 *  5. Verificación del instructivo PDF generado en el Escritorio de Martín.
 *
 * REGLA DE AISLAMIENTO: solo corre contra DB_NAME === 'etiquetas_pruebas' y limpia todo lo creado en `finally`.
 */
require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const db = require('../src/produccion/config/database');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const pagosBancariosService = require('../src/produccion/services/nodosPagosBancariosService');
const pedidosPorCliente = require('../src/produccion/controllers/pedidosPorCliente');
const presupuestosModel = require('../src/logistica/models/presupuestosModel');
const sanearNb1007 = require('./sanearGpsDomicilioDiegoNB1007Produccion');

async function cargarContextoBrowserSimulado(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  return src;
}

function crearMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(j) { this.body = j; return this; }
  };
}

async function run() {
  const dbName = String(process.env.DB_NAME || '').trim();
  if (dbName !== 'etiquetas_pruebas') {
    throw new Error(`ABORTADO: este test E2E solo puede ejecutarse sobre etiquetas_pruebas (actual: ${dbName}).`);
  }

  console.log(`\n🧪 [E2E-LAB] Iniciando suite integral contra ${dbName} (LAMDA_MODO_LABORATORIO=${process.env.LAMDA_MODO_LABORATORIO})`);

  const creados = {
    pedidosIds: [],
    presupuestosIds: [],
    vecinosIds: [],
    canastosIds: []
  };

  try {
    await nodosService.asegurarEsquemaNodosBarriales();

    // -----------------------------------------------------------------------
    // PREPARACIÓN: Oferta publicada real en Paraíso (NODO-001, id=1) con stock disponible
    // -----------------------------------------------------------------------
    const ofertaRes = await db.query(
      `SELECT nog.id AS oferta_id,
              nog.articulo_catalogo_id,
              nac.sku_nodo,
              src.stock_consolidado
       FROM public.nodos_ofertas_gestor nog
       JOIN public.nodos_articulos_catalogo nac ON nac.id = nog.articulo_catalogo_id
       JOIN public.stock_real_consolidado src ON src.articulo_numero = nac.sku_nodo
       WHERE nog.nodo_id = 1
         AND COALESCE(nog.publicado_tienda, false) = true
         AND COALESCE(nog.habilitado_lamda, true) = true
         AND COALESCE(src.stock_consolidado, 0) >= 5
       ORDER BY nog.id ASC
       LIMIT 1`
    );
    assert(ofertaRes.rows.length > 0, 'Debe existir al menos 1 oferta publicada en Paraíso con stock >= 5');
    const ofertaTest = ofertaRes.rows[0];
    const stockAntes = Number(ofertaTest.stock_consolidado || 0);
    console.log(`📦 Oferta de prueba Paraíso: SKU=${ofertaTest.sku_nodo}, stock_inicial=${stockAntes}`);

    const crearVecinoAuthTest = async (nombre, telLocal10) => {
      const tok = `test_pt_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
      const ins = await db.query(
        `INSERT INTO public.nodos_vecinos (
           nodo_id, nombre_completo, telefono_whatsapp, telefono_normalizado,
           portal_token, portal_token_emitido_at, ultimo_acceso_at,
           telefono_verificado_at, pendiente_verificacion_otp, auth_provider, activo
         ) VALUES (1, $1, $2, $3, $4, NOW(), NOW(), NOW(), false, 'TEST_E2E', true)
         RETURNING id, portal_token, telefono_normalizado`,
        [nombre, telLocal10, telLocal10, tok]
      );
      const v = ins.rows[0];
      creados.vecinosIds.push(Number(v.id));
      return v;
    };

    // =======================================================================
    // ESCENARIO 1: Manos Libres completo + Retira_Deposito -> Iniciar Ruta -> Entregado
    // =======================================================================
    console.log('\n--- ESCENARIO 1: Manos Libres -> Retira_Deposito -> Iniciar Ruta (En_Reparto_Nodo) -> Entregado ---');
    const vec1 = await crearVecinoAuthTest('Vecino Test ManosLibres', '2219991101');
    const pedidoRes1 = await nodosService.crearPedidoVecinoTienda('paraiso', {
      vecino_nombre: vec1.nombre_completo || 'Vecino Test ManosLibres',
      vecino_telefono: vec1.telefono_normalizado,
      portal_token: vec1.portal_token,
      modalidad_entrega: 'ENVIO_BARRIAL',
      medio_pago: 'TRANSFERENCIA',
      domicilio_calle: 'Calle Test Lab',
      domicilio_altura: '123',
      latitud: -35.00205,
      longitud: -58.00585,
      gps_origen: 'VECINO_PIN_MAPA',
      usar_saldo_favor: false,
      items: [{ oferta_id: ofertaTest.oferta_id, cantidad: 1 }]
    });
    const ped1 = pedidoRes1.pedido;
    creados.pedidosIds.push(Number(ped1.id));
    if (ped1.vecino_id) creados.vecinosIds.push(Number(ped1.vecino_id));
    if (ped1.lote_canasto_id) creados.canastosIds.push(Number(ped1.lote_canasto_id));

    // Conciliar pago para que quede habilitado y sincronizado a presupuesto espejo en Armar_Pedido
    await nodosService.conciliarPagoPedidoVecino(ped1.id, {
      medio_pago: 'TRANSFERENCIA',
      comprobante_referencia: `LAB-TEST-1-${ped1.id}`,
      origen_disparo: 'TEST_E2E_LAB',
      omitir_whatsapp_automatico: true
    });
    await nodosService.sincronizarNodosConCircuitoOperativoLamda(null, { pedidoId: ped1.id });
    const p1Sync = (await db.query('SELECT * FROM public.nodos_pedidos_vecinos WHERE id = $1', [ped1.id])).rows[0];
    assert(p1Sync.presupuesto_id_local, 'El pedido pagado debe tener presupuesto_id_local');
    creados.presupuestosIds.push(Number(p1Sync.presupuesto_id_local));
    if (p1Sync.lote_canasto_id && !creados.canastosIds.includes(Number(p1Sync.lote_canasto_id))) {
      creados.canastosIds.push(Number(p1Sync.lote_canasto_id));
    }

    // 1A) Verificar parser de Manos Libres directamente desde verificacion-continua.js
    const vcSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'produccion', 'js', 'verificacion-continua.js'), 'utf8');
    const vcSandbox = {
      window: {},
      document: { addEventListener: () => {}, getElementById: () => null, querySelector: () => null },
      console,
      setTimeout,
      clearTimeout,
      AudioContext: function () {},
      webkitAudioContext: function () {}
    };
    vm.createContext(vcSandbox);
    vm.runInContext(vcSrc, vcSandbox);
    const resolverScan = vcSandbox.window.vc_resolverCoincidenciaPedidoEnClientes;
    assert.strictEqual(typeof resolverScan, 'function', 'vc_resolverCoincidenciaPedidoEnClientes debe existir');

    const codCan1 = `CAN-TEST-${ped1.id}`;
    const clientesMockUnico = [{
      cliente_id: 9001,
      es_nodo_barrial: true,
      vecinos_nodos: {
        [p1Sync.codigo_pedido]: {
          codigo_pedido: p1Sync.codigo_pedido,
          codigo_canasto: codCan1,
          qr_maestro_payload: `LAMDA-CANASTO|${codCan1}|NODO-1`,
          tracking_token: p1Sync.tracking_token,
          abastecimiento_modo: 'retiro_deposito'
        }
      },
      articulos: [{
        presupuesto_id: p1Sync.presupuesto_id_local,
        id_presupuesto_local: p1Sync.presupuesto_id_local,
        id_presupuesto_ext: p1Sync.codigo_pedido,
        secuencia: 'Armar_Pedido',
        articulo_numero: ofertaTest.sku_nodo
      }]
    }];

    const mBarcode = resolverScan(`${p1Sync.presupuesto_id_local}-1`, clientesMockUnico);
    assert.strictEqual(mBarcode.ok, true, 'Manos Libres debe matchear barcode <id_local>-1');
    const mNb = resolverScan(`#${p1Sync.codigo_pedido}`, clientesMockUnico);
    assert.strictEqual(mNb.ok, true, 'Manos Libres debe matchear #NB-...');
    const mSegUrl = resolverScan(`https://logistica.lamdaser.com/tienda/paraiso?seguimiento=${p1Sync.tracking_token}`, clientesMockUnico);
    assert.strictEqual(mSegUrl.ok, true, 'Manos Libres debe matchear QR tracking URL ?seguimiento=<token>');
    const mMasterUnico = resolverScan(`LAMDA-CANASTO|${codCan1}|NODO-1`, clientesMockUnico);
    assert.strictEqual(mMasterUnico.ok, true, 'Manos Libres debe auto-abrir QR Maestro si el canasto tiene 1 pedido');

    const clientesMockMulti = [{
      ...clientesMockUnico[0],
      vecinos_nodos: {
        ...clientesMockUnico[0].vecinos_nodos,
        'NB-OTRO': {
          codigo_pedido: 'NB-OTRO',
          codigo_canasto: codCan1,
          qr_maestro_payload: `LAMDA-CANASTO|${codCan1}|NODO-1`,
          tracking_token: 'tokotro1234567890'
        }
      },
      articulos: [
        ...clientesMockUnico[0].articulos,
        {
          presupuesto_id: p1Sync.presupuesto_id_local + 999999,
          id_presupuesto_local: p1Sync.presupuesto_id_local + 999999,
          id_presupuesto_ext: 'NB-OTRO',
          secuencia: 'Armar_Pedido',
          articulo_numero: ofertaTest.sku_nodo
        }
      ]
    }];
    const mMasterMulti = resolverScan(`LAMDA-CANASTO|${codCan1}|NODO-1`, clientesMockMulti);
    assert.strictEqual(mMasterMulti.ok, false);
    assert.strictEqual(mMasterMulti.ambiguousCanasto, true, 'Con >1 pedidos en Armar Pedido, QR Maestro debe listar los códigos NB');

    // 1B) Simular cierre de Verificación Continua -> debe ir a Retira_Deposito (NO Pedido_Listo)
    const mockResCierre = crearMockRes();
    await pedidosPorCliente.actualizarSecuenciaPresupuestos({
      body: {
        presupuestos_ids: [p1Sync.presupuesto_id_local],
        nueva_secuencia: 'Pedido_Listo',
        origen_cierre: 'VERIFICACION_CONTINUA'
      }
    }, mockResCierre);
    assert.strictEqual(mockResCierre.statusCode, 200, 'actualizarSecuenciaPresupuestos debe devolver 200');
    assert.strictEqual(mockResCierre.body?.secuencia_final, 'Retira_Deposito', 'Paraíso debe enrutar a Retira_Deposito');

    const prAfterVc = (await db.query('SELECT secuencia, estado, estado_logistico FROM public.presupuestos WHERE id = $1', [p1Sync.presupuesto_id_local])).rows[0];
    assert.strictEqual(prAfterVc.secuencia, 'Retira_Deposito');
    const p1AfterVc = (await db.query('SELECT hito_tracking_actual, estado_operativo, stock_descontado_deposito, debito_cta_cte_registrado FROM public.nodos_pedidos_vecinos WHERE id = $1', [ped1.id])).rows[0];
    assert.strictEqual(Number(p1AfterVc.hito_tracking_actual), 3, 'Tras verificación queda en Hito 3');
    assert.strictEqual(p1AfterVc.stock_descontado_deposito, false, 'En Hito 3 aún no retiró el gestor (no descontó stock)');

    // Verificar que Pool de Logística excluye Retira_Deposito
    const poolLogRes1 = await presupuestosModel.obtenerPresupuestosDisponibles(db);
    assert(!poolLogRes1.some(x => Number(x.id) === Number(p1Sync.presupuesto_id_local)), 'Retira_Deposito NO debe aparecer en Pool Logística');

    // 1C) Gestor inicia Hoja de Ruta directamente desde Hito 3 -> consolida retiro 1 vez + En_Reparto_Nodo
    const resIniRuta = await nodosService.iniciarModoRepartoGestor(1, {
      pedido_ids: [ped1.id],
      actor: 'Matías Test'
    });
    assert.strictEqual(Number(resIniRuta.iniciados_en_reparto), 1);
    assert.strictEqual(Number(resIniRuta.retiros_consolidados), 1);
    assert.strictEqual(Number(resIniRuta.presupuestos_sincronizados), 1);

    const p1EnRuta = (await db.query(
      `SELECT npv.hito_tracking_actual, npv.estado_operativo, npv.stock_descontado_deposito,
              COALESCE(nle.debito_cta_cte_registrado, npv.debito_cta_cte_registrado, false) AS cc_debitado
       FROM public.nodos_pedidos_vecinos npv
       LEFT JOIN public.nodos_lotes_estacion nle ON nle.id = npv.lote_canasto_id
       WHERE npv.id = $1`,
      [ped1.id]
    )).rows[0];
    assert.strictEqual(Number(p1EnRuta.hito_tracking_actual), 5, 'Debe avanzar a Hito 5 (EN_CAMINO_VECINO)');
    assert.strictEqual(p1EnRuta.estado_operativo, 'EN_CAMINO_VECINO');
    assert.strictEqual(p1EnRuta.stock_descontado_deposito, true, 'Debe descontar stock al iniciar ruta desde Hito 3');
    assert.strictEqual(p1EnRuta.cc_debitado, true, 'Debe debitar CC del nodo al iniciar ruta');

    const prEnRuta = (await db.query('SELECT secuencia, estado, estado_logistico FROM public.presupuestos WHERE id = $1', [p1Sync.presupuesto_id_local])).rows[0];
    assert.strictEqual(prEnRuta.secuencia, 'En_Reparto_Nodo');
    assert.strictEqual(prEnRuta.estado_logistico, 'EN_REPARTO_NODO');

    const stockTrasRuta = Number((await db.query('SELECT stock_consolidado FROM public.stock_real_consolidado WHERE articulo_numero = $1', [ofertaTest.sku_nodo])).rows[0].stock_consolidado);
    assert.strictEqual(stockTrasRuta, stockAntes - 1, 'Stock debe descontarse exactamente 1 unidad');

    const ccCan1 = await db.query('SELECT COUNT(*)::int AS cnt FROM public.nodos_movimientos_cta_cte WHERE lote_canasto_id = $1 AND tipo_movimiento = $2', [p1Sync.lote_canasto_id, 'DEBITO_RETIRO_LOTE']);
    assert.strictEqual(ccCan1.rows[0].cnt, 1, 'Debe haber exactamente 1 débito DEBITO_RETIRO_LOTE');

    // Verificar visibilidad en produccion.html (obtenerPedidosPorCliente con filtro Armar_Pedido / confirmados)
    const prodMockRes = crearMockRes();
    await pedidosPorCliente.obtenerPedidosPorCliente({ query: { estado: 'Armar_Pedido' } }, prodMockRes);
    const cliProd = (prodMockRes.body?.data || []).find(c =>
      (c.articulos || []).some(a => Number(a.id_presupuesto_local) === Number(p1Sync.presupuesto_id_local))
    );
    assert(cliProd, 'En_Reparto_Nodo debe aparecer en datos de produccion.html para el acordeón En Reparto de Nodos');
    const artEnRep = cliProd.articulos.find(a => Number(a.id_presupuesto_local) === Number(p1Sync.presupuesto_id_local));
    assert.strictEqual(artEnRep.secuencia, 'En_Reparto_Nodo');

    // Pool logística sigue excluyendo En_Reparto_Nodo
    const poolLogRes2 = await presupuestosModel.obtenerPresupuestosDisponibles(db);
    assert(!poolLogRes2.some(x => Number(x.id) === Number(p1Sync.presupuesto_id_local)), 'En_Reparto_Nodo NO debe aparecer en Pool Logística');

    // 1D) Marcar Entregado -> cierra Hito 6 + Entregado sin re-descontar stock ni CC
    await nodosService.actualizarEstadoEntregaVecinoPorGestor(1, ped1.id, {
      accion: 'ENTREGADO',
      actor: 'Matías Test',
      omitir_whatsapp_automatico: true
    });
    const p1Ent = (await db.query('SELECT hito_tracking_actual, estado_operativo FROM public.nodos_pedidos_vecinos WHERE id = $1', [ped1.id])).rows[0];
    assert.strictEqual(Number(p1Ent.hito_tracking_actual), 6);
    assert.strictEqual(p1Ent.estado_operativo, 'ENTREGADO_VECINO');
    const prEnt = (await db.query('SELECT secuencia, estado, estado_logistico FROM public.presupuestos WHERE id = $1', [p1Sync.presupuesto_id_local])).rows[0];
    assert.strictEqual(prEnt.secuencia, 'Entregado');
    assert.strictEqual(prEnt.estado, 'Entregado');
    assert.strictEqual(prEnt.estado_logistico, 'ENTREGADO');
    const stockTrasEnt = Number((await db.query('SELECT stock_consolidado FROM public.stock_real_consolidado WHERE articulo_numero = $1', [ofertaTest.sku_nodo])).rows[0].stock_consolidado);
    assert.strictEqual(stockTrasEnt, stockAntes - 1, 'Stock NO debe volver a descontarse al entregar');
    console.log('✅ ESCENARIO 1 OK');

    // =======================================================================
    // ESCENARIO 2: Pedido en estado exacto NB-1007 (Hito 3 + en_hoja_ruta = true) -> Alerta + Cierre
    // =======================================================================
    console.log('\n--- ESCENARIO 2: Estado exacto NB-1007 (Hito 3 + en_hoja_ruta=true) -> Alerta portada -> Ya lo entregué ---');
    const vec2 = await crearVecinoAuthTest('Diego Test Alerta', '2219991102');
    const pedidoRes2 = await nodosService.crearPedidoVecinoTienda('paraiso', {
      vecino_nombre: 'Diego Test Alerta',
      vecino_telefono: vec2.telefono_normalizado,
      portal_token: vec2.portal_token,
      modalidad_entrega: 'ENVIO_BARRIAL',
      medio_pago: 'TRANSFERENCIA',
      domicilio_calle: 'Diag 74',
      domicilio_altura: '2540',
      latitud: -35.0011225,
      longitud: -58.0069865,
      gps_origen: 'VECINO_PIN_MAPA',
      usar_saldo_favor: false,
      items: [{ oferta_id: ofertaTest.oferta_id, cantidad: 1 }]
    });
    const ped2 = pedidoRes2.pedido;
    creados.pedidosIds.push(Number(ped2.id));
    if (ped2.vecino_id) creados.vecinosIds.push(Number(ped2.vecino_id));
    if (ped2.lote_canasto_id) creados.canastosIds.push(Number(ped2.lote_canasto_id));

    await nodosService.conciliarPagoPedidoVecino(ped2.id, {
      medio_pago: 'TRANSFERENCIA',
      comprobante_referencia: `LAB-TEST-2-${ped2.id}`,
      origen_disparo: 'TEST_E2E_LAB',
      omitir_whatsapp_automatico: true
    });
    await nodosService.sincronizarNodosConCircuitoOperativoLamda(null, { pedidoId: ped2.id });
    const p2Sync = (await db.query('SELECT * FROM public.nodos_pedidos_vecinos WHERE id = $1', [ped2.id])).rows[0];
    if (p2Sync.presupuesto_id_local) creados.presupuestosIds.push(Number(p2Sync.presupuesto_id_local));
    if (p2Sync.lote_canasto_id && !creados.canastosIds.includes(Number(p2Sync.lote_canasto_id))) {
      creados.canastosIds.push(Number(p2Sync.lote_canasto_id));
    }

    // Llevar a Hito 3 (ARMADO_EN_CANASTO) con en_hoja_ruta = true (estado exacto de NB-1007)
    await db.query(
      `UPDATE public.nodos_pedidos_vecinos
       SET hito_tracking_actual = 3, estado_operativo = 'ARMADO_EN_CANASTO', en_hoja_ruta = true
       WHERE id = $1`,
      [ped2.id]
    );
    const p2Estado = (await db.query('SELECT * FROM public.nodos_pedidos_vecinos WHERE id = $1', [ped2.id])).rows[0];

    // Extraer y validar predicado de portada en nodo-panel-gestor.html
    const gestorHtml = await cargarContextoBrowserSimulado(path.join(__dirname, '..', 'src', 'produccion', 'pages', 'nodo-panel-gestor.html'));
    const gestorScriptMatch = [...gestorHtml.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].pop();
    const fnPendMatch = gestorScriptMatch[1].match(/function obtenerPedidosTransitoPendientesDefinirGestor\(\)[\s\S]*?\n    \}/);
    const fnHoyMatch = gestorScriptMatch[1].match(/function obtenerFechaIsoArgentinaHoyGestor\(\)[\s\S]*?\n    \}/);
    assert(fnPendMatch && fnHoyMatch, 'Funciones de alerta portada deben existir en nodo-panel-gestor.html');

    const gAlertBox = {
      esPerfilEcommerceGestor: () => false,
      GSTATE: { pedidos: [p2Estado] }
    };
    vm.createContext(gAlertBox);
    vm.runInContext(`${fnHoyMatch[0]}\n${fnPendMatch[0]}`, gAlertBox);
    const alertasDisp = gAlertBox.obtenerPedidosTransitoPendientesDefinirGestor();
    assert.strictEqual(alertasDisp.length, 1, 'Estado exacto Hito 3 + en_hoja_ruta=true debe disparar la alerta en portada');
    assert.strictEqual(Number(alertasDisp[0].id), Number(ped2.id));

    // Simular toque en "✅ Ya lo entregué" -> consolida retiro 1 vez + cierra Hito 6 + Entregado
    await nodosService.actualizarEstadoEntregaVecinoPorGestor(1, ped2.id, {
      accion: 'ENTREGADO',
      actor: 'Matías Test',
      omitir_whatsapp_automatico: true
    });
    const p2Cerr = (await db.query(
      `SELECT npv.hito_tracking_actual, npv.estado_operativo, npv.stock_descontado_deposito,
              COALESCE(nle.debito_cta_cte_registrado, npv.debito_cta_cte_registrado, false) AS cc_debitado
       FROM public.nodos_pedidos_vecinos npv
       LEFT JOIN public.nodos_lotes_estacion nle ON nle.id = npv.lote_canasto_id
       WHERE npv.id = $1`,
      [ped2.id]
    )).rows[0];
    assert.strictEqual(Number(p2Cerr.hito_tracking_actual), 6);
    assert.strictEqual(p2Cerr.estado_operativo, 'ENTREGADO_VECINO');
    assert.strictEqual(p2Cerr.stock_descontado_deposito, true, 'Debe consolidar descuento de stock');
    assert.strictEqual(p2Cerr.cc_debitado, true, 'Debe consolidar débito de CC');
    if (p2Sync.presupuesto_id_local) {
      const pr2 = (await db.query('SELECT secuencia, estado_logistico FROM public.presupuestos WHERE id = $1', [p2Sync.presupuesto_id_local])).rows[0];
      assert.strictEqual(pr2.secuencia, 'Entregado');
      assert.strictEqual(pr2.estado_logistico, 'ENTREGADO');
    }
    console.log('✅ ESCENARIO 2 OK');

    // =======================================================================
    // ESCENARIO 3: Blindaje GPS (Checkout, Detector Pin Sospechoso, Script NB-1007)
    // =======================================================================
    console.log('\n--- ESCENARIO 3: Blindaje GPS Checkout, Detector Pin Sospechoso y Dry-Run NB-1007 ---');
    const vecinoHtml = await cargarContextoBrowserSimulado(path.join(__dirname, '..', 'src', 'produccion', 'pages', 'nodo-tienda-vecino.html'));
    const mCentrar = vecinoHtml.match(/function centrarMapaEnZonaBarrialCheckout\(\)[\s\S]*?\n    \}/);
    assert(mCentrar, 'centrarMapaEnZonaBarrialCheckout debe existir');
    assert(!mCentrar[0].includes('fijarPinCheckoutVecinoDesdeMapa'), 'centrarMapaEnZonaBarrialCheckout NO debe fijar pin automático');
    assert(vecinoHtml.includes('esPasoCoherenciaBarrial'), 'avanzarPasoCheckoutWizard debe extender validación >800m a ENVIO_BARRIAL');

    const mDistG = gestorScriptMatch[1].match(/function _distanciaMetrosGestor\([\s\S]*?\n    \}/);
    const mResG = gestorScriptMatch[1].match(/function _resolverCoordsEfectivasPedidoGestor\([\s\S]*?\n    \}/);
    const mCentG = gestorScriptMatch[1].match(/function obtenerCentroideZonaBaseNodoGestor\([\s\S]*?\n    \}/);
    const mQueryG = gestorScriptMatch[1].match(/function construirQueryDireccionLimpiaGestor\([\s\S]*?\n    \}/);
    const mSospG = gestorScriptMatch[1].match(/function evaluarSospechaPinPedidoGestor\([\s\S]*?\n    \}/);
    assert(mDistG && mResG && mCentG && mQueryG && mSospG, 'Funciones detector pin sospechoso deben existir en nodo-panel-gestor.html');

    const dashParaiso = await db.query('SELECT latitud, longitud, direccion_retiro, barrio_zona, config_envio_barrial FROM public.nodos_maestro WHERE id = 1');
    const nPara = dashParaiso.rows[0];
    const gpsBox = { GSTATE: { nodo: nPara } };
    vm.createContext(gpsBox);
    vm.runInContext(`${mDistG[0]}\n${mResG[0]}\n${mCentG[0]}\n${mQueryG[0]}\n${mSospG[0]}`, gpsBox);

    const sosCentroid = gpsBox.evaluarSospechaPinPedidoGestor({
      direccion_entrega: 'Diag 74 2540',
      latitud: -35.0011225,
      longitud: -58.0069865,
      gps_origen: 'VECINO_PIN_MAPA'
    });
    assert.strictEqual(sosCentroid.sospechoso, true, 'Pin centroide + Diag 74 2540 debe marcarse sospechoso');
    const qClean = gpsBox.construirQueryDireccionLimpiaGestor({ direccion_entrega: 'Diag 74 2540' });
    assert(!/para[ií]so/i.test(qClean) && /la plata/i.test(qClean), `Query limpia no debe concatenar Barrio Paraíso a casco urbano (obtenido: ${qClean})`);

    const sosVerif = gpsBox.evaluarSospechaPinPedidoGestor({
      direccion_entrega: 'Diag 74 2540',
      latitud: -34.9347362,
      longitud: -57.9536103,
      gps_origen: 'GESTOR_MAPA'
    });
    assert.strictEqual(sosVerif.sospechoso, false, 'Pin verificado por GESTOR_MAPA no debe marcarse sospechoso');

    const dryRes = await sanearNb1007.run();
    assert.strictEqual(dryRes.ok, true, 'Script saneamiento NB-1007 --dry-run debe completar ok=true');
    console.log('✅ ESCENARIO 3 OK');

    // =======================================================================
    // ESCENARIO 4: Fuera de Zona con Pago Bloqueado -> Aprobación Gestor -> Transferencia
    // =======================================================================
    console.log('\n--- ESCENARIO 4: Fuera de Zona a Coordinar (Pago bloqueado -> Aprobar -> Pago habilitado) ---');
    const vec4 = await crearVecinoAuthTest('Vecino Fuera Zona Lab', '2219991103');
    const pedidoRes4 = await nodosService.crearPedidoVecinoTienda('paraiso', {
      vecino_nombre: 'Vecino Fuera Zona Lab',
      vecino_telefono: vec4.telefono_normalizado,
      portal_token: vec4.portal_token,
      modalidad_entrega: 'ENVIO_BARRIAL',
      medio_pago: 'TRANSFERENCIA',
      domicilio_calle: 'Diagonal 74',
      domicilio_altura: '2540',
      latitud: -34.9347362,
      longitud: -57.9536103,
      gps_origen: 'GEOCODER_CONFIRMADO_VECINO',
      usar_saldo_favor: true,
      items: [{ oferta_id: ofertaTest.oferta_id, cantidad: 1 }]
    });
    const ped4 = pedidoRes4.pedido;
    creados.pedidosIds.push(Number(ped4.id));
    if (ped4.vecino_id) creados.vecinosIds.push(Number(ped4.vecino_id));

    assert.strictEqual(ped4.estado_operativo, 'PENDIENTE_APROBACION_ENVIO');
    assert.strictEqual(ped4.estado_pago, 'PENDIENTE_APROBACION_ENVIO');
    assert.strictEqual(ped4.reserva_stock_estado, 'NINGUNA');
    assert.strictEqual(ped4.lote_canasto_id, null, 'No debe asignar canasto hasta aprobar');
    assert.strictEqual(ped4.presupuesto_id_local, null, 'No debe crear presupuesto espejo hasta aprobar');
    assert.strictEqual(pedidoRes4.pago_bloqueado_por_envio, true);
    assert.strictEqual(pedidoRes4.nodo_pago_info.alias, '', 'NO debe exponer alias bancario mientras espera aprobación');

    const ccPend4 = await db.query('SELECT COUNT(*)::int AS cnt FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id = $1', [ped4.id]);
    assert.strictEqual(ccPend4.rows[0].cnt, 0, 'No debe impactar CC del vecino antes de aprobar envío');

    const segBloq4 = await nodosService.obtenerSeguimientoPublicoPedidoVecino('paraiso', ped4.tracking_token);
    assert.strictEqual(segBloq4.pedido.pago_bloqueado_por_envio, true);
    assert.strictEqual(segBloq4.nodo.alias_bancario_display, '', 'Seguimiento público NO debe exponer alias bancario antes de aprobar');

    let avisoRechazado = false;
    try {
      await pagosBancariosService.registrarAvisoPagoComprador('paraiso', ped4.tracking_token, { monto_informado: ped4.total_vecino });
    } catch (errAviso) {
      avisoRechazado = errAviso.statusCode === 400;
    }
    assert.strictEqual(avisoRechazado, true, 'registrarAvisoPagoComprador debe rechazar avisos mientras esté PENDIENTE_APROBACION_ENVIO');

    const estPagoBloq = await pagosBancariosService.obtenerEstadoPagoPublicoPedido('paraiso', ped4.tracking_token);
    assert.strictEqual(estPagoBloq.pago_bloqueado_por_envio, true);
    assert.strictEqual(estPagoBloq.cuenta_bancaria, null);

    // Gestor aprueba el envío acordando $1500
    const resApr = await nodosService.resolverAprobacionEnvioFueraZonaGestor(1, ped4.id, {
      accion: 'APROBAR',
      cargo_envio_acordado: 1500,
      actor: 'Matías Test'
    });
    assert.strictEqual(resApr.ok, true);
    assert.strictEqual(resApr.pedido.estado_operativo, 'CONFIRMADO_VECINO');
    assert.strictEqual(resApr.pedido.estado_pago, 'PENDIENTE_TRANSFERENCIA');
    assert.strictEqual(Number(resApr.pedido.cargo_envio_barrial), 1500);
    assert.strictEqual(Number(resApr.pedido.total_vecino), Number(ped4.subtotal_productos_vecino) + 1500);
    if (resApr.pedido.lote_canasto_id) creados.canastosIds.push(Number(resApr.pedido.lote_canasto_id));
    if (resApr.pedido.presupuesto_id_local) creados.presupuestosIds.push(Number(resApr.pedido.presupuesto_id_local));

    const ccApr4 = await db.query('SELECT COUNT(*)::int AS cnt FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id = $1 AND tipo_movimiento = $2', [ped4.id, 'DEBITO_PEDIDO']);
    assert.strictEqual(ccApr4.rows[0].cnt, 1, 'Al aprobar debe registrar DEBITO_PEDIDO 1 sola vez');

    const estPagoHab = await pagosBancariosService.obtenerEstadoPagoPublicoPedido('paraiso', ped4.tracking_token);
    assert.strictEqual(estPagoHab.pago_bloqueado_por_envio, false);
    assert(estPagoHab.cuenta_bancaria && estPagoHab.cuenta_bancaria.alias, 'Tras aprobar envío debe habilitar datos bancarios');
    console.log('✅ ESCENARIO 4 OK');

    // =======================================================================
    // ESCENARIO 5: Verificar PDF Instructivo en Escritorio
    // =======================================================================
    console.log('\n--- ESCENARIO 5: PDF Instructivo en Escritorio de Martín ---');
    const pdfPath = 'C:\\Users\\Martin\\Desktop\\Instructivo_Matias_Nodos_Retiro_y_Reparto_LAMDA.pdf';
    assert(fs.existsSync(pdfPath), `Debe existir ${pdfPath}`);
    const pdfBuf = fs.readFileSync(pdfPath);
    assert(pdfBuf.length > 5000, 'PDF debe tener contenido real');
    const pageMatches = pdfBuf.toString('latin1').match(/\/Type\s*\/Page\b/g) || [];
    assert(pageMatches.length >= 1 && pageMatches.length <= 2, `PDF debe tener 1-2 páginas (tiene ${pageMatches.length})`);
    console.log(`✅ ESCENARIO 5 OK (${pdfPath}, ${pdfBuf.length} bytes, ${pageMatches.length} página/s)`);

    console.log('\n🎉 TODOS LOS 5 ESCENARIOS E2E PASARON 100% EN LABORATORIO.\n');
  } finally {
    // Cleanup completo en etiquetas_pruebas para no dejar basura operativa
    console.log('🧹 Limpiando registros temporales E2E en etiquetas_pruebas...');
    try {
      for (const pid of creados.pedidosIds) {
        const prChk = await db.query('SELECT presupuesto_id_local, lote_canasto_id FROM public.nodos_pedidos_vecinos WHERE id = $1', [pid]).catch(() => ({ rows: [] }));
        if (prChk.rows[0]?.presupuesto_id_local && !creados.presupuestosIds.includes(Number(prChk.rows[0].presupuesto_id_local))) {
          creados.presupuestosIds.push(Number(prChk.rows[0].presupuesto_id_local));
        }
        if (prChk.rows[0]?.lote_canasto_id && !creados.canastosIds.includes(Number(prChk.rows[0].lote_canasto_id))) {
          creados.canastosIds.push(Number(prChk.rows[0].lote_canasto_id));
        }
      }

      if (creados.pedidosIds.length > 0) {
        const pedCodesRes = await db.query('SELECT id, codigo_pedido, lote_canasto_id FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])', [creados.pedidosIds]).catch(() => ({ rows: [] }));
        const codsPedidosTest = pedCodesRes.rows.map(r => r.codigo_pedido).filter(Boolean);
        if (codsPedidosTest.length > 0) {
          const movsDel = await db.query(
            'DELETE FROM public.stock_ventas_movimientos WHERE UPPER(BTRIM(referencia_pedido_codigo)) = ANY($1::text[]) RETURNING articulo_numero, cantidad',
            [codsPedidosTest.map(c => String(c).trim().toUpperCase())]
          ).catch(() => ({ rows: [] }));
          for (const mv of movsDel.rows) {
            await db.query(
              `UPDATE public.stock_real_consolidado
               SET stock_movimientos = COALESCE(stock_movimientos, 0) + $1,
                   stock_consolidado = COALESCE(stock_lomasoft, 0) + (COALESCE(stock_movimientos, 0) + $1) + COALESCE(stock_ajustes, 0)
               WHERE articulo_numero = $2`,
              [Number(mv.cantidad || 0), mv.articulo_numero]
            ).catch(() => {});
          }
        }
        await db.query('DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = ANY($1::int[])', [creados.pedidosIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id = ANY($1::int[])', [creados.pedidosIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_movimientos_cta_cte WHERE pedido_vecino_id = ANY($1::int[])', [creados.pedidosIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pedidos_items WHERE pedido_id = ANY($1::int[])', [creados.pedidosIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pagos_avisos WHERE pedido_id = ANY($1::int[])', [creados.pedidosIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = ANY($1::int[])', [creados.pedidosIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_visitantes_sesiones WHERE pedido_id = ANY($1::int[])', [creados.pedidosIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])', [creados.pedidosIds]).catch(() => {});
      }

      if (creados.presupuestosIds.length > 0) {
        const extRes = await db.query('SELECT id, id_presupuesto_ext FROM public.presupuestos WHERE id = ANY($1::int[])', [creados.presupuestosIds]).catch(() => ({ rows: [] }));
        const extCodigos = extRes.rows.map(r => r.id_presupuesto_ext).filter(Boolean);
        await db.query('DELETE FROM public.entregas_eventos WHERE id_presupuesto = ANY($1::int[])', [creados.presupuestosIds]).catch(() => {});
        await db.query('DELETE FROM public.presupuestos_snapshots WHERE id_presupuesto = ANY($1::int[])', [creados.presupuestosIds]).catch(() => {});
        await db.query('DELETE FROM public.presupuestos_detalles WHERE id_presupuesto_local = ANY($1::int[])', [creados.presupuestosIds]).catch(() => {});
        if (extCodigos.length > 0) {
          await db.query('DELETE FROM public.presupuestos_detalles WHERE id_presupuesto = ANY($1::text[])', [extCodigos]).catch(() => {});
          await db.query('DELETE FROM public.stock_ventas_movimientos WHERE id_presupuesto = ANY($1::text[])', [extCodigos]).catch(() => {});
          await db.query('DELETE FROM public.stock_movimientos WHERE origen = ANY($1::text[]) OR observaciones LIKE ANY($2::text[])', [extCodigos, extCodigos.map(c => `%${c}%`)]).catch(() => {});
        }
        await db.query('DELETE FROM public.zebra_print_queue WHERE presupuesto_id = ANY($1::int[])', [creados.presupuestosIds]).catch(() => {});
        await db.query('DELETE FROM public.presupuestos WHERE id = ANY($1::int[])', [creados.presupuestosIds]).catch(() => {});
      }

      if (creados.canastosIds.length > 0) {
        for (const cid of creados.canastosIds) {
          const cntC = await db.query('SELECT COUNT(*)::int AS c FROM public.nodos_pedidos_vecinos WHERE lote_canasto_id = $1', [cid]).catch(() => ({ rows: [{ c: 1 }] }));
          if (cntC.rows[0].c === 0) {
            const fcMovs = await db.query(
              `DELETE FROM public.factura_cuenta_corriente_movimientos
               WHERE tipo_comprobante = 'CANASTO_NODO'
                 AND COALESCE(metadatos->>'canasto_id', '') = $1
               RETURNING cuenta_corriente_id, monto`,
              [String(cid)]
            ).catch(() => ({ rows: [] }));
            for (const fm of fcMovs.rows) {
              await db.query(
                'UPDATE public.factura_cuentas_corrientes SET saldo_actual = COALESCE(saldo_actual, 0) - $1 WHERE id = $2',
                [Number(fm.monto || 0), fm.cuenta_corriente_id]
              ).catch(() => {});
            }
            await db.query('DELETE FROM public.nodos_movimientos_cta_cte WHERE lote_canasto_id = $1', [cid]).catch(() => {});
            await db.query('DELETE FROM public.nodos_lotes_estacion WHERE id = $1', [cid]).catch(() => {});
          }
        }
      }

      if (creados.vecinosIds.length > 0) {
        for (const vid of creados.vecinosIds) {
          const cntV = await db.query('SELECT COUNT(*)::int AS c FROM public.nodos_pedidos_vecinos WHERE vecino_id = $1', [vid]).catch(() => ({ rows: [{ c: 1 }] }));
          if (cntV.rows[0].c === 0) {
            await db.query('DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id = $1', [vid]).catch(() => {});
            await db.query('DELETE FROM public.nodos_visitantes_sesiones WHERE vecino_id = $1', [vid]).catch(() => {});
            await db.query('DELETE FROM public.nodos_vecinos WHERE id = $1', [vid]).catch(() => {});
          }
        }
      }
      console.log('🧹 Cleanup E2E finalizado.');
    } catch (cleanErr) {
      console.warn('⚠️ Aviso durante cleanup E2E:', cleanErr.message);
    }
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ FALLO E2E:', err);
    process.exit(1);
  });
