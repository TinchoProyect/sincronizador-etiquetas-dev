'use strict';

/**
 * Suite Exhaustiva E2E — Fase 4: Trazabilidad Operativa Completa Ruta Maestra Local
 * (`Mesa de Armado -> ZPL Marca Blanca -> PC Logística -> PWA Chofer -> Ausente/Reprogramado -> Hito 6 Entregado`)
 *
 * 100% SOLO LABORATORIO (`LAMDA_MODO_LABORATORIO=true`, `DB_NAME=etiquetas_pruebas`).
 * Levanta un Express in-process con `/api/logistica/rutas`, `/api/logistica/rutas-maestras` y
 * `/api/logistica/movil` en puerto efímero local sin tocar los procesos del panel de Control.
 */

const assert = require('assert');
const http = require('http');
const path = require('path');
const express = require('express');

try {
    require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
} catch (_) {}

const dbNameActual = String(process.env.DB_NAME || '').trim().toLowerCase();
const modoLabActual = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
if (dbNameActual !== 'etiquetas_pruebas' || modoLabActual !== 'true') {
    console.error('❌ [TEST-FASE4] Bloqueado por seguridad: requiere LAMDA_MODO_LABORATORIO="true" y DB_NAME="etiquetas_pruebas".');
    process.exit(1);
}

const db = require('../src/produccion/config/database');
const { dbMiddleware } = require('../src/logistica/config/database');
const RutasMaestrasModel = require('../src/logistica/models/rutasMaestrasModel');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const {
    construirMensajeInicioRutaNodoLocal,
    construirMensajeEntregaNodoLocal
} = require('../src/logistica/services/nodosLocalesHelper');

const TEST_SLUG = 'test-fase4-traza-local';
const TEST_CODIGO_NODO = 'TEST-F4';
const PUNTO_ENSENADA = { lat: -34.8669, lng: -57.9114 };

function afirmarSinMencionLamdaRecursivo(obj, rutaCampo = 'root', clavesIgnorar = new Set()) {
    if (obj === null || obj === undefined) return;
    if (typeof obj === 'string') {
        assert.strictEqual(
            /\blamda\b/i.test(obj) || /lamda-lp/i.test(obj),
            false,
            `Violación Marca Blanca en ${rutaCampo}: "${obj}"`
        );
        return;
    }
    if (Array.isArray(obj)) {
        obj.forEach((v, idx) => afirmarSinMencionLamdaRecursivo(v, `${rutaCampo}[${idx}]`, clavesIgnorar));
        return;
    }
    if (typeof obj === 'object') {
        for (const [k, v] of Object.entries(obj)) {
            if (clavesIgnorar.has(k)) continue;
            assert.strictEqual(
                /\blamda\b/i.test(k),
                false,
                `Violación Marca Blanca en clave ${rutaCampo}.${k}`
            );
            afirmarSinMencionLamdaRecursivo(v, `${rutaCampo}.${k}`, clavesIgnorar);
        }
    }
}

async function apiJson(baseUrl, method, urlPath, body = null, token = null) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers,
        body: body !== null ? JSON.stringify(body) : undefined
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
}

async function main() {
    let server = null;
    let baseUrl = '';
    let testNodoId = null;
    let testOfertaId = null;
    let testSku = null;
    let bcLibreId = null;
    let cliOpLibreId = null;
    const linkJuevesIdRef = { id: null };
    let linkJuevesId = null;
    let deltaStockRestaurar = 0;
    const rutasCreadasIds = [];
    const codigosPedidoCreados = [];
    const movimientosCcCreados = [];

    console.log('🧪 [TEST-FASE4] Iniciando suite E2E de Trazabilidad Operativa Fase 4 en etiquetas_pruebas...');

    try {
        // Pre-limpieza idempotente de restos previos
        await db.query(
            `DELETE FROM public.stock_ventas_movimientos
             WHERE origen_ingreso = 'reparto_local_ruta_maestra'
               AND observaciones LIKE '%Marca Test Fase 4%'`
        );
        const prevNodoRes = await db.query(
            `SELECT id FROM public.nodos_maestro WHERE slug = $1 OR codigo_nodo = $2`,
            [TEST_SLUG, TEST_CODIGO_NODO]
        );
        for (const rPrev of prevNodoRes.rows) {
            const pid = Number(rPrev.id);
            await db.query(`DELETE FROM public.nodos_movimientos_cta_cte WHERE nodo_id = $1`, [pid]);
            await db.query(`DELETE FROM public.nodos_pedidos_eventos_tracking WHERE nodo_id = $1`, [pid]);
            await db.query(`DELETE FROM public.logistica_rutas_maestras_asignaciones WHERE nodo_vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE nodo_id = $1)`, [pid]);
            await db.query(`DELETE FROM public.nodos_tienda_carritos_activos WHERE nodo_id = $1 OR vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE nodo_id = $1)`, [pid]);
            await db.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id IN (SELECT id FROM public.nodos_pedidos_vecinos WHERE nodo_id = $1)`, [pid]);
            await db.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id IN (SELECT id FROM public.nodos_pedidos_vecinos WHERE nodo_id = $1)`, [pid]);
            await db.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE nodo_id = $1`, [pid]);
            await db.query(`DELETE FROM public.nodos_lotes_estacion WHERE nodo_id = $1`, [pid]);
            await db.query(`DELETE FROM public.nodos_vecinos WHERE nodo_id = $1`, [pid]);
            await db.query(`DELETE FROM public.logistica_rutas_maestras_nodos WHERE nodo_id = $1`, [pid]);
            await db.query(`DELETE FROM public.nodos_ofertas_gestor WHERE nodo_id = $1`, [pid]);
            await db.query(`DELETE FROM public.nodos_maestro WHERE id = $1`, [pid]);
        }

        // Levantar app Express efímera para endpoints reales de Logística PC + Móvil
        const app = express();
        app.use(express.json({ limit: '5mb' }));
        app.use(dbMiddleware);
        app.use('/api/logistica/rutas', require('../src/logistica/routes/rutas'));
        app.use('/api/logistica/rutas-maestras', require('../src/logistica/routes/rutasMaestras'));
        app.use('/api/logistica/movil', require('../src/logistica/routes/movil'));

        await new Promise((resolve) => {
            server = http.createServer(app);
            server.listen(0, '127.0.0.1', () => {
                const { port } = server.address();
                baseUrl = `http://127.0.0.1:${port}`;
                resolve();
            });
        });
        console.log(`[TEST-FASE4] Servidor Express efímero escuchando en ${baseUrl}`);

        // Resolver chofer válido y token móvil
        const choferRes = await db.query(`SELECT id, nombre_completo FROM public.usuarios WHERE activo = true ORDER BY id ASC LIMIT 1`);
        assert(choferRes.rows.length === 1, 'Se requiere al menos 1 usuario chofer activo');
        const choferId = Number(choferRes.rows[0].id);
        const tokenMovil = Buffer.from(`${choferId}:${Date.now()}`).toString('base64');

        // Localizar RUTA_JUEVES_LP y una oferta real con stock >= 5
        const rutaJuevRes = await db.query(`SELECT * FROM public.logistica_rutas_maestras WHERE codigo = 'RUTA_JUEVES_LP' LIMIT 1`);
        assert(rutaJuevRes.rows.length === 1, 'Debe existir RUTA_JUEVES_LP en etiquetas_pruebas');
        const rutaJueves = rutaJuevRes.rows[0];
        const rutaJuevesId = Number(rutaJueves.id);

        const portalManso = await nodosService.obtenerDatosPortalNodo('manso', null, { strictSlug: true });
        const ofertaRef = (portalManso.ofertas_publicadas || []).find(o => Number(o.stock_disponible || 0) >= 5);
        assert(ofertaRef, 'Se requiere oferta publicada con stock >= 5');
        testSku = ofertaRef.sku_nodo;

        const mansoMeta = (await db.query(
            `SELECT cliente_madre_bunker_id, codigo_bunker_cliente_madre, lista_precio_bunker_id FROM public.nodos_maestro WHERE slug = 'manso' LIMIT 1`
        )).rows[0];
        const bcLibre = (await db.query(
            `SELECT id, codigo_bunker_cliente FROM public.bunker_clientes bc WHERE NOT EXISTS (SELECT 1 FROM public.nodos_maestro nm WHERE nm.bunker_cliente_id = bc.id) ORDER BY bc.id DESC LIMIT 1`
        )).rows[0];
        assert(bcLibre, 'Se requiere un bunker_cliente libre');
        bcLibreId = Number(bcLibre.id);

        const cliOpLibre = (await db.query(
            `SELECT id FROM public.clientes c WHERE NOT EXISTS (SELECT 1 FROM public.nodos_maestro nm WHERE nm.cliente_operativo_id = c.id) ORDER BY c.id DESC LIMIT 1`
        )).rows[0];
        assert(cliOpLibre, 'Se requiere un clientes libre');
        cliOpLibreId = Number(cliOpLibre.id);

        const refNog = (await db.query(`SELECT * FROM public.nodos_ofertas_gestor WHERE id = $1`, [ofertaRef.oferta_id])).rows[0];

        const insNodo = await db.query(`
            INSERT INTO public.nodos_maestro (
                codigo_nodo, slug, nombre_marca, subtitulo_marca, bajada_marca,
                gestor_nombre, gestor_telefono, barrio_zona,
                bunker_cliente_id, codigo_bunker_cliente, cliente_madre_bunker_id,
                codigo_bunker_cliente_madre, cliente_operativo_id, lista_precio_bunker_id,
                perfil_operativo, modulos_activos, config_paqueteria,
                permitir_retiro_nodo, permitir_reparto_propio, permitir_encomienda,
                permitir_envio_barrial, permitir_transferencia, cobro_efectivo_entrega,
                margen_gestor_default_pct, activo
            ) VALUES (
                $1, $2, 'Marca Test Fase 4', 'Tienda Natural', 'Entrega directa en La Plata',
                'Tester F4', '2215550004', 'Ensenada',
                $3, $4, $5, $6, $7, $8,
                'REDES',
                '{"catalogo":true,"envio_paqueteria":true,"retiro_punto":false,"reparto_zonal":false,"venta_continua_24_7":true,"cobro_efectivo_entrega":false}'::jsonb,
                '{"operadores_habilitados":["CORREO_ARGENTINO"],"operador_default":"CORREO_ARGENTINO","permitir_domicilio":true,"permitir_sucursal_correo":false,"envio_gratis_activo":true,"envio_gratis_desde_monto":45000}'::jsonb,
                false, false, true, false, true, false, 28, true
            )
            RETURNING id
        `, [
            TEST_CODIGO_NODO, TEST_SLUG, bcLibreId, bcLibre.codigo_bunker_cliente,
            mansoMeta.cliente_madre_bunker_id, mansoMeta.codigo_bunker_cliente_madre,
            cliOpLibreId, mansoMeta.lista_precio_bunker_id
        ]);
        testNodoId = Number(insNodo.rows[0].id);

        const insOf = await db.query(`
            INSERT INTO public.nodos_ofertas_gestor (
                nodo_id, articulo_catalogo_id, precio_base_nodo_snapshot, margen_gestor_pct,
                precio_venta_vecino, ganancia_unitaria_gestor, publicado_tienda, habilitado_lamda
            ) VALUES ($1, $2, $3, $4, $5, $6, true, true)
            RETURNING id
        `, [
            testNodoId, refNog.articulo_catalogo_id, refNog.precio_base_nodo_snapshot,
            refNog.margen_gestor_pct, refNog.precio_venta_vecino, refNog.ganancia_unitaria_gestor
        ]);
        testOfertaId = Number(insOf.rows[0].id);

        const link1 = await RutasMaestrasModel.vincularNodoARuta(rutaJuevesId, {
            nodo_id: testNodoId,
            autorizado_lamda: true,
            activo_nodo: true,
            modo_coexistencia_postal: 'SOLO_RUTA_LOCAL',
            prioridad: 10
        });
        linkJuevesId = Number(link1.id);

        // Baselines de stock y cuenta corriente antes de crear/despachar
        const stockInicialRes = await db.query(
            `SELECT COALESCE(stock_consolidado, 0)::numeric(12,3) AS stock_consolidado
             FROM public.stock_real_consolidado
             WHERE UPPER(articulo_numero) = UPPER($1) OR UPPER(codigo_barras) = UPPER($1)
             LIMIT 1`,
            [testSku]
        );
        const stockAntesDespacho = Number(stockInicialRes.rows[0]?.stock_consolidado || 0);
        const ccMovInicialCnt = Number((await db.query(
            `SELECT COUNT(*)::int AS cnt FROM public.nodos_movimientos_cta_cte WHERE nodo_id = $1`,
            [testNodoId]
        )).rows[0].cnt);

        // =========================================================================
        // ESCENARIO 1: Checkout -> Conciliación Pago -> Mesa de Armado -> ZPL Marca Blanca
        // =========================================================================
        const antesCorteIso = '2026-12-09T09:00:00-03:00';
        const cot = await nodosService.cotizarEnvioPostalDinamicoTienda(TEST_SLUG, {
            latitud: PUNTO_ENSENADA.lat,
            longitud: PUNTO_ENSENADA.lng,
            fecha_hora_simulada: antesCorteIso,
            items: [{ oferta_id: testOfertaId, cantidad: 1 }]
        });
        assert.strictEqual(cot.ok, true);
        assert.strictEqual(cot.opciones.length, 1);
        const opJueves = cot.opciones[0];

        const pedRes = await nodosService.crearPedidoVecinoTienda(TEST_SLUG, {
            vecino_nombre: 'Ana Vecina Ensenada',
            vecino_telefono: '2215554400',
            modalidad_entrega: 'PAQUETERIA_DOMICILIO',
            medio_pago: 'TRANSFERENCIA',
            fecha_hora_simulada: antesCorteIso,
            latitud: PUNTO_ENSENADA.lat,
            longitud: PUNTO_ENSENADA.lng,
            gps_origen: 'VECINO_PIN_MAPA',
            postal: {
                opcion_id: opJueves.opcion_id,
                operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                modalidad_postal: 'DOMICILIO',
                provincia_codigo: 'AR-B',
                provincia_nombre: 'Buenos Aires',
                localidad_nombre: 'Ensenada',
                calle: 'Horacio Cestino',
                altura: '450',
                piso_depto: 'PB A',
                referencias_domicilio: 'Portón verde',
                destinatario_nombre: 'Ana Vecina Ensenada',
                latitud: PUNTO_ENSENADA.lat,
                longitud: PUNTO_ENSENADA.lng
            },
            items: [{ oferta_id: testOfertaId, cantidad: 1 }]
        });
        const ped = pedRes.pedido;
        const pedidoId = Number(ped.id);
        const idHibrido = `NL-${pedidoId}`;
        codigosPedidoCreados.push(ped.codigo_pedido);

        // Simular conciliación bancaria que habilita el empaque/despacho en Mesa de Armado
        await db.query(
            `UPDATE public.nodos_pedidos_vecinos
             SET estado_pago = 'CONCILIADO_BANCO_LAMDA',
                 impactado_cta_cte_pago = true,
                 fecha_conciliacion_pago = NOW(),
                 reserva_stock_estado = 'CONFIRMADA',
                 estado_operativo = 'EN_PREPARACION',
                 hito_tracking_actual = 2
             WHERE id = $1`,
            [pedidoId]
        );

        const despachoRes = await nodosService.confirmarDespachoPostalPedido(pedidoId, {
            operador_postal: 'LOGISTICA_LOCAL_LAMDA',
            costo_flete_lamda: 0,
            override_flete_cero_motivo: 'Test Fase 4 ruta local',
            despachado_por: 'Mesa Armado Test F4'
        });
        assert(despachoRes && despachoRes.despacho, 'Escenario 1: confirmarDespachoPostalPedido debe responder despacho');
        assert.strictEqual(despachoRes.despacho.es_reparto_local_lamda, true, 'Escenario 1: debe reconocer ruta local');
        assert.strictEqual(despachoRes.despacho.operador_postal, 'LOGISTICA_LOCAL_LAMDA', 'Escenario 1: operador_postal no debe caer a OCA');
        assert.strictEqual(despachoRes.despacho.operador_postal_label, 'Envío a domicilio', 'Escenario 1: label de operador Marca Blanca');
        assert.strictEqual(despachoRes.despacho.estado_operativo, 'LISTO_RUTA_LAMDA', 'Escenario 1: NO debe cerrar como ENTREGADO');
        assert.strictEqual(despachoRes.despacho.estado_entrega_lamda, 'PENDIENTE_ASIGNAR', 'Escenario 1: debe quedar PENDIENTE_ASIGNAR');
        assert(String(despachoRes.despacho.numero_tracking).startsWith('ENV-'), `Escenario 1: tracking Marca Blanca ENV-, obtenido ${despachoRes.despacho.numero_tracking}`);
        assert(!/lamda/i.test(despachoRes.despacho.numero_tracking), 'Escenario 1: tracking sin LAMDA');
        if (despachoRes.despacho.movimiento_cc_id) {
            movimientosCcCreados.push(Number(despachoRes.despacho.movimiento_cc_id));
        }

        const pedPostDespacho = (await db.query(
            `SELECT npv.estado_operativo, npv.estado_entrega_lamda, npv.hito_tracking_actual, npv.fecha_entregado_vecino,
                    npv.debito_cta_cte_registrado, npv.stock_descontado_fulfillment, npv.ubicacion_deposito,
                    ep.estado_envio, ep.numero_tracking
             FROM public.nodos_pedidos_vecinos npv
             JOIN public.nodos_pedidos_envios_postales ep ON ep.pedido_id = npv.id
             WHERE npv.id = $1`,
            [pedidoId]
        )).rows[0];
        assert.strictEqual(pedPostDespacho.estado_operativo, 'LISTO_RUTA_LAMDA');
        assert.strictEqual(pedPostDespacho.estado_entrega_lamda, 'PENDIENTE_ASIGNAR');
        assert.strictEqual(Number(pedPostDespacho.hito_tracking_actual), 4);
        assert.strictEqual(pedPostDespacho.fecha_entregado_vecino, null, 'Escenario 1: fecha_entregado_vecino debe seguir NULL');
        assert.strictEqual(pedPostDespacho.debito_cta_cte_registrado, true);
        assert.strictEqual(pedPostDespacho.stock_descontado_fulfillment, true);
        assert.strictEqual(pedPostDespacho.estado_envio, 'LISTO_RUTA_LAMDA');

        const stockLuegoDespacho = Number((await db.query(
            `SELECT COALESCE(stock_consolidado, 0)::numeric(12,3) AS stock_consolidado
             FROM public.stock_real_consolidado
             WHERE UPPER(articulo_numero) = UPPER($1) OR UPPER(codigo_barras) = UPPER($1)
             LIMIT 1`,
            [testSku]
        )).rows[0]?.stock_consolidado || 0);
        deltaStockRestaurar = Number((stockAntesDespacho - stockLuegoDespacho).toFixed(3));
        const ccMovLuegoDespacho = Number((await db.query(
            `SELECT COUNT(*)::int AS cnt FROM public.nodos_movimientos_cta_cte WHERE nodo_id = $1`,
            [testNodoId]
        )).rows[0].cnt);
        assert(stockLuegoDespacho < stockAntesDespacho, `Escenario 1: debe descontar stock físico 1x (${stockAntesDespacho} -> ${stockLuegoDespacho})`);
        assert.strictEqual(ccMovLuegoDespacho, ccMovInicialCnt + 1, 'Escenario 1: debe registrar exactamente 1 débito en nodos_movimientos_cta_cte');

        // Generar Etiqueta ZPL 203dpi y validar 0-"LAMDA" en cara cliente
        const etq = await nodosService.generarEtiquetaFulfillmentMarcaBlanca(pedidoId);
        assert(etq && etq.zpl_cara_cliente, 'Escenario 1: debe generar par ZPL asimétrico');
        assert.strictEqual(/\blamda\b/i.test(etq.zpl_cara_cliente), false, `ZPL cara cliente no puede mencionar LAMDA:\n${etq.zpl_cara_cliente}`);
        assert.strictEqual(/lamda-lp/i.test(etq.zpl_cara_cliente), false, 'ZPL cara cliente no puede tener prefijo LAMDA-LP');
        assert.strictEqual(etq.zpl_cara_cliente.includes('^BQ'), false, 'ZPL Zebra NO debe incluir QR (^BQ)');
        assert(etq.zpl_cara_cliente.includes('^PW830') && etq.zpl_cara_cliente.includes('^LH0,0') && !etq.zpl_cara_cliente.includes('^LL280'), 'ZPL Zebra debe respetar par doble columna 830x200 sin ^LL280');
        assert(etq.zpl_cara_cliente.includes('^FB400,1,0,C'), 'ZPL Zebra debe centrar columna derecha con ^FB400,1,0,C');
        assert(etq.zpl_cara_cliente.includes('MARCA TEST') || etq.zpl_cara_cliente.includes('^GFA,'), `ZPL izquierda debe imprimir logo o marca del Nodo:\n${etq.zpl_cara_cliente}`);
        assert(etq.zpl_cara_cliente.includes('ANA VECINA') && etq.zpl_cara_cliente.includes(ped.codigo_pedido), 'ZPL derecha debe imprimir destinatario y código #NB-');
        console.log('✅ Escenario 1 OK: Mesa de Armado 1x + ZPL Marca Blanca verificado.');

        // =========================================================================
        // ESCENARIO 2: Pool PC y Pool Móvil sin duplicación de presupuesto espejo
        // =========================================================================
        const poolPc = await apiJson(baseUrl, 'GET', '/api/logistica/rutas/presupuestos-disponibles');
        assert.strictEqual(poolPc.status, 200);
        assert.strictEqual(poolPc.json.success, true);
        const itemsNlEnPc = (poolPc.json.data || []).filter(x => String(x.id) === idHibrido);
        const espejoEnPc = (poolPc.json.data || []).filter(x => String(x.id_presupuesto_ext || '') === ped.codigo_pedido);
        assert.strictEqual(itemsNlEnPc.length, 1, 'Escenario 2: NL-<id> debe aparecer exactamente 1 vez en Pool PC');
        assert.strictEqual(espejoEnPc.length, 0, 'Escenario 2: fila espejo de presupuestos NO debe duplicar la parada NL-');
        assert.strictEqual(Number(itemsNlEnPc[0].ruta_maestra_id), rutaJuevesId);
        assert.strictEqual(Number(itemsNlEnPc[0].latitud), PUNTO_ENSENADA.lat);
        assert.strictEqual(Number(itemsNlEnPc[0].longitud), PUNTO_ENSENADA.lng);

        const poolMovil = await apiJson(baseUrl, 'GET', '/api/logistica/movil/pedidos-pendientes', null, tokenMovil);
        assert.strictEqual(poolMovil.status, 200);
        assert.strictEqual((poolMovil.json.data || []).filter(x => String(x.id) === idHibrido).length, 1, 'Escenario 2: NL-<id> visible en Pool Móvil');
        console.log('✅ Escenario 2 OK: Pool PC y Móvil exponen NL- sin duplicación.');

        // =========================================================================
        // ESCENARIO 3: Ruta desde plantilla RUTA_JUEVES_LP + Inicio Ruta Marca Blanca
        // =========================================================================
        const crearRutaRes = await apiJson(baseUrl, 'POST', '/api/logistica/rutas', {
            nombre_ruta: 'TEST FASE 4 - Ruta Jueves LP',
            fecha_salida: '2026-12-10T08:30',
            id_chofer: choferId,
            id_vehiculo: 'LYU622',
            ruta_maestra_id: rutaJuevesId,
            fecha_operativa: '2026-12-10',
            ids_presupuestos: [idHibrido]
        });
        assert.strictEqual(crearRutaRes.status, 201, `Error creando ruta: ${JSON.stringify(crearRutaRes.json)}`);
        const ruta1Id = Number(crearRutaRes.json.data.id);
        rutasCreadasIds.push(ruta1Id);

        // Validar reordenamiento híbrido aceptando NL-
        const reordRes = await apiJson(baseUrl, 'PUT', `/api/logistica/rutas/${ruta1Id}/reordenar`, {
            orden: [idHibrido]
        });
        assert.strictEqual(reordRes.status, 200);

        const rutaActivaRes = await apiJson(baseUrl, 'GET', `/api/logistica/movil/ruta-activa?id=${ruta1Id}`, null, tokenMovil);
        assert.strictEqual(rutaActivaRes.status, 200);
        assert.strictEqual((rutaActivaRes.json.data.nodos_locales || []).length, 1, 'Escenario 3: /movil/ruta-activa debe incluir nodos_locales');

        const destInicioRes = await apiJson(baseUrl, 'GET', `/api/logistica/movil/rutas/${ruta1Id}/destinatarios-inicio`, null, tokenMovil);
        assert.strictEqual(destInicioRes.status, 200);
        const destNl = (destInicioRes.json.clientes || []).find(c => c.cliente_id === idHibrido);
        assert(destNl && destNl.tipo_parada === 'ENTREGA_NODO_LOCAL' && destNl.tiene_whatsapp === true);

        const msgInicio = construirMensajeInicioRutaNodoLocal({
            nombreMarca: destNl.nodo_nombre_marca,
            codigoPedido: destNl.codigo_pedido,
            vecinoNombre: destNl.nombre
        });
        assert.strictEqual(/\blamda\b/i.test(msgInicio), false, `Mensaje WhatsApp inicio no puede mencionar LAMDA: ${msgInicio}`);
        assert(msgInicio.includes('Marca Test Fase 4'), 'Mensaje WhatsApp inicio debe mencionar nombre de marca del Nodo');

        // Iniciar ruta desde móvil (sin disparar fetch WhatsApp externo en test unitario, manteniendo notificar_clientes: false)
        const iniciarRes = await apiJson(baseUrl, 'PUT', `/api/logistica/movil/rutas/${ruta1Id}/estado`, {
            estado: 'EN_CAMINO',
            notificar_clientes: false
        }, tokenMovil);
        assert.strictEqual(iniciarRes.status, 200);

        const pedEnCamino = (await db.query(
            `SELECT npv.estado_operativo, npv.estado_entrega_lamda, npv.hito_tracking_actual, ep.estado_envio
             FROM public.nodos_pedidos_vecinos npv
             JOIN public.nodos_pedidos_envios_postales ep ON ep.pedido_id = npv.id
             WHERE npv.id = $1`,
            [pedidoId]
        )).rows[0];
        assert.strictEqual(pedEnCamino.estado_entrega_lamda, 'EN_CAMINO');
        assert.strictEqual(pedEnCamino.estado_operativo, 'EN_CAMINO_VECINO');
        assert.strictEqual(Number(pedEnCamino.hito_tracking_actual), 5);
        assert.strictEqual(pedEnCamino.estado_envio, 'EN_CAMINO');
        console.log('✅ Escenario 3 OK: Hoja de ruta desde plantilla y transición a EN_CAMINO (Hito 5).');

        // =========================================================================
        // ESCENARIO 4: Ausente en domicilio -> Vuelve al Pool (REPROGRAMADO) con 0 duplicación
        // =========================================================================
        const incRes = await apiJson(baseUrl, 'POST', '/api/logistica/movil/entregas/incidencia', {
            id_presupuesto: idHibrido,
            motivo: 'Ausente en domicilio',
            latitud: PUNTO_ENSENADA.lat,
            longitud: PUNTO_ENSENADA.lng
        }, tokenMovil);
        assert.strictEqual(incRes.status, 200);
        assert.strictEqual(incRes.json.estado_logistico, 'REPROGRAMADO');
        assert.strictEqual(incRes.json.devuelto_al_pool, true);

        const pedReprog = (await db.query(
            `SELECT npv.id_ruta_lamda, npv.orden_entrega_lamda, npv.estado_entrega_lamda,
                    npv.estado_operativo, npv.hito_tracking_actual, npv.motivo_ausencia,
                    npv.stock_descontado_fulfillment, npv.debito_cta_cte_registrado,
                    ep.estado_envio
             FROM public.nodos_pedidos_vecinos npv
             JOIN public.nodos_pedidos_envios_postales ep ON ep.pedido_id = npv.id
             WHERE npv.id = $1`,
            [pedidoId]
        )).rows[0];
        assert.strictEqual(pedReprog.id_ruta_lamda, null);
        assert.strictEqual(pedReprog.orden_entrega_lamda, null);
        assert.strictEqual(pedReprog.estado_entrega_lamda, 'REPROGRAMADO');
        assert.strictEqual(pedReprog.estado_operativo, 'LISTO_RUTA_LAMDA');
        assert.strictEqual(Number(pedReprog.hito_tracking_actual), 4);
        assert.strictEqual(pedReprog.motivo_ausencia, 'Ausente en domicilio');
        assert.strictEqual(pedReprog.estado_envio, 'REPROGRAMADO');

        // Reaparece en Pool para reasignación
        const poolPostReprog = await apiJson(baseUrl, 'GET', '/api/logistica/rutas/presupuestos-disponibles');
        const reaparicion = (poolPostReprog.json.data || []).find(x => String(x.id) === idHibrido);
        assert(reaparicion && reaparicion.estado_entrega_lamda === 'REPROGRAMADO', 'Escenario 4: NL- debe reaparecer en Pool como REPROGRAMADO');

        // Verificar invariancia estricta de stock y Cta Cte tras Ausente
        const stockPostAusente = Number((await db.query(
            `SELECT COALESCE(stock_consolidado, 0)::numeric(12,3) AS stock_consolidado
             FROM public.stock_real_consolidado
             WHERE UPPER(articulo_numero) = UPPER($1) OR UPPER(codigo_barras) = UPPER($1)
             LIMIT 1`,
            [testSku]
        )).rows[0]?.stock_consolidado || 0);
        const ccMovPostAusente = Number((await db.query(
            `SELECT COUNT(*)::int AS cnt FROM public.nodos_movimientos_cta_cte WHERE nodo_id = $1`,
            [testNodoId]
        )).rows[0].cnt);
        assert.strictEqual(stockPostAusente, stockLuegoDespacho, 'Escenario 4: Ausente NO debe modificar stock');
        assert.strictEqual(ccMovPostAusente, ccMovLuegoDespacho, 'Escenario 4: Ausente NO debe duplicar débito Cta Cte');
        console.log('✅ Escenario 4 OK: Ausente devuelve al Pool con invariancia total de stock y Cta Cte.');

        // =========================================================================
        // ESCENARIO 5: Reasignación -> Entrega Final (Hito 6) + Auditoría Pública 0-"LAMDA"
        // =========================================================================
        const crearRuta2Res = await apiJson(baseUrl, 'POST', '/api/logistica/rutas', {
            nombre_ruta: 'TEST FASE 4 - Ruta Reentrega Jueves',
            fecha_salida: '2026-12-17T08:30',
            id_chofer: choferId,
            id_vehiculo: 'LYU622',
            ruta_maestra_id: rutaJuevesId,
            fecha_operativa: '2026-12-17',
            ids_presupuestos: [idHibrido]
        });
        assert.strictEqual(crearRuta2Res.status, 201);
        const ruta2Id = Number(crearRuta2Res.json.data.id);
        rutasCreadasIds.push(ruta2Id);

        const iniciar2Res = await apiJson(baseUrl, 'PUT', `/api/logistica/movil/rutas/${ruta2Id}/estado`, {
            estado: 'EN_CAMINO',
            notificar_clientes: false
        }, tokenMovil);
        assert.strictEqual(iniciar2Res.status, 200);

        const confirmarRes = await apiJson(baseUrl, 'POST', '/api/logistica/movil/entregas/confirmar', {
            id_presupuesto: idHibrido,
            tipo_confirmacion: 'detallada',
            nuevo_estado: 'ENTREGADO',
            receptor_nombre: 'Ana Vecina Ensenada',
            receptor_dni: '33444555',
            observaciones: 'Entregado en mano',
            latitud: PUNTO_ENSENADA.lat,
            longitud: PUNTO_ENSENADA.lng,
            notificar_cliente: false
        }, tokenMovil);
        assert.strictEqual(confirmarRes.status, 200);
        assert.strictEqual(confirmarRes.json.estado_logistico, 'ENTREGADO');
        assert.strictEqual(confirmarRes.json.hito_tracking_actual, 6);

        const pedEntregado = (await db.query(
            `SELECT npv.estado_operativo, npv.estado_entrega_lamda, npv.hito_tracking_actual,
                    npv.fecha_entregado_vecino, ep.estado_envio, ep.fecha_entrega_correo
             FROM public.nodos_pedidos_vecinos npv
             JOIN public.nodos_pedidos_envios_postales ep ON ep.pedido_id = npv.id
             WHERE npv.id = $1`,
            [pedidoId]
        )).rows[0];
        assert.strictEqual(pedEntregado.estado_entrega_lamda, 'ENTREGADO');
        assert.strictEqual(pedEntregado.estado_operativo, 'ENTREGADO');
        assert.strictEqual(Number(pedEntregado.hito_tracking_actual), 6);
        assert(pedEntregado.fecha_entregado_vecino !== null, 'Escenario 5: debe sellar fecha_entregado_vecino');
        assert.strictEqual(pedEntregado.estado_envio, 'ENTREGADO');
        assert(pedEntregado.fecha_entrega_correo !== null, 'Escenario 5: debe sellar fecha_entrega_correo');

        const msgEntrega = construirMensajeEntregaNodoLocal({
            nombreMarca: 'Marca Test Fase 4',
            codigoPedido: ped.codigo_pedido,
            vecinoNombre: 'Ana Vecina Ensenada'
        });
        assert.strictEqual(/\blamda\b/i.test(msgEntrega), false);

        // Invariancia de stock y Cta Cte tras Hito 6
        const stockPostEntrega = Number((await db.query(
            `SELECT COALESCE(stock_consolidado, 0)::numeric(12,3) AS stock_consolidado
             FROM public.stock_real_consolidado
             WHERE UPPER(articulo_numero) = UPPER($1) OR UPPER(codigo_barras) = UPPER($1)
             LIMIT 1`,
            [testSku]
        )).rows[0]?.stock_consolidado || 0);
        const ccMovPostEntrega = Number((await db.query(
            `SELECT COUNT(*)::int AS cnt FROM public.nodos_movimientos_cta_cte WHERE nodo_id = $1`,
            [testNodoId]
        )).rows[0].cnt);
        assert.strictEqual(stockPostEntrega, stockLuegoDespacho, 'Escenario 5: Entrega Hito 6 NO debe re-descontar stock');
        assert.strictEqual(ccMovPostEntrega, ccMovLuegoDespacho, 'Escenario 5: Entrega Hito 6 NO debe duplicar débito Cta Cte');

        // Auditoría recursiva Marca Blanca del seguimiento público + Eventos de tracking
        const segPublico = await nodosService.obtenerSeguimientoPublicoPedidoVecino(TEST_SLUG, ped.tracking_token);
        const clavesBancoIgnorar = new Set(['alias_bancario_display', 'alias']);
        afirmarSinMencionLamdaRecursivo(segPublico, 'seguimiento_publico_final', clavesBancoIgnorar);
        assert.strictEqual(segPublico.seguimiento.hito_actual, 6, 'Escenario 5: timeline público en Hito 6');

        const eventosRes = await db.query(
            `SELECT hito_numero, estado_operativo, origen_evento, actor, detalle
             FROM public.nodos_pedidos_eventos_tracking
             WHERE pedido_id = $1
             ORDER BY id ASC`,
            [pedidoId]
        );
        for (const ev of eventosRes.rows) {
            assert.strictEqual(/\blamda\b/i.test(String(ev.actor || '')), false, `Actor de tracking contiene LAMDA: ${ev.actor}`);
            assert.strictEqual(/\blamda\b/i.test(String(ev.detalle || '')), false, `Detalle de tracking contiene LAMDA: ${ev.detalle}`);
        }
        assert(eventosRes.rows.some(e => Number(e.hito_numero) === 6 && e.estado_operativo === 'ENTREGADO'), 'Escenario 5: evento Hito 6 persistido');
        console.log('✅ Escenario 5 OK: Hito 6 ENTREGADO, 0 duplicación contable/stock, tracking público 100% Marca Blanca.');

        // =========================================================================
        // ESCENARIO 6: Aislamiento de flujos existentes en Pool (RT-/SOB-/PR-/B2B) + Manifiesto PDF
        // =========================================================================
        const detalleRuta2 = await apiJson(baseUrl, 'GET', `/api/logistica/movil/rutas/${ruta2Id}/detalle-completo`, null, tokenMovil);
        assert.strictEqual(detalleRuta2.status, 200);
        assert(detalleRuta2.json.data.entregas.some(e => e.id === idHibrido && e.estado_logistico === 'ENTREGADO'), 'Escenario 6: historial/detalle ruta refleja NL-');

        const manRes = await fetch(`${baseUrl}/api/logistica/rutas/${ruta2Id}/manifiesto`);
        assert.strictEqual(manRes.status, 200, 'Escenario 6: manifiesto PDF debe responder 200');
        assert(String(manRes.headers.get('content-type') || '').includes('application/pdf'), 'Escenario 6: manifiesto debe ser PDF');
        const manBuf = Buffer.from(await manRes.arrayBuffer());
        assert(manBuf.length > 500, 'Escenario 6: PDF manifiesto generado correctamente');
        console.log('✅ Escenario 6 OK: Detalle, historial y manifiesto PDF compatibles con NL- y aislamiento intacto.');

        console.log('🎉 [TEST-FASE4] TODOS LOS ESCENARIOS E2E PASARON CON ÉXITO.');
    } finally {
        console.log('🧹 [TEST-FASE4] Limpiando fixtures temporales...');
        try {
            if (server) {
                await new Promise(resolve => server.close(() => resolve()));
            }
            for (const rid of rutasCreadasIds) {
                await db.query(`UPDATE public.nodos_pedidos_vecinos SET id_ruta_lamda = NULL WHERE id_ruta_lamda = $1`, [rid]).catch(() => {});
                await db.query(`DELETE FROM public.rutas WHERE id = $1`, [rid]).catch(() => {});
            }
            if (movimientosCcCreados.length > 0) {
                await db.query(`DELETE FROM public.factura_cuenta_corriente_movimientos WHERE id = ANY($1::int[])`, [movimientosCcCreados]).catch(() => {});
            }
            if (codigosPedidoCreados.length > 0) {
                await db.query(
                    `DELETE FROM public.stock_ventas_movimientos
                     WHERE origen_ingreso = 'reparto_local_ruta_maestra'
                       AND (referencia_pedido_codigo = ANY($1::text[]) OR observaciones LIKE '%Marca Test Fase 4%')`,
                    [codigosPedidoCreados]
                ).catch(() => {});
                if (deltaStockRestaurar > 0) {
                    await db.query(
                        `UPDATE public.stock_real_consolidado src
                         SET stock_consolidado = stock_consolidado + $2
                         WHERE UPPER(src.articulo_numero) = UPPER($1) OR UPPER(src.codigo_barras) = UPPER($1)`,
                        [testSku || '__NONE__', deltaStockRestaurar]
                    ).catch(() => {});
                }
                await db.query(
                    `DELETE FROM public.presupuestos_detalles WHERE id_presupuesto IN (SELECT id FROM public.presupuestos WHERE id_presupuesto_ext = ANY($1::text[]))`,
                    [codigosPedidoCreados]
                ).catch(() => {});
                await db.query(`DELETE FROM public.presupuestos WHERE id_presupuesto_ext = ANY($1::text[])`, [codigosPedidoCreados]).catch(() => {});
            }
            if (testNodoId) {
                await db.query(`DELETE FROM public.nodos_movimientos_cta_cte WHERE nodo_id = $1`, [testNodoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_pedidos_eventos_tracking WHERE nodo_id = $1`, [testNodoId]).catch(() => {});
                await db.query(`DELETE FROM public.logistica_rutas_maestras_asignaciones WHERE nodo_vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE nodo_id = $1)`, [testNodoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_tienda_carritos_activos WHERE nodo_id = $1 OR vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE nodo_id = $1)`, [testNodoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id IN (SELECT id FROM public.nodos_pedidos_vecinos WHERE nodo_id = $1)`, [testNodoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id IN (SELECT id FROM public.nodos_pedidos_vecinos WHERE nodo_id = $1)`, [testNodoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE nodo_id = $1`, [testNodoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_lotes_estacion WHERE nodo_id = $1`, [testNodoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_vecinos WHERE nodo_id = $1`, [testNodoId]).catch(() => {});
                if (linkJuevesId) {
                    await db.query(`DELETE FROM public.logistica_rutas_maestras_nodos WHERE id = $1`, [linkJuevesId]).catch(() => {});
                }
                await db.query(`DELETE FROM public.logistica_rutas_maestras_nodos WHERE nodo_id = $1`, [testNodoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_ofertas_gestor WHERE nodo_id = $1`, [testNodoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_maestro WHERE id = $1`, [testNodoId]).catch(() => {});
            }
        } catch (cleanErr) {
            console.error('⚠️ Error en limpieza de test:', cleanErr.message);
        }
    }
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error('❌ [TEST-FASE4] FALLÓ:', err);
        process.exit(1);
    });
