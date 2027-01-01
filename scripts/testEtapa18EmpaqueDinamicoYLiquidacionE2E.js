'use strict';

/**
 * Suite E2E — Etapa 18:
 *   1) Tarifario dinámico 1-clic LAMDA ($300 -> $350 + IVA = $423.50) + aislamiento de snapshots históricos
 *   2) Flexibilidad sobre tienda SIN_EMPAQUE (Paraíso): 0 bolsas ($0) vs 1 bolsa LAMDA (-$363)
 *   3) PROPIO_GESTOR: descuento físico ($0), umbral y alertas en /deposito-nodos, /liquidacion-nodos y /gestor/:slug (0-"LAMDA") + fallback en vivo a LAMDA_ESTANDAR
 *   4) Caso Micaela: ajuste post-cierre luego de retiro de canasto (AJUSTE_EMPAQUE_NODO diferencial en CB-NODO) + entrega Hito 6 + liquidación flexible a Cuenta Madre CB-0006 (CB-NODO queda en delta $0.00) + Acta PDF válida
 *   5) Stress test de 15 pedidos mixtos (Transferencia + Efectivo + SIN_EMPAQUE + LAMDA 1/2 + PROPIO) -> liquidación masiva exacta al centavo
 *
 * 100% SOLO LABORATORIO (`DB_NAME=etiquetas_pruebas`, `LAMDA_MODO_LABORATORIO=true`).
 */

const assert = require('assert');
const path = require('path');

try {
    require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
} catch (_) {}

const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
const modoLab = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
if (dbName !== 'etiquetas_pruebas' || modoLab !== 'true') {
    console.error('❌ [TEST-ETAPA18] Bloqueado por seguridad: requiere DB_NAME=etiquetas_pruebas y LAMDA_MODO_LABORATORIO=true.');
    process.exit(1);
}

const db = require('../src/produccion/config/database');
const nodosService = require('../src/produccion/services/nodosBarrialesService');

const PROD_URL = 'http://127.0.0.1:3002';
const GW_URL = 'http://127.0.0.1:3005';
const TEL_TEST = '5492219977654';
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

async function httpJson(url, method = 'GET', body = null, headers = {}) {
    const h = { ...headers };
    if (body !== null && !h['Content-Type']) h['Content-Type'] = 'application/json';
    const r = await fetch(url, {
        method,
        headers: h,
        body: body !== null ? JSON.stringify(body) : undefined
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { status: r.status, text, json };
}

async function main() {
    console.log('🧪 [TEST-ETAPA18] Iniciando batería completa E2E en etiquetas_pruebas...');

    const createdPedidos = [];
    const createdPresupuestos = [];
    const createdCanastos = [];
    const createdLiqIds = [];
    const createdMovCcIds = [];
    const createdNodosMovIds = [];
    let tempIngPropioId = null;

    let canalSnap = null;
    let ing199Snap = null;
    let paraisoOrig = null;
    let pulphaOrig = null;
    let ccParaisoSaldoOrig = null;
    let ccMadreSaldoOrig = null;
    let ccPulphaSaldoOrig = null;
    let ccParaisoId = null;
    let ccMadreId = null;
    let ccPulphaId = null;
    const nodosConfigSnap = [];

    try {
        // Snapshots base para restauración exacta en finally
        canalSnap = (await db.query(`SELECT id, insumo_empaque_default_id, alicuota_iva_empaque_default_pct, catalogo_empaques_servicio FROM public.nodos_configuracion_canal ORDER BY id ASC LIMIT 1`)).rows[0];
        ing199Snap = (await db.query(`SELECT id, stock_actual, costo_patron FROM public.ingredientes WHERE id = 199 LIMIT 1`)).rows[0];
        assert(ing199Snap, 'Debe existir insumo #199');

        const allNodosCfg = (await db.query(`SELECT id, slug, codigo_bunker_cliente, codigo_bunker_cliente_madre, cliente_madre_bunker_id, cliente_operativo_id, gestor_token, COALESCE(modo_prueba, false) AS modo_prueba, COALESCE(cobro_efectivo_entrega, false) AS cobro_efectivo_entrega, modulos_activos, config_empaque FROM public.nodos_maestro ORDER BY id ASC`)).rows;
        for (const n of allNodosCfg) {
            nodosConfigSnap.push({
                id: Number(n.id),
                modo_prueba: Boolean(n.modo_prueba),
                cobro_efectivo_entrega: Boolean(n.cobro_efectivo_entrega),
                modulos_activos: n.modulos_activos ? JSON.parse(JSON.stringify(n.modulos_activos)) : {},
                config_empaque: n.config_empaque ? JSON.parse(JSON.stringify(n.config_empaque)) : {}
            });
        }
        paraisoOrig = allNodosCfg.find(n => String(n.slug).toLowerCase() === 'paraiso');
        pulphaOrig = allNodosCfg.find(n => String(n.slug).toLowerCase() === 'pulpha');
        assert(paraisoOrig, 'Debe existir nodo paraiso');
        assert(pulphaOrig, 'Debe existir nodo pulpha');

        const parId = Number(paraisoOrig.id);
        const pulId = Number(pulphaOrig.id);
        // Asegurar modo_prueba = false durante las pruebas reales de stock/CC (se restaura en finally)
        await db.query(`UPDATE public.nodos_maestro SET modo_prueba = false WHERE id = ANY($1::int[])`, [[parId, pulId]]);

        const ccPar = (await db.query(`SELECT id, saldo FROM public.factura_cuentas_corrientes WHERE codigo_bunker_cliente = $1 LIMIT 1`, [paraisoOrig.codigo_bunker_cliente])).rows[0];
        if (ccPar) { ccParaisoId = Number(ccPar.id); ccParaisoSaldoOrig = ccPar.saldo; }
        const ccMad = (await db.query(`SELECT id, saldo FROM public.factura_cuentas_corrientes WHERE codigo_bunker_cliente = $1 LIMIT 1`, [paraisoOrig.codigo_bunker_cliente_madre])).rows[0];
        if (ccMad) { ccMadreId = Number(ccMad.id); ccMadreSaldoOrig = ccMad.saldo; }
        const ccPul = (await db.query(`SELECT id, saldo FROM public.factura_cuentas_corrientes WHERE codigo_bunker_cliente = $1 LIMIT 1`, [pulphaOrig.codigo_bunker_cliente])).rows[0];
        if (ccPul) { ccPulphaId = Number(ccPul.id); ccPulphaSaldoOrig = ccPul.saldo; }

        // Helper para obtener oferta simple con stock disponible en un nodo
        const getOferta = async (slug) => {
            const p = await httpJson(`${GW_URL}/api/produccion/nodos/portal/${slug}`, 'GET', null, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
            assert.strictEqual(p.status, 200, `portal/${slug} debe responder 200 (obtuvo ${p.status}: ${String(p.text || '').slice(0, 200)})`);
            const of = (p.json?.ofertas_publicadas || [])
                .filter(o => !o.es_combo && Number(o.stock_disponible || 0) >= 1)
                .sort((a, b) => Number(b.stock_disponible || 0) - Number(a.stock_disponible || 0))[0]
                || (p.json?.ofertas_publicadas || [])[0];
            assert(of, `Debe existir oferta publicada en ${slug}`);
            return { oferta: of, nodoMeta: p.json?.nodo || {} };
        };

        const { oferta: ofertaPar, nodoMeta: metaPar } = await getOferta('paraiso');
        const { oferta: ofertaPul } = await getOferta('pulpha');

        // Helper para crear un pedido confirmado (canasto) para un nodo
        let _telSeq = 1000;
        const nextTel = () => `549221997${String(++_telSeq)}`;
        const crearPedidoCanasto = async (slug, oferta, { medio_pago = 'TRANSFERENCIA', nombre = 'Test Vecino Prueba', sincronizar = true, qty = 1 } = {}) => {
            const telOrd = nextTel();
            const esPulpha = String(slug).toLowerCase() === 'pulpha';
            const parMod = metaPar?.modulos_activos || {};
            const payloadPed = esPulpha ? {
                vecino_nombre: nombre,
                vecino_telefono: telOrd,
                modalidad_entrega: 'PAQUETERIA_DOMICILIO',
                medio_pago,
                latitud: -34.9205,
                longitud: -57.9536,
                gps_origen: 'VECINO_PIN_MAPA',
                domicilio_alias: 'Casa',
                domicilio_icono: 'CASA',
                franja_codigo: 'TARDE',
                postal: {
                    opcion_id: 'RUTA_LOCAL_ABIERTA:0',
                    operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                    modalidad_postal: 'DOMICILIO',
                    provincia_codigo: 'AR-B',
                    provincia_nombre: 'Buenos Aires',
                    localidad_nombre: 'La Plata',
                    calle: 'Calle 50',
                    altura: '321',
                    latitud: -34.9205,
                    longitud: -57.9536
                },
                items: [{ oferta_id: oferta.oferta_id, cantidad: qty }]
            } : (parMod.retiro_punto ? {
                vecino_nombre: nombre,
                vecino_telefono: telOrd,
                modalidad_entrega: 'RETIRO_NODO',
                medio_pago,
                items: [{ oferta_id: oferta.oferta_id, cantidad: qty }]
            } : {
                vecino_nombre: nombre,
                vecino_telefono: telOrd,
                modalidad_entrega: 'ENVIO_BARRIAL',
                domicilio_calle: 'Calle 72',
                domicilio_altura: '182',
                domicilio_alias: 'Casa',
                domicilio_icono: 'CASA',
                direccion_entrega: 'Calle 72 182',
                latitud: -35.0021028,
                longitud: -58.0059058,
                gps_origen: 'VECINO_PIN_MAPA',
                franja_codigo: 'TARDE',
                medio_pago,
                items: [{ oferta_id: oferta.oferta_id, cantidad: qty }]
            });
            const pRes = await nodosService.crearPedidoVecinoTienda(slug, payloadPed);
            const pid = Number(pRes.pedido.id);
            createdPedidos.push(pid);

            const estadoPago = medio_pago === 'EFECTIVO' ? 'PENDIENTE_EFECTIVO_AL_ENTREGAR' : 'CONCILIADO_BANCO_LAMDA';
            await db.query(
                `UPDATE public.nodos_pedidos_vecinos
                 SET estado_pago = $2,
                     impactado_cta_cte_pago = true,
                     reserva_stock_estado = 'CONFIRMADA',
                     estado_operativo = 'EN_PREPARACION',
                     secuencia_operativa_lamda = 'Imprimir'
                 WHERE id = $1`,
                [pid, estadoPago]
            );
            if (sincronizar) {
                const nRow = (await db.query(`SELECT cliente_operativo_id FROM public.nodos_maestro WHERE LOWER(slug) = $1 LIMIT 1`, [slug.toLowerCase()])).rows[0];
                await nodosService.sincronizarCanastosEstacionNodos();
                await nodosService.sincronizarNodosConCircuitoOperativoLamda(null, { clienteOperativoId: nRow.cliente_operativo_id });
            }
            const row = (await db.query(
                `SELECT id, codigo_pedido, lote_canasto_id, presupuesto_id_local, total_vecino, total_base_lamda,
                        retencion_fiscal_margen, costo_empaque_lamda, ganancia_total_gestor
                 FROM public.nodos_pedidos_vecinos WHERE id = $1`,
                [pid]
            )).rows[0];
            if (row.presupuesto_id_local) createdPresupuestos.push(Number(row.presupuesto_id_local));
            if (row.lote_canasto_id && !createdCanastos.includes(Number(row.lote_canasto_id))) {
                createdCanastos.push(Number(row.lote_canasto_id));
            }
            return row;
        };

        // Helper para obtener saldo de un nodo/madre basado estrictamente en los movimientos de este test
        const registrarMaxMovIds = async () => {
            const m1 = Number((await db.query(`SELECT COALESCE(MAX(id), 0) AS m FROM public.factura_cuenta_corriente_movimientos`)).rows[0].m);
            const m2 = Number((await db.query(`SELECT COALESCE(MAX(id), 0) AS m FROM public.nodos_movimientos_cta_cte`)).rows[0].m);
            return { maxCcMov: m1, maxNodoMov: m2 };
        };

        // Asegurar estado base: #199 a $300 + 21% IVA = $363
        await httpJson(`${PROD_URL}/api/produccion/nodos/config-empaques-servicio`, 'PUT', {
            insumo_empaque_default_id: 199,
            alicuota_iva_empaque_default_pct: 21,
            empaques_servicio: [{ insumo_id: 199, costo_unitario_neto: 300, alicuota_iva_pct: 21, activo: true, es_default: true }]
        });
        await httpJson(`${PROD_URL}/api/produccion/nodos/${pulId}/config-empaque`, 'PUT', {
            modalidad: 'LAMDA_ESTANDAR',
            insumo_id: 199,
            criterio_cobro: 'CONSUMO_REAL',
            usar_precio_insumo_vivo: true,
            costo_unitario_neto: 300,
            alicuota_iva_pct: 21
        });
        await httpJson(`${PROD_URL}/api/produccion/nodos/${parId}/config-empaque`, 'PUT', {
            modalidad: 'SIN_EMPAQUE',
            insumo_id: null,
            criterio_cobro: 'CONSUMO_REAL',
            costo_unitario_neto: 0,
            alicuota_iva_pct: 0
        });

        // =========================================================================
        // ESCENARIO 1: Tarifario Dinámico 1-Clic ($300 -> $350 + 21% = $423.50) + Snapshot Isolation
        // =========================================================================
        console.log('▶ [1/5] Tarifario dinámico 1-clic y aislamiento de snapshots históricos...');
        const p1Old = await crearPedidoCanasto('pulpha', ofertaPul, { nombre: 'Test Snap Viejo' });
        await nodosService.armarBolsaPedidoVecino(p1Old.id, { empaque_bolsas_cantidad: 1, forzar_consumo_real: true, operario: 'Test E18' });
        const p1OldCheck = (await db.query(`SELECT costo_empaque_neto, iva_empaque, costo_empaque_lamda, ganancia_total_gestor, total_vecino, total_base_lamda, retencion_fiscal_margen FROM public.nodos_pedidos_vecinos WHERE id = $1`, [p1Old.id])).rows[0];
        assert.strictEqual(Number(p1OldCheck.costo_empaque_lamda), 363, 'Snapshot viejo debe quedar en $363.00');

        const upd350 = await httpJson(`${PROD_URL}/api/produccion/nodos/config-empaques-servicio`, 'PUT', {
            insumo_empaque_default_id: 199,
            alicuota_iva_empaque_default_pct: 21,
            empaques_servicio: [{ insumo_id: 199, costo_unitario_neto: 350, alicuota_iva_pct: 21, activo: true, es_default: true }]
        });
        assert.strictEqual(upd350.status, 200, `PUT config-empaques-servicio ($350) falló: ${upd350.text}`);
        assert(Number(upd350.json?.nodos_actualizados || 0) >= 1, `Debe propagar al menos a Pulpha (recibió: ${JSON.stringify(upd350.json?.nodos_actualizados)})`);

        const ing199After350 = (await db.query(`SELECT costo_patron FROM public.ingredientes WHERE id = 199`)).rows[0];
        assert.strictEqual(Number(ing199After350.costo_patron), 350, 'costo_patron de #199 debe ser 350');

        const portalPul350 = await httpJson(`${GW_URL}/api/produccion/nodos/portal/pulpha?vista=gestor&t=${encodeURIComponent(pulphaOrig.gestor_token)}`, 'GET', null, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
        assert.strictEqual(portalPul350.status, 200);
        const polPul350 = portalPul350.json?.nodo?.empaque_politica;
        assert(polPul350, 'empaque_politica debe existir en vista gestor');
        assert.strictEqual(Number(polPul350.costo_unitario_neto), 350, 'Panel Gestor debe mostrar $350 neto vivo');
        assert.strictEqual(Number(polPul350.costo_unitario_final), 423.5, 'Panel Gestor debe mostrar $423.50 final vivo');
        assert.strictEqual(/lamda/i.test(JSON.stringify(polPul350)), false, `empaque_politica 0-"LAMDA" falló: ${JSON.stringify(polPul350)}`);

        const p1New = await crearPedidoCanasto('pulpha', ofertaPul, { nombre: 'Test Precio Nuevo' });
        await nodosService.armarBolsaPedidoVecino(p1New.id, { empaque_bolsas_cantidad: 1, forzar_consumo_real: true, operario: 'Test E18' });
        const p1NewCheck = (await db.query(`SELECT costo_empaque_neto, iva_empaque, costo_empaque_lamda FROM public.nodos_pedidos_vecinos WHERE id = $1`, [p1New.id])).rows[0];
        assert.strictEqual(Number(p1NewCheck.costo_empaque_neto), 350, 'Pedido nuevo debe netear $350');
        assert.strictEqual(Number(p1NewCheck.iva_empaque), 73.5, 'Pedido nuevo debe calcular IVA $73.50');
        assert.strictEqual(Number(p1NewCheck.costo_empaque_lamda), 423.5, 'Pedido nuevo debe cobrar $423.50');

        const p1OldStill = (await db.query(`SELECT costo_empaque_lamda FROM public.nodos_pedidos_vecinos WHERE id = $1`, [p1Old.id])).rows[0];
        assert.strictEqual(Number(p1OldStill.costo_empaque_lamda), 363, 'Snapshot histórico NO debe alterarse al cambiar precio');

        // Restaurar #199 a $300
        const restore300 = await httpJson(`${PROD_URL}/api/produccion/nodos/config-empaques-servicio`, 'PUT', {
            insumo_empaque_default_id: 199,
            alicuota_iva_empaque_default_pct: 21,
            empaques_servicio: [{ insumo_id: 199, costo_unitario_neto: 300, alicuota_iva_pct: 21, activo: true, es_default: true }]
        });
        assert.strictEqual(restore300.status, 200);
        console.log('✅ [1/5] OK: 1-clic propagado ($350 -> $423.50), 0-"LAMDA" y snapshot viejo intacto ($363.00).');

        // =========================================================================
        // ESCENARIO 2: Override flexible sobre tienda SIN_EMPAQUE (Paraíso)
        // =========================================================================
        console.log('▶ [2/5] Override dinámico sobre tienda SIN_EMPAQUE (Paraíso)...');
        const stkBefore2 = Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 199`)).rows[0].stock_actual);
        const p2A = await crearPedidoCanasto('paraiso', ofertaPar, { nombre: 'Test Sin Bolsa' });
        const p2B = await crearPedidoCanasto('paraiso', ofertaPar, { nombre: 'Test Con Bolsa Ov' });

        await nodosService.armarBolsaPedidoVecino(p2A.id, { empaque_bolsas_cantidad: 0, forzar_consumo_real: true, operario: 'Test E18' });
        const p2AChk = (await db.query(`SELECT empaque_modalidad, costo_empaque_lamda, total_vecino, total_base_lamda, retencion_fiscal_margen, ganancia_total_gestor FROM public.nodos_pedidos_vecinos WHERE id = $1`, [p2A.id])).rows[0];
        assert.strictEqual(Number(p2AChk.costo_empaque_lamda), 0, 'Order A (0 bolsas) = $0');
        assert.strictEqual(Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 199`)).rows[0].stock_actual), stkBefore2, 'Order A no descuenta stock #199');

        await nodosService.armarBolsaPedidoVecino(p2B.id, { empaque_bolsas_cantidad: 1, forzar_consumo_real: true, operario: 'Test E18' });
        const p2BChk = (await db.query(`SELECT empaque_modalidad, empaque_cantidad_usada, costo_empaque_lamda, total_vecino, total_base_lamda, retencion_fiscal_margen, ganancia_total_gestor FROM public.nodos_pedidos_vecinos WHERE id = $1`, [p2B.id])).rows[0];
        assert.strictEqual(p2BChk.empaque_modalidad, 'LAMDA_ESTANDAR', 'Order B debe autopromover SIN_EMPAQUE -> LAMDA_ESTANDAR');
        assert.strictEqual(Number(p2BChk.empaque_cantidad_usada), 1);
        assert.strictEqual(Number(p2BChk.costo_empaque_lamda), 363, 'Order B debe cobrar $363');
        const expectedUtil2B = r2(Number(p2BChk.total_vecino) - Number(p2BChk.total_base_lamda) - Number(p2BChk.retencion_fiscal_margen || 0) - 363);
        assert.strictEqual(r2(p2BChk.ganancia_total_gestor), expectedUtil2B, `Utilidad Order B debe restar $363 (${p2BChk.ganancia_total_gestor} vs ${expectedUtil2B})`);
        assert.strictEqual(Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 199`)).rows[0].stock_actual), stkBefore2 - 1, 'Order B descuenta 1 bolsa #199');
        console.log('✅ [2/5] OK: Paraíso SIN_EMPAQUE permite 0 ($0) y 1 bolsa (-$363, stock -1).');

        // =========================================================================
        // ESCENARIO 3: PROPIO_GESTOR stock, alerta reserva en 3 vistas y fallback en vivo
        // =========================================================================
        console.log('▶ [3/5] PROPIO_GESTOR stock propio, alertas tempranas (0-"LAMDA") y fallback en vivo...');
        const movProp = await httpJson(`${PROD_URL}/api/produccion/nodos/${parId}/empaque-propio/movimiento-stock`, 'POST', {
            crear_insumo_nuevo: true,
            nombre_nuevo: 'Bolsa Kraft Propia Test E18',
            cantidad: 26,
            umbral_reserva: 25,
            activar_modalidad_propia: true,
            observaciones: 'Test E18 ingreso inicial'
        });
        assert.strictEqual(movProp.status, 200, `movimiento-stock falló: ${movProp.text}`);
        tempIngPropioId = Number(movProp.json?.insumo_id || movProp.json?.insumo_propio_id || 0);
        assert(tempIngPropioId > 0, 'Debe retornar insumo_id propio creado');

        const p3A = await crearPedidoCanasto('paraiso', ofertaPar, { nombre: 'Test Bolsa Propia' });
        await nodosService.armarBolsaPedidoVecino(p3A.id, { empaque_bolsas_cantidad: 1, forzar_consumo_real: true, operario: 'Test E18' });
        const stkPropNow = Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = $1`, [tempIngPropioId])).rows[0].stock_actual);
        assert.strictEqual(stkPropNow, 25, 'Stock propio debe bajar de 26 a 25');
        const p3AChk = (await db.query(`SELECT empaque_modalidad, costo_empaque_lamda, total_vecino, total_base_lamda, retencion_fiscal_margen, ganancia_total_gestor FROM public.nodos_pedidos_vecinos WHERE id = $1`, [p3A.id])).rows[0];
        assert.strictEqual(p3AChk.empaque_modalidad, 'PROPIO_GESTOR');
        assert.strictEqual(Number(p3AChk.costo_empaque_lamda), 0, 'PROPIO_GESTOR cobra $0');
        assert.strictEqual(
            r2(p3AChk.ganancia_total_gestor),
            r2(Number(p3AChk.total_vecino) - Number(p3AChk.total_base_lamda) - Number(p3AChk.retencion_fiscal_margen || 0)),
            'PROPIO_GESTOR no altera utilidad'
        );

        const tabDep3 = await httpJson(`${PROD_URL}/api/produccion/nodos/deposito/tablero`);
        assert.strictEqual(tabDep3.status, 200);
        assert((tabDep3.json?.alertas_empaque_nodos_propios || []).some(a => Number(a.nodo_id) === parId && Number(a.stock_actual) === 25), 'Mesa de Armado debe alertar reserva baja Paraíso');

        const tabLiq3 = await httpJson(`${PROD_URL}/api/produccion/nodos/liquidacion/tablero`);
        assert.strictEqual(tabLiq3.status, 200);
        assert((tabLiq3.json?.alertas_empaque_nodos_propios || []).some(a => Number(a.nodo_id) === parId && Number(a.stock_actual) === 25), 'Liquidación debe exponer alertas_empaque_nodos_propios');

        const portalPar3 = await httpJson(`${GW_URL}/api/produccion/nodos/portal/paraiso?vista=gestor&t=${encodeURIComponent(paraisoOrig.gestor_token)}`, 'GET', null, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
        assert.strictEqual(portalPar3.status, 200);
        const polPar3 = portalPar3.json?.nodo?.empaque_politica;
        assert.strictEqual(polPar3?.propio_vinculado?.alerta_reserva, true, 'Panel Gestor debe mostrar alerta_reserva = true');
        assert.strictEqual(/lamda/i.test(JSON.stringify(polPar3)), false, `Panel Gestor Paraíso 0-"LAMDA" falló: ${JSON.stringify(polPar3)}`);

        const stkBefore3B = Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 199`)).rows[0].stock_actual);
        const p3B = await crearPedidoCanasto('paraiso', ofertaPar, { nombre: 'Test Fallback Lamda' });
        await nodosService.armarBolsaPedidoVecino(p3B.id, {
            empaque_modalidad_override: 'LAMDA_ESTANDAR',
            empaque_insumo_id_override: 199,
            empaque_bolsas_cantidad: 1,
            forzar_consumo_real: true,
            operario: 'Test E18'
        });
        const p3BChk = (await db.query(`SELECT empaque_modalidad, costo_empaque_lamda FROM public.nodos_pedidos_vecinos WHERE id = $1`, [p3B.id])).rows[0];
        assert.strictEqual(p3BChk.empaque_modalidad, 'LAMDA_ESTANDAR');
        assert.strictEqual(Number(p3BChk.costo_empaque_lamda), 363);
        assert.strictEqual(Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 199`)).rows[0].stock_actual), stkBefore3B - 1, 'Fallback a LAMDA descuenta #199');
        console.log('✅ [3/5] OK: PROPIO_GESTOR ($0, stock 26->25), alertas activas en 3 vistas, 0-"LAMDA" y fallback en vivo.');

        // =========================================================================
        // ESCENARIO 4: Caso Micaela — Ajuste post-retiro + AJUSTE_EMPAQUE_NODO + Hito 6 + Liquidación CB-0006
        // =========================================================================
        console.log('▶ [4/5] Caso Micaela: ajuste post-retiro de canasto y liquidación limpia a CB-0006...');
        await httpJson(`${PROD_URL}/api/produccion/nodos/${parId}/config-empaque`, 'PUT', {
            modalidad: 'SIN_EMPAQUE',
            insumo_id: null,
            criterio_cobro: 'CONSUMO_REAL',
            costo_unitario_neto: 0,
            alicuota_iva_pct: 0
        });

        const water4 = await registrarMaxMovIds();
        // Usar fecha/canasto dedicado aislando sólo p4
        const p4 = await crearPedidoCanasto('paraiso', ofertaPar, { medio_pago: 'TRANSFERENCIA', nombre: 'Test Micaela Prueba' });
        await nodosService.armarBolsaPedidoVecino(p4.id, { empaque_bolsas_cantidad: 0, forzar_consumo_real: true, operario: 'Test E18' });
        // Forzar canasto propio aislado para p4 para que confirmarRetiroCanastoPorGestor debite sólo p4
        const can4 = (await db.query(
            `INSERT INTO public.nodos_lotes_estacion (
                nodo_id, codigo_canasto, fecha_entrega_iso, fecha_entrega_label, qr_maestro_payload,
                estado_canasto, total_bolsas, bolsas_armadas, total_base_lamda, total_venta_vecinos,
                total_retencion_fiscal_margen, ganancia_estimada_gestor
             ) VALUES ($1, $2, CURRENT_DATE + 10, 'Test E18 Can4', $3, 'LISTO_ESTACION_NODOS', 1, 1, $4, $5, $6, $7)
             RETURNING id, codigo_canasto, qr_maestro_payload`,
            [
                parId,
                `CAN-E18-4-${Date.now()}`,
                `QR-E18-4-${Date.now()}`,
                p4.total_base_lamda,
                p4.total_vecino,
                r2(p4.retencion_fiscal_margen || 0),
                r2(Number(p4.total_vecino) - Number(p4.total_base_lamda) - Number(p4.retencion_fiscal_margen || 0))
            ]
        )).rows[0];
        createdCanastos.push(Number(can4.id));
        await db.query(`UPDATE public.nodos_pedidos_vecinos SET lote_canasto_id = $2, fecha_entrega_comprometida = CURRENT_DATE + 10, fecha_entrega_label = 'Test E18 Can4' WHERE id = $1`, [p4.id, can4.id]);
        // Registrar el crédito bancario inicial de transferencia en CB-NODO-001 (simula conciliación bancaria)
        const insCob4 = await db.query(
            `INSERT INTO public.factura_cuenta_corriente_movimientos (
                cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                tipo_comprobante, comprobante_id, descripcion, fecha_movimiento, creado_en
             ) VALUES ($1, 'CREDITO', $2, 0, 'COBRO_TRANSFERENCIA_VECINO_TEST_E18', NULL, $3, NOW(), NOW())
             RETURNING id`,
            [ccParaisoId, r2(p4.total_vecino), `Test E18 cobro transf #${p4.codigo_pedido}`]
        );
        createdMovCcIds.push(Number(insCob4.rows[0].id));

        const ret4 = await nodosService.confirmarRetiroCanastoPorGestor(can4.id, {
            qr_escaneado: can4.qr_maestro_payload,
            retirado_por: 'Matías Test E18',
            omitir_sync_inicial: true,
            omitir_sync_final: true,
            omitir_tablero: true
        });
        assert(ret4, 'Retiro de canasto 4 debe confirmar');

        const stkBefore4 = Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 199`)).rows[0].stock_actual);
        const resEmp4 = await httpJson(`${PROD_URL}/api/produccion/nodos/pedidos/resolver-empaque?codigo=${encodeURIComponent(p4.codigo_pedido)}`);
        assert.strictEqual(resEmp4.status, 200, `GET resolver-empaque falló: ${resEmp4.text}`);
        assert.strictEqual(resEmp4.json?.ok, true, 'resolver-empaque ok debe ser true');
        assert.strictEqual(resEmp4.json?.codigo_pedido, p4.codigo_pedido, 'codigo_pedido raíz debe coincidir');
        assert.strictEqual(resEmp4.json?.pedido?.editable, true, 'pedido.editable debe ser true');
        assert.strictEqual(resEmp4.json?.empaque_actual?.editable, true, 'empaque_actual.editable debe ser true');
        assert.strictEqual(resEmp4.json?.empaque_actual?.debito_ya_registrado, true, 'empaque_actual.debito_ya_registrado debe ser true');
        assert(Array.isArray(resEmp4.json?.empaque_config_viva?.empaques_servicio), 'empaques_servicio debe ser array');

        const aj4 = await httpJson(`${PROD_URL}/api/produccion/nodos/pedidos/${p4.id}/ajustar-empaque`, 'POST', {
            modalidad: 'LAMDA_ESTANDAR',
            cantidad: 1,
            insumo_id: 199,
            actor: 'Test E18'
        });
        assert.strictEqual(aj4.status, 200, `ajustar-empaque falló: ${aj4.text}`);
        assert.strictEqual(Number(aj4.json?.costo_empaque_lamda), 363);
        assert.strictEqual(Boolean(aj4.json?.debito_cta_cte_ajustado), true, `Debe registrar AJUSTE_EMPAQUE_NODO tras retiro (${aj4.text})`);
        assert.strictEqual(Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 199`)).rows[0].stock_actual), stkBefore4 - 1, 'Debe descontar 1 bolsa #199');

        const p4AfterAj = (await db.query(`SELECT total_vecino, total_base_lamda, retencion_fiscal_margen, costo_empaque_lamda, ganancia_total_gestor FROM public.nodos_pedidos_vecinos WHERE id = $1`, [p4.id])).rows[0];
        const utilEsp4 = r2(Number(p4AfterAj.total_vecino) - Number(p4AfterAj.total_base_lamda) - Number(p4AfterAj.retencion_fiscal_margen || 0) - 363);
        assert.strictEqual(r2(p4AfterAj.ganancia_total_gestor), utilEsp4, 'Utilidad post-ajuste debe descontar $363');

        // Confirmar asiento diferencial AJUSTE_EMPAQUE_PEDIDO (nodos_movimientos_cta_cte) y AJUSTE_EMPAQUE_NODO (factura_cuenta_corriente_movimientos)
        const ajMovRows = (await db.query(
            `SELECT id, monto, tipo_movimiento FROM public.nodos_movimientos_cta_cte
             WHERE id > $1 AND nodo_id = $2 AND tipo_movimiento = 'AJUSTE_EMPAQUE_PEDIDO'`,
            [water4.maxNodoMov, parId]
        )).rows;
        assert.strictEqual(ajMovRows.length, 1, 'Debe existir 1 asiento AJUSTE_EMPAQUE_PEDIDO en nodos_movimientos_cta_cte');
        assert.strictEqual(r2(ajMovRows[0].monto), 363, 'AJUSTE_EMPAQUE_PEDIDO debe ser por $363');
        const ajCcRows = (await db.query(
            `SELECT id, monto, tipo_movimiento, tipo_comprobante FROM public.factura_cuenta_corriente_movimientos
             WHERE id > $1 AND cuenta_corriente_id = $2 AND tipo_comprobante = 'AJUSTE_EMPAQUE_NODO'`,
            [water4.maxCcMov, ccParaisoId]
        )).rows;
        assert.strictEqual(ajCcRows.length, 1, 'Debe existir 1 asiento AJUSTE_EMPAQUE_NODO en factura_cuenta_corriente_movimientos');
        assert.strictEqual(String(ajCcRows[0].tipo_movimiento || '').toUpperCase(), 'DEBITO', 'AJUSTE_EMPAQUE_NODO debe ser DEBITO');
        assert.strictEqual(r2(ajCcRows[0].monto), 363, 'AJUSTE_EMPAQUE_NODO debe ser por $363');

        // Marcar Hito 6 entregado y asegurar que p4 siga en can4 antes de liquidar hacia CB-0006
        await db.query(`UPDATE public.nodos_pedidos_vecinos SET lote_canasto_id = $2, hito_tracking_actual = 6, estado_operativo = 'ENTREGADO_VECINO' WHERE id = $1`, [p4.id, can4.id]);
        const liq4 = await httpJson(`${PROD_URL}/api/produccion/nodos/liquidacion/nodos/${parId}/liquidar-flexible`, 'POST', {
            pedido_ids: [Number(p4.id)],
            destino_pago: 'CUENTA_CORRIENTE_TITULAR'
        });
        assert.strictEqual(liq4.status, 200, `liquidar-flexible caso 4 falló: ${liq4.text}`);
        const acta4 = liq4.json?.liquidacion || liq4.json?.acta || liq4.json;
        const liq4Id = Number(acta4?.id || liq4.json?.liquidacion_id || 0);
        assert(liq4Id > 0, `Debe devolver liquidacion id: ${liq4.text}`);
        createdLiqIds.push(liq4Id);

        assert.strictEqual(r2(acta4.ganancia_neta_gestor), utilEsp4, `Acta 4 ganancia_neta_gestor (${acta4.ganancia_neta_gestor}) debe igualar ${utilEsp4}`);
        assert.strictEqual(r2(acta4.monto_compensacion_final), utilEsp4, `Acta 4 monto_compensacion_final (${acta4.monto_compensacion_final}) debe igualar ${utilEsp4}`);

        // Verificar delta neto CB-NODO-001 == $0.00 y crédito exacto en CB-0006
        const movs4 = (await db.query(
            `SELECT id, cuenta_corriente_id, tipo_movimiento, monto, tipo_comprobante, descripcion
             FROM public.factura_cuenta_corriente_movimientos WHERE id > $1 ORDER BY id ASC`,
            [water4.maxCcMov]
        )).rows;
        let deltaPar4 = 0;
        let deltaMad4 = 0;
        for (const m of movs4) {
            createdMovCcIds.push(Number(m.id));
            // Excluir si otro canasto preexistente no-test fue tocado por sync global
            if (m.descripcion && !m.descripcion.includes('E18') && !m.descripcion.includes(p4.codigo_pedido) && !m.descripcion.includes(acta4.codigo_liquidacion)) {
                continue;
            }
            const s = String(m.tipo_movimiento || '').toUpperCase() === 'CREDITO' ? 1 : -1;
            if (Number(m.cuenta_corriente_id) === ccParaisoId) deltaPar4 = r2(deltaPar4 + s * Number(m.monto));
            if (Number(m.cuenta_corriente_id) === ccMadreId) deltaMad4 = r2(deltaMad4 + s * Number(m.monto));
        }
        if (deltaPar4 !== 0 || deltaMad4 !== utilEsp4) {
            console.log('DEBUG movs4:', movs4, 'utilEsp4:', utilEsp4, 'p4AfterAj:', p4AfterAj, 'acta4:', { v: acta4.total_venta_vecinos, b: acta4.total_base_lamda, r: acta4.total_retencion_fiscal_margen, e: acta4.total_costo_empaque_lamda, g: acta4.ganancia_neta_gestor, c: acta4.monto_compensacion_final });
        }
        assert.strictEqual(deltaPar4, 0, `CB-NODO-001 debe cerrar en $0.00 (obtenido: ${deltaPar4})`);
        assert.strictEqual(deltaMad4, utilEsp4, `CB-0006 debe acreditarse exacto ${utilEsp4} (obtenido: ${deltaMad4})`);

        // Verificar PDF del Acta
        const pdfRes = await fetch(`${PROD_URL}/api/produccion/nodos/liquidacion/actas/${liq4Id}/pdf`);
        assert.strictEqual(pdfRes.status, 200, `PDF Acta 4 HTTP ${pdfRes.status}`);
        const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
        assert(pdfBuf.length > 1000, `PDF debe pesar >1000 bytes (peso=${pdfBuf.length})`);
        assert.strictEqual(pdfBuf.subarray(0, 5).toString('utf8'), '%PDF-', 'Debe comenzar con %PDF-');
        console.log(`✅ [4/5] OK: Micaela ajustada post-retiro (-$363, AJUSTE_EMPAQUE_NODO), CB-NODO delta $0.00, CB-0006 +$${utilEsp4}, PDF=${pdfBuf.length} bytes.`);

        // =========================================================================
        // ESCENARIO 5: Stress test 15 pedidos mixtos -> liquidación masiva exacta al centavo
        // =========================================================================
        console.log('▶ [5/5] Stress test de 15 pedidos mixtos...');
        await db.query(
            `UPDATE public.nodos_maestro
             SET cobro_efectivo_entrega = true,
                 modulos_activos = COALESCE(modulos_activos, '{}'::jsonb) || '{"cobro_efectivo_entrega": true}'::jsonb
             WHERE id = $1`,
            [parId]
        );
        await httpJson(`${PROD_URL}/api/produccion/nodos/${parId}/config-empaque`, 'PUT', {
            modalidad: 'PROPIO_GESTOR',
            insumo_id: tempIngPropioId,
            insumo_propio_id: tempIngPropioId,
            criterio_cobro: 'CONSUMO_REAL',
            costo_unitario_neto: 0,
            alicuota_iva_pct: 0
        });
        const water5 = await registrarMaxMovIds();
        const mix = [
            // 5 SIN_EMPAQUE (3 TRANSF, 2 EFVO)
            { mp: 'TRANSFERENCIA', mod: 'SIN_EMPAQUE', cant: 0 },
            { mp: 'TRANSFERENCIA', mod: 'SIN_EMPAQUE', cant: 0 },
            { mp: 'TRANSFERENCIA', mod: 'SIN_EMPAQUE', cant: 0 },
            { mp: 'EFECTIVO', mod: 'SIN_EMPAQUE', cant: 0 },
            { mp: 'EFECTIVO', mod: 'SIN_EMPAQUE', cant: 0 },
            // 4 LAMDA 1 bolsa (2 TRANSF, 2 EFVO)
            { mp: 'TRANSFERENCIA', mod: 'LAMDA_ESTANDAR', cant: 1 },
            { mp: 'TRANSFERENCIA', mod: 'LAMDA_ESTANDAR', cant: 1 },
            { mp: 'EFECTIVO', mod: 'LAMDA_ESTANDAR', cant: 1 },
            { mp: 'EFECTIVO', mod: 'LAMDA_ESTANDAR', cant: 1 },
            // 3 LAMDA 2 bolsas (2 TRANSF, 1 EFVO)
            { mp: 'TRANSFERENCIA', mod: 'LAMDA_ESTANDAR', cant: 2 },
            { mp: 'TRANSFERENCIA', mod: 'LAMDA_ESTANDAR', cant: 2 },
            { mp: 'EFECTIVO', mod: 'LAMDA_ESTANDAR', cant: 2 },
            // 3 PROPIO_GESTOR 1 bolsa (2 TRANSF, 1 EFVO)
            { mp: 'TRANSFERENCIA', mod: 'PROPIO_GESTOR', cant: 1 },
            { mp: 'TRANSFERENCIA', mod: 'PROPIO_GESTOR', cant: 1 },
            { mp: 'EFECTIVO', mod: 'PROPIO_GESTOR', cant: 1 }
        ];
        const pids5 = [];
        let expVenta = 0, expBase = 0, expRet = 0, expEmp = 0, expUtil = 0, expTransf = 0, expDebitos = 0;

        for (let i = 0; i < mix.length; i++) {
            const spec = mix[i];
            const pr = await crearPedidoCanasto('paraiso', ofertaPar, {
                medio_pago: spec.mp,
                nombre: `Test Mix ${['Uno','Dos','Tres','Cuatro','Cinco','Seis','Siete','Ocho','Nueve','Diez','Once','Doce','Trece','Catorce','Quince'][i]}`,
                sincronizar: false
            });
            await db.query(`UPDATE public.nodos_pedidos_vecinos SET fecha_entrega_comprometida = CURRENT_DATE + 11, fecha_entrega_label = 'Test E18 Can5' WHERE id = $1`, [pr.id]);
            if (spec.mp === 'TRANSFERENCIA') {
                const insCob5 = await db.query(
                    `INSERT INTO public.factura_cuenta_corriente_movimientos (
                        cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                        tipo_comprobante, comprobante_id, descripcion, fecha_movimiento, creado_en
                     ) VALUES ($1, 'CREDITO', $2, 0, 'COBRO_TRANSFERENCIA_VECINO_TEST_E18', NULL, $3, NOW(), NOW())
                     RETURNING id`,
                    [ccParaisoId, r2(pr.total_vecino), `Test E18 cobro transf #${pr.codigo_pedido}`]
                );
                createdMovCcIds.push(Number(insCob5.rows[0].id));
            }
            await nodosService.armarBolsaPedidoVecino(pr.id, {
                empaque_modalidad_override: spec.mod,
                empaque_insumo_id_override: spec.mod === 'LAMDA_ESTANDAR' ? 199 : (spec.mod === 'PROPIO_GESTOR' ? tempIngPropioId : null),
                empaque_bolsas_cantidad: spec.cant,
                forzar_consumo_real: true,
                operario: 'Test E18'
            });
            await db.query(`UPDATE public.nodos_pedidos_vecinos SET hito_tracking_actual = 6, estado_operativo = 'ENTREGADO_VECINO' WHERE id = $1`, [pr.id]);
            const chk = (await db.query(`SELECT total_vecino, total_base_lamda, retencion_fiscal_margen, costo_empaque_lamda, ganancia_total_gestor FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pr.id])).rows[0];
            const v = r2(chk.total_vecino);
            const b = r2(chk.total_base_lamda);
            const rt = r2(chk.retencion_fiscal_margen || 0);
            const e = r2(chk.costo_empaque_lamda || 0);
            const u = r2(v - b - rt - e);
            assert.strictEqual(r2(chk.ganancia_total_gestor), u, `Pedido mix #${i + 1} utilidad no coincide`);
            expVenta = r2(expVenta + v);
            expBase = r2(expBase + b);
            expRet = r2(expRet + rt);
            expEmp = r2(expEmp + e);
            expUtil = r2(expUtil + u);
            expDebitos = r2(expDebitos + b + rt + e);
            if (spec.mp === 'TRANSFERENCIA') expTransf = r2(expTransf + v);
            pids5.push(Number(pr.id));
        }
        assert.strictEqual(expEmp, r2((4 * 1 + 3 * 2) * 363), 'Total empaque mix debe ser exactamente 10 bolsas LAMDA x $363 = $3630');

        const can5 = (await db.query(
            `INSERT INTO public.nodos_lotes_estacion (
                nodo_id, codigo_canasto, fecha_entrega_iso, fecha_entrega_label, qr_maestro_payload,
                estado_canasto, total_bolsas, bolsas_armadas,
                total_base_lamda, total_venta_vecinos, total_retencion_fiscal_margen, ganancia_estimada_gestor, es_simulacion
             ) VALUES ($1, $2, CURRENT_DATE + 11, 'Test E18 Can5', $3, 'LISTO_ESTACION_NODOS', 15, 15, $4, $5, $6, $7, false)
             ON CONFLICT (nodo_id, fecha_entrega_label, es_simulacion) DO UPDATE
             SET estado_canasto = 'LISTO_ESTACION_NODOS',
                 total_bolsas = 15,
                 bolsas_armadas = 15,
                 total_base_lamda = EXCLUDED.total_base_lamda,
                 total_venta_vecinos = EXCLUDED.total_venta_vecinos,
                 total_retencion_fiscal_margen = EXCLUDED.total_retencion_fiscal_margen,
                 ganancia_estimada_gestor = EXCLUDED.ganancia_estimada_gestor,
                 debito_cta_cte_registrado = false
             RETURNING id`,
            [parId, `CAN-E18-5-${Date.now()}`, `QR-E18-5-${Date.now()}`, expBase, expVenta, expRet, expUtil]
        )).rows[0];
        createdCanastos.push(Number(can5.id));
        await db.query(`UPDATE public.nodos_pedidos_vecinos SET lote_canasto_id = $2 WHERE id = ANY($1::int[])`, [pids5, can5.id]);
        const liq5 = await httpJson(`${PROD_URL}/api/produccion/nodos/liquidacion/nodos/${parId}/liquidar-flexible`, 'POST', {
            pedido_ids: pids5,
            destino_pago: 'CUENTA_CORRIENTE_TITULAR'
        });
        assert.strictEqual(liq5.status, 200, `liquidar-flexible 15 pedidos falló: ${liq5.text}`);
        const acta5 = liq5.json?.liquidacion || liq5.json?.acta || liq5.json;
        const liq5Id = Number(acta5?.id || liq5.json?.liquidacion_id || 0);
        createdLiqIds.push(liq5Id);

        const expNetComp = r2(expTransf - expDebitos);
        assert.strictEqual(r2(acta5.total_venta_vecinos), expVenta, 'Venta total 15 pedidos');
        assert.strictEqual(r2(acta5.total_base_lamda), expBase, 'Base total 15 pedidos');
        assert.strictEqual(r2(acta5.total_retencion_fiscal_margen), expRet, 'Ret. Fiscal total 15 pedidos');
        assert.strictEqual(r2(acta5.total_costo_empaque_lamda), expEmp, 'Empaque total 15 pedidos');
        assert.strictEqual(r2(acta5.ganancia_neta_gestor), expUtil, 'Utilidad neta 15 pedidos');
        assert.strictEqual(r2(acta5.monto_compensacion_final), r2(Math.abs(expNetComp)), 'Compensación final exacta');

        const movs5 = (await db.query(
            `SELECT id, cuenta_corriente_id, tipo_movimiento, monto, tipo_comprobante, descripcion
             FROM public.factura_cuenta_corriente_movimientos WHERE id > $1 ORDER BY id ASC`,
            [water5.maxCcMov]
        )).rows;
        let deltaPar5 = 0;
        let deltaMad5 = 0;
        for (const m of movs5) {
            createdMovCcIds.push(Number(m.id));
            if (m.descripcion && !m.descripcion.includes('E18') && !m.descripcion.includes(acta5.codigo_liquidacion)) {
                continue;
            }
            const s = String(m.tipo_movimiento || '').toUpperCase() === 'CREDITO' ? 1 : -1;
            if (Number(m.cuenta_corriente_id) === ccParaisoId) deltaPar5 = r2(deltaPar5 + s * Number(m.monto));
            if (Number(m.cuenta_corriente_id) === ccMadreId) deltaMad5 = r2(deltaMad5 + s * Number(m.monto));
        }
        if (deltaPar5 !== 0 || deltaMad5 !== expNetComp) {
            console.log('DEBUG movs5:', movs5.slice(0, 10), 'total movs:', movs5.length, 'expNetComp:', expNetComp);
        }
        assert.strictEqual(deltaPar5, 0, `CB-NODO-001 delta 15 pedidos debe ser $0.00 (obtenido: ${deltaPar5})`);
        assert.strictEqual(deltaMad5, expNetComp, `CB-0006 delta 15 pedidos debe ser ${expNetComp} (obtenido: ${deltaMad5})`);
        console.log(`✅ [5/5] OK: 15 pedidos mixtos liquidados exactos al centavo (Emp=$${expEmp}, Util=$${expUtil}, Comp=$${expNetComp}, CB-NODO delta $0.00).`);

        console.log('\n🎉 [TEST-ETAPA18] TODOS LOS 5 ESCENARIOS E2E PASARON AL 100%.');
    } finally {
        console.log('🧹 [TEST-ETAPA18] Limpiando fixtures y restaurando estado original...');
        // Eliminar movimientos CC y de nodos creados por este test
        if (createdPedidos.length > 0) {
            const pRows = (await db.query(`SELECT codigo_pedido, movimiento_cc_id FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])`, [createdPedidos]).catch(() => ({ rows: [] }))).rows;
            const cods = pRows.map(r => r.codigo_pedido).filter(Boolean);
            if (cods.length > 0) {
                await db.query(`DELETE FROM public.stock_ventas_movimientos WHERE referencia_pedido_codigo = ANY($1::text[])`, [cods]).catch(() => {});
            }
            const movIdsFromPeds = pRows.map(r => Number(r.movimiento_cc_id || 0)).filter(Boolean);
            for (const mid of movIdsFromPeds) if (!createdMovCcIds.includes(mid)) createdMovCcIds.push(mid);
        }
        if (createdCanastos.length > 0) {
            await db.query(`DELETE FROM public.nodos_movimientos_cta_cte WHERE lote_canasto_id = ANY($1::int[])`, [createdCanastos]).catch(() => {});
            const cRows = (await db.query(`SELECT movimiento_cc_id FROM public.nodos_lotes_estacion WHERE id = ANY($1::int[])`, [createdCanastos]).catch(() => ({ rows: [] }))).rows;
            for (const r of cRows) {
                const mid = Number(r.movimiento_cc_id || 0);
                if (mid && !createdMovCcIds.includes(mid)) createdMovCcIds.push(mid);
            }
        }
        if (createdLiqIds.length > 0) {
            const lRows = (await db.query(`SELECT codigo_liquidacion, movimiento_cc_id, movimiento_cc_madre_id FROM public.nodos_liquidaciones_lote WHERE id = ANY($1::int[])`, [createdLiqIds]).catch(() => ({ rows: [] }))).rows;
            const lCods = lRows.map(r => r.codigo_liquidacion).filter(Boolean);
            if (lCods.length > 0) {
                await db.query(`DELETE FROM public.nodos_movimientos_cta_cte WHERE referencia_externa = ANY($1::text[])`, [lCods]).catch(() => {});
            }
            for (const r of lRows) {
                const mid = Number(r.movimiento_cc_id || 0);
                const mmid = Number(r.movimiento_cc_madre_id || 0);
                if (mid && !createdMovCcIds.includes(mid)) createdMovCcIds.push(mid);
                if (mmid && !createdMovCcIds.includes(mmid)) createdMovCcIds.push(mmid);
            }
            await db.query(`UPDATE public.nodos_pedidos_vecinos SET liquidacion_id = NULL WHERE liquidacion_id = ANY($1::int[])`, [createdLiqIds]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_liquidaciones_lote WHERE id = ANY($1::int[])`, [createdLiqIds]).catch(() => {});
        }
        if (createdMovCcIds.length > 0) {
            await db.query(`DELETE FROM public.factura_cuenta_corriente_movimientos WHERE id = ANY($1::int[])`, [createdMovCcIds]).catch(() => {});
        }
        await db.query(`DELETE FROM public.factura_cuenta_corriente_movimientos WHERE descripcion ILIKE '%Test E18%' OR tipo_comprobante = 'COBRO_TRANSFERENCIA_VECINO_TEST_E18'`).catch(() => {});
        await db.query(`DELETE FROM public.nodos_movimientos_cta_cte WHERE concepto ILIKE '%Test E18%' OR referencia_externa LIKE 'CAN-E18-%'`).catch(() => {});
        await db.query(`DELETE FROM public.factura_cuenta_corriente_movimientos WHERE concepto ILIKE '%Test E18%' OR referencia LIKE 'CAN-E18-%'`).catch(() => {});
        if (createdPedidos.length > 0) {
            await db.query(`DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
        }
        if (createdPresupuestos.length > 0) {
            const empRows = (await db.query(`SELECT movimiento_ingrediente_id FROM public.presupuestos_empaques_insumos WHERE presupuesto_id = ANY($1::int[])`, [createdPresupuestos]).catch(() => ({ rows: [] }))).rows;
            const mvIds = empRows.map(r => Number(r.movimiento_ingrediente_id)).filter(Boolean);
            await db.query(`DELETE FROM public.presupuestos_empaques_insumos WHERE presupuesto_id = ANY($1::int[])`, [createdPresupuestos]).catch(() => {});
            if (mvIds.length > 0) await db.query(`DELETE FROM public.ingredientes_movimientos WHERE id = ANY($1::int[])`, [mvIds]).catch(() => {});
            const exts = (await db.query(`SELECT id_presupuesto_ext FROM public.presupuestos WHERE id = ANY($1::int[])`, [createdPresupuestos]).catch(() => ({ rows: [] }))).rows.map(r => r.id_presupuesto_ext).filter(Boolean);
            if (exts.length > 0) await db.query(`DELETE FROM public.presupuestos_detalles WHERE id_presupuesto_ext = ANY($1::text[])`, [exts]).catch(() => {});
            await db.query(`DELETE FROM public.presupuestos WHERE id = ANY($1::int[])`, [createdPresupuestos]).catch(() => {});
        }
        if (createdCanastos.length > 0) {
            await db.query(`DELETE FROM public.nodos_lotes_estacion WHERE id = ANY($1::int[])`, [createdCanastos]).catch(() => {});
        }
        await db.query(`DELETE FROM public.ingredientes_movimientos WHERE observaciones ILIKE '%Test E18%'`).catch(() => {});
        if (tempIngPropioId) {
            await db.query(`DELETE FROM public.ingredientes_movimientos WHERE ingrediente_id = $1`, [tempIngPropioId]).catch(() => {});
            await db.query(`DELETE FROM public.ingredientes WHERE id = $1`, [tempIngPropioId]).catch(() => {});
        }
        await db.query(`DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE telefono_whatsapp LIKE '549221997%' OR telefono_whatsapp LIKE '221997%' OR telefono_whatsapp IN ($1, '2219977654'))`, [TEL_TEST]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_vecinos WHERE telefono_whatsapp LIKE '549221997%' OR telefono_whatsapp LIKE '221997%' OR telefono_whatsapp IN ($1, '2219977654')`, [TEL_TEST]).catch(() => {});

        // Restaurar snapshots exactos
        for (const s of nodosConfigSnap) {
            await db.query(`UPDATE public.nodos_maestro SET config_empaque = $2::jsonb, modo_prueba = $3::boolean, cobro_efectivo_entrega = $4::boolean, modulos_activos = $5::jsonb WHERE id = $1`, [s.id, JSON.stringify(s.config_empaque), Boolean(s.modo_prueba), Boolean(s.cobro_efectivo_entrega), JSON.stringify(s.modulos_activos)]).catch(() => {});
        }
        if (canalSnap) {
            await db.query(
                `UPDATE public.nodos_configuracion_canal
                 SET insumo_empaque_default_id = $2, alicuota_iva_empaque_default_pct = $3, catalogo_empaques_servicio = $4::jsonb
                 WHERE id = $1`,
                [canalSnap.id, canalSnap.insumo_empaque_default_id, canalSnap.alicuota_iva_empaque_default_pct, JSON.stringify(canalSnap.catalogo_empaques_servicio || [])]
            ).catch(() => {});
        }
        if (ing199Snap) {
            await db.query(`UPDATE public.ingredientes SET stock_actual = $1, costo_patron = $2 WHERE id = 199`, [ing199Snap.stock_actual, ing199Snap.costo_patron]).catch(() => {});
        }
        if (ccParaisoId && ccParaisoSaldoOrig !== null) {
            await db.query(`UPDATE public.factura_cuentas_corrientes SET saldo = $2 WHERE id = $1`, [ccParaisoId, ccParaisoSaldoOrig]).catch(() => {});
        }
        if (ccMadreId && ccMadreSaldoOrig !== null) {
            await db.query(`UPDATE public.factura_cuentas_corrientes SET saldo = $2 WHERE id = $1`, [ccMadreId, ccMadreSaldoOrig]).catch(() => {});
        }
        if (ccPulphaId && ccPulphaSaldoOrig !== null) {
            await db.query(`UPDATE public.factura_cuentas_corrientes SET saldo = $2 WHERE id = $1`, [ccPulphaId, ccPulphaSaldoOrig]).catch(() => {});
        }
        await db.end().catch(() => {});
    }
}

main().catch((err) => {
    console.error('❌ [TEST-ETAPA18] FALLÓ:', err);
    process.exit(1);
});
