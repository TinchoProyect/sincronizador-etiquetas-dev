'use strict';

/**
 * Suite Exhaustiva E2E — Circuito Físico Unificado de Depósito para Nodos
 * (`Imprimir -> Hoja A4 Marca Blanca sin precios + QR Multirrol -> Armar_Pedido -> Par Zebra Asimétrico [Logo | Cliente+Teléfono] -> Pool NL- / Driver QR / Gestor Mostrador QR / Postventa Cliente`)
 *
 * 100% SOLO LABORATORIO (`LAMDA_MODO_LABORATORIO=true`, `DB_NAME=etiquetas_pruebas`).
 * Prueba contra los servidores locales corriendo en :3002 (Producción) y :3005 (Gateway/Logística).
 * Todo fixture creado durante la prueba se limpia en `finally`.
 */

const assert = require('assert');
const path = require('path');
const { PDFDocument } = require('pdf-lib');
const jsQR = require('jsqr');

try {
    require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
} catch (_) {}

const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
const modoLab = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
if (dbName !== 'etiquetas_pruebas' || modoLab !== 'true') {
    console.error('❌ [TEST-CIRCUITO] Bloqueado por seguridad: requiere DB_NAME=etiquetas_pruebas y LAMDA_MODO_LABORATORIO=true');
    process.exit(1);
}

const db = require('../src/produccion/config/database');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const { obtenerFichaDetalleNodo } = require('../src/produccion/services/nodosAnaliticaService');
const zplConv = require('../src/produccion/utils/zplLogoConverter');
const sharp = require('sharp');

const PROD_URL = 'http://127.0.0.1:3002';
const GW_URL = 'http://127.0.0.1:3005';

const TEL_TEST_PULPHA = '5492219988771';
const TEL_TEST_MANSO = '5492219988772';
const TEL_TEST_PARAISO = '5492219988773';
const TEL_TEST_MORO = '5492219988774';
const PIN_LP = { lat: -34.9205, lng: -57.9536 };

function afirmarSinLamda(texto, contexto) {
    assert.strictEqual(
        /\blamda\b/i.test(String(texto || '')) || /lamda-lp/i.test(String(texto || '')),
        false,
        `Violación Marca Blanca ("LAMDA") detectada en ${contexto}:\n${String(texto || '').slice(0, 600)}`
    );
}

async function httpReq(baseUrl, method, urlPath, body = null, headers = {}) {
    const h = { ...headers };
    if (body !== null && !h['Content-Type']) {
        h['Content-Type'] = 'application/json';
    }
    const res = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers: h,
        body: body !== null ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined
    });
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('application/pdf')) {
        const ab = await res.arrayBuffer();
        return { status: res.status, headers: res.headers, buffer: Buffer.from(ab), text: '', json: null };
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { status: res.status, headers: res.headers, buffer: null, text, json };
}

async function limpiarFixtures({ pedidosIds = [], presupuestosIds = [], lotesIds = [], rutasIds = [], telefonos = [], skuStockDelta = null, ccPulphaId = null }) {
    const allPeds = Array.from(new Set(pedidosIds.filter(Boolean)));
    const allPres = Array.from(new Set(presupuestosIds.filter(Boolean)));

    for (const rid of rutasIds) {
        await db.query(`DELETE FROM public.ruta_paradas WHERE id_ruta = $1`, [rid]).catch(() => {});
        await db.query(`DELETE FROM public.rutas WHERE id = $1`, [rid]).catch(() => {});
    }

    if (allPeds.length > 0) {
        const pedCodRows = await db.query(
            `SELECT id, codigo_pedido, presupuesto_id_local FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])`,
            [allPeds]
        ).catch(() => ({ rows: [] }));
        const cods = pedCodRows.rows.map(r => r.codigo_pedido).filter(Boolean);
        for (const r of pedCodRows.rows) {
            if (r.presupuesto_id_local) allPres.push(Number(r.presupuesto_id_local));
        }
        if (cods.length > 0) {
            await db.query(`DELETE FROM public.stock_ventas_movimientos WHERE referencia_pedido_codigo = ANY($1::text[])`, [cods]).catch(() => {});
        }
        await db.query(`DELETE FROM public.nodos_reservas_temporales_lineas WHERE pedido_id = ANY($1::int[])`, [allPeds]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = ANY($1::int[])`, [allPeds]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = ANY($1::int[])`, [allPeds]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_pedidos_cobros_banco WHERE pedido_id = ANY($1::int[])`, [allPeds]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_movimientos_cta_cte WHERE pedido_vecino_id = ANY($1::int[])`, [allPeds]).catch(() => {});
        await db.query(`DELETE FROM public.stock_ventas_movimientos WHERE id_presupuesto_origen IN (SELECT id FROM public.presupuestos WHERE id_presupuesto_ext IN (SELECT 'NB-NOD-' || codigo_pedido FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])))`, [allPeds]).catch(() => {});
    }
    const uniqPres = Array.from(new Set(allPres.filter(Boolean)));

    if (allPeds.length > 0) {
        await db.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = ANY($1::int[])`, [allPeds]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])`, [allPeds]).catch(() => {});
    }

    if (uniqPres.length > 0) {
        const extRows = await db.query(`SELECT id_presupuesto_ext FROM public.presupuestos WHERE id = ANY($1::int[])`, [uniqPres]).catch(() => ({ rows: [] }));
        const exts = extRows.rows.map(x => x.id_presupuesto_ext).filter(Boolean);
        if (exts.length > 0) {
            await db.query(`DELETE FROM public.factura_cuenta_corriente_movimientos WHERE concepto ILIKE ANY($1::text[])`, [exts.map(e => `%${e}%`)]).catch(() => {});
            await db.query(`DELETE FROM public.presupuestos_detalles WHERE id_presupuesto_ext = ANY($1::text[])`, [exts]).catch(() => {});
        }
        await db.query(`DELETE FROM public.presupuestos WHERE id = ANY($1::int[])`, [uniqPres]).catch(() => {});
    }

    if (lotesIds.length > 0) {
        await db.query(`DELETE FROM public.nodos_lotes_estacion WHERE id = ANY($1::int[])`, [lotesIds]).catch(() => {});
    }

    if (telefonos.length > 0) {
        await db.query(`DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE telefono_whatsapp = ANY($1::text[]))`, [telefonos]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_vecinos WHERE telefono_whatsapp = ANY($1::text[])`, [telefonos]).catch(() => {});
    }

    if (skuStockDelta && skuStockDelta.sku && skuStockDelta.stockOriginal != null) {
        await db.query(
            `UPDATE public.stock_real_consolidado
             SET stock_movimientos = COALESCE($3, stock_movimientos),
                 stock_consolidado = $2
             WHERE UPPER(articulo_numero) = UPPER($1) OR UPPER(codigo_barras) = UPPER($1)`,
            [skuStockDelta.sku, skuStockDelta.stockOriginal, skuStockDelta.stockMovOriginal]
        ).catch(() => {});
    }

    if (ccPulphaId) {
        await db.query(
            `DELETE FROM public.factura_cuenta_corriente_movimientos
             WHERE cuenta_corriente_id = $1 AND (concepto ILIKE '%Test%' OR concepto ILIKE '%NB-NOD-%' AND fecha_movimiento >= NOW() - INTERVAL '30 minutes' AND NOT EXISTS (SELECT 1 FROM public.presupuestos p WHERE concepto ILIKE '%' || p.id_presupuesto_ext || '%'))`,
            [ccPulphaId]
        ).catch(() => {});
        const sRes = await db.query(
            `SELECT COALESCE(SUM(CASE WHEN tipo_movimiento = 'DEBITO' THEN monto ELSE -monto END), 0)::numeric(14,2) AS saldo
             FROM public.factura_cuenta_corriente_movimientos WHERE cuenta_corriente_id = $1`,
            [ccPulphaId]
        ).catch(() => null);
        if (sRes && sRes.rows[0]) {
            await db.query(`UPDATE public.factura_cuentas_corrientes SET saldo = $1 WHERE id = $2`, [sRes.rows[0].saldo, ccPulphaId]).catch(() => {});
        }
    }
}

async function main() {
    console.log('🧪 [TEST-CIRCUITO] Iniciando Suite E2E Circuito Físico Unificado + Zebra Asimétrica + QR Multirrol...');

    const createdPedidos = [];
    const createdPresupuestos = [];
    const createdLotes = [];
    const createdRutas = [];
    let pulphaRow = null;
    let ccPulphaId = null;
    let ccPulphaSaldoAntes = 0;
    let ccCb38Antes = null;
    let skuStockRestore = null;
    let originalSwitchPulpha = false;

    try {
        // Pre-check nodos Pulpha, Manso y Paraíso
        const pulphaRes = await db.query(`SELECT * FROM public.nodos_maestro WHERE slug = 'pulpha' AND activo = true LIMIT 1`);
        assert.strictEqual(pulphaRes.rows.length, 1, 'Debe existir nodo pulpha activo');
        pulphaRow = pulphaRes.rows[0];
        originalSwitchPulpha = Boolean(pulphaRow.modulos_activos?.permitir_validacion_pago_manual);
        const pulphaGestorToken = pulphaRow.gestor_token || (await nodosService.generarGestorTokenNodo(pulphaRow.id));

        const mansoRes = await db.query(`SELECT * FROM public.nodos_maestro WHERE slug = 'manso' AND activo = true LIMIT 1`);
        assert.strictEqual(mansoRes.rows.length, 1, 'Debe existir nodo manso activo');
        const mansoRow = mansoRes.rows[0];

        const paraisoRes = await db.query(`SELECT * FROM public.nodos_maestro WHERE slug = 'paraiso' AND activo = true LIMIT 1`);
        assert.strictEqual(paraisoRes.rows.length, 1, 'Debe existir nodo paraiso activo');
        const paraisoRow = paraisoRes.rows[0];
        const paraisoGestorToken = paraisoRow.gestor_token || (await nodosService.generarGestorTokenNodo(paraisoRow.id));

        const ccPulphaRow = (await db.query(`SELECT id, saldo FROM public.factura_cuentas_corrientes WHERE codigo_bunker_cliente = $1 LIMIT 1`, [pulphaRow.codigo_bunker_cliente])).rows[0];
        assert(ccPulphaRow, 'Pulpha debe tener Cta Cte propia');
        ccPulphaId = Number(ccPulphaRow.id);
        ccPulphaSaldoAntes = Number(ccPulphaRow.saldo || 0);

        ccCb38Antes = (await db.query(
            `SELECT cc.id, cc.saldo, (SELECT COUNT(*)::int FROM public.factura_cuenta_corriente_movimientos m WHERE m.cuenta_corriente_id = cc.id) AS movs
             FROM public.factura_cuentas_corrientes cc WHERE cc.codigo_bunker_cliente = 'CB-0038' LIMIT 1`
        )).rows[0];

        // Oferta no-combo, no-pack con stock consistente >= 5 en Pulpha
        const portalPul = await httpReq(GW_URL, 'GET', '/api/produccion/nodos/portal/pulpha', null, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
        assert.strictEqual(portalPul.status, 200);
        const consistSkuRow = (await db.query(
            `SELECT src.articulo_numero, src.stock_consolidado, src.stock_movimientos
             FROM public.nodos_ofertas_gestor nog
             JOIN public.nodos_articulos_catalogo nac ON nac.id = nog.articulo_catalogo_id
             JOIN public.stock_real_consolidado src ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(nac.sku_nodo))
             WHERE nog.nodo_id = $1 AND nog.publicado_tienda = true
               AND COALESCE(nac.es_combo, false) = false
               AND COALESCE(src.es_pack, false) = false
               AND src.stock_consolidado >= 5
               AND ROUND(COALESCE(src.stock_lomasoft,0) + COALESCE(src.stock_movimientos,0) + COALESCE(src.stock_ajustes,0), 2) = ROUND(src.stock_consolidado, 2)
             ORDER BY nog.id ASC LIMIT 1`,
            [pulphaRow.id]
        )).rows[0];
        const ofertaPul = consistSkuRow
            ? (portalPul.json.ofertas_publicadas || []).find(o => String(o.sku_nodo).toUpperCase() === String(consistSkuRow.articulo_numero).toUpperCase())
            : (portalPul.json.ofertas_publicadas || []).find(o => Number(o.stock_disponible || 0) >= 5);
        assert(ofertaPul, 'Pulpha debe tener al menos 1 oferta con stock >= 5');

        const stockRow = (await db.query(
            `SELECT stock_consolidado, stock_movimientos FROM public.stock_real_consolidado WHERE UPPER(articulo_numero) = UPPER($1) OR UPPER(codigo_barras) = UPPER($1) LIMIT 1`,
            [ofertaPul.sku_nodo]
        )).rows[0];
        skuStockRestore = {
            sku: ofertaPul.sku_nodo,
            stockOriginal: stockRow ? Number(stockRow.stock_consolidado) : null,
            stockMovOriginal: stockRow ? Number(stockRow.stock_movimientos) : null
        };

        // =====================================================================
        // PILAR 1: Entrada obligatoria en 'Imprimir' y no-regresión en re-sync
        // =====================================================================
        const cotPul = await httpReq(GW_URL, 'POST', '/api/produccion/nodos/tienda/pulpha/cotizar-envio', {
            latitud: PIN_LP.lat, longitud: PIN_LP.lng, items: [{ oferta_id: ofertaPul.oferta_id, cantidad: 1 }]
        }, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
        assert.strictEqual(cotPul.status, 200);
        const opPul = cotPul.json.opciones[0];
        assert(opPul, 'Pulpha debe devolver opción local');

        const pedPulRes = await httpReq(GW_URL, 'POST', '/api/produccion/nodos/tienda/pulpha/pedido', {
            vecino_nombre: 'Lucía Fernández Gómez',
            vecino_telefono: TEL_TEST_PULPHA,
            vecino_email: 'lucia.fg@example.com',
            modalidad_entrega: 'PAQUETERIA_DOMICILIO',
            medio_pago: 'TRANSFERENCIA',
            latitud: PIN_LP.lat,
            longitud: PIN_LP.lng,
            gps_origen: 'VECINO_PIN_MAPA',
            domicilio_alias: 'Casa',
            domicilio_icono: 'CASA',
            marcar_domicilio_default: true,
            franja_codigo: 'TARDE',
            postal: {
                opcion_id: opPul.opcion_id,
                operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                modalidad_postal: 'DOMICILIO',
                provincia_codigo: 'AR-B',
                provincia_nombre: 'Buenos Aires',
                localidad_nombre: 'La Plata',
                calle: 'Calle 48',
                altura: '1120',
                piso_depto: '3B',
                referencias_domicilio: 'Timbre A',
                latitud: PIN_LP.lat,
                longitud: PIN_LP.lng
            },
            items: [{ oferta_id: ofertaPul.oferta_id, cantidad: 2 }]
        }, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
        assert(pedPulRes.status === 200 || pedPulRes.status === 201, `Crear pedido Pulpha falló: ${pedPulRes.text}`);
        const pedPulId = Number(pedPulRes.json.pedido_id || pedPulRes.json.pedido?.id);
        const pedPulCod = pedPulRes.json.codigo_pedido || pedPulRes.json.pedido?.codigo_pedido;
        const pedPulToken = pedPulRes.json.tracking_token || pedPulRes.json.pedido?.tracking_token;
        createdPedidos.push(pedPulId);

        // Activar llave manual temporalmente en Lab para confirmar pago como en producción
        const toggleOnRes = await httpReq(GW_URL, 'PUT', `/api/produccion/nodos/gestor/${pulphaRow.id}/config-logistica`, {
            permitir_validacion_pago_manual: true
        }, { 'X-Forwarded-Host': 'tienda.lamdaser.com', 'x-nodo-gestor-token': pulphaGestorToken });
        assert.strictEqual(toggleOnRes.status, 200, `Toggle ON falló: ${toggleOnRes.text}`);
        const valManualRes = await httpReq(PROD_URL, 'POST', `/api/produccion/nodos/pedidos/${pedPulId}/validar-pago-manual`, {
            motivo_codigo: 'A_CUENTA_CONFIANZA',
            observacion: 'Test E2E Circuito'
        });
        assert.strictEqual(valManualRes.status, 200, `Validación manual falló: ${valManualRes.text}`);

        const pedPulDb1 = (await db.query(`SELECT id, presupuesto_id_local, secuencia_operativa_lamda FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pedPulId])).rows[0];
        assert(pedPulDb1.presupuesto_id_local, 'Debe tener presupuesto_id_local espejo');
        createdPresupuestos.push(Number(pedPulDb1.presupuesto_id_local));

        const presPulDb1 = (await db.query(`SELECT id, id_presupuesto_ext, id_cliente, estado, secuencia, fecha FROM public.presupuestos WHERE id = $1`, [pedPulDb1.presupuesto_id_local])).rows[0];
        assert.strictEqual(presPulDb1.secuencia, 'Imprimir', `Pedido Pulpha recién pagado DEBE entrar en secuencia='Imprimir' (vino ${presPulDb1.secuencia})`);
        assert.strictEqual(pedPulDb1.secuencia_operativa_lamda, 'Imprimir');

        // Re-sincronizar y asegurar que tras pasar a Armar_Pedido no retrocede a Imprimir
        await db.query(`UPDATE public.presupuestos SET secuencia = 'Armar_Pedido' WHERE id = $1`, [presPulDb1.id]);
        await db.query(`UPDATE public.nodos_pedidos_vecinos SET secuencia_operativa_lamda = 'Armar_Pedido' WHERE id = $1`, [pedPulId]);
        await nodosService.sincronizarNodosConCircuitoOperativoLamda(null, { clienteOperativoId: pulphaRow.cliente_operativo_id });
        const presNoRegress = (await db.query(`SELECT secuencia FROM public.presupuestos WHERE id = $1`, [presPulDb1.id])).rows[0];
        assert.strictEqual(presNoRegress.secuencia, 'Armar_Pedido', 'Re-sync NUNCA debe hacer retroceder Armar_Pedido -> Imprimir');

        // Restaurar a 'Imprimir' para probar flujo real de impresión -> Armar_Pedido
        await db.query(`UPDATE public.presupuestos SET secuencia = 'Imprimir' WHERE id = $1`, [presPulDb1.id]);
        await db.query(`UPDATE public.nodos_pedidos_vecinos SET secuencia_operativa_lamda = 'Imprimir' WHERE id = $1`, [pedPulId]);
        console.log('✅ [1/6] PILAR 1 OK: Pulpha confirmado entra a Imprimir y re-sync no retrocede Armar_Pedido.');

        // =====================================================================
        // PILAR 2: Hoja A4 única Marca Blanca sin precios + Canasto summary
        // =====================================================================
        const fechaHoy = new Date(presPulDb1.fecha || new Date()).toISOString().slice(0, 10);
        const queryImpr = `fecha=${fechaHoy}&cliente_id=${presPulDb1.id_cliente}&presupuestos_ext_ids=${encodeURIComponent(presPulDb1.id_presupuesto_ext)}&contexto=produccion`;

        const htmlImprRes = await httpReq(PROD_URL, 'GET', `/api/produccion/impresion-presupuesto?${queryImpr}&formato=html`);
        assert.strictEqual(htmlImprRes.status, 200, `HTML impresión debe dar 200 (dio ${htmlImprRes.status})`);
        const htmlBodyText = htmlImprRes.text
            .replace(/<head[\s\S]*?<\/head>/gi, '')
            .replace(/<script[\s\S]*?<\/script>/gi, '')
            .replace(/<style[\s\S]*?<\/style>/gi, '')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ');
        afirmarSinLamda(htmlBodyText, 'Hoja A4 HTML Pulpha (texto visible)');
        afirmarSinLamda(htmlImprRes.text.replace(/<head[\s\S]*?<\/head>/gi, ''), 'Hoja A4 HTML Pulpha (body markup)');
        assert(htmlImprRes.text.includes('Lucía Fernández Gómez'), 'Hoja A4 debe mostrar nombre del comprador');
        assert(htmlBodyText.includes('Calle 48 Nº 1120'), `Hoja A4 debe mostrar domicilio real Calle 48 Nº 1120:\n${htmlBodyText}`);
        assert(/13[–:-]18\s*hs/i.test(htmlBodyText), `Hoja A4 debe mostrar franja 13–18 hs:\n${htmlBodyText}`);
        assert(htmlBodyText.includes('Pagado · Confirmado'), 'Hoja A4 debe mostrar Pagado · Confirmado');
        assert.strictEqual(/Retira en Pulpha/i.test(htmlBodyText), false, 'NO debe decir Retira en Pulpha en envío a domicilio');
        assert.strictEqual(/A confirmar/i.test(htmlBodyText), false, 'NO debe decir A confirmar cuando está pagado');
        assert.strictEqual(/\$\s*\d|\btotal\b/i.test(htmlBodyText), false, `Hoja A4 Pulpha NO debe mostrar precios ni importes:\n${htmlBodyText}`);
        assert(htmlBodyText.includes('ON') && htmlImprRes.text.includes(presPulDb1.id_presupuesto_ext), 'Hoja A4 debe incluir comandos/barcode de picking');
        // Decodificar cada <img src="data:image/png;base64,..."> del HTML con jsQR para verificar el QR real ?seguimiento=<token>
        const imgMatches = Array.from(htmlImprRes.text.matchAll(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g));
        const decodedQrs = [];
        for (const m of imgMatches) {
            try {
                const imgBuf = Buffer.from(m[1], 'base64');
                const { data: rgba, info } = await sharp(imgBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
                const qr = jsQR(new Uint8ClampedArray(rgba), info.width, info.height);
                if (qr && qr.data) decodedQrs.push(qr.data);
            } catch (_) {}
        }
        assert(
            decodedQrs.some(q => q.includes(`seguimiento=${pedPulToken}`)),
            `Hoja A4 debe incluir imagen QR decodificable con ?seguimiento=${pedPulToken}. QRs encontrados: ${JSON.stringify(decodedQrs)}`
        );

        const pdfImprRes = await httpReq(PROD_URL, 'GET', `/api/produccion/impresion-presupuesto?${queryImpr}&formato=pdf`);
        assert.strictEqual(pdfImprRes.status, 200, 'PDF impresión Pulpha debe dar 200');
        assert(pdfImprRes.buffer && pdfImprRes.buffer.length > 500, 'PDF no vacío');
        const pdfDocPul = await PDFDocument.load(pdfImprRes.buffer);
        assert.strictEqual(pdfDocPul.getPageCount(), 1, `Pedido individual Pulpha debe emitir EXACTAMENTE 1 hoja A4 (emitió ${pdfDocPul.getPageCount()})`);

        // Transicionar a Armar_Pedido (como hace produccion.js tras imprimir)
        const aArmarRes = await httpReq(PROD_URL, 'POST', '/api/produccion/actualizar-secuencia', {
            presupuestos_ids: [presPulDb1.id_presupuesto_ext],
            nueva_secuencia: 'Armar_Pedido'
        });
        assert.strictEqual(aArmarRes.status, 200);
        const presEnArmar = (await db.query(`SELECT secuencia FROM public.presupuestos WHERE id = $1`, [presPulDb1.id])).rows[0];
        assert.strictEqual(presEnArmar.secuencia, 'Armar_Pedido');

        // Probar Canasto Paraíso (summary sheet + cobro efectivo al entregar)
        const portalPar = await httpReq(GW_URL, 'GET', '/api/produccion/nodos/portal/paraiso', null, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
        assert.strictEqual(portalPar.status, 200);
        const ofertaPar = (portalPar.json.ofertas_publicadas || []).find(o => Number(o.stock_disponible || 0) >= 3) || (portalPar.json.ofertas_publicadas || [])[0];
        assert(ofertaPar, 'Paraíso debe tener ofertas publicadas');
        const pedParRes = await httpReq(GW_URL, 'POST', '/api/produccion/nodos/tienda/paraiso/pedido', {
            vecino_nombre: 'Mateo Canasto Prueba',
            vecino_telefono: TEL_TEST_PARAISO,
            modalidad_entrega: 'ENVIO_BARRIAL',
            medio_pago: 'EFECTIVO',
            calle: 'Calle 7',
            altura: '520',
            direccion_entrega: 'Calle 7 Nº 520',
            entrecalles_referencia: 'Entre 42 y 43',
            items: [{ oferta_id: ofertaPar.oferta_id, cantidad: 1 }]
        }, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
        assert(pedParRes.status === 200 || pedParRes.status === 201, `Pedido Paraíso falló: ${pedParRes.text}`);
        const pedParId = Number(pedParRes.json.pedido_id || pedParRes.json.pedido?.id);
        const pedParToken = pedParRes.json.tracking_token || pedParRes.json.pedido?.tracking_token;
        createdPedidos.push(pedParId);

        const codigoCanastoTest = `CN-TEST-${Date.now()}`;
        const labelCanastoTest = `Test Canasto ${Date.now()}`;
        const loteRes = await db.query(
            `INSERT INTO public.nodos_lotes_estacion (nodo_id, codigo_canasto, qr_maestro_payload, fecha_entrega_label, estado_canasto, total_bolsas, total_venta_vecinos, secuencia_operativa_lamda)
             VALUES ($1, $2, $3, $4, 'EN_ARMADO', 1, $5, 'Imprimir')
             RETURNING id`,
            [paraisoRow.id, codigoCanastoTest, codigoCanastoTest, labelCanastoTest, Number(pedParRes.json.total || 1000)]
        );
        const loteParId = Number(loteRes.rows[0].id);
        createdLotes.push(loteParId);
        await db.query(`UPDATE public.nodos_pedidos_vecinos SET lote_canasto_id = $1, estado_operativo = 'EN_PREPARACION' WHERE id = $2`, [loteParId, pedParId]);
        await nodosService.sincronizarNodosConCircuitoOperativoLamda(null, { clienteOperativoId: paraisoRow.cliente_operativo_id });

        const pedParDb = (await db.query(`SELECT presupuesto_id_local FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pedParId])).rows[0];
        createdPresupuestos.push(Number(pedParDb.presupuesto_id_local));
        const presParDb = (await db.query(`SELECT id_presupuesto_ext, id_cliente, fecha FROM public.presupuestos WHERE id = $1`, [pedParDb.presupuesto_id_local])).rows[0];
        const queryPar = `fecha=${new Date(presParDb.fecha || new Date()).toISOString().slice(0, 10)}&cliente_id=${presParDb.id_cliente}&presupuestos_ext_ids=${encodeURIComponent(presParDb.id_presupuesto_ext)}&contexto=produccion`;

        const htmlParRes = await httpReq(PROD_URL, 'GET', `/api/produccion/impresion-presupuesto?${queryPar}&formato=html`);
        assert.strictEqual(htmlParRes.status, 200);
        assert(htmlParRes.text.includes(codigoCanastoTest), 'Pedido Canasto debe conservar carátula resumen de canasto');
        assert(/Cobrar efectivo al entregar/i.test(htmlParRes.text), 'Pedido Canasto impago EFECTIVO debe mostrar Cobrar efectivo al entregar');
        const pdfParRes = await httpReq(PROD_URL, 'GET', `/api/produccion/impresion-presupuesto?${queryPar}&formato=pdf`);
        const pdfDocPar = await PDFDocument.load(pdfParRes.buffer);
        assert(pdfDocPar.getPageCount() >= 2, `Pedido Canasto debe emitir Carátula + Hoja individual (>=2 páginas, emitió ${pdfDocPar.getPageCount()})`);
        console.log('✅ [2/6] PILAR 2 OK: Hoja A4 única Marca Blanca sin precios + Canasto preservado.');

        // =====================================================================
        // PILAR 3: Pedido_Listo -> Par Zebra Asimétrico (0 QR, 0 LAMDA) + Auto-Promoción Local + Manso Postal intacto
        // =====================================================================
        // También creamos pedido postal Manso para confirmar que NO se autopromueve a envío postal ni NL-
        const portalManso = await httpReq(GW_URL, 'GET', '/api/produccion/nodos/portal/manso', null, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
        const ofertaMan = (portalManso.json.ofertas_publicadas || []).find(o => Number(o.stock_disponible || 0) >= 3) || (portalManso.json.ofertas_publicadas || [])[0];
        const cotMan = await httpReq(GW_URL, 'POST', '/api/produccion/nodos/tienda/manso/cotizar-envio', {
            codigo_postal: '1414', items: [{ oferta_id: ofertaMan.oferta_id, cantidad: 1 }]
        }, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
        const opMan = (cotMan.json?.opciones || [])[0] || {};
        const pedManRes = await httpReq(GW_URL, 'POST', '/api/produccion/nodos/tienda/manso/pedido', {
            vecino_nombre: 'Carlos Manso Postal',
            vecino_telefono: TEL_TEST_MANSO,
            destinatario_dni: '30111222',
            modalidad_entrega: 'PAQUETERIA_DOMICILIO',
            medio_pago: 'TRANSFERENCIA',
            postal: {
                opcion_id: opMan.opcion_id || null,
                operador_postal: opMan.operador_postal || 'CORREO_ARGENTINO',
                modalidad_postal: 'DOMICILIO',
                provincia_codigo: 'AR-C',
                provincia_nombre: 'CABA',
                localidad_nombre: 'CABA',
                codigo_postal: '1414',
                calle: 'Scalabrini Ortiz',
                altura: '1200',
                destinatario_dni: '30111222'
            },
            items: [{ oferta_id: ofertaMan.oferta_id, cantidad: 1 }]
        }, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
        assert(pedManRes.status === 200 || pedManRes.status === 201, `Pedido Manso falló: ${pedManRes.text}`);
        const pedManId = Number(pedManRes.json.pedido_id || pedManRes.json.pedido?.id);
        createdPedidos.push(pedManId);
        await db.query(
            `UPDATE public.nodos_pedidos_vecinos SET estado_pago = 'CONCILIADO_BANCO_LAMDA', impactado_cta_cte_pago = true, reserva_stock_estado = 'CONFIRMADA', estado_operativo = 'EN_PREPARACION' WHERE id = $1`,
            [pedManId]
        );
        await nodosService.sincronizarNodosConCircuitoOperativoLamda(null, { clienteOperativoId: mansoRow.cliente_operativo_id });
        const pedManDb = (await db.query(`SELECT presupuesto_id_local FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pedManId])).rows[0];
        createdPresupuestos.push(Number(pedManDb.presupuesto_id_local));
        const presManExt = (await db.query(`SELECT id_presupuesto_ext FROM public.presupuestos WHERE id = $1`, [pedManDb.presupuesto_id_local])).rows[0].id_presupuesto_ext;

        // Pasar Pulpha y Manso a Pedido_Listo
        const listoRes = await httpReq(PROD_URL, 'POST', '/api/produccion/actualizar-secuencia', {
            presupuestos_ids: [presPulDb1.id_presupuesto_ext, presManExt],
            nueva_secuencia: 'Pedido_Listo'
        });
        assert.strictEqual(listoRes.status, 200, `actualizar-secuencia a Pedido_Listo falló: ${listoRes.text}`);
        assert(listoRes.json.nodos_sync, 'actualizar-secuencia debe devolver nodos_sync');

        // Verificar ZPL asimétrico 1 y 2 copias via endpoint
        const zpl1Res = await httpReq(PROD_URL, 'GET', `/api/produccion/nodos/pedidos/${pedPulId}/etiqueta?copias=1`);
        assert.strictEqual(zpl1Res.status, 200, `ZPL endpoint falló: ${zpl1Res.text}`);
        const etq = zpl1Res.json.etiqueta || zpl1Res.json;
        assert(etq.zpl_cara_cliente.includes('^PW830') && etq.zpl_cara_cliente.includes('^LH0,0') && !etq.zpl_cara_cliente.includes('^LL280'), 'ZPL debe ser formato doble 830x200 sin ^LL280');
        assert(etq.zpl_cara_cliente.includes('^FB400,1,0,C'), 'ZPL debe centrar textos con ^FB400,1,0,C');
        assert(etq.zpl_cara_cliente.includes('^GFA,'), 'Columna izquierda ZPL debe tener logo 1-bit ^GFA');
        assert.strictEqual(etq.zpl_cara_cliente.includes('^BQ'), false, 'Zebra NO debe tener QR (^BQ)');
        assert.strictEqual(etq.zpl_cara_cliente.includes('ENV-'), false, 'Zebra asimétrica simple NO debe llevar ENV-');
        afirmarSinLamda(etq.zpl_cara_cliente, 'ZPL Asimétrico');
        assert(etq.zpl_cara_cliente.includes('LUCIA') && etq.zpl_cara_cliente.includes('FERNANDEZ'), `Columna derecha ZPL debe incluir nombre cliente:\n${etq.zpl_cara_cliente}`);
        assert(etq.zpl_cara_cliente.includes('2219988771'), `Columna derecha ZPL debe incluir teléfono:\n${etq.zpl_cara_cliente}`);
        assert(etq.zpl_cara_cliente.includes(pedPulCod), `Columna derecha ZPL debe incluir micro-ref #NB-:\n${etq.zpl_cara_cliente}`);

        const zpl2Res = await httpReq(PROD_URL, 'GET', `/api/produccion/nodos/deposito/fulfillment/${pedPulId}/etiqueta-zpl?copias=2`);
        assert.strictEqual(zpl2Res.status, 200);
        const zpl2Txt = (zpl2Res.json.etiqueta || zpl2Res.json).zpl_cara_cliente;
        assert(zpl2Txt.includes('BULTO 1/2') && zpl2Txt.includes('BULTO 2/2'), 'copias=2 debe imprimir 2 pares con BULTO 1/2 y BULTO 2/2');

        // Verificar autopromoción local Pulpha a LISTO_RUTA_LAMDA + NL- en Pool Logística
        const pedPulPostListo = (await db.query(`SELECT estado_operativo, estado_entrega_lamda, stock_descontado_fulfillment, debito_cta_cte_registrado FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pedPulId])).rows[0];
        assert.strictEqual(pedPulPostListo.estado_operativo, 'LISTO_RUTA_LAMDA', 'Pulpha en Pedido_Listo debe autopromoverse a LISTO_RUTA_LAMDA');
        assert.strictEqual(pedPulPostListo.estado_entrega_lamda, 'PENDIENTE_ASIGNAR');
        assert.strictEqual(pedPulPostListo.stock_descontado_fulfillment, true);
        assert.strictEqual(pedPulPostListo.debito_cta_cte_registrado, true);

        // Idempotencia: re-ejecutar sincronizarCambioSecuenciaDesdeLamda no duplica débito ni stock
        await nodosService.sincronizarCambioSecuenciaDesdeLamda([presPulDb1.id_presupuesto_ext], 'Pedido_Listo');
        const stockPostPromo = Number((await db.query(`SELECT stock_consolidado FROM public.stock_real_consolidado WHERE UPPER(articulo_numero) = UPPER($1) OR UPPER(codigo_barras) = UPPER($1) LIMIT 1`, [ofertaPul.sku_nodo])).rows[0]?.stock_consolidado || 0);
        assert.strictEqual(stockPostPromo, Number(skuStockRestore.stockOriginal) - 2, 'Stock debe descontar exactamente 2 unidades 1 sola vez');

        const ccCb38Despues = (await db.query(`SELECT cc.saldo, (SELECT COUNT(*)::int FROM public.factura_cuenta_corriente_movimientos m WHERE m.cuenta_corriente_id = cc.id) AS movs FROM public.factura_cuentas_corrientes cc WHERE cc.id = $1`, [ccCb38Antes.id])).rows[0];
        assert.strictEqual(Number(ccCb38Despues.saldo), Number(ccCb38Antes.saldo), 'CB-0038 debe permanecer intacta');
        assert.strictEqual(Number(ccCb38Despues.movs), Number(ccCb38Antes.movs), 'CB-0038 no debe recibir movimientos');

        const poolLogRes = await httpReq(GW_URL, 'GET', '/api/logistica/rutas/presupuestos-disponibles');
        assert.strictEqual(poolLogRes.status, 200);
        const itemsPool = Array.isArray(poolLogRes.json) ? poolLogRes.json : (poolLogRes.json.data || []);
        assert(itemsPool.some(x => String(x.id) === `NL-${pedPulId}`), `Pool Logística debe exponer NL-${pedPulId}`);

        // Manso postal queda en EMPAQUETADO_FULFILLMENT sin despacho postal prematuro
        const pedManPostListo = (await db.query(`SELECT estado_operativo, estado_entrega_lamda FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pedManId])).rows[0];
        assert.strictEqual(pedManPostListo.estado_operativo, 'EMPAQUETADO_FULFILLMENT', 'Postal Manso queda en EMPAQUETADO_FULFILLMENT esperando etiqueta Zipnova');
        console.log('✅ [3/6] PILAR 3 OK: Par Zebra asimétrico (0 QR, 0 LAMDA, Bulto 1/2-2/2) + Autopromoción NL- + 1x stock + Manso postal seguro.');

        // =====================================================================
        // PILAR 4: QR Postventa Cliente via Gateway :3005 (sin tocar ruta chofer)
        // =====================================================================
        const choferRow = (await db.query(`SELECT id FROM public.usuarios WHERE activo = true ORDER BY id ASC LIMIT 1`)).rows[0];
        const choferId = Number(choferRow.id);
        const tokenMovil = Buffer.from(`${choferId}:${Date.now()}`).toString('base64');

        const crearRutaRes = await httpReq(GW_URL, 'POST', '/api/logistica/rutas', {
            nombre_ruta: 'TEST E2E Circuito - Ruta Jueves',
            fecha_salida: '2026-12-10T08:30',
            id_chofer: choferId,
            id_vehiculo: 'LYU622',
            ids_presupuestos: [`NL-${pedPulId}`]
        });
        assert.strictEqual(crearRutaRes.status, 201, `Crear ruta falló: ${crearRutaRes.text}`);
        const rutaId = Number(crearRutaRes.json.data.id);
        createdRutas.push(rutaId);

        const iniRutaRes = await httpReq(GW_URL, 'PUT', `/api/logistica/movil/rutas/${rutaId}/estado`, {
            estado: 'EN_CAMINO', notificar_clientes: false
        }, { Authorization: `Bearer ${tokenMovil}` });
        assert.strictEqual(iniRutaRes.status, 200);

        const pvRes = await httpReq(
            GW_URL,
            'POST',
            `/api/produccion/nodos/tienda/pulpha/seguimiento/${pedPulToken}/postventa`,
            { confirmar_recepcion: true, calificacion_estrellas: 5, calificacion_comentario: 'Excelente calidad y entrega puntual!' },
            { 'X-Forwarded-Host': 'tienda.lamdaser.com' }
        );
        assert.strictEqual(pvRes.status, 200, `Postventa cliente via Gateway :3005 falló: ${pvRes.text}`);
        afirmarSinLamda(pvRes.text, 'Respuesta Postventa Cliente');
        assert.strictEqual(pvRes.json.postventa?.confirmada_por_cliente, true, `Postventa respuesta inesperada: ${pvRes.text}`);
        assert.strictEqual(pvRes.json.postventa?.calificacion_estrellas, 5, `Estrellas inesperadas: ${pvRes.text}`);

        // Verificar que la parada del chofer NO fue cerrada ni modificada
        const checkNoClose = (await db.query(
            `SELECT id_ruta_lamda, estado_entrega_lamda, orden_entrega_lamda, cliente_confirmo_recepcion_at, calificacion_estrellas, calificacion_comentario
             FROM public.nodos_pedidos_vecinos WHERE id = $1`,
            [pedPulId]
        )).rows[0];
        assert.strictEqual(Number(checkNoClose.id_ruta_lamda), rutaId, 'Postventa NO debe desmontar la ruta asignada');
        assert.strictEqual(checkNoClose.estado_entrega_lamda, 'EN_CAMINO', 'Postventa NUNCA debe cerrar la parada del chofer');
        assert(checkNoClose.cliente_confirmo_recepcion_at, 'Debe registrar cliente_confirmo_recepcion_at');
        assert.strictEqual(Number(checkNoClose.calificacion_estrellas), 5);

        // Gestor y Analítica PC deben mostrar la calificación
        const gestorRes = await httpReq(GW_URL, 'GET', '/api/produccion/nodos/portal/pulpha?vista=gestor', null, { 'X-Forwarded-Host': 'tienda.lamdaser.com', 'x-nodo-gestor-token': pulphaGestorToken });
        assert.strictEqual(gestorRes.status, 200);
        const ordGestor = (gestorRes.json.pedidos_nodo || gestorRes.json.pedidos || []).find(p => Number(p.id) === pedPulId);
        assert(ordGestor && Number(ordGestor.calificacion_estrellas) === 5 && ordGestor.cliente_confirmo_recepcion_at, 'Portal Gestor debe exponer calificación y confirmación');

        const analitica = await obtenerFichaDetalleNodo(pulphaRow.id, { limit: 50 });
        const pedAnalitica = (analitica.pedidos_recientes || []).find(p => Number(p.id) === pedPulId);
        assert(pedAnalitica && Number(pedAnalitica.calificacion_estrellas) === 5, 'Centro Nodos Analítica debe exponer calificación');

        // Blindaje Gestor: en Pulpha (reparto programado) NO puede marcar ENTREGADO ni usar QR mostrador
        const blkGestorPulphaEnt = await httpReq(
            GW_URL,
            'POST',
            `/api/produccion/nodos/gestor/${pulphaRow.id}/pedidos/${pedPulId}/estado-entrega`,
            { accion: 'ENTREGADO' },
            { 'X-Forwarded-Host': 'tienda.lamdaser.com', 'x-nodo-gestor-token': pulphaGestorToken }
        );
        assert.strictEqual(blkGestorPulphaEnt.status, 403, `Gestor Pulpha no puede marcar ENTREGADO (dio ${blkGestorPulphaEnt.status}: ${blkGestorPulphaEnt.text})`);
        afirmarSinLamda(blkGestorPulphaEnt.text, 'Error bloqueo entrega Gestor Pulpha');

        const blkGestorPulphaQr = await httpReq(
            GW_URL,
            'POST',
            `/api/produccion/nodos/gestor/${pulphaRow.id}/mostrador/validar-qr`,
            { codigo: `https://tienda.lamdaser.com/tienda/pulpha?seguimiento=${pedPulToken}` },
            { 'X-Forwarded-Host': 'tienda.lamdaser.com', 'x-nodo-gestor-token': pulphaGestorToken }
        );
        assert.strictEqual(blkGestorPulphaQr.status, 403, `Gestor Pulpha no puede validar QR mostrador (dio ${blkGestorPulphaQr.status}: ${blkGestorPulphaQr.text})`);
        afirmarSinLamda(blkGestorPulphaQr.text, 'Error bloqueo QR mostrador Gestor Pulpha');

        const postBlkState = (await db.query(`SELECT estado_entrega_lamda, hito_tracking_actual FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pedPulId])).rows[0];
        assert.strictEqual(postBlkState.estado_entrega_lamda, 'EN_CAMINO', 'Bloqueo debe dejar parada chofer EN_CAMINO');
        assert.strictEqual(Number(postBlkState.hito_tracking_actual), 5, 'Bloqueo debe dejar hito_tracking_actual en 5');

        // También en Manso postal (en Hito 4) el gestor NO puede marcar ENTREGADO ni usar QR mostrador
        const mansoGestorToken = mansoRow.gestor_token || (await nodosService.generarGestorTokenNodo(mansoRow.id));
        const pedManTokRow = (await db.query(`SELECT tracking_token, estado_operativo, hito_tracking_actual FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pedManId])).rows[0];
        await db.query(`UPDATE public.nodos_pedidos_vecinos SET hito_tracking_actual = 4 WHERE id = $1`, [pedManId]);
        const blkGestorMansoEnt = await httpReq(
            GW_URL,
            'POST',
            `/api/produccion/nodos/gestor/${mansoRow.id}/pedidos/${pedManId}/estado-entrega`,
            { accion: 'ENTREGADO' },
            { 'X-Forwarded-Host': 'tienda.lamdaser.com', 'x-nodo-gestor-token': mansoGestorToken }
        );
        assert.strictEqual(blkGestorMansoEnt.status, 403, `Gestor Manso postal no puede marcar ENTREGADO (dio ${blkGestorMansoEnt.status})`);
        const blkGestorMansoQr = await httpReq(
            GW_URL,
            'POST',
            `/api/produccion/nodos/gestor/${mansoRow.id}/mostrador/validar-qr`,
            { codigo: `https://tienda.lamdaser.com/tienda/manso?seguimiento=${pedManTokRow.tracking_token}` },
            { 'X-Forwarded-Host': 'tienda.lamdaser.com', 'x-nodo-gestor-token': mansoGestorToken }
        );
        assert.strictEqual(blkGestorMansoQr.status, 403, `Gestor Manso postal no puede validar QR mostrador (dio ${blkGestorMansoQr.status})`);
        await db.query(`UPDATE public.nodos_pedidos_vecinos SET hito_tracking_actual = $2 WHERE id = $1`, [pedManId, Number(pedManTokRow.hito_tracking_actual || 3)]);
        console.log('✅ [4/6] PILAR 4 OK: Postventa QR cliente guarda 5★ sin cerrar ruta + Blindaje Gestor bloquea entrega/QR en Pulpha y Manso postal (403).');

        // =====================================================================
        // PILAR 5: QR Chofer (/api/logistica/movil/entregas/escanear-qr)
        // =====================================================================
        const rutaActivaRes = await httpReq(GW_URL, 'GET', `/api/logistica/movil/ruta-activa?id=${rutaId}`, null, {
            Authorization: `Bearer ${tokenMovil}`
        });
        assert.strictEqual(rutaActivaRes.status, 200);
        const paradaNl = (rutaActivaRes.json.data.nodos_locales || []).find(n => Number(n.pedido_nodo_id || n.pedido_id) === pedPulId);
        assert(paradaNl && paradaNl.tracking_token === pedPulToken, 'Parada NL- en ruta-activa debe exponer tracking_token');

        const scanChoferRes = await httpReq(GW_URL, 'POST', '/api/logistica/movil/entregas/escanear-qr', {
            uuid: `https://tienda.lamdaser.com/tienda/pulpha?seguimiento=${pedPulToken}`,
            latitud: PIN_LP.lat,
            longitud: PIN_LP.lng,
            notificar: false
        }, { Authorization: `Bearer ${tokenMovil}` });
        assert.strictEqual(scanChoferRes.status, 200, `Escaneo QR chofer falló: ${scanChoferRes.text}`);
        assert.strictEqual(scanChoferRes.json.success, true);

        const checkEntregado = (await db.query(`SELECT estado_entrega_lamda, estado_operativo, hito_tracking_actual FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pedPulId])).rows[0];
        assert.strictEqual(checkEntregado.estado_entrega_lamda, 'ENTREGADO');
        assert.strictEqual(Number(checkEntregado.hito_tracking_actual), 6);
        console.log('✅ [5/6] PILAR 5 OK: Chofer escanea QR Hoja A4 (?seguimiento=) y confirma entrega atómica (Hito 6).');

        // =====================================================================
        // PILAR 6: QR Gestor Mostrador via Gateway :3005 + Bloqueo Cross-Node (Moro LOCALES)
        // =====================================================================
        const moroRow = (await db.query(`SELECT * FROM public.nodos_maestro WHERE slug = 'moro' AND activo = true LIMIT 1`)).rows[0];
        assert(moroRow, 'Debe existir nodo moro activo');
        const moroGestorToken = moroRow.gestor_token || (await nodosService.generarGestorTokenNodo(moroRow.id));
        const portalMoro = await httpReq(GW_URL, 'GET', '/api/produccion/nodos/portal/moro', null, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
        assert.strictEqual(portalMoro.status, 200);
        const ofertaMoro = (portalMoro.json.ofertas_publicadas || []).find(o => Number(o.stock_disponible || 0) >= 3) || (portalMoro.json.ofertas_publicadas || [])[0];
        assert(ofertaMoro, 'Moro debe tener ofertas publicadas');
        const pedMoroRes = await httpReq(GW_URL, 'POST', '/api/produccion/nodos/tienda/moro/pedido', {
            vecino_nombre: 'Sofía Mostrador Moro',
            vecino_telefono: TEL_TEST_MORO,
            modalidad_entrega: 'RETIRO_NODO',
            medio_pago: 'TRANSFERENCIA',
            items: [{ oferta_id: ofertaMoro.oferta_id, cantidad: 1 }]
        }, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
        assert(pedMoroRes.status === 200 || pedMoroRes.status === 201, `Pedido Moro falló: ${pedMoroRes.text}`);
        const pedMoroId = Number(pedMoroRes.json.pedido_id || pedMoroRes.json.pedido?.id);
        const pedMoroToken = pedMoroRes.json.tracking_token || pedMoroRes.json.pedido?.tracking_token;
        createdPedidos.push(pedMoroId);

        // Dejar pedido Moro en Hito 4 + pagado para probar mostrador
        await db.query(
            `UPDATE public.nodos_pedidos_vecinos
             SET estado_operativo = 'EN_NODO_LISTO_RETIRO', hito_tracking_actual = 4, estado_pago = 'CONCILIADO_BANCO_LAMDA', impactado_cta_cte_pago = true
             WHERE id = $1`,
            [pedMoroId]
        );
        const crossNodeRes = await httpReq(GW_URL, 'POST', `/api/produccion/nodos/gestor/${moroRow.id}/mostrador/validar-qr`, {
            codigo: `https://tienda.lamdaser.com/tienda/pulpha?seguimiento=${pedPulToken}`
        }, { 'X-Forwarded-Host': 'tienda.lamdaser.com', 'x-nodo-gestor-token': moroGestorToken });
        assert(crossNodeRes.status === 403 || crossNodeRes.status === 404, `QR de otro nodo debe bloquearse (dio ${crossNodeRes.status})`);

        const mostradorOkRes = await httpReq(GW_URL, 'POST', `/api/produccion/nodos/gestor/${moroRow.id}/mostrador/validar-qr`, {
            codigo: `https://tienda.lamdaser.com/tienda/moro?seguimiento=${pedMoroToken}`
        }, { 'X-Forwarded-Host': 'tienda.lamdaser.com', 'x-nodo-gestor-token': moroGestorToken });
        assert.strictEqual(mostradorOkRes.status, 200, `Gestor mostrador validar-qr falló: ${mostradorOkRes.text}`);
        assert.strictEqual(mostradorOkRes.json.ok, true);
        assert.strictEqual(Number(mostradorOkRes.json.pedido?.id), pedMoroId);
        console.log('✅ [6/6] PILAR 6 OK: Gestor mostrador reconoce QR ?seguimiento= propio via Gateway y rechaza QR ajeno.');

        console.log('\n🎉 SUITE E2E CIRCUITOS UNIFICADOS + ZEBRA + QR MULTIRROL PASSED 100%!');
    } finally {
        if (pulphaRow) {
            const modRestore = { ...(pulphaRow.modulos_activos || {}), permitir_validacion_pago_manual: originalSwitchPulpha };
            await db.query(`UPDATE public.nodos_maestro SET modulos_activos = $1::jsonb WHERE id = $2`, [JSON.stringify(modRestore), pulphaRow.id]).catch(() => {});
        }
        await limpiarFixtures({
            pedidosIds: createdPedidos,
            presupuestosIds: createdPresupuestos,
            lotesIds: createdLotes,
            rutasIds: createdRutas,
            telefonos: [TEL_TEST_PULPHA, TEL_TEST_MANSO, TEL_TEST_PARAISO, TEL_TEST_MORO],
            skuStockDelta: skuStockRestore,
            ccPulphaId
        });
        console.log(`🧹 Limpieza E2E finalizada. Saldo CB-NODO-005 restaurado.`);
        await db.end().catch(() => {});
    }
}

main().catch((err) => {
    console.error('❌ [TEST-CIRCUITO] FALLÓ:', err);
    process.exit(1);
});
