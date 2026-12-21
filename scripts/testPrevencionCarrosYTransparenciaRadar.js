/**
 * Suite E2E en Modo Laboratorio (etiquetas_pruebas) para:
 *   1. Silencio de WIP internos en $0,00 (BFXP) sin perder alertas reales ni protección.
 *   2. Transparencia origen_costo_detalle en Radar (APN25/27X10 descalce, Packs).
 *   3. Candados inteligentes en recetas.js (Regla A descalce kilos 409, Regla B bulto primario 409, opt-in híbrido 201).
 *   4. Clasificación SQL de /pedidos-articulos (bultos directos vs artículos puente/mixes).
 *   5. Saneamiento auditable scripts/sanearRecetaErroneaAPN2527X10.js (--dry-run -> --apply -> idempotencia).
 *
 * IMPORTANTE: Todo cambio en etiquetas_pruebas se respalda y restaura íntegramente en finally.
 */
'use strict';

const assert = require('assert');
const path = require('path');
const { execFileSync } = require('child_process');

const pool = require('../src/produccion/config/database');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');
const recetasController = require('../src/produccion/controllers/recetas');

const SCRIPT_SANEAR = path.join(__dirname, 'sanearRecetaErroneaAPN2527X10.js');

function invocarController(fn, req) {
    return new Promise((resolve, reject) => {
        const res = {
            statusCode: 200,
            payload: null,
            status(code) {
                this.statusCode = code;
                return this;
            },
            json(body) {
                this.payload = body;
                resolve({ status: this.statusCode, body });
                return this;
            }
        };
        Promise.resolve(fn(req, res)).catch(reject);
    });
}

async function main() {
    const dbCheck = await pool.query(`SELECT current_database() AS db`);
    const dbName = dbCheck.rows[0]?.db;
    assert.strictEqual(dbName, 'etiquetas_pruebas', `ABORTADO: este test solo corre en etiquetas_pruebas (actual: ${dbName})`);
    console.log(`✅ Verificada BD de laboratorio: ${dbName}`);

    // Snapshot para restaurar en finally
    let backupRec413 = null;
    let backupRi413 = [];
    let backupApnBa = null;
    let backupPreciosApn = [];
    let backupIng161 = null;
    let createdHybridSku = null;
    let createdHybridRecetaId = null;

    try {
        const rec413Res = await pool.query(`SELECT * FROM public.recetas WHERE id = 413`);
        backupRec413 = rec413Res.rows[0] || null;
        if (backupRec413) {
            const ri413Res = await pool.query(`SELECT * FROM public.receta_ingredientes WHERE receta_id = 413 ORDER BY id ASC`);
            backupRi413 = ri413Res.rows;
        }
        const baApnRes = await pool.query(
            `SELECT articulo_id, costo_base, updated_at FROM public.bunker_articulos WHERE UPPER(TRIM(articulo_id)) = 'APN25/27X10'`
        );
        backupApnBa = baApnRes.rows[0] || null;
        const preApnRes = await pool.query(
            `SELECT id, precio_final FROM public.bunker_lista_articulos WHERE UPPER(TRIM(articulo_numero)) = 'APN25/27X10' ORDER BY id ASC`
        );
        backupPreciosApn = preApnRes.rows;
        const ing161Res = await pool.query(`SELECT id, costo_patron FROM public.ingredientes WHERE id = 161`);
        backupIng161 = ing161Res.rows[0] || null;

        // ------------------------------------------------------------------
        // TEST 1: Silencio de WIP internos en $0,00 (BFXP)
        // ------------------------------------------------------------------
        console.log('\n--- TEST 1: Silencio de WIP internos en $0,00 (BFXP) ---');
        const radar = await costosGrafoService.obtenerRadarCostos(pool);
        const bfxpEnVisibles = (radar.alertas_costo_cero || []).some(a => String(a.sku).toUpperCase() === 'BFXP');
        const bfxpEnWip = (radar.alertas_costo_cero_wip_internos || []).some(a => String(a.sku).toUpperCase() === 'BFXP');
        assert.strictEqual(bfxpEnVisibles, false, 'BFXP no debería aparecer en alertas_costo_cero visibles');
        assert.strictEqual(bfxpEnWip, true, 'BFXP debería quedar registrado en alertas_costo_cero_wip_internos');
        console.log(`✅ TEST 1 OK: visibles=${radar.alertas_costo_cero.length}, wip_internos=${radar.alertas_costo_cero_wip_internos.length}`);

        // ------------------------------------------------------------------
        // TEST 2: origen_costo_detalle en Radar
        // ------------------------------------------------------------------
        console.log('\n--- TEST 2: origen_costo_detalle en Radar ---');
        // En etiquetas_pruebas las listas 1/2/5/7 ya fueron impactadas previamente, pero 3 y 6 conservan 21811.68
        const filaApn = (radar.divergencias?.listas_b2b || []).find(
            r => String(r.articulo_numero || '').toUpperCase() === 'APN25/27X10'
                && Number(r.costo_base_sobrescrito_actual) > 20000
        ) || (radar.divergencias?.listas_b2b || []).find(
            r => String(r.articulo_numero || '').toUpperCase() === 'APN25/27X10'
        );
        assert(filaApn, 'APN25/27X10 debe aparecer en listas_b2b antes de sanear');
        assert(filaApn.origen_costo_detalle, 'APN25/27X10 debe traer origen_costo_detalle');
        assert.strictEqual(filaApn.origen_costo_detalle.tipo, 'RECETA', 'APN25/27X10 debe reportar tipo RECETA');
        assert.strictEqual(filaApn.origen_costo_detalle.receta_id, 413, 'APN25/27X10 debe reportar receta_id=413');
        assert.strictEqual(filaApn.origen_costo_detalle.descalce_kilos, true, 'APN25/27X10 debe reportar descalce_kilos=true');
        assert.strictEqual(Number(filaApn.origen_costo_detalle.kilos_ficha), 10, 'kilos_ficha debe ser 10');
        assert.strictEqual(Number(filaApn.origen_costo_detalle.kilos_receta_mp), 2, 'kilos_receta_mp debe ser 2');
        assert(filaApn.origen_costo_detalle.formula_resumen.includes('#413'), 'formula_resumen debe citar #413');
        if (Number(filaApn.costo_base_sobrescrito_actual) > 20000) {
            assert.strictEqual(Number(filaApn.origen_costo_detalle.costo_kg_actual_lista), 21811.68, 'costo_kg_actual_lista debe reflejar el costo guardado en la lista (21811.68)');
            assert.strictEqual(Number(filaApn.origen_costo_detalle.costo_kg_nuevo), 4167.75, 'costo_kg_nuevo debe ser 4167.75');
            assert(Number(filaApn.origen_costo_detalle.diff_costo_pct) < -80, `diff_costo_pct esperado < -80%, actual: ${filaApn.origen_costo_detalle.diff_costo_pct}`);
        }
        console.log(`  - APN25/27X10 detalle: ${filaApn.origen_costo_detalle.costo_kg_actual_lista}/kg -> ${filaApn.origen_costo_detalle.costo_kg_nuevo}/kg (${filaApn.origen_costo_detalle.diff_costo_pct}%)`);

        const packEnRadar = (radar.divergencias?.listas_b2b || []).find(
            r => ['CHB10X1', 'MFSP10X300'].includes(String(r.articulo_numero || '').toUpperCase())
                && r.origen_costo_detalle?.tipo === 'PACK'
        );
        if (packEnRadar) {
            console.log(`  - Pack en Radar: ${packEnRadar.articulo_numero} -> ${packEnRadar.origen_costo_detalle.formula_resumen}`);
        } else {
            const simFull = await costosGrafoService.simularCascada(pool, { tipo: 'FULL_GRAPH' });
            const packFull = (simFull.cambios?.listas_b2b || []).find(
                r => ['CHB10X1', 'MFSP10X300'].includes(String(r.articulo_numero || '').toUpperCase())
            );
            assert(packFull, 'Se esperaba encontrar CHB10x1 o MFSP10X300 en FULL_GRAPH');
            assert.strictEqual(packFull.origen_costo_detalle?.tipo, 'PACK', 'Pack debe tener origen_costo_detalle.tipo === PACK');
            console.log(`  - Pack verificado en FULL_GRAPH: ${packFull.articulo_numero} -> ${packFull.origen_costo_detalle.formula_resumen}`);
        }
        console.log(`✅ TEST 2 OK: APN25/27X10 -> ${filaApn.origen_costo_detalle.formula_resumen}`);

        // ------------------------------------------------------------------
        // TEST 3: Guardrails en recetas.js (Regla A, Regla B, Híbrido OK)
        // ------------------------------------------------------------------
        console.log('\n--- TEST 3: Candados inteligentes en recetas.js ---');
        // Regla A: descalce 2 kg sobre ficha de 10 kg (receta existente upsert)
        const resA = await invocarController(recetasController.crearReceta, {
            body: {
                articulo_numero: 'APN25/27X10',
                descripcion: 'Test descalce',
                upsert: true,
                ingredientes: [
                    { ingrediente_id: 1, nombre_ingrediente: 'Almendra Nonparei', unidad_medida: 'Kilo', cantidad: 2 }
                ],
                articulos: [],
                esProduccionExternaConArticuloPrincipal: false
            }
        });
        assert.strictEqual(resA.status, 409, `Regla A esperaba 409, recibió ${resA.status}: ${JSON.stringify(resA.body)}`);
        assert.strictEqual(resA.body?.codigo, 'DESCALCE_KILOS_RECETA_VS_FICHA');
        console.log(`  - Regla A OK: 409 ${resA.body.codigo}`);

        // Buscar un bulto primario SIN receta para probar Regla B + opt-in híbrido
        const candRes = await pool.query(`
            SELECT ba.articulo_id, ba.kilos_unidad::numeric(12,4) AS kilos_unidad, iba.ingrediente_id, i.nombre AS ing_nombre
            FROM public.ingrediente_bunker_articulos iba
            INNER JOIN public.bunker_articulos ba ON UPPER(TRIM(ba.articulo_id)) = UPPER(TRIM(iba.bunker_articulo_id))
            INNER JOIN public.ingredientes i ON i.id = iba.ingrediente_id
            WHERE COALESCE(iba.es_vinculo_costo_primario, false) = true
              AND COALESCE(ba.familia_id, 0) <> 42
              AND COALESCE(ba.kilos_unidad, 0) > 0
              AND COALESCE(ba.es_pack, false) = false
              AND COALESCE(ba.es_combo, false) = false
              AND NOT EXISTS (
                  SELECT 1 FROM public.recetas r WHERE UPPER(TRIM(r.articulo_numero)) = UPPER(TRIM(ba.articulo_id))
              )
            ORDER BY ba.articulo_id ASC
            LIMIT 1
        `);
        assert(candRes.rows.length > 0, 'Debe existir al menos un bulto primario sin receta para probar Regla B');
        const cand = candRes.rows[0];
        const candKg = Number(cand.kilos_unidad);
        console.log(`  - Candidato Regla B: ${cand.articulo_id} (${candKg} kg, ing #${cand.ingrediente_id} ${cand.ing_nombre})`);

        // Regla B sin confirmación -> 409
        const resB1 = await invocarController(recetasController.crearReceta, {
            body: {
                articulo_numero: cand.articulo_id,
                descripcion: 'Test bulto primario sin confirmar',
                upsert: true,
                ingredientes: [
                    { ingrediente_id: Number(cand.ingrediente_id), nombre_ingrediente: cand.ing_nombre, unidad_medida: 'Kilo', cantidad: candKg }
                ],
                articulos: [],
                esProduccionExternaConArticuloPrincipal: false
            }
        });
        assert.strictEqual(resB1.status, 409, `Regla B esperaba 409, recibió ${resB1.status}: ${JSON.stringify(resB1.body)}`);
        assert.strictEqual(resB1.body?.codigo, 'BULTO_PRIMARIO_REQUIERE_CONFIRMACION_HIBRIDA');
        console.log(`  - Regla B (sin confirmar) OK: 409 ${resB1.body.codigo}`);

        // Regla B CON confirmar_formato_hibrido: true y kilos coherentes -> 201
        const resB2 = await invocarController(recetasController.crearReceta, {
            body: {
                articulo_numero: cand.articulo_id,
                descripcion: 'Test formato hibrido confirmado',
                upsert: true,
                confirmar_formato_hibrido: true,
                ingredientes: [
                    { ingrediente_id: Number(cand.ingrediente_id), nombre_ingrediente: cand.ing_nombre, unidad_medida: 'Kilo', cantidad: candKg }
                ],
                articulos: [],
                esProduccionExternaConArticuloPrincipal: false
            }
        });
        assert.strictEqual(resB2.status, 201, `Híbrido confirmado esperaba 201, recibió ${resB2.status}: ${JSON.stringify(resB2.body)}`);
        createdHybridSku = cand.articulo_id;
        createdHybridRecetaId = resB2.body?.receta_id || null;
        console.log(`  - Regla B (confirmar_formato_hibrido=true) OK: 201 receta_id=${createdHybridRecetaId}`);
        console.log('✅ TEST 3 OK');

        // ------------------------------------------------------------------
        // TEST 4: Clasificación SQL de /pedidos-articulos
        // ------------------------------------------------------------------
        console.log('\n--- TEST 4: Clasificación bultos directos vs puente/mix ---');
        const skusBultos = ['APN25/27X10', 'NC36+X10', 'NMELCHX10', 'SZAAX25'];
        const mixSampleRes = await pool.query(`
            SELECT ba.articulo_id
            FROM public.bunker_articulos ba
            WHERE COALESCE(ba.familia_id, 0) = 42
              AND EXISTS (SELECT 1 FROM public.recetas r WHERE UPPER(TRIM(r.articulo_numero)) = UPPER(TRIM(ba.articulo_id)))
            ORDER BY ba.articulo_id ASC
            LIMIT 1
        `);
        const skuMix = mixSampleRes.rows[0]?.articulo_id || null;
        const skusCheck = skuMix ? [...skusBultos, skuMix] : skusBultos;

        const clsRes = await pool.query(`
            WITH input_skus AS (
                SELECT UNNEST($1::text[]) AS sug_num
            )
            SELECT
                inp.sug_num,
                ba_sug.familia_id,
                (rec_sug.id IS NOT NULL) AS tiene_receta,
                (
                    COALESCE(ba_sug.familia_id, 0) = 42
                    OR UPPER(TRIM(inp.sug_num)) LIKE 'PROD%'
                    OR LOWER(COALESCE(asug.nombre, '')) LIKE '%articulo puente%'
                    OR LOWER(COALESCE(asug.nombre, '')) LIKE '%artículo puente%'
                    OR LOWER(COALESCE(asug.nombre, '')) LIKE '%unidad productiva%'
                    OR EXISTS (
                        SELECT 1
                        FROM public.articulos_produccion_externa_relacion aper
                        WHERE UPPER(TRIM(COALESCE(aper.articulo_produccion_codigo, ''))) = UPPER(TRIM(inp.sug_num))
                           OR UPPER(TRIM(COALESCE(aper.articulo_kilo_codigo, ''))) = UPPER(TRIM(inp.sug_num))
                           OR UPPER(TRIM(COALESCE(aper.articulo_premezcla_codigo, ''))) = UPPER(TRIM(inp.sug_num))
                    )
                    OR (
                        rec_sug.id IS NOT NULL
                        AND (
                            (
                                SELECT COUNT(*)
                                FROM public.receta_ingredientes ri
                                LEFT JOIN public.ingredientes ing ON ing.id = ri.ingrediente_id
                                WHERE ri.receta_id = rec_sug.id
                                  AND COALESCE(ing.es_insumo, false) = false
                                  AND COALESCE(ing.rol_ingrediente, 'MATERIA_PRIMA') <> 'INSUMO_EMPAQUE'
                            ) > 1
                            OR EXISTS (
                                SELECT 1
                                FROM public.receta_ingredientes ri
                                INNER JOIN public.ingrediente_composicion ic ON ic.mix_id = ri.ingrediente_id
                                WHERE ri.receta_id = rec_sug.id
                            )
                        )
                    )
                ) AS es_puente_o_mix
            FROM input_skus inp
            LEFT JOIN public.bunker_articulos ba_sug ON UPPER(TRIM(ba_sug.articulo_id)) = UPPER(TRIM(inp.sug_num))
            LEFT JOIN public.articulos asug ON UPPER(TRIM(asug.numero)) = UPPER(TRIM(inp.sug_num))
            LEFT JOIN LATERAL (
                SELECT id FROM public.recetas r_s
                WHERE UPPER(TRIM(r_s.articulo_numero)) = UPPER(TRIM(inp.sug_num))
                ORDER BY r_s.fecha_creacion DESC NULLS LAST, r_s.id DESC
                LIMIT 1
            ) rec_sug ON true
        `, [skusCheck]);

        for (const row of clsRes.rows) {
            const skuU = String(row.sug_num).toUpperCase();
            if (skusBultos.includes(skuU)) {
                assert.strictEqual(row.es_puente_o_mix, false, `Bulto directo ${skuU} no debe clasificarse como puente/mix`);
                console.log(`  - ${skuU}: es_puente_o_mix=false -> es_bulto_directo=true (OK)`);
            } else if (skuMix && skuU === String(skuMix).toUpperCase()) {
                assert.strictEqual(row.es_puente_o_mix, true, `Mix/Puente ${skuU} debe clasificarse como puente/mix`);
                console.log(`  - ${skuU}: es_puente_o_mix=true (OK)`);
            }
        }
        console.log('✅ TEST 4 OK');

        // ------------------------------------------------------------------
        // TEST 5: sanearRecetaErroneaAPN2527X10.js (--dry-run -> --apply -> idempotente)
        // ------------------------------------------------------------------
        console.log('\n--- TEST 5: Script de saneamiento APN25/27X10 ---');
        const outDry = execFileSync(process.execPath, [SCRIPT_SANEAR, '--dry-run'], { encoding: 'utf8' });
        assert(outDry.includes('DRY-RUN'), 'Salida debe indicar DRY-RUN');
        const postDryRec = await pool.query(`SELECT id FROM public.recetas WHERE id = 413`);
        assert.strictEqual(postDryRec.rows.length, 1, '--dry-run no debe borrar recetas.id=413');
        console.log('  - --dry-run OK (sin mutaciones)');

        const outApply = execFileSync(process.execPath, [SCRIPT_SANEAR, '--apply'], { encoding: 'utf8' });
        assert(outApply.includes('APPLY OK'), 'Salida debe confirmar APPLY OK');
        const postApplyRec = await pool.query(`SELECT id FROM public.recetas WHERE id = 413`);
        assert.strictEqual(postApplyRec.rows.length, 0, '--apply debe borrar recetas.id=413');
        const postApplyBa = await pool.query(
            `SELECT costo_base::numeric(14,2) AS costo_base FROM public.bunker_articulos WHERE UPPER(TRIM(articulo_id)) = 'APN25/27X10'`
        );
        assert.strictEqual(Number(postApplyBa.rows[0].costo_base), 218116.80, 'costo_base debe quedar en 218116.80');

        const postPreciosApn = await pool.query(
            `SELECT id, precio_final FROM public.bunker_lista_articulos WHERE UPPER(TRIM(articulo_numero)) = 'APN25/27X10' ORDER BY id ASC`
        );
        assert.deepStrictEqual(postPreciosApn.rows, backupPreciosApn, 'precio_final de listas debe quedar intacto');
        const postIng161 = await pool.query(`SELECT id, costo_patron FROM public.ingredientes WHERE id = 161`);
        assert.strictEqual(Number(postIng161.rows[0].costo_patron), Number(backupIng161.costo_patron), '#161 costo_patron debe quedar intacto');

        const radarPost = await costosGrafoService.obtenerRadarCostos(pool);
        const ref161Post = (radarPost.alertas_referencia_bulto_ingrediente || []).filter(r => Number(r.ingrediente_id) === 161);
        assert.strictEqual(ref161Post.length, 0, `Tras sanear, #161 no debe tener alerta de referencia (tiene ${ref161Post.length})`);
        const apnDesalineadasPost = (radarPost.divergencias?.listas_b2b || []).filter(
            r => String(r.articulo_numero || '').toUpperCase() === 'APN25/27X10'
                && Number(r.costo_base_sobrescrito_actual) > 20000
                && Math.abs(Number(r.diff_precio || 0)) > 1.0
        );
        assert.strictEqual(apnDesalineadasPost.length, 0, `Listas con costo real 21811.68 no deben marcar caída tras sanear (tiene ${apnDesalineadasPost.length})`);
        console.log('  - --apply OK (receta 413 eliminada, costo_base=218116.80, ref #161=0, listas 21811.68 alineadas=0)');

        const outIdem = execFileSync(process.execPath, [SCRIPT_SANEAR, '--apply'], { encoding: 'utf8' });
        assert(outIdem.includes('ya no existe (idempotente)'), 'Segunda corrida debe detectar idempotencia');
        assert(outIdem.includes('recDeleted=0, costoUpdated=false'), 'Segunda corrida no debe mutar nada');
        console.log('  - Re-ejecución idempotente OK');
        console.log('✅ TEST 5 OK');

        console.log('\n🎉 TODOS LOS TESTS PASARON (5/5).');
    } finally {
        console.log('\n--- Restaurando snapshot de etiquetas_pruebas ---');
        const c = await pool.connect();
        try {
            await c.query('BEGIN');
            if (createdHybridRecetaId) {
                await c.query(`DELETE FROM public.receta_ingredientes WHERE receta_id = $1`, [createdHybridRecetaId]);
                await c.query(`DELETE FROM public.recetas WHERE id = $1`, [createdHybridRecetaId]);
            } else if (createdHybridSku) {
                const rDel = await c.query(`SELECT id FROM public.recetas WHERE UPPER(TRIM(articulo_numero)) = UPPER(TRIM($1))`, [createdHybridSku]);
                for (const rr of rDel.rows) {
                    await c.query(`DELETE FROM public.receta_ingredientes WHERE receta_id = $1`, [rr.id]);
                    await c.query(`DELETE FROM public.recetas WHERE id = $1`, [rr.id]);
                }
            }

            if (backupRec413) {
                const ex413 = await c.query(`SELECT id FROM public.recetas WHERE id = 413`);
                if (ex413.rows.length === 0) {
                    await c.query(
                        `INSERT INTO public.recetas (id, articulo_numero, descripcion, fecha_creacion, articulo_sugerido_numero, enlazado_externo)
                         VALUES ($1, $2, $3, $4, $5, $6)`,
                        [
                            backupRec413.id,
                            backupRec413.articulo_numero,
                            backupRec413.descripcion,
                            backupRec413.fecha_creacion,
                            backupRec413.articulo_sugerido_numero,
                            backupRec413.enlazado_externo
                        ]
                    );
                }
                await c.query(`DELETE FROM public.receta_ingredientes WHERE receta_id = 413`);
                for (const ri of backupRi413) {
                    await c.query(
                        `INSERT INTO public.receta_ingredientes (id, receta_id, nombre_ingrediente, unidad_medida, cantidad, ingrediente_id, fase_produccion)
                         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                        [ri.id, ri.receta_id, ri.nombre_ingrediente, ri.unidad_medida, ri.cantidad, ri.ingrediente_id, ri.fase_produccion]
                    );
                }
                await c.query(`SELECT setval(pg_get_serial_sequence('public.recetas', 'id'), GREATEST((SELECT COALESCE(MAX(id), 1) FROM public.recetas), 413))`);
                await c.query(`SELECT setval(pg_get_serial_sequence('public.receta_ingredientes', 'id'), GREATEST((SELECT COALESCE(MAX(id), 1) FROM public.receta_ingredientes), 1))`);
            }

            if (backupApnBa) {
                await c.query(
                    `UPDATE public.bunker_articulos SET costo_base = $1, updated_at = $2 WHERE articulo_id = $3`,
                    [backupApnBa.costo_base, backupApnBa.updated_at, backupApnBa.articulo_id]
                );
            }
            await c.query('COMMIT');
            console.log('✅ Snapshot de etiquetas_pruebas restaurado limpiamente.');
        } catch (errRest) {
            await c.query('ROLLBACK').catch(() => {});
            console.error('❌ Error restaurando snapshot:', errRest);
            process.exitCode = 1;
        } finally {
            c.release();
            await pool.end();
        }
    }
}

main().catch(err => {
    console.error('❌ Fallo en suite E2E:', err);
    process.exit(1);
});
