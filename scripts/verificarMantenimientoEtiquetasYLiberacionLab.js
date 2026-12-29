#!/usr/bin/env node
/**
 * Suite de verificación integral en Modo Laboratorio (`etiquetas_pruebas`):
 * 1. Caso 1 (Mix de Fer #450 MFSSPx5):
 *    - `obtenerOpcionesLoteMantenimiento` detecta carros (`L-3115`, `L-3051`) y `LM-0450`
 *    - `imprimirEtiquetaLiberacion` (ARTICULO_Y_LOTE) genera ZPL doble columna con MFSSPx5/2589631453 + Lote
 *      en `zebra_print_queue` (`BLOQUEADA_LABORATORIO`) y persiste `[Lote: ...]` en `mantenimiento_movimientos #450`.
 * 2. Caso 2 (Nuez de Matías #448 NMELCHx10 -> NMELCHx5):
 *    - `obtenerOpcionesLoteMantenimiento` sobre #448 detecta el lote original del retiro `L4BCZHQ3` (`2E1C36BB`).
 *    - `revertirMovimiento(#448)` baja `NMELCHx10.stock_consolidado` 0.50 -> 0.00, sube `stock_mantenimiento` -> 0.500
 *      y reabre `#447` haciéndolo reaparecer en `getStockMantenimiento`.
 *    - `liberarStock(#447 -> NMELCHx5, lote='L4BCZHQ3')` deja `NMELCHx10` en 0.00 / 0.000, sube
 *      `NMELCHx5.stock_consolidado` 2.00 -> 3.00 (+1.00 u.), genera ZPL de `NMELCHx5 (2569478523)` + `L4BCZHQ3`,
 *      y luego revierte/restaura el estado exacto inicial de `etiquetas_pruebas`.
 * 3. Invarianza Regla N° 0 en `bunker_lista_articulos`.
 */

'use strict';

const assert = require('assert');

process.env.DB_NAME = 'etiquetas_pruebas';
process.env.LAMDA_MODO_LABORATORIO = 'true';
if (!process.env.DB_PASSWORD) process.env.DB_PASSWORD = 'taKionga';
require('dotenv').config();
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.LAMDA_MODO_LABORATORIO = 'true';

const pool = require('../src/produccion/config/database');
const mant = require('../src/produccion/controllers/mantenimiento');

function mockRes() {
    let statusCode = 200;
    let body = null;
    return {
        status(c) { statusCode = c; return this; },
        json(obj) { body = obj; return this; },
        getStatus: () => statusCode,
        getBody: () => body
    };
}

async function callCtrl(fn, req) {
    const res = mockRes();
    await fn(req, res);
    return { status: res.getStatus(), body: res.getBody() };
}

async function run() {
    const dbName = (await pool.query('SELECT current_database() AS db')).rows[0].db;
    assert.strictEqual(dbName, 'etiquetas_pruebas', 'Solo debe ejecutarse en etiquetas_pruebas');

    const preR0 = (await pool.query(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final), 0)::numeric(18,4) AS sum_p FROM public.bunker_lista_articulos WHERE lista_id <> 8`
    )).rows[0];

    // Snapshot de filas que vamos a mutar temporalmente para restaurarlas al final
    const snapMovs = (await pool.query(
        `SELECT * FROM public.mantenimiento_movimientos WHERE id IN (446, 447, 448, 450) ORDER BY id ASC`
    )).rows;
    const snapSrc = (await pool.query(
        `SELECT articulo_numero, stock_ajustes, stock_consolidado, stock_mantenimiento, ultima_actualizacion
         FROM public.stock_real_consolidado WHERE articulo_numero IN ('MFSSPx5', 'NMELCHx10', 'NMELCHx5')`
    )).rows;
    const maxMovId = (await pool.query(`SELECT COALESCE(MAX(id), 0)::int AS m FROM public.mantenimiento_movimientos`)).rows[0].m;
    const maxSvmId = (await pool.query(`SELECT COALESCE(MAX(id), 0)::int AS m FROM public.stock_ventas_movimientos`)).rows[0].m;
    const maxZqId = (await pool.query(`SELECT COALESCE(MAX(id), 0)::int AS m FROM public.zebra_print_queue`)).rows[0].m;

    try {
        console.log('=== CASO 1: Mix de Fer (#450 MFSSPx5) — Opciones de Lote + Reimpresión desde Historial ===');
        const opFer = await callCtrl(mant.obtenerOpcionesLoteMantenimiento, { query: { movimiento_id: '450' } });
        assert.strictEqual(opFer.status, 200);
        assert.strictEqual(opFer.body.success, true);
        assert.strictEqual(opFer.body.articulo_destino.numero, 'MFSSPx5');
        assert.strictEqual(opFer.body.sin_datos_etiqueta, true, 'MFSSPx5 ingresó sin etiqueta');
        const codsFer = opFer.body.opciones.map(o => o.codigo);
        console.log('  Opciones detectadas MFSSPx5:', codsFer.join(', '), '| recomendado:', opFer.body.lote_recomendado);
        assert.ok(codsFer.includes('LM-0450'), 'Debe incluir LM-0450');
        assert.ok(codsFer.some(c => /^L-\d+$/.test(c)), 'Debe incluir lotes de carro (L-XXXX)');

        // Imprimir etiqueta Artículo + Lote en Modo Laboratorio
        const impFer = await callCtrl(mant.imprimirEtiquetaLiberacion, {
            body: {
                movimiento_id: 450,
                articulo_numero: 'MFSSPx5',
                cantidad: 1,
                modo_impresion: 'ARTICULO_Y_LOTE',
                lote: 'LM-0450',
                incluir_fechas: false
            }
        });
        assert.strictEqual(impFer.status, 200);
        assert.strictEqual(impFer.body.success, true);
        assert.strictEqual(impFer.body.lote_guardado, 'LM-0450');
        assert.strictEqual(impFer.body.print_result.mode, 'BLOQUEADA_LABORATORIO');

        const zqFer = (await pool.query(
            `SELECT estado, descripcion, zpl_payload FROM public.zebra_print_queue WHERE id > $1 ORDER BY id DESC LIMIT 1`,
            [maxZqId]
        )).rows[0];
        assert.ok(zqFer, 'Debe existir job simulado en zebra_print_queue');
        assert.strictEqual(zqFer.estado, 'BLOQUEADA_LABORATORIO');
        assert.ok(zqFer.zpl_payload.includes('MFSSPx5') && zqFer.zpl_payload.includes('2589631453'), 'ZPL debe incluir MFSSPx5 y 2589631453');
        assert.ok(zqFer.zpl_payload.includes('LM-0450'), 'ZPL debe incluir código de barras del lote LM-0450');

        const mov450Post = (await pool.query(`SELECT observaciones FROM public.mantenimiento_movimientos WHERE id = 450`)).rows[0];
        assert.ok(mov450Post.observaciones.includes('[Lote: LM-0450]'), 'Debe persistir [Lote: LM-0450] en #450');

        const histRes = await callCtrl(mant.getHistorialMantenimiento, { query: { limit: '10', ocultar_anulados: 'true' } });
        const h450 = histRes.body.find(r => r.id === 450);
        assert.ok(h450 && h450.lote_asignado === 'LM-0450', 'Historial debe exponer lote_asignado LM-0450');
        console.log('  ✅ CASO 1 OK (ZPL MFSSPx5 + LM-0450 simulado y persistido en Historial)');

        console.log('\n=== CASO 2: Nuez de Matías (#448 NMELCHx10 -> #447 -> NMELCHx5 Lote L4BCZHQ3) ===');
        const opMat = await callCtrl(mant.obtenerOpcionesLoteMantenimiento, {
            query: { movimiento_id: '448', articulo_destino: 'NMELCHx5' }
        });
        assert.strictEqual(opMat.status, 200);
        assert.strictEqual(opMat.body.lote_recomendado, 'L4BCZHQ3', 'Debe recomendar L4BCZHQ3 (cruzado de 2E1C36BB)');
        assert.strictEqual(opMat.body.es_reenvasado_distinto, true);
        assert.strictEqual(opMat.body.cantidad_destino_sugerida, 1, '0.500 u. NMELCHx10 (10kg) -> 1 u. NMELCHx5 (5kg)');
        console.log('  Opciones NMELCHx10->NMELCHx5:', opMat.body.opciones.map(o => o.codigo).join(', '), '| recomendado:', opMat.body.lote_recomendado);

        // 2a. Revertir liberación #448
        const rev448 = await callCtrl(mant.revertirMovimiento, { body: { id_movimiento: 448, usuario: '7' } });
        assert.strictEqual(rev448.status, 200);
        assert.strictEqual(rev448.body.success, true);
        assert.strictEqual(rev448.body.mov_origen_reabierto_id, 447, 'Debe reabrir #447');

        const n10Mid = (await pool.query(
            `SELECT stock_consolidado, stock_mantenimiento FROM public.stock_real_consolidado WHERE articulo_numero = 'NMELCHx10'`
        )).rows[0];
        assert.strictEqual(Number(n10Mid.stock_consolidado), 0, 'NMELCHx10.stock_consolidado debe volver a 0');
        assert.strictEqual(Number(n10Mid.stock_mantenimiento), 0.5, 'NMELCHx10.stock_mantenimiento debe volver a 0.5');

        const stkMantRes = await callCtrl(mant.getStockMantenimiento, { query: {} });
        assert.ok(stkMantRes.body.some(r => r.id === 447), '#447 debe reaparecer activo en getStockMantenimiento');
        console.log('  ✅ 2a Reversión #448 OK: NMELCHx10 0.00 / mant 0.500, #447 visible nuevamente en Mesa');

        // 2b. Re-liberar #447 reenvasando a NMELCHx5 con lote L4BCZHQ3
        const libNew = await callCtrl(mant.liberarStock, {
            body: {
                movimiento_id: 447,
                cliente_id: '504',
                articulo_origen: 'NMELCHx10',
                articulo_destino: 'NMELCHx5',
                cantidad: 0.5,
                cantidad_destino: 1,
                lote: 'L4BCZHQ3',
                observaciones: 'Saneamiento reenvasado nuez 5kg',
                responsable: '7'
            }
        });
        assert.strictEqual(libNew.status, 200);
        assert.strictEqual(libNew.body.success, true);
        assert.strictEqual(libNew.body.articulo_destino, 'NMELCHx5');
        assert.strictEqual(libNew.body.cantidad_destino, 1);

        const n10End = (await pool.query(
            `SELECT stock_consolidado, stock_mantenimiento FROM public.stock_real_consolidado WHERE articulo_numero = 'NMELCHx10'`
        )).rows[0];
        const n5End = (await pool.query(
            `SELECT stock_consolidado, stock_mantenimiento FROM public.stock_real_consolidado WHERE articulo_numero = 'NMELCHx5'`
        )).rows[0];
        assert.strictEqual(Number(n10End.stock_consolidado), 0, 'NMELCHx10 consolidado debe quedar en 0.00');
        assert.strictEqual(Number(n10End.stock_mantenimiento), 0, 'NMELCHx10 mantenimiento debe quedar en 0.000');
        assert.strictEqual(Number(n5End.stock_consolidado), 3, 'NMELCHx5 consolidado debe subir exactamente 2.00 -> 3.00');

        const impMat = await callCtrl(mant.imprimirEtiquetaLiberacion, {
            body: {
                movimiento_id: libNew.body.liberacion_id,
                articulo_numero: 'NMELCHx5',
                cantidad: 1,
                modo_impresion: 'ARTICULO_Y_LOTE',
                lote: 'L4BCZHQ3'
            }
        });
        assert.strictEqual(impMat.status, 200);
        const zqMat = (await pool.query(
            `SELECT zpl_payload FROM public.zebra_print_queue WHERE id > $1 ORDER BY id DESC LIMIT 1`,
            [maxZqId]
        )).rows[0];
        assert.ok(zqMat.zpl_payload.includes('NMELCHx5') && zqMat.zpl_payload.includes('2569478523') && zqMat.zpl_payload.includes('L4BCZHQ3'));
        console.log('  ✅ 2b Reenvasado #447 -> NMELCHx5 OK: NMELCHx10=0.00/0.000, NMELCHx5=3.00 (+1.00), ZPL L4BCZHQ3 OK');

        // 2c. Verificar que revertir una liberación REENVASADA descuenta correctamente NMELCHx5 (no NMELCHx10)
        const revNew = await callCtrl(mant.revertirMovimiento, { body: { id_movimiento: libNew.body.liberacion_id, usuario: '7' } });
        assert.strictEqual(revNew.status, 200);
        const n5AfterRev = (await pool.query(
            `SELECT stock_consolidado FROM public.stock_real_consolidado WHERE articulo_numero = 'NMELCHx5'`
        )).rows[0];
        const n10AfterRev = (await pool.query(
            `SELECT stock_consolidado, stock_mantenimiento FROM public.stock_real_consolidado WHERE articulo_numero = 'NMELCHx10'`
        )).rows[0];
        assert.strictEqual(Number(n5AfterRev.stock_consolidado), 2, 'Revertir reenvasado debe bajar NMELCHx5 3.00 -> 2.00');
        assert.strictEqual(Number(n10AfterRev.stock_consolidado), 0, 'NMELCHx10 no debe quedar negativo');
        assert.strictEqual(Number(n10AfterRev.stock_mantenimiento), 0.5, 'NMELCHx10 mantenimiento debe volver a 0.5');
        console.log('  ✅ 2c Reversión de reenvasado OK: NMELCHx5=2.00, NMELCHx10=0.00/mant 0.500');
    } finally {
        // Restaurar exactamente el snapshot previo de etiquetas_pruebas
        await pool.query(`DELETE FROM public.mantenimiento_movimientos WHERE id > $1`, [maxMovId]);
        await pool.query(`DELETE FROM public.stock_ventas_movimientos WHERE id > $1`, [maxSvmId]);
        await pool.query(`DELETE FROM public.zebra_print_queue WHERE id > $1`, [maxZqId]);
        for (const m of snapMovs) {
            await pool.query(
                `UPDATE public.mantenimiento_movimientos SET estado = $1, observaciones = $2 WHERE id = $3`,
                [m.estado, m.observaciones, m.id]
            );
        }
        for (const s of snapSrc) {
            await pool.query(
                `UPDATE public.stock_real_consolidado
                 SET stock_ajustes = $1, stock_consolidado = $2, stock_mantenimiento = $3, ultima_actualizacion = $4
                 WHERE articulo_numero = $5`,
                [s.stock_ajustes, s.stock_consolidado, s.stock_mantenimiento, s.ultima_actualizacion, s.articulo_numero]
            );
        }
    }

    const postR0 = (await pool.query(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final), 0)::numeric(18,4) AS sum_p FROM public.bunker_lista_articulos WHERE lista_id <> 8`
    )).rows[0];
    assert.strictEqual(postR0.cnt, preR0.cnt, 'Regla N° 0 COUNT intacto');
    assert.strictEqual(postR0.sum_p, preR0.sum_p, 'Regla N° 0 SUM intacto');
    console.log(`\n🎉 VERIFICACIÓN COMPLETA EXITOSA — Regla N° 0 intacta (COUNT=${postR0.cnt}, SUM=${postR0.sum_p}).`);
    await pool.end();
}

run().catch(e => {
    console.error('❌ FALLO:', e);
    process.exit(1);
});
