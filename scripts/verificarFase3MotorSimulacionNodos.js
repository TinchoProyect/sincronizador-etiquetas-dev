'use strict';

require('dotenv').config();
if (!process.env.NODOS_PUBLIC_BASE_URL) {
    process.env.NODOS_PUBLIC_BASE_URL = 'http://127.0.0.1:3004';
}

const assert = require('assert');
const http = require('http');
const express = require('express');
const db = require('../src/produccion/config/database');
const { asegurarEsquemaEtapa12Nodos } = require('../src/produccion/migrations/asegurarEsquemaEtapa12Nodos');
const { asegurarEsquemaEtapa13Nodos } = require('../src/produccion/migrations/asegurarEsquemaEtapa13Nodos');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const nodosSimulacionService = require('../src/produccion/services/nodosSimulacionService');
const combosCompuestosService = require('../src/produccion/services/combosCompuestosService');
const { esApiPublicaNodoPermitida } = require('../src/produccion/config/nodosPublicHostPolicy');
const nodosRoutes = require('../src/produccion/routes/nodosBarrialesRoutes');

async function capturarBaselineGlobal() {
    const [
        presRes, svmRes, imRes, fccmRes, cbRes, maxNbRes,
        bunkerArtRes, artRes, recRes, cmbCompRes, catRes, ofRes,
        dicRes, relRes, stockGlobalRes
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
        db.query('SELECT COUNT(*)::int AS cnt FROM public.bunker_articulos'),
        db.query('SELECT COUNT(*)::int AS cnt FROM public.articulos'),
        db.query('SELECT COUNT(*)::int AS cnt FROM public.recetas'),
        db.query('SELECT COUNT(*)::int AS cnt FROM public.bunker_combos_componentes'),
        db.query('SELECT COUNT(*)::int AS cnt FROM public.nodos_articulos_catalogo'),
        db.query('SELECT COUNT(*)::int AS cnt FROM public.nodos_ofertas_gestor'),
        db.query('SELECT COUNT(*)::int AS cnt FROM public.bunker_diccionario'),
        db.query('SELECT COUNT(*)::int AS cnt FROM public.bunker_relacion_atributo_principal'),
        db.query('SELECT COUNT(*)::int AS cnt, COALESCE(SUM(COALESCE(stock_consolidado, 0)), 0)::numeric(18,4) AS sum_stock FROM public.stock_real_consolidado')
    ]);

    return {
        presupuestos: presRes.rows[0].cnt,
        stock_ventas_movimientos: svmRes.rows[0].cnt,
        ingredientes_movimientos: imRes.rows[0].cnt,
        factura_cuenta_corriente_movimientos: fccmRes.rows[0].cnt,
        nodos_pedidos_cobros_banco: cbRes.rows[0].cnt,
        max_nb: maxNbRes.rows[0].max_nb,
        bunker_articulos: bunkerArtRes.rows[0].cnt,
        articulos: artRes.rows[0].cnt,
        recetas: recRes.rows[0].cnt,
        bunker_combos_componentes: cmbCompRes.rows[0].cnt,
        nodos_articulos_catalogo: catRes.rows[0].cnt,
        nodos_ofertas_gestor: ofRes.rows[0].cnt,
        bunker_diccionario: dicRes.rows[0].cnt,
        bunker_relacion_atributo_principal: relRes.rows[0].cnt,
        stock_real_rows: stockGlobalRes.rows[0].cnt,
        stock_real_sum: Number(stockGlobalRes.rows[0].sum_stock || 0)
    };
}

function crearServidorHttpPruebas() {
    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use('/api/produccion/nodos', (req, res, next) => {
        const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
        if (host.includes('tienda.lamdaser.com') && !esApiPublicaNodoPermitida(req.method, req.originalUrl)) {
            return res.status(403).json({ ok: false, code: 'PUBLIC_HOST_FORBIDDEN', error: 'Endpoint no habilitado en host público.' });
        }
        return next();
    }, nodosRoutes);
    return new Promise((resolve) => {
        const server = http.createServer(app);
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
        });
    });
}

async function httpJson(url, opts = {}) {
    const r = await fetch(url, {
        method: opts.method || 'GET',
        headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
        body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    const text = await r.text();
    let json = {};
    try { json = JSON.parse(text); } catch (_) { json = { raw: text }; }
    return { status: r.status, json };
}

async function crearPedidoSimuladoPrueba({ nodoId, slug, ofertaId, vecinoNombre, telefono, modalidadEntrega, medioPago, direccion }) {
    const vecinoRes = await db.query(
        `INSERT INTO public.nodos_vecinos (
            nodo_id, codigo_vecino, nombre_completo, telefono_normalizado, telefono_whatsapp,
            telefono_verificado_at, auth_provider, portal_token, portal_token_emitido_at, activo
         ) VALUES ($1::int, $2, $3, $4, $4, NOW(), 'WHATSAPP_OTP', $5, NOW(), true)
         ON CONFLICT (nodo_id, telefono_normalizado)
         DO UPDATE SET nombre_completo = EXCLUDED.nombre_completo,
                       telefono_verificado_at = COALESCE(nodos_vecinos.telefono_verificado_at, NOW()),
                       portal_token = COALESCE(nodos_vecinos.portal_token, EXCLUDED.portal_token),
                       portal_token_emitido_at = COALESCE(nodos_vecinos.portal_token_emitido_at, NOW()),
                       activo = true
         RETURNING id, portal_token`,
        [nodoId, `VEC-SIM-${telefono.slice(-4)}`, vecinoNombre, telefono, `tok_sim_f3_${telefono}_${Date.now()}`]
    );

    const payload = {
        vecino_nombre: vecinoNombre,
        vecino_telefono: telefono,
        portal_token: vecinoRes.rows[0].portal_token,
        modalidad_entrega: modalidadEntrega,
        medio_pago: medioPago,
        items: [{ oferta_id: Number(ofertaId), cantidad: 2 }]
    };
    if (modalidadEntrega === 'ENVIO_BARRIAL') {
        payload.domicilio_calle = direccion?.calle || 'Calle 19';
        payload.domicilio_altura = direccion?.altura || '489';
    } else if (modalidadEntrega === 'PAQUETERIA_DOMICILIO') {
        payload.cp_destino = '1900';
        payload.provincia_codigo = 'B';
        payload.provincia_nombre = 'Buenos Aires';
        payload.localidad_nombre = 'La Plata';
        payload.calle = 'Calle 7';
        payload.altura = '850';
        payload.destinatario_dni = '33444555';
        payload.costo_envio_postal = 4800;
        payload.operador_postal = 'CORREO_ARGENTINO';
    }
    const res = await nodosService.crearPedidoVecinoTienda(slug, payload);
    assert.strictEqual(Boolean(res.pedido?.es_simulacion), true, `Pedido ${res.pedido?.codigo_pedido} debe tener es_simulacion=true`);
    assert.match(String(res.pedido?.codigo_pedido || ''), /^SIM-NB-/, 'Código de pedido debe iniciar con SIM-NB-');
    return { ...res, vecino_id: Number(vecinoRes.rows[0].id) };
}

async function run() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    if (dbName !== 'etiquetas_pruebas') {
        throw new Error(`Abortado: la verificación debe correr EXCLUSIVAMENTE sobre etiquetas_pruebas (actual: ${dbName}).`);
    }

    await asegurarEsquemaEtapa12Nodos(null, { log: false });
    await asegurarEsquemaEtapa13Nodos(null, { log: false });

    const NODO_VECINOS = { id: 1, slug: 'paraiso', ofertaId: 2 };
    const NODO_REDES = { id: 2, slug: 'manso', ofertaId: 6 };
    const NODO_LOCALES = { id: 41, slug: 'agape', ofertaId: 685 };
    const TEST_TELS = ['2217773001', '2217773002', '2217773003', '2217773004'];

    const nodosOrigRes = await db.query(
        'SELECT id, COALESCE(modo_prueba, false) AS modo_prueba, gestor_token FROM public.nodos_maestro WHERE id = ANY($1::int[])',
        [[NODO_VECINOS.id, NODO_REDES.id, NODO_LOCALES.id]]
    );
    const modosOrigMap = new Map(nodosOrigRes.rows.map(r => [Number(r.id), Boolean(r.modo_prueba)]));
    const tokensMap = new Map(nodosOrigRes.rows.map(r => [Number(r.id), r.gestor_token]));

    // Garantizar que los 3 nodos inicien en ACTIVO antes de capturar baseline
    for (const n of [NODO_VECINOS, NODO_REDES, NODO_LOCALES]) {
        const resModo = await db.query('SELECT COALESCE(modo_prueba, false) AS mp FROM public.nodos_maestro WHERE id = $1::int', [n.id]);
        if (resModo.rows[0]?.mp) {
            await nodosService.cambiarModoPruebaNodo(n.id, {
                activar: false,
                actor: 'Preclean Fase 3',
                confirmar_purga: true,
                conservar_vecinos_verificados: false
            });
        }
        if (!tokensMap.get(n.id)) {
            const rot = await nodosService.rotarGestorTokenNodo(n.id);
            tokensMap.set(n.id, rot.gestor_token);
        }
    }

    const base = await capturarBaselineGlobal();
    console.log('📊 Baseline global Fase 3 capturado:', JSON.stringify(base));

    const { server, baseUrl } = await crearServidorHttpPruebas();
    let propFraccId = null;
    let propComboId = null;
    let propRechazoId = null;
    let comboSkuCleanup = null;
    let comboCatCleanupId = null;

    const limpiarComboPruebaFase3 = async () => {
        if (comboCatCleanupId) {
            await db.query('DELETE FROM public.nodos_ofertas_gestor WHERE articulo_catalogo_id = $1::int', [comboCatCleanupId]).catch(() => {});
        }
        if (propComboId) {
            await db.query('DELETE FROM public.nodos_propuestas_combos WHERE id = $1::int', [propComboId]).catch(() => {});
        }
        if (propFraccId) {
            await db.query('DELETE FROM public.nodos_propuestas_fracciones WHERE id = $1::int', [propFraccId]).catch(() => {});
        }
        if (comboCatCleanupId) {
            await db.query('DELETE FROM public.nodos_articulos_catalogo WHERE id = $1::int', [comboCatCleanupId]).catch(() => {});
        }
        if (comboSkuCleanup) {
            await db.query('DELETE FROM public.bunker_combos_componentes WHERE combo_articulo_id = $1', [comboSkuCleanup]).catch(() => {});
            await db.query('DELETE FROM public.bunker_margenes WHERE articulo_id = $1', [comboSkuCleanup]).catch(() => {});
            await db.query('DELETE FROM public.bunker_lista_articulos WHERE articulo_numero = $1', [comboSkuCleanup]).catch(() => {});
            await db.query('DELETE FROM public.stock_real_consolidado WHERE articulo_numero = $1', [comboSkuCleanup]).catch(() => {});
            await db.query('DELETE FROM public.bunker_articulos WHERE articulo_id = $1', [comboSkuCleanup]).catch(() => {});
            await db.query('DELETE FROM public.articulos WHERE numero = $1', [comboSkuCleanup]).catch(() => {});
        }
        await db.query(
            `DELETE FROM public.bunker_relacion_atributo_principal
             WHERE termino_id IN (SELECT id FROM public.bunker_diccionario WHERE UPPER(abreviatura) = 'MQTP9' OR termino ILIKE '%Cuatro y Tres QA%')`
        ).catch(() => {});
        await db.query(
            `DELETE FROM public.bunker_diccionario WHERE UPPER(abreviatura) = 'MQTP9' OR termino ILIKE '%Cuatro y Tres QA%'`
        ).catch(() => {});
        comboCatCleanupId = null;
        comboSkuCleanup = null;
    };

    try {
        // =====================================================================
        // BLOQUE 1: Guardia estricta HTTP 403 cuando Nodo está ACTIVO + Host Policy
        // =====================================================================
        const pedidoReal = await db.query(
            `SELECT id, nodo_id FROM public.nodos_pedidos_vecinos
             WHERE COALESCE(es_simulacion, false) = false
             ORDER BY id DESC LIMIT 1`
        );
        if (pedidoReal.rowCount > 0) {
            const pReal = pedidoReal.rows[0];
            let errSrv = null;
            try {
                await nodosSimulacionService.ejecutarAccionSimuladaPedido(pReal.id, 'APROBAR_PAGO_SIMULADO', { origen: 'ADMIN' });
            } catch (e) {
                errSrv = e;
            }
            assert.strictEqual(errSrv?.statusCode, 403, 'Servicio debe rechazar pedido real con HTTP 403');
            assert.strictEqual(errSrv?.code, 'MODO_PRUEBA_REQUERIDO');
        }

        const tokParaiso = tokensMap.get(NODO_VECINOS.id);
        const resActivoHttp = await httpJson(`${baseUrl}/api/produccion/nodos/gestor/${NODO_VECINOS.id}/simulacion/liquidar`, {
            method: 'POST',
            headers: {
                'x-forwarded-host': 'tienda.lamdaser.com',
                'x-nodo-gestor-token': tokParaiso
            },
            body: {}
        });
        assert.strictEqual(resActivoHttp.status, 403, 'Auto-simulación del Gestor con modo_prueba=false debe devolver HTTP 403');
        assert.strictEqual(resActivoHttp.json.code, 'MODO_PRUEBA_REQUERIDO');

        // Ruta admin bloqueada en host público (fail-closed)
        const resAdminEnPublico = await httpJson(`${baseUrl}/api/produccion/nodos/simulacion/nodos/${NODO_VECINOS.id}/liquidar`, {
            method: 'POST',
            headers: { 'x-forwarded-host': 'tienda.lamdaser.com' },
            body: {}
        });
        assert.strictEqual(resAdminEnPublico.status, 403, 'Ruta interna /simulacion/nodos/:id/liquidar debe bloquearse (403) en host público');
        assert.strictEqual(resAdminEnPublico.json.code, 'PUBLIC_HOST_FORBIDDEN');

        // Acción inválida -> 400
        let errAccInv = null;
        try {
            await nodosSimulacionService.ejecutarAccionSimuladaPedido(99999999, 'ACCION_INEXISTENTE');
        } catch (e) {
            errAccInv = e;
        }
        assert.strictEqual(errAccInv?.statusCode, 400);
        console.log('✅ 1. Bloqueo HTTP 403 en nodos ACTIVO, política de host público y validación de acciones verificados.');

        // =====================================================================
        // BLOQUE 2: Perfil VECINOS (Paraíso) — Auto-Simulación Gestor + Reparto + Efectivo + Liquidación
        // =====================================================================
        await nodosService.cambiarModoPruebaNodo(NODO_VECINOS.id, { activar: true, actor: 'Test Fase 3' });

        // Seguridad entre nodos con token de Paraíso intentando simular sobre MANSO -> 403
        const resCrossNodo = await httpJson(`${baseUrl}/api/produccion/nodos/gestor/${NODO_REDES.id}/simulacion/ganancias`, {
            method: 'GET',
            headers: {
                'x-forwarded-host': 'tienda.lamdaser.com',
                'x-nodo-gestor-token': tokParaiso
            }
        });
        assert.strictEqual(resCrossNodo.status, 403, 'Token de Paraíso no debe acceder a simulación de MANSO');

        const pedVecTrf = await crearPedidoSimuladoPrueba({
            nodoId: NODO_VECINOS.id,
            slug: NODO_VECINOS.slug,
            ofertaId: NODO_VECINOS.ofertaId,
            vecinoNombre: 'Sim Vecino Transfer',
            telefono: TEST_TELS[0],
            modalidadEntrega: 'ENVIO_BARRIAL',
            medioPago: 'TRANSFERENCIA',
            direccion: { calle: 'Calle 19', altura: '489' }
        });
        const pedVecEfvo = await crearPedidoSimuladoPrueba({
            nodoId: NODO_VECINOS.id,
            slug: NODO_VECINOS.slug,
            ofertaId: NODO_VECINOS.ofertaId,
            vecinoNombre: 'Sim Vecino Efectivo',
            telefono: TEST_TELS[1],
            modalidadEntrega: 'ENVIO_BARRIAL',
            medioPago: 'EFECTIVO',
            direccion: { calle: 'Calle 20', altura: '510' }
        });

        // Gestor auto-simula paso a paso vía HTTP real sobre host público con x-gestor-token
        const r1 = await httpJson(`${baseUrl}/api/produccion/nodos/gestor/${NODO_VECINOS.id}/simulacion/pedidos/${pedVecTrf.pedido.id}/accion`, {
            method: 'POST',
            headers: { 'x-forwarded-host': 'tienda.lamdaser.com', 'x-nodo-gestor-token': tokParaiso },
            body: { accion: 'APROBAR_PAGO_SIMULADO' }
        });
        assert.strictEqual(r1.status, 200);
        assert.strictEqual(r1.json.pedido.estado_pago, 'CONCILIADO_BANCO_LAMDA');
        assert.strictEqual(r1.json.pedido.movimiento_pago_cc_id, null);
        assert.ok(r1.json.pedido.lote_canasto_id, 'Debe quedar agrupado en canasto SIM-CAN-*');

        const r2 = await httpJson(`${baseUrl}/api/produccion/nodos/gestor/${NODO_VECINOS.id}/simulacion/pedidos/${pedVecTrf.pedido.id}/accion`, {
            method: 'POST',
            headers: { 'x-forwarded-host': 'tienda.lamdaser.com', 'x-nodo-gestor-token': tokParaiso },
            body: { accion: 'PREPARADO_EN_LAMDA' }
        });
        assert.strictEqual(r2.status, 200);
        assert.strictEqual(r2.json.pedido.estado_operativo, 'ARMADO_EN_CANASTO');
        assert.strictEqual(Number(r2.json.pedido.hito_tracking_actual), 3);
        assert.ok(r2.json.etiqueta_preview?.simulated_sandbox === true, 'Debe devolver preview de etiqueta sandbox');

        const r3 = await httpJson(`${baseUrl}/api/produccion/nodos/gestor/${NODO_VECINOS.id}/simulacion/pedidos/${pedVecTrf.pedido.id}/accion`, {
            method: 'POST',
            headers: { 'x-forwarded-host': 'tienda.lamdaser.com', 'x-nodo-gestor-token': tokParaiso },
            body: { accion: 'EN_CAMINO_AL_NODO' }
        });
        assert.strictEqual(r3.status, 200);
        assert.strictEqual(r3.json.pedido.en_hoja_ruta, false);
        assert.strictEqual(r3.json.pedido.id_ruta_lamda, null);

        // RECIBIDO_EN_NODO recibe todo el canasto (agrupando también al pedido en efectivo en Hito 4)
        const r4 = await httpJson(`${baseUrl}/api/produccion/nodos/gestor/${NODO_VECINOS.id}/simulacion/pedidos/${pedVecTrf.pedido.id}/accion`, {
            method: 'POST',
            headers: { 'x-forwarded-host': 'tienda.lamdaser.com', 'x-nodo-gestor-token': tokParaiso },
            body: { accion: 'RECIBIDO_EN_NODO' }
        });
        assert.strictEqual(r4.status, 200);
        assert.strictEqual(r4.json.pedido.estado_operativo, 'EN_PODER_GESTOR');
        assert.strictEqual(Number(r4.json.pedido.hito_tracking_actual), 4);
        assert.strictEqual(r4.json.pedido.stock_descontado_deposito, false);

        // Operación REAL del Gestor sobre el pedido en efectivo: SALIO_REPARTO -> ENTREGADO con cobro efectivo
        const resRep = await nodosService.actualizarEstadoEntregaVecinoPorGestor(NODO_VECINOS.id, pedVecEfvo.pedido.id, {
            accion: 'SALIO_REPARTO',
            actor: 'Gestor Paraíso'
        });
        assert.strictEqual(resRep.pedido.estado_operativo, 'EN_CAMINO_VECINO');

        const resEntEfvo = await nodosService.actualizarEstadoEntregaVecinoPorGestor(NODO_VECINOS.id, pedVecEfvo.pedido.id, {
            accion: 'ENTREGADO',
            actor: 'Gestor Paraíso',
            registrar_cobro_efectivo: true
        });
        assert.strictEqual(resEntEfvo.pedido.estado_operativo, 'ENTREGADO_VECINO');
        assert.strictEqual(resEntEfvo.pedido.estado_pago, 'COBRADO_EFECTIVO_GESTOR');
        assert.strictEqual(resEntEfvo.cobro_efectivo_registrado, true);
        assert.strictEqual(resEntEfvo.envio_whatsapp_recibo?.simulated_sandbox, true, 'Recibo WA efectivo debe quedar interceptado por Sandbox');
        assert.ok(resEntEfvo.recibo_marca_blanca?.numero_recibo, 'Debe generar vista previa de recibo marca blanca');

        // Postventa cliente sobre pedido simulado
        const pvVec = await nodosService.registrarPostventaClientePorToken(NODO_VECINOS.slug, pedVecEfvo.pedido.tracking_token, {
            confirmar_recepcion: true,
            calificacion: 2,
            motivo: 'DEMORA_ENTREGA',
            comentario: 'Prueba feedback reclamo simulado'
        });
        assert.strictEqual(pvVec.alerta_gestor_wa?.simulated_sandbox, true);

        // Simulador en vivo ANTES del cierre
        const simGanPre = await httpJson(`${baseUrl}/api/produccion/nodos/gestor/${NODO_VECINOS.id}/simulacion/ganancias`, {
            method: 'GET',
            headers: { 'x-forwarded-host': 'tienda.lamdaser.com', 'x-nodo-gestor-token': tokParaiso }
        });
        assert.strictEqual(simGanPre.status, 200);
        assert.strictEqual(simGanPre.json.cantidad_ordenes, 2);
        assert.strictEqual(simGanPre.json.cantidad_en_curso, 2);
        assert.strictEqual(simGanPre.json.cantidad_liquidadas, 0);
        assert.ok(simGanPre.json.ganancia_neta_gestor > 0);

        // Cierre de liquidación simulado
        const resLiqVec = await nodosSimulacionService.ejecutarAccionSimuladaPedido(pedVecTrf.pedido.id, 'SIMULAR_CIERRE_LIQUIDACION', {
            origen: 'GESTOR',
            nodo_id_restringido: NODO_VECINOS.id
        });
        assert.ok(String(resLiqVec.liquidacion?.codigo_liquidacion || '').startsWith('SIM-LIQ-'));
        assert.strictEqual(resLiqVec.liquidacion?.es_simulacion, true);
        assert.strictEqual(resLiqVec.liquidacion?.movimiento_cc_id, null);
        assert.strictEqual(resLiqVec.simulador_ganancias.cantidad_liquidadas, 2);
        assert.strictEqual(resLiqVec.simulador_ganancias.cantidad_en_curso, 0);

        // Paridad matemática exacta contra calcularCuadroLiquidacionCanasto
        const pedsCanVec = await db.query('SELECT * FROM public.nodos_pedidos_vecinos WHERE lote_canasto_id = $1::int', [r1.json.pedido.lote_canasto_id]);
        const cuadroRealVec = nodosService.calcularCuadroLiquidacionCanasto({
            alicuota_iva_margen_pct: resLiqVec.simulador_ganancias.alicuota_iva_margen_pct,
            alicuota_iibb_margen_pct: resLiqVec.simulador_ganancias.alicuota_iibb_margen_pct
        }, pedsCanVec.rows);
        assert.strictEqual(resLiqVec.simulador_ganancias.ganancia_neta_gestor, cuadroRealVec.ganancia_neta_gestor);
        assert.strictEqual(resLiqVec.simulador_ganancias.total_base_lamda, cuadroRealVec.total_base_lamda);
        console.log('✅ 2. Perfil VECINOS (Paraíso): auto-simulación Gestor + reparto + efectivo + recibo + postventa + SIM-LIQ-* verificados.');

        // =====================================================================
        // BLOQUE 3: Perfil REDES (MANSO) — Admin 1-clic + SIM-PAQ-* + Rótulo + Corte SIM-LIQ-FUL-*
        // =====================================================================
        await nodosService.cambiarModoPruebaNodo(NODO_REDES.id, { activar: true, actor: 'Test Fase 3' });

        const pedRedes = await crearPedidoSimuladoPrueba({
            nodoId: NODO_REDES.id,
            slug: NODO_REDES.slug,
            ofertaId: NODO_REDES.ofertaId,
            vecinoNombre: 'Sim Comprador Manso',
            telefono: TEST_TELS[2],
            modalidadEntrega: 'PAQUETERIA_DOMICILIO',
            medioPago: 'TRANSFERENCIA'
        });

        const m1 = await nodosSimulacionService.ejecutarAccionSimuladaPedido(pedRedes.pedido.id, 'APROBAR_PAGO_SIMULADO', { origen: 'ADMIN' });
        assert.strictEqual(m1.pedido.estado_pago, 'CONCILIADO_BANCO_LAMDA');
        assert.strictEqual(m1.pedido.estado_operativo, 'EN_PREPARACION');
        assert.strictEqual(Number(m1.pedido.hito_tracking_actual), 2);

        const m2 = await nodosSimulacionService.ejecutarAccionSimuladaPedido(pedRedes.pedido.id, 'PREPARADO_EN_LAMDA', { origen: 'ADMIN' });
        assert.strictEqual(m2.pedido.estado_operativo, 'EMPAQUETADO_FULFILLMENT');
        assert.strictEqual(Number(m2.pedido.hito_tracking_actual), 3);

        const m3 = await nodosSimulacionService.ejecutarAccionSimuladaPedido(pedRedes.pedido.id, 'DESPACHADO_SIMULADO', { origen: 'ADMIN', costo_flete_lamda: 4200 });
        assert.strictEqual(m3.pedido.estado_operativo, 'DESPACHADO_CORREO');
        assert.strictEqual(Number(m3.pedido.hito_tracking_actual), 4);
        assert.strictEqual(m3.pedido.stock_descontado_fulfillment, false);
        assert.strictEqual(m3.pedido.movimiento_cc_id, null);
        assert.ok(String(m3.despacho?.numero_tracking || '').startsWith('SIM-PAQ-'), 'Debe generar guía ficticia SIM-PAQ-*');
        assert.strictEqual(m3.rotulo_preview?.simulado_sandbox, true);
        assert.ok(String(m3.rotulo_preview?.zpl || '').includes('MODO PRUEBA - SIN VALIDEZ POSTAL'));

        const m4 = await nodosSimulacionService.ejecutarAccionSimuladaPedido(pedRedes.pedido.id, 'RECIBIDO_EN_NODO', { origen: 'ADMIN' });
        assert.strictEqual(m4.pedido.estado_operativo, 'EN_TRANSITO_CORREO');
        assert.strictEqual(Number(m4.pedido.hito_tracking_actual), 5);

        const m5 = await nodosSimulacionService.ejecutarAccionSimuladaPedido(pedRedes.pedido.id, 'ENTREGADO_SIMULADO', { origen: 'ADMIN' });
        assert.strictEqual(Number(m5.pedido.hito_tracking_actual), 6);

        const pvRedes = await nodosService.registrarPostventaClientePorToken(NODO_REDES.slug, pedRedes.pedido.tracking_token, {
            confirmar_recepcion: true,
            calificacion: 5,
            comentario: 'Excelente práctica MANSO'
        });
        assert.strictEqual(pvRedes.postventa.confirmada_por_cliente, true);

        const m6 = await nodosSimulacionService.ejecutarAccionSimuladaPedido(pedRedes.pedido.id, 'SIMULAR_CIERRE_LIQUIDACION', { origen: 'ADMIN' });
        assert.ok(String(m6.liquidacion?.codigo_liquidacion || '').startsWith('SIM-LIQ-FUL-'));
        assert.strictEqual(m6.liquidacion?.es_simulacion, true);
        assert.strictEqual(m6.liquidacion?.movimiento_cc_id, null);

        // Paridad matemática exacta contra calcularResumenCorteFulfillment
        const pedRedesRow = await db.query(
            `SELECT npv.*, npep.costo_envio_cliente AS postal_costo_envio_cliente, npep.costo_flete_lamda AS postal_costo_flete_lamda, COALESCE(npep.cobertura_fiscal_flete, 0) AS postal_cobertura_fiscal_flete
             FROM public.nodos_pedidos_vecinos npv LEFT JOIN public.nodos_pedidos_envios_postales npep ON npep.pedido_id = npv.id
             WHERE npv.id = $1::int`,
            [pedRedes.pedido.id]
        );
        const nodoManso = (await db.query('SELECT * FROM public.nodos_maestro WHERE id = $1::int', [NODO_REDES.id])).rows[0];
        const resumenFulReal = nodosService.calcularResumenCorteFulfillment(pedRedesRow.rows, nodoManso);
        assert.strictEqual(m6.simulador_ganancias.ganancia_neta_gestor, resumenFulReal.utilidad_neta_creador);
        assert.strictEqual(m6.simulador_ganancias.costo_flete_lamda, resumenFulReal.costo_flete_lamda);
        console.log('✅ 3. Perfil REDES (MANSO): hitos 1..6 + SIM-PAQ-* + rótulo ZPL seguro + SIM-LIQ-FUL-* verificados.');

        // =====================================================================
        // BLOQUE 4: Perfil LOCALES (Ágape) — Retiro en Mostrador + Escáner QR (`SIM-NB-*-H1`) + Liquidación
        // =====================================================================
        await nodosService.cambiarModoPruebaNodo(NODO_LOCALES.id, { activar: true, actor: 'Test Fase 3' });

        const pedLocal = await crearPedidoSimuladoPrueba({
            nodoId: NODO_LOCALES.id,
            slug: NODO_LOCALES.slug,
            ofertaId: NODO_LOCALES.ofertaId,
            vecinoNombre: 'Sim Cliente Agape',
            telefono: TEST_TELS[3],
            modalidadEntrega: 'RETIRO_NODO',
            medioPago: 'TRANSFERENCIA'
        });

        await nodosSimulacionService.ejecutarAccionSimuladaPedido(pedLocal.pedido.id, 'APROBAR_PAGO_SIMULADO', { origen: 'GESTOR', nodo_id_restringido: NODO_LOCALES.id });
        await nodosSimulacionService.ejecutarAccionSimuladaPedido(pedLocal.pedido.id, 'PREPARADO_EN_LAMDA', { origen: 'GESTOR', nodo_id_restringido: NODO_LOCALES.id });
        const agRec = await nodosSimulacionService.ejecutarAccionSimuladaPedido(pedLocal.pedido.id, 'RECIBIDO_EN_NODO', { origen: 'GESTOR', nodo_id_restringido: NODO_LOCALES.id });
        assert.strictEqual(agRec.pedido.estado_operativo, 'EN_PODER_GESTOR');

        // Validar escáner QR en mostrador con ambos formatos (`SIM-NB-XXXX-H1` y `LAMDA-RETIRO|...`)
        const qrZplCheck = await nodosService.validarQrRetiroMostradorGestor(NODO_LOCALES.id, {
            qr_data: `${pedLocal.pedido.codigo_pedido}-H1`
        });
        assert.strictEqual(qrZplCheck.puede_entregar, true, 'Escáner ZPL SIM-NB-*-H1 debe habilitar entrega en mostrador');

        const qrAppCheck = await nodosService.validarQrRetiroMostradorGestor(NODO_LOCALES.id, {
            qr_data: `LAMDA-RETIRO|${pedLocal.pedido.codigo_pedido}|${String(pedLocal.pedido.tracking_token).slice(0, 8)}`
        });
        assert.strictEqual(qrAppCheck.puede_entregar, true, 'Escáner LAMDA-RETIRO|SIM-NB-* debe habilitar entrega en mostrador');

        const agEnt = await nodosService.actualizarEstadoEntregaVecinoPorGestor(NODO_LOCALES.id, pedLocal.pedido.id, {
            accion: 'ENTREGADO',
            origen_entrega: 'QR_MOSTRADOR',
            actor: 'Mostrador Ágape'
        });
        assert.strictEqual(agEnt.pedido.estado_operativo, 'ENTREGADO_VECINO');

        const agLiq = await nodosSimulacionService.ejecutarCierreLiquidacionSimuladaNodo(NODO_LOCALES.id, {
            origen: 'GESTOR',
            nodo_id_restringido: NODO_LOCALES.id
        });
        assert.strictEqual(agLiq.cantidad_liquidaciones, 1);
        assert.ok(String(agLiq.liquidaciones[0]?.codigo_liquidacion || '').startsWith('SIM-LIQ-'));
        console.log('✅ 4. Perfil LOCALES (Ágape): retiro en local + validación QR SIM-NB-*-H1 + cierre SIM-LIQ-* verificados.');

        // =====================================================================
        // BLOQUE 5: Propuestas Reales en MODO_PRUEBA (PROP-NB-* y PROP-CMB-*)
        // Descarte sin crear SKU + Aprobación real con habilitación solo al nodo
        // solicitante + Supervivencia garantizada al pasar a ACTIVO
        // =====================================================================
        const ingSugList = await nodosService.obtenerCatalogoIngredientesSolicitablesGestor();
        assert.ok(ingSugList.length > 0, 'Debe existir al menos un ingrediente solicitable');
        let ingIdElegido = Number(ingSugList[0].id);
        let kilosElegido = 0.37;
        for (const ingCand of ingSugList.slice(0, 15)) {
            const exProp = await db.query(
                `SELECT 1 FROM public.nodos_articulos_catalogo
                 WHERE activo = true AND ingrediente_origen_id = $1::int AND ABS(COALESCE(kilos_unidad, 0) - $2) < 0.005
                 UNION ALL
                 SELECT 1 FROM public.nodos_propuestas_fracciones
                 WHERE ingrediente_sugerido_id = $1::int AND ABS(COALESCE(kilos_sugeridos, 0) - $2) < 0.005`,
                [ingCand.id, kilosElegido]
            );
            if (exProp.rowCount === 0) {
                ingIdElegido = Number(ingCand.id);
                break;
            }
        }

        const propFracc = await nodosService.crearPropuestaFraccion({
            nodo_solicitante_id: NODO_VECINOS.id,
            ingrediente_sugerido_id: ingIdElegido,
            kilos_sugeridos: kilosElegido,
            precio_objetivo_vecino: 9900,
            comentario_gestor: 'Fracción ensayo Fase 3',
            tipo_solicitud: 'NUEVA_FRACCION'
        });
        propFraccId = Number(propFracc.id);
        assert.strictEqual(propFracc.es_simulacion, false);
        assert.ok(String(propFracc.codigo_propuesta || '').startsWith('PROP-NB-'));

        // Descartar solicitud de ensayo sin crear SKU en Búnker/Catálogo
        const resDescFracc = await nodosService.anularODescartarPropuestaFraccion(propFraccId, {
            origen: 'ADMIN',
            motivo: 'Peso experimental descartado en Modo Prueba'
        });
        assert.strictEqual(resDescFracc.estado, 'DESCARTADA');
        assert.strictEqual(resDescFracc.articulo_catalogo_id, null);

        // Solicitar un Combo real desde MODO_PRUEBA (PROP-CMB-*)
        const compRes = await db.query(
            `SELECT nac.id AS cat_id, nac.sku_nodo
             FROM public.nodos_articulos_catalogo nac
             JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(nac.sku_nodo))
             WHERE nac.activo = true AND COALESCE(nac.es_combo, false) = false AND COALESCE(ba.es_combo, false) = false
               AND nac.precio_base_nodo_final > 0
             ORDER BY nac.id ASC LIMIT 4`
        );
        assert.ok(compRes.rowCount >= 2, 'Deben existir al menos 2 artículos elegibles para combo');
        const itemsComboPayload = [
            { componente_articulo_id: compRes.rows[0].sku_nodo, cantidad: 4 },
            { componente_articulo_id: compRes.rows[1].sku_nodo, cantidad: 3 }
        ];
        const propCmb = await combosCompuestosService.crearPropuestaComboGestor({
            nodo_solicitante_id: NODO_VECINOS.id,
            items: itemsComboPayload,
            alias_vidriera_sugerido: 'Combo Practica Real Persiste',
            precio_objetivo_vecino: 0
        });
        propComboId = Number(propCmb.id);
        assert.strictEqual(propCmb.es_simulacion, false);
        assert.ok(String(propCmb.codigo_propuesta || '').startsWith('PROP-CMB-'));

        // Verificar que la solicitud real entra en el contador oficial de pendientes de Pizarra
        const escPendRes = await require('../src/produccion/services/nodosGobernanzaEscalableService').obtenerSolicitudesNodosEscalable({ estado: 'PENDIENTE_COTIZACION' });
        assert.ok((escPendRes.propuestas_combos || []).some(c => Number(c.id) === propComboId && c.nodo_modo_prueba === true), 'Combo pedido en MODO_PRUEBA debe entrar al circuito real de Pizarra');

        // Aprobar por circuito real habilitando ÚNICAMENTE al nodo solicitante (Nivel 2) y sin publicar en otros
        const resCmbReal = await combosCompuestosService.cotizarYAprobarCombo({
            propuesta_combo_id: propComboId,
            definicion_combo: 'Mix Cuatro y Tres QA Persiste',
            abreviatura_definicion: 'MQTP9',
            margen_lamda_pct: 25,
            nodos_habilitados_ids: [NODO_VECINOS.id],
            nodos_publicados_ids: [NODO_VECINOS.id]
        });
        const comboSkuAprobado = String(resCmbReal?.sku_oficial || '');
        const comboCatAprobadoId = Number(resCmbReal?.catalogo?.id || 0);
        comboSkuCleanup = comboSkuAprobado;
        comboCatCleanupId = comboCatAprobadoId;
        assert.ok(comboSkuAprobado && comboCatAprobadoId > 0, 'cotizarYAprobarCombo debe aprobar solicitud real hecha en MODO_PRUEBA');

        const ofCmbRes = await db.query(
            `SELECT nodo_id, habilitado_lamda, publicado_tienda
             FROM public.nodos_ofertas_gestor
             WHERE articulo_catalogo_id = $1::int`,
            [comboCatAprobadoId]
        );
        const ofSol = ofCmbRes.rows.find(r => Number(r.nodo_id) === NODO_VECINOS.id);
        const ofOtrosPub = ofCmbRes.rows.filter(r => Number(r.nodo_id) !== NODO_VECINOS.id && (r.habilitado_lamda || r.publicado_tienda));
        assert.ok(ofSol && ofSol.habilitado_lamda === true && ofSol.publicado_tienda === true, 'Combo debe quedar activo/comprable en el nodo solicitante');
        assert.strictEqual(ofOtrosPub.length, 0, 'Combo aprobado para nodo solicitante NO debe habilitarse/publicarse en otros nodos');

        // Verificar que se ve APROBADA y comprable en el portal del nodo en prueba
        const portalGestor = await nodosService.obtenerDatosPortalNodo(NODO_VECINOS.slug, null, { vista: 'gestor' });
        const fraccEnPortal = (portalGestor.propuestas_nodo || []).find(x => Number(x.id) === propFraccId);
        const cmbEnPortal = (portalGestor.propuestas_combos_nodo || []).find(x => Number(x.id) === propComboId);
        assert.strictEqual(fraccEnPortal?.estado, 'DESCARTADA');
        assert.strictEqual(cmbEnPortal?.estado, 'APROBADA');
        assert.strictEqual(cmbEnPortal?.combo_sku_creado, comboSkuAprobado);
        console.log('✅ 5. Propuestas PROP-NB-* y PROP-CMB-* reales en MODO_PRUEBA (descarte + aprobación exclusiva nodo solicitante) verificadas.');

        // =====================================================================
        // BLOQUE 6: Reset MODO_PRUEBA -> ACTIVO (SIM-* purgados, propuestas y combo real PERSISTEN)
        // =====================================================================
        for (const n of [NODO_VECINOS, NODO_REDES, NODO_LOCALES]) {
            const resetRes = await nodosService.cambiarModoPruebaNodo(n.id, {
                activar: false,
                actor: 'Cierre Verificador Fase 3',
                confirmar_purga: true,
                conservar_vecinos_verificados: false
            });
            assert.strictEqual(resetRes.ok, true);
            assert.strictEqual(resetRes.modo_prueba, false);
        }

        // Confirmar que las propuestas y el combo real aprobado SOBREVIVIERON a la purga MODO_PRUEBA -> ACTIVO
        const survRes = await db.query(`
            SELECT
                (SELECT estado FROM public.nodos_propuestas_fracciones WHERE id = $1::int) AS est_fracc,
                (SELECT estado FROM public.nodos_propuestas_combos WHERE id = $2::int) AS est_cmb,
                (SELECT COUNT(*)::int FROM public.nodos_ofertas_gestor WHERE nodo_id = $3::int AND articulo_catalogo_id = $4::int AND publicado_tienda = true) AS of_surv
        `, [propFraccId, propComboId, NODO_VECINOS.id, comboCatAprobadoId]);
        assert.strictEqual(survRes.rows[0].est_fracc, 'DESCARTADA');
        assert.strictEqual(survRes.rows[0].est_cmb, 'APROBADA');
        assert.strictEqual(survRes.rows[0].of_surv, 1, 'Combo aprobado durante MODO_PRUEBA debe sobrevivir intacto al pasar a ACTIVO');

        // Limpiar SKU de prueba del combo para validar paridad matemática exacta vs baseline
        await limpiarComboPruebaFase3();
        propFraccId = null;
        propComboId = null;

        const [
            pedSimRem, canSimRem, liqSimRem, movSimRem, pfSimRem, pcSimRem, otpSimRem
        ] = await Promise.all([
            db.query('SELECT COUNT(*)::int AS c FROM public.nodos_pedidos_vecinos WHERE es_simulacion = true'),
            db.query('SELECT COUNT(*)::int AS c FROM public.nodos_lotes_estacion WHERE es_simulacion = true'),
            db.query('SELECT COUNT(*)::int AS c FROM public.nodos_liquidaciones_lote WHERE es_simulacion = true'),
            db.query('SELECT COUNT(*)::int AS c FROM public.nodos_movimientos_cta_cte WHERE es_simulacion = true'),
            db.query('SELECT COUNT(*)::int AS c FROM public.nodos_propuestas_fracciones WHERE es_simulacion = true'),
            db.query('SELECT COUNT(*)::int AS c FROM public.nodos_propuestas_combos WHERE es_simulacion = true'),
            db.query('SELECT COUNT(*)::int AS c FROM public.nodos_auth_otp WHERE es_simulacion = true')
        ]);
        assert.strictEqual(pedSimRem.rows[0].c, 0);
        assert.strictEqual(canSimRem.rows[0].c, 0);
        assert.strictEqual(liqSimRem.rows[0].c, 0);
        assert.strictEqual(movSimRem.rows[0].c, 0);
        assert.strictEqual(pfSimRem.rows[0].c, 0);
        assert.strictEqual(pcSimRem.rows[0].c, 0);
        assert.strictEqual(otpSimRem.rows[0].c, 0);

        const postGlobal = await capturarBaselineGlobal();
        for (const [k, v] of Object.entries(base)) {
            assert.strictEqual(postGlobal[k], v, `Delta inesperado en ${k}: esperado ${v}, actual ${postGlobal[k]}`);
        }
        console.log('✅ 6. Reset MODO_PRUEBA -> ACTIVO (SIM-* en 0, propuestas/combos reales persistieron) + 0% delta matemático en LAMDA verificado.');
    } finally {
        await new Promise((r) => server.close(r)).catch(() => {});
        for (const n of [NODO_VECINOS, NODO_REDES, NODO_LOCALES]) {
            const origMp = Boolean(modosOrigMap.get(n.id));
            const curRes = await db.query('SELECT COALESCE(modo_prueba, false) AS mp FROM public.nodos_maestro WHERE id = $1::int', [n.id]).catch(() => ({ rows: [] }));
            if (curRes.rows[0]?.mp) {
                await nodosService.cambiarModoPruebaNodo(n.id, {
                    activar: false,
                    actor: 'Finally Cleanup Fase 3',
                    confirmar_purga: true,
                    conservar_vecinos_verificados: false
                }).catch(() => {});
            }
            await db.query('UPDATE public.nodos_maestro SET modo_prueba = $2 WHERE id = $1::int', [n.id, origMp]).catch(() => {});
        }
        await limpiarComboPruebaFase3();
        await db.query('DELETE FROM public.nodos_vecinos WHERE telefono_normalizado = ANY($1::text[])', [TEST_TELS]).catch(() => {});
        await db.query('DELETE FROM public.nodos_propuestas_fracciones WHERE id = ANY($1::int[])', [[propFraccId, propRechazoId].filter(Boolean)]).catch(() => {});
        await db.query('DELETE FROM public.nodos_propuestas_combos WHERE id = ANY($1::int[])', [[propComboId].filter(Boolean)]).catch(() => {});
        await db.end().catch(() => {});
    }
}

run()
    .then(() => {
        console.log('🎉 SUITE E2E FASE 3 MOTOR DE SIMULACIÓN & PROPUESTAS COMPLETADA CON ÉXITO.');
        process.exit(0);
    })
    .catch((err) => {
        console.error('❌ FALLÓ SUITE E2E FASE 3:', err);
        process.exit(1);
    });
