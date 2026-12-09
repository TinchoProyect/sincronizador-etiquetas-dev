'use strict';

/**
 * Test E2E — Visibilidad unificada de Nodos Locales en "Pedido Listo" (`produccion.html`),
 * cero duplicación en Logística (`NL-`), idempotencia contable ante reapertura/re-cierre,
 * sincronización con ruta asignada/liberada/entregada y script de saneamiento `#NB-1006`.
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
    console.error('❌ [TEST-PEDIDO-LISTO] Bloqueado por seguridad: requiere DB_NAME=etiquetas_pruebas y LAMDA_MODO_LABORATORIO=true.');
    process.exit(1);
}

const db = require('../src/produccion/config/database');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const { alinearPedidosNodosListos } = require('./alinearPedidosNodosListosProduccion');

const PROD_URL = 'http://127.0.0.1:3002';
const LOG_URL = 'http://127.0.0.1:3005';
const TEL_TEST = '5492219966554';

async function httpJson(url, method = 'GET', body = null) {
    const r = await fetch(url, {
        method,
        headers: body !== null ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== null ? JSON.stringify(body) : undefined
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { status: r.status, text, json };
}

function buscarPresupuestoEnClientes(respJson, presupuestoExtOrId) {
    const clientes = Array.isArray(respJson?.data) ? respJson.data : [];
    for (const cli of clientes) {
        for (const art of (cli.articulos || [])) {
            if (String(art.presupuesto_id) === String(presupuestoExtOrId)) {
                return { cliente: cli, art };
            }
        }
    }
    return null;
}

async function main() {
    console.log('🧪 [TEST-PEDIDO-LISTO] Verificando ciclo unificado Pedido Listo <-> Logística NL- <-> Idempotencia CC...');

    const createdPedidos = [];
    const createdPresupuestos = [];
    const createdRutas = [];
    let ccPulphaPreTest = null;
    let stock199Original = null;

    try {
        const pulRow = (await db.query(
            `SELECT id, codigo_bunker_cliente, cliente_operativo_id
             FROM public.nodos_maestro WHERE LOWER(slug) = 'pulpha' LIMIT 1`
        )).rows[0];
        assert(pulRow, 'Debe existir nodo pulpha');

        const ccRow = (await db.query(
            `SELECT id, saldo FROM public.factura_cuentas_corrientes WHERE codigo_bunker_cliente = $1 LIMIT 1`,
            [pulRow.codigo_bunker_cliente]
        )).rows[0];
        if (ccRow) ccPulphaPreTest = { id: Number(ccRow.id), saldo: ccRow.saldo };

        const ing199 = (await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 199`)).rows[0];
        stock199Original = Number(ing199?.stock_actual || 0);

        const portalPul = await httpJson(`${PROD_URL}/api/produccion/nodos/portal/pulpha`);
        assert.strictEqual(portalPul.status, 200);
        const ofertaPul = (portalPul.json?.ofertas_publicadas || [])
            .filter(o => !o.es_combo && Number(o.stock_disponible || 0) >= 2)
            .sort((a, b) => Number(b.stock_disponible || 0) - Number(a.stock_disponible || 0))[0];
        assert(ofertaPul, 'Debe existir oferta con stock en Pulpha');

        // Baseline de Configurar Carros
        const artPre = await httpJson(`${PROD_URL}/api/produccion/pedidos-articulos?incluir_completos=true`);
        assert.strictEqual(artPre.status, 200);
        const skuUpper = String(ofertaPul.sku_nodo).toUpperCase();
        const cantCarrosPre = Number(((artPre.json?.data || []).find(x => String(x.articulo_numero).toUpperCase() === skuUpper))?.pedido_total || 0);

        // 1. Crear pedido Pulpha, pasar a Armar_Pedido y luego a Pedido_Listo
        const pRes = await nodosService.crearPedidoVecinoTienda('pulpha', {
            vecino_nombre: 'Test Pedido Listo Unificado',
            vecino_telefono: TEL_TEST,
            modalidad_entrega: 'PAQUETERIA_DOMICILIO',
            medio_pago: 'TRANSFERENCIA',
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
                altura: '777',
                latitud: -34.9205,
                longitud: -57.9536
            },
            items: [{ oferta_id: ofertaPul.oferta_id, cantidad: 1 }]
        });
        const pid = Number(pRes.pedido.id);
        const pedCodigo = String(pRes.pedido.codigo_pedido);
        createdPedidos.push(pid);

        await db.query(
            `UPDATE public.nodos_pedidos_vecinos
             SET estado_pago = 'CONCILIADO_BANCO_LAMDA',
                 impactado_cta_cte_pago = true,
                 reserva_stock_estado = 'CONFIRMADA',
                 estado_operativo = 'EN_PREPARACION',
                 secuencia_operativa_lamda = 'Imprimir'
             WHERE id = $1`,
            [pid]
        );
        await nodosService.sincronizarNodosConCircuitoOperativoLamda(null, { clienteOperativoId: pulRow.cliente_operativo_id });
        const mir = (await db.query(`SELECT presupuesto_id_local FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pid])).rows[0];
        const presId = Number(mir.presupuesto_id_local);
        createdPresupuestos.push(presId);

        const rArm = await httpJson(`${PROD_URL}/api/produccion/actualizar-secuencia`, 'POST', {
            presupuestos_ids: [String(presId)],
            nueva_secuencia: 'Armar_Pedido'
        });
        assert.strictEqual(rArm.status, 200);

        const rListo = await httpJson(`${PROD_URL}/api/produccion/actualizar-secuencia`, 'POST', {
            presupuestos_ids: [String(presId)],
            nueva_secuencia: 'Pedido_Listo',
            empaque_bolsas_cantidad: 1,
            origen_cierre: 'VERIFICACION_CONTINUA'
        });
        assert.strictEqual(rListo.status, 200);

        // Verificar que permanece en Pedido_Listo y figura en /api/produccion/pedidos-por-cliente
        const presRow1 = (await db.query(`SELECT estado, secuencia, estado_logistico FROM public.presupuestos WHERE id = $1`, [presId])).rows[0];
        assert.strictEqual(presRow1.estado, 'Presupuesto/Orden');
        assert.strictEqual(presRow1.secuencia, 'Pedido_Listo', 'Pulpha LISTO_RUTA_LAMDA debe quedar en secuencia Pedido_Listo');
        assert.strictEqual(presRow1.estado_logistico, 'EN_RUTA_LOCAL_NODO');

        const ppc1 = await httpJson(`${PROD_URL}/api/produccion/pedidos-por-cliente`);
        assert.strictEqual(ppc1.status, 200);
        const match1 = buscarPresupuestoEnClientes(ppc1.json, pedCodigo);
        assert(match1, `#${pedCodigo} debe aparecer en /api/produccion/pedidos-por-cliente`);
        assert.strictEqual(match1.art.secuencia, 'Pedido_Listo', `#${pedCodigo} debe figurar en el acordeón Pedido Listo`);
        const metaVec = match1.cliente.vecinos_nodos?.[pedCodigo];
        assert(metaVec && metaVec.pedido_id === pid, 'Debe traer metadata vecinoNodo con pedido_id para botones Zebra y Hoja A4');

        // Verificar 0 impacto en Configurar Carros
        const artPost = await httpJson(`${PROD_URL}/api/produccion/pedidos-articulos?incluir_completos=true`);
        const cantCarrosPost = Number(((artPost.json?.data || []).find(x => String(x.articulo_numero).toUpperCase() === skuUpper))?.pedido_total || 0);
        assert.strictEqual(cantCarrosPost, cantCarrosPre, 'Pedido_Listo no debe sumar necesidad en Configurar Carros');

        // Verificar 0 duplicados en Logística (aparece solo NL-<pid>, no presupuesto espejo)
        const dispLog = await httpJson(`${LOG_URL}/api/logistica/rutas/presupuestos-disponibles`);
        assert.strictEqual(dispLog.status, 200);
        const itemsLog = dispLog.json?.data || [];
        const matchesNl = itemsLog.filter(x => String(x.id) === `NL-${pid}`);
        const matchesDupMirror = itemsLog.filter(x => Number(x.id) === presId || String(x.id) === String(presId));
        assert.strictEqual(matchesNl.length, 1, `Debe aparecer exactamente 1 NL-${pid} en Logística`);
        assert.strictEqual(matchesDupMirror.length, 0, 'El presupuesto espejo NO debe duplicarse en Logística');
        console.log('✅ [1/5] Pedido Pulpha visible en Pedido Listo + 0 impacto Carros + 0 duplicados en Logística.');

        // 2. Guardia Contable de Idempotencia: reabrir a Armar_Pedido y volver a cerrar a Pedido_Listo
        const ccMovsPreReopen = (await db.query(
            `SELECT id FROM public.factura_cuenta_corriente_movimientos
             WHERE (metadatos->>'pedido_id')::int = $1
               AND tipo_movimiento = 'DEBITO'`,
            [pid]
        )).rows;
        assert.strictEqual(ccMovsPreReopen.length, 1, 'Debe haber exactamente 1 débito CB-NODO-005 tras el primer cierre');

        const rReopen = await httpJson(`${PROD_URL}/api/produccion/actualizar-secuencia`, 'POST', {
            presupuestos_ids: [String(presId)],
            nueva_secuencia: 'Armar_Pedido'
        });
        assert.strictEqual(rReopen.status, 200);
        const rReclose = await httpJson(`${PROD_URL}/api/produccion/actualizar-secuencia`, 'POST', {
            presupuestos_ids: [String(presId)],
            nueva_secuencia: 'Pedido_Listo',
            empaque_bolsas_cantidad: 1,
            origen_cierre: 'VERIFICACION_CONTINUA'
        });
        assert.strictEqual(rReclose.status, 200);

        const ccMovsPostReclose = (await db.query(
            `SELECT id FROM public.factura_cuenta_corriente_movimientos
             WHERE (metadatos->>'pedido_id')::int = $1
               AND tipo_movimiento = 'DEBITO'`,
            [pid]
        )).rows;
        assert.strictEqual(ccMovsPostReclose.length, 1, 'Reapertura y re-cierre NO debe duplicar débito en Cuenta Corriente CB-NODO-005');
        const stkPostReclose = Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 199`)).rows[0].stock_actual);
        assert.strictEqual(stkPostReclose, stock199Original - 1, 'Stock bolsa id=199 debe quedar descontado exactamente 1 vez tras reapertura y re-cierre');
        console.log('✅ [2/5] Guardia contable e inventario idempotente tras reapertura/re-cierre verificada.');

        // 3. Asignación a Hoja de Ruta en Logística -> Asignado_Ruta; Liberación -> Pedido_Listo
        const choferRow = (await db.query(`SELECT id FROM public.usuarios WHERE activo = true ORDER BY id ASC LIMIT 1`)).rows[0];
        assert(choferRow, 'Debe existir usuario chofer para crear ruta test');
        const crearRutaRes = await httpJson(`${LOG_URL}/api/logistica/rutas`, 'POST', {
            nombre_ruta: `TEST-RUTA-PL-${Date.now()}`,
            fecha_salida: '2026-12-10T08:30',
            id_chofer: Number(choferRow.id),
            id_vehiculo: 'LYU622',
            ids_presupuestos: []
        });
        assert(crearRutaRes.status === 200 || crearRutaRes.status === 201, `Crear ruta falló: ${crearRutaRes.text}`);
        const rutaId = Number(crearRutaRes.json?.data?.id || crearRutaRes.json?.id);
        assert(rutaId > 0, 'Debe retornar rutaId');
        createdRutas.push(rutaId);

        const rAsig = await httpJson(`${LOG_URL}/api/logistica/rutas/${rutaId}/asignar`, 'PUT', {
            ids_presupuestos: [`NL-${pid}`]
        });
        assert.strictEqual(rAsig.status, 200, `Asignar NL-${pid} a ruta falló: ${rAsig.text}`);
        const presAsig = (await db.query(`SELECT secuencia FROM public.presupuestos WHERE id = $1`, [presId])).rows[0];
        assert.strictEqual(presAsig.secuencia, 'Asignado_Ruta', 'Al asignar a ruta, espejo debe pasar a Asignado_Ruta');

        const ppcAsig = await httpJson(`${PROD_URL}/api/produccion/pedidos-por-cliente`);
        assert.strictEqual(buscarPresupuestoEnClientes(ppcAsig.json, pedCodigo), null, 'Al asignarse a ruta debe salir de Pedido Listo en produccion.html');

        // Quitar de ruta -> vuelve a Pedido_Listo
        const rDes = await httpJson(`${LOG_URL}/api/logistica/rutas/${rutaId}/presupuestos/NL-${pid}`, 'DELETE');
        assert.strictEqual(rDes.status, 200, `Quitar NL-${pid} de ruta falló: ${rDes.text}`);
        const presDes = (await db.query(`SELECT secuencia FROM public.presupuestos WHERE id = $1`, [presId])).rows[0];
        assert.strictEqual(presDes.secuencia, 'Pedido_Listo', 'Al liberar de ruta sin entregar debe volver a Pedido_Listo');

        const ppcDes = await httpJson(`${PROD_URL}/api/produccion/pedidos-por-cliente`);
        assert.strictEqual(buscarPresupuestoEnClientes(ppcDes.json, pedCodigo)?.art?.secuencia, 'Pedido_Listo', 'Al liberar de ruta debe reaparecer en Pedido Listo');
        console.log('✅ [3/5] Sincronización Asignar ruta (Asignado_Ruta) <-> Quitar de ruta (Pedido_Listo) verificada.');

        // 4. Probar entrega final -> Entregado
        const rAsig2 = await httpJson(`${LOG_URL}/api/logistica/rutas/${rutaId}/asignar`, 'PUT', {
            ids_presupuestos: [`NL-${pid}`]
        });
        assert.strictEqual(rAsig2.status, 200);
        const { confirmarEntregaNodoLocal } = require('../src/logistica/services/nodosLocalesHelper');
        await confirmarEntregaNodoLocal(db, {
            pedidoId: pid,
            receptorNombre: 'Test Receptor',
            observaciones: 'Entrega test'
        });
        const presEnt = (await db.query(`SELECT estado, secuencia FROM public.presupuestos WHERE id = $1`, [presId])).rows[0];
        assert.strictEqual(presEnt.secuencia, 'Entregado');
        assert.strictEqual(presEnt.estado, 'Entregado');
        console.log('✅ [4/5] Cierre final por entrega del chofer (Entregado) verificado.');

        // 5. Probar script alinearPedidosNodosListosProduccion.js (simulando caso #NB-1006 atascado en Entregado)
        await db.query(
            `UPDATE public.nodos_pedidos_vecinos
             SET estado_operativo = 'LISTO_RUTA_LAMDA',
                 estado_entrega_lamda = 'PENDIENTE_ASIGNAR',
                 id_ruta_lamda = NULL,
                 secuencia_operativa_lamda = 'Entregado'
             WHERE id = $1`,
            [pid]
        );
        await db.query(
            `UPDATE public.presupuestos
             SET estado = 'Entregado', secuencia = 'Entregado', estado_logistico = 'EN_RUTA_LOCAL_NODO'
             WHERE id = $1`,
            [presId]
        );

        const dryRes = await alinearPedidosNodosListos(db, { dryRun: true });
        assert(dryRes.pedidos.some(p => Number(p.pedido_id) === pid), 'Dry-run debe detectar el pedido simulado en Entregado');

        const fix1 = await alinearPedidosNodosListos(db, { dryRun: false });
        assert(fix1.actualizados >= 1, 'Primera corrida debe corregir el pedido simulado');
        const presFixed = (await db.query(`SELECT estado, secuencia FROM public.presupuestos WHERE id = $1`, [presId])).rows[0];
        assert.strictEqual(presFixed.estado, 'Presupuesto/Orden');
        assert.strictEqual(presFixed.secuencia, 'Pedido_Listo');

        const fix2 = await alinearPedidosNodosListos(db, { dryRun: false });
        assert(!fix2.pedidos.some(p => Number(p.pedido_id) === pid), 'Segunda corrida debe ser 100% idempotente para el pedido saneado');
        console.log('✅ [5/5] Script alinearPedidosNodosListosProduccion.js verificado (detección + corrección + idempotencia).');

        console.log('🎉 [TEST-PEDIDO-LISTO] TODOS LOS ESCENARIOS PASARON AL 100%.');
    } finally {
        if (createdPedidos.length > 0) {
            const npvInfo = (await db.query(
                `SELECT codigo_pedido, movimiento_cc_id FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])`,
                [createdPedidos]
            ).catch(() => ({ rows: [] }))).rows;
            const cods = npvInfo.map(r => r.codigo_pedido).filter(Boolean);
            const ccIds = npvInfo.map(r => Number(r.movimiento_cc_id)).filter(Boolean);
            if (cods.length > 0) {
                await db.query(`DELETE FROM public.stock_ventas_movimientos WHERE referencia_pedido_codigo = ANY($1::text[])`, [cods]).catch(() => {});
            }
            if (ccIds.length > 0) {
                await db.query(`DELETE FROM public.factura_cuenta_corriente_movimientos WHERE id = ANY($1::int[])`, [ccIds]).catch(() => {});
            }
            await db.query(`DELETE FROM public.zebra_print_queue WHERE descripcion ILIKE '%Test Pedido Listo Unificado%'`).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
        }
        if (createdPresupuestos.length > 0) {
            const empRows = (await db.query(
                `SELECT movimiento_ingrediente_id FROM public.presupuestos_empaques_insumos WHERE presupuesto_id = ANY($1::int[])`,
                [createdPresupuestos]
            ).catch(() => ({ rows: [] }))).rows;
            const movIds = empRows.map(r => Number(r.movimiento_ingrediente_id)).filter(Boolean);
            await db.query(`DELETE FROM public.presupuestos_empaques_insumos WHERE presupuesto_id = ANY($1::int[])`, [createdPresupuestos]).catch(() => {});
            if (movIds.length > 0) {
                await db.query(`DELETE FROM public.ingredientes_movimientos WHERE id = ANY($1::int[])`, [movIds]).catch(() => {});
            }
            const exts = (await db.query(
                `SELECT id_presupuesto_ext FROM public.presupuestos WHERE id = ANY($1::int[])`,
                [createdPresupuestos]
            ).catch(() => ({ rows: [] }))).rows.map(r => r.id_presupuesto_ext).filter(Boolean);
            if (exts.length > 0) {
                await db.query(`DELETE FROM public.presupuestos_detalles WHERE id_presupuesto_ext = ANY($1::text[])`, [exts]).catch(() => {});
            }
            await db.query(`DELETE FROM public.presupuestos WHERE id = ANY($1::int[])`, [createdPresupuestos]).catch(() => {});
        }
        if (createdRutas.length > 0) {
            await db.query(`DELETE FROM public.rutas WHERE id = ANY($1::int[])`, [createdRutas]).catch(() => {});
        }
        if (ccPulphaPreTest) {
            await db.query(`UPDATE public.factura_cuentas_corrientes SET saldo = $2 WHERE id = $1`, [ccPulphaPreTest.id, ccPulphaPreTest.saldo]).catch(() => {});
        }
        if (stock199Original !== null) {
            const cur = Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 199`)).rows[0]?.stock_actual || 0);
            if (cur !== stock199Original) {
                await db.query(`UPDATE public.ingredientes SET stock_actual = $1 WHERE id = 199`, [stock199Original]).catch(() => {});
            }
        }
        await db.query(`DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE telefono_whatsapp IN ($1, '2219966554'))`, [TEL_TEST]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_vecinos WHERE telefono_whatsapp IN ($1, '2219966554')`, [TEL_TEST]).catch(() => {});
        await db.end().catch(() => {});
    }
}

main().catch((err) => {
    console.error('❌ [TEST-PEDIDO-LISTO] FALLÓ:', err);
    process.exit(1);
});
