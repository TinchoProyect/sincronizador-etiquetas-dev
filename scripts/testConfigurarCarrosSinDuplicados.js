'use strict';

/**
 * Test E2E — "Configurar Carros" sin duplicados + Consolidación Nodo + Mayorista + Apertura de Carro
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
    console.error('❌ [TEST-CARROS] Bloqueado por seguridad: requiere DB_NAME=etiquetas_pruebas y LAMDA_MODO_LABORATORIO=true.');
    process.exit(1);
}

const db = require('../src/produccion/config/database');
const nodosService = require('../src/produccion/services/nodosBarrialesService');

const PROD_URL = 'http://127.0.0.1:3002';
const GW_URL = 'http://127.0.0.1:3005';
const TEL_TEST = '5492219977661';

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
    console.log('🧪 [TEST-CARROS] Verificando SQL 1:1 + Consolidación Nodo/Mayorista + Apertura Carro...');

    const createdPedidos = [];
    const createdPresupuestos = [];
    const createdCarros = [];

    try {
        const pul = (await db.query(`SELECT id, cliente_operativo_id FROM public.nodos_maestro WHERE slug = 'pulpha' LIMIT 1`)).rows[0];
        assert(pul, 'Debe existir nodo pulpha');

        // Buscar 2 ofertas publicadas en Pulpha: idealmente una con receta+articulo_sugerido_numero (Línea 3) y otra simple
        const portalPul = await httpJson(`${GW_URL}/api/produccion/nodos/portal/pulpha`, 'GET', null, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
        assert.strictEqual(portalPul.status, 200);
        const ofertasPul = portalPul.json.ofertas_publicadas || [];
        assert(ofertasPul.length >= 2, 'Pulpha debe tener >= 2 ofertas');

        const skusConReceta = new Set(
            (await db.query(`SELECT UPPER(BTRIM(articulo_numero)) AS sku FROM public.recetas WHERE articulo_sugerido_numero IS NOT NULL`)).rows.map(r => r.sku)
        );
        const ofertaConSug = ofertasPul.find(o => Number(o.stock_disponible || 0) >= 3 && skusConReceta.has(String(o.sku_nodo).toUpperCase()))
            || ofertasPul.find(o => Number(o.stock_disponible || 0) >= 3);
        const ofertaExtra = ofertasPul.find(o => o.oferta_id !== ofertaConSug.oferta_id && Number(o.stock_disponible || 0) >= 2)
            || ofertasPul.find(o => o.oferta_id !== ofertaConSug.oferta_id);
        assert(ofertaConSug && ofertaExtra);

        const sku1 = String(ofertaConSug.sku_nodo);
        const sku2 = String(ofertaExtra.sku_nodo);

        // Baseline antes de crear los pedidos sintéticos
        const preRes = await httpJson(`${PROD_URL}/api/produccion/pedidos-articulos?incluir_completos=true`);
        assert.strictEqual(preRes.status, 200);
        const preMap = new Map((preRes.json.data || []).map(x => [String(x.articulo_numero).trim().toUpperCase(), x]));
        const prePed1 = Number(preMap.get(sku1.toUpperCase())?.pedido_total || 0);
        const preStk1 = Number(preMap.get(sku1.toUpperCase())?.stock_disponible || 0);

        // Calcular cantidad que garantiza faltante > 0 en sku1 (sin mutar stock real)
        const stkReal1Row = (await db.query(`SELECT COALESCE(stock_consolidado, 0) AS stk FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = UPPER($1) LIMIT 1`, [sku1])).rows[0];
        const stkReal1 = Math.max(0, Number(stkReal1Row?.stk || 0));
        const cantNodoSku1 = 2;
        const cantMayoristaSku1 = Math.max(2, Math.ceil(stkReal1) + 3);
        const cantMayoristaSku2 = 5;

        // 1. Crear pedido confirmado Pulpha (entra en Imprimir)
        const pedRes = await nodosService.crearPedidoVecinoTienda('pulpha', {
            vecino_nombre: 'Test Consolidador Carros',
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
                altura: '123',
                latitud: -34.9205,
                longitud: -57.9536
            },
            items: [{ oferta_id: ofertaConSug.oferta_id, cantidad: cantNodoSku1 }]
        });
        const pid = Number(pedRes.pedido.id);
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
        await nodosService.sincronizarNodosConCircuitoOperativoLamda(null, { clienteOperativoId: pul.cliente_operativo_id });
        const pedMirror = (await db.query(`SELECT presupuesto_id_local FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pid])).rows[0];
        createdPresupuestos.push(Number(pedMirror.presupuesto_id_local));

        // 2. Crear presupuesto mayorista en Imprimir con el MISMO sku1 + sku2
        const cliMayorista = (await db.query(`SELECT cliente_id FROM public.clientes WHERE cliente_id < 9000 ORDER BY cliente_id ASC LIMIT 1`)).rows[0];
        assert(cliMayorista, 'Debe existir al menos 1 cliente mayorista habitual');
        const extMay = `TEST-CARRO-MAY-${Date.now()}`;
        const fechaHoy = new Date().toISOString().slice(0, 10);
        const insPres = await db.query(
            `INSERT INTO public.presupuestos (id_presupuesto_ext, id_cliente, fecha, estado, secuencia, activo, estado_logistico)
             VALUES ($1, $2, $3::date, 'Presupuesto/Orden', 'Imprimir', true, 'PENDIENTE')
             RETURNING id`,
            [extMay, String(cliMayorista.cliente_id), fechaHoy]
        );
        const presMayId = Number(insPres.rows[0].id);
        createdPresupuestos.push(presMayId);

        await db.query(
            `INSERT INTO public.presupuestos_detalles (id_presupuesto, id_presupuesto_ext, articulo, cantidad)
             VALUES ($1, $2, $3, $4), ($1, $2, $5, $6)`,
            [presMayId, extMay, sku1, cantMayoristaSku1, sku2, cantMayoristaSku2]
        );

        // 3. Consultar /api/produccion/pedidos-articulos y validar cardinalidad 1:1 y suma exacta
        const artRes = await httpJson(`${PROD_URL}/api/produccion/pedidos-articulos?incluir_completos=true`);
        assert.strictEqual(artRes.status, 200, `pedidos-articulos devolvió ${artRes.status}: ${artRes.text}`);
        const rows = artRes.json.data || [];
        assert(rows.length > 0, 'Debe devolver artículos');

        const seenSkus = new Map();
        for (const r of rows) {
            const k = String(r.articulo_numero || '').trim().toUpperCase();
            assert(k, 'Cada fila debe tener articulo_numero');
            assert.strictEqual(seenSkus.has(k), false, `SKU duplicado en /pedidos-articulos: ${k}`);
            seenSkus.set(k, r);
        }

        const item1 = seenSkus.get(sku1.toUpperCase());
        assert(item1, `${sku1} debe figurar en /pedidos-articulos`);
        const esperadoPed1 = Number((prePed1 + cantNodoSku1 + cantMayoristaSku1).toFixed(2));
        assert.strictEqual(Number(item1.pedido_total), esperadoPed1, `pedido_total de ${sku1} debe sumar Nodo (${cantNodoSku1}) + Mayorista (${cantMayoristaSku1}) sin multiplicar`);
        assert(Number(item1.faltante) > 0, `${sku1} debe tener faltante > 0`);

        // 4. Crear carro automático con el faltante consolidado exacto
        const userRow = (await db.query(`SELECT id FROM public.usuarios WHERE activo = true ORDER BY id ASC LIMIT 1`)).rows[0];
        assert(userRow);
        const carroRes = await httpJson(`${PROD_URL}/api/produccion/carro`, 'POST', {
            usuarioId: Number(userRow.id),
            enAuditoria: false,
            tipoCarro: 'interna',
            lineaNegocio: 2
        });
        assert(carroRes.status === 200 || carroRes.status === 201, `Crear carro falló: ${carroRes.text}`);
        const carroId = Number(carroRes.json.id);
        assert(carroId > 0);
        createdCarros.push(carroId);

        const addRes = await httpJson(`${PROD_URL}/api/produccion/carro/${carroId}/articulo`, 'POST', {
            articulo_numero: item1.articulo_numero,
            descripcion: item1.descripcion || item1.articulo_numero,
            cantidad: Number(item1.faltante),
            usuarioId: Number(userRow.id)
        });
        assert(addRes.status === 200 || addRes.status === 201, `Agregar artículo al carro falló: ${addRes.text}`);

        const caRows = (await db.query(`SELECT articulo_numero, cantidad FROM public.carros_articulos WHERE carro_id = $1`, [carroId])).rows;
        assert.strictEqual(caRows.length, 1, 'carros_articulos debe contener exactamente 1 fila para el artículo consolidado');
        assert.strictEqual(Number(caRows[0].cantidad), Number(item1.faltante), 'Cantidad en carros_articulos debe coincidir 1:1 con el faltante consolidado');

        console.log(`✅ [TEST-CARROS] OK! 0 SKUs duplicados (${rows.length} únicos), ${sku1} consolidado=${item1.pedido_total} (faltante=${item1.faltante}), carro #${carroId} con cantidad exacta.`);
    } finally {
        for (const cid of createdCarros) {
            await db.query(`DELETE FROM public.carros_articulos WHERE carro_id = $1`, [cid]).catch(() => {});
            await db.query(`DELETE FROM public.carros_produccion WHERE id = $1`, [cid]).catch(() => {});
        }
        if (createdPedidos.length > 0) {
            await db.query(`DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
        }
        if (createdPresupuestos.length > 0) {
            const exts = (await db.query(`SELECT id_presupuesto_ext FROM public.presupuestos WHERE id = ANY($1::int[])`, [createdPresupuestos])).rows.map(r => r.id_presupuesto_ext);
            if (exts.length > 0) {
                await db.query(`DELETE FROM public.presupuestos_detalles WHERE id_presupuesto_ext = ANY($1::text[])`, [exts]).catch(() => {});
            }
            await db.query(`DELETE FROM public.presupuestos WHERE id = ANY($1::int[])`, [createdPresupuestos]).catch(() => {});
        }
        await db.query(`DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE telefono_whatsapp IN ($1, '2219977661'))`, [TEL_TEST]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_vecinos WHERE telefono_whatsapp IN ($1, '2219977661')`, [TEL_TEST]).catch(() => {});
        await db.end().catch(() => {});
    }
}

main().catch((err) => {
    console.error('❌ [TEST-CARROS] FALLÓ:', err);
    process.exit(1);
});
