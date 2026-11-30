#!/usr/bin/env node
/**
 * Verificación Integral Bloqueante — Arquitectura Pizarra + Radar + LamdaBusqueda + LDN
 * ------------------------------------------------------------------------------------
 * Corre 100% sobre `etiquetas_pruebas` con todas las pruebas de escritura encapsuladas
 * en `BEGIN ... ROLLBACK` / `SAVEPOINT` (0 mutaciones comerciales persistidas).
 */
'use strict';

require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');
const { Pool } = require('pg');

try {
    require('canvas');
} catch (_) {
    const canvasPath = require.resolve('canvas');
    require.cache[canvasPath] = {
        id: canvasPath,
        filename: canvasPath,
        loaded: true,
        exports: { createCanvas: () => ({}), loadImage: async () => ({}) }
    };
}

const helper = require('../src/shared/busquedaArticuloHelper');
const {
    construirIndiceClasificacionLdn,
    cargarIndiceClasificacionLdn,
    clasificarArticuloLdn
} = require('../src/shared/clasificadorLdnService');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');
const sustSvc = require('../src/produccion/services/sustitucionRecetaIngredienteService');
const { obtenerIngredientes } = require('../src/produccion/controllers/ingredientes');
const BunkerService = require('../src/logistica/services/bunkerService');
const nodosGobernanzaService = require('../src/produccion/services/nodosGobernanzaEscalableService');
const nodosBarrialesService = require('../src/produccion/services/nodosBarrialesService');
const presupuestosController = require('../src/presupuestos/controllers/presupuestos');

const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    database: 'etiquetas_pruebas',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'taKionga'
});

const normSku = (s) => String(s || '').trim().toUpperCase();

async function main() {
    console.log('🧪 Iniciando verificación de Arquitectura Quirúrgica sobre etiquetas_pruebas...');
    const rootDir = path.resolve(__dirname, '..');

    // =========================================================================
    // 1. Fin de ceguera B2B en FULL_GRAPH + Paridad con previsualizar + Protección LDN 1
    // =========================================================================
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 1A. Simular exactamente el reemplazo #59 -> #35 en Mix #30
        const pv = await sustSvc.previsualizarSustitucion(client, {
            origen_ingrediente_id: 59,
            destino_ingrediente_id: 35,
            selecciones: { mix_ids: [30], receta_ingredientes_ids: [] },
            modo_colision: 'SUMAR'
        });
        const ap = await sustSvc.aplicarSustitucion(client, {
            origen_ingrediente_id: 59,
            destino_ingrediente_id: 35,
            selecciones: { mix_ids: [30], receta_ingredientes_ids: [] },
            modo_colision: 'SUMAR'
        }, { client, operador: 'test_arq' });

        assert.strictEqual(ap.ok, true);
        assert(ap.circuitos_pizarra && ap.circuitos_pizarra.ldn_principal === 3, 'circuitos_pizarra debe indicar ldn_principal = 3');
        assert.deepStrictEqual(ap.circuitos_pizarra.mix_ids, [30], 'circuitos_pizarra.mix_ids debe contener [30]');

        const skus30 = ap.skus_comerciales_afectados.map(normSku);
        assert.strictEqual(skus30.length, 5, `Mix #30 debe afectar 5 SKUs comerciales, obtuvo ${skus30.join(', ')}`);
        const skus30Set = new Set(skus30);

        const radarPost = await costosGrafoService.auditarParidadPadron(client, {});
        const filas30RadarAct = radarPost.divergencias.listas_b2b.filter(
            l => skus30Set.has(normSku(l.articulo_numero)) && l.disponible === true
        );
        assert.strictEqual(
            filas30RadarAct.length,
            pv.impacto_comercial_solo_lectura.listas_b2b_activas_count,
            `Paridad 1-a-1 fallida: previsualizar=${pv.impacto_comercial_solo_lectura.listas_b2b_activas_count} vs FULL_GRAPH=${filas30RadarAct.length}`
        );

        // 1B. SAVEPOINT con Lista 8 (NODOS) + nodos_articulos_catalogo + 3 ofertas (18 activas, 1 Base, 3 Ofertas)
        await client.query('SAVEPOINT sp_nodos_30');
        const listaNodosRes = await client.query(`SELECT id FROM public.bunker_listas_precios WHERE COALESCE(canal_comercial, 'MAYORISTA') = 'NODOS' ORDER BY id ASC LIMIT 1`);
        const lista8Id = listaNodosRes.rows[0]?.id || 8;
        await client.query(`
            INSERT INTO public.bunker_lista_articulos (lista_id, articulo_numero, margen_ganancia, costo_base_sobrescrito, costo_tiempo, iva, precio_final, modo_calculo, modo_iva, disponible, mano_obra_activa)
            VALUES ($1, 'MFSx1', 25, 5802.64, 500, 21, 9482, 'AUTOMATIC', 'COMPLETO', true, true)
            ON CONFLICT (lista_id, articulo_numero) DO UPDATE SET
                costo_base_sobrescrito = 5802.64,
                precio_final = 9482,
                disponible = true,
                modo_calculo = 'AUTOMATIC'
        `, [lista8Id]);

        await client.query(`
            INSERT INTO public.nodos_articulos_catalogo (
                sku_nodo, nombre_publico, categoria_familiar, presentacion_etiqueta, flujo_lamda, origen_tipo,
                ingrediente_origen_id, articulo_bunker_origen_codigo, kilos_unidad, insumo_envase_id, cantidad_envases_unidad,
                costo_insumo_kg, costo_insumo_fraccion, costo_envase_aplicado, costo_mano_obra_aplicado,
                margen_lamda_pct, iva_pct, costo_puro_total, precio_base_nodo_neto, precio_base_nodo_final,
                margen_sugerido_gestor_pct, precio_sugerido_vecino, activo, estado
            ) VALUES (
                'MFSx1', 'Mix F/SCOS Con Pasas x 1kg', 'Frutos Secos', 'Bolsa 1kg', 3, 'INGREDIENTE',
                149, 'MFSx1', 1.0, 178, 1,
                5727.19, 5727.19, 75.45, 583.33,
                23.0, 21.0, 6385.97, 7836.36, 9482,
                28.0, 12137, true, 'APROBADO'
            )
            ON CONFLICT (sku_nodo) DO UPDATE SET
                ingrediente_origen_id = 149,
                costo_insumo_kg = 5727.19,
                costo_insumo_fraccion = 5727.19,
                costo_puro_total = 6385.97,
                precio_base_nodo_neto = 7836.36,
                precio_base_nodo_final = 9482,
                activo = true
        `);
        const catIdMfs1 = (await client.query(`SELECT id FROM public.nodos_articulos_catalogo WHERE sku_nodo = 'MFSx1'`)).rows[0].id;
        const nodosMaestroRes = await client.query(`SELECT id FROM public.nodos_maestro WHERE activo = true ORDER BY id ASC LIMIT 3`);
        assert(nodosMaestroRes.rows.length >= 1, 'Se requiere al menos 1 nodo activo en nodos_maestro para probar ofertas Nodos');
        for (const nm of nodosMaestroRes.rows) {
            await client.query(`
                INSERT INTO public.nodos_ofertas_gestor (
                    nodo_id, articulo_catalogo_id, precio_base_nodo_snapshot,
                    margen_gestor_pct, precio_venta_vecino, ganancia_unitaria_gestor,
                    habilitado_lamda, publicado_tienda
                ) VALUES ($1, $2, 9482, 28, 12137, 2088, true, true)
                ON CONFLICT (nodo_id, articulo_catalogo_id) DO UPDATE SET
                    precio_base_nodo_snapshot = 9482,
                    margen_gestor_pct = 28,
                    precio_venta_vecino = 12137,
                    ganancia_unitaria_gestor = 2088,
                    habilitado_lamda = true
            `, [nm.id, catIdMfs1]);
        }

        const simNodos30 = await costosGrafoService.simularCascada(client, { tipo: 'FULL_GRAPH' }, {
            articulos_incluidos: skus30,
            incluir_canal_nodos: true,
            solo_listas_activas: true
        });
        const esperadasActivas = pv.impacto_comercial_solo_lectura.listas_b2b_activas_count + 1; // +1 Lista 8 recién activada
        assert.strictEqual(simNodos30.cambios.listas_b2b.length, esperadasActivas, `Con Lista 8 activa se esperaban ${esperadasActivas} filas (ej. 18), obtuvo ${simNodos30.cambios.listas_b2b.length}`);
        assert.strictEqual(simNodos30.cambios.catalogo_nodos.length, 1, 'Debe detectar 1 Base Nodos (MFSx1)');
        assert.strictEqual(simNodos30.cambios.ofertas_nodos.length, nodosMaestroRes.rows.length, `Debe detectar ${nodosMaestroRes.rows.length} ofertas Nodos`);
        const alertMfs1 = simNodos30.alertas_ganancia_baja.find(a => a.articulo_numero === 'MFSx1' && Number(a.lista_id) === 1);
        if (alertMfs1) {
            assert.notStrictEqual(
                alertMfs1.ganancia_real_nueva,
                alertMfs1.ganancia_real_actual,
                'Ganancia real proyectada de MFSx1 debe recalcularse con el costo y precio nuevo (antes empataba por ceguera B2B)'
            );
        }
        await client.query('ROLLBACK TO SAVEPOINT sp_nodos_30');

        // 1C. SAVEPOINT protección LDN 1: costo_base_sobrescrito manual en bulto directo NO se pisa en FULL_GRAPH
        await client.query('SAVEPOINT sp_ldn1_guard');
        await client.query(`
            UPDATE public.bunker_lista_articulos
            SET costo_base_sobrescrito = 9999.00,
                modo_calculo = 'AUTOMATIC'
            WHERE articulo_numero = 'MFBX18' AND lista_id = 1
        `);
        const simLdn1Probe = await costosGrafoService.simularCascada(client, { tipo: 'FULL_GRAPH' }, {
            articulos_incluidos: ['MFBX18']
        });
        const rowMfbProbe = simLdn1Probe.cambios.listas_b2b.find(l => l.articulo_numero === 'MFBX18' && Number(l.lista_id) === 1);
        assert(rowMfbProbe && Number(rowMfbProbe.precio_nuevo) > 200000,
            `LDN 1 MFBX18 debe respetar costo_base_sobrescrito=9999.00/kg en FULL_GRAPH (obtuvo precio_nuevo=${rowMfbProbe?.precio_nuevo})`);
        await client.query(`
            UPDATE public.bunker_lista_articulos
            SET precio_final = $1
            WHERE articulo_numero = 'MFBX18' AND lista_id = 1
        `, [rowMfbProbe.precio_nuevo]);
        const simLdn1 = await costosGrafoService.simularCascada(client, { tipo: 'FULL_GRAPH' }, {
            articulos_incluidos: ['MFBX18']
        });
        const rowMfb = simLdn1.cambios.listas_b2b.find(l => l.articulo_numero === 'MFBX18' && Number(l.lista_id) === 1);
        assert(!rowMfb || Math.abs(Number(rowMfb.diff_precio)) < 0.01,
            `LDN 1 MFBX18 con costo_base_sobrescrito manual NO debe ser pisado en FULL_GRAPH (obtuvo diff=${rowMfb?.diff_precio})`);
        await client.query('ROLLBACK TO SAVEPOINT sp_ldn1_guard');
        console.log(`✅ 1. Fin ceguera B2B en FULL_GRAPH (paridad=${filas30RadarAct.length} filas + Nodos + protección LDN 1): OK`);

        // =========================================================================
        // 2. Whitelist estricta articulos_incluidos en aplicarCascada (0 mutaciones fuera del foco)
        // =========================================================================
        await client.query('SAVEPOINT sp_whitelist_zero');
        const resFailClosed = await costosGrafoService.aplicarCascada(client, { tipo: 'FULL_GRAPH' }, {
            articulos_incluidos: [],
            omitir_b2b_sync: true
        });
        assert.strictEqual(resFailClosed.resumen.listas_modificadas, 0, 'articulos_incluidos=[] debe aplicar 0 listas');
        assert.strictEqual(resFailClosed.resumen.articulos_modificados, 0, 'articulos_incluidos=[] debe aplicar 0 artículos');
        await client.query('ROLLBACK TO SAVEPOINT sp_whitelist_zero');

        const snapshotFuera = async () => {
            const [artR, laR, ingR, catR, ofeR] = await Promise.all([
                client.query(`SELECT md5(string_agg(articulo_id || ':' || COALESCE(costo_base::text, ''), '|' ORDER BY articulo_id)) AS h FROM public.bunker_articulos WHERE UPPER(BTRIM(articulo_id)) <> ALL($1::text[])`, [skus30]),
                client.query(`SELECT md5(string_agg(id::text || ':' || COALESCE(precio_final::text, '') || ':' || COALESCE(costo_base_sobrescrito::text, ''), '|' ORDER BY id)) AS h FROM public.bunker_lista_articulos WHERE UPPER(BTRIM(articulo_numero)) <> ALL($1::text[])`, [skus30]),
                client.query(`SELECT md5(string_agg(id::text || ':' || COALESCE(costo_patron::text, ''), '|' ORDER BY id)) AS h FROM public.ingredientes`),
                client.query(`SELECT md5(COALESCE(string_agg(id::text || ':' || COALESCE(precio_base_nodo_final::text, ''), '|' ORDER BY id), '')) AS h FROM public.nodos_articulos_catalogo WHERE UPPER(BTRIM(sku_nodo)) <> ALL($1::text[])`, [skus30]),
                client.query(`SELECT md5(COALESCE(string_agg(og.id::text || ':' || COALESCE(og.precio_venta_vecino::text, ''), '|' ORDER BY og.id), '')) AS h FROM public.nodos_ofertas_gestor og JOIN public.nodos_articulos_catalogo nac ON nac.id = og.articulo_catalogo_id WHERE UPPER(BTRIM(nac.sku_nodo)) <> ALL($1::text[])`, [skus30])
            ]);
            return {
                art: artR.rows[0].h,
                la: laR.rows[0].h,
                ing: ingR.rows[0].h,
                cat: catR.rows[0].h,
                ofe: ofeR.rows[0].h
            };
        };

        const hashesAntes = await snapshotFuera();
        await client.query('SAVEPOINT sp_whitelist_apply');
        const resApplyWL = await costosGrafoService.aplicarCascada(client, { tipo: 'FULL_GRAPH' }, {
            articulos_incluidos: skus30,
            solo_listas_activas: true,
            incluir_canal_nodos: true,
            omitir_b2b_sync: true
        });
        assert.strictEqual(resApplyWL.ok, true);
        assert.strictEqual(resApplyWL.resumen.listas_modificadas, pv.impacto_comercial_solo_lectura.listas_b2b_activas_count);
        const hashesDespues = await snapshotFuera();
        assert.deepStrictEqual(hashesDespues, hashesAntes, 'aplicarCascada con articulos_incluidos NO debe mutar ningún registro ajeno fuera del foco');

        // También verificar que los SKUs del foco sí cerraron sus listas activas a 0 diff
        const postWL = await costosGrafoService.simularCascada(client, { tipo: 'FULL_GRAPH' }, {
            articulos_incluidos: skus30,
            solo_listas_activas: true
        });
        assert.strictEqual(postWL.cambios.listas_b2b.length, 0, 'Después de aplicar whitelist, las listas activas del foco deben quedar en 0 desfases');
        await client.query('ROLLBACK TO SAVEPOINT sp_whitelist_apply');

        // 2B. Verificar protección Nodos (sincronizarCatalogoNodoDesdeBunker preserva margen y guarda precio_venta_vecino_anterior)
        await client.query('SAVEPOINT sp_nodos_sync_direct');
        await client.query(`
            INSERT INTO public.bunker_lista_articulos (lista_id, articulo_numero, margen_ganancia, costo_base_sobrescrito, costo_tiempo, iva, precio_final, modo_calculo, modo_iva, disponible, mano_obra_activa)
            VALUES ($1, 'MFSx1', 25, 6052.79, 500, 21, 9861, 'AUTOMATIC', 'COMPLETO', true, true)
            ON CONFLICT (lista_id, articulo_numero) DO UPDATE SET
                costo_base_sobrescrito = 6052.79,
                precio_final = 9861,
                disponible = true
        `, [lista8Id]);
        await client.query(`
            INSERT INTO public.nodos_articulos_catalogo (
                sku_nodo, nombre_publico, categoria_familiar, presentacion_etiqueta, flujo_lamda, origen_tipo,
                ingrediente_origen_id, articulo_bunker_origen_codigo, kilos_unidad, insumo_envase_id, cantidad_envases_unidad,
                costo_insumo_kg, costo_insumo_fraccion, costo_envase_aplicado, costo_mano_obra_aplicado,
                margen_lamda_pct, iva_pct, costo_puro_total, precio_base_nodo_neto, precio_base_nodo_final,
                margen_sugerido_gestor_pct, precio_sugerido_vecino, activo, estado
            ) VALUES (
                'MFSx1', 'Mix F/SCOS Con Pasas x 1kg', 'Frutos Secos', 'Bolsa 1kg', 3, 'INGREDIENTE',
                149, 'MFSx1', 1.0, 178, 1,
                5727.19, 5727.19, 75.45, 583.33,
                23.0, 21.0, 6385.97, 7836.36, 9482,
                28.0, 12137, true, 'APROBADO'
            )
            ON CONFLICT (sku_nodo) DO UPDATE SET
                precio_base_nodo_final = 9482,
                activo = true
        `);
        const catId2 = (await client.query(`SELECT id FROM public.nodos_articulos_catalogo WHERE sku_nodo = 'MFSx1'`)).rows[0].id;
        const nm1 = nodosMaestroRes.rows[0].id;
        await client.query(`
            INSERT INTO public.nodos_ofertas_gestor (
                nodo_id, articulo_catalogo_id, precio_base_nodo_snapshot,
                margen_gestor_pct, precio_venta_vecino, ganancia_unitaria_gestor,
                habilitado_lamda, publicado_tienda
            ) VALUES ($1, $2, 9482, 31, 12421, 2320, true, true)
            ON CONFLICT (nodo_id, articulo_catalogo_id) DO UPDATE SET
                precio_base_nodo_snapshot = 9482,
                margen_gestor_pct = 31,
                precio_venta_vecino = 12421,
                precio_venta_vecino_anterior = NULL,
                alerta_cambio_costo = false
        `, [nm1, catId2]);

        await nodosBarrialesService.sincronizarCatalogoNodoDesdeBunker('MFSx1', client);
        const ogCheck = (await client.query(`SELECT margen_gestor_pct, precio_venta_vecino, precio_venta_vecino_anterior, alerta_cambio_costo FROM public.nodos_ofertas_gestor WHERE nodo_id = $1 AND articulo_catalogo_id = $2`, [nm1, catId2])).rows[0];
        assert.strictEqual(Number(ogCheck.margen_gestor_pct), 31, 'Debe preservar margen_gestor_pct = 31%');
        assert.strictEqual(Number(ogCheck.precio_venta_vecino_anterior), 12421, 'Debe resguardar precio_venta_vecino_anterior = 12421');
        assert.strictEqual(ogCheck.alerta_cambio_costo, true, 'Debe activar alerta_cambio_costo = true');
        await client.query('ROLLBACK TO SAVEPOINT sp_nodos_sync_direct');

        await client.query('ROLLBACK');
        console.log('✅ 2. Whitelist estricta articulos_incluidos (0 mutaciones fuera de foco) + Sync Nodos preserva margen/anterior: OK');
    } finally {
        client.release();
    }

    // =========================================================================
    // 3. Precisión de LamdaBusqueda (pasa ru 2 sin falsos positivos) y SQL < 25ms
    // =========================================================================
    const ingsDb = await obtenerIngredientes();
    const hitsIngPasaRu2 = ingsDb.filter(i => helper.cumpleBusquedaIngredienteLamda(i, 'pasa ru 2')).map(i => Number(i.id));
    assert.deepStrictEqual(hitsIngPasaRu2, [59], `Ingredientes 'pasa ru 2' debe devolver únicamente [59], obtuvo: ${JSON.stringify(hitsIngPasaRu2)}`);
    const ing51 = ingsDb.find(i => Number(i.id) === 51);
    assert(ing51 && !helper.cumpleBusquedaIngredienteLamda(ing51, 'pasa'), 'Ingrediente #51 (Castaña Cajú) no debe aparecer al buscar "pasa" por texto libre en descripcion');
    const hitsIng67808 = ingsDb.filter(i => helper.cumpleBusquedaIngredienteLamda(i, '67808')).map(i => Number(i.id));
    assert(hitsIng67808.includes(35), `'67808' (>= 3 dígitos) debe encontrar #35 Pasa Rubia`);
    assert(helper.cumpleBusquedaIngredienteLamda(ingsDb.find(i => Number(i.id) === 59), '#59'));
    assert(helper.cumpleBusquedaIngredienteLamda(ingsDb.find(i => Number(i.id) === 59), '59'));

    const artsRows = (await pool.query(`
        SELECT ba.*, bf.nombre AS familia_nombre, bf.abreviatura AS familia_abreviatura, lex_pos.articulo_principal_abreviatura
        FROM public.bunker_articulos ba
        LEFT JOIN public.bunker_familias bf ON bf.id = ba.familia_id
        ${helper.construirSqlLateralLexicoBunker('ba', 'lex_pos')}
    `)).rows;
    const findArtSkus = (q) => artsRows.filter(a => helper.cumpleBusquedaLamda(a, q)).map(a => normSku(a.articulo_id));
    const skusPasaRu2 = findArtSkus('pasa ru 2');
    assert(skusPasaRu2.includes('PRX2'), `'pasa ru 2' debe incluir PRx2 (obtuvo: ${skusPasaRu2.join(', ')})`);
    for (const noSku of ['PRX10', 'MFSX1', 'ADPX200G', 'CCW4X22,68']) {
        assert(!skusPasaRu2.includes(noSku), `'pasa ru 2' NO debe incluir ${noSku}`);
    }
    assert.strictEqual(findArtSkus('cas caj 68').length, 0, `'cas caj 68' no debe matchear .68 decimal de 22.68`);
    assert(findArtSkus('cas caj 22').includes('CCW4X22,68'), `'cas caj 22' debe encontrar CCW4X22,68`);
    assert(findArtSkus('mai bcoa 18').includes('MFBX18'), `'mai bcoa 18' (sin #) debe encontrar MFBX18`);

    // SQL en :3003, Búnker y Nodos + EXPLAIN ANALYZE < 25ms con JIT = off
    const runSugerencias3003 = async (q) => new Promise((resolve, reject) => {
        const req = { db: pool, query: { q, lista_id: '1', usar_precios_bunker: 'true', limit: '50', cliente_id: '0' } };
        const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(p) { resolve({ statusCode: this.statusCode, payload: p }); } };
        presupuestosController.obtenerSugerenciasArticulos(req, res).catch(reject);
    });
    const sugPasa = await runSugerencias3003('pasa ru 2');
    const sugSkus = (sugPasa.payload?.data || []).map(a => normSku(a.articulo_numero));
    assert(sugSkus.includes('PRX2') && !sugSkus.includes('ADPX200G') && !sugSkus.includes('CCW4X22,68'),
        `:3003 SQL 'pasa ru 2' debe incluir PRx2 y excluir ADPX200G/CCW4X22,68 (obtuvo: ${sugSkus.join(', ')})`);

    const bkrPasa = await BunkerService.obtenerTodosLosArticulos(pool, { search: 'pasa ru 2' });
    const bkrSkus = bkrPasa.map(a => normSku(a.articulo_id));
    assert(bkrSkus.includes('PRX2') && !bkrSkus.includes('PRX10') && !bkrSkus.includes('ADPX200G'),
        `Búnker SQL 'pasa ru 2' debe incluir PRx2 y excluir PRx10/ADPX200G (obtuvo: ${bkrSkus.join(', ')})`);

    const nodosCas68 = await nodosGobernanzaService.obtenerCatalogoNodosEscalable({ q: 'cas caj 68', estado: 'todos', limit: 50 }, pool);
    assert.strictEqual((nodosCas68.catalogo || []).length, 0, `Nodos SQL 'cas caj 68' debe devolver 0`);

    // Benchmark EXPLAIN ANALYZE con JIT = off en :3003 real
    for (const qBench of ['mai fr ba', 'pasa ru 2']) {
        let execMs = 999;
        const fakeReq = {
            query: { q: qBench, lista_id: '1', usar_precios_bunker: 'true', limit: '50', cliente_id: '0' },
            db: {
                query: async (sql, params) => {
                    if (sql.includes('WITH')) {
                        const c = await pool.connect();
                        try {
                            await c.query('BEGIN');
                            await c.query('SET LOCAL jit = off');
                            const ex = await c.query(`EXPLAIN ANALYZE ${sql}`, params);
                            const plan = ex.rows.map(r => r['QUERY PLAN']).join('\n');
                            const m = /Execution Time:\s*([\d.]+)\s*ms/i.exec(plan);
                            execMs = m ? parseFloat(m[1]) : 999;
                            await c.query('ROLLBACK');
                        } finally { c.release(); }
                    }
                    return pool.query(sql, params);
                }
            }
        };
        await new Promise((resolve, reject) => {
            const res = { statusCode: 200, status() { return this; }, json: resolve };
            presupuestosController.obtenerSugerenciasArticulos(fakeReq, res).catch(reject);
        });
        assert(execMs < 25, `EXPLAIN ANALYZE :3003 para "${qBench}" superó 25ms (${execMs}ms)`);
        console.log(`   ⏱️ :3003 EXPLAIN ANALYZE (${qBench}): ${execMs} ms (< 25 ms)`);
    }
    console.log('✅ 3. Precisión numérica LamdaBusqueda + SQL :3003/Búnker/Nodos (< 25 ms): OK');

    // =========================================================================
    // 4. Saneamiento LDN en inicializar, cero startsWith('prod ap'), sintaxis y UI VM
    // =========================================================================
    assert(ingsDb.every(i => typeof i.rol_ingrediente === 'string' && i.rol_ingrediente.length > 0),
        'obtenerIngredientes() debe incluir i.rol_ingrediente');
    const [recRes, riRes, icRes, upRes, ibaRes, combRes] = await Promise.all([
        pool.query(`SELECT id, articulo_numero, articulo_sugerido_numero FROM public.recetas`),
        pool.query(`SELECT receta_id, ingrediente_id, cantidad FROM public.receta_ingredientes`),
        pool.query(`SELECT mix_id, ingrediente_id, cantidad FROM public.ingrediente_composicion`),
        pool.query(`SELECT id, articulo_produccion_codigo, articulo_kilo_codigo, articulo_premezcla_codigo, ingrediente_espejo_id, linea_negocio FROM public.articulos_produccion_externa_relacion`),
        pool.query(`SELECT ingrediente_id, bunker_articulo_id FROM public.ingrediente_bunker_articulos`),
        pool.query(`SELECT combo_articulo_id FROM public.bunker_combos_componentes`).catch(() => ({ rows: [] }))
    ]);
    const idxInicializar = construirIndiceClasificacionLdn({
        articulos: artsRows,
        recetas: recRes.rows,
        recetaIngredientes: riRes.rows,
        ingredientes: ingsDb,
        composicionMix: icRes.rows,
        upRelaciones: upRes.rows,
        ingBunkerLinks: ibaRes.rows,
        comboSkus: combRes.rows
    });
    const idxCanonico = await cargarIndiceClasificacionLdn(pool);
    for (const skuMix3 of ['MFSX1', 'MFSX2', 'MFSX5', 'MFSX300G', 'MFS10X300G']) {
        assert.strictEqual(clasificarArticuloLdn(idxInicializar, skuMix3).codigo, 'LDN_3',
            `${skuMix3} en /simulacion/inicializar debe clasificar como LDN_3`);
    }
    let diffInit = 0;
    for (const a of artsRows) {
        if (clasificarArticuloLdn(idxInicializar, a.articulo_id).codigo !== clasificarArticuloLdn(idxCanonico, a.articulo_id).codigo) {
            diffInit++;
        }
    }
    assert.strictEqual(diffInit, 0, `/simulacion/inicializar debe tener 0 discrepancias LDN respecto a cargarIndiceClasificacionLdn`);

    const pizarraHtml = fs.readFileSync(path.join(rootDir, 'src/produccion/pages/pizarra-simulacion.html'), 'utf8');
    assert(!/startsWith\(['"]prod ap['"]\)/i.test(pizarraHtml), 'pizarra-simulacion.html no debe contener heurísticas startsWith("prod ap")');

    // node --check sobre todos los .js modificados
    const jsFilesToCheck = [
        'src/shared/busquedaArticuloHelper.js',
        'src/produccion/services/costosGrafoService.js',
        'src/produccion/services/sustitucionRecetaIngredienteService.js',
        'src/produccion/routes/costosGrafoRoutes.js',
        'src/produccion/routes/produccion.js',
        'src/produccion/controllers/ingredientes.js',
        'src/produccion/controllers/conciliacionController.js',
        'src/produccion/js/components/consolaImpactoCascada.js',
        'src/produccion/js/components/modalSustitucionIngrediente.js',
        'src/produccion/js/components/accordion-ldn1.js',
        'src/presupuestos/controllers/presupuestos.js',
        'src/logistica/services/bunkerService.js',
        'src/produccion/services/nodosGobernanzaEscalableService.js'
    ];
    for (const rel of jsFilesToCheck) {
        execFileSync(process.execPath, ['--check', path.join(rootDir, rel)], { stdio: 'pipe' });
    }

    // Pruebas VM de consolaImpactoCascada.js (modo foco) y modalSustitucionIngrediente.js (CTA Pizarra)
    const bodyModal = { innerHTML: '' };
    const domRadar = {
        'consola-cascada-body': bodyModal,
        'consola-cascada-preview': { innerHTML: '' },
        'consola-cascada-tabla-scroll': { innerHTML: '' },
        'consola-cascada-status': { innerHTML: '' },
        'modal-consola-cascada': { style: {} }
    };
    const capturedPayloads = [];
    const radarSample = {
        ok: true,
        total_desfases_activos: 28,
        total_desfases_secundarios: 39,
        alertas_costo_cero: [{ sku: 'CRX5', articulo_nombre: 'CRx5', tiene_lista_activa: true }],
        alertas_ganancia_baja: [
            { articulo_numero: 'MFSx1', lista_id: 1, lista_nombre: 'Lista Nico', disponible: true, ganancia_real_actual: 343, ganancia_real_nueva: 92, faltante_piso: 408 },
            { articulo_numero: 'AJENO1', lista_id: 1, lista_nombre: 'Lista Nico', disponible: true, ganancia_real_actual: 100, ganancia_real_nueva: 50, faltante_piso: 450 }
        ],
        inconsistencias_estructurales: [
            { articulo_numero: 'AJENO2', severidad: 'PRIMARIA_ACTIVA', tipo: 'SALTO_PRECIO_EXTREMO', mensaje: 'Ajeno' }
        ],
        selectores: {
            listas: [{ id: 1, nombre: 'Lista Nico', canal_comercial: 'MAYORISTA' }, { id: 8, nombre: 'Nodos', canal_comercial: 'NODOS' }],
            ingredientes: [],
            articulos_bunker: []
        },
        divergencias: {
            listas_b2b: [
                { lista_articulo_id: 1, lista_id: 1, lista_nombre: 'Lista Nico', canal_comercial: 'MAYORISTA', disponible: true, articulo_numero: 'MFSx1', diff_precio: 350, precio_actual: 8990, precio_nuevo: 9340 },
                { lista_articulo_id: 2, lista_id: 1, lista_nombre: 'Lista Nico', canal_comercial: 'MAYORISTA', disponible: true, articulo_numero: 'AJENO1', diff_precio: 500, precio_actual: 1000, precio_nuevo: 1500 }
            ],
            catalogo_nodos: [{ catalogo_id: 17, sku_nodo: 'MFSx1', precio_base_nodo_final_actual: 9482, precio_base_nodo_final_nuevo: 9861 }],
            ofertas_nodos: [{ oferta_id: 47, nodo_id: 2, nodo_nombre: 'MANSO', sku_nodo: 'MFSx1', precio_venta_vecino_actual: 12137, precio_venta_vecino_nuevo: 12622, ganancia_unitaria_gestor_nuevo: 2171 }],
            articulos: [{ articulo_id: 'MFSX300G', impacta_lista_activa: false, diff: 75.04 }, { articulo_id: 'AJENO3', impacta_lista_activa: false, diff: 100 }],
            ingredientes: [{ ingrediente_id: 999, nombre: 'Ajeno' }],
            listas_manuales_omitidas: []
        },
        resumen: { catalogo_nodos_modificados: 9, ofertas_nodos_modificadas: 27 }
    };

    const ctxRadar = {
        window: {},
        document: {
            getElementById: (id) => domRadar[id] || null,
            createElement: () => ({ id: '', style: {}, innerHTML: '' }),
            body: { appendChild() {} },
            addEventListener() {}
        },
        localStorage: { getItem: () => null, setItem() {} },
        fetch: async (url, init) => {
            if (url.includes('/radar')) return { ok: true, json: async () => radarSample };
            if (url.includes('/simular') || url.includes('/aplicar')) {
                capturedPayloads.push({ url, body: JSON.parse(init.body) });
                return { ok: true, json: async () => ({ ok: true, cambios: { listas_b2b: [], catalogo_nodos: [], ofertas_nodos: [], articulos: [], ingredientes: [], listas_manuales_omitidas: [] }, resumen: {} }) };
            }
            return { ok: true, json: async () => ({}) };
        },
        setTimeout, console
    };
    ctxRadar.window = ctxRadar;
    vm.createContext(ctxRadar);
    vm.runInContext(fs.readFileSync(path.join(rootDir, 'src/produccion/js/components/consolaImpactoCascada.js'), 'utf8'), ctxRadar);
    await ctxRadar.window.abrirConsolaImpactoCascada({ skusEnfocados: ['MFSx1', 'MFSX300G'], etiquetaFiltro: 'Test foco' });

    assert(bodyModal.innerHTML.includes('🎯 Radar Enfocado (2 SKUs)'), 'Modo foco debe mostrar encabezado enfocado');
    assert(!bodyModal.innerHTML.includes('⚡ Simular Cambio de Costo Puntual'), 'Modo foco no debe mostrar selector de cambio puntual global');
    assert(bodyModal.innerHTML.includes('<details id="radar-foco-ldn-details"') && !bodyModal.innerHTML.includes('<details id="radar-foco-ldn-details" open'),
        'Modo foco debe colapsar selector global de LDN por defecto');
    assert(bodyModal.innerHTML.includes('1 art. (1 filas)'), 'Badge Activos B2B en foco debe contar solo MFSx1 (1 art. / 1 fila)');
    assert(bodyModal.innerHTML.includes('1 Base / 1 Ofertas'), 'Pill Canal Nodos en foco debe contar 1 Base / 1 Ofertas y no 9/27 global');
    assert(bodyModal.innerHTML.includes('1 act. / 0 sec.'), 'Gan. Real < $500 en foco debe filtrar solo a MFSx1 (1 act. / 0 sec.)');
    assert(bodyModal.innerHTML.includes('Incoherencias: <strong>0</strong>'), 'Incoherencias en foco deben filtrar solo el foco (0)');

    await ctxRadar.window._consolaCascadaAplicar();
    assert(capturedPayloads.length > 0 && Array.isArray(capturedPayloads[0].body.filtros.articulos_incluidos),
        'consolaImpactoCascada en foco debe enviar filtros.articulos_incluidos al backend');
    assert.deepStrictEqual(capturedPayloads[0].body.filtros.articulos_incluidos.sort(), ['MFSX1', 'MFSX300G']);

    // Verificar cache-buster y semántica limpia del botón superior Radar + apertura inteligente de solapa
    assert(pizarraHtml.includes('id="radar-costos-icono"') && pizarraHtml.includes('id="radar-suspenso-pill"'),
        'pizarra-simulacion.html debe incluir radar-costos-icono y radar-suspenso-pill');
    assert(pizarraHtml.includes('/js/components/consolaImpactoCascada.js?v=20261130_radar_semaforo_y_tab_inteligente'),
        'pizarra-simulacion.html debe servir consolaImpactoCascada.js con ?v=20261130_radar_semaforo_y_tab_inteligente');

    const radarBtnMock = { style: {}, title: '' };
    const radarBadgeMock = { textContent: '', style: {} };
    const radarIconMock = { textContent: '' };
    const radarSuspPillMock = { textContent: '', style: {}, title: '' };
    let radarScenario = null;
    const domRadarHeader = {
        ...domRadar,
        'btn-radar-costos-header': radarBtnMock,
        'radar-costos-badge': radarBadgeMock,
        'radar-costos-icono': radarIconMock,
        'radar-suspenso-pill': radarSuspPillMock
    };
    const ctxRadarHeader = {
        window: {},
        document: {
            getElementById: (id) => domRadarHeader[id] || null,
            createElement: () => ({ id: '', style: {}, innerHTML: '' }),
            body: { appendChild() {} },
            addEventListener() {}
        },
        localStorage: { getItem: () => null, setItem() {} },
        fetch: async (url) => {
            if (url.includes('/radar')) return { ok: true, json: async () => radarScenario };
            return { ok: true, json: async () => ({}) };
        },
        setTimeout, console
    };
    ctxRadarHeader.window = ctxRadarHeader;
    vm.createContext(ctxRadarHeader);
    vm.runInContext(fs.readFileSync(path.join(rootDir, 'src/produccion/js/components/consolaImpactoCascada.js'), 'utf8'), ctxRadarHeader);

    const buildScenario = (ov = {}) => ({
        ok: true,
        total_desfases_activos: 0,
        total_desfases_secundarios: 0,
        alertas_costo_cero: [],
        alertas_ganancia_baja: [],
        alertas_en_suspenso: [],
        alertas_nodos_en_suspenso: [],
        alertas_mano_obra: [],
        inconsistencias_estructurales: [],
        resumen_ejecutivo: {
            alertas_ganancia_baja_activas: 0,
            alertas_mano_obra_activas: 0,
            inconsistencias_activas: 0,
            en_suspenso_activas: 0,
            en_suspenso_nodos_activas: 0
        },
        selectores: { listas: [{ id: 1, nombre: 'Lista Nico', canal_comercial: 'MAYORISTA' }], ingredientes: [], articulos_bunker: [] },
        divergencias: { listas_b2b: [], catalogo_nodos: [], ofertas_nodos: [], articulos: [], ingredientes: [], listas_manuales_omitidas: [] },
        ...ov
    });

    // Escenario A: desfases activos > 0 + En Suspenso > 0 -> rojo con total desfases reales + pill 🚫
    radarScenario = buildScenario({
        total_desfases_activos: 4,
        alertas_en_suspenso: [{ articulo_numero: 'PRX2' }],
        resumen_ejecutivo: { en_suspenso_activas: 1, alertas_ganancia_baja_activas: 50, alertas_mano_obra_activas: 10, inconsistencias_activas: 10 },
        divergencias: { listas_b2b: [{ lista_articulo_id: 1, lista_id: 1, lista_nombre: 'Lista Nico', canal_comercial: 'MAYORISTA', disponible: true, articulo_numero: 'MFSx1', diff_precio: 200 }], catalogo_nodos: [], ofertas_nodos: [], articulos: [], ingredientes: [], listas_manuales_omitidas: [] }
    });
    await ctxRadarHeader.window.abrirConsolaImpactoCascada();
    assert.strictEqual(radarBadgeMock.textContent, '4');
    assert.strictEqual(radarBadgeMock.style.background, '#ef4444');
    assert.strictEqual(radarIconMock.textContent, '🕸️');
    assert.strictEqual(radarSuspPillMock.style.display, 'inline-flex');
    assert.strictEqual(radarSuspPillMock.textContent, '🚫 1');
    assert.strictEqual(ctxRadarHeader.window._consolaCascadaGetTabActiva(), 'listas_activas');

    // Escenario B (reporte real): desfases activos = 0, En Suspenso = 41, observaciones consultivas = 114 + 15 sec -> verde 0 + pill calmo 🚫 41 + abre en en_suspenso
    const susp41 = Array.from({ length: 41 }, (_, i) => ({ articulo_numero: `SUSP${i}` }));
    radarScenario = buildScenario({
        total_desfases_activos: 0,
        total_desfases_secundarios: 15,
        alertas_en_suspenso: susp41,
        alertas_ganancia_baja: [{ articulo_numero: 'GB1', disponible: true }],
        alertas_mano_obra: [{ articulo_numero: 'MO1' }],
        inconsistencias_estructurales: [{ articulo_numero: 'INC1', severidad: 'PRIMARIA_ACTIVA' }],
        resumen_ejecutivo: { en_suspenso_activas: 41, alertas_ganancia_baja_activas: 70, alertas_mano_obra_activas: 20, inconsistencias_activas: 24 }
    });
    await ctxRadarHeader.window.abrirConsolaImpactoCascada();
    assert.strictEqual(radarIconMock.textContent, '🟢');
    assert.strictEqual(radarBadgeMock.textContent, '0', 'Cero alertas consultivas sumadas en badge superior');
    assert.strictEqual(radarBadgeMock.style.background, '#10b981');
    assert.strictEqual(radarSuspPillMock.style.display, 'inline-flex');
    assert.strictEqual(radarSuspPillMock.textContent, '🚫 41');
    assert.strictEqual(ctxRadarHeader.window._consolaCascadaGetTabActiva(), 'en_suspenso');

    // Escenario C: B2B = 0 pero Ofertas Nodos > 0 -> abre en ofertas_nodos; luego solo Base Nodos > 0 -> catalogo_nodos
    radarScenario = buildScenario({
        total_desfases_activos: 2,
        divergencias: {
            listas_b2b: [],
            catalogo_nodos: [{ catalogo_id: 1, sku_nodo: 'MFSx1', precio_base_nodo_final_actual: 1000, precio_base_nodo_final_nuevo: 1100 }],
            ofertas_nodos: [{ oferta_id: 2, nodo_id: 1, nodo_nombre: 'MANSO', sku_nodo: 'MFSx1', precio_venta_vecino_actual: 1200, precio_venta_vecino_nuevo: 1300 }],
            articulos: [], ingredientes: [], listas_manuales_omitidas: []
        }
    });
    await ctxRadarHeader.window.abrirConsolaImpactoCascada();
    assert.strictEqual(ctxRadarHeader.window._consolaCascadaGetTabActiva(), 'ofertas_nodos');

    radarScenario = buildScenario({
        total_desfases_activos: 1,
        divergencias: {
            listas_b2b: [],
            catalogo_nodos: [{ catalogo_id: 1, sku_nodo: 'MFSx1', precio_base_nodo_final_actual: 1000, precio_base_nodo_final_nuevo: 1100 }],
            ofertas_nodos: [], articulos: [], ingredientes: [], listas_manuales_omitidas: []
        }
    });
    await ctxRadarHeader.window.abrirConsolaImpactoCascada();
    assert.strictEqual(ctxRadarHeader.window._consolaCascadaGetTabActiva(), 'catalogo_nodos');

    // Escenario D: B2B/Nodos = 0, En Suspenso = 0, observaciones en Gan. Real / MO / Coherencia -> verde 0, sin pill suspenso, abre en rentabilidad_coherencia
    radarScenario = buildScenario({
        alertas_mano_obra: [{ articulo_numero: 'MO1' }],
        resumen_ejecutivo: { en_suspenso_activas: 0, alertas_ganancia_baja_activas: 0, alertas_mano_obra_activas: 1, inconsistencias_activas: 0 }
    });
    await ctxRadarHeader.window.abrirConsolaImpactoCascada();
    assert.strictEqual(radarIconMock.textContent, '🟢');
    assert.strictEqual(radarBadgeMock.textContent, '0');
    assert.strictEqual(radarSuspPillMock.style.display, 'none');
    assert.strictEqual(ctxRadarHeader.window._consolaCascadaGetTabActiva(), 'rentabilidad_coherencia');

    // Escenario E: Todo en 0 -> verde 0, sin pill suspenso, abre en listas_activas (check verde)
    radarScenario = buildScenario();
    await ctxRadarHeader.window.abrirConsolaImpactoCascada();
    assert.strictEqual(radarBadgeMock.textContent, '0');
    assert.strictEqual(radarSuspPillMock.style.display, 'none');
    assert.strictEqual(ctxRadarHeader.window._consolaCascadaGetTabActiva(), 'listas_activas');

    // VM test modalSustitucionIngrediente.js (CTA principal a Mix #30 y botón secundario discreto)
    const sustBody = { innerHTML: '' };
    const domSust = { 'modal-sustitucion-receta-ing': { style: {} }, 'sust-rec-body': sustBody, 'sust-rec-subtitle': { innerText: '' } };
    let navegoMixId = null;
    const ctxSust = {
        window: {},
        document: {
            activeElement: null,
            getElementById: (id) => domSust[id] || null,
            createElement: () => ({ id: '', style: {}, innerHTML: '' }),
            body: { appendChild() {} }
        },
        LamdaBusqueda: helper,
        abrirMixEspecificoEnLdn3: (id) => { navegoMixId = id; },
        cambiarContextoLDN: () => {},
        abrirConsolaImpactoCascada: () => {},
        inicializarPizarra: async () => {},
        refrescarRadarCostos: () => {},
        fetch: async (url) => {
            if (url.includes('/donde-participa')) {
                return { ok: true, json: async () => ({ ok: true, ingrediente: { id: 59, nombre: 'Pasa Rubia 2', costo_patron: 4497.17 }, mixes: [{ mix_id: 30, mix_nombre: 'Mix Frutos Secos Con Pasas (Mix)', cantidad: 2, total_kg_mix: 10, mix_unidad_medida: 'kg', porcentaje: '20.0', mix_costo_patron: 5493.86 }], recetas_bunker: [], ups_directas: [], nodos_catalogo: [], nodos_propuestas: [] }) };
            }
            if (url.includes('/sustituir/previsualizar')) {
                return { ok: true, json: async () => ({ ok: true, origen: { id: 59, nombre: 'Pasa Rubia 2' }, destino: { id: 35, nombre: 'Pasa Rubia' }, colisiones: [], advertencias: [], cambios_tecnicos: { ingredientes: [] }, impacto_comercial_solo_lectura: { articulos_comerciales_count: 5, listas_b2b_activas_count: 17, catalogo_nodos_count: 1, ofertas_nodos_count: 3 } }) };
            }
            if (url.includes('/sustituir/aplicar')) {
                return { ok: true, json: async () => ({ ok: true, log_id: 99, origen: { id: 59, nombre: 'Pasa Rubia 2' }, destino: { id: 35, nombre: 'Pasa Rubia' }, formulas_modificadas_count: 1, skus_comerciales_afectados: ['MFSx1'], circuitos_pizarra: { ldn_principal: 3, mixes: [{ mix_id: 30, mix_nombre: 'Mix Frutos Secos Con Pasas (Mix)' }], nodos_impactados: { base_count: 1, ofertas_count: 3, skus: ['MFSx1'] } } }) };
            }
            return { ok: true, json: async () => ingsDb };
        },
        console
    };
    ctxSust.window = ctxSust;
    vm.createContext(ctxSust);
    vm.runInContext(fs.readFileSync(path.join(rootDir, 'src/produccion/js/components/modalSustitucionIngrediente.js'), 'utf8'), ctxSust);
    await ctxSust.window.abrirModalSustitucionIngrediente(59, { mixIdPreseleccionado: 30 });
    await ctxSust.window._sustIngElegirDestino(35);
    await ctxSust.window._sustIngAplicar();
    assert(sustBody.innerHTML.includes('⚡ Ir a [LDN 3] Mix #30'), 'Post-sustitución debe priorizar botón principal al Mix #30 en Pizarra');
    assert(sustBody.innerHTML.includes('Ver en Radar enfocado (1 SKUs)'), 'Post-sustitución debe ofrecer link secundario discreto al Radar enfocado');
    assert(sustBody.innerHTML.includes('Canal Nodos alcanzado'), 'Post-sustitución debe informar si alcanzó Canal Nodos');
    ctxSust.window._sustIngIrACircuitoPizarra();
    assert.strictEqual(navegoMixId, 30, '_sustIngIrACircuitoPizarra debe invocar abrirMixEspecificoEnLdn3(30)');

    console.log('✅ 4. Paridad /inicializar LDN + 0 prod ap + sintaxis + UI VM foco & Pizarra: OK');
    console.log('🎉 VERIFICACIÓN DE ARQUITECTURA QUIRÚRGICA COMPLETADA CON 0 ERRORES.');
}

main()
    .catch((err) => {
        console.error('❌ FALLO DE VERIFICACIÓN:', err);
        process.exitCode = 1;
    })
    .finally(async () => {
        await pool.end().catch(() => {});
        process.exit(process.exitCode || 0);
    });
