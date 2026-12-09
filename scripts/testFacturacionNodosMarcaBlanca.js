/**
 * Suite E2E — Facturación B2C Marca Blanca para Pedidos de Nodos (Laboratorio)
 * Verifica:
 * 1) Desbloqueo de paradas NL-* en Logística (:3005)
 * 2) Interno Puesto 90: BORRADOR -> APROBADA_LOCAL (0090 - 000000XX), 0 "LAMDA", 0 dirección depósito, 0 CUIT/IIBB, Pedido Pagado
 * 3) ARCA Factura B (simulada 79999...): BORRADOR -> APROBADA, IVA hacia atrás (10.5% + 21% + envío), Ley 27.743 IVA Contenido, Titular Fiscal + domicilio RG 1415, 0 "LAMDA"
 * 4) Blindaje CC (CB-NODO-*) y Stock (0 duplicación al emitir/anular) + desvinculación al eliminar borrador
 *
 * Uso:
 *   node scripts/testFacturacionNodosMarcaBlanca.js
 *   node scripts/testFacturacionNodosMarcaBlanca.js --keep-fixtures
 *   node scripts/testFacturacionNodosMarcaBlanca.js --cleanup-only
 */

require('dotenv').config();
const assert = require('assert');
const zlib = require('zlib');
const { Pool } = require('pg');

if (process.env.DB_NAME !== 'etiquetas_pruebas') {
    console.error(`❌ Abortado por seguridad: DB_NAME=${process.env.DB_NAME} (debe ser etiquetas_pruebas)`);
    process.exit(1);
}

const KEEP_FIXTURES = process.argv.includes('--keep-fixtures');
const CLEANUP_ONLY = process.argv.includes('--cleanup-only');

const LOGISTICA_URL = process.env.LOGISTICA_TEST_URL || 'http://127.0.0.1:3005';
const FACTURACION_URL = process.env.FACTURACION_TEST_URL || 'http://127.0.0.1:3004';
const TEST_PREFIX = 'NB-TEST-B2C-';

const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5432', 10),
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME
});

function extraerTextoYMetaPdf(pdfBuffer) {
    const rawLatin1 = pdfBuffer.toString('latin1');
    let combined = rawLatin1 + '\n';
    const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let match;
    while ((match = streamRegex.exec(rawLatin1)) !== null) {
        const chunk = Buffer.from(match[1], 'latin1');
        try {
            const inflated = zlib.inflateSync(chunk).toString('latin1');
            combined += inflated + '\n';
        } catch (_) {
            // Stream no comprimido
        }
    }
    // Reconstruir texto de PDFKit uniendo fragmentos dentro de [...] TJ sin romper por kerning (<41> etc.)
    const textoChunks = [];
    const lines = combined.split(/\r?\n/);
    for (const line of lines) {
        const parts = [];
        const tokRx = /\(([^()\\]*(?:\\.[^()\\]*)*)\)|<([0-9a-fA-F]{2,})>/g;
        let m;
        while ((m = tokRx.exec(line)) !== null) {
            if (m[1] !== undefined) {
                parts.push(m[1].replace(/\\([()\\])/g, '$1'));
            } else if (m[2] !== undefined && m[2].length % 2 === 0) {
                const s = Buffer.from(m[2], 'hex').toString('latin1');
                if (/^[\x20-\x7e\x80-\xff\s]+$/.test(s)) {
                    parts.push(s);
                }
            }
        }
        if (parts.length) textoChunks.push(parts.join(''));
    }
    const joined = textoChunks.join('\n');
    return {
        raw: combined + '\n' + joined,
        text: joined
    };
}

async function limpiarFixturesTest() {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const pedRes = await client.query(
            `SELECT id, presupuesto_id_local, factura_id FROM public.nodos_pedidos_vecinos WHERE codigo_pedido LIKE $1`,
            [`${TEST_PREFIX}%`]
        );
        const pedidoIds = pedRes.rows.map(r => r.id);
        const presuIds = pedRes.rows.map(r => r.presupuesto_id_local).filter(Boolean);

        const facIdsRes = await client.query(
            `SELECT id FROM public.factura_facturas WHERE pedido_nodo_id = ANY($1::int[]) OR presupuesto_id = ANY($2::int[])`,
            [pedidoIds.length ? pedidoIds : [-1], presuIds.length ? presuIds : [-1]]
        );
        const facIds = facIdsRes.rows.map(r => r.id);
        if (facIds.length) {
            await client.query(`DELETE FROM public.factura_afip_wsfe_logs WHERE factura_id = ANY($1::int[])`, [facIds]);
            await client.query(`DELETE FROM public.factura_factura_items WHERE factura_id = ANY($1::int[])`, [facIds]);
            await client.query(`UPDATE public.nodos_pedidos_vecinos SET factura_id = NULL WHERE factura_id = ANY($1::int[])`, [facIds]);
            await client.query(`DELETE FROM public.factura_facturas WHERE id = ANY($1::int[])`, [facIds]);
        }
        if (pedidoIds.length) {
            await client.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = ANY($1::int[])`, [pedidoIds]);
            await client.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = ANY($1::int[])`, [pedidoIds]);
            await client.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])`, [pedidoIds]);
        }
        if (presuIds.length) {
            await client.query(`DELETE FROM public.presupuestos_detalles WHERE id_presupuesto = ANY($1::int[])`, [presuIds]);
            await client.query(`DELETE FROM public.presupuestos WHERE id = ANY($1::int[])`, [presuIds]);
        }
        await client.query('COMMIT');
        console.log(`🧹 Fixtures limpios (${pedidoIds.length} pedidos, ${facIds.length} facturas, ${presuIds.length} presupuestos).`);
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

async function crearPedidoNodoPrueba({
    sufijo,
    nombreVecino,
    dni,
    direccion,
    estadoPago,
    cargoEnvio = 1500
}) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const nodoRes = await client.query(
            `SELECT nm.id, nm.codigo_nodo, nm.bunker_cliente_id, bc.lomas_soft_id
             FROM public.nodos_maestro nm
             JOIN public.bunker_clientes bc ON bc.id = nm.bunker_cliente_id
             WHERE nm.slug = 'pulpha'
             LIMIT 1`
        );
        assert(nodoRes.rows.length === 1, 'Debe existir el nodo pulpha');
        const nodo = nodoRes.rows[0];
        const clienteId = parseInt(nodo.lomas_soft_id, 10);

        const artRes = await client.query(
            `SELECT nac.id AS articulo_catalogo_id, ba.articulo_id AS sku, ba.descripcion_generada AS nombre,
                    ba.porcentaje_iva, COALESCE(ba.costo_base, 1000) AS costo_base
             FROM public.nodos_articulos_catalogo nac
             JOIN public.bunker_articulos ba ON ba.articulo_id = nac.sku_nodo
             WHERE ba.articulo_id IN ('LNX1', 'FGKx1K')
             ORDER BY ba.porcentaje_iva ASC
             LIMIT 2`
        );
        let artItems = artRes.rows;
        if (artItems.length < 2) {
            const fallbackRes = await client.query(
                `SELECT nac.id AS articulo_catalogo_id, ba.articulo_id AS sku, ba.descripcion_generada AS nombre,
                        ba.porcentaje_iva, COALESCE(ba.costo_base, 1000) AS costo_base
                 FROM public.nodos_articulos_catalogo nac
                 JOIN public.bunker_articulos ba ON ba.articulo_id = nac.sku_nodo
                 LIMIT 2`
            );
            artItems = fallbackRes.rows;
        }
        assert(artItems.length >= 2, 'Debe haber al menos 2 artículos en nodos_articulos_catalogo');

        const qty1 = 2;
        const unit1 = 3850.50;
        const sub1 = Math.round(qty1 * unit1 * 100) / 100; // 7701.00
        const qty2 = 1;
        const unit2 = 12450.25;
        const sub2 = Math.round(qty2 * unit2 * 100) / 100; // 12450.25
        const subtotalProductos = Math.round((sub1 + sub2) * 100) / 100;
        const totalVecino = Math.round((subtotalProductos + cargoEnvio) * 100) / 100;
        const base1 = Math.round(Number(artItems[0].costo_base) * qty1 * 100) / 100;
        const base2 = Math.round(Number(artItems[1].costo_base) * qty2 * 100) / 100;
        const totalBaseLamda = Math.round((base1 + base2) * 100) / 100;

        const maxPresuRes = await client.query(`SELECT COALESCE(MAX(id), 8000000) + 1 AS next_id FROM public.presupuestos`);
        const presuId = Number(maxPresuRes.rows[0].next_id);
        await client.query(
            `INSERT INTO public.presupuestos (id, id_presupuesto_ext, id_cliente, fecha, estado, secuencia, tipo_comprobante, descuento, nota)
             VALUES ($1, $2, $3, CURRENT_DATE, 'Presupuesto/Orden', 'Pedido_Listo', 'Orden Fulfillment Paquetería', 0, $4)`,
            [presuId, `${TEST_PREFIX}${sufijo}`, String(clienteId), `Pulpha ${TEST_PREFIX}${sufijo}`]
        );
        await client.query(
            `INSERT INTO public.presupuestos_detalles (id_presupuesto, id_presupuesto_ext, articulo, cantidad, valor1, camp2)
             VALUES ($1, $2, $3, $4, $5, 0.21), ($1, $2, $6, $7, $8, 0.21)`,
            [presuId, `${TEST_PREFIX}${sufijo}`, artItems[0].sku, qty1, Number(artItems[0].costo_base), artItems[1].sku, qty2, Number(artItems[1].costo_base)]
        );

        const codigoPedido = `${TEST_PREFIX}${sufijo}`;
        const pedRes = await client.query(
            `INSERT INTO public.nodos_pedidos_vecinos (
                codigo_pedido, nodo_id, vecino_nombre, vecino_telefono, vecino_email, destinatario_dni,
                modalidad_entrega, direccion_entrega, domicilio_calle, domicilio_altura,
                franja_codigo_cliente, franja_horaria_cliente, fecha_entrega_comprometida, fecha_entrega_label,
                medio_pago, estado_pago, estado_operativo, estado_entrega_lamda, debito_cta_cte_registrado,
                subtotal_productos_vecino, cargo_envio_barrial, total_vecino, total_base_lamda, ganancia_total_gestor,
                presupuesto_id_local, secuencia_operativa_lamda, stock_descontado_fulfillment, stock_descontado_deposito,
                latitud, longitud, gps_origen
             ) VALUES (
                $1, $2, $3, '2215551122', 'comprador.test@example.com', $4,
                'ENVIO_LOCAL_PROGRAMADO', $5, 'Calle 47', '812',
                'TARDE_13_18', '13 a 18 hs', CURRENT_DATE, 'Jueves de Prueba',
                'TRANSFERENCIA', $6, 'LISTO_RUTA_LAMDA', 'PENDIENTE_ASIGNAR', true,
                $7, $8, $9, $10, $11,
                $12, 'Pedido_Listo', true, true,
                -34.9214, -57.9544, 'CHECKOUT_MAPA'
             ) RETURNING id`,
            [
                codigoPedido, nodo.id, nombreVecino, dni, direccion,
                estadoPago,
                subtotalProductos, cargoEnvio, totalVecino, totalBaseLamda, Math.round((totalVecino - totalBaseLamda) * 100) / 100,
                presuId
            ]
        );
        const pedidoId = Number(pedRes.rows[0].id);

        await client.query(
            `INSERT INTO public.nodos_pedidos_items (
                pedido_id, articulo_catalogo_id, sku_nodo, nombre_publico, presentacion_etiqueta,
                cantidad, precio_unitario_vecino, precio_unitario_base_lamda,
                subtotal_vecino, subtotal_base_lamda, ganancia_item_gestor, nombre_vidriera_vecino
             ) VALUES
                ($1, $2, $3, $4::varchar, 'Unidad', $5, $6, $7, $8, $9, $10, $4::text),
                ($1, $11, $12, $13::varchar, 'Unidad', $14, $15, $16, $17, $18, $19, $13::text)`,
            [
                pedidoId, artItems[0].articulo_catalogo_id, artItems[0].sku, artItems[0].nombre,
                qty1, unit1, Number(artItems[0].costo_base), sub1, base1, Math.round((sub1 - base1) * 100) / 100,
                artItems[1].articulo_catalogo_id, artItems[1].sku, artItems[1].nombre,
                qty2, unit2, Number(artItems[1].costo_base), sub2, base2, Math.round((sub2 - base2) * 100) / 100
            ]
        );

        await client.query('COMMIT');
        return { pedidoId, presuId, codigoPedido, totalVecino, clienteId, nodoId: nodo.id };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

async function run() {
    await limpiarFixturesTest();
    if (CLEANUP_ONLY) {
        await pool.end();
        return;
    }

    try {
        console.log('🚀 Iniciando Test E2E de Facturación B2C Marca Blanca...');

        const ordInterno = await crearPedidoNodoPrueba({
            sufijo: 'INT1',
            nombreVecino: 'Juana Lucía Fernández',
            dni: '33445566',
            direccion: 'Calle 47 N° 812, La Plata',
            estadoPago: 'PAGADO',
            cargoEnvio: 1500
        });

        const ordArca = await crearPedidoNodoPrueba({
            sufijo: 'ARCA1',
            nombreVecino: 'Carlos Alberto Méndez',
            dni: '28990011',
            direccion: 'Diagonal 74 N° 1420, La Plata',
            estadoPago: 'PENDIENTE',
            cargoEnvio: 1200
        });

        // Guardar conteo baseline de CC total y stock de los SKU
        const ccBeforeRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM public.factura_cuenta_corriente_movimientos`);
        const ccNodoBeforeRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM public.nodos_movimientos_cta_cte WHERE nodo_id = $1`, [ordInterno.nodoId]);
        const stockBeforeRes = await pool.query(`SELECT numero, stock_ventas FROM public.articulos WHERE numero IN ('LNX1','FGKx1K') OR codigo_barras IN ('LNX1','FGKx1K') ORDER BY numero`);

        // 1. Verificar Logística expone NL-* con presupuesto_id_local
        const logRes = await fetch(`${LOGISTICA_URL}/api/logistica/rutas/presupuestos-disponibles`);
        assert.strictEqual(logRes.status, 200, 'Logística disponibles debe responder 200');
        const logJson = await logRes.json();
        const listaLogistica = logJson.data || logJson.presupuestos || (Array.isArray(logJson) ? logJson : []);
        const itemNl = listaLogistica.find(p => String(p.id) === `NL-${ordInterno.pedidoId}`);
        assert(itemNl, `Logística debe listar NL-${ordInterno.pedidoId}`);
        assert.strictEqual(Number(itemNl.presupuesto_id_local), ordInterno.presuId, 'Logística debe exponer presupuesto_id_local');
        console.log(`✅ Test 1 OK: Logística expone ${itemNl.id} -> presupuesto_id_local=${itemNl.presupuesto_id_local}`);

        // 2. Crear BORRADOR Interno (Puesto 90)
        const draftIntRes = await fetch(`${LOGISTICA_URL}/api/facturacion/presupuestos/${ordInterno.presuId}/facturar-local`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
        });
        assert.strictEqual(draftIntRes.status, 201, 'facturar-local debe devolver HTTP 201 (BORRADOR)');
        const draftIntJson = await draftIntRes.json();
        const fidInt = draftIntJson.data.factura_id;

        const detInt1 = await (await fetch(`${FACTURACION_URL}/facturacion/facturas/${fidInt}`)).json();
        assert.strictEqual(detInt1.data.estado, 'BORRADOR', 'Comprobante interno debe ingresar en BORRADOR');
        assert.strictEqual(Boolean(detInt1.data.es_venta_nodo_b2c), true, 'es_venta_nodo_b2c debe ser true');
        assert.strictEqual(detInt1.data.razon_social, 'Juana Lucía Fernández', 'Receptor debe ser el comprador final');
        assert(Math.abs(Number(detInt1.data.imp_total) - ordInterno.totalVecino) < 0.01, `imp_total ${detInt1.data.imp_total} debe igualar total_vecino ${ordInterno.totalVecino}`);
        assert(detInt1.data.nodo_logo_data_url && detInt1.data.nodo_logo_data_url.startsWith('data:image/png;base64,'), 'Debe adjuntar logo PNG del nodo');

        const pedLinkRes = await pool.query(`SELECT factura_id FROM public.nodos_pedidos_vecinos WHERE id = $1`, [ordInterno.pedidoId]);
        assert.strictEqual(Number(pedLinkRes.rows[0].factura_id), Number(fidInt), 'nodos_pedidos_vecinos.factura_id debe quedar vinculado');

        // PDF en estado BORRADOR
        const pdfDraftHttp = await fetch(`${FACTURACION_URL}/facturacion/facturas/${fidInt}/pdf`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
        assert.strictEqual(pdfDraftHttp.status, 200, 'POST /pdf borrador debe responder 200');
        const pdfDraftBuf = Buffer.from(await pdfDraftHttp.arrayBuffer());
        const pdfDraftParsed = extraerTextoYMetaPdf(pdfDraftBuf);
        assert(!/lamda/i.test(pdfDraftParsed.raw), 'PDF BORRADOR no debe mencionar LAMDA en cuerpo ni metadatos');
        assert(pdfDraftParsed.text.includes(`Borrador #${fidInt}`), 'PDF BORRADOR debe indicar Borrador #<id>');
        assert(!pdfDraftParsed.text.includes('0090 - 00000000'), 'PDF BORRADOR no debe mostrar 0090 - 00000000');
        console.log(`✅ Test 2 OK: Borrador Interno #${fidInt} exacto ($${detInt1.data.imp_total}), logo PNG, 0 "LAMDA", 0 0090-00000000`);

        // 3. Aprobar Interno manualmente -> 0090 - 000000XX
        const emitIntRes = await fetch(`${FACTURACION_URL}/facturacion/facturas/${fidInt}/emitir`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
        assert.strictEqual(emitIntRes.status, 200, 'emitir interna debe devolver 200');
        const emitIntJson = await emitIntRes.json();
        assert.strictEqual(emitIntJson.data.estado, 'APROBADA_LOCAL', 'Debe pasar a APROBADA_LOCAL');
        assert(Number(emitIntJson.data.nro_interno) > 0, 'Debe asignar nro_interno > 0');

        const pdfIntApprHttp = await fetch(`${FACTURACION_URL}/facturacion/facturas/${fidInt}/pdf`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
        assert.strictEqual(pdfIntApprHttp.status, 200, 'POST /pdf interno aprobado debe responder 200');
        const pdfIntApprBuf = Buffer.from(await pdfIntApprHttp.arrayBuffer());
        const pdfIntAppr = extraerTextoYMetaPdf(pdfIntApprBuf);
        const nroExpected = `0090 - ${String(emitIntJson.data.nro_interno).padStart(8, '0')}`;
        assert(pdfIntAppr.text.includes(nroExpected), `PDF Interno aprobado debe mostrar ${nroExpected}`);
        assert(pdfIntAppr.text.includes('PEDIDO PAGADO'), 'PDF Interno pagado debe mostrar PEDIDO PAGADO');
        assert(!/lamda/i.test(pdfIntAppr.raw), 'PDF Interno aprobado debe tener 0 LAMDA en cuerpo y Author');
        assert(!pdfIntAppr.text.includes('23-24892174-9'), 'PDF Interno no debe mostrar CUIT/IIBB');
        assert(!pdfIntAppr.text.includes('Av. 19'), 'PDF Interno no debe mostrar dirección de depósito');
        console.log(`✅ Test 3 OK: Interno APROBADA_LOCAL (${nroExpected}), PEDIDO PAGADO, 0 CUIT/depósito/LAMDA`);

        // 4. Factura B ARCA simulada en Lab
        const draftArcaRes = await fetch(`${FACTURACION_URL}/facturacion/presupuestos/${ordArca.presuId}/facturar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
        });
        assert.strictEqual(draftArcaRes.status, 201, 'facturar ARCA debe devolver 201 BORRADOR');
        const fidArca = (await draftArcaRes.json()).data.factura_id;

        const detArca = (await (await fetch(`${FACTURACION_URL}/facturacion/facturas/${fidArca}`)).json()).data;
        assert.strictEqual(Number(detArca.tipo_cbte), 6, 'Debe ser Factura B (tipo_cbte=6)');
        assert.strictEqual(Number(detArca.condicion_iva_id), 5, 'Debe ser Consumidor Final (5)');
        assert.strictEqual(Number(detArca.doc_tipo), 96, 'Debe detectar DNI (96)');
        assert.strictEqual(String(detArca.doc_nro), '28990011', 'Debe copiar DNI del comprador');
        assert(Math.abs((Number(detArca.imp_neto) + Number(detArca.imp_iva)) - ordArca.totalVecino) < 0.01, 'Neto + IVA debe igualar total_vecino');

        const emitArcaRes = await fetch(`${FACTURACION_URL}/facturacion/facturas/${fidArca}/emitir`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
        assert.strictEqual(emitArcaRes.status, 200, 'emitir ARCA simulada debe devolver 200');
        const emitArcaJson = await emitArcaRes.json();
        assert.strictEqual(emitArcaJson.data.estado, 'APROBADA', 'Factura B ARCA simulada debe quedar APROBADA');
        assert(/^(79999|99999)/.test(String(emitArcaJson.data.cae)), `CAE simulado en Lab esperado 79999/99999..., obtenido: ${emitArcaJson.data.cae}`);

        const pdfArcaHttp = await fetch(`${FACTURACION_URL}/facturacion/facturas/${fidArca}/pdf`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
        assert.strictEqual(pdfArcaHttp.status, 200, 'POST /pdf ARCA B debe responder 200');
        const pdfArcaBuf = Buffer.from(await pdfArcaHttp.arrayBuffer());
        const pdfArca = extraerTextoYMetaPdf(pdfArcaBuf);
        assert(!/lamda/i.test(pdfArca.raw), 'PDF Factura B ARCA no debe mencionar LAMDA en ningún lado');
        assert(!/dep[oó]sito/i.test(pdfArca.text), 'PDF Factura B ARCA no debe mencionar Depósito');
        assert(!pdfArca.text.includes('ACCESO PORTAL B2B'), 'PDF Factura B ARCA no debe mostrar Portal B2B');
        assert(pdfArca.text.includes('Serrano Mart'), 'PDF Factura B ARCA debe mostrar Titular Fiscal');
        assert(pdfArca.text.includes('Av. 19'), 'PDF Factura B ARCA debe mostrar domicilio comercial RG 1415');
        assert(pdfArca.text.includes('Ley 27.743') && pdfArca.text.includes('IVA Contenido'), 'PDF Factura B ARCA debe mostrar Transparencia Fiscal Ley 27.743');
        assert(pdfArca.text.includes('PULPHA.LA.PLATA'), 'PDF Factura B ARCA impaga debe mostrar alias propio de Pulpha');
        console.log(`✅ Test 4 OK: Factura B ARCA #${fidArca} CAE=${emitArcaJson.data.cae}, Ley 27.743, RG 1415, 0 LAMDA`);

        // 5. Anular Factura B ARCA y verificar 0 CC y 0 Stock
        const anularRes = await fetch(`${FACTURACION_URL}/facturacion/facturas/${fidArca}/anular`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ usuario: 'QA-Test' })
        });
        assert.strictEqual(anularRes.status, 200, 'anular B2C debe devolver 200');
        const ncData = (await anularRes.json()).data;
        assert.strictEqual(Number(ncData.tipo_cbte), 8, 'Anulación de Factura B debe generar NC B (8)');
        assert.strictEqual(Boolean(ncData.es_venta_nodo_b2c), true, 'NC heredada debe preservar es_venta_nodo_b2c=true');
        assert.strictEqual(Boolean(ncData.stock_descontado), true, 'NC heredada debe preservar stock_descontado=true');

        // Verificar que ni CC de Pulpha ni Stock cambiaron durante todo el circuito
        const ccAfterRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM public.factura_cuenta_corriente_movimientos`);
        const ccNodoAfterRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM public.nodos_movimientos_cta_cte WHERE nodo_id = $1`, [ordInterno.nodoId]);
        const stockAfterRes = await pool.query(`SELECT numero, stock_ventas FROM public.articulos WHERE numero IN ('LNX1','FGKx1K') OR codigo_barras IN ('LNX1','FGKx1K') ORDER BY numero`);
        assert.strictEqual(ccAfterRes.rows[0].cnt, ccBeforeRes.rows[0].cnt, 'NO debe crearse movimiento en factura_cuenta_corriente_movimientos');
        assert.strictEqual(ccNodoAfterRes.rows[0].cnt, ccNodoBeforeRes.rows[0].cnt, 'NO debe crearse movimiento en nodos_movimientos_cta_cte');
        assert.deepStrictEqual(stockAfterRes.rows, stockBeforeRes.rows, 'NO debe modificarse el stock físico');
        console.log(`✅ Test 5 OK: NC B #${ncData.id} segura + CC (0 nuevos movs) + Stock intacto`);

        // 6. Test de eliminación de borrador y restauración de vínculo
        const ordDel = await crearPedidoNodoPrueba({
            sufijo: 'DEL1',
            nombreVecino: 'Test Borrar Borrador',
            dni: '30111222',
            direccion: 'Calle 7 N° 100, La Plata',
            estadoPago: 'PENDIENTE',
            cargoEnvio: 0
        });
        const delDraftRes = await (await fetch(`${LOGISTICA_URL}/api/facturacion/presupuestos/${ordDel.presuId}/facturar-local`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }
        })).json();
        const delFid = delDraftRes.data.factura_id;
        const delHttpRes = await fetch(`${FACTURACION_URL}/facturacion/facturas/${delFid}`, { method: 'DELETE' });
        assert.strictEqual(delHttpRes.status, 200, 'Eliminar borrador B2C debe devolver 200');
        const checkLinkAfterDel = await pool.query(`SELECT factura_id FROM public.nodos_pedidos_vecinos WHERE id = $1`, [ordDel.pedidoId]);
        assert.strictEqual(checkLinkAfterDel.rows[0].factura_id, null, 'Al eliminar borrador, nodos_pedidos_vecinos.factura_id debe volver a NULL');
        console.log(`✅ Test 6 OK: DELETE borrador #${delFid} desvincular pedido #${ordDel.pedidoId} correctamente`);

        // Si --keep-fixtures, crear 1 borrador interno pendiente + conservar facturas emitidas para QA visual en Chromium
        if (KEEP_FIXTURES) {
            const ordDraft = await crearPedidoNodoPrueba({
                sufijo: 'BORR1',
                nombreVecino: 'Sofía Valentina Gómez',
                dni: '36112233',
                direccion: 'Calle 12 N° 540, La Plata',
                estadoPago: 'PENDIENTE',
                cargoEnvio: 1200
            });
            const dRes = await (await fetch(`${LOGISTICA_URL}/api/facturacion/presupuestos/${ordDraft.presuId}/facturar-local`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }
            })).json();
            console.log(`🎯 FIXTURES_QA=${JSON.stringify({
                nl_id: `NL-${ordDraft.pedidoId}`,
                borrador_interno_id: dRes.data.factura_id,
                aprobado_interno_id: fidInt,
                arca_b_id: fidArca
            })}`);
        } else {
            await limpiarFixturesTest();
        }
        console.log('🎉 TODOS LOS TESTS E2E DE FACTURACIÓN B2C MARCA BLANCA PASARON!');
    } finally {
        await pool.end();
    }
}

run().catch(async err => {
    console.error('❌ FALLO TEST E2E:', err);
    if (!KEEP_FIXTURES) {
        try { await limpiarFixturesTest(); } catch (_) {}
    }
    try { await pool.end(); } catch (_) {}
    process.exit(1);
});
