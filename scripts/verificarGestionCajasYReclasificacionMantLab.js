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
    let maxSvmId = 0;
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
        maxSvmId = parseInt((await snapClient.query(`SELECT COALESCE(MAX(id), 0) AS m FROM public.stock_ventas_movimientos`)).rows[0].m, 10);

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

        assert.strictEqual(afterA10, +(stock10Inicial - 0.5).toFixed(2), `NMELCHx10 debe bajar 0.50 (${stock10Inicial} -> ${stock10Inicial - 0.5}, got ${afterA10})`);
        assert.strictEqual(afterA5, +(stock5Inicial + 1).toFixed(2), `NMELCHx5 debe subir 1.00 (${stock5Inicial} -> ${stock5Inicial + 1}, got ${afterA5})`);
        assert(/\[REENVASADO:\s*0\.5\s*u\.\s*#NMELCHx10\s*->\s*1\s*u\.\s*#NMELCHx5\]/i.test(mov448After), `Observación #448 debe registrar [REENVASADO:...], got: ${mov448After}`);
        console.log(`   ✅ Caso A OK: NMELCHx10=${afterA10}, NMELCHx5=${afterA5}`);

        // ============================================================
        // CASO B: ejecutarArmadoCajaTx (auto-limpieza es_pack) + simetría ejecutarAperturaCajaTx
        // ============================================================
        console.log('\n🧪 CASO B: ejecutarArmadoCajaTx + auto-limpieza de es_pack + simetría...');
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
        assert.strictEqual(parseFloat(bSrc5.stock_consolidado), +(afterA5 - 2).toFixed(2));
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
        assert.strictEqual(sim5, afterA5, 'Simetría inversa debe devolver NMELCHx5 a valor previo al armado');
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
            for (const row of snapSrc) {
                await snapClient.query(
                    `UPDATE public.stock_real_consolidado
                     SET stock_lomasoft = $2,
                         stock_movimientos = $3,
                         stock_ajustes = $4,
                         stock_consolidado = $5,
                         es_pack = $6,
                         pack_hijo_codigo = $7,
                         ultima_actualizacion = $8
                     WHERE articulo_numero = $1`,
                    [
                        row.articulo_numero,
                        row.stock_lomasoft,
                        row.stock_movimientos,
                        row.stock_ajustes,
                        row.stock_consolidado,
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
