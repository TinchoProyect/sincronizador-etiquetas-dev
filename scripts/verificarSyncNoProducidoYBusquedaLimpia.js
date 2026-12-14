#!/usr/bin/env node
/**
 * Verificación Integral en Laboratorio (`etiquetas_pruebas`):
 *  1. Sincronización bidireccional `no_producido_por_lambda` (triggers DB, fast-path read-only,
 *     alineación de los 6 fraccionados con receta activa, sin promover bultos cerrados/SQRx25/packs).
 *  2. Pruebas en transacción con ROLLBACK de triggers DB en ambos sentidos (`bunker_articulos` <->
 *     `stock_real_consolidado`), además de `actualizarProduccionLambda` y `BunkerService`.
 *  3. Limpieza del buscador (`LamdaBusqueda` + `obtenerArticulos()` + fallback de `articulos.js`):
 *     `MIX TR`, `MIX TR 1`, `1`, y 0 falsos positivos contra claves técnicas (`tratamiento`,
 *     `definicion`, `conformacion`, `familia_id`, `silencioso`).
 */
'use strict';

require('dotenv').config();
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'taKionga';
process.env.LAMDA_MODO_LABORATORIO = 'true';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { Pool } = require('pg');

const {
    FRACCIONADOS_CON_RECETA_ALINEABLES,
    TRIGGERS_ESPERADOS,
    asegurarSyncNoProducidoPorLambda
} = require('../src/shared/syncNoProducidoHelper');
const {
    construirTextoBusquedaArticulo,
    cumpleBusquedaLamda
} = require('../src/shared/busquedaArticuloHelper');
const {
    obtenerArticulos,
    actualizarProduccionLambda
} = require('../src/produccion/controllers/articulos');
const BunkerService = require('../src/logistica/services/bunkerService');

const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    database: 'etiquetas_pruebas',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'taKionga'
});

function esArticuloLinea3PuenteMix(art) {
    if (!art || art.solo_produccion_externa) return false;
    if (art.es_articulo_sugerido === true || art.tiene_ingrediente_compuesto === true) return true;
    const desc = (art.descripcion_generada || art.nombre || '').toUpperCase();
    if (desc.includes('PROD AP INTERNO') || desc.startsWith('MEZCLA ')) return true;
    if (Number(art.familia_id) === 42 && !desc.includes('PROD AP EXT')) return true;
    return false;
}

async function main() {
    console.log('==================================================================');
    console.log('🧪 VERIFICACIÓN SYNC no_producido_por_lambda + BUSCADOR LIMPIO');
    console.log('==================================================================');

    // 0. Verificar sintaxis JS de todos los archivos tocados
    const rootDir = path.resolve(__dirname, '..');
    const cjsFiles = [
        'src/shared/syncNoProducidoHelper.js',
        'src/shared/busquedaArticuloHelper.js',
        'src/produccion/controllers/articulos.js',
        'src/logistica/services/bunkerService.js',
        'src/logistica/js/bunker.js',
        'src/logistica/public/mobile/js/controllers/FotosDepositoController.js',
        'src/produccion/app.js',
        'src/logistica/app.js'
    ];
    const esmFiles = [
        'src/produccion/js/articulos.js',
        'src/produccion/js/carroPreparado.js'
    ];
    for (const rel of cjsFiles) {
        execSync(`node --check "${path.join(rootDir, rel)}"`, { stdio: 'pipe' });
    }
    for (const rel of esmFiles) {
        const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
        execSync('node --input-type=module --check', { input: src, stdio: ['pipe', 'pipe', 'pipe'] });
    }
    console.log(`✅ 0. Sintaxis JS válida en los ${cjsFiles.length + esmFiles.length} archivos.`);

    // 1. Ejecutar bootstrap idempotente de sync y verificar fast-path en 2ª llamada
    const res1 = await asegurarSyncNoProducidoPorLambda(pool);
    assert.strictEqual(res1.ok, true, '1ª llamada a asegurarSyncNoProducidoPorLambda debe devolver ok:true');
    const res2 = await asegurarSyncNoProducidoPorLambda(pool);
    assert.strictEqual(res2.ok, true, '2ª llamada debe devolver ok:true');
    assert.strictEqual(res2.fast_path, true, '2ª llamada debe usar fast_path:true (0 writes)');

    const trgRes = await pool.query(
        `SELECT t.tgname
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname IN ('bunker_articulos', 'stock_real_consolidado')
           AND NOT t.tgisinternal
           AND t.tgenabled <> 'D'
           AND t.tgname = ANY($1::text[])`,
        [TRIGGERS_ESPERADOS]
    );
    assert.strictEqual(trgRes.rows.length, 3, `Deben existir los 3 triggers activos (encontrados: ${trgRes.rows.map(r => r.tgname).join(', ')})`);
    console.log('✅ 1. Triggers DB activos y fast-path read-only verificado:', { primera: res1, segunda: res2 });

    // 2. Verificar estado alineado de los 6 fraccionados y preservación de SQRx25 / bultos / packs
    const chk6 = await pool.query(
        `SELECT ba.articulo_id, ba.no_producido_por_lambda AS ba_np, src.no_producido_por_lambda AS src_np
         FROM public.bunker_articulos ba
         JOIN public.stock_real_consolidado src ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
         WHERE ba.articulo_id = ANY($1::text[])
         ORDER BY ba.articulo_id`,
        [FRACCIONADOS_CON_RECETA_ALINEABLES]
    );
    assert.strictEqual(chk6.rows.length, 6, 'Deben existir los 6 fraccionados alineables');
    for (const row of chk6.rows) {
        assert.strictEqual(row.ba_np, false, `${row.articulo_id} debe tener ba.no_producido_por_lambda=false`);
        assert.strictEqual(row.src_np, false, `${row.articulo_id} debe tener src.no_producido_por_lambda=false`);
    }

    const chkSqr = await pool.query(
        `SELECT src.no_producido_por_lambda AS src_np
         FROM public.stock_real_consolidado src
         WHERE src.articulo_numero = 'SQRx25'`
    );
    assert.strictEqual(chkSqr.rows[0]?.src_np, true, 'SQRx25 debe conservar src.no_producido_por_lambda=true');

    const chkContradictorios = await pool.query(`
        SELECT ba.articulo_id
        FROM public.bunker_articulos ba
        JOIN public.stock_real_consolidado src ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
        WHERE COALESCE(ba.no_producido_por_lambda, false) = false
          AND COALESCE(ba.modo_abastecimiento, 'AUTO') <> 'COMPRA_DIRECTA'
          AND COALESCE(src.no_producido_por_lambda, false) = true
          AND EXISTS (
              SELECT 1 FROM public.recetas r
              JOIN public.receta_ingredientes ri ON ri.receta_id = r.id
              WHERE UPPER(BTRIM(r.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
          )
          AND NOT (
              COALESCE(ba.kilos_unidad, src.kilos_unidad, 0) >= 20
              AND NOT EXISTS (
                  SELECT 1 FROM public.recetas r2
                  JOIN public.receta_ingredientes ri2 ON ri2.receta_id = r2.id
                  JOIN public.ingredientes i2 ON i2.id = ri2.ingrediente_id
                  WHERE UPPER(BTRIM(r2.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
                    AND COALESCE(i2.es_insumo, false) = true
              )
          )
    `);
    assert.strictEqual(chkContradictorios.rows.length, 0, 'No debe quedar ningún fraccionado contradictorio');
    console.log('✅ 2. Los 6 fraccionados con receta alineados en false; SQRx25 preservado en true.');

    // 3. Pruebas bidireccionales de triggers en transacción con ROLLBACK
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // Sentido A: bunker_articulos -> stock_real_consolidado
        await client.query(`UPDATE public.bunker_articulos SET no_producido_por_lambda = true WHERE articulo_id = 'MFSTx1'`);
        let rSrc = await client.query(`SELECT no_producido_por_lambda FROM public.stock_real_consolidado WHERE articulo_numero = 'MFSTx1'`);
        assert.strictEqual(rSrc.rows[0].no_producido_por_lambda, true, 'Trigger BA->SRC debe propagar true');

        await client.query(`UPDATE public.bunker_articulos SET no_producido_por_lambda = false WHERE articulo_id = 'MFSTx1'`);
        rSrc = await client.query(`SELECT no_producido_por_lambda FROM public.stock_real_consolidado WHERE articulo_numero = 'MFSTx1'`);
        assert.strictEqual(rSrc.rows[0].no_producido_por_lambda, false, 'Trigger BA->SRC debe propagar false');

        // Sentido B: stock_real_consolidado -> bunker_articulos
        await client.query(`UPDATE public.stock_real_consolidado SET no_producido_por_lambda = true WHERE articulo_numero = 'MFSTx1'`);
        let rBa = await client.query(`SELECT no_producido_por_lambda FROM public.bunker_articulos WHERE articulo_id = 'MFSTx1'`);
        assert.strictEqual(rBa.rows[0].no_producido_por_lambda, true, 'Trigger SRC->BA debe propagar true');

        await client.query(`UPDATE public.stock_real_consolidado SET no_producido_por_lambda = false WHERE articulo_numero = 'MFSTx1'`);
        rBa = await client.query(`SELECT no_producido_por_lambda FROM public.bunker_articulos WHERE articulo_id = 'MFSTx1'`);
        assert.strictEqual(rBa.rows[0].no_producido_por_lambda, false, 'Trigger SRC->BA debe propagar false');

        // Verificar crearArticuloCanonico en rama UPDATE (no_producido_por_lambda)
        const baMfst = await client.query(`SELECT * FROM public.bunker_articulos WHERE articulo_id = 'MFSTx1'`);
        const rowMfst = baMfst.rows[0];
        await BunkerService.crearArticuloCanonico(client, {
            articulo_id: 'MFSTx1',
            familia_id: rowMfst.familia_id,
            descripcion: rowMfst.descripcion,
            descripcion_generada: rowMfst.descripcion_generada,
            kilos_unidad: Number(rowMfst.kilos_unidad),
            costo_base: Number(rowMfst.costo_base),
            porcentaje_iva: Number(rowMfst.porcentaje_iva),
            no_producido_por_lambda: true,
            propiedades_dinamicas: rowMfst.propiedades_dinamicas
        });
        const chkCanonBa = await client.query(`SELECT no_producido_por_lambda FROM public.bunker_articulos WHERE articulo_id = 'MFSTx1'`);
        const chkCanonSrc = await client.query(`SELECT no_producido_por_lambda FROM public.stock_real_consolidado WHERE articulo_numero = 'MFSTx1'`);
        assert.strictEqual(chkCanonBa.rows[0].no_producido_por_lambda, true, 'crearArticuloCanonico debe actualizar ba.no_producido_por_lambda');
        assert.strictEqual(chkCanonSrc.rows[0].no_producido_por_lambda, true, 'crearArticuloCanonico debe actualizar src.no_producido_por_lambda');

        await client.query('ROLLBACK');
    } finally {
        client.release();
    }

    // Probar actualizarProduccionLambda (round-trip true -> false)
    const updTrue = await actualizarProduccionLambda('MFSTx1', true);
    assert.strictEqual(updTrue.success, true);
    assert.strictEqual(updTrue.sincronizado_bunker, true);
    let chkPair = await pool.query(`
        SELECT ba.no_producido_por_lambda AS ba_np, src.no_producido_por_lambda AS src_np
        FROM public.bunker_articulos ba
        JOIN public.stock_real_consolidado src ON src.articulo_numero = ba.articulo_id
        WHERE ba.articulo_id = 'MFSTx1'
    `);
    assert.strictEqual(chkPair.rows[0].ba_np, true);
    assert.strictEqual(chkPair.rows[0].src_np, true);

    const updFalse = await actualizarProduccionLambda('MFSTx1', false);
    assert.strictEqual(updFalse.success, true);
    chkPair = await pool.query(`
        SELECT ba.no_producido_por_lambda AS ba_np, src.no_producido_por_lambda AS src_np
        FROM public.bunker_articulos ba
        JOIN public.stock_real_consolidado src ON src.articulo_numero = ba.articulo_id
        WHERE ba.articulo_id = 'MFSTx1'
    `);
    assert.strictEqual(chkPair.rows[0].ba_np, false);
    assert.strictEqual(chkPair.rows[0].src_np, false);
    console.log('✅ 3. Triggers bidireccionales (ROLLBACK), crearArticuloCanonico y actualizarProduccionLambda verificados.');

    // 4. Pruebas de búsqueda real con obtenerArticulos() + LamdaBusqueda + fallback de articulos.js
    const todos = await obtenerArticulos(null, null);
    const l2SoloProd = todos.filter(a => !esArticuloLinea3PuenteMix(a) && a.no_producido_por_lambda === false);

    const resMixTr = l2SoloProd.filter(a => cumpleBusquedaLamda(a, 'MIX TR')).map(a => a.numero);
    for (const esperado of ['MFSTx1', 'MFSTx2', 'MFSTx5', 'MFSTx300', 'EMB-AI7OIK', 'MCTX300', 'MCTX5']) {
        assert(resMixTr.includes(esperado), `'MIX TR' (L2 Solo Prod) debe incluir ${esperado} (obtuvo: ${resMixTr.join(', ')})`);
    }
    for (const ruido of ['MFSx1', 'MFSx2', 'MFSx5', 'MFSPX1', 'MFSPx5', 'MFSSPx1', 'MSX1', 'MSx5']) {
        assert(!resMixTr.includes(ruido), `'MIX TR' NO debe incluir ${ruido}`);
    }

    const resMixTr1 = l2SoloProd.filter(a => cumpleBusquedaLamda(a, 'MIX TR 1')).map(a => a.numero);
    assert(resMixTr1.includes('MFSTx1'), `'MIX TR 1' debe incluir MFSTx1 (obtuvo: ${resMixTr1.join(', ')})`);
    for (const exc of ['MFSTx2', 'MFSTx5', 'MFSTx300', 'MFST10x300', 'MFSx1', 'MFSPX1', 'MFSSPx1']) {
        assert(!resMixTr1.includes(exc), `'MIX TR 1' NO debe incluir ${exc}`);
    }

    const resSoloUnoMfst = l2SoloProd
        .filter(a => a.numero.startsWith('MFST') && cumpleBusquedaLamda(a, '1'))
        .map(a => a.numero);
    assert.deepStrictEqual(resSoloUnoMfst, ['MFSTx1'], `Búsqueda '1' sobre MFST* L2 debe devolver únicamente ['MFSTx1'], obtuvo: ${JSON.stringify(resSoloUnoMfst)}`);

    const mfst1Obj = todos.find(a => a.numero === 'MFSTx1');
    const mfs2Obj = todos.find(a => a.numero === 'MFSx2');
    for (const claveTecnica of ['tratamiento', 'definicion', 'conformacion', 'familia_id', 'silencioso']) {
        assert(!cumpleBusquedaLamda(mfst1Obj, claveTecnica), `MFSTx1 no debe matchear clave técnica '${claveTecnica}'`);
        assert(!cumpleBusquedaLamda(mfs2Obj, claveTecnica), `MFSx2 no debe matchear clave técnica '${claveTecnica}'`);
    }

    // Verificar también que obtenerTextoBusquedaArticulo en src/produccion/js/articulos.js no usa JSON.stringify ni .eje
    const artJsSrc = fs.readFileSync(path.join(rootDir, 'src/produccion/js/articulos.js'), 'utf8');
    const fnMatch = artJsSrc.match(/window\.obtenerTextoBusquedaArticulo\s*=\s*function[\s\S]*?\n\};/);
    assert(fnMatch, 'Debe existir window.obtenerTextoBusquedaArticulo en src/produccion/js/articulos.js');
    assert(!fnMatch[0].includes('JSON.stringify'), 'obtenerTextoBusquedaArticulo en src/produccion/js/articulos.js no debe usar JSON.stringify');
    assert(!fnMatch[0].includes('.eje'), 'obtenerTextoBusquedaArticulo en src/produccion/js/articulos.js no debe indexar .eje');
    const textoLimpioMfst1 = construirTextoBusquedaArticulo(mfst1Obj);
    assert(!textoLimpioMfst1.includes('tratamiento') && !textoLimpioMfst1.includes('familia_id'),
        `Corpus limpio no debe contener claves técnicas: ${textoLimpioMfst1}`);

    console.log('✅ 4. Buscador limpio verificado:', {
        mix_tr_L2: resMixTr,
        mix_tr_1_L2: resMixTr1,
        uno_en_mfst: resSoloUnoMfst
    });
    console.log('🎉 TODAS LAS VERIFICACIONES PASARON.');
}

main()
    .catch(err => {
        console.error('❌ ERROR EN VERIFICACIÓN:', err);
        process.exitCode = 1;
    })
    .finally(async () => {
        await pool.end().catch(() => {});
        const prodPool = require('../src/produccion/config/database');
        if (prodPool && typeof prodPool.end === 'function') {
            await prodPool.end().catch(() => {});
        }
    });
