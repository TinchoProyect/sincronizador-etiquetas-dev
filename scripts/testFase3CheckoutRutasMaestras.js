'use strict';

/**
 * Suite Exhaustiva de Pruebas — Fase 3: Checkout Nodos, Multi-Ruta, Corte en Vivo y Reserva 1x
 * -------------------------------------------------------------------------------------------
 * Solo Laboratorio (`DB_NAME=etiquetas_pruebas` y `LAMDA_MODO_LABORATORIO=true`).
 * Crea fixtures temporales (`TEST_FASE3_NODO` y ruta auxiliar `TEST_FASE3_MAR`) y los limpia
 * íntegramente en el bloque `finally`, garantizando inmutabilidad de nodos reales y Contacto Calle.
 */

const assert = require('assert');
const path = require('path');

try {
    require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
} catch (_) {}

const dbNameActual = String(process.env.DB_NAME || '').trim().toLowerCase();
const modoLabActual = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
if (dbNameActual !== 'etiquetas_pruebas' || modoLabActual !== 'true') {
    console.error('❌ [TEST-FASE3] Bloqueado por seguridad: requiere LAMDA_MODO_LABORATORIO="true" y DB_NAME="etiquetas_pruebas".');
    process.exit(1);
}

const db = require('../src/produccion/config/database');
const RutasMaestrasModel = require('../src/logistica/models/rutasMaestrasModel');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const { obtenerMapaStockDisponibleNetoPorSku } = require('../src/produccion/utils/reservasStockSqlHelper');

const TEST_SLUG = 'test-fase3-ruta-local';
const TEST_CODIGO_NODO = 'TEST-F3';
const TEST_RUTA_MAR_CODE = 'TEST_FASE3_MAR';

// Polígono que cubre Ensenada y alrededores (superpuesto con RUTA_JUEVES_LP)
const POLIGONO_ENSENADA_SUPERPUESTO = [
    { lat: -34.845, lng: -57.945 },
    { lat: -34.845, lng: -57.880 },
    { lat: -34.890, lng: -57.880 },
    { lat: -34.890, lng: -57.945 }
];
const PUNTO_ENSENADA = { lat: -34.8669, lng: -57.9114 };
const PUNTO_CABA = { lat: -34.6037, lng: -58.3816 };

function afirmarSinMencionLamdaRecursivo(obj, rutaCampo = 'root', clavesIgnorar = new Set()) {
    if (obj === null || obj === undefined) return;
    if (typeof obj === 'string') {
        assert.strictEqual(
            /\blamda\b/i.test(obj),
            false,
            `Violación Marca Blanca en valor de ${rutaCampo}: "${obj}"`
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
                `Violación Marca Blanca en clave pública ${rutaCampo}.${k}`
            );
            afirmarSinMencionLamdaRecursivo(v, `${rutaCampo}.${k}`, clavesIgnorar);
        }
    }
}

async function main() {
    let testNodoId = null;
    let testOfertaId = null;
    let testSku = null;
    let testRutaMarId = null;
    let rutaJuevesId = null;
    let linkJuevesId = null;
    let linkMartesId = null;
    const codigosPedidoCreados = [];

    console.log('🧪 [TEST-FASE3] Iniciando suite exhaustiva de Fase 3 en etiquetas_pruebas...');

    try {
        // Pre-limpieza idempotente si quedó algún resto de una corrida abortada previa
        const prevNodoRes = await db.query(
            `SELECT id FROM public.nodos_maestro WHERE slug = $1 OR codigo_nodo = $2`,
            [TEST_SLUG, TEST_CODIGO_NODO]
        );
        for (const rPrev of prevNodoRes.rows) {
            const pid = Number(rPrev.id);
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
        const prevRutaRes = await db.query(`SELECT id FROM public.logistica_rutas_maestras WHERE codigo = $1`, [TEST_RUTA_MAR_CODE]);
        for (const rr of prevRutaRes.rows) {
            await db.query(`DELETE FROM public.logistica_rutas_maestras_asignaciones WHERE ruta_maestra_id = $1`, [rr.id]);
            await db.query(`DELETE FROM public.logistica_rutas_maestras_nodos WHERE ruta_maestra_id = $1`, [rr.id]);
            await db.query(`DELETE FROM public.logistica_rutas_maestras_zonas WHERE ruta_maestra_id = $1`, [rr.id]);
            await db.query(`DELETE FROM public.logistica_rutas_maestras WHERE id = $1`, [rr.id]);
        }

        // 0. Localizar RUTA_JUEVES_LP sembrada en Fase 1 + 1 oferta modelo con stock >= 5 de Manso
        const rutaJuevRes = await db.query(
            `SELECT * FROM public.logistica_rutas_maestras WHERE codigo = 'RUTA_JUEVES_LP' LIMIT 1`
        );
        assert(rutaJuevRes.rows.length === 1, 'Debe existir RUTA_JUEVES_LP en etiquetas_pruebas');
        const rutaJueves = rutaJuevRes.rows[0];
        rutaJuevesId = Number(rutaJueves.id);

        const portalMansoInit = await nodosService.obtenerDatosPortalNodo('manso', null, { strictSlug: true });
        const ofertaRef = (portalMansoInit.ofertas_publicadas || []).find(o => Number(o.stock_disponible || 0) >= 5);
        assert(ofertaRef, 'Se requiere al menos 1 oferta publicada con stock >= 5 para pruebas de reserva');
        testSku = ofertaRef.sku_nodo;

        // 0b. Capturar conteos baseline de Contacto Calle y nodos existentes
        const baselinePre = await db.query(`
            SELECT
                (SELECT COUNT(*)::int FROM public.contacto_calle_nodos) AS cc_nodos,
                (SELECT COUNT(*)::int FROM public.contacto_calle_rutas_zona) AS cc_zonas,
                (SELECT COUNT(*)::int FROM public.contacto_calle_cronograma) AS cc_crono,
                (SELECT COUNT(*)::int FROM public.nodos_reparto_radar) AS radar_cnt
        `);

        // 0c. Crear Nodo temporal TEST_FASE3_NODO (perfil REDES, reutilizando cuenta de prueba Manso)
        const mansoRowRes = await db.query(
            `SELECT cliente_madre_bunker_id, codigo_bunker_cliente_madre, lista_precio_bunker_id
             FROM public.nodos_maestro WHERE slug = 'manso' LIMIT 1`
        );
        const mansoMeta = mansoRowRes.rows[0];
        const bcLibreRes = await db.query(
            `SELECT id, codigo_bunker_cliente
             FROM public.bunker_clientes bc
             WHERE NOT EXISTS (SELECT 1 FROM public.nodos_maestro nm WHERE nm.bunker_cliente_id = bc.id)
             ORDER BY bc.id DESC
             LIMIT 1`
        );
        assert(bcLibreRes.rows.length === 1, 'Se requiere un bunker_cliente libre en etiquetas_pruebas para fixture');
        const bcLibre = bcLibreRes.rows[0];
        const cliOpLibreRes = await db.query(
            `SELECT id
             FROM public.clientes c
             WHERE NOT EXISTS (SELECT 1 FROM public.nodos_maestro nm WHERE nm.cliente_operativo_id = c.id)
             ORDER BY c.id DESC
             LIMIT 1`
        );
        assert(cliOpLibreRes.rows.length === 1, 'Se requiere un clientes(id) libre en etiquetas_pruebas para fixture');
        const cliOpLibreId = Number(cliOpLibreRes.rows[0].id);
        const stockBaseMap = await obtenerMapaStockDisponibleNetoPorSku(db, [testSku]);
        const stockBaseInfo = stockBaseMap.get(testSku) || { stock_reservado: 0, stock_disponible: 0 };
        const resBaseInicial = Number(stockBaseInfo.stock_reservado || 0);
        const dispBaseInicial = Number(stockBaseInfo.stock_disponible || 0);
        const refNogRes = await db.query(`SELECT * FROM public.nodos_ofertas_gestor WHERE id = $1`, [ofertaRef.oferta_id]);
        const refNog = refNogRes.rows[0];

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
                $1, $2, 'Marca Test Fase 3', 'Prueba Local', 'Envíos locales',
                'Tester F3', '2215550003', 'Ensenada',
                $3, $4, $5, $6, $7, $8,
                'REDES',
                '{"catalogo":true,"envio_paqueteria":true,"retiro_punto":false,"reparto_zonal":false,"venta_continua_24_7":true,"cobro_efectivo_entrega":false}'::jsonb,
                '{"operadores_habilitados":["CORREO_ARGENTINO"],"operador_default":"CORREO_ARGENTINO","permitir_domicilio":true,"permitir_sucursal_correo":false,"envio_gratis_activo":true,"envio_gratis_desde_monto":45000}'::jsonb,
                false, false, true, false, true, false, 28, true
            )
            RETURNING id
        `, [
            TEST_CODIGO_NODO,
            TEST_SLUG,
            bcLibre.id,
            bcLibre.codigo_bunker_cliente,
            mansoMeta.cliente_madre_bunker_id,
            mansoMeta.codigo_bunker_cliente_madre,
            cliOpLibreId,
            mansoMeta.lista_precio_bunker_id
        ]);
        testNodoId = Number(insNodo.rows[0].id);

        const insOf = await db.query(`
            INSERT INTO public.nodos_ofertas_gestor (
                nodo_id, articulo_catalogo_id, precio_base_nodo_snapshot, margen_gestor_pct,
                precio_venta_vecino, ganancia_unitaria_gestor, publicado_tienda, habilitado_lamda
            ) VALUES ($1, $2, $3, $4, $5, $6, true, true)
            RETURNING id
        `, [
            testNodoId,
            refNog.articulo_catalogo_id,
            refNog.precio_base_nodo_snapshot,
            refNog.margen_gestor_pct,
            refNog.precio_venta_vecino,
            refNog.ganancia_unitaria_gestor
        ]);
        testOfertaId = Number(insOf.rows[0].id);

        // Vincular RUTA_JUEVES_LP en modo SOLO_RUTA_LOCAL
        const link1 = await RutasMaestrasModel.vincularNodoARuta(rutaJuevesId, {
            nodo_id: testNodoId,
            autorizado_lamda: true,
            activo_nodo: true,
            modo_coexistencia_postal: 'SOLO_RUTA_LOCAL',
            prioridad: 10
        });
        linkJuevesId = Number(link1.id);

        // =========================================================================
        // ESCENARIO 1: Portal (.cierre-live-pill) Antes vs Después de Corte + Feriado
        // =========================================================================
        // Jueves próximo después del 2026-12-08 (martes): Jueves 2026-12-10, corte Miércoles 2026-12-09 10:00 AR
        const antesCorteIso = '2026-12-09T09:00:00-03:00';
        const despuesCorteIso = '2026-12-09T11:30:00-03:00';

        const portalAntes = await nodosService.obtenerDatosPortalNodo(TEST_SLUG, antesCorteIso, { strictSlug: true });
        assert.strictEqual(portalAntes.nodo.tiene_rutas_locales, true, 'Escenario 1a: tiene_rutas_locales debe ser true');
        assert.strictEqual(portalAntes.nodo.solo_ruta_local, true, 'Escenario 1a: solo_ruta_local debe ser true');
        assert.strictEqual(portalAntes.rutas_locales.cantidad_rutas, 1, 'Escenario 1a: debe reportar 1 ruta');
        assert(portalAntes.rutas_locales.poligonos_cobertura.length >= 1, 'Escenario 1a: debe incluir polígonos');
        assert(portalAntes.rutas_locales.centro_mapa && Number.isFinite(portalAntes.rutas_locales.centro_mapa.lat), 'Escenario 1a: debe incluir centro_mapa');
        assert.strictEqual(portalAntes.proxima_entrega.asignada.fecha_entrega_iso, '2026-12-10', 'Escenario 1a: entrega antes de corte = 2026-12-10');
        assert.strictEqual(portalAntes.proxima_entrega.asignada.ruta_maestra_id, rutaJuevesId, 'Escenario 1a: asignada proviene de RUTA_JUEVES_LP');

        const portalDespues = await nodosService.obtenerDatosPortalNodo(TEST_SLUG, despuesCorteIso, { strictSlug: true });
        assert.strictEqual(portalDespues.proxima_entrega.asignada.fecha_entrega_iso, '2026-12-17', 'Escenario 1b: rollover post-corte = 2026-12-17');

        // Probar feriado reprogramado sobre ruta temporal auxiliar (TEST_FASE3_MAR, día Martes=2, corte Lunes 14:00)
        const rutaMarCreada = await RutasMaestrasModel.crearRuta({
            codigo: TEST_RUTA_MAR_CODE,
            nombre: 'Ruta Martes Test',
            color: '#f97316',
            dia_semana_entrega: 2,
            franja_horaria_entrega: '10:00 a 15:00 hs',
            cierre_dia_semana: 1,
            cierre_hora: '14:00',
            tarifa_neta_default: 2500,
            envio_gratis_desde_default: 20000,
            excepciones_calendario: [
                { fecha_entrega_iso: '2026-12-15', cancelada: false, fecha_entrega_nueva_iso: '2026-12-16', motivo: 'Feriado test' }
            ]
        });
        testRutaMarId = Number(rutaMarCreada.id);
        await RutasMaestrasModel.guardarZona(testRutaMarId, {
            codigo: 'ZONA_ENSENADA_MAR',
            nombre: 'Ensenada Martes',
            orden: 1,
            codigos_postales: ['1925'],
            poligono_json: POLIGONO_ENSENADA_SUPERPUESTO
        });

        // Verificar que la excepción REPROGRAMADO mueve el 2026-12-15 al 2026-12-16
        const calFeriadoRes = require('../src/shared/rutasMaestrasCalendarioHelper').calcularProximasSalidasRuta(
            rutaMarCreada,
            { fechaReferencia: '2026-12-14T10:00:00-03:00', nombreMarcaNodo: 'Marca Test Fase 3' }
        );
        assert.strictEqual(calFeriadoRes.asignada.fecha_entrega_iso, '2026-12-16', 'Escenario 1c: feriado REPROGRAMADO mueve fecha a 2026-12-16');
        assert.strictEqual(calFeriadoRes.asignada.es_excepcion, true, 'Escenario 1c: debe marcar es_excepcion');

        // =========================================================================
        // ESCENARIO 2: Cotización + Pedido 1 Ruta (SOLO_RUTA_LOCAL, sin CP, sin DNI)
        // =========================================================================
        const cot1Ruta = await nodosService.cotizarEnvioPostalDinamicoTienda(TEST_SLUG, {
            latitud: PUNTO_ENSENADA.lat,
            longitud: PUNTO_ENSENADA.lng,
            fecha_hora_simulada: antesCorteIso,
            items: [{ oferta_id: testOfertaId, cantidad: 1 }]
        });
        assert.strictEqual(cot1Ruta.ok, true);
        assert.strictEqual(cot1Ruta.solo_ruta_local, true);
        assert.strictEqual(cot1Ruta.opciones.length, 1, 'Escenario 2: 1 ruta activa en Ensenada');
        const opJueves = cot1Ruta.opciones[0];
        assert.strictEqual(opJueves.ruta_maestra_id, rutaJuevesId);
        assert.strictEqual(opJueves.proveedor_api, 'ENVIO_LOCAL_PROGRAMADO');
        assert.strictEqual(opJueves.precio_final_cliente, 0);

        const ped1Res = await nodosService.crearPedidoVecinoTienda(TEST_SLUG, {
            vecino_nombre: 'Vecino Prueba Jueves',
            vecino_telefono: '2215551101',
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
                cp_destino: '',
                provincia_codigo: 'AR-B',
                provincia_nombre: 'Buenos Aires',
                localidad_nombre: 'Ensenada',
                calle: 'Horacio Cestino',
                altura: '450',
                destinatario_nombre: 'Vecino Prueba Jueves',
                destinatario_dni: '',
                latitud: PUNTO_ENSENADA.lat,
                longitud: PUNTO_ENSENADA.lng
            },
            items: [{ oferta_id: testOfertaId, cantidad: 1 }]
        });
        assert(ped1Res && ped1Res.pedido && ped1Res.pedido.id, 'Escenario 2: crearPedidoVecinoTienda devuelve pedido creado');
        const ped1 = ped1Res.pedido;
        codigosPedidoCreados.push(ped1.codigo_pedido);

        // Verificar persistencia exacta en DB
        const ped1DbRes = await db.query(
            `SELECT npv.id, npv.codigo_pedido, npv.ruta_maestra_id, npv.ruta_maestra_zona_id,
                    npv.fecha_entrega_comprometida::text AS fecha_iso, npv.fecha_corte_ciclo_at,
                    npv.reserva_stock_estado, npv.latitud, npv.longitud,
                    ep.operador_postal AS ep_op_interno, ep.numero_tracking AS ep_track
             FROM public.nodos_pedidos_vecinos npv
             LEFT JOIN public.nodos_pedidos_envios_postales ep ON ep.pedido_id = npv.id
             WHERE npv.id = $1`,
            [ped1.id]
        );
        const ped1Db = ped1DbRes.rows[0];
        assert.strictEqual(Number(ped1Db.ruta_maestra_id), rutaJuevesId, 'Escenario 2: ruta_maestra_id persistido');
        assert(Number(ped1Db.ruta_maestra_zona_id) > 0, 'Escenario 2: ruta_maestra_zona_id persistido');
        assert.strictEqual(ped1Db.fecha_iso, '2026-12-10', 'Escenario 2: fecha_entrega_comprometida = Jueves real (no CURRENT_DATE)');
        assert.strictEqual(ped1Db.ep_op_interno, 'LOGISTICA_LOCAL_LAMDA', 'Escenario 2: compatibilidad interna LOGISTICA_LOCAL_LAMDA en Mesa de Armado');
        assert.strictEqual(ped1.envio_postal.operador_postal, 'ENVIO_LOCAL_PROGRAMADO', 'Escenario 2: respuesta pública Marca Blanca');
        assert(ped1Db.fecha_corte_ciclo_at, 'Escenario 2: debe guardar fecha_corte_ciclo_at');
        const horaCorteUtc = new Date(ped1Db.fecha_corte_ciclo_at).toISOString();
        assert(horaCorteUtc.startsWith('2026-12-09T13:00:00'), `Escenario 2: corte Miércoles 10:00 AR = 13:00Z, obtenido ${horaCorteUtc}`);

        // =========================================================================
        // ESCENARIO 3: Multi-Ruta Superpuesta + Tarifa Gross-Up vs Umbral Bonificado
        // =========================================================================
        const link2 = await RutasMaestrasModel.vincularNodoARuta(testRutaMarId, {
            nodo_id: testNodoId,
            autorizado_lamda: true,
            activo_nodo: true,
            modo_coexistencia_postal: 'SOLO_RUTA_LOCAL',
            prioridad: 20,
            tarifa_neta_override: 2500,
            envio_gratis_desde_override: 20000
        });
        linkMartesId = Number(link2.id);

        // Con 1 unidad (subtotal = precio_venta_vecino ~16513 < 20000): cobra tarifa + gross-up sobre Ruta Martes
        const cotMultiBajo = await nodosService.cotizarEnvioPostalDinamicoTienda(TEST_SLUG, {
            latitud: PUNTO_ENSENADA.lat,
            longitud: PUNTO_ENSENADA.lng,
            fecha_hora_simulada: '2026-12-07T09:00:00-03:00',
            items: [{ oferta_id: testOfertaId, cantidad: 1 }]
        });
        assert.strictEqual(cotMultiBajo.opciones.length, 2, 'Escenario 3a: punto superpuesto devuelve 2 rutas');
        const opMarBajo = cotMultiBajo.opciones.find(o => o.ruta_maestra_id === testRutaMarId);
        assert(opMarBajo, 'Escenario 3a: debe incluir ruta Martes');
        assert(opMarBajo.precio_final_cliente >= 2500, `Escenario 3a: tarifa neta 2500 + gross-up (${opMarBajo.precio_final_cliente})`);
        assert.strictEqual(opMarBajo.bonificado, false);
        assert(opMarBajo.faltante_envio_local_gratis > 0, 'Escenario 3a: debe informar faltante para bonificación');

        // Con 2 unidades (subtotal > 20000): se bonifica automáticamente a $0
        const cotMultiGratis = await nodosService.cotizarEnvioPostalDinamicoTienda(TEST_SLUG, {
            latitud: PUNTO_ENSENADA.lat,
            longitud: PUNTO_ENSENADA.lng,
            fecha_hora_simulada: '2026-12-07T09:00:00-03:00',
            items: [{ oferta_id: testOfertaId, cantidad: 2 }]
        });
        const opMarGratis = cotMultiGratis.opciones.find(o => o.ruta_maestra_id === testRutaMarId);
        assert.strictEqual(opMarGratis.precio_final_cliente, 0, 'Escenario 3b: supera umbral 20000 -> envío $0');
        assert.strictEqual(opMarGratis.bonificado, true);

        // =========================================================================
        // ESCENARIO 4: Overrides Explícitos INCLUIR y EXCLUIR por Vecino
        // =========================================================================
        const vecId = Number(ped1.vecino_id);
        await db.query(
            `INSERT INTO public.logistica_rutas_maestras_asignaciones (ruta_maestra_id, nodo_vecino_id, tipo_regla)
             VALUES ($1, $2, 'EXCLUIR')`,
            [rutaJuevesId, vecId]
        );
        const cotExcluido = await nodosService.cotizarEnvioPostalDinamicoTienda(TEST_SLUG, {
            latitud: PUNTO_ENSENADA.lat,
            longitud: PUNTO_ENSENADA.lng,
            vecino_telefono: '2215551101',
            fecha_hora_simulada: '2026-12-07T09:00:00-03:00',
            items: [{ oferta_id: testOfertaId, cantidad: 1 }]
        });
        assert.strictEqual(
            cotExcluido.opciones.some(o => o.ruta_maestra_id === rutaJuevesId),
            false,
            'Escenario 4a: vecino con EXCLUIR no recibe Ruta del Jueves aunque esté dentro del polígono'
        );

        await db.query(
            `UPDATE public.logistica_rutas_maestras_asignaciones SET tipo_regla = 'INCLUIR'
             WHERE ruta_maestra_id = $1 AND nodo_vecino_id = $2`,
            [rutaJuevesId, vecId]
        );
        const cotIncluido = await nodosService.cotizarEnvioPostalDinamicoTienda(TEST_SLUG, {
            latitud: PUNTO_CABA.lat,
            longitud: PUNTO_CABA.lng,
            vecino_telefono: '2215551101',
            fecha_hora_simulada: '2026-12-07T09:00:00-03:00',
            items: [{ oferta_id: testOfertaId, cantidad: 1 }]
        });
        assert.strictEqual(
            cotIncluido.opciones.some(o => o.ruta_maestra_id === rutaJuevesId),
            true,
            'Escenario 4b: vecino con INCLUIR ve Ruta del Jueves aun fuera del polígono'
        );

        // =========================================================================
        // ESCENARIO 5: Fuera de Zona (SOLO_RUTA_LOCAL vs REEMPLAZAR_POSTAL)
        // =========================================================================
        const cotOutSolo = await nodosService.cotizarEnvioPostalDinamicoTienda(TEST_SLUG, {
            latitud: PUNTO_CABA.lat,
            longitud: PUNTO_CABA.lng,
            fecha_hora_simulada: antesCorteIso,
            items: [{ oferta_id: testOfertaId, cantidad: 1 }]
        });
        assert.strictEqual(cotOutSolo.opciones.length, 0, 'Escenario 5a: fuera de zona SOLO_RUTA_LOCAL = 0 opciones');
        assert.strictEqual(cotOutSolo.fuera_de_zona_local, true);

        let errFueraZona = null;
        try {
            await nodosService.crearPedidoVecinoTienda(TEST_SLUG, {
                vecino_nombre: 'Vecino Fuera Zona',
                vecino_telefono: '2215552202',
                modalidad_entrega: 'PAQUETERIA_DOMICILIO',
                medio_pago: 'TRANSFERENCIA',
                fecha_hora_simulada: antesCorteIso,
                latitud: PUNTO_CABA.lat,
                longitud: PUNTO_CABA.lng,
                postal: {
                    opcion_id: opJueves.opcion_id,
                    operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                    modalidad_postal: 'DOMICILIO',
                    provincia_codigo: 'AR-C',
                    provincia_nombre: 'CABA',
                    localidad_nombre: 'Palermo',
                    calle: 'Santa Fe',
                    altura: '3200',
                    destinatario_nombre: 'Vecino Fuera Zona',
                    latitud: PUNTO_CABA.lat,
                    longitud: PUNTO_CABA.lng
                },
                items: [{ oferta_id: testOfertaId, cantidad: 1 }]
            });
        } catch (err) {
            errFueraZona = err;
        }
        assert(errFueraZona && Number(errFueraZona.statusCode) === 400, 'Escenario 5a: pedido fuera de zona en SOLO_RUTA_LOCAL devuelve HTTP 400');

        // Cambiar temporalmente ambas rutas a REEMPLAZAR_POSTAL -> fuera de zona permite caída postal con CP
        await db.query(`UPDATE public.logistica_rutas_maestras_nodos SET modo_coexistencia_postal = 'REEMPLAZAR_POSTAL' WHERE nodo_id = $1`, [testNodoId]);
        const cotOutMixto = await nodosService.cotizarEnvioPostalDinamicoTienda(TEST_SLUG, {
            latitud: PUNTO_CABA.lat,
            longitud: PUNTO_CABA.lng,
            cp_destino: '1425',
            fecha_hora_simulada: antesCorteIso,
            items: [{ oferta_id: testOfertaId, cantidad: 1 }]
        });
        assert.strictEqual(cotOutMixto.solo_ruta_local, false);
        assert(cotOutMixto.opciones.length >= 1, 'Escenario 5b: REEMPLAZAR_POSTAL cae sin fricción al correo nacional fuera de zona');

        // Restaurar SOLO_RUTA_LOCAL para los tests siguientes
        await db.query(`UPDATE public.logistica_rutas_maestras_nodos SET modo_coexistencia_postal = 'SOLO_RUTA_LOCAL' WHERE nodo_id = $1`, [testNodoId]);

        // =========================================================================
        // ESCENARIO 6: Reserva de Stock 1x en todo el ciclo (ACTIVA -> CONFIRMADA -> Deducido)
        // =========================================================================
        const mapaAntesLiberar = await obtenerMapaStockDisponibleNetoPorSku(db, [testSku]);
        const infoActiva = mapaAntesLiberar.get(testSku) || { stock_reservado: 0, stock_disponible: 0 };
        const resActiva = Number(infoActiva.stock_reservado || 0);
        const dispActiva = Number(infoActiva.stock_disponible || 0);
        assert.strictEqual(resActiva, resBaseInicial + 1, `Escenario 6a: SKU ${testSku} debe sumar 1x reserva en ACTIVA`);
        assert.strictEqual(dispActiva, dispBaseInicial - 1, `Escenario 6a: disponible debe descontar 1x en ACTIVA`);

        // Forzar vencimiento pasado sobre reserva CONFIRMADA para comprobar que liberarReservasVencidasNodos NO la expira ni suelta stock
        await db.query(
            `UPDATE public.nodos_pedidos_vecinos
             SET reserva_stock_estado = 'CONFIRMADA',
                 estado_pago = 'CONCILIADO_BANCO_LAMDA',
                 fecha_corte_ciclo_at = NOW() - INTERVAL '1 hour'
             WHERE id = $1`,
            [ped1.id]
        );
        await nodosService.liberarReservasVencidasNodos(db);
        const checkConfirmada = await db.query(`SELECT reserva_stock_estado FROM public.nodos_pedidos_vecinos WHERE id = $1`, [ped1.id]);
        assert.strictEqual(checkConfirmada.rows[0].reserva_stock_estado, 'CONFIRMADA', 'Escenario 6b: liberarReservasVencidasNodos NO debe expirar pedidos CONFIRMADA');

        const mapaConfirmada = await obtenerMapaStockDisponibleNetoPorSku(db, [testSku]);
        const infoConfirmada = mapaConfirmada.get(testSku) || { stock_reservado: 0 };
        const resConfirmada = Number(infoConfirmada.stock_reservado || 0);
        assert.strictEqual(resConfirmada, resBaseInicial + 1, 'Escenario 6b: CONFIRMADA con espejo aún en Standby mantiene la reserva 1x intacta');

        // Simular pase del espejo a presupuesto activo (fuera de Standby): debe seguir en 1x (CERO doble conteo 2x)
        await db.query(
            `UPDATE public.presupuestos SET estado = 'Orden de Producción', secuencia = 'Imprimir'
             WHERE id_presupuesto_ext = $1`,
            [ped1.codigo_pedido]
        );
        const mapaEnPresupuesto = await obtenerMapaStockDisponibleNetoPorSku(db, [testSku]);
        const resEnPresupuesto = Number((mapaEnPresupuesto.get(testSku) || {}).stock_reservado || 0);
        assert.strictEqual(resEnPresupuesto, resBaseInicial + 1, 'Escenario 6c: traspaso a presupuestos mantiene 1x sin doble conteo');

        // Al pasar a ENTREGADO (deducción física en nodo + presupuesto), vuelve a resBaseInicial (0x temporal)
        await db.query(`UPDATE public.nodos_pedidos_vecinos SET estado_operativo = 'ENTREGADO' WHERE id = $1`, [ped1.id]);
        await db.query(`UPDATE public.presupuestos SET estado = 'Entregado', secuencia = 'Entregado' WHERE id_presupuesto_ext = $1`, [ped1.codigo_pedido]);
        const mapaEntregado = await obtenerMapaStockDisponibleNetoPorSku(db, [testSku]);
        const infoEntregado = mapaEntregado.get(testSku) || { stock_reservado: 0 };
        const resEntregado = Number(infoEntregado.stock_reservado || 0);
        assert.strictEqual(resEntregado, resBaseInicial, 'Escenario 6d: ENTREGADO libera 1x al asumir impacto físico');

        // =========================================================================
        // ESCENARIO 7: Auditoría Recursiva 0-"LAMDA" en los 5 Endpoints Públicos
        // =========================================================================
        const segTokenRes = await nodosService.obtenerSeguimientoPublicoPedidoVecino(TEST_SLUG, ped1.tracking_token);
        const segWaRes = await nodosService.consultarSeguimientoPublicoPorWhatsapp(TEST_SLUG, { vecino_telefono: '2215551101' });

        // En el objeto nodo de portal existen llaves internas legacy (ej: imagen_base_lamda / permitir_reparto...);
        // auditamos de punta a punta las superficies públicas del cliente final:
        afirmarSinMencionLamdaRecursivo(portalAntes.rutas_locales, 'portal.rutas_locales');
        afirmarSinMencionLamdaRecursivo(portalAntes.proxima_entrega, 'portal.proxima_entrega');
        afirmarSinMencionLamdaRecursivo(cot1Ruta.opciones, 'cotizar.opciones');
        afirmarSinMencionLamdaRecursivo(cot1Ruta.poligonos_cobertura, 'cotizar.poligonos_cobertura');
        afirmarSinMencionLamdaRecursivo(ped1.envio_postal, 'pedido.envio_postal');
        afirmarSinMencionLamdaRecursivo(
            { codigo: ped1.codigo_pedido, fecha_entrega_label: ped1.fecha_entrega_label, ventana_horaria_label: ped1.ventana_horaria_label, modalidad_entrega: ped1.modalidad_entrega },
            'pedido.resumen_publico'
        );
        const clavesBancoIgnorar = new Set(['alias_bancario_display', 'alias']);
        afirmarSinMencionLamdaRecursivo(segTokenRes, 'seguimiento_token', clavesBancoIgnorar);
        afirmarSinMencionLamdaRecursivo(segWaRes, 'seguimiento_whatsapp', clavesBancoIgnorar);
        assert.strictEqual(segTokenRes.pedido.ruta_maestra_id, rutaJuevesId, 'Escenario 7: tracking expone ruta_maestra_id');
        assert(String(segTokenRes.pedido.envio_postal.numero_tracking || '').indexOf('LAMDA') === -1, 'Escenario 7: tracking enmascara LAMDA');

        // =========================================================================
        // ESCENARIO 8: No Regresión de Nodos Existentes + Contacto Calle Intacto
        // =========================================================================
        for (const slugExistente of ['paraiso', 'manso', 'moro', 'kiosco-avenida']) {
            const pEx = await nodosService.obtenerDatosPortalNodo(slugExistente, null, { strictSlug: true });
            assert.strictEqual(pEx.nodo.tiene_rutas_locales, false, `Escenario 8: ${slugExistente} debe seguir intacto sin rutas maestras`);
        }
        const baselinePost = await db.query(`
            SELECT
                (SELECT COUNT(*)::int FROM public.contacto_calle_nodos) AS cc_nodos,
                (SELECT COUNT(*)::int FROM public.contacto_calle_rutas_zona) AS cc_zonas,
                (SELECT COUNT(*)::int FROM public.contacto_calle_cronograma) AS cc_crono,
                (SELECT COUNT(*)::int FROM public.nodos_reparto_radar) AS radar_cnt
        `);
        assert.deepStrictEqual(baselinePost.rows[0], baselinePre.rows[0], 'Escenario 8: Contacto Calle y Radar intactos');

        console.log('✅ [TEST-FASE3] Todos los 8 escenarios verificados con éxito (0 regresiones, 0 fugas Marca Blanca, reserva 1x validada).');
    } finally {
        console.log('🧹 [TEST-FASE3] Limpiando fixtures temporales...');
        try {
            if (codigosPedidoCreados.length > 0) {
                await db.query(
                    `DELETE FROM public.presupuestos_detalles WHERE id_presupuesto IN (SELECT id FROM public.presupuestos WHERE id_presupuesto_ext = ANY($1::text[]))`,
                    [codigosPedidoCreados]
                ).catch(() => {});
                await db.query(
                    `DELETE FROM public.presupuestos WHERE id_presupuesto_ext = ANY($1::text[])`,
                    [codigosPedidoCreados]
                ).catch(() => {});
            }
            if (testNodoId) {
                await db.query(`DELETE FROM public.logistica_rutas_maestras_asignaciones WHERE nodo_vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE nodo_id = $1)`, [testNodoId]);
                await db.query(`DELETE FROM public.nodos_tienda_carritos_activos WHERE nodo_id = $1 OR vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE nodo_id = $1)`, [testNodoId]);
                await db.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id IN (SELECT id FROM public.nodos_pedidos_vecinos WHERE nodo_id = $1)`, [testNodoId]);
                await db.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id IN (SELECT id FROM public.nodos_pedidos_vecinos WHERE nodo_id = $1)`, [testNodoId]);
                await db.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE nodo_id = $1`, [testNodoId]);
                await db.query(`DELETE FROM public.nodos_lotes_estacion WHERE nodo_id = $1`, [testNodoId]);
                await db.query(`DELETE FROM public.nodos_vecinos WHERE nodo_id = $1`, [testNodoId]);
                await db.query(`DELETE FROM public.logistica_rutas_maestras_nodos WHERE nodo_id = $1`, [testNodoId]);
                await db.query(`DELETE FROM public.nodos_ofertas_gestor WHERE nodo_id = $1`, [testNodoId]);
                await db.query(`DELETE FROM public.nodos_maestro WHERE id = $1`, [testNodoId]);
            }
            if (testRutaMarId) {
                await db.query(`DELETE FROM public.logistica_rutas_maestras_asignaciones WHERE ruta_maestra_id = $1`, [testRutaMarId]);
                await db.query(`DELETE FROM public.logistica_rutas_maestras_nodos WHERE ruta_maestra_id = $1`, [testRutaMarId]);
                await db.query(`DELETE FROM public.logistica_rutas_maestras_zonas WHERE ruta_maestra_id = $1`, [testRutaMarId]);
                await db.query(`DELETE FROM public.logistica_rutas_maestras WHERE id = $1`, [testRutaMarId]);
            }
        } catch (cleanErr) {
            console.error('⚠️ Error en limpieza de test:', cleanErr.message);
        }
    }
}

main()
    .then(() => {
        process.exit(0);
    })
    .catch(err => {
        console.error('❌ [TEST-FASE3] FALLÓ:', err);
        process.exit(1);
    });
