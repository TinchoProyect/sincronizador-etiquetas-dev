/**
 * Verificación Integral en Laboratorio (etiquetas_pruebas)
 *
 * Valida con snapshots y restauración limpia en finally:
 *  - Guardrail: solo corre sobre etiquetas_pruebas.
 *  - Regla N° 0: invariancia de bunker_lista_articulos WHERE lista_id <> 8.
 *  - Caso A: Reclasificación 1-clic de LIBERACION #448 (0.50 NMELCHx10 -> 1.00 NMELCHx5).
 *  - Caso B: ejecutarArmadoCajaTx (1 NMELCHx10 desde 2 NMELCHx5) con auto-limpieza
 *            de es_pack accidental en stock_real_consolidado y bunker_articulos,
 *            seguido de simetría inversa con ejecutarAperturaCajaTx.
 *  - Caso C: limpiarPackVirtualAccidentalTx sin alterar stock.
 */
'use strict';

require('dotenv').config();
const assert = require('assert');
const pool = require('../src/produccion/config/database');
const mantenimientoCtrl = require('../src/produccion/controllers/mantenimiento');
const {
    ejecutarArmadoCajaTx,
    ejecutarAperturaCajaTx,
    limpiarPackVirtualAccidentalTx
} = require('../src/produccion/services/desarmePackService');

function crearMockRes() {
    return {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; }
    };
}

async function obtenerHashPreciosRegla0(client) {
    const r = await client.query(`
        SELECT COUNT(*)::text AS cnt,
               COALESCE(SUM(COALESCE(precio_final, 0))::text, '0') AS sum_precio,
               COALESCE(SUM(COALESCE(costo_base_sobrescrito, 0))::text, '0') AS sum_costo
        FROM public.bunker_lista_articulos
        WHERE lista_id <> 8
    `);
    return r.rows[0];
}

async function main() {
    const dbNameRes = await pool.query('SELECT current_database() AS db');
    const dbName = dbNameRes.rows[0]?.db;
    if (dbName !== 'etiquetas_pruebas') {
        throw new Error(`Guardrail activado: este script SOLO debe correr en etiquetas_pruebas (actual: ${dbName})`);
    }
    console.log(`✅ DB verificada: ${dbName}`);

    const snapClient = await pool.connect();
    let snapSrc = [];
    let snapBunker = [];
    let snapMov448 = null;
    let snapApr = [];
    let snapLotes = [];
    let snapIng25 = null;
    let maxSvmId = 0;
    let maxMmId = 0;
    let maxIngMovId = 0;
    let regla0Antes = null;

    try {
        regla0Antes = await obtenerHashPreciosRegla0(snapClient);
        console.log('ℹ️ Regla N° 0 baseline:', regla0Antes);

        snapSrc = (await snapClient.query(
            `SELECT * FROM public.stock_real_consolidado
             WHERE UPPER(BTRIM(articulo_numero)) IN ('NMELCHX10', 'NMELCHX5')
             ORDER BY articulo_numero`
        )).rows;
        snapBunker = (await snapClient.query(
            `SELECT articulo_id, es_pack, pack_hijo_codigo, pack_unidades
             FROM public.bunker_articulos
             WHERE UPPER(BTRIM(articulo_id)) IN ('NMELCHX10', 'NMELCHX5')
             ORDER BY articulo_id`
        )).rows;
        snapMov448 = (await snapClient.query(
            `SELECT * FROM public.mantenimiento_movimientos WHERE id = 448`
        )).rows[0] || null;
        snapApr = (await snapClient.query(
            `SELECT * FROM public.abrir_caja_aprendizaje
             WHERE UPPER(BTRIM(codigo_caja)) = 'NMELCHX10'`
        )).rows;
        snapLotes = (await snapClient.query(
            `SELECT id, cantidad_abierta FROM public.bunker_lotes_destinos
             WHERE UPPER(BTRIM(destino_id::text)) IN ('NMELCHX10', 'NMELCHX5')
                OR UPPER(BTRIM(tipo_destino)) IN ('ARTICULO', 'BUNKER')`
        )).rows;
        snapIng25 = (await snapClient.query(`SELECT id, stock_actual FROM public.ingredientes WHERE id = 25`)).rows[0] || null;
        maxSvmId = parseInt((await snapClient.query(`SELECT COALESCE(MAX(id), 0) AS m FROM public.stock_ventas_movimientos`)).rows[0].m, 10);
        maxMmId = parseInt((await snapClient.query(`SELECT COALESCE(MAX(id), 0) AS m FROM public.mantenimiento_movimientos`)).rows[0].m, 10);
        maxIngMovId = parseInt((await snapClient.query(`SELECT COALESCE(MAX(id), 0) AS m FROM public.ingredientes_movimientos`)).rows[0].m, 10);

        const src10Init = snapSrc.find(r => r.articulo_numero.trim().toUpperCase() === 'NMELCHX10');
        const src5Init = snapSrc.find(r => r.articulo_numero.trim().toUpperCase() === 'NMELCHX5');
        assert(src10Init, 'Debe existir NMELCHx10 en stock_real_consolidado');
        assert(src5Init, 'Debe existir NMELCHx5 en stock_real_consolidado');
        assert(snapMov448, 'Debe existir mantenimiento_movimientos #448');

        console.log('ℹ️ Estado inicial:');
        console.log(`   NMELCHx10: stock=${src10Init.stock_consolidado}, es_pack=${src10Init.es_pack}, pack_hijo=${src10Init.pack_hijo_codigo}`);
        console.log(`   NMELCHx5 : stock=${src5Init.stock_consolidado}, es_pack=${src5Init.es_pack}`);

        const stock10Inicial = parseFloat(src10Init.stock_consolidado);
        const stock5Inicial = parseFloat(src5Init.stock_consolidado);

        // ============================================================
        // CASO A: obtenerOpcionesLoteMantenimiento + reclasificarLiberacionExistente (#448)
        // ============================================================
        console.log('\n🧪 CASO A: Detección y reclasificación 1-clic de LIBERACION #448...');
        // Preparar precondición determinista de #448 (por si el snapshot ya la tiene reclasificada)
        let preA10 = stock10Inicial;
        if (preA10 < 0.5) {
            const delta10 = +(0.5 - preA10).toFixed(2);
            await snapClient.query(
                `UPDATE public.stock_real_consolidado
                 SET stock_ajustes = COALESCE(stock_ajustes, 0) + $1,
                     stock_consolidado = COALESCE(stock_lomasoft, 0) + COALESCE(stock_movimientos, 0) + (COALESCE(stock_ajustes, 0) + $1)
                 WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX10'`,
                [delta10]
            );
            preA10 = 0.5;
        }
        await snapClient.query(
            `UPDATE public.mantenimiento_movimientos SET observaciones = 'Transformación de semillas concluida [Lote: L4BCZHQ3]' WHERE id = 448`
        );
        const reqOpc = { params: { movimientoId: '448' }, query: { movimiento_id: '448' } };
        const resOpc = crearMockRes();
        await mantenimientoCtrl.obtenerOpcionesLoteMantenimiento(reqOpc, resOpc);
        assert.strictEqual(resOpc.statusCode, 200, `lote-opciones debe responder 200 (got ${resOpc.statusCode}: ${JSON.stringify(resOpc.body)})`);
        assert.strictEqual(resOpc.body.success, true);

        const sug = resOpc.body.sugerencia_reclasificacion_fraccion;
        console.log('   sugerencia_reclasificacion_fraccion:', sug);
        assert(sug, 'Debe detectar sugerencia_reclasificacion_fraccion para #448 (0.50 NMELCHx10)');
        assert.strictEqual(String(sug.articulo_numero).trim().toUpperCase(), 'NMELCHX5');
        assert.strictEqual(parseFloat(sug.cantidad_destino), 1);

        const reqRec = {
            body: {
                movimiento_id: 448,
                nuevo_articulo_destino: sug.articulo_numero,
                nueva_cantidad_destino: sug.cantidad_destino,
                lote: resOpc.body.lote_recomendado || 'L4BCZHQ3'
            }
        };
        const resRec = crearMockRes();
        await mantenimientoCtrl.reclasificarLiberacionExistente(reqRec, resRec);
        assert.strictEqual(resRec.statusCode, 200, `reclasificar-liberacion debe responder 200 (got ${resRec.statusCode}: ${JSON.stringify(resRec.body)})`);
        assert.strictEqual(resRec.body.success, true);

        const afterA10 = parseFloat((await snapClient.query(`SELECT stock_consolidado FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX10'`)).rows[0].stock_consolidado);
        const afterA5 = parseFloat((await snapClient.query(`SELECT stock_consolidado FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX5'`)).rows[0].stock_consolidado);
        const mov448After = (await snapClient.query(`SELECT observaciones FROM public.mantenimiento_movimientos WHERE id = 448`)).rows[0].observaciones;

        assert.strictEqual(afterA10, +(preA10 - 0.5).toFixed(2), `NMELCHx10 debe bajar 0.50 (${preA10} -> ${preA10 - 0.5}, got ${afterA10})`);
        assert.strictEqual(afterA5, +(stock5Inicial + 1).toFixed(2), `NMELCHx5 debe subir 1.00 (${stock5Inicial} -> ${stock5Inicial + 1}, got ${afterA5})`);
        assert(/\[REENVASADO:\s*0\.5\s*u\.\s*#NMELCHx10\s*->\s*1\s*u\.\s*#NMELCHx5\]/i.test(mov448After), `Observación #448 debe registrar [REENVASADO:...], got: ${mov448After}`);
        console.log(`   ✅ Caso A OK: NMELCHx10=${afterA10}, NMELCHx5=${afterA5}`);

        // ============================================================
        // CASO B: ejecutarArmadoCajaTx (auto-limpieza es_pack) + simetría ejecutarAperturaCajaTx
        // ============================================================
        console.log('\n🧪 CASO B: ejecutarArmadoCajaTx + auto-limpieza de es_pack + simetría...');
        // Preparar precondición determinista (por si el snapshot ya limpió es_pack o NMELCHx5 quedó en 0)
        await snapClient.query(`UPDATE public.stock_real_consolidado SET es_pack = TRUE, pack_hijo_codigo = '2569478523' WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX10'`);
        await snapClient.query(`UPDATE public.bunker_articulos SET es_pack = TRUE, pack_hijo_codigo = '2569478523' WHERE UPPER(BTRIM(articulo_id)) = 'NMELCHX10'`);
        let preB5 = afterA5;
        if (preB5 < 2) {
            const delta5 = +(2 - preB5).toFixed(2);
            await snapClient.query(
                `UPDATE public.stock_real_consolidado
                 SET stock_ajustes = COALESCE(stock_ajustes, 0) + $1,
                     stock_consolidado = COALESCE(stock_lomasoft, 0) + COALESCE(stock_movimientos, 0) + (COALESCE(stock_ajustes, 0) + $1)
                 WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX5'`,
                [delta5]
            );
            preB5 = 2;
        }
        const txB = await pool.connect();
        let resArmado;
        try {
            await txB.query('BEGIN');
            resArmado = await ejecutarArmadoCajaTx(txB, {
                codigoCaja: 'NMELCHx10',
                codigoUnidad: 'NMELCHx5',
                cantidadCajas: 1,
                unidadesPorCaja: 2,
                lote: 'L4BCZHQ3',
                usuarioId: null
            });
            await txB.query('COMMIT');
        } catch (err) {
            await txB.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            txB.release();
        }

        console.log('   resArmado:', {
            codigo_caja: resArmado.codigo_caja,
            codigo_unidad: resArmado.codigo_unidad,
            cantidad_cajas: resArmado.cantidad_cajas,
            cantidad_unidades: resArmado.cantidad_unidades,
            pack_virtual_limpiado: resArmado.pack_virtual_limpiado,
            stocks_actualizados: resArmado.stocks_actualizados
        });
        assert.strictEqual(resArmado.pack_virtual_limpiado, true, 'Debe auto-limpiar la marca es_pack accidental');

        const bSrc10 = (await snapClient.query(`SELECT stock_consolidado, es_pack, pack_hijo_codigo FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX10'`)).rows[0];
        const bSrc5 = (await snapClient.query(`SELECT stock_consolidado FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX5'`)).rows[0];
        const bBunker10 = (await snapClient.query(`SELECT es_pack, pack_hijo_codigo FROM public.bunker_articulos WHERE UPPER(BTRIM(articulo_id)) = 'NMELCHX10'`)).rows[0];

        assert.strictEqual(parseFloat(bSrc10.stock_consolidado), +(afterA10 + 1).toFixed(2));
        assert.strictEqual(parseFloat(bSrc5.stock_consolidado), +(preB5 - 2).toFixed(2));
        assert.strictEqual(bSrc10.es_pack, false, 'stock_real_consolidado.es_pack debe quedar false');
        assert.strictEqual(bSrc10.pack_hijo_codigo, null, 'stock_real_consolidado.pack_hijo_codigo debe quedar null');
        assert.strictEqual(bBunker10.es_pack, false, 'bunker_articulos.es_pack debe quedar false');
        assert.strictEqual(bBunker10.pack_hijo_codigo, null, 'bunker_articulos.pack_hijo_codigo debe quedar null');
        console.log(`   ✅ Armado OK: NMELCHx10=${bSrc10.stock_consolidado} (es_pack=${bSrc10.es_pack}), NMELCHx5=${bSrc5.stock_consolidado}`);

        // Verificar movimientos en stock_ventas_movimientos
        const movsB = (await snapClient.query(
            `SELECT id, tipo, articulo_numero, cantidad FROM public.stock_ventas_movimientos WHERE id > $1 ORDER BY id`,
            [maxSvmId]
        )).rows;
        assert(movsB.some(m => m.tipo === 'armado_caja_salida' && m.articulo_numero.trim().toUpperCase() === 'NMELCHX5'), 'Debe insertar armado_caja_salida');
        assert(movsB.some(m => m.tipo === 'armado_caja_entrada' && m.articulo_numero.trim().toUpperCase() === 'NMELCHX10'), 'Debe insertar armado_caja_entrada');

        // Simetría inversa: ejecutarAperturaCajaTx
        const txSim = await pool.connect();
        try {
            await txSim.query('BEGIN');
            await ejecutarAperturaCajaTx(txSim, {
                codigoCaja: 'NMELCHx10',
                codigoUnidad: 'NMELCHx5',
                cantidadCajas: 1,
                unidadesPorCaja: 2,
                lote: 'L4BCZHQ3',
                usuarioId: null
            });
            await txSim.query('COMMIT');
        } catch (err) {
            await txSim.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            txSim.release();
        }
        const sim10 = parseFloat((await snapClient.query(`SELECT stock_consolidado FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX10'`)).rows[0].stock_consolidado);
        const sim5 = parseFloat((await snapClient.query(`SELECT stock_consolidado FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX5'`)).rows[0].stock_consolidado);
        assert.strictEqual(sim10, afterA10, 'Simetría inversa debe devolver NMELCHx10 a valor previo al armado');
        assert.strictEqual(sim5, preB5, 'Simetría inversa debe devolver NMELCHx5 a valor previo al armado');
        console.log(`   ✅ Simetría Apertura inversa OK: NMELCHx10=${sim10}, NMELCHx5=${sim5}`);

        // ============================================================
        // CASO C: limpiarPackVirtualAccidentalTx sin mover stock
        // ============================================================
        console.log('\n🧪 CASO C: limpiarPackVirtualAccidentalTx sin alterar stock...');
        await snapClient.query(`UPDATE public.stock_real_consolidado SET es_pack = TRUE, pack_hijo_codigo = '2569478523' WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX10'`);
        await snapClient.query(`UPDATE public.bunker_articulos SET es_pack = TRUE, pack_hijo_codigo = '2569478523' WHERE UPPER(BTRIM(articulo_id)) = 'NMELCHX10'`);

        const txC = await pool.connect();
        let resC;
        try {
            await txC.query('BEGIN');
            resC = await limpiarPackVirtualAccidentalTx(txC, { codigoCaja: 'NMELCHx10' });
            await txC.query('COMMIT');
        } catch (err) {
            await txC.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            txC.release();
        }

        const cSrc10 = (await snapClient.query(`SELECT stock_consolidado, es_pack, pack_hijo_codigo FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX10'`)).rows[0];
        const cBunker10 = (await snapClient.query(`SELECT es_pack, pack_hijo_codigo FROM public.bunker_articulos WHERE UPPER(BTRIM(articulo_id)) = 'NMELCHX10'`)).rows[0];
        assert.strictEqual(parseFloat(cSrc10.stock_consolidado), sim10, 'limpiarPackVirtualAccidentalTx NO debe alterar stock_consolidado');
        assert.strictEqual(cSrc10.es_pack, false);
        assert.strictEqual(cSrc10.pack_hijo_codigo, null);
        assert.strictEqual(cBunker10.es_pack, false);
        assert.strictEqual(cBunker10.pack_hijo_codigo, null);
        console.log(`   ✅ Caso C OK: stock intacto (${cSrc10.stock_consolidado}), es_pack=false en ambas tablas`, resC);

        // ============================================================
        // CASO D: Salidas Parciales Multi-Destino (Artículo y Granel) + Reversión
        // ============================================================
        console.log('\n🧪 CASO D: Salidas parciales multi-destino (11 kg -> 2x NMELCHx5 + 1 kg Ing #25)...');
        assert(snapIng25, 'Debe existir ingrediente #25 (Nuez Mariposa Extra Light)');
        const ing25Init = parseFloat(snapIng25.stock_actual || 0);
        const mant10Base = parseFloat((await snapClient.query(`SELECT COALESCE(stock_mantenimiento, 0) AS sm FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX10'`)).rows[0].sm);
        const stock5BaseD = parseFloat((await snapClient.query(`SELECT stock_consolidado FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX5'`)).rows[0].stock_consolidado);

        // D1: Artículo 1.100 u. NMELCHx10 (11 kg) -> 2 bolsas NMELCHx5 (10 kg) + 1 kg a Ingrediente #25
        const insArt = await snapClient.query(`
            INSERT INTO public.mantenimiento_movimientos (
                articulo_numero, cantidad, usuario, tipo_movimiento, observaciones, fecha_movimiento, estado
            ) VALUES ('NMELCHx10', 1.100, '7', 'INGRESO', '[{"desc":"Nuez mariposa extra light","kilos":11}]', NOW(), 'CONCILIADO')
            RETURNING id
        `);
        const tempArtMovId = insArt.rows[0].id;
        await snapClient.query(`
            UPDATE public.stock_real_consolidado
            SET stock_mantenimiento = COALESCE(stock_mantenimiento, 0) + 1.100
            WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX10'
        `);

        const resD1a = crearMockRes();
        await mantenimientoCtrl.liberarStock({
            body: {
                movimiento_id: tempArtMovId,
                articulo_origen: 'NMELCHx10',
                articulo_destino: 'NMELCHx5',
                cantidad: 1.1,
                cantidad_destino: 2,
                kilos_origen_consumidos: 10,
                cerrar_lote_completo: false,
                lote: 'L-PARCIAL-D1',
                responsable: '7',
                observaciones: 'Test salida parcial D1'
            }
        }, resD1a);
        assert.strictEqual(resD1a.statusCode, 200, `D1a debe responder 200: ${JSON.stringify(resD1a.body)}`);
        assert.strictEqual(resD1a.body.cerrado, false, 'D1a debe dejar el lote abierto en Mantenimiento');
        assert.strictEqual(resD1a.body.remanente_mantenimiento, 0.1, `Remanente debe ser 0.100 u. (got ${resD1a.body.remanente_mantenimiento})`);

        const d1aStock5 = parseFloat((await snapClient.query(`SELECT stock_consolidado FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX5'`)).rows[0].stock_consolidado);
        const d1aMant10 = parseFloat((await snapClient.query(`SELECT stock_mantenimiento FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX10'`)).rows[0].stock_mantenimiento);
        const d1aMov = (await snapClient.query(`SELECT cantidad, estado, observaciones FROM public.mantenimiento_movimientos WHERE id = $1`, [tempArtMovId])).rows[0];
        assert.strictEqual(d1aStock5, +(stock5BaseD + 2).toFixed(2), 'NMELCHx5 debe subir +2.00');
        assert.strictEqual(Number(d1aMant10.toFixed(3)), Number((mant10Base + 0.1).toFixed(3)), 'NMELCHx10 stock_mantenimiento debe quedar con 0.100 remanente');
        assert.strictEqual(d1aMov.estado, 'CONCILIADO');
        assert.strictEqual(parseFloat(d1aMov.cantidad), 0.1);
        assert(/"kilos":1\b/.test(d1aMov.observaciones), `JSON kilos debe escalarse a 1 kg: ${d1aMov.observaciones}`);
        console.log(`   ✅ D1a (Salida parcial a Ventas) OK: NMELCHx5=+2 (${d1aStock5}), remanente=${d1aMov.cantidad} u. (1 kg)`);

        const resD1b = crearMockRes();
        await mantenimientoCtrl.transferirAIngredientes({
            body: {
                movimiento_id: tempArtMovId,
                articulo: 'NMELCHx10',
                ingrediente_id: 25,
                cantidad_real: 1,
                unidades_origen: 0.1,
                responsable: '7',
                dejar_remanente: false,
                observaciones: 'Remanente 1 kg a Ingrediente'
            }
        }, resD1b);
        assert.strictEqual(resD1b.statusCode, 200, `D1b debe responder 200: ${JSON.stringify(resD1b.body)}`);
        const d1bIng25 = parseFloat((await snapClient.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 25`)).rows[0].stock_actual);
        const d1bMant10 = parseFloat((await snapClient.query(`SELECT stock_mantenimiento FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX10'`)).rows[0].stock_mantenimiento);
        const d1bMov = (await snapClient.query(`SELECT estado FROM public.mantenimiento_movimientos WHERE id = $1`, [tempArtMovId])).rows[0];
        assert(Math.abs(d1bIng25 - (ing25Init + 1)) < 0.001, `Ingrediente #25 debe subir +1 kg (got ${d1bIng25})`);
        assert.strictEqual(Number(d1bMant10.toFixed(3)), Number(mant10Base.toFixed(3)), 'NMELCHx10 stock_mantenimiento debe volver a base');
        assert.strictEqual(d1bMov.estado, 'FINALIZADO', 'Movimiento origen debe quedar FINALIZADO al consumir el remanente');
        console.log(`   ✅ D1b (Remanente a Ingredientes) OK: Ing#25=${d1bIng25.toFixed(3)} kg, mov=${d1bMov.estado}`);

        // D2: Granel 11 kg en Mantenimiento -> 2 bolsas NMELCHx5 (10 kg) dejando 1 kg activo -> reversión exacta
        const insIng = await snapClient.query(`
            INSERT INTO public.mantenimiento_movimientos (
                ingrediente_id, cantidad, usuario, tipo_movimiento, observaciones, fecha_movimiento, estado
            ) VALUES (25, 11.000, '7', 'TRASLADO_INTERNO_INGREDIENTES', 'Test granel 11 kg', NOW(), 'PENDIENTE')
            RETURNING id
        `);
        const tempIngMovId = insIng.rows[0].id;
        const stock5BaseD2 = parseFloat((await snapClient.query(`SELECT stock_consolidado FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX5'`)).rows[0].stock_consolidado);

        const resD2 = crearMockRes();
        await mantenimientoCtrl.liberarStock({
            body: {
                movimiento_id: tempIngMovId,
                articulo_origen: '',
                origen_ingrediente_id: 25,
                articulo_destino: 'NMELCHx5',
                cantidad_destino: 2,
                kilos_origen_consumidos: 10,
                cerrar_lote_completo: false,
                lote: 'L-GRANEL-D2',
                responsable: '7'
            }
        }, resD2);
        assert.strictEqual(resD2.statusCode, 200, `D2 debe responder 200: ${JSON.stringify(resD2.body)}`);
        assert.strictEqual(resD2.body.cerrado, false);
        assert.strictEqual(resD2.body.remanente_mantenimiento, 1);
        const d2Stock5 = parseFloat((await snapClient.query(`SELECT stock_consolidado FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX5'`)).rows[0].stock_consolidado);
        const d2Mov = (await snapClient.query(`SELECT cantidad, estado FROM public.mantenimiento_movimientos WHERE id = $1`, [tempIngMovId])).rows[0];
        assert.strictEqual(d2Stock5, +(stock5BaseD2 + 2).toFixed(2));
        assert.strictEqual(parseFloat(d2Mov.cantidad), 1);
        assert.strictEqual(d2Mov.estado, 'PENDIENTE');
        console.log(`   ✅ D2 (Granel parcial -> Artículo) OK: NMELCHx5=+2 (${d2Stock5}), remanente granel=${d2Mov.cantidad} kg`);

        const resD2Rev = crearMockRes();
        await mantenimientoCtrl.revertirMovimiento({ body: { id_movimiento: resD2.body.liberacion_id, usuario: '7' } }, resD2Rev);
        assert.strictEqual(resD2Rev.statusCode, 200, `D2 reversión debe responder 200: ${JSON.stringify(resD2Rev.body)}`);
        const d2RevStock5 = parseFloat((await snapClient.query(`SELECT stock_consolidado FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'NMELCHX5'`)).rows[0].stock_consolidado);
        const d2RevMov = (await snapClient.query(`SELECT cantidad FROM public.mantenimiento_movimientos WHERE id = $1`, [tempIngMovId])).rows[0];
        assert.strictEqual(d2RevStock5, stock5BaseD2, 'Reversión D2 debe devolver NMELCHx5 a su valor previo');
        assert.strictEqual(parseFloat(d2RevMov.cantidad), 11, 'Reversión D2 debe restaurar granel a 11.000 kg');
        console.log(`   ✅ D2 Reversión OK: NMELCHx5=${d2RevStock5}, granel=${d2RevMov.cantidad} kg`);

        // Regla N° 0
        const regla0Despues = await obtenerHashPreciosRegla0(snapClient);
        assert.deepStrictEqual(regla0Despues, regla0Antes, 'VIOLACIÓN Regla N° 0: bunker_lista_articulos WHERE lista_id <> 8 cambió!');
        console.log('\n✅ Regla N° 0 invariante:', regla0Despues);
        console.log('\n🎉 TODAS LAS PRUEBAS PASARON EN LABORATORIO.');
    } finally {
        console.log('\n♻️ Restaurando snapshot original en etiquetas_pruebas...');
        try {
            await snapClient.query('BEGIN');
            if (maxSvmId > 0) {
                await snapClient.query(`DELETE FROM public.stock_ventas_movimientos WHERE id > $1`, [maxSvmId]);
            }
            if (maxIngMovId > 0) {
                await snapClient.query(`DELETE FROM public.ingredientes_movimientos WHERE id > $1`, [maxIngMovId]);
            }
            if (maxMmId > 0) {
                await snapClient.query(`DELETE FROM public.mantenimiento_movimientos WHERE id > $1`, [maxMmId]);
            }
            if (snapIng25) {
                await snapClient.query(`UPDATE public.ingredientes SET stock_actual = $2 WHERE id = $1`, [snapIng25.id, snapIng25.stock_actual]);
            }
            for (const row of snapSrc) {
                await snapClient.query(
                    `UPDATE public.stock_real_consolidado
                     SET stock_lomasoft = $2,
                         stock_movimientos = $3,
                         stock_ajustes = $4,
                         stock_consolidado = $5,
                         stock_mantenimiento = $6,
                         es_pack = $7,
                         pack_hijo_codigo = $8,
                         ultima_actualizacion = $9
                     WHERE articulo_numero = $1`,
                    [
                        row.articulo_numero,
                        row.stock_lomasoft,
                        row.stock_movimientos,
                        row.stock_ajustes,
                        row.stock_consolidado,
                        row.stock_mantenimiento,
                        row.es_pack,
                        row.pack_hijo_codigo,
                        row.ultima_actualizacion
                    ]
                );
            }
            for (const row of snapBunker) {
                await snapClient.query(
                    `UPDATE public.bunker_articulos
                     SET es_pack = $2,
                         pack_hijo_codigo = $3,
                         pack_unidades = $4
                     WHERE articulo_id = $1`,
                    [row.articulo_id, row.es_pack, row.pack_hijo_codigo, row.pack_unidades]
                );
            }
            if (snapMov448) {
                await snapClient.query(
                    `UPDATE public.mantenimiento_movimientos
                     SET observaciones = $2,
                         estado = $3
                     WHERE id = $1`,
                    [snapMov448.id, snapMov448.observaciones, snapMov448.estado]
                );
            }
            await snapClient.query(`DELETE FROM public.abrir_caja_aprendizaje WHERE UPPER(BTRIM(codigo_caja)) = 'NMELCHX10'`);
            for (const row of snapApr) {
                await snapClient.query(
                    `INSERT INTO public.abrir_caja_aprendizaje (
                        codigo_caja, codigo_unidad, unidades_por_caja, veces_usado, ultimo_usuario_id, ultima_apertura, es_canonico
                     ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                    [
                        row.codigo_caja,
                        row.codigo_unidad,
                        row.unidades_por_caja,
                        row.veces_usado,
                        row.ultimo_usuario_id,
                        row.ultima_apertura,
                        row.es_canonico
                    ]
                );
            }
            for (const row of snapLotes) {
                await snapClient.query(
                    `UPDATE public.bunker_lotes_destinos SET cantidad_abierta = $2 WHERE id = $1`,
                    [row.id, row.cantidad_abierta]
                );
            }
            await snapClient.query('COMMIT');
            console.log('✅ Snapshot restaurado limpiamente.');
        } catch (restoreErr) {
            await snapClient.query('ROLLBACK').catch(() => {});
            console.error('❌ Error restaurando snapshot:', restoreErr.message);
        } finally {
            snapClient.release();
            await pool.end();
        }
    }
}

main().catch(err => {
    console.error('❌ FALLÓ VERIFICACIÓN:', err);
    process.exit(1);
});
