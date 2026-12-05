#!/usr/bin/env node
'use strict';

require('dotenv').config({ path: require('path').resolve(__dirname, '..', '.env') });

const assert = require('assert');
const http = require('http');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');

const ROOT = path.resolve(__dirname, '..');
const db = require('../src/produccion/config/database');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const reservasSqlHelper = require('../src/produccion/utils/reservasStockSqlHelper');
const capitalMercaderiaService = require('../src/facturacion/services/capitalMercaderiaService');

function logOk(msg) {
    console.log(`✅ [E2E] ${msg}`);
}

function logInfo(msg) {
    console.log(`ℹ️ [E2E] ${msg}`);
}

async function isPortOpen(port, host = '127.0.0.1') {
    return new Promise((resolve) => {
        const s = new net.Socket();
        s.setTimeout(600);
        s.on('connect', () => { s.destroy(); resolve(true); });
        s.on('timeout', () => { s.destroy(); resolve(false); });
        s.on('error', () => { s.destroy(); resolve(false); });
        s.connect(port, host);
    });
}

async function waitForPort(port, timeoutMs = 25000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (await isPortOpen(port)) return;
        await new Promise(r => setTimeout(r, 350));
    }
    throw new Error(`Timeout esperando que el puerto ${port} escuche.`);
}

async function ensureService(port, scriptRelPath, spawnedChildren) {
    if (await isPortOpen(port)) {
        logInfo(`Puerto ${port} ya activo (reutilizando).`);
        return;
    }
    logInfo(`Levantando servicio temporal en puerto ${port} (${scriptRelPath})...`);
    const child = spawn(process.execPath, [path.join(ROOT, scriptRelPath)], {
        cwd: ROOT,
        env: { ...process.env, PORT: String(port) },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    spawnedChildren.push({ port, child });
    child.stderr.on('data', (d) => {
        const txt = String(d || '').trim();
        if (txt && /Error|EADDRINUSE/i.test(txt)) {
            console.warn(`[port:${port} stderr] ${txt.slice(0, 300)}`);
        }
    });
    await waitForPort(port, 30000);
    logInfo(`Puerto ${port} listo.`);
}

async function fetchJson(url, options = {}) {
    const u = new URL(url);
    return new Promise((resolve, reject) => {
        const method = String(options.method || 'GET').toUpperCase();
        const headers = { ...(options.headers || {}) };
        const bodyStr = options.body !== undefined && options.body !== null ? String(options.body) : null;
        if (bodyStr && !headers['Content-Length'] && !headers['content-length']) {
            headers['Content-Length'] = Buffer.byteLength(bodyStr, 'utf8');
        }
        const req = http.request({
            hostname: u.hostname,
            port: u.port ? Number(u.port) : 80,
            path: u.pathname + u.search,
            method,
            headers
        }, (res) => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let json = null;
                try { json = JSON.parse(text); } catch (_) { json = { raw: text }; }
                resolve({ status: res.statusCode || 0, ok: res.statusCode >= 200 && res.statusCode < 300, data: json });
            });
        });
        req.on('error', reject);
        if (bodyStr) req.write(bodyStr);
        req.end();
    });
}

async function queryReservaSku(sku) {
    const key = String(sku || '').trim().toUpperCase();
    const map = await reservasSqlHelper.obtenerMapaStockDisponibleNetoPorSku(db, [key]);
    return Number(map.get(key)?.stock_reservado || 0);
}

async function limpiarRegistrosPrueba(tracker) {
    const pedIds = Array.from(new Set(tracker.pedidoIds)).filter(Boolean);
    const presIds = Array.from(new Set(tracker.presupuestoIds)).filter(Boolean);
    const vecIds = Array.from(new Set(tracker.vecinoIds)).filter(Boolean);

    if (pedIds.length > 0) {
        const extraPres = await db.query(
            `SELECT presupuesto_id_local, lote_canasto_id FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])`,
            [pedIds]
        );
        for (const r of extraPres.rows) {
            if (r.presupuesto_id_local) presIds.push(Number(r.presupuesto_id_local));
            if (r.lote_canasto_id) tracker.loteIds.push(Number(r.lote_canasto_id));
        }

        await db.query('DELETE FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id = ANY($1::int[])', [pedIds]);
        await db.query('DELETE FROM public.nodos_movimientos_cta_cte WHERE pedido_vecino_id = ANY($1::int[])', [pedIds]);
        const delCcMovs = await db.query(
            `DELETE FROM public.factura_cuenta_corriente_movimientos
             WHERE metadatos->>'pedido_id' = ANY($1::text[])
             RETURNING cuenta_corriente_id`,
            [pedIds.map(String)]
        );
        const touchedCcIds = Array.from(new Set(delCcMovs.rows.map(r => Number(r.cuenta_corriente_id)).filter(Boolean)));
        for (const ccId of touchedCcIds) {
            const ccInfo = await db.query('SELECT saldo_apertura FROM public.factura_cuentas_corrientes WHERE id = $1::int LIMIT 1', [ccId]);
            let saldoAc = ccInfo.rows.length > 0 ? Number(ccInfo.rows[0].saldo_apertura || 0) : 0;
            const movs = await db.query(
                `SELECT id, tipo_movimiento, monto FROM public.factura_cuenta_corriente_movimientos WHERE cuenta_corriente_id = $1::int ORDER BY fecha_movimiento ASC, id ASC`,
                [ccId]
            );
            for (const m of movs.rows) {
                const amt = Number(m.monto || 0);
                saldoAc += m.tipo_movimiento === 'DEBITO' ? amt : (m.tipo_movimiento === 'CREDITO' ? -amt : 0);
                saldoAc = Number(saldoAc.toFixed(2));
                await db.query('UPDATE public.factura_cuenta_corriente_movimientos SET saldo_resultante = $1 WHERE id = $2::int', [saldoAc, m.id]);
            }
            await db.query('UPDATE public.factura_cuentas_corrientes SET saldo = $1, actualizada_en = NOW() WHERE id = $2::int', [saldoAc, ccId]);
        }
        await db.query(`DELETE FROM public.nodos_alias_vecinos_aprendidos WHERE titular_normalizado = 'JUAN E2E TEST'`);
        await db.query('DELETE FROM public.nodos_pedidos_cobros_banco WHERE pedido_id = ANY($1::int[])', [pedIds]);
        await db.query('DELETE FROM public.nodos_pedidos_avisos_pago WHERE pedido_id = ANY($1::int[])', [pedIds]);
        await db.query('DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = ANY($1::int[])', [pedIds]);
        await db.query('DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = ANY($1::int[])', [pedIds]);
        await db.query('DELETE FROM public.nodos_pedidos_items WHERE pedido_id = ANY($1::int[])', [pedIds]);
        await db.query('DELETE FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])', [pedIds]);
    }

    const uniquePres = Array.from(new Set(presIds)).filter(Boolean);
    if (uniquePres.length > 0) {
        await db.query('DELETE FROM public.presupuestos_detalles WHERE id_presupuesto = ANY($1::int[])', [uniquePres]);
        await db.query('DELETE FROM public.presupuestos WHERE id = ANY($1::int[])', [uniquePres]);
    }

    for (const vid of Array.from(new Set(vecIds)).filter(Boolean)) {
        const rem = await db.query('SELECT COUNT(*)::int AS c FROM public.nodos_pedidos_vecinos WHERE vecino_id = $1::int', [vid]);
        if (Number(rem.rows[0]?.c || 0) === 0) {
            await db.query('DELETE FROM public.nodos_vecinos_movimientos_cc WHERE vecino_id = $1::int', [vid]);
            await db.query('DELETE FROM public.nodos_vecinos WHERE id = $1::int', [vid]);
        }
    }

    await nodosService.sincronizarCanastosEstacionNodos().catch(() => {});
}

async function run() {
    assert.strictEqual(process.env.DB_NAME, 'etiquetas_pruebas', 'Solo se puede ejecutar contra etiquetas_pruebas');
    assert.strictEqual(process.env.LAMDA_MODO_LABORATORIO, 'true', 'Requiere LAMDA_MODO_LABORATORIO=true');

    await nodosService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });

    const baselineR0Res = await db.query(`
        SELECT COUNT(*)::int AS cnt,
               COALESCE(SUM(precio_final), 0)::text AS sum_precio,
               COUNT(*) FILTER (WHERE disponible = true)::text AS disp
        FROM public.bunker_lista_articulos
        WHERE lista_id <> 8
    `);
    const baselineR0 = baselineR0Res.rows[0];
    logInfo(`Baseline Regla N°0: cnt=${baselineR0.cnt}, sum_precio=${baselineR0.sum_precio}, disp=${baselineR0.disp}`);

    const spawnedChildren = [];
    const tracker = { pedidoIds: [], presupuestoIds: [], vecinoIds: [], loteIds: [] };
    let paraisoOrig = null;
    let ofertaOrig = null;

    try {
        await ensureService(3002, 'src/produccion/app.js', spawnedChildren);
        await ensureService(3003, 'src/presupuestos/app.js', spawnedChildren);
        await ensureService(3004, 'src/facturacion/app.js', spawnedChildren);

        // Obtener nodo Paraíso y una oferta activa para pruebas
        const paraisoRes = await db.query(`SELECT * FROM public.nodos_maestro WHERE LOWER(slug) = 'paraiso' LIMIT 1`);
        assert.strictEqual(paraisoRes.rows.length, 1, 'Debe existir el nodo paraiso en etiquetas_pruebas');
        paraisoOrig = paraisoRes.rows[0];
        const gestorToken = paraisoOrig.gestor_token || (await nodosService.generarGestorTokenNodo(paraisoOrig.id));

        const portalData = await nodosService.obtenerDatosPortalNodo('paraiso', null, { vista: 'gestor' });
        const todasOfertas = Array.isArray(portalData.todas_ofertas_gestor) ? portalData.todas_ofertas_gestor : [];
        const ofertas = (Array.isArray(portalData.ofertas_publicadas) && portalData.ofertas_publicadas.length > 0)
            ? portalData.ofertas_publicadas
            : todasOfertas.filter(o => o.habilitado_lamda !== false);
        assert.ok(ofertas.length > 0, 'Paraíso debe tener ofertas activas en laboratorio');
        const ofertaTest = ofertas.find(o => o.habilitado_lamda !== false && !o.es_combo && Number(o.precio_venta_vecino) > 0)
            || ofertas.find(o => o.habilitado_lamda !== false && Number(o.precio_venta_vecino) > 0)
            || ofertas[0];
        const ofertaAlt = ofertas.find(o => Number(o.oferta_id || o.id) !== Number(ofertaTest.oferta_id || ofertaTest.id) && o.habilitado_lamda !== false && !o.es_combo)
            || ofertas.find(o => Number(o.oferta_id || o.id) !== Number(ofertaTest.oferta_id || ofertaTest.id) && o.habilitado_lamda !== false)
            || ofertaTest;
        const ofertaIdTest = Number(ofertaTest.oferta_id || ofertaTest.id);
        const skuTest = String(ofertaTest.sku_nodo || '').trim();
        const ofertaDbRes = await db.query('SELECT * FROM public.nodos_ofertas_gestor WHERE id = $1::int LIMIT 1', [ofertaIdTest]);
        ofertaOrig = ofertaDbRes.rows[0];

        // =====================================================================
        // BLOQUE 1: Host público (tienda.lamdaser.com), Switch Ofertas y Candado Nivel 2
        // =====================================================================
        logInfo('Ejecutando Bloque 1: Host público + Switch de ofertas + Candado Nivel 2...');
        const pubHeaders = {
            'Host': 'tienda.lamdaser.com',
            'X-Nodo-Gestor-Token': gestorToken,
            'Content-Type': 'application/json'
        };

        // 1A) Switch grupos/publicacion en Host público -> HTTP 200 (cero rebote 403)
        const claveBaseTest = String(ofertaTest.clave_producto_base || todasOfertas.find(o => Number(o.oferta_id || o.id) === ofertaIdTest)?.clave_producto_base || '').trim();
        assert.ok(claveBaseTest, 'La oferta de prueba debe tener clave_producto_base');
        const payloadApagar = {
            clave_producto_base: claveBaseTest,
            publicado_tienda: false
        };

        const swOff = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/gestor/${paraisoOrig.id}/grupos/publicacion`, {
            method: 'PATCH',
            headers: pubHeaders,
            body: JSON.stringify(payloadApagar)
        });
        assert.strictEqual(swOff.status, 200, `PATCH /grupos/publicacion debe responder 200 en host público (fue ${swOff.status})`);

        const swOn = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/gestor/${paraisoOrig.id}/grupos/publicacion`, {
            method: 'PATCH',
            headers: pubHeaders,
            body: JSON.stringify({ ...payloadApagar, publicado_tienda: true })
        });
        assert.strictEqual(swOn.status, 200, 'Reactivación de grupo/oferta debe responder 200');

        // 1B) PATCH /ofertas-gestor/:id debe seguir 403 en host público
        const patchDirectBlocked = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/ofertas-gestor/${ofertaIdTest}`, {
            method: 'PATCH',
            headers: pubHeaders,
            body: JSON.stringify({ habilitado_lamda: false })
        });
        assert.strictEqual(patchDirectBlocked.status, 403, 'PATCH /ofertas-gestor/:id debe seguir bloqueado 403 en host público');

        // 1C) Rutas internas de comunicaciones deben responder 403 en host público
        const commBlocked = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/comunicaciones/pedido/1/aviso-pago-contexto`, {
            method: 'GET',
            headers: { 'Host': 'tienda.lamdaser.com' }
        });
        assert.strictEqual(commBlocked.status, 403, 'Rutas internas de comunicaciones deben quedar bloqueadas 403 en host público');

        // 1D) Candado Nivel 2: si TODAS las variantes tienen habilitado_lamda=false, bloquear publicación (409)
        const idsGrupoNivel2 = todasOfertas
            .filter(o => String(o.clave_producto_base || '') === claveBaseTest)
            .map(o => Number(o.oferta_id || o.id));
        if (!idsGrupoNivel2.includes(ofertaIdTest)) idsGrupoNivel2.push(ofertaIdTest);
        const prevHabilitadoRows = (await db.query('SELECT id, habilitado_lamda, publicado_tienda FROM public.nodos_ofertas_gestor WHERE id = ANY($1::int[])', [idsGrupoNivel2])).rows;
        try {
            await db.query('UPDATE public.nodos_ofertas_gestor SET habilitado_lamda = false, publicado_tienda = false WHERE id = ANY($1::int[])', [idsGrupoNivel2]);
            const tryActivarBloq = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/gestor/${paraisoOrig.id}/grupos/publicacion`, {
                method: 'PATCH',
                headers: pubHeaders,
                body: JSON.stringify({ ...payloadApagar, oferta_ids: idsGrupoNivel2, publicado_tienda: true })
            });
            assert.strictEqual(tryActivarBloq.status, 409, `Activar grupo bloqueado por LAMDA debe devolver 409 (fue ${tryActivarBloq.status})`);
        } finally {
            for (const rPrev of prevHabilitadoRows) {
                await db.query('UPDATE public.nodos_ofertas_gestor SET habilitado_lamda = $2, publicado_tienda = $3 WHERE id = $1::int', [rPrev.id, rPrev.habilitado_lamda, rPrev.publicado_tienda]);
            }
        }
        logOk('Bloque 1 verificado al 100%');

        // =====================================================================
        // BLOQUE 2: Standby Transferencia + Corte + Reprogramación + Aviso + Monitor Patrimonial
        // =====================================================================
        logInfo('Ejecutando Bloque 2: Standby Transferencia, Corte, Pago Tardío y Monitor Patrimonial...');
        const stockResAntes = await queryReservaSku(skuTest);
        const capBefore = await capitalMercaderiaService.calcularMonitorVivoCapital(db);
        const bolsillo5Antes = Number(capBefore.bolsillos?.b5_mercaderia_ruta?.valor ?? capBefore.bolsillos?.mercaderia_en_camino?.valor ?? capBefore.resumen?.total_activo ?? 0);
        const totalPatrimonioAntes = Number(capBefore.resumen?.patrimonio_neto ?? capBefore.total_patrimonio ?? 0);

        const pedTrfResp = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/tienda/paraiso/pedido`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                vecino_nombre: 'Juan Prueba Standby',
                vecino_telefono: '2216009901',
                modalidad_entrega: 'ENVIO_BARRIAL',
                tipo_domicilio: 'DEPTO',
                domicilio_calle: 'Calle 19',
                domicilio_altura: '489',
                domicilio_piso_depto: '3B',
                domicilio_entrecalles: '489 y 490',
                domicilio_referencia: 'Porton blanco',
                medio_pago: 'TRANSFERENCIA',
                items: [{ oferta_id: ofertaIdTest, cantidad: 2 }]
            })
        });
        assert.strictEqual(pedTrfResp.status, 200, `Pedido TRANSFERENCIA falló: ${JSON.stringify(pedTrfResp.data)}`);
        const pedTrf = pedTrfResp.data.pedido;
        tracker.pedidoIds.push(Number(pedTrf.id));
        if (pedTrf.vecino_id) tracker.vecinoIds.push(Number(pedTrf.vecino_id));

        const pedTrfDb = (await db.query('SELECT * FROM public.nodos_pedidos_vecinos WHERE id = $1::int', [pedTrf.id])).rows[0];
        assert.ok(pedTrfDb.presupuesto_id_local, 'Pedido TRANSFERENCIA debe crear presupuesto_id_local de inmediato');
        assert.ok(pedTrfDb.fecha_corte_ciclo_at, 'Debe persistir fecha_corte_ciclo_at del ciclo');
        assert.strictEqual(pedTrfDb.domicilio_calle, 'Calle 19');
        assert.strictEqual(pedTrfDb.domicilio_entrecalles, '489 y 490');
        assert.strictEqual(pedTrfDb.domicilio_referencia, 'Porton blanco');
        tracker.presupuestoIds.push(Number(pedTrfDb.presupuesto_id_local));

        const presMirror = (await db.query('SELECT * FROM public.presupuestos WHERE id = $1::int', [pedTrfDb.presupuesto_id_local])).rows[0];
        assert.strictEqual(presMirror.estado, 'Standby');
        assert.strictEqual(presMirror.secuencia, 'Standby');
        assert.strictEqual(presMirror.estado_logistico, 'ESPERANDO_TRANSFERENCIA');
        assert.strictEqual(presMirror.activo, true);

        // Reserva de stock 1x exacta (sin doble conteo)
        const stockResDurante = await queryReservaSku(skuTest);
        assert.ok(Math.abs((stockResDurante - stockResAntes) - 2) < 0.01, `Stock reservado esperado +2, fue +${stockResDurante - stockResAntes}`);

        // Invariancia Monitor Patrimonial ($0.00 delta)
        const capDurante = await capitalMercaderiaService.calcularMonitorVivoCapital(db);
        const bolsillo5Durante = Number(capDurante.bolsillos?.b5_mercaderia_ruta?.valor ?? capDurante.bolsillos?.mercaderia_en_camino?.valor ?? capDurante.resumen?.total_activo ?? 0);
        const totalPatrimonioDurante = Number(capDurante.resumen?.patrimonio_neto ?? capDurante.total_patrimonio ?? 0);
        assert.ok(Math.abs(bolsillo5Durante - bolsillo5Antes) < 0.01, `Monitor Patrimonial Bolsillo 5 derivó: ${bolsillo5Durante - bolsillo5Antes}`);
        assert.ok(Math.abs(totalPatrimonioDurante - totalPatrimonioAntes) < 0.01, `Monitor Patrimonial Total derivó: ${totalPatrimonioDurante - totalPatrimonioAntes}`);

        // Bloqueos 409 en ERP (:3003 y :3002) para no armar pedido en Standby
        const erpUnlock3003 = await fetchJson(`http://127.0.0.1:3003/api/presupuestos/${presMirror.id}/estado`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ estado: 'Presupuesto/Orden', secuencia: 'Imprimir' })
        });
        assert.strictEqual(erpUnlock3003.status, 409, `ERP :3003 no debe permitir sacar de Standby transferencia impaga (fue ${erpUnlock3003.status})`);

        const erpSec3002 = await fetchJson(`http://127.0.0.1:3002/api/produccion/actualizar-secuencia`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ presupuestos_ids: [String(presMirror.id)], nueva_secuencia: 'Armar_Pedido' })
        });
        assert.strictEqual(erpSec3002.status, 409, `ERP :3002 /actualizar-secuencia debe devolver 409 en Standby (fue ${erpSec3002.status})`);

        // Simular vencimiento de corte y ejecutar liberarReservasVencidasNodos()
        await db.query(
            `UPDATE public.nodos_pedidos_vecinos
             SET fecha_corte_ciclo_at = NOW() - INTERVAL '2 hours',
                 reserva_stock_expira_at = NOW() - INTERVAL '2 hours',
                 fecha_entrega_label = 'Ciclo Test Vencido (01/01)'
             WHERE id = $1::int`,
            [pedTrf.id]
        );
        const vencRes = await nodosService.liberarReservasVencidasNodos();
        assert.ok(vencRes.pedidos.some(p => Number(p.id) === Number(pedTrf.id)), 'liberarReservasVencidasNodos debe capturar pedido vencido');

        const pedVencDb = (await db.query('SELECT * FROM public.nodos_pedidos_vecinos WHERE id = $1::int', [pedTrf.id])).rows[0];
        assert.strictEqual(pedVencDb.ciclo_vencido_sin_pago, true);
        assert.strictEqual(pedVencDb.reserva_stock_estado, 'EXPIRADA');
        const presVenc = (await db.query('SELECT * FROM public.presupuestos WHERE id = $1::int', [pedTrfDb.presupuesto_id_local])).rows[0];
        assert.strictEqual(presVenc.estado_logistico, 'CORTE_VENCIDO_SIN_PAGO');
        assert.strictEqual(presVenc.secuencia, 'Standby');

        const stockResVencido = await queryReservaSku(skuTest);
        assert.ok(Math.abs(stockResVencido - stockResAntes) < 0.01, 'Al vencer el corte, la reserva temporal debe caer a 0x');

        // Aviso de Pago Marca Blanca (motor :3004 con protección de Laboratorio)
        const ctxAviso = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/comunicaciones/pedido/${pedTrf.id}/aviso-pago-contexto`);
        assert.strictEqual(ctxAviso.status, 200);
        assert.strictEqual(ctxAviso.data.ok, true);
        assert.ok(!/\blamda\b/i.test(String(ctxAviso.data.marca_blanca?.nombre_marca || '')), 'Nombre de marca blanca no debe mencionar LAMDA');

        const sendAviso = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/comunicaciones/pedido/${pedTrf.id}/aviso-pago-enviar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                enviar_whatsapp: true,
                telefonos: ['5492216615746'],
                asunto: ctxAviso.data.asunto_sugerido,
                mensaje: ctxAviso.data.mensaje_sugerido
            })
        });
        assert.strictEqual(sendAviso.status, 200, `Envío aviso pago laboratorio falló: ${JSON.stringify(sendAviso.data)}`);
        assert.strictEqual(sendAviso.data.ok, true);
        const chkAvisoDb = (await db.query('SELECT ultimo_aviso_corte_enviado_at FROM public.nodos_pedidos_vecinos WHERE id = $1::int', [pedTrf.id])).rows[0];
        assert.ok(chkAvisoDb.ultimo_aviso_corte_enviado_at, 'Debe registrar timestamp ultimo_aviso_corte_enviado_at');

        // Pago tardío posterior al corte -> reprogramación automática al próximo ciclo abierto
        await nodosService.conciliarPagoPedidoVecino(pedTrf.id, {
            medio_pago: 'TRANSFERENCIA',
            monto_aplicado: Number(pedTrfDb.total_vecino),
            titular_transferencia: 'JUAN E2E TEST',
            comprobante_referencia: 'TRF-E2E-TARDIO'
        });
        const pedReprog = (await db.query('SELECT * FROM public.nodos_pedidos_vecinos WHERE id = $1::int', [pedTrf.id])).rows[0];
        assert.strictEqual(pedReprog.ciclo_vencido_sin_pago, false);
        assert.strictEqual(pedReprog.reprogramado_de_fecha_label, 'Ciclo Test Vencido (01/01)');
        assert.notStrictEqual(pedReprog.fecha_entrega_label, 'Ciclo Test Vencido (01/01)');
        assert.strictEqual(pedReprog.estado_pago, 'CONCILIADO_BANCO_LAMDA');

        const presReprog = (await db.query('SELECT * FROM public.presupuestos WHERE id = $1::int', [pedReprog.presupuesto_id_local])).rows[0];
        assert.notStrictEqual(presReprog.estado, 'Standby');
        assert.notStrictEqual(presReprog.secuencia, 'Standby');

        const stockResConciliado = await queryReservaSku(skuTest);
        assert.ok(Math.abs((stockResConciliado - stockResAntes) - 2) < 0.01, 'Al conciliar pago tardío debe reservar 1x exacto (+2)');

        // Backfill idempotente
        const backfillRes = await nodosService.sincronizarPedidosStandbyExistentes();
        assert.strictEqual(backfillRes.ok, true);
        logOk('Bloque 2 verificado al 100%');

        // =====================================================================
        // BLOQUE 3: Edición, Suspensión, Cambio a Efectivo, Cancelación + Ledger
        // =====================================================================
        logInfo('Ejecutando Bloque 3: Máquina de Estados Vecino/Gestor y Libro Mayor...');
        // Asegurar efectivo habilitado en Paraíso temporalmente para probar cambio a efectivo
        await db.query(
            `UPDATE public.nodos_maestro SET cobro_efectivo_entrega = true, permitir_transferencia = true WHERE id = $1::int`,
            [paraisoOrig.id]
        );

        const ped3Resp = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/tienda/paraiso/pedido`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                vecino_nombre: 'Ana Prueba Edicion',
                vecino_telefono: '2216009902',
                modalidad_entrega: 'ENVIO_BARRIAL',
                tipo_domicilio: 'CASA',
                domicilio_calle: 'Calle 50',
                domicilio_altura: '1234',
                medio_pago: 'TRANSFERENCIA',
                items: [{ oferta_id: ofertaIdTest, cantidad: 1 }]
            })
        });
        assert.strictEqual(ped3Resp.status, 200);
        const ped3 = ped3Resp.data.pedido;
        tracker.pedidoIds.push(Number(ped3.id));
        if (ped3.presupuesto_id_local) tracker.presupuestoIds.push(Number(ped3.presupuesto_id_local));
        if (ped3.vecino_id) tracker.vecinoIds.push(Number(ped3.vecino_id));

        // 3A) Vecino edita cantidades 1 -> 3 en Standby impago
        const vecEditResp = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/tienda/paraiso/pedidos/${encodeURIComponent(ped3.tracking_token)}/editar`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                tracking_token: ped3.tracking_token,
                items: [{ oferta_id: ofertaIdTest, cantidad: 3 }]
            })
        });
        assert.strictEqual(vecEditResp.status, 200, `Vecino edit falló: ${JSON.stringify(vecEditResp.data)}`);
        const detPres3 = (await db.query('SELECT cantidad::numeric AS c FROM public.presupuestos_detalles WHERE id_presupuesto = $1::int', [vecEditResp.data.pedido.presupuesto_id_local])).rows;
        assert.strictEqual(Number(detPres3[0]?.c || 0), 3, 'presupuestos_detalles debe reflejar la nueva cantidad 3');

        // Verificar cuadratura exacta del saldo de la subcuenta vecino
        const vecBal3 = (await db.query('SELECT saldo_actual::numeric AS s FROM public.nodos_vecinos WHERE id = $1::int', [ped3.vecino_id])).rows[0];
        assert.ok(Math.abs(Number(vecBal3.s) - Number(vecEditResp.data.pedido.total_vecino)) < 0.01, 'Subcuenta vecino debe reflejar total editado exacto');

        // 3B) Vecino cambia a Efectivo
        const vecSwCash = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/tienda/paraiso/pedidos/${encodeURIComponent(ped3.tracking_token)}/cambiar-medio-pago`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tracking_token: ped3.tracking_token, nuevo_medio_pago: 'EFECTIVO' })
        });
        assert.strictEqual(vecSwCash.status, 200);
        assert.strictEqual(vecSwCash.data.pedido.medio_pago, 'EFECTIVO');
        const pres3Cash = (await db.query('SELECT estado, secuencia FROM public.presupuestos WHERE id = $1::int', [vecSwCash.data.pedido.presupuesto_id_local])).rows[0];
        assert.notStrictEqual(pres3Cash.estado, 'Standby', 'Al pasar a Efectivo debe salir de Standby');

        // 3C) Gestor suspende y reanuda
        const suspResp = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/gestor/${paraisoOrig.id}/pedidos/${ped3.id}/suspender`, {
            method: 'POST',
            headers: pubHeaders,
            body: JSON.stringify({ motivo: 'Cliente pidió esperar a la semana próxima' })
        });
        assert.strictEqual(suspResp.status, 200);
        assert.strictEqual(suspResp.data.pedido.estado_operativo, 'SUSPENDIDO_NODO');
        const pres3Susp = (await db.query('SELECT estado, secuencia, estado_logistico FROM public.presupuestos WHERE id = $1::int', [vecSwCash.data.pedido.presupuesto_id_local])).rows[0];
        assert.strictEqual(pres3Susp.estado, 'Standby');
        assert.strictEqual(pres3Susp.estado_logistico, 'SUSPENDIDO_NODO');

        const lockSusp = await fetchJson(`http://127.0.0.1:3002/api/produccion/actualizar-secuencia`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ presupuestos_ids: [String(vecSwCash.data.pedido.presupuesto_id_local)], nueva_secuencia: 'Imprimir' })
        });
        assert.strictEqual(lockSusp.status, 409, 'Pedido pausado no puede enviarse a Imprimir');

        const reanResp = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/gestor/${paraisoOrig.id}/pedidos/${ped3.id}/reanudar`, {
            method: 'POST',
            headers: pubHeaders,
            body: JSON.stringify({})
        });
        assert.strictEqual(reanResp.status, 200);
        assert.strictEqual(reanResp.data.pedido.estado_operativo, 'CONFIRMADO_VECINO');

        // 3D) Caso crítico: edición a la baja sobre pedido Transferencia YA conciliado -> bloqueado para Vecino, permitido para Gestor con reintegro pendiente
        const vecDenyEditPaid = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/tienda/paraiso/pedidos/${encodeURIComponent(pedTrf.tracking_token)}/editar`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tracking_token: pedTrf.tracking_token, items: [{ oferta_id: ofertaIdTest, cantidad: 1 }] })
        });
        assert.strictEqual(vecDenyEditPaid.status, 409, 'Vecino NO puede editar pedido ya conciliado');

        const gestEditPaid = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/gestor/${paraisoOrig.id}/pedidos/${pedTrf.id}/editar`, {
            method: 'PUT',
            headers: pubHeaders,
            body: JSON.stringify({ items: [{ oferta_id: ofertaIdTest, cantidad: 1 }] })
        });
        assert.strictEqual(gestEditPaid.status, 200, `Gestor edit en pedido conciliado falló: ${JSON.stringify(gestEditPaid.data)}`);
        assert.ok(Number(gestEditPaid.data.reintegro_pendiente_monto) > 0, 'Debe registrar reintegro_pendiente_monto exacto tras reducción de transferencia pagada');
        const vecPaidSaldo = (await db.query('SELECT saldo_actual::numeric AS s FROM public.nodos_vecinos WHERE id = $1::int', [pedTrf.vecino_id])).rows[0];
        assert.ok(Math.abs(Number(vecPaidSaldo.s) + Number(gestEditPaid.data.reintegro_pendiente_monto)) < 0.05, 'Saldo subcuenta vecino debe reflejar saldo a favor negativo exacto');

        // 3E) Bloqueo duro al entrar en ARMADO_EN_CANASTO / Pedido_Listo para AMBOS (Vecino y Gestor)
        await db.query(`UPDATE public.nodos_pedidos_vecinos SET estado_operativo = 'ARMADO_EN_CANASTO', fecha_armado_bolsa = NOW() WHERE id = $1::int`, [ped3.id]);
        const vecLockArm = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/tienda/paraiso/pedidos/${encodeURIComponent(ped3.tracking_token)}/cancelar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tracking_token: ped3.tracking_token })
        });
        assert.strictEqual(vecLockArm.status, 409, 'Bloqueo 409 al cancelar vecino luego de armado');
        const gestLockArm = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/gestor/${paraisoOrig.id}/pedidos/${ped3.id}/editar`, {
            method: 'PUT',
            headers: pubHeaders,
            body: JSON.stringify({ items: [{ oferta_id: Number(ofertaAlt.oferta_id), cantidad: 1 }] })
        });
        assert.strictEqual(gestLockArm.status, 409, 'Bloqueo 409 al editar gestor luego de armado');

        // 3F) Cancelación limpia por vecino antes de armado
        const ped5Resp = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/tienda/paraiso/pedido`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                vecino_nombre: 'Carlos Prueba Cancel',
                vecino_telefono: '2216009903',
                modalidad_entrega: 'ENVIO_BARRIAL',
                tipo_domicilio: 'LOCAL',
                domicilio_calle: 'Calle 7',
                domicilio_altura: '900',
                medio_pago: 'TRANSFERENCIA',
                items: [{ oferta_id: ofertaIdTest, cantidad: 1 }]
            })
        });
        const ped5 = ped5Resp.data.pedido;
        tracker.pedidoIds.push(Number(ped5.id));
        if (ped5.presupuesto_id_local) tracker.presupuestoIds.push(Number(ped5.presupuesto_id_local));
        if (ped5.vecino_id) tracker.vecinoIds.push(Number(ped5.vecino_id));

        const vecCancelOk = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/tienda/paraiso/pedidos/${encodeURIComponent(ped5.tracking_token)}/cancelar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tracking_token: ped5.tracking_token })
        });
        assert.strictEqual(vecCancelOk.status, 200);
        const pres5Cancel = (await db.query('SELECT activo, estado FROM public.presupuestos WHERE id = $1::int', [ped5.presupuesto_id_local])).rows[0];
        assert.strictEqual(pres5Cancel.activo, false);
        assert.strictEqual(pres5Cancel.estado, 'Anulado');
        logOk('Bloque 3 verificado al 100%');

        // =====================================================================
        // BLOQUE 4: Gobierno de Servicios + Wizard Dinámico + Domicilio 1:1 + Puppeteer 390x844
        // =====================================================================
        logInfo('Ejecutando Bloque 4: Config servicios/pagos + Puppeteer móvil 390x844...');
        const cfgPut = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/gestor/${paraisoOrig.id}/config-logistica`, {
            method: 'PUT',
            headers: pubHeaders,
            body: JSON.stringify({
                permitir_retiro_nodo: true,
                permitir_reparto_propio: true,
                permitir_envio_barrial: true,
                permitir_transferencia: true,
                cobro_efectivo_entrega: true,
                config_retiro_local: {
                    nombre_punto: 'Paraíso Punto Test',
                    direccion_corta: 'Calle 14 e/ 489 y 490',
                    dias_atencion: 'Lunes a Viernes',
                    horario_atencion: '20:00 a 22:00 hs',
                    referencias_mostrador: 'Timbre rojo'
                }
            })
        });
        assert.strictEqual(cfgPut.status, 200, `Configuración servicios gestor falló: ${JSON.stringify(cfgPut.data)}`);
        assert.strictEqual(cfgPut.data.nodo.permitir_retiro_nodo, true);
        assert.strictEqual(cfgPut.data.nodo.config_retiro_local?.horario_atencion, '20:00 a 22:00 hs');

        // Verificación UI móvil Puppeteer 390x844
        const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
        const pageErrors = [];
        const consoleErrors = [];
        const failedResponses = [];
        try {
            const page = await browser.newPage();
            await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
            page.on('pageerror', (e) => pageErrors.push(e.message));
            page.on('console', (msg) => {
                if (msg.type() === 'error') consoleErrors.push(msg.text());
            });
            page.on('response', (res) => {
                if (res.status() >= 400) failedResponses.push(`${res.status()} ${res.url()}`);
            });

            // Inyectar localStorage heredado sucio ("Casa · Casa · 489 y 490") antes de navegar
            await page.evaluateOnNewDocument(() => {
                localStorage.setItem('nodo_identidad_vecino_paraiso', JSON.stringify({
                    nombre_completo: 'Martin Prueba',
                    telefono_display: '221 661-5746',
                    direccion_calle: 'Casa · 19 489',
                    entrecalles_referencia: 'Casa · Casa · 489 y 490'
                }));
            });

            await page.goto('http://127.0.0.1:3002/tienda/paraiso', { waitUntil: 'networkidle2', timeout: 30000 });
            await page.waitForSelector('.tienda-fam-head:not([disabled]), .btn-add', { timeout: 10000 });
            if (!(await page.$('.btn-add'))) {
                const famHead = await page.$('.tienda-fam-head:not([disabled])');
                if (famHead) await famHead.click();
                await page.waitForSelector('.tienda-subrama-head, .tienda-prod-head, .btn-add', { timeout: 5000 });
                const subClosed = await page.$('.tienda-subrama-head[aria-expanded="false"]');
                if (subClosed) await subClosed.click();
                const prodHead = await page.$('.tienda-prod-acc[data-open="false"] .tienda-prod-head');
                if (prodHead) await prodHead.click();
            }
            await page.waitForSelector('.btn-add', { timeout: 10000 });

            const overflowInicial = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
            assert.strictEqual(overflowInicial, false, 'Tienda móvil 390x844 no debe tener desborde horizontal');

            await page.click('.btn-add');
            await page.waitForFunction(() => Number(document.getElementById('bnav-cart-badge')?.innerText || 0) > 0, { timeout: 5000 });
            await page.click('#bnav-carrito');
            await page.waitForSelector('#checkout-modal[style*="flex"]', { timeout: 5000 });

            // 4A) Elegir RETIRO_NODO -> debe mostrar Paso 1 de 2 y horarios 20:00 a 22:00 hs -> Paso 2 de 2 sin paso de mapa
            await page.click('[data-testid="chk-opt-retiro"]');
            await page.waitForFunction(() => document.body.innerText.includes('Paso 1 de 2'));
            const txtRetiro1 = await page.evaluate(() => document.getElementById('checkout-card-content')?.innerText || '');
            assert.ok(txtRetiro1.includes('20:00 a 22:00 hs'), 'Debe mostrar la ventana horaria configurada para Retiro');
            await page.click('#chk-btn-continuar');
            await page.waitForFunction(() => document.body.innerText.includes('Paso 2 de 2'));
            assert.ok(!(await page.$('#chk-leaflet-map')), 'Retiro no debe mostrar paso de mapa');

            // 4B) Volver, cambiar a ENVIO_BARRIAL -> debe mostrar Paso 1 de 3, 2 inputs separados entrecalles/referencia y cero "Casa · Casa"
            await page.click('#chk-btn-volver');
            await page.waitForSelector('[data-testid="chk-opt-envio"]');
            await page.click('[data-testid="chk-opt-envio"]');
            await page.waitForFunction(() => document.body.innerText.includes('Paso 1 de 3'));

            const textoPrevLibreta = await page.evaluate(() => document.getElementById('checkout-card-content')?.innerText || '');
            assert.strictEqual(/Casa\s*·\s*Casa/i.test(textoPrevLibreta), false, 'Jamás debe aparecer "Casa · Casa" en libreta ni formulario');
            const editDomBtn = await page.$('[data-testid^="chk-addr-edit-"]');
            if (editDomBtn) {
                await editDomBtn.click();
                await page.waitForSelector('#chk-dom-calle', { timeout: 4000 });
            }

            const tieneInputsSep = await page.evaluate(() => {
                const entre = document.getElementById('chk-dom-entrecalles');
                const ref = document.getElementById('chk-dom-referencia');
                const fullTxt = document.getElementById('checkout-card-content')?.innerText || '';
                return {
                    hasEntre: Boolean(entre),
                    hasRef: Boolean(ref),
                    entreVal: entre ? entre.value : '',
                    hasCasaCasa: /Casa\s*·\s*Casa/i.test(fullTxt)
                };
            });
            assert.strictEqual(tieneInputsSep.hasEntre, true, 'Debe existir input separado domicilio_entrecalles');
            assert.strictEqual(tieneInputsSep.hasRef, true, 'Debe existir input separado domicilio_referencia');
            assert.strictEqual(tieneInputsSep.hasCasaCasa, false, 'Jamás debe aparecer "Casa · Casa"');

            await page.click('[data-tipo-dom="DEPTO"]');
            await page.waitForSelector('#chk-dom-piso');
            await page.$eval('#chk-dom-calle', el => { el.value = 'Calle 19'; el.dispatchEvent(new Event('input', { bubbles: true })); });
            await page.$eval('#chk-dom-altura', el => { el.value = '489'; el.dispatchEvent(new Event('input', { bubbles: true })); });
            await page.$eval('#chk-dom-piso', el => { el.value = '2B'; el.dispatchEvent(new Event('input', { bubbles: true })); });
            await page.$eval('#chk-dom-entrecalles', el => { el.value = '489 y 490'; el.dispatchEvent(new Event('input', { bubbles: true })); });
            await page.$eval('#chk-dom-referencia', el => { el.value = 'Porton negro'; el.dispatchEvent(new Event('input', { bubbles: true })); });

            await page.click('#chk-btn-continuar');
            await page.waitForSelector('#chk-leaflet-map', { timeout: 5000 });
            await page.waitForFunction(() => document.body.innerText.includes('Paso 2 de 3'));

            const overflowMapa = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
            assert.strictEqual(overflowMapa, false, 'Paso mapa 390x844 no debe tener desborde horizontal');

            // Pin debe empezar SIN_CONFIRMAR y sin coordenadas crudas visibles
            const estadoInicialMapa = await page.evaluate(() => {
                const btn = document.getElementById('chk-btn-continuar');
                const badge = document.getElementById('chk-ubicacion-guardada-badge');
                const escBtn = document.querySelector('[data-testid="chk-btn-continuar-sin-mapa"]');
                const bodyTxt = document.getElementById('checkout-card-content')?.innerText || '';
                return {
                    btnDisabled: Boolean(btn?.disabled),
                    badgeVisible: badge ? badge.style.display !== 'none' : false,
                    hasEscapeBtn: Boolean(escBtn),
                    hasRawCoords: /-3[45]\.\d{3,}/.test(bodyTxt) || /-5[78]\.\d{3,}/.test(bodyTxt)
                };
            });
            assert.strictEqual(estadoInicialMapa.btnDisabled, true, 'Continuar en Mapa debe iniciar disabled hasta fijar pin');
            assert.strictEqual(estadoInicialMapa.badgeVisible, false, 'Sello Ubicación guardada no debe mostrarse sin pin');
            assert.strictEqual(estadoInicialMapa.hasEscapeBtn, true, 'Debe existir botón "Continuar sin mapa"');
            assert.strictEqual(estadoInicialMapa.hasRawCoords, false, 'No deben mostrarse coordenadas lat/lng crudas al usuario');

            // Fijar pin interactuando en el mapa -> debe aparecer sello ✅ Ubicación guardada y habilitar Continuar
            await page.evaluate(() => {
                window.fijarPinCheckoutVecinoDesdeMapa(-34.8721, -58.0412, 'VECINO_PIN_MAPA');
            });
            const estadoConfirmadoMapa = await page.evaluate(() => {
                const btn = document.getElementById('chk-btn-continuar');
                const badge = document.getElementById('chk-ubicacion-guardada-badge');
                const bodyTxt = document.getElementById('checkout-card-content')?.innerText || '';
                return {
                    btnDisabled: Boolean(btn?.disabled),
                    badgeText: badge ? badge.innerText.trim() : '',
                    badgeVisible: badge ? badge.style.display !== 'none' : false,
                    hasRawCoords: /-3[45]\.\d{3,}/.test(bodyTxt) || /-5[78]\.\d{3,}/.test(bodyTxt)
                };
            });
            assert.strictEqual(estadoConfirmadoMapa.btnDisabled, false, 'Continuar debe habilitarse tras fijar pin');
            assert.strictEqual(estadoConfirmadoMapa.badgeVisible, true);
            assert.ok(estadoConfirmadoMapa.badgeText.includes('Ubicación guardada'), 'Debe exhibir sello Ubicación guardada');
            assert.strictEqual(estadoConfirmadoMapa.hasRawCoords, false, 'No deben mostrarse coordenadas crudas ni siquiera tras confirmar pin');

            await page.click('#chk-btn-continuar');
            await page.waitForFunction(() => document.body.innerText.includes('Paso 3 de 3'));
            const confirmBtnExists = await page.$('[data-testid="chk-btn-confirmar-pedido"]');
            assert.ok(confirmBtnExists, 'Paso 3 de 3 debe mostrar botón Confirmar mi Pedido');

            // Probar también escape "Continuar sin mapa"
            await page.click('#chk-btn-volver');
            await page.waitForSelector('[data-testid="chk-btn-continuar-sin-mapa"]');
            await page.click('[data-testid="chk-btn-continuar-sin-mapa"]');
            await page.waitForFunction(() => document.body.innerText.includes('Paso 3 de 3'));

            assert.strictEqual(pageErrors.length, 0, `Page errors detectados: ${pageErrors.join(' | ')}`);
            const esMediaFaltanteLab = (entry) => /^404\s+https?:\/\/[^/]+(?:\/media\/nodos\/|\/favicon\.ico)/.test(String(entry || ''));
            const nonLabMediaFailedResponses = failedResponses.filter(r => !esMediaFaltanteLab(r));
            const labMedia404Count = failedResponses.filter(esMediaFaltanteLab).length;
            assert.strictEqual(
                nonLabMediaFailedResponses.length,
                0,
                `Respuestas HTTP >=400 reales detectadas: ${nonLabMediaFailedResponses.join(' | ')}`
            );
            const realJsConsoleErrors = consoleErrors.filter(e => !String(e).includes('Failed to load resource: the server responded with a status of 404'));
            assert.strictEqual(
                realJsConsoleErrors.length,
                0,
                `Console errors JS reales detectados: ${realJsConsoleErrors.join(' | ')}`
            );
            assert.ok(
                consoleErrors.length <= labMedia404Count,
                `Cantidad de 404 en consola (${consoleErrors.length}) supera los binarios /media/nodos/ sin sincronizar en Lab (${labMedia404Count}).`
            );
            if (labMedia404Count > 0) {
                logInfo(`Nota Lab: ${labMedia404Count} respuestas 404 correspondieron exclusivamente a binarios /media/nodos/*.webp no replicados en disco local de Laboratorio.`);
            }
        } finally {
            await browser.close();
        }
        logOk('Bloque 4 (Puppeteer 390x844 + Servicios + Domicilio 1:1) verificado al 100%');

        // =====================================================================
        // BLOQUE 4B: UX Seguimiento Austero, 2 Pedidos Activos, Acordeón Único y Editor Infalible
        // =====================================================================
        logInfo('Ejecutando Bloque 4B: 2 Pedidos Activos, Acordeón Único Transferencia y Editor con Paridad 1:1...');
        const ofertaEmb = ofertas.find(o => String(o.sku_nodo || '').toUpperCase().startsWith('EMB-') && o.habilitado_lamda !== false && Number(o.oferta_id || o.id) !== ofertaIdTest)
            || ofertaAlt;
        const ofertaExtra = ofertas.find(o => /chia/i.test(String(o.nombre_publico || '')) && Number(o.oferta_id || o.id) !== ofertaIdTest && Number(o.oferta_id || o.id) !== Number(ofertaEmb.oferta_id || ofertaEmb.id) && o.habilitado_lamda !== false)
            || ofertas.find(o => Number(o.oferta_id || o.id) !== ofertaIdTest && Number(o.oferta_id || o.id) !== Number(ofertaEmb.oferta_id || ofertaEmb.id) && o.habilitado_lamda !== false)
            || ofertaAlt;
        const ofertaExtraId = Number(ofertaExtra.oferta_id || ofertaExtra.id);
        const ofertaEmbId = Number(ofertaEmb.oferta_id || ofertaEmb.id);

        // Asegurar Efectivo y Transferencia habilitados para Paraíso durante Bloque 4B
        await db.query(
            `UPDATE public.nodos_maestro SET cobro_efectivo_entrega = true, permitir_transferencia = true WHERE id = $1::int`,
            [paraisoOrig.id]
        );

        const pedAResp = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/tienda/paraiso/pedido`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                vecino_nombre: 'Laura Prueba Multipedido',
                vecino_telefono: '2216009944',
                modalidad_entrega: 'ENVIO_BARRIAL',
                tipo_domicilio: 'CASA',
                domicilio_calle: 'Calle 12',
                domicilio_altura: '345',
                medio_pago: 'EFECTIVO',
                items: [{ oferta_id: ofertaIdTest, cantidad: 1 }]
            })
        });
        assert.strictEqual(pedAResp.status, 200, `Pedido A falló: ${JSON.stringify(pedAResp.data)}`);
        const pedA = pedAResp.data.pedido;
        tracker.pedidoIds.push(Number(pedA.id));
        if (pedA.presupuesto_id_local) tracker.presupuestoIds.push(Number(pedA.presupuesto_id_local));
        if (pedA.vecino_id) tracker.vecinoIds.push(Number(pedA.vecino_id));

        const pedBResp = await fetchJson(`http://127.0.0.1:3002/api/produccion/nodos/tienda/paraiso/pedido`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                vecino_nombre: 'Laura Prueba Multipedido',
                vecino_telefono: '2216009944',
                modalidad_entrega: 'ENVIO_BARRIAL',
                tipo_domicilio: 'CASA',
                domicilio_calle: 'Calle 12',
                domicilio_altura: '345',
                medio_pago: 'TRANSFERENCIA',
                items: [
                    { oferta_id: ofertaIdTest, cantidad: 1 },
                    { oferta_id: ofertaEmbId, cantidad: 1 }
                ]
            })
        });
        assert.strictEqual(pedBResp.status, 200, `Pedido B falló: ${JSON.stringify(pedBResp.data)}`);
        const pedB = pedBResp.data.pedido;
        tracker.pedidoIds.push(Number(pedB.id));
        if (pedB.presupuesto_id_local) tracker.presupuestoIds.push(Number(pedB.presupuesto_id_local));
        if (pedB.vecino_id) tracker.vecinoIds.push(Number(pedB.vecino_id));

        const vecRow4B = (await db.query('SELECT portal_token FROM public.nodos_vecinos WHERE id = $1::int', [pedB.vecino_id])).rows[0];
        const portalTok4B = String(vecRow4B?.portal_token || '').trim();
        assert.ok(portalTok4B.length >= 16, 'El vecino con 2 pedidos debe poseer portal_token');

        const precioOrigOfertaTest = Number(ofertaTest.precio_venta_vecino);
        const precioBumpedOfertaTest = precioOrigOfertaTest + 500;
        const browser4B = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
        try {
            // Subir temporalmente +$500 al artículo de Pedido A en catálogo para probar protección de precio pactado
            await db.query('UPDATE public.nodos_ofertas_gestor SET precio_venta_vecino = $2 WHERE id = $1::int', [ofertaIdTest, precioBumpedOfertaTest]);

            const page = await browser4B.newPage();
            await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
            const pageErrors4B = [];
            const failedNonMedia4B = [];
            page.on('pageerror', e => pageErrors4B.push(e.message));
            page.on('response', res => {
                if (res.status() >= 400 && !/\/media\/nodos\/|\/favicon\.ico/.test(res.url())) {
                    failedNonMedia4B.push(`${res.status()} ${res.url()}`);
                }
            });

            await page.evaluateOnNewDocument((tok, cA, tA, cB, tB) => {
                localStorage.setItem('nodo_mi_cuenta_token_paraiso', tok);
                localStorage.setItem('nodo_identidad_vecino_paraiso', JSON.stringify({ portal_token: tok, telefono_normalizado: '2216009944' }));
                localStorage.setItem('nodo_ultimos_pedidos_paraiso', JSON.stringify([
                    { codigo_pedido: cB, tracking_token: tB },
                    { codigo_pedido: cA, tracking_token: tA }
                ]));
            }, portalTok4B, pedA.codigo_pedido, pedA.tracking_token, pedB.codigo_pedido, pedB.tracking_token);

            await page.goto('http://127.0.0.1:3002/tienda/paraiso', { waitUntil: 'networkidle2', timeout: 30000 });
            await page.waitForFunction(() => (document.querySelector('[data-testid="btn-chip-pago-pedido"]')?.innerText || '').includes('2 pedidos activos'), { timeout: 10000 });

            // 4B-1: Tocar pill "2 pedidos activos" -> abre selector con ambos pedidos (no oculta el primero)
            await page.click('[data-testid="btn-chip-pago-pedido"]');
            await page.waitForSelector('#tracking-modal[style*="flex"]', { timeout: 5000 });
            const selectorTxt = await page.evaluate(() => document.getElementById('tracking-card-content')?.innerText || '');
            assert.ok(selectorTxt.includes(pedA.codigo_pedido) && selectorTxt.includes(pedB.codigo_pedido), 'El selector debe mostrar ambos pedidos activos NB-A y NB-B');

            // 4B-2: Abrir Pedido B (Transferencia) y validar primer pantallazo austero + único acordeón
            const btnPedB = await page.evaluateHandle((cod) => {
                return Array.from(document.querySelectorAll('#tracking-card-content button')).find(b => (b.innerText || '').includes('#' + cod));
            }, pedB.codigo_pedido);
            await btnPedB.asElement().click();
            await page.waitForSelector(`[data-testid="btn-vecino-editar-pedido-${pedB.codigo_pedido}"]`, { timeout: 8000 });

            const segAudit = await page.evaluate((codB) => {
                const box = document.getElementById('tracking-card-content');
                const acTransf = box.querySelector('[data-testid="acordeon-datos-transferencia"]');
                const nestedInTransf = acTransf ? acTransf.querySelectorAll('details').length : -1;
                const acMasOpc = box.querySelector('[data-testid="acordeon-mas-opciones-pedido"]');
                const clone = box.cloneNode(true);
                clone.querySelectorAll('[data-testid="acordeon-datos-transferencia"], [data-testid="acordeon-mas-opciones-pedido"]').forEach(n => n.remove());
                const outerText = clone.innerText || '';
                const cbuLeakedOutside = /0070373230004007844141/.test(outerText) || /23-24892174-9/.test(outerText);
                return {
                    overflowX: document.documentElement.scrollWidth > window.innerWidth,
                    hasBackMisPedidos: Boolean(box.querySelector('[data-testid="btn-seg-mis-pedidos"]')),
                    hasAcordeonTransf: Boolean(acTransf),
                    nestedInTransf,
                    cbuLeakedOutside,
                    hasEditTop: Boolean(box.querySelector(`[data-testid="card-productos-seguimiento"] [data-testid="btn-vecino-editar-pedido-${codB}"]`)),
                    masOpcionesOpen: acMasOpc ? acMasOpc.hasAttribute('open') : null,
                    hasAusenteEarly: /no voy a estar en casa/i.test(box.innerText || '')
                };
            }, pedB.codigo_pedido);

            assert.strictEqual(segAudit.overflowX, false, 'Seguimiento móvil 390x844 sin desborde horizontal');
            assert.strictEqual(segAudit.hasBackMisPedidos, true, 'Debe mostrar ← Mis pedidos (2) con 2 pedidos activos');
            assert.strictEqual(segAudit.hasAcordeonTransf, true, 'Debe renderizar el bloque único de transferencia');
            assert.strictEqual(segAudit.nestedInTransf, 0, 'El acordeón de transferencia no debe tener sub-acordeones anidados');
            assert.strictEqual(segAudit.cbuLeakedOutside, false, 'No debe repetir CBU ni CUIL fuera del único acordeón de transferencia');
            assert.strictEqual(segAudit.hasEditTop, true, '✏️ Modificar debe estar visible arriba en la tarjeta de productos');
            assert.strictEqual(segAudit.masOpcionesOpen, false, 'Más opciones debe iniciar colapsado por defecto');
            assert.strictEqual(segAudit.hasAusenteEarly, false, 'No debe mostrar "no voy a estar en casa" en estado CONFIRMADO_VECINO');

            // 4B-3: Abrir "Modificar", usar + stepper, eliminar 2° ítem y agregar producto real del buscador
            await page.click(`[data-testid="btn-vecino-editar-pedido-${pedB.codigo_pedido}"]`);
            await page.waitForSelector('[data-testid="modal-editar-pedido-vecino"]', { timeout: 5000 });
            const hasStepButtons = await page.evaluate(() => {
                return Boolean(document.querySelector('[data-testid^="edit-btn-inc-"]'))
                    && Boolean(document.querySelector('[data-testid^="edit-btn-dec-"]'))
                    && Boolean(document.querySelector('[data-testid^="edit-btn-del-"]'));
            });
            assert.strictEqual(hasStepButtons, true, 'Editor debe mostrar botones táctiles +, − y eliminar');

            const catIdTest = Number(ofertaTest.articulo_catalogo_id);
            const catIdEmb = Number(ofertaEmb.articulo_catalogo_id);
            await page.click(`[data-testid="edit-btn-inc-${catIdTest}"]`);
            if (catIdEmb !== catIdTest) {
                await page.click(`[data-testid="edit-btn-del-${catIdEmb}"]`);
            }
            await page.click('[data-testid="edit-btn-toggle-catalogo"]');
            await page.waitForSelector('[data-testid="edit-catalogo-search"]', { timeout: 4000 });
            const qTerm = String(ofertaExtra.nombre_publico || '').trim().split(/\s+/)[0] || '';
            await page.type('[data-testid="edit-catalogo-search"]', qTerm);
            await page.waitForSelector(`[data-testid="edit-catalogo-add-${ofertaExtraId}"]`, { timeout: 4000 });
            await page.click(`[data-testid="edit-catalogo-add-${ofertaExtraId}"]`);

            const previewTxtB = await page.$eval('[data-testid="edit-total-nuevo"]', el => el.innerText.trim());
            const previewNumB = Number(previewTxtB.replace(/[^\d]/g, ''));
            await page.click('[data-testid="btn-guardar-edit-vecino"]');
            await page.waitForFunction(() => !document.querySelector('[data-testid="modal-editar-pedido-vecino"]'), { timeout: 8000 });
            await page.waitForSelector(`[data-testid="btn-vecino-editar-pedido-${pedB.codigo_pedido}"]`, { timeout: 8000 });

            const pedBPostDb = (await db.query('SELECT total_vecino::numeric AS tot, presupuesto_id_local FROM public.nodos_pedidos_vecinos WHERE id = $1::int', [pedB.id])).rows[0];
            assert.strictEqual(Math.round(Number(pedBPostDb.tot)), previewNumB, `Paridad 1:1 Editor vs Backend fallida en Pedido B: preview=${previewNumB}, db=${pedBPostDb.tot}`);

            // 4B-4: Volver a selector -> Pedido A (Efectivo con ítem cuyo precio en catálogo subió +$500)
            await page.click('[data-testid="btn-seg-mis-pedidos"]');
            await page.waitForFunction((codA) => (document.getElementById('tracking-card-content')?.innerText || '').includes('#' + codA), { timeout: 5000 }, pedA.codigo_pedido);
            const btnPedA = await page.evaluateHandle((cod) => {
                return Array.from(document.querySelectorAll('#tracking-card-content button')).find(b => (b.innerText || '').includes('#' + cod));
            }, pedA.codigo_pedido);
            await btnPedA.asElement().click();
            await page.waitForSelector(`[data-testid="btn-vecino-editar-pedido-${pedA.codigo_pedido}"]`, { timeout: 8000 });

            // Mantener cantidad original (1) del ítem existente (protege precio pactado original) y sumar 1 producto nuevo (precio vigente)
            await page.click(`[data-testid="btn-vecino-editar-pedido-${pedA.codigo_pedido}"]`);
            await page.waitForSelector('[data-testid="modal-editar-pedido-vecino"]', { timeout: 5000 });
            await page.click('[data-testid="edit-btn-toggle-catalogo"]');
            await page.waitForSelector('[data-testid="edit-catalogo-search"]', { timeout: 4000 });
            await page.click(`[data-testid="edit-catalogo-add-${ofertaExtraId}"]`);
            const previewTxtA = await page.$eval('[data-testid="edit-total-nuevo"]', el => el.innerText.trim());
            const previewNumA = Number(previewTxtA.replace(/[^\d]/g, ''));
            await page.click('[data-testid="btn-guardar-edit-vecino"]');
            await page.waitForFunction(() => !document.querySelector('[data-testid="modal-editar-pedido-vecino"]'), { timeout: 8000 });
            await page.waitForSelector('[data-testid="seg-total-pedido"]', { timeout: 8000 });

            const pedAPostDb = (await db.query('SELECT total_vecino::numeric AS tot FROM public.nodos_pedidos_vecinos WHERE id = $1::int', [pedA.id])).rows[0];
            assert.strictEqual(Math.round(Number(pedAPostDb.tot)), previewNumA, `Paridad 1:1 en Pedido A con ítem pactado + nuevo: preview=${previewNumA}, db=${pedAPostDb.tot}`);
            const itemsADb = (await db.query('SELECT articulo_catalogo_id, precio_unitario_vecino::numeric AS p FROM public.nodos_pedidos_items WHERE pedido_id = $1::int', [pedA.id])).rows;
            const itemOrigADb = itemsADb.find(x => Number(x.articulo_catalogo_id) === catIdTest);
            assert.strictEqual(Number(itemOrigADb?.p || 0), precioOrigOfertaTest, 'El ítem original sin aumentar cantidad debe conservar su precio unitario pactado');

            // 4B-5: Al pasar Pedido A a ARMADO_EN_CANASTO, Modificar desaparece y se ve bloqueo + acceso directo al gestor
            await db.query(`UPDATE public.nodos_pedidos_vecinos SET estado_operativo = 'ARMADO_EN_CANASTO', fecha_armado_bolsa = NOW() WHERE id = $1::int`, [pedA.id]);
            await page.click('[aria-label="Actualizar estado"]');
            await page.waitForSelector('[data-testid="bloqueo-edicion-vecino"]', { timeout: 8000 });
            const hasEditAfterArmado = Boolean(await page.$(`[data-testid="btn-vecino-editar-pedido-${pedA.codigo_pedido}"]`));
            assert.strictEqual(hasEditAfterArmado, false, 'No debe mostrar Modificar cuando ya está armado');

            assert.strictEqual(pageErrors4B.length, 0, `Page errors 4B: ${pageErrors4B.join(' | ')}`);
            assert.strictEqual(failedNonMedia4B.length, 0, `Errores HTTP >=400 en 4B: ${failedNonMedia4B.join(' | ')}`);
        } finally {
            await db.query('UPDATE public.nodos_ofertas_gestor SET precio_venta_vecino = $2 WHERE id = $1::int', [ofertaIdTest, precioOrigOfertaTest]).catch(() => {});
            await browser4B.close();
        }
        logOk('Bloque 4B (UX 2 pedidos, Acordeón único, Editor infalible y paridad 1:1) verificado al 100%');

        // =====================================================================
        // BLOQUE 5: Verificación Regla N° 0
        // =====================================================================
        const finR0Res = await db.query(`
            SELECT COUNT(*)::int AS cnt,
                   COALESCE(SUM(precio_final), 0)::text AS sum_precio,
                   COUNT(*) FILTER (WHERE disponible = true)::text AS disp
            FROM public.bunker_lista_articulos
            WHERE lista_id <> 8
        `);
        const finR0 = finR0Res.rows[0];
        assert.deepStrictEqual(finR0, baselineR0, `Regla N°0 violada! Antes=${JSON.stringify(baselineR0)} Después=${JSON.stringify(finR0)}`);
        logOk(`Bloque 5 (Regla N° 0) intacto: cnt=${finR0.cnt}, sum_precio=${finR0.sum_precio}, disp=${finR0.disp}`);

        console.log('\n🎉 TODOS LOS BLOQUES E2E PASARON AL 100% EN LABORATORIO (etiquetas_pruebas).');
    } finally {
        logInfo('Limpiando pedidos/registros sintéticos de prueba y restaurando configuración original de Paraíso...');
        await limpiarRegistrosPrueba(tracker).catch(e => console.warn('Aviso cleanup:', e.message));

        if (paraisoOrig) {
            await db.query(
                `UPDATE public.nodos_maestro
                 SET permitir_retiro_nodo = $2,
                     permitir_reparto_propio = $3,
                     permitir_envio_barrial = $4,
                     permitir_transferencia = $5,
                     cobro_efectivo_entrega = $6,
                     modulos_activos = $7::jsonb,
                     config_retiro_local = $8::jsonb
                 WHERE id = $1::int`,
                [
                    paraisoOrig.id,
                    paraisoOrig.permitir_retiro_nodo,
                    paraisoOrig.permitir_reparto_propio,
                    paraisoOrig.permitir_envio_barrial,
                    paraisoOrig.permitir_transferencia !== false,
                    paraisoOrig.cobro_efectivo_entrega,
                    JSON.stringify(paraisoOrig.modulos_activos || {}),
                    JSON.stringify(paraisoOrig.config_retiro_local || {})
                ]
            ).catch(e => console.warn('Error restaurando Paraíso:', e.message));
        }
        if (ofertaOrig) {
            await db.query(
                `UPDATE public.nodos_ofertas_gestor
                 SET habilitado_lamda = $2, publicado_tienda = $3
                 WHERE id = $1::int`,
                [ofertaOrig.id, ofertaOrig.habilitado_lamda, ofertaOrig.publicado_tienda]
            ).catch(() => {});
        }

        for (const s of spawnedChildren) {
            try { s.child.kill('SIGTERM'); } catch (_) {}
        }
        await db.end().catch(() => {});
    }
}

run()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error('❌ [E2E FALLIDO]', err);
        process.exit(1);
    });
