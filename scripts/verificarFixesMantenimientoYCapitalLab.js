#!/usr/bin/env node
'use strict';

/**
 * Verificación Integral en Laboratorio (`etiquetas_pruebas`) de los Fixes:
 *  1. Detección bidireccional de NCs emitidas desde Presupuestos/Facturación en Gestor de Mantenimiento.
 *  2. Bloqueo de emisión duplicada de NC en Mantenimiento y Guardia anti-doble-stock en liberarStock.
 *  3. Descarte descontando stock_mantenimiento y exclusión de descartes en Cuarentena del Monitor.
 *  4. Bolsillo 5 ("Separado / En Camioneta / En Tránsito") descontando de LDN 1/2+ con 0% doble conteo.
 *  5. Alertas de Salud Contable en lenguaje humano claro + enlaces directos.
 *  6. Invariancia absoluta de Regla N° 0 (bunker_lista_articulos).
 */

process.env.LAMDA_MODO_LABORATORIO = 'true';
process.env.DB_HOST = process.env.DB_HOST || 'localhost';
process.env.DB_PORT = process.env.DB_PORT || '5432';
process.env.DB_USER = process.env.DB_USER || 'postgres';
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'taKionga';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { execSync } = require('child_process');

const { getSharedPool } = require('../src/shared/pgPoolFactory');
const mantenimientoCtrl = require('../src/produccion/controllers/mantenimiento');
const capitalService = require('../src/facturacion/services/capitalMercaderiaService');
const { clasificarArticuloLdn, cargarIndiceClasificacionLdn } = require('../src/shared/clasificadorLdnService');

const ROOT_DIR = path.join(__dirname, '..');

function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
}

function round4(n) {
    return Math.round((Number(n) || 0) * 10000) / 10000;
}

function invokeHandler(fn, { body = {}, query = {}, params = {}, user = { username: 'TEST_LAB' } } = {}) {
    return new Promise((resolve, reject) => {
        let statusCode = 200;
        const req = { body, query, params, user };
        const res = {
            status(code) {
                statusCode = code;
                return this;
            },
            json(payload) {
                resolve({ status: statusCode, body: payload });
            },
            send(payload) {
                resolve({ status: statusCode, body: payload });
            }
        };
        Promise.resolve(fn(req, res)).catch(reject);
    });
}

async function main() {
    console.log('========================================================================');
    console.log('🧪 VERIFICACIÓN INTEGRAL MANTENIMIENTO + CAPITAL (etiquetas_pruebas)');
    console.log('========================================================================');

    // 1. Sintaxis y chequeos estáticos
    const filesToCheck = [
        'src/produccion/controllers/mantenimiento.js',
        'src/facturacion/services/capitalMercaderiaService.js',
        'src/facturacion/pages/capital-mercaderia.js',
        'scripts/sanearMantenimientoYDescartesStock.js',
        'scripts/verificarFixesMantenimientoYCapitalLab.js'
    ];
    for (const rel of filesToCheck) {
        execSync(`node -c "${path.join(ROOT_DIR, rel)}"`, { stdio: 'pipe', windowsHide: true });
    }

    const mantHtml = fs.readFileSync(path.join(ROOT_DIR, 'src/produccion/pages/gestion-mantenimiento.html'), 'utf8');
    const capHtml = fs.readFileSync(path.join(ROOT_DIR, 'src/facturacion/pages/capital-mercaderia.html'), 'utf8');
    const capJs = fs.readFileSync(path.join(ROOT_DIR, 'src/facturacion/pages/capital-mercaderia.js'), 'utf8');

    assert(mantHtml.includes('FACTURACION_EXTERNA') && mantHtml.includes('Enviar a Artículos Búnker'), 'Faltan mejoras UI en gestion-mantenimiento.html');
    assert(capHtml.includes('Separado / En Camioneta / En Tránsito'), 'Falta etiqueta Bolsillo 5 en capital-mercaderia.html');
    assert(capHtml.includes('capital-mercaderia.js?v=20261204_v2'), 'Falta cache-buster v=20261204_v2 en capital-mercaderia.html');
    assert(capHtml.includes('link-gestor-mantenimiento'), 'Falta enlace directo a Gestor de Mantenimiento');
    assert(capJs.includes('avisos_numerados') && capJs.includes('resolveAppUrl'), 'Falta lista numerada cotidiana de Salud Contable en capital-mercaderia.js');
    assert(!capJs.includes('Desfasaje >25%') && !capJs.includes('costo_base vs receta'), 'No debe haber jerga técnica en capital-mercaderia.js');
    assert(!/wa\.me\/|api\.whatsapp\.com|mailto:/i.test(capHtml + '\n' + capJs), 'No se permiten enlaces wa.me/mailto: en Monitor de Capital');
    console.log('✅ 1. Sintaxis JS y reglas estáticas de vistas (incl. cache-buster v2 y 0 jerga) OK.');

    const pool = getSharedPool({ database: 'etiquetas_pruebas' });

    const r0Antes = (await pool.query(`
        SELECT COUNT(*)::int AS filas,
               COALESCE(SUM(COALESCE(precio_final, 0)), 0)::numeric(18,4) AS suma_precio_final
        FROM public.bunker_lista_articulos
    `)).rows[0];

    const cleanup = {
        presupuestoIds: [],
        facturaIds: [],
        movIds: [],
        svmIds: [],
        stockSnapshots: new Map()
    };

    async function snapshotStock(sku) {
        if (cleanup.stockSnapshots.has(sku)) return;
        const r = await pool.query(
            `SELECT articulo_numero, stock_consolidado, stock_mantenimiento, stock_ajustes, stock_movimientos, ultima_actualizacion
             FROM public.stock_real_consolidado
             WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))
             LIMIT 1`,
            [sku]
        );
        cleanup.stockSnapshots.set(sku, r.rows[0] || null);
    }

    try {
        // Buscar 1 artículo Búnker LDN1 con costo > 0 y stock_consolidado >= 3 en etiquetas_pruebas
        const indiceLdn = await cargarIndiceClasificacionLdn(pool);
        const candRes = await pool.query(`
            SELECT ba.articulo_id, ba.descripcion_generada, ba.costo_base, ba.porcentaje_iva, ba.kilos_unidad,
                   src.stock_consolidado, src.stock_mantenimiento
            FROM public.bunker_articulos ba
            JOIN public.articulos a ON UPPER(BTRIM(a.numero)) = UPPER(BTRIM(ba.articulo_id))
            JOIN public.stock_real_consolidado src ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
            WHERE src.stock_consolidado >= 3
              AND COALESCE(ba.costo_base, 0) > 100
              AND NOT (COALESCE(ba.es_pack, false) = true AND ba.pack_hijo_codigo IS NOT NULL AND BTRIM(ba.pack_hijo_codigo) <> '')
            ORDER BY src.stock_consolidado DESC
            LIMIT 25
        `);
        const artLdn1 = candRes.rows.find((r) => Number(clasificarArticuloLdn(indiceLdn, r.articulo_id)?.ldn) === 1) || candRes.rows[0];
        assert(artLdn1, 'No se encontró artículo Búnker con stock >= 3 en etiquetas_pruebas');
        const sku = artLdn1.articulo_id;

        const cliRow = (await pool.query(`SELECT cliente_id FROM public.clientes WHERE cliente_id > 0 ORDER BY cliente_id ASC LIMIT 1`)).rows[0];
        assert(cliRow, 'No hay clientes en etiquetas_pruebas');
        const clienteId = cliRow.cliente_id;

        const opRow = (await pool.query(`SELECT id FROM public.usuarios ORDER BY id ASC LIMIT 1`)).rows[0];
        const responsableId = opRow ? String(opRow.id) : 'SISTEMA';

        await snapshotStock(sku);
        const stockInicial = Number(cleanup.stockSnapshots.get(sku).stock_consolidado || 0);
        const mantInicial = Number(cleanup.stockSnapshots.get(sku).stock_mantenimiento || 0);

        // Next presupuesto id artificial alto en rango de prueba para no chocar secuencia
        const nextPresIdRes = await pool.query(`SELECT COALESCE(MAX(id), 9000000) + 100 AS next_id FROM public.presupuestos`);
        const pidNcExt = Math.max(9500001, Number(nextPresIdRes.rows[0].next_id));
        const pidNcDup = pidNcExt + 1;
        const pidPedidoListo = pidNcExt + 2;

        // ------------------------------------------------------------------
        // PRUEBA A: NC emitida desde Facturación desbloquea Gestor de Mantenimiento
        // ------------------------------------------------------------------
        await pool.query(
            `INSERT INTO public.presupuestos (id, id_presupuesto_ext, id_cliente, fecha, tipo_comprobante, estado, secuencia, estado_logistico, activo)
             VALUES ($1, $2, $3, CURRENT_DATE, 'Orden de Retiro', 'Conciliado', 'Imprimir', 'INGRESADO_LOCAL', true)`,
            [pidNcExt, `TEST-NC-${pidNcExt}`, clienteId]
        );
        cleanup.presupuestoIds.push(pidNcExt);

        const facNcRes = await pool.query(
            `INSERT INTO public.factura_facturas
             (cliente_id, presupuesto_id, concepto, tipo_cbte, pto_vta, cbte_nro, fecha_emision, estado, cae, imp_total, imp_neto, imp_iva, stock_descontado, doc_tipo, doc_nro)
             VALUES ($1, $2, 1, 8, 99, 990001, CURRENT_DATE, 'APROBADA', '79999000000123', 1210, 1000, 210, true, 96, '12345678')
             RETURNING id`,
            [clienteId, pidNcExt]
        );
        const facId1 = Number(facNcRes.rows[0].id);
        cleanup.facturaIds.push(facId1);

        await pool.query(
            `UPDATE public.presupuestos SET factura_id = $1 WHERE id = $2`,
            [facId1, pidNcExt]
        );
        await pool.query(
            `INSERT INTO public.factura_factura_items (factura_id, descripcion, qty, p_unit, alic_iva_id, imp_neto, imp_iva, orden, articulo_id)
             VALUES ($1, $2, 1, 1000, 5, 1000, 210, 1, $3)`,
            [facId1, artLdn1.descripcion_generada || sku, sku]
        );

        await pool.query(
            `UPDATE public.stock_real_consolidado
             SET stock_mantenimiento = COALESCE(stock_mantenimiento, 0) + 1
             WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))`,
            [sku]
        );

        const movRes = await pool.query(
            `INSERT INTO public.mantenimiento_movimientos
             (articulo_numero, cantidad, id_presupuesto_origen, fecha_movimiento, usuario, tipo_movimiento, observaciones, estado)
             VALUES ($1, 1, $2, NOW(), 'Chofer Test', 'INGRESO', '__TEST_FIX_NC_EXTERNA__', 'PENDIENTE')
             RETURNING id`,
            [sku, pidNcExt]
        );
        const movId1 = Number(movRes.rows[0].id);
        cleanup.movIds.push(movId1);

        const t0ConFilas = Date.now();
        const stockMantListRes = await invokeHandler(mantenimientoCtrl.getStockMantenimiento);
        const msConFilas = Date.now() - t0ConFilas;
        assert.strictEqual(stockMantListRes.status, 200);
        assert(msConFilas < 100, `getStockMantenimiento con fila viva debe tardar < 100 ms (tardó ${msConFilas} ms)`);
        const rowMov1 = stockMantListRes.body.find((r) => Number(r.id) === movId1);
        assert(rowMov1, 'getStockMantenimiento debe devolver el movimiento de prueba');
        assert.strictEqual(rowMov1.estado, 'CONCILIADO', 'Debe marcar estado CONCILIADO al detectar NC externa aprobada');
        assert.strictEqual(rowMov1.estado_nc, 'COMPLETADO', 'estado_nc debe ser COMPLETADO');
        assert.strictEqual(rowMov1.nc_nro, '0099-00990001', `nc_nro esperado 0099-00990001, recibido: ${rowMov1.nc_nro}`);
        assert.strictEqual(rowMov1.nc_origen, 'FACTURACION_EXTERNA');
        assert.strictEqual(rowMov1.nc_ya_reintegro_stock, false);

        // Verificar que emitirNotaCreditoBorrador bloquea duplicar la NC
        const dupRes = await invokeHandler(mantenimientoCtrl.emitirNotaCreditoBorrador, {
            body: {
                cliente_id: clienteId,
                id_presupuesto_origen: pidNcExt,
                items: [{ articulo: sku, qty: 1, p_unit: 1000, id_movimiento: movId1 }]
            }
        });
        assert.strictEqual(dupRes.status, 500);
        assert(/ya posee una Nota de Crédito/i.test(dupRes.body?.error || ''), `Debía bloquear NC duplicada, error recibido: ${dupRes.body?.error}`);

        // Verificar liberarStock suma +1 a stock_consolidado y baja stock_mantenimiento
        const libRes = await invokeHandler(mantenimientoCtrl.liberarStock, {
            body: {
                movimiento_id: movId1,
                cliente_id: clienteId,
                articulo_origen: sku,
                articulo_destino: sku,
                cantidad: 1,
                responsable: responsableId,
                observaciones: 'Test liberar tras NC externa'
            }
        });
        assert.strictEqual(libRes.status, 200);
        assert.strictEqual(libRes.body.nc_ya_reintegro_stock, false);

        const postLibStock = (await pool.query(
            `SELECT stock_consolidado, stock_mantenimiento FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))`,
            [sku]
        )).rows[0];
        assert(Math.abs(Number(postLibStock.stock_consolidado) - (stockInicial + 1)) < 0.001, 'liberarStock debe sumar +1 al stock sano');
        assert(Math.abs(Number(postLibStock.stock_mantenimiento) - mantInicial) < 0.001, 'liberarStock debe bajar stock_mantenimiento');
        console.log(`✅ 2. Detección bidireccional NC externa + bloqueo duplicado + liberarStock OK (${sku}).`);

        // ------------------------------------------------------------------
        // PRUEBA B: Guardia anti-doble-stock cuando NC previa sí sumó stock_ventas_movimientos
        // ------------------------------------------------------------------
        await pool.query(
            `INSERT INTO public.presupuestos (id, id_presupuesto_ext, id_cliente, fecha, tipo_comprobante, estado, secuencia, estado_logistico, activo)
             VALUES ($1, $2, $3, CURRENT_DATE, 'Orden de Retiro', 'Conciliado', 'Imprimir', 'INGRESADO_LOCAL', true)`,
            [pidNcDup, `TEST-DUP-${pidNcDup}`, clienteId]
        );
        cleanup.presupuestoIds.push(pidNcDup);

        const facNc2Res = await pool.query(
            `INSERT INTO public.factura_facturas
             (cliente_id, presupuesto_id, concepto, tipo_cbte, pto_vta, cbte_nro, fecha_emision, estado, cae, imp_total, imp_neto, imp_iva, stock_descontado, doc_tipo, doc_nro)
             VALUES ($1, $2, 1, 8, 99, 990002, CURRENT_DATE, 'APROBADA', '79999000000124', 1210, 1000, 210, true, 96, '12345678')
             RETURNING id`,
            [clienteId, pidNcDup]
        );
        const facId2 = Number(facNc2Res.rows[0].id);
        cleanup.facturaIds.push(facId2);
        await pool.query(`UPDATE public.presupuestos SET factura_id = $1 WHERE id = $2`, [facId2, pidNcDup]);
        await pool.query(
            `INSERT INTO public.factura_factura_items (factura_id, descripcion, qty, p_unit, alic_iva_id, imp_neto, imp_iva, orden, articulo_id)
             VALUES ($1, $2, 1, 1000, 5, 1000, 210, 1, $3)`,
            [facId2, artLdn1.descripcion_generada || sku, sku]
        );

        const svmIns = await pool.query(
            `INSERT INTO public.stock_ventas_movimientos (articulo_numero, kilos, cantidad, tipo, fecha, origen_ingreso, observaciones)
             VALUES ($1, 0, 1, 'ingreso', NOW(), 'facturacion', 'Nota de Crédito B #99-990002')
             RETURNING id`,
            [sku]
        );
        cleanup.svmIds.push(Number(svmIns.rows[0].id));

        await pool.query(
            `UPDATE public.stock_real_consolidado SET stock_mantenimiento = COALESCE(stock_mantenimiento, 0) + 1 WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))`,
            [sku]
        );
        const movRes2 = await pool.query(
            `INSERT INTO public.mantenimiento_movimientos
             (articulo_numero, cantidad, id_presupuesto_origen, fecha_movimiento, usuario, tipo_movimiento, observaciones, estado)
             VALUES ($1, 1, $2, NOW(), 'Chofer Test', 'INGRESO', '__TEST_GUARDIA_DOBLE__', 'PENDIENTE')
             RETURNING id`,
            [sku, pidNcDup]
        );
        const movId2 = Number(movRes2.rows[0].id);
        cleanup.movIds.push(movId2);

        const listGuardia = (await invokeHandler(mantenimientoCtrl.getStockMantenimiento)).body;
        const rowMov2 = listGuardia.find((r) => Number(r.id) === movId2);
        assert(rowMov2 && rowMov2.nc_ya_reintegro_stock === true, 'Debe advertir nc_ya_reintegro_stock=true cuando facturación ya sumó');

        const stockAntesLib2 = Number((await pool.query(
            `SELECT stock_consolidado FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))`,
            [sku]
        )).rows[0].stock_consolidado);

        const lib2Res = await invokeHandler(mantenimientoCtrl.liberarStock, {
            body: {
                movimiento_id: movId2,
                cliente_id: clienteId,
                articulo_origen: sku,
                articulo_destino: sku,
                cantidad: 1,
                responsable: responsableId,
                observaciones: 'Test guardia doble stock'
            }
        });
        assert.strictEqual(lib2Res.status, 200);
        assert.strictEqual(lib2Res.body.nc_ya_reintegro_stock, true);

        const postLib2 = (await pool.query(
            `SELECT stock_consolidado, stock_mantenimiento FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))`,
            [sku]
        )).rows[0];
        assert(Math.abs(Number(postLib2.stock_consolidado) - stockAntesLib2) < 0.001, 'Guardia anti-doble-stock NO debe volver a sumar stock_consolidado');
        assert(Math.abs(Number(postLib2.stock_mantenimiento) - mantInicial) < 0.001, 'Debe limpiar stock_mantenimiento');
        console.log('✅ 3. Guardia anti-doble-stock en liberarStock verificada OK.');

        // ------------------------------------------------------------------
        // PRUEBA C: descartarStock descuenta stock_mantenimiento y Monitor = $0
        // ------------------------------------------------------------------
        const vivoAntesDesc = await capitalService.calcularMonitorVivoCapital(pool);
        await pool.query(
            `UPDATE public.stock_real_consolidado SET stock_mantenimiento = COALESCE(stock_mantenimiento, 0) + 1 WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))`,
            [sku]
        );
        const movDescOrig = await pool.query(
            `INSERT INTO public.mantenimiento_movimientos
             (articulo_numero, cantidad, fecha_movimiento, usuario, tipo_movimiento, observaciones, estado)
             VALUES ($1, 1, NOW(), 'Operario Test', 'INGRESO', '__TEST_DESCARTE_ORIGEN__', 'PENDIENTE')
             RETURNING id`,
            [sku]
        );
        const movDescId = Number(movDescOrig.rows[0].id);
        cleanup.movIds.push(movDescId);

        const vivoConPend = await capitalService.calcularMonitorVivoCapital(pool);
        assert(
            vivoConPend.mantenimiento.neto_sin_iva > vivoAntesDesc.mantenimiento.neto_sin_iva,
            'Ítem pendiente vivo debe sumarse temporalmente en Cuarentena'
        );

        const motRow = (await pool.query(`SELECT id FROM public.mantenimiento_motivos_descarte ORDER BY id ASC LIMIT 1`)).rows[0];
        const descRes = await invokeHandler(mantenimientoCtrl.descartarStock, {
            body: {
                movimiento_id: movDescId,
                articulo_numero: sku,
                cantidad: 1,
                motivo_descarte_id: motRow ? motRow.id : undefined,
                motivo_nuevo: motRow ? undefined : 'Rotura Test Automatizado',
                responsable: responsableId,
                observaciones: 'Test descarte patrimonio cero'
            }
        });
        assert.strictEqual(descRes.status, 200, `descartarStock falló: ${JSON.stringify(descRes.body)}`);
        if (descRes.body?.id_movimiento_descarte) cleanup.movIds.push(Number(descRes.body.id_movimiento_descarte));

        const postDescStock = (await pool.query(
            `SELECT stock_mantenimiento FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))`,
            [sku]
        )).rows[0];
        assert(Math.abs(Number(postDescStock.stock_mantenimiento) - mantInicial) < 0.001, 'descartarStock debe bajar stock_mantenimiento');

        const vivoTrasDesc = await capitalService.calcularMonitorVivoCapital(pool);
        assert(
            Math.abs(vivoTrasDesc.mantenimiento.neto_sin_iva - vivoAntesDesc.mantenimiento.neto_sin_iva) < 0.02,
            'Ítem descartado debe valer $0 en Cuarentena'
        );
        console.log('✅ 4. descartarStock + Cuarentena en $0 para descartes verificado OK.');

        // ------------------------------------------------------------------
        // PRUEBA D: Bolsillo 5 ("Pedido_Listo" sin facturar) con 0% doble conteo + Salud Humana
        // ------------------------------------------------------------------
        const vivoBase = await capitalService.calcularMonitorVivoCapital(pool);
        await pool.query(
            `INSERT INTO public.presupuestos (id, id_presupuesto_ext, id_cliente, fecha, tipo_comprobante, estado, secuencia, estado_logistico, activo, archivado)
             VALUES ($1, $2, $3, CURRENT_DATE, 'Factura', 'Presupuesto/Orden', 'Pedido_Listo', 'PENDIENTE_ASIGNAR', true, false)`,
            [pidPedidoListo, `TEST-PL-${pidPedidoListo}`, clienteId]
        );
        cleanup.presupuestoIds.push(pidPedidoListo);
        await pool.query(
            `INSERT INTO public.presupuestos_detalles (id_presupuesto, id_presupuesto_ext, articulo, cantidad, es_saldo_ingrediente)
             VALUES ($1, $2, $3, 1, false)`,
            [pidPedidoListo, `TEST-PL-${pidPedidoListo}`, sku]
        );

        const vivoPedidoListo = await capitalService.calcularMonitorVivoCapital(pool);
        const costoEsperado = round2(Number(artLdn1.costo_base || 0));

        assert.strictEqual(
            round2(vivoPedidoListo.totales.neto_sin_iva - vivoBase.totales.neto_sin_iva),
            0,
            'Total Sano Neto debe mantenerse 100% invariante (0% doble conteo al pasar Pedido_Listo a Bolsillo 5)'
        );
        assert.strictEqual(
            round2(vivoPedidoListo.totales.total_con_iva - vivoBase.totales.total_con_iva),
            0,
            'Total Sano c/IVA debe mantenerse 100% invariante'
        );
        assert(
            Math.abs(round2(vivoPedidoListo.bolsillos.EN_TRANSITO.neto_sin_iva - vivoBase.bolsillos.EN_TRANSITO.neto_sin_iva) - costoEsperado) <= 0.02,
            `Bolsillo 5 debe sumar +${costoEsperado} por Pedido_Listo`
        );
        assert(
            Math.abs(round2(vivoBase.bolsillos.LDN1_COMPRA_DIRECTA.neto_sin_iva - vivoPedidoListo.bolsillos.LDN1_COMPRA_DIRECTA.neto_sin_iva) - costoEsperado) <= 0.02,
            `Bolsillo 1 (Estantería Libre) debe restar exactamente -${costoEsperado}`
        );

        // Validar Salud Contable en lenguaje cotidiano (lista numerada 1..N, sin jerga técnica)
        const avisos = vivoPedidoListo.salud_contable.avisos_numerados || [];
        assert.strictEqual(avisos.length, vivoPedidoListo.salud_contable.total_alertas, 'avisos_numerados debe coincidir exacto con total_alertas');
        avisos.forEach((av, idx) => {
            assert.strictEqual(av.numero, idx + 1, 'Numeración correlativa 1..N inválida');
            assert(av.texto && av.texto.length > 15, 'Falta texto cotidiano en aviso');
            assert(!/costo_base|desfasaje|>25%|costo_receta/i.test(av.texto), `Texto de aviso contiene jerga técnica: ${av.texto}`);
            assert(av.url_accion && ['Ir a Ingredientes', 'Ir a Búnker'].includes(av.label_accion), `Botón inesperado: ${av.label_accion}`);
        });

        // Medir latencia de getStockMantenimiento sin filas vivas (o estado base Lab)
        const t0Base = Date.now();
        const emptyListRes = await invokeHandler(mantenimientoCtrl.getStockMantenimiento);
        const msBase = Date.now() - t0Base;
        assert.strictEqual(emptyListRes.status, 200);
        assert(msBase < 100, `getStockMantenimiento base debe tardar < 100 ms (tardó ${msBase} ms)`);

        console.log(`✅ 5. Bolsillo 5 (0% doble conteo), Salud Contable cotidiana (${avisos.length} avisos) y latencia Mantenimiento (${msConFilas} ms con fila / ${msBase} ms base) OK.`);
    } finally {
        // Restaurar exactamente etiquetas_pruebas
        for (const id of cleanup.svmIds) {
            await pool.query(`DELETE FROM public.stock_ventas_movimientos WHERE id = $1`, [id]).catch(() => {});
        }
        await pool.query(`DELETE FROM public.stock_ventas_movimientos WHERE origen_ingreso = 'mantenimiento' AND articulo_numero = ANY($1::text[]) AND fecha >= NOW() - INTERVAL '5 minutes'`, [Array.from(cleanup.stockSnapshots.keys())]).catch(() => {});
        if (cleanup.movIds.length > 0) {
            await pool.query(`DELETE FROM public.mantenimiento_movimientos WHERE id = ANY($1::int[])`, [cleanup.movIds]).catch(() => {});
        }
        if (cleanup.presupuestoIds.length > 0) {
            await pool.query(`DELETE FROM public.mantenimiento_movimientos WHERE id_presupuesto_origen = ANY($1::int[])`, [cleanup.presupuestoIds]).catch(() => {});
            await pool.query(`DELETE FROM public.presupuestos_detalles WHERE id_presupuesto = ANY($1::int[])`, [cleanup.presupuestoIds]).catch(() => {});
        }
        if (cleanup.facturaIds.length > 0) {
            await pool.query(`UPDATE public.presupuestos SET factura_id = NULL WHERE factura_id = ANY($1::int[])`, [cleanup.facturaIds]).catch(() => {});
            await pool.query(`DELETE FROM public.factura_factura_items WHERE factura_id = ANY($1::int[])`, [cleanup.facturaIds]).catch(() => {});
            await pool.query(`DELETE FROM public.factura_facturas WHERE id = ANY($1::int[])`, [cleanup.facturaIds]).catch(() => {});
        }
        if (cleanup.presupuestoIds.length > 0) {
            await pool.query(`DELETE FROM public.presupuestos WHERE id = ANY($1::int[])`, [cleanup.presupuestoIds]).catch(() => {});
        }
        for (const [sku, snap] of cleanup.stockSnapshots.entries()) {
            if (!snap) continue;
            await pool.query(
                `UPDATE public.stock_real_consolidado
                 SET stock_consolidado = $1,
                     stock_mantenimiento = $2,
                     stock_ajustes = $3,
                     stock_movimientos = $4,
                     ultima_actualizacion = $5
                 WHERE articulo_numero = $6`,
                [snap.stock_consolidado, snap.stock_mantenimiento, snap.stock_ajustes, snap.stock_movimientos, snap.ultima_actualizacion, sku]
            ).catch(() => {});
        }
    }

    const r0Despues = (await pool.query(`
        SELECT COUNT(*)::int AS filas,
               COALESCE(SUM(COALESCE(precio_final, 0)), 0)::numeric(18,4) AS suma_precio_final
        FROM public.bunker_lista_articulos
    `)).rows[0];

    assert.strictEqual(Number(r0Antes.filas), Number(r0Despues.filas), 'Regla N° 0 violada (filas)');
    assert.strictEqual(String(r0Antes.suma_precio_final), String(r0Despues.suma_precio_final), 'Regla N° 0 violada (suma_precio_final)');
    console.log(`✅ 6. Regla N° 0 intacta (${r0Despues.filas} filas | suma=$${Number(r0Despues.suma_precio_final).toLocaleString('es-AR')}).`);

    await pool.end();
    console.log('========================================================================');
    console.log('🎉 TODAS LAS VERIFICACIONES PASARON CON ÉXITO.');
    console.log('========================================================================');
}

main().catch((err) => {
    console.error('❌ Error en verificación:', err);
    process.exit(1);
});
