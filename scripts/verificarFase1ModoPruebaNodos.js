'use strict';

require('dotenv').config();

const assert = require('assert');
const db = require('../src/produccion/config/database');
const { asegurarEsquemaEtapa12Nodos } = require('../src/produccion/migrations/asegurarEsquemaEtapa12Nodos');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const pagosBancariosService = require('../src/produccion/services/nodosPagosBancariosService');
const recibosMarcaBlancaService = require('../src/produccion/services/nodosRecibosMarcaBlancaService');
const paqueteriaService = require('../src/produccion/services/paqueteriaFulfillmentService');
const combosCompuestosService = require('../src/produccion/services/combosCompuestosService');
const nodosAnaliticaService = require('../src/produccion/services/nodosAnaliticaService');
const nodosGobernanzaService = require('../src/produccion/services/nodosGobernanzaEscalableService');
const reservasStockSqlHelper = require('../src/produccion/utils/reservasStockSqlHelper');
const nodosLocalesHelper = require('../src/logistica/services/nodosLocalesHelper');
const {
    CANALES_COMUNICACION_NODOS,
    debeInterceptarComunicacionSandbox
} = require('../src/produccion/utils/nodosSandboxPolicy');

async function capturarBaseline(nodoId, sku, catId) {
    const [
        presRes, svmRes, imRes, fccmRes, cbRes, maxNbRes, stockMapa,
        stockRealSkuRes, stockRealGlobalRes, ofertasNodoRes, catalogoRes,
        nodoRes, catRes
    ] = await Promise.all([
        db.query('SELECT COUNT(*)::int AS cnt FROM public.presupuestos'),
        db.query('SELECT COUNT(*)::int AS cnt FROM public.stock_ventas_movimientos'),
        db.query('SELECT COUNT(*)::int AS cnt FROM public.ingredientes_movimientos'),
        db.query('SELECT COUNT(*)::int AS cnt FROM public.factura_cuenta_corriente_movimientos'),
        db.query('SELECT COUNT(*)::int AS cnt FROM public.nodos_pedidos_cobros_banco'),
        db.query(`
            SELECT COALESCE(MAX(CASE WHEN codigo_pedido ~ '^NB-[0-9]+$' THEN CAST(SUBSTRING(codigo_pedido FROM 4) AS INTEGER) ELSE 1000 END), 1000)::int AS max_nb
            FROM public.nodos_pedidos_vecinos
            WHERE COALESCE(es_simulacion, false) = false
        `),
        reservasStockSqlHelper.obtenerMapaStockDisponibleNetoPorSku(db, [sku]),
        db.query('SELECT COALESCE(stock_consolidado, 0)::numeric(14,4) AS stock_consolidado FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1)) LIMIT 1', [sku]),
        db.query('SELECT COUNT(*)::int AS cnt, COALESCE(SUM(COALESCE(stock_consolidado, 0)), 0)::numeric(18,4) AS sum_stock FROM public.stock_real_consolidado'),
        db.query('SELECT COUNT(*)::int AS cnt FROM public.nodos_ofertas_gestor WHERE nodo_id = $1::int', [nodoId]),
        db.query('SELECT COUNT(*)::int AS cnt FROM public.nodos_articulos_catalogo'),
        db.query('SELECT id, slug, COALESCE(modo_prueba, false) AS modo_prueba FROM public.nodos_maestro WHERE id = $1::int', [nodoId]),
        db.query('SELECT id, disponibilidad_stock_modo FROM public.nodos_articulos_catalogo WHERE id = $1::int', [catId])
    ]);

    const skuInfo = stockMapa.get(String(sku).toUpperCase()) || {};
    return {
        presupuestos: presRes.rows[0].cnt,
        stock_ventas_movimientos: svmRes.rows[0].cnt,
        ingredientes_movimientos: imRes.rows[0].cnt,
        factura_cuenta_corriente_movimientos: fccmRes.rows[0].cnt,
        nodos_pedidos_cobros_banco: cbRes.rows[0].cnt,
        max_nb: maxNbRes.rows[0].max_nb,
        sku_reservado: Number(skuInfo.stock_reservado || 0),
        stock_consolidado_sku: Number(stockRealSkuRes.rows[0]?.stock_consolidado || 0),
        stock_real_rows: stockRealGlobalRes.rows[0].cnt,
        stock_real_sum: Number(stockRealGlobalRes.rows[0].sum_stock || 0),
        ofertas_nodo_cnt: ofertasNodoRes.rows[0].cnt,
        catalogo_cnt: catalogoRes.rows[0].cnt,
        nodo_modo_prueba_orig: Boolean(nodoRes.rows[0]?.modo_prueba),
        cat_disp_modo_orig: catRes.rows[0]?.disponibilidad_stock_modo || 'AUTO'
    };
}

async function run() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    if (dbName !== 'etiquetas_pruebas') {
        throw new Error(`Abortado: la verificación debe correr EXCLUSIVAMENTE sobre etiquetas_pruebas (actual: ${dbName}).`);
    }

    await asegurarEsquemaEtapa12Nodos(null, { log: false });

    const NODO_ID = 1;
    const NODO_SLUG = 'paraiso';
    const OFERTA_ID = 2; // MFSPx500
    const CAT_ID = 2;
    const SKU = 'MFSPx500';
    const TEL_NO_VERIF = '2219991101';
    const TEL_VERIF = '2219991102';
    let vecinoVerifIdTemp = null;
    let propRealFraccId = null;
    let pedidoSimId = null;

    const base = await capturarBaseline(NODO_ID, SKU, CAT_ID);
    console.log('📊 Baseline capturado:', JSON.stringify(base));

    try {
        // Limpieza preventiva por si quedara algún fixture viejo con estos teléfonos de test
        await db.query(
            'DELETE FROM public.nodos_auth_otp WHERE nodo_id = $1::int AND telefono_normalizado = ANY($2::text[])',
            [NODO_ID, [TEL_NO_VERIF, TEL_VERIF]]
        );
        await db.query(
            'DELETE FROM public.nodos_vecinos WHERE nodo_id = $1::int AND telefono_normalizado = ANY($2::text[])',
            [NODO_ID, [TEL_NO_VERIF, TEL_VERIF]]
        );

        // 1. Forzar sin stock momentáneo en artículo de prueba y activar MODO_PRUEBA
        await db.query(
            `UPDATE public.nodos_articulos_catalogo SET disponibilidad_stock_modo = 'FORZAR_CONSULTAR' WHERE id = $1::int`,
            [CAT_ID]
        );
        const actRes = await nodosService.cambiarModoPruebaNodo(NODO_ID, {
            activar: true,
            actor: 'Verifier Fase 1'
        });
        assert.strictEqual(actRes.ok, true);
        assert.strictEqual(actRes.modo_prueba, true);
        console.log('✅ 1. MODO_PRUEBA activado correctamente.');

        // 2. Verificar liberación de catálogo sin stock real en obtenerDatosPortalNodo
        const portal = await nodosService.obtenerDatosPortalNodo(NODO_SLUG);
        assert.strictEqual(portal.nodo.modo_prueba, true, 'portal.nodo.modo_prueba debe ser true');
        const ofertaSinStock = (portal.ofertas_publicadas || []).find(o => Number(o.oferta_id || o.id) === OFERTA_ID);
        assert.ok(ofertaSinStock, 'La oferta de prueba debe existir en el portal');
        assert.strictEqual(ofertaSinStock.requiere_consultar, false, 'En MODO_PRUEBA requiere_consultar debe ser false');
        assert.strictEqual(ofertaSinStock.requiere_consultar_real, true, 'requiere_consultar_real debe seguir indicando true');
        assert.strictEqual(ofertaSinStock.sin_stock_real_modo_prueba, true, 'sin_stock_real_modo_prueba debe ser true');
        console.log('✅ 2. Catálogo en MODO_PRUEBA libera compra sin stock real.');

        // 3. Crear pedido simulado comprando artículo sin stock real (vía fallback WA offline para conservar teléfono no verificado y validar purga en paso 9)
        const creado = await nodosService.crearPedidoVecinoTienda(NODO_SLUG, {
            vecino_nombre: 'Test Sandbox Vecino',
            vecino_telefono: TEL_NO_VERIF,
            modalidad_entrega: 'ENVIO_BARRIAL',
            domicilio_calle: 'Calle 50',
            domicilio_altura: '750',
            domicilio_entrecalles: 'e/ 9 y 10',
            medio_pago: 'TRANSFERENCIA',
            items: [{ oferta_id: OFERTA_ID, cantidad: 2 }],
            _otp_test_opts: { simularWaOfflineSegundos: 120 }
        });
        const ped = creado.pedido;
        pedidoSimId = Number(ped.id);
        assert.ok(String(ped.codigo_pedido).startsWith('SIM-NB-'), `Se esperaba SIM-NB-*, recibido ${ped.codigo_pedido}`);
        assert.strictEqual(ped.es_simulacion, true);
        assert.strictEqual(ped.sin_stock_real_modo_prueba, true);

        const pedDbRes = await db.query('SELECT * FROM public.nodos_pedidos_vecinos WHERE id = $1::int', [pedidoSimId]);
        const pedDb = pedDbRes.rows[0];
        assert.strictEqual(pedDb.es_simulacion, true);
        assert.strictEqual(pedDb.reserva_stock_estado, 'SIMULADA');
        assert.strictEqual(pedDb.presupuesto_id_local, null);

        // Verificar 0 reserva real y 0 presupuesto generado
        await nodosService.sincronizarNodosConCircuitoOperativoLamda(null, { pedidoId: pedidoSimId });
        const postCrearPres = await db.query('SELECT COUNT(*)::int AS cnt FROM public.presupuestos');
        assert.strictEqual(postCrearPres.rows[0].cnt, base.presupuestos, 'No deben crearse filas en public.presupuestos');
        const stockPostPedido = await reservasStockSqlHelper.obtenerMapaStockDisponibleNetoPorSku(db, [SKU]);
        assert.strictEqual(Number(stockPostPedido.get(SKU)?.stock_reservado || 0), base.sku_reservado, 'La reserva real no debe cambiar');
        const maxNbPost = await db.query(`
            SELECT COALESCE(MAX(CASE WHEN codigo_pedido ~ '^NB-[0-9]+$' THEN CAST(SUBSTRING(codigo_pedido FROM 4) AS INTEGER) ELSE 1000 END), 1000)::int AS max_nb
            FROM public.nodos_pedidos_vecinos
            WHERE COALESCE(es_simulacion, false) = false
        `);
        assert.strictEqual(maxNbPost.rows[0].max_nb, base.max_nb, 'La serie real NB-XXXX no debe alterarse');
        console.log(`✅ 3. Pedido simulado ${ped.codigo_pedido} creado con 0% impacto en reservas, presupuestos ni serie NB-XXXX.`);

        // 4. Cortafuego Bancario y Contable
        const tabGal = await pagosBancariosService.obtenerTableroConciliadorGaliciaNodos({ nodo_id: NODO_ID });
        const enTableroGal = (tabGal.pedidos_abiertos || []).some(p => Number(p.id) === pedidoSimId);
        assert.strictEqual(enTableroGal, false, 'El pedido simulado no debe aparecer en el Conciliador Banco Galicia real');

        const bancoMov = await db.query('SELECT id FROM public.fin_movimientos_bancarios ORDER BY id DESC LIMIT 1');
        if (bancoMov.rows[0]?.id) {
            let rechazoMovReal = false;
            try {
                await nodosService.conciliarPagoPedidoVecino(pedidoSimId, { movimiento_bancario_id: bancoMov.rows[0].id });
            } catch (e) {
                rechazoMovReal = /Sandbox/i.test(e.message);
            }
            assert.strictEqual(rechazoMovReal, true, 'Debe rechazar vincular movimiento_bancario_id real a pedido simulado');
        }

        await nodosService.conciliarPagoPedidoVecino(pedidoSimId, { comprobante_referencia: 'SIM-TRF-001' });
        const pedPagoRes = await db.query('SELECT * FROM public.nodos_pedidos_vecinos WHERE id = $1::int', [pedidoSimId]);
        assert.strictEqual(pedPagoRes.rows[0].impactado_cta_cte_pago, true);
        assert.strictEqual(pedPagoRes.rows[0].movimiento_pago_cc_id, null);
        assert.strictEqual(pedPagoRes.rows[0].reserva_stock_estado, 'SIMULADA');
        const cbPost = await db.query('SELECT COUNT(*)::int AS cnt FROM public.nodos_pedidos_cobros_banco');
        assert.strictEqual(cbPost.rows[0].cnt, base.nodos_pedidos_cobros_banco, '0 filas nuevas en nodos_pedidos_cobros_banco');
        console.log('✅ 4. Cortafuego bancario/contable verificado.');

        // 5. Armado bolsa, Retiro de canasto SIM-CAN-*, Stock, Pool :3005, Cierre Liquidación SIM-LIQ-*
        await nodosService.armarBolsaPedidoVecino(pedidoSimId, { operario: 'Test E2E' });
        const pedArmRes = await db.query('SELECT lote_canasto_id FROM public.nodos_pedidos_vecinos WHERE id = $1::int', [pedidoSimId]);
        const canastoSimId = Number(pedArmRes.rows[0].lote_canasto_id);
        assert.ok(canastoSimId > 0, 'Debe vincularse a un canasto simulado');
        const canRes = await db.query('SELECT * FROM public.nodos_lotes_estacion WHERE id = $1::int', [canastoSimId]);
        assert.strictEqual(canRes.rows[0].es_simulacion, true);
        assert.ok(String(canRes.rows[0].codigo_canasto).startsWith('SIM-CAN-'), `Canasto esperado SIM-CAN-*, recibido ${canRes.rows[0].codigo_canasto}`);

        await nodosService.confirmarRetiroCanastoPorGestor(canastoSimId, { retirado_por: 'Gestor E2E' });
        const pedPostRetRes = await db.query('SELECT stock_descontado_deposito, movimiento_cc_id FROM public.nodos_pedidos_vecinos WHERE id = $1::int', [pedidoSimId]);
        assert.strictEqual(pedPostRetRes.rows[0].stock_descontado_deposito, false, 'stock_descontado_deposito debe permanecer false');
        assert.strictEqual(pedPostRetRes.rows[0].movimiento_cc_id, null);

        // Intercepción Zebra & WhatsApp + excepción AUTH_OTP
        const zebraRes = await nodosService.imprimirTodoElCanastoEnZebra(canastoSimId);
        assert.strictEqual(zebraRes.despacho_zebra.simulated_sandbox, true);
        const waReciboRes = await recibosMarcaBlancaService.despacharReciboMarcaBlancaWhatsApp(pedidoSimId);
        assert.strictEqual(waReciboRes.ok, true);
        assert.strictEqual(waReciboRes.simulated_sandbox, true);
        assert.strictEqual(
            debeInterceptarComunicacionSandbox({ esSimulacion: true, modoPruebaNodo: true, canal: CANALES_COMUNICACION_NODOS.AUTH_OTP }),
            false,
            'Canal AUTH_OTP nunca debe ser interceptado por sandbox'
        );

        await nodosService.cerrarLiquidacionCanasto(canastoSimId, { responsable: 'Admin E2E' });
        const liqSimRes = await db.query('SELECT * FROM public.nodos_liquidaciones_lote WHERE nodo_id = $1::int AND es_simulacion = true', [NODO_ID]);
        assert.ok(liqSimRes.rowCount >= 1);
        assert.ok(String(liqSimRes.rows[0].codigo_liquidacion).startsWith('SIM-LIQ-'));
        assert.strictEqual(liqSimRes.rows[0].movimiento_cc_id, null);
        assert.strictEqual(liqSimRes.rows[0].movimiento_cc_madre_id, null);

        // Pool :3005 sin pedidos simulados
        const poolDisp = await nodosLocalesHelper.obtenerNodosLocalesDisponibles(db);
        assert.strictEqual(poolDisp.some(p => Number(p.id) === pedidoSimId), false, 'Pool logística :3005 no debe ver pedidos simulados');
        console.log('✅ 5. Canasto SIM-CAN-*, Zebra, WhatsApp recibo, Liquidación SIM-LIQ-* y Pool :3005 verificados.');

        // 6. Paquetería: bloqueo API paga en Zipnova, Paqar y Andreani
        for (const prov of ['ZIPNOVA', 'PAQAR_DIRECTO', 'ANDREANI_DIRECTO']) {
            const rImp = await paqueteriaService.imponerEnvio(prov, {
                es_simulacion: true,
                pedido_id: pedidoSimId,
                codigo_pedido: ped.codigo_pedido,
                costo_envio_cotizado_api: 4200
            });
            assert.strictEqual(rImp.ok, true);
            assert.strictEqual(rImp.simulated_sandbox, true, `Proveedor ${prov} debe devolver simulated_sandbox: true`);
        }
        const csvPre = await nodosService.exportarCsvPreimposicionFulfillment({ nodo_id: NODO_ID });
        const csvTexto = typeof csvPre === 'string' ? csvPre : JSON.stringify(csvPre || '');
        assert.strictEqual(csvTexto.includes(String(ped.codigo_pedido)), false, 'exportarCsvPreimposicionFulfillment no debe incluir pedidos simulados');
        console.log('✅ 6. Cortafuego Paquetería (Zipnova / Paqar / Andreani / CSV) verificado.');

        // 7. Propuestas creadas en MODO_PRUEBA son REALES (PROP-NB-*, es_simulacion = false)
        // mientras que filas simuladas históricas (es_simulacion = true) siguen bloqueadas de mutar el Catálogo Maestro real.
        const propReal = await nodosService.crearPropuestaFraccion({
            nodo_solicitante_id: NODO_ID,
            ingrediente_sugerido_id: 150,
            kilos_sugeridos: 0.777,
            comentario_gestor: 'Prueba Real en Modo Prueba E2E'
        });
        propRealFraccId = Number(propReal.id);
        assert.strictEqual(propReal.es_simulacion, false, 'Propuesta en MODO_PRUEBA debe nacer con es_simulacion = false');
        assert.ok(String(propReal.codigo_propuesta).startsWith('PROP-NB-'), 'Debe usar numeración real PROP-NB-');

        // Simular fila histórica es_simulacion = true para verificar que el cortafuego legacy permanece blindado
        const propLegacySimRes = await db.query(
            `INSERT INTO public.nodos_propuestas_fracciones (
                codigo_propuesta, nodo_solicitante_id, nombre_sugerido, flujo_sugerido,
                ingrediente_sugerido_id, kilos_sugeridos, estado, es_simulacion
             ) VALUES ('SIM-PROP-LEG-999', $1::int, 'Legacy Sandbox Test', 2, 150, 0.778, 'PENDIENTE_COTIZACION', true)
             RETURNING id`,
            [NODO_ID]
        );
        let rechazoPropReal = false;
        try {
            await nodosService.cotizarYAprobarArticuloNodo({ propuesta_id: propLegacySimRes.rows[0].id, sku_nodo: SKU });
        } catch (e) {
            rechazoPropReal = /Modo Prueba|Sandbox/i.test(e.message);
        }
        assert.strictEqual(rechazoPropReal, true, 'cotizarYAprobarArticuloNodo debe seguir rechazando filas legacy es_simulacion = true');

        // Propuesta de combo legacy simulado rechazada en aprobación real
        const seqCmb = await db.query(
            `INSERT INTO public.nodos_propuestas_combos (codigo_propuesta, nodo_solicitante_id, firma_composicion, estado, es_simulacion)
             VALUES ('SIM-CMB-TEST-999', $1::int, 'SIM-TEST-FIRMA-999', 'PENDIENTE_COTIZACION', true)
             RETURNING id`,
            [NODO_ID]
        );
        let rechazoComboReal = false;
        try {
            await combosCompuestosService.cotizarYAprobarCombo({ propuesta_combo_id: seqCmb.rows[0].id });
        } catch (e) {
            rechazoComboReal = /Modo Prueba|Sandbox/i.test(e.message);
        }
        assert.strictEqual(rechazoComboReal, true, 'cotizarYAprobarCombo debe seguir rechazando filas legacy es_simulacion = true');
        console.log('✅ 7. Propuestas reales en MODO_PRUEBA + cortafuego de filas simuladas legacy verificado.');

        // 8. Telemetría / Analítica / B2C exclusión KPIs reales
        await nodosAnaliticaService.registrarEventoTelemetriaTienda(NODO_SLUG, {
            visitor_id: 'vis_e2e_sandbox_test_01',
            tipo_evento: 'vista_tienda'
        });
        const resumenCen = await nodosAnaliticaService.obtenerResumenCentroNodos();
        const nodoCen = resumenCen.nodos.find(n => Number(n.id) === NODO_ID);
        assert.strictEqual(nodoCen.modo_prueba, true);
        const gobRes = await nodosGobernanzaService.obtenerResumenNodosEscalable();
        const nodoGob = gobRes.nodos.find(n => Number(n.id) === NODO_ID);
        assert.strictEqual(nodoGob.modo_prueba, true);
        const cliDir = await nodosService.listarClientesFinalesNodos({ nodo_id: NODO_ID, search: TEL_NO_VERIF });
        assert.strictEqual((cliDir.rows || []).length, 0, 'Vecino simulado no debe aparecer en /clientes-nodos por defecto');
        console.log('✅ 8. Analítica, Gobernanza y Directorio B2C filtrados correctamente.');

        // 9. Reset a ACTIVO con amigo cómplice verificado por OTP vs no verificado
        const insVerif = await db.query(
            `INSERT INTO public.nodos_vecinos (
                nodo_id, nombre_completo, telefono_whatsapp, telefono_normalizado,
                saldo_actual, activo, es_simulacion, telefono_verificado_at
             ) VALUES ($1::int, 'Amigo Complice OTP', $2, $2, 5000.00, true, true, NOW())
             RETURNING id`,
            [NODO_ID, TEL_VERIF]
        );
        vecinoVerifIdTemp = Number(insVerif.rows[0].id);

        let exigioConfirm = false;
        try {
            await nodosService.cambiarModoPruebaNodo(NODO_ID, { activar: false });
        } catch (e) {
            exigioConfirm = e.code === 'CONFIRMACION_PURGA_REQUERIDA';
        }
        assert.strictEqual(exigioConfirm, true, 'Debe exigir confirmar_purga: true antes de purgar');

        const purgaRes = await nodosService.cambiarModoPruebaNodo(NODO_ID, {
            activar: false,
            confirmar_purga: true,
            conservar_vecinos_verificados: true,
            actor: 'Verifier Fase 1'
        });
        assert.strictEqual(purgaRes.ok, true);
        assert.strictEqual(purgaRes.modo_prueba, false);
        assert.strictEqual(purgaRes.resumen_purga.vecinos_verificados_conservados, 1);

        // Verificar vecino verificado conservado en es_simulacion = false y saldo = 0
        const vVerifPost = await db.query('SELECT es_simulacion, saldo_actual FROM public.nodos_vecinos WHERE id = $1::int', [vecinoVerifIdTemp]);
        assert.strictEqual(vVerifPost.rowCount, 1);
        assert.strictEqual(vVerifPost.rows[0].es_simulacion, false);
        assert.strictEqual(Number(vVerifPost.rows[0].saldo_actual), 0);

        // Verificar vecino no verificado purgado + 0 filas simuladas residuales en el nodo
        const vNoVerifPost = await db.query('SELECT id FROM public.nodos_vecinos WHERE nodo_id = $1::int AND telefono_normalizado = $2', [NODO_ID, TEL_NO_VERIF]);
        assert.strictEqual(vNoVerifPost.rowCount, 0);

        // Verificar que la propuesta real creada durante MODO_PRUEBA sobrevivió a la purga
        const propRealPost = await db.query('SELECT id, codigo_propuesta, es_simulacion FROM public.nodos_propuestas_fracciones WHERE id = $1::int', [propRealFraccId]);
        assert.strictEqual(propRealPost.rowCount, 1, 'Propuesta real PROP-NB-* creada en MODO_PRUEBA debe sobrevivir al pasar a ACTIVO');
        assert.strictEqual(propRealPost.rows[0].es_simulacion, false);

        const postResumen = await nodosService.obtenerResumenPurgaModoPruebaNodo(NODO_ID);
        for (const [k, cnt] of Object.entries(postResumen.conteos)) {
            assert.strictEqual(cnt, 0, `Debe quedar 0 en conteo post-purga '${k}', quedó ${cnt}`);
        }

        // Verificar paridad matemática exacta vs baseline en tablas reales
        const finalBase = await capturarBaseline(NODO_ID, SKU, CAT_ID);
        assert.strictEqual(finalBase.presupuestos, base.presupuestos, 'Delta presupuestos !== 0');
        assert.strictEqual(finalBase.stock_ventas_movimientos, base.stock_ventas_movimientos, 'Delta stock_ventas_movimientos !== 0');
        assert.strictEqual(finalBase.ingredientes_movimientos, base.ingredientes_movimientos, 'Delta ingredientes_movimientos !== 0');
        assert.strictEqual(finalBase.factura_cuenta_corriente_movimientos, base.factura_cuenta_corriente_movimientos, 'Delta factura_cuenta_corriente_movimientos !== 0');
        assert.strictEqual(finalBase.nodos_pedidos_cobros_banco, base.nodos_pedidos_cobros_banco, 'Delta nodos_pedidos_cobros_banco !== 0');
        assert.strictEqual(finalBase.max_nb, base.max_nb, 'Delta max_nb !== 0');
        assert.strictEqual(finalBase.sku_reservado, base.sku_reservado, 'Delta sku_reservado !== 0');
        assert.strictEqual(finalBase.stock_consolidado_sku, base.stock_consolidado_sku, 'Delta stock_consolidado SKU !== 0');
        assert.strictEqual(finalBase.stock_real_rows, base.stock_real_rows, 'Delta filas stock_real_consolidado !== 0');
        assert.strictEqual(finalBase.stock_real_sum, base.stock_real_sum, 'Delta sum stock_real_consolidado !== 0');
        assert.strictEqual(finalBase.ofertas_nodo_cnt, base.ofertas_nodo_cnt, 'Delta nodos_ofertas_gestor !== 0 (ofertas deben preservarse intactas)');
        assert.strictEqual(finalBase.catalogo_cnt, base.catalogo_cnt, 'Delta nodos_articulos_catalogo !== 0 (catálogo debe preservarse intacto)');
        console.log('✅ 9. Reset atómico y paridad matemática 100% verificados (0% fuga hacia LAMDA real).');
    } finally {
        if (propRealFraccId) {
            await db.query('DELETE FROM public.nodos_propuestas_fracciones WHERE id = $1::int', [propRealFraccId]).catch(() => {});
        }
        await db.query(
            'DELETE FROM public.nodos_auth_otp WHERE nodo_id = $1::int AND telefono_normalizado = ANY($2::text[])',
            [NODO_ID, [TEL_NO_VERIF, TEL_VERIF]]
        ).catch(() => {});
        if (vecinoVerifIdTemp) {
            await db.query('DELETE FROM public.nodos_vecinos WHERE id = $1::int', [vecinoVerifIdTemp]).catch(() => {});
        }
        await db.query(
            `UPDATE public.nodos_articulos_catalogo SET disponibilidad_stock_modo = $2 WHERE id = $1::int`,
            [CAT_ID, base.cat_disp_modo_orig]
        ).catch(() => {});
        await db.query(
            `UPDATE public.nodos_maestro SET modo_prueba = $2, modo_prueba_activado_at = NULL, modo_prueba_activado_por = NULL WHERE id = $1::int`,
            [NODO_ID, base.nodo_modo_prueba_orig]
        ).catch(() => {});
        await db.end().catch(() => {});
    }
}

run()
    .then(() => {
        console.log('🎉 SUITE E2E FASE 1 MODO_PRUEBA COMPLETADA CON ÉXITO.');
        process.exit(0);
    })
    .catch((err) => {
        console.error('❌ FALLÓ SUITE E2E FASE 1 MODO_PRUEBA:', err);
        process.exit(1);
    });
