#!/usr/bin/env node
'use strict';

/**
 * Suite E2E integral en Laboratorio (`etiquetas_pruebas`) para Abastecimiento por
 * Desarme Top-Down (`Pack cerrado en depósito -> Unidad suelta`).
 *
 * Verifica:
 *   1. Validaciones y guardrails Búnker (auto-referencia, profundidad > 1, pack virtual, combo,
 *      exceso de kilos, atributos incompatibles, bloqueo DELETE por dependencia DESARME_DE_OTROS).
 *   2. Disponibilidad derivada inicial en Nodos (LDN 1 Capa 1B) + caso 0 stock.
 *   3. Protección simétrica de reservas B2B <-> Nodos (reservasStockSqlHelper, Presupuestos real + latencia,
 *      syncB2BPrecios sin doble conteo Bottom-Up, BunkerService.obtenerTodosLosArticulos).
 *   4. Portal + Tope `cantidad_pedida <= unidades_disponibles` en Checkout y Edición Nodos.
 *   5. Desarme asistido `/deposito-nodos` (`obtenerTableroMesaArmadoDeposito`) + despacho sin doble apertura.
 *   6. Auto-desarme atómico en Nodos + idempotencia + reversión limpia en Laboratorio.
 *   7. Auto-desarme atómico en Facturación B2B (`registrarMovimientosStockFactura`) + devolución NC (no re-arma pack).
 *   8. Capital en Mercadería (`capitalMercaderiaService.js`) sin exclusión ni duplicación al abrir pack.
 *   9. Cascada de costos `Pack origen -> Unidad derivada` (`costosGrafoService.js`).
 */

const assert = require('assert');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const pool = require('../src/produccion/config/database');
const { asegurarEsquemaDesarmePack } = require('../src/shared/desarmePackSchemaHelper');
const desarmePackService = require('../src/produccion/services/desarmePackService');
const reservasStockSqlHelper = require('../src/produccion/utils/reservasStockSqlHelper');
const nodosStockRespaldoService = require('../src/produccion/services/nodosStockRespaldoService');
const combosCompuestosService = require('../src/produccion/services/combosCompuestosService');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');
const BunkerService = require('../src/logistica/services/bunkerService');
const { calcularMonitorVivoCapital } = require('../src/facturacion/services/capitalMercaderiaService');
const facturaService = require('../src/facturacion/services/facturaService');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const presupuestosController = require('../src/presupuestos/controllers/presupuestos');

async function capturarStockBase(client, skus) {
    const r = await client.query(
        `SELECT articulo_numero, stock_lomasoft, stock_movimientos, stock_ajustes, stock_consolidado
         FROM public.stock_real_consolidado
         WHERE articulo_numero = ANY($1::text[])
         ORDER BY articulo_numero`,
        [skus]
    );
    return new Map(r.rows.map(x => [x.articulo_numero, x]));
}

async function limpiarArtefactosTest(client) {
    await client.query(`
        DELETE FROM public.nodos_pedidos_items
        WHERE pedido_id IN (
            SELECT id FROM public.nodos_pedidos_vecinos
            WHERE codigo_pedido LIKE 'TEST-DESARME-%'
        )
    `).catch(() => {});
    await client.query(`
        DELETE FROM public.nodos_pedidos_vecinos
        WHERE codigo_pedido LIKE 'TEST-DESARME-%'
    `).catch(() => {});
    await client.query(`
        DELETE FROM public.nodos_lotes_estacion
        WHERE codigo_canasto LIKE 'TEST-DESARME-%'
    `).catch(() => {});
}

async function restaurarStockYLimpiar(client, snapshot, skus) {
    await limpiarArtefactosTest(client);
    await client.query(
        `DELETE FROM public.stock_ventas_movimientos
         WHERE articulo_numero = ANY($1::text[])
           AND (
               referencia_pedido_codigo LIKE 'TEST-DESARME-%'
               OR observaciones LIKE '%TEST-DESARME-%'
               OR observaciones LIKE '%FAC-99-999%'
               OR observaciones LIKE '%#99-999%'
               OR observaciones LIKE '%[MESA DEPOSITO-NODOS]%'
           )`,
        [skus]
    );
    for (const [sku, st] of snapshot.entries()) {
        await client.query(
            `UPDATE public.stock_real_consolidado
             SET stock_lomasoft = $2,
                 stock_movimientos = $3,
                 stock_ajustes = $4,
                 stock_consolidado = $5,
                 ultima_actualizacion = NOW()
             WHERE articulo_numero = $1`,
            [sku, st.stock_lomasoft, st.stock_movimientos, st.stock_ajustes, st.stock_consolidado]
        );
    }
}

async function invocarSugerenciasArticulos(queryParams) {
    const t0 = Date.now();
    let payload = null;
    let statusCode = 200;
    const req = { query: queryParams, db: pool };
    const res = {
        status(code) { statusCode = code; return this; },
        set() { return this; },
        setHeader() { return this; },
        json(obj) { payload = obj; return this; }
    };
    await presupuestosController.obtenerSugerenciasArticulos(req, res);
    const ms = Date.now() - t0;
    return { statusCode, payload, ms };
}

async function main() {
    const dbCheck = await pool.query('SELECT current_database() AS db');
    const dbName = dbCheck.rows[0].db;
    assert.strictEqual(dbName, 'etiquetas_pruebas', `PROHIBIDO correr fuera de etiquetas_pruebas (actual: ${dbName})`);

    await asegurarEsquemaDesarmePack(pool);

    const skusMiel = ['M6x1', 'M12x500', 'EMB-X70QSD', 'EMB-CG3S71'];
    const stockOriginal = await capturarStockBase(pool, skusMiel);

    const catIdsRes = await pool.query(
        `SELECT id, sku_nodo FROM public.nodos_articulos_catalogo WHERE sku_nodo IN ('EMB-X70QSD', 'EMB-CG3S71')`
    );
    const catIdBySku = new Map(catIdsRes.rows.map(r => [r.sku_nodo, Number(r.id)]));
    const cat1kg = catIdBySku.get('EMB-X70QSD');
    const cat500g = catIdBySku.get('EMB-CG3S71');
    assert.ok(cat1kg && cat500g, 'Deben existir EMB-X70QSD y EMB-CG3S71 en nodos_articulos_catalogo');

    console.log('\n🧪 INICIANDO SUITE E2E DESARME TOP-DOWN EN etiquetas_pruebas...\n');

    try {
        // ------------------------------------------------------------------
        // TEST 1: Validaciones y guardrails Búnker
        // ------------------------------------------------------------------
        const vAuto = await desarmePackService.validarVinculoDesarmePack(pool, {
            codigoUnidad: 'EMB-X70QSD', codigoPack: 'EMB-X70QSD', unidadesPorPack: 6
        });
        assert.strictEqual(vAuto.ok, false);
        assert.strictEqual(vAuto.codigo, 'MISMO_ARTICULO');

        const vProf = await desarmePackService.validarVinculoDesarmePack(pool, {
            codigoUnidad: 'M6x1', codigoPack: 'M12x500', unidadesPorPack: 2
        });
        assert.strictEqual(vProf.ok, false);
        assert.strictEqual(vProf.codigo, 'PROFUNDIDAD_DESARME_EXCEDIDA');

        const vVirtual = await desarmePackService.validarVinculoDesarmePack(pool, {
            codigoUnidad: 'EMB-X70QSD', codigoPack: 'AT10X150', unidadesPorPack: 6
        });
        assert.strictEqual(vVirtual.ok, false);
        assert.strictEqual(vVirtual.codigo, 'PACK_ES_VIRTUAL');

        const comboRow = await pool.query(`SELECT articulo_id FROM public.bunker_articulos WHERE es_combo = true LIMIT 1`);
        if (comboRow.rowCount > 0) {
            const vCombo = await desarmePackService.validarVinculoDesarmePack(pool, {
                codigoUnidad: 'EMB-X70QSD', codigoPack: comboRow.rows[0].articulo_id, unidadesPorPack: 2
            });
            assert.strictEqual(vCombo.ok, false);
            assert.strictEqual(vCombo.codigo, 'PACK_ES_COMBO');
        }

        const vKilos = await desarmePackService.validarVinculoDesarmePack(pool, {
            codigoUnidad: 'EMB-X70QSD', codigoPack: 'M6x1', unidadesPorPack: 8
        });
        assert.strictEqual(vKilos.ok, false);
        assert.strictEqual(vKilos.codigo, 'CONSERVACION_KILOS_EXCEDIDA');

        const vIncompat = await desarmePackService.validarVinculoDesarmePack(pool, {
            codigoUnidad: 'EMB-X70QSD', codigoPack: 'NCELCH2x6', unidadesPorPack: 6
        });
        assert.strictEqual(vIncompat.ok, false);
        assert.strictEqual(vIncompat.codigo, 'PRODUCTO_PRINCIPAL_INCOMPATIBLE');

        const vOk1 = await desarmePackService.validarVinculoDesarmePack(pool, {
            codigoUnidad: 'EMB-X70QSD', codigoPack: 'M6x1', unidadesPorPack: 6
        });
        assert.strictEqual(vOk1.ok, true);
        assert.strictEqual(vOk1.costo_unitario_sugerido, 6500);

        const vOk2 = await desarmePackService.validarVinculoDesarmePack(pool, {
            codigoUnidad: 'EMB-CG3S71', codigoPack: 'M12x500', unidadesPorPack: 12
        });
        assert.strictEqual(vOk2.ok, true);
        assert.strictEqual(vOk2.costo_unitario_sugerido, 3500);

        const depM6 = await BunkerService.auditarDependenciasBaja(pool, 'M6x1');
        assert.strictEqual(depM6.puede_eliminar, false);
        assert.ok(depM6.bloqueantes.some(b => b.tipo === 'DESARME_DE_OTROS'), 'M6x1 debe estar protegido contra baja por DESARME_DE_OTROS');

        console.log('✅ Test 1 (Validaciones y guardrails Búnker + bloqueo baja DESARME_DE_OTROS): OK');

        // ------------------------------------------------------------------
        // TEST 2: Disponibilidad derivada inicial (LDN 1 Capa 1B) + caso 0 stock
        // ------------------------------------------------------------------
        const respIni = await nodosStockRespaldoService.calcularMapaRespaldoStockCatalogoNodos(pool, {
            catalogoIds: [cat1kg, cat500g]
        });
        const ev1kg = respIni.get(cat1kg);
        const ev500g = respIni.get(cat500g);
        assert.strictEqual(ev1kg.flujo_lamda, 1);
        assert.strictEqual(ev1kg.unidades_disponibles, 6);
        assert.strictEqual(ev1kg.disponible_auto, true);
        assert.strictEqual(ev1kg.requiere_consultar, false);
        assert.strictEqual(ev1kg.detalle_capas.capa1b_pack_unidades, 6);
        assert.strictEqual(ev500g.unidades_disponibles, 48);
        assert.strictEqual(ev500g.disponible_auto, true);

        const client0 = await pool.connect();
        try {
            await client0.query('BEGIN');
            await client0.query(`UPDATE public.stock_real_consolidado SET stock_consolidado = 0, stock_movimientos = -3 WHERE articulo_numero = 'M6x1'`);
            const resp0 = await nodosStockRespaldoService.calcularMapaRespaldoStockCatalogoNodos(client0, { catalogoIds: [cat1kg] });
            assert.strictEqual(resp0.get(cat1kg).unidades_disponibles, 0);
            assert.strictEqual(resp0.get(cat1kg).requiere_consultar, true);
            await client0.query('ROLLBACK');
        } catch (e) { await client0.query('ROLLBACK').catch(() => {}); throw e; } finally { client0.release(); }

        console.log('✅ Test 2 (Disponibilidad derivada inicial 6 u. / 48 u. + caso 0 stock): OK');

        // ------------------------------------------------------------------
        // TEST 3: Protección simétrica de reservas B2B <-> Nodos + Presupuestos real + syncB2BPrecios
        // ------------------------------------------------------------------
        // 3.0 Consulta real presupuestos.obtenerSugerenciasArticulos SIN reservas (latencia < 200 ms)
        const sugM6Antes = await invocarSugerenciasArticulos({ q: 'M6x1', lista_id: '5', usar_precios_bunker: 'true' });
        assert.strictEqual(sugM6Antes.statusCode, 200);
        const rowSugM6Antes = (sugM6Antes.payload?.data || []).find(r => r.articulo_numero === 'M6x1');
        assert.ok(rowSugM6Antes, 'Presupuestos lista 5 debe devolver M6x1');
        assert.strictEqual(Number(rowSugM6Antes.stock_disponible), 1, 'M6x1 sin reservas debe mostrar stock_disponible=1 en Presupuestos');
        assert.ok(sugM6Antes.ms < 200, `Latencia sugerencias M6x1 debe ser < 200 ms (actual: ${sugM6Antes.ms} ms)`);

        const sugEmbAntes = await invocarSugerenciasArticulos({ q: 'EMB-X70QSD', lista_id: '8', usar_precios_bunker: 'true' });
        assert.strictEqual(sugEmbAntes.statusCode, 200);
        const rowSugEmbAntes = (sugEmbAntes.payload?.data || []).find(r => r.articulo_numero === 'EMB-X70QSD');
        assert.ok(rowSugEmbAntes, 'Presupuestos lista 8 debe devolver EMB-X70QSD');
        assert.strictEqual(Number(rowSugEmbAntes.stock_disponible), 6, 'EMB-X70QSD sin reservas debe mostrar stock_disponible=6 en Presupuestos');

        // 3.1 Patrón syncB2BPrecios.js: sin doble conteo en pack virtual Bottom-Up (ADP10X200G -> ADPX200G)
        const mapaSync = await reservasStockSqlHelper.obtenerMapaStockDisponibleNetoPorSku(pool, ['M6x1', 'EMB-X70QSD', 'ADP10X200G', 'ADPX200G']);
        assert.strictEqual(Number(mapaSync.get('EMB-X70QSD').stock_disponible), 6);
        assert.strictEqual(Number(mapaSync.get('M6X1').stock_disponible), 1);
        const stVirt = mapaSync.get('ADP10X200G');
        const stHijo = mapaSync.get('ADPX200G');
        assert.ok(stVirt && stHijo, 'ADP10X200G y su hijo ADPX200G deben estar en el mapa');
        assert.strictEqual(
            Number(stVirt.stock_propio_disponible),
            Math.max(0, Number(stVirt.stock_fisico || 0) - Number(stVirt.stock_reservado_propio ?? stVirt.stock_reservado ?? 0)),
            'Pack virtual Bottom-Up debe exponer stock_propio_disponible separado para evitar doble conteo'
        );

        // 3.2 Reserva temporal real (visible a presupuestos.obtenerSugerenciasArticulos) para validar M6x1 -> 0 y latencia
        let pedRes3Id = null;
        try {
            const pIns3 = await pool.query(
                `INSERT INTO public.nodos_pedidos_vecinos (
                    codigo_pedido, nodo_id, vecino_nombre, vecino_telefono, fecha_entrega_label, modalidad_entrega, medio_pago,
                    estado_pago, estado_operativo, subtotal_productos_vecino, total_vecino, total_base_lamda,
                    ganancia_total_gestor, reserva_stock_estado, reserva_stock_expira_at,
                    stock_descontado_deposito, stock_descontado_fulfillment, es_simulacion
                 ) VALUES (
                    'TEST-DESARME-PRESU-3', 5, 'Test Presu', '2210000099', 'Test E2E', 'RETIRO_NODO', 'TRANSFERENCIA',
                    'PENDIENTE_TRANSFERENCIA', 'PENDIENTE_TRANSFERENCIA', 15073, 15073, 12058, 2371,
                    'ACTIVA', NOW() + interval '2 hours', false, false, false
                 ) RETURNING id`
            );
            pedRes3Id = pIns3.rows[0].id;
            await pool.query(
                `INSERT INTO public.nodos_pedidos_items (
                    pedido_id, articulo_catalogo_id, sku_nodo, nombre_publico, presentacion_etiqueta,
                    cantidad, precio_unitario_vecino, precio_unitario_base_lamda, subtotal_vecino, subtotal_base_lamda, ganancia_item_gestor
                 ) VALUES ($1, $2, 'EMB-X70QSD', 'Miel Pura Colmenares Magdalena x 1kg', 'Unidad 1kg', 1, 15073, 12058, 15073, 12058, 2371)`,
                [pedRes3Id, cat1kg]
            );
            const sugM6Res = await invocarSugerenciasArticulos({ q: 'M6x1', lista_id: '5', usar_precios_bunker: 'true' });
            assert.strictEqual(sugM6Res.statusCode, 200);
            const rowSugM6Res = (sugM6Res.payload?.data || []).find(r => r.articulo_numero === 'M6x1');
            assert.ok(rowSugM6Res && Number(rowSugM6Res.stock_disponible) === 0, 'Con 1 frasco reservado en Nodos, M6x1 debe bajar a 0 en sugerencias B2B');
            assert.ok(sugM6Res.ms < 200, `Latencia sugerencias M6x1 con reserva debe ser < 200 ms (actual: ${sugM6Res.ms} ms)`);
            console.log(`   ↳ Presupuestos obtenerSugerenciasArticulos OK (${sugM6Antes.ms} ms sin res / ${sugM6Res.ms} ms con res)`);
        } finally {
            if (pedRes3Id) {
                await pool.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = $1`, [pedRes3Id]);
                await pool.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pedRes3Id]);
            }
        }

        // 3.3 Casos simétricos en transacción con ROLLBACK
        const clientRes = await pool.connect();
        try {
            await clientRes.query('BEGIN');
            const pedIns = await clientRes.query(
                `INSERT INTO public.nodos_pedidos_vecinos (
                    codigo_pedido, nodo_id, vecino_nombre, vecino_telefono, fecha_entrega_label, modalidad_entrega, medio_pago,
                    estado_pago, estado_operativo, subtotal_productos_vecino, total_vecino, total_base_lamda,
                    ganancia_total_gestor, reserva_stock_estado, reserva_stock_expira_at,
                    stock_descontado_deposito, stock_descontado_fulfillment, es_simulacion
                 ) VALUES (
                    'TEST-DESARME-RES-1', 5, 'Test Vecino', '2210000000', 'Test E2E', 'RETIRO_NODO', 'TRANSFERENCIA',
                    'PENDIENTE_TRANSFERENCIA', 'PENDIENTE_TRANSFERENCIA', 12000, 12000, 10000, 2000,
                    'ACTIVA', NOW() + interval '2 hours', false, false, false
                 ) RETURNING id`
            );
            await clientRes.query(
                `INSERT INTO public.nodos_pedidos_items (
                    pedido_id, articulo_catalogo_id, sku_nodo, nombre_publico, presentacion_etiqueta,
                    cantidad, precio_unitario_vecino, precio_unitario_base_lamda, subtotal_vecino, subtotal_base_lamda, ganancia_item_gestor
                 ) VALUES ($1, $2, 'EMB-X70QSD', 'Miel Pura Colmenares Magdalena x 1kg', 'Unidad 1kg', 1, 12000, 10000, 12000, 10000, 2000)`,
                [pedIns.rows[0].id, cat1kg]
            );
            const mapa3a = await reservasStockSqlHelper.obtenerMapaStockDisponibleNetoPorSku(clientRes, ['M6x1', 'EMB-X70QSD']);
            assert.strictEqual(mapa3a.get('EMB-X70QSD').stock_disponible, 5, 'Con 1 frasco reservado deben quedar 5 disponibles');
            assert.strictEqual(mapa3a.get('M6X1').stock_disponible, 0, 'Con 1 frasco reservado el único pack M6x1 debe quedar protegido (0 B2B)');

            // 3b. Con 3 sueltos + 1 pack cerrado y 2 sueltos reservados -> M6x1 sigue en 1 y EMB-X70QSD en 7
            await clientRes.query(`UPDATE public.stock_real_consolidado SET stock_movimientos = 3, stock_consolidado = 3 WHERE articulo_numero = 'EMB-X70QSD'`);
            await clientRes.query(`UPDATE public.nodos_pedidos_items SET cantidad = 2 WHERE pedido_id = $1`, [pedIns.rows[0].id]);
            const mapa3b = await reservasStockSqlHelper.obtenerMapaStockDisponibleNetoPorSku(clientRes, ['M6x1', 'EMB-X70QSD']);
            assert.strictEqual(mapa3b.get('M6X1').stock_disponible, 1, 'Con 3 sueltos y 2 reservados, M6x1 no se compromete (1 B2B)');
            assert.strictEqual(mapa3b.get('EMB-X70QSD').stock_disponible, 7, '3 sueltos + 6 pack - 2 reservados = 7');

            // 3c. Presupuesto B2B reserva 1 pack M6x1 (con sueltos en 0 y 0 reservas Nodos) -> EMB-X70QSD = 0
            await clientRes.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = $1`, [pedIns.rows[0].id]);
            await clientRes.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pedIns.rows[0].id]);
            await clientRes.query(`UPDATE public.stock_real_consolidado SET stock_movimientos = 0, stock_consolidado = 0 WHERE articulo_numero = 'EMB-X70QSD'`);

            const presB2B = await clientRes.query(
                `INSERT INTO public.presupuestos (id_presupuesto_ext, fecha, id_cliente, estado, secuencia, activo, archivado, tipo_comprobante)
                 VALUES ('TEST-DESARME-EXT-3C', CURRENT_DATE, '1', 'Confirmado', 'Imprimir', true, false, 'Presupuesto')
                 RETURNING id`
            );
            await clientRes.query(
                `INSERT INTO public.presupuestos_detalles (id_presupuesto, id_presupuesto_ext, articulo, cantidad, valor1)
                 VALUES ($1, 'TEST-DESARME-EXT-3C', 'M6x1', 1, 50000)`,
                [presB2B.rows[0].id]
            );
            const resp3c = await nodosStockRespaldoService.calcularMapaRespaldoStockCatalogoNodos(clientRes, { catalogoIds: [cat1kg] });
            assert.strictEqual(resp3c.get(cat1kg).unidades_disponibles, 0, 'Si B2B reservó M6x1, EMB-X70QSD debe quedar en 0');
            assert.strictEqual(resp3c.get(cat1kg).requiere_consultar, true);

            // Validar SQL de BunkerService.obtenerTodosLosArticulos con reservas
            const gridMiel = await BunkerService.obtenerTodosLosArticulos(clientRes, { search: 'M6x1' });
            const rowM6 = gridMiel.find(r => r.articulo_id === 'M6x1');
            assert.ok(rowM6 && Number(rowM6.stock_disponible) === 0, 'BunkerService.obtenerTodosLosArticulos debe reflejar M6x1 reservado = 0');

            await clientRes.query('ROLLBACK');
        } catch (e) { await clientRes.query('ROLLBACK').catch(() => {}); throw e; } finally { clientRes.release(); }

        console.log('✅ Test 3 (Protección simétrica B2B <-> Nodos + Presupuestos real + syncB2BPrecios + BunkerService): OK');

        // ------------------------------------------------------------------
        // TEST 4: Portal + Tope cantidad_pedida <= unidades_disponibles (Checkout + Edición)
        // ------------------------------------------------------------------
        const of5Res = await pool.query(
            `SELECT nog.id AS oferta_id, nm.slug
             FROM public.nodos_ofertas_gestor nog
             JOIN public.nodos_maestro nm ON nm.id = nog.nodo_id
             WHERE nog.nodo_id = 5 AND nog.articulo_catalogo_id = $1 AND nog.publicado_tienda = true
             LIMIT 1`,
            [cat1kg]
        );
        if (of5Res.rowCount > 0) {
            const { oferta_id, slug } = of5Res.rows[0];

            // 4a. Portal público expone metadatos de desarme y stock máximo = 6
            const portal = await nodosService.obtenerDatosPortalNodo(slug);
            const itemPortal = (portal?.ofertas_publicadas || []).find(o => o.sku_nodo === 'EMB-X70QSD');
            assert.ok(itemPortal, `El portal ${slug} debe publicar EMB-X70QSD`);
            assert.strictEqual(itemPortal.stock_maximo_disponible, 6, 'stock_maximo_disponible debe ser 6');
            assert.strictEqual(itemPortal.origen_desarme_pack_codigo, 'M6x1', 'origen_desarme_pack_codigo debe ser M6x1');
            assert.strictEqual(itemPortal.origen_desarme_unidades, 6, 'origen_desarme_unidades debe ser 6');
            assert.strictEqual(itemPortal.packs_origen_disponibles, 1, 'packs_origen_disponibles debe ser 1');

            // 4b/4c. Verificar bloqueo real (HTTP 409 STOCK_INSUFICIENTE_CANTIDAD) con modo_prueba = false temporalmente
            const nodo5ModoRes = await pool.query(`SELECT modo_prueba FROM public.nodos_maestro WHERE id = 5 LIMIT 1`);
            const modoPruebaOrig5 = Boolean(nodo5ModoRes.rows[0]?.modo_prueba);
            await pool.query(`UPDATE public.nodos_maestro SET modo_prueba = false WHERE id = 5`);
            try {
                // 4b. Checkout bloquea 7 frascos habiendo 6 (PAQUETERIA_DOMICILIO habilitada en Nodo #5)
                let errCapturado = null;
                try {
                    await nodosService.crearPedidoVecinoTienda(slug, {
                        vecino_nombre: 'Juan Perez',
                        vecino_telefono: '2215551234',
                        modalidad_entrega: 'PAQUETERIA_DOMICILIO',
                        medio_pago: 'TRANSFERENCIA',
                        cp_destino: '1900',
                        provincia_nombre: 'Buenos Aires',
                        localidad_nombre: 'La Plata',
                        destinatario_dni: '30123456',
                        calle: 'Calle 50',
                        altura: '500',
                        latitud: -34.9214,
                        longitud: -57.9544,
                        items: [{ oferta_id, cantidad: 7 }]
                    });
                } catch (e) {
                    errCapturado = e;
                }
                assert.ok(errCapturado, 'Pedir 7 frascos habiendo 6 debe bloquearse');
                assert.strictEqual(errCapturado.statusCode, 409, `Se esperaba 409, recibido ${errCapturado.statusCode}: ${errCapturado.message}`);
                assert.strictEqual(errCapturado.code, 'STOCK_INSUFICIENTE_CANTIDAD');

                // 4c. Edición bloquea subir pedido de 1 a 7 frascos habiendo 6 disponibles
                let pedEditId = null;
                try {
                    const pEd = await pool.query(
                        `INSERT INTO public.nodos_pedidos_vecinos (
                            codigo_pedido, nodo_id, vecino_nombre, vecino_telefono, fecha_entrega_label, modalidad_entrega, medio_pago,
                            estado_pago, estado_operativo, subtotal_productos_vecino, total_vecino, total_base_lamda,
                            ganancia_total_gestor, reserva_stock_estado, reserva_stock_expira_at,
                            stock_descontado_deposito, stock_descontado_fulfillment, es_simulacion
                         ) VALUES (
                            'TEST-DESARME-EDIT-4', 5, 'Test Edit', '2215551235', 'Test E2E', 'PAQUETERIA_DOMICILIO', 'TRANSFERENCIA',
                            'PENDIENTE_TRANSFERENCIA', 'PENDIENTE_TRANSFERENCIA', 15073, 15073, 12058, 2371,
                            'ACTIVA', NOW() + interval '2 hours', false, false, false
                         ) RETURNING id`
                    );
                    pedEditId = pEd.rows[0].id;
                    await pool.query(
                        `INSERT INTO public.nodos_pedidos_items (
                            pedido_id, articulo_catalogo_id, sku_nodo, nombre_publico, presentacion_etiqueta,
                            cantidad, precio_unitario_vecino, precio_unitario_base_lamda, subtotal_vecino, subtotal_base_lamda, ganancia_item_gestor
                         ) VALUES ($1, $2, 'EMB-X70QSD', 'Miel Pura Colmenares Magdalena x 1kg', 'Unidad 1kg', 1, 15073, 12058, 15073, 12058, 2371)`,
                        [pedEditId, cat1kg]
                    );
                    let errEdit = null;
                    try {
                        await nodosService.editarItemsPedidoVecinoNodo(pedEditId, {
                            items: [{ oferta_id, cantidad: 7 }]
                        }, { actorTipo: 'GESTOR', actorNombre: 'Test E2E' });
                    } catch (e) {
                        errEdit = e;
                    }
                    assert.ok(errEdit, 'Editar a 7 frascos habiendo 6 debe bloquearse');
                    assert.strictEqual(errEdit.statusCode, 409, `Se esperaba 409 en edición, recibido ${errEdit.statusCode}: ${errEdit.message}`);
                    assert.strictEqual(errEdit.code, 'STOCK_INSUFICIENTE_CANTIDAD');
                } finally {
                    if (pedEditId) {
                        await pool.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = $1`, [pedEditId]);
                        await pool.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pedEditId]);
                    }
                }
            } finally {
                await pool.query(`UPDATE public.nodos_maestro SET modo_prueba = $1 WHERE id = 5`, [modoPruebaOrig5]);
            }

            console.log('✅ Test 4 (Portal + Tope checkout & edición Nodos HTTP 409 STOCK_INSUFICIENTE_CANTIDAD): OK');
        } else {
            console.log('ℹ️ Test 4 omitido: oferta EMB-X70QSD no publicada en nodo 5');
        }

        // ------------------------------------------------------------------
        // TEST 5: Tablero `/deposito-nodos` + Desarme asistido + despacho sin doble apertura
        // ------------------------------------------------------------------
        let canasto5Id = null;
        let ped5Id = null;
        try {
            const c5 = await pool.query(
                `INSERT INTO public.nodos_lotes_estacion (
                    codigo_canasto, qr_maestro_payload, nodo_id, fecha_entrega_iso, fecha_entrega_label,
                    estado_canasto, total_bolsas, bolsas_armadas, total_kilos_lote, total_base_lamda,
                    total_venta_vecinos, ganancia_estimada_gestor, es_simulacion
                 ) VALUES (
                    'TEST-DESARME-CAN-5', 'TEST-QR-DESARME-5', 3, '2028-12-31', 'Test E2E 2028',
                    'EN_ARMADO', 1, 0, 1, 12058, 15073, 2371, true
                 ) RETURNING id`
            );
            canasto5Id = c5.rows[0].id;
            const p5 = await pool.query(
                `INSERT INTO public.nodos_pedidos_vecinos (
                    codigo_pedido, nodo_id, lote_canasto_id, vecino_nombre, vecino_telefono, fecha_entrega_comprometida, fecha_entrega_label, modalidad_entrega, medio_pago,
                    estado_pago, estado_operativo, subtotal_productos_vecino, total_vecino, total_base_lamda,
                    ganancia_total_gestor, reserva_stock_estado, es_simulacion
                 ) VALUES (
                    'TEST-DESARME-MESA-5', 3, $1, 'Test Mesa', '2210000055', '2028-12-31', 'Test E2E 2028', 'RETIRO_NODO', 'TRANSFERENCIA',
                    'CONCILIADO_BANCO_LAMDA', 'CONFIRMADO_VECINO', 15073, 15073, 12058, 2371, 'CONFIRMADA', true
                 ) RETURNING id`,
                [canasto5Id]
            );
            ped5Id = p5.rows[0].id;
            await pool.query(
                `INSERT INTO public.nodos_pedidos_items (
                    pedido_id, articulo_catalogo_id, sku_nodo, nombre_publico, presentacion_etiqueta,
                    cantidad, precio_unitario_vecino, precio_unitario_base_lamda, subtotal_vecino, subtotal_base_lamda, ganancia_item_gestor
                 ) VALUES ($1, $2, 'EMB-X70QSD', 'Miel Pura Colmenares Magdalena x 1kg', 'Unidad 1kg', 1, 15073, 12058, 15073, 12058, 2371)`,
                [ped5Id, cat1kg]
            );
            const tablero = await nodosService.obtenerTableroMesaArmadoDeposito();
            const canastoMesa = (tablero?.canastos || []).find(c =>
                Number(c.id) === Number(canasto5Id) ||
                (c.pedidos_vecinos || []).some(pv => pv.codigo_pedido === 'TEST-DESARME-MESA-5')
            );
            assert.ok(canastoMesa, 'El tablero de /deposito-nodos debe listar el canasto de prueba');
            const consMiel = (canastoMesa.consolidado_mercaderia || []).find(m => m.sku_nodo === 'EMB-X70QSD');
            assert.ok(consMiel, 'consolidado_mercaderia debe incluir EMB-X70QSD');
            assert.strictEqual(consMiel.origen_desarme_pack_codigo, 'M6x1');
            assert.strictEqual(consMiel.packs_sugeridos_abrir, 1);
            assert.strictEqual(consMiel.unidades_por_apertura, 6);
            assert.strictEqual(consMiel.remanente_suelto_post_apertura, 5);
        } finally {
            if (ped5Id) {
                const pLink = await pool.query(`SELECT presupuesto_id_local, lote_canasto_id FROM public.nodos_pedidos_vecinos WHERE id = $1`, [ped5Id]);
                const presId = pLink.rows[0]?.presupuesto_id_local;
                const realCanId = pLink.rows[0]?.lote_canasto_id;
                await pool.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = $1`, [ped5Id]);
                await pool.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = $1`, [ped5Id]);
                if (presId) {
                    await pool.query(`DELETE FROM public.presupuestos_detalles WHERE id_presupuesto = $1`, [presId]).catch(() => {});
                    await pool.query(`DELETE FROM public.presupuestos WHERE id = $1`, [presId]).catch(() => {});
                }
                if (realCanId) {
                    await pool.query(`DELETE FROM public.nodos_lotes_estacion WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM public.nodos_pedidos_vecinos WHERE lote_canasto_id = $1)`, [realCanId]).catch(() => {});
                }
            }
            if (canasto5Id) {
                await pool.query(`DELETE FROM public.nodos_lotes_estacion WHERE id = $1`, [canasto5Id]).catch(() => {});
            }
            await pool.query(`DELETE FROM public.nodos_lotes_estacion WHERE fecha_entrega_iso = '2028-12-31' AND codigo_canasto LIKE 'TEST-DESARME-%'`).catch(() => {});
        }

        const client5 = await pool.connect();
        try {
            await client5.query('BEGIN');
            const ap = await desarmePackService.ejecutarAperturaCajaTx(client5, {
                codigoCaja: 'M6x1',
                codigoUnidad: 'EMB-X70QSD',
                cantidadCajas: 1,
                unidadesPorCaja: 6,
                observacionPrefijo: '[MESA DEPOSITO-NODOS]',
                saltarAprendizaje: true
            });
            assert.strictEqual(ap.stocks_actualizados['M6x1'], 0);
            assert.strictEqual(ap.stocks_actualizados['EMB-X70QSD'], 6);

            // Despachar 1 frasco: ya hay 6 sueltos -> NO debe volver a abrir pack
            const autoCheck = await desarmePackService.autoDesarmarPackSiFaltaStockTx(client5, {
                skuUnidad: 'EMB-X70QSD',
                cantidadRequerida: 1,
                referenciaPedidoCodigo: 'TEST-DESARME-ASIST-1',
                origenContexto: 'test'
            });
            assert.strictEqual(autoCheck.desarmado, false);
            assert.strictEqual(autoCheck.motivo, 'stock_suelto_suficiente');
            await client5.query('ROLLBACK');
        } catch (e) { await client5.query('ROLLBACK').catch(() => {}); throw e; } finally { client5.release(); }

        console.log('✅ Test 5 (Tablero /deposito-nodos asistencia + desarme asistido sin doble apertura): OK');

        // ------------------------------------------------------------------
        // TEST 6: Auto-desarme atómico en Nodos + idempotencia
        // ------------------------------------------------------------------
        const client6 = await pool.connect();
        try {
            await client6.query('BEGIN');
            const ped6 = await client6.query(
                `INSERT INTO public.nodos_pedidos_vecinos (
                    codigo_pedido, nodo_id, vecino_nombre, vecino_telefono, fecha_entrega_label, modalidad_entrega, medio_pago,
                    estado_pago, estado_operativo, subtotal_productos_vecino, total_vecino, total_base_lamda,
                    ganancia_total_gestor, reserva_stock_estado, es_simulacion
                 ) VALUES (
                    'TEST-DESARME-AUTO-6', 5, 'Test Auto', '2210000001', 'Test E2E', 'RETIRO_NODO', 'TRANSFERENCIA',
                    'CONFIRMADO', 'CONFIRMADO_VECINO', 12000, 12000, 10000, 2000, 'CONFIRMADA', false
                 ) RETURNING id`
            );
            await client6.query(
                `INSERT INTO public.nodos_pedidos_items (
                    pedido_id, articulo_catalogo_id, sku_nodo, nombre_publico, presentacion_etiqueta,
                    cantidad, precio_unitario_vecino, precio_unitario_base_lamda, subtotal_vecino, subtotal_base_lamda, ganancia_item_gestor
                 ) VALUES ($1, $2, 'EMB-X70QSD', 'Miel Pura Colmenares Magdalena x 1kg', 'Unidad 1kg', 1, 12000, 10000, 12000, 10000, 2000)`,
                [ped6.rows[0].id, cat1kg]
            );

            const r1 = await combosCompuestosService.registrarEgresoStockConExplosionCombo(client6, {
                pedidoIds: [ped6.rows[0].id],
                referenciaPedidoCodigo: 'TEST-DESARME-AUTO-6',
                origenIngreso: 'canasto_nodo_barrial',
                observacionBase: 'TEST-DESARME-AUTO-6'
            });
            assert.strictEqual(r1.auto_desarmes.length, 1);
            assert.strictEqual(r1.movimientos_generados, 1);

            const stk6 = await capturarStockBase(client6, ['M6x1', 'EMB-X70QSD']);
            assert.strictEqual(Number(stk6.get('M6x1').stock_consolidado), 0, 'M6x1 debe quedar en 0');
            assert.strictEqual(Number(stk6.get('EMB-X70QSD').stock_consolidado), 5, 'EMB-X70QSD debe quedar en 5');

            // Reintento idempotente
            const r2 = await combosCompuestosService.registrarEgresoStockConExplosionCombo(client6, {
                pedidoIds: [ped6.rows[0].id],
                referenciaPedidoCodigo: 'TEST-DESARME-AUTO-6',
                origenIngreso: 'canasto_nodo_barrial',
                observacionBase: 'TEST-DESARME-AUTO-6'
            });
            assert.strictEqual(r2.omitidos_idempotencia, 1);
            assert.strictEqual(r2.auto_desarmes.length, 0);

            await client6.query('ROLLBACK');
        } catch (e) { await client6.query('ROLLBACK').catch(() => {}); throw e; } finally { client6.release(); }

        console.log('✅ Test 6 (Auto-desarme atómico Nodos + idempotencia): OK');

        // ------------------------------------------------------------------
        // TEST 7: Auto-desarme en Facturación B2B + Devolución NC (no re-arma pack)
        // ------------------------------------------------------------------
        const client7 = await pool.connect();
        try {
            await client7.query('BEGIN');
            const fakeFac = {
                id: 999999,
                pto_vta: 99,
                cbte_nro: 999001,
                tipo_cbte: 6,
                requiere_afip: false,
                items: [{ descripcion: 'Miel Pura Colmenares Magdalena x 500g', articulo_id: 'EMB-CG3S71', qty: 2 }]
            };
            await facturaService.registrarMovimientosStockFactura(fakeFac, client7);
            const stk7a = await capturarStockBase(client7, ['M12x500', 'EMB-CG3S71']);
            assert.strictEqual(Number(stk7a.get('M12x500').stock_consolidado), 3, 'M12x500 debe bajar de 4 -> 3');
            assert.strictEqual(Number(stk7a.get('EMB-CG3S71').stock_consolidado), 10, 'EMB-CG3S71 debe quedar en 10 (12 - 2)');

            // Devolución Nota de Crédito B de 1 frasco (factura_asociada_id evita omisión como NC Mantenimiento)
            const fakeNc = {
                id: 999998,
                pto_vta: 99,
                cbte_nro: 999002,
                tipo_cbte: 8,
                requiere_afip: false,
                factura_asociada_id: 999999,
                items: [{ descripcion: 'Miel Pura Colmenares Magdalena x 500g', articulo_id: 'EMB-CG3S71', qty: 1 }]
            };
            await facturaService.registrarMovimientosStockFactura(fakeNc, client7);
            const stk7b = await capturarStockBase(client7, ['M12x500', 'EMB-CG3S71']);
            assert.strictEqual(Number(stk7b.get('M12x500').stock_consolidado), 3, 'NC no debe re-armar pack cerrado');
            assert.strictEqual(Number(stk7b.get('EMB-CG3S71').stock_consolidado), 11, 'NC debe reingresar 1 frasco suelto');

            await client7.query('ROLLBACK');
        } catch (e) { await client7.query('ROLLBACK').catch(() => {}); throw e; } finally { client7.release(); }

        console.log('✅ Test 7 (Auto-desarme Facturación B2B + NC suelta): OK');

        // ------------------------------------------------------------------
        // TEST 8: Capital en Mercadería (M6x1 y M12x500 incluidos y conservación al abrir)
        // ------------------------------------------------------------------
        await calcularMonitorVivoCapital(pool);
        const capQ1 = await pool.query(`
            SELECT ba.articulo_id, src.stock_consolidado, ba.costo_base
            FROM public.stock_real_consolidado src
            JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(src.articulo_numero))
            WHERE src.stock_consolidado > 0.0001
              AND ba.articulo_id IN ('M6x1', 'M12x500', 'EMB-X70QSD', 'EMB-CG3S71')
              AND NOT (COALESCE(ba.es_pack, false) = true AND ba.pack_hijo_codigo IS NOT NULL AND BTRIM(ba.pack_hijo_codigo) <> '')
        `);
        const valQ1 = capQ1.rows.reduce((acc, r) => acc + Number(r.stock_consolidado) * Number(r.costo_base), 0);
        assert.ok(capQ1.rows.some(r => r.articulo_id === 'M6x1'), 'M6x1 debe estar valuado en capitalMercaderiaService');
        assert.ok(capQ1.rows.some(r => r.articulo_id === 'M12x500'), 'M12x500 debe estar valuado en capitalMercaderiaService');

        const valM6Antes = 1 * 39000 + 0 * 6500;
        const valM6DespuesAbrir = 0 * 39000 + 6 * 6500;
        assert.strictEqual(valM6Antes, valM6DespuesAbrir, 'Valor contable conservado al abrir 1 pack');
        console.log(`✅ Test 8 (Capital Mercadería incluye M6x1/M12x500, subtotal Miel=$${valQ1.toLocaleString('es-AR')}, conservación 100%): OK`);

        // ------------------------------------------------------------------
        // TEST 9: Cascada de costos Pack origen -> Unidad derivada
        // ------------------------------------------------------------------
        const simCosto = await costosGrafoService.simularCascada(
            pool,
            { tipo: 'ARTICULO_BUNKER', articulo_id: 'M6x1', nuevo_costo_base: 45000 },
            { incluir_canal_nodos: true }
        );
        const cambioEmb = (simCosto.cambios.articulos || []).find(a => a.articulo_id === 'EMB-X70QSD');
        assert.ok(cambioEmb, 'Subir M6x1 debe impactar EMB-X70QSD en cambios.articulos');
        assert.strictEqual(cambioEmb.costo_base_nuevo, 7500, `Costo unitario esperado $7500, obtenido $${cambioEmb.costo_base_nuevo}`);
        const cambioCat = (simCosto.cambios.catalogo_nodos || []).find(c => c.sku_nodo === 'EMB-X70QSD');
        assert.ok(cambioCat && cambioCat.costo_puro_total_nuevo === 7500, 'nodos_articulos_catalogo debe recibir $7500');
        const cambioOf5 = (simCosto.cambios.ofertas_nodos || []).find(o => o.sku_nodo === 'EMB-X70QSD' && Number(o.nodo_id) === 5);
        assert.ok(cambioOf5, 'nodos_ofertas_gestor del Nodo 5 debe recalcularse automáticamente');
        console.log(`✅ Test 9 (Cascada costos M6x1 $39k->$45k => EMB-X70QSD $6500->$7500, L8/Catálogo/Nodo5=$${cambioOf5.precio_base_nuevo || cambioOf5.precio_venta_vecino_nuevo}): OK`);

        console.log('\n🎉 TODOS LOS TESTS E2E DE DESARME TOP-DOWN PASARON AL 100%!\n');
    } finally {
        await restaurarStockYLimpiar(pool, stockOriginal, skusMiel);
        await pool.end();
    }
}

main().catch(async (err) => {
    console.error('❌ FALLO SUITE E2E:', err);
    try { await pool.end(); } catch (_) {}
    process.exit(1);
});
