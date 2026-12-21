/**
 * Saneamiento puntual e idempotente de la receta errónea id=413 sobre APN25/27X10.
 *
 * Qué corrige (solo con --apply):
 *   1. Verifica que recetas.id = 413 pertenezca a APN25/27X10 y nunca haya sido ejecutada en carros.
 *   2. Elimina sus filas de public.receta_ingredientes y la cabecera public.recetas (id=413).
 *   3. Restaura public.bunker_articulos.costo_base de APN25/27X10 a $218.116,80
 *      (10 kg × $21.811,68/kg alineado al ingrediente #161 y a las listas vigentes).
 *   4. NO modifica bunker_lista_articulos.precio_final ni ingredientes.costo_patron.
 *
 * Uso:
 *   node scripts/sanearRecetaErroneaAPN2527X10.js            # --dry-run por defecto (solo lectura)
 *   node scripts/sanearRecetaErroneaAPN2527X10.js --dry-run  # solo lectura explícito
 *   node scripts/sanearRecetaErroneaAPN2527X10.js --apply    # aplica en transacción BEGIN...COMMIT
 */
'use strict';

const pool = require('../src/produccion/config/database');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');

const TARGET_SKU = 'APN25/27X10';
const TARGET_RECETA_ID = 413;
const TARGET_ING_ID = 161;
const TARGET_COSTO_BASE = 218116.80;

async function main() {
    const args = process.argv.slice(2);
    const applyMode = args.includes('--apply');
    const modeLabel = applyMode ? 'APPLY (escritura transaccional)' : 'DRY-RUN (solo lectura)';

    console.log(`=== Saneamiento ${TARGET_SKU} / receta_id=${TARGET_RECETA_ID} — ${modeLabel} ===`);

    const client = await pool.connect();
    let inTx = false;
    try {
        const dbInfo = await client.query(`SELECT current_database() AS db, inet_server_addr()::text AS addr`);
        console.log(`BD destino: ${dbInfo.rows[0].db} | server_addr: ${dbInfo.rows[0].addr || 'local'}`);

        // 1. Verificar artículo APN25/27X10
        const baRes = await client.query(
            `SELECT articulo_id, descripcion_generada, kilos_unidad::numeric(12,4) AS kilos_unidad,
                    costo_base::numeric(14,2) AS costo_base, updated_at
             FROM public.bunker_articulos
             WHERE UPPER(TRIM(articulo_id)) = $1
             LIMIT 1`,
            [TARGET_SKU]
        );
        if (baRes.rows.length === 0) {
            throw new Error(`No se encontró el artículo ${TARGET_SKU} en public.bunker_articulos`);
        }
        const ba = baRes.rows[0];
        const kilosUnidad = Number(ba.kilos_unidad || 0);
        const costoActual = Number(ba.costo_base || 0);
        if (Math.abs(kilosUnidad - 10) > 0.001) {
            throw new Error(`ABORTADO: ${TARGET_SKU} tiene kilos_unidad=${kilosUnidad} (se esperaba 10.0000)`);
        }
        console.log(`Ficha ${ba.articulo_id}: kilos_unidad=${kilosUnidad}, costo_base_actual=${costoActual.toFixed(2)}, target=${TARGET_COSTO_BASE.toFixed(2)}`);

        // 2. Verificar receta_id = 413 (idempotente si ya no existe)
        const recRes = await client.query(
            `SELECT id, articulo_numero, descripcion, fecha_creacion, articulo_sugerido_numero
             FROM public.recetas
             WHERE id = $1
             LIMIT 1`,
            [TARGET_RECETA_ID]
        );
        const rec = recRes.rows[0] || null;
        if (rec) {
            if (String(rec.articulo_numero || '').trim().toUpperCase() !== TARGET_SKU) {
                throw new Error(`ABORTADO: recetas.id=${TARGET_RECETA_ID} pertenece a "${rec.articulo_numero}", no a ${TARGET_SKU}`);
            }
            const riRes = await client.query(
                `SELECT id, ingrediente_id, nombre_ingrediente, unidad_medida, cantidad
                 FROM public.receta_ingredientes
                 WHERE receta_id = $1
                 ORDER BY id ASC`,
                [TARGET_RECETA_ID]
            );
            console.log(`Receta encontrada: id=${rec.id}, sku=${rec.articulo_numero}, fecha=${rec.fecha_creacion}, items=${riRes.rows.length}`);
            for (const item of riRes.rows) {
                console.log(`  - ri.id=${item.id}: #${item.ingrediente_id} ${item.nombre_ingrediente} (${item.cantidad} ${item.unidad_medida})`);
            }
        } else {
            console.log(`Receta id=${TARGET_RECETA_ID} ya no existe (idempotente).`);
        }

        // 3. Verificar que no haya carros ejecutados para APN25/27X10
        const carrosRes = await client.query(
            `SELECT COUNT(*)::int AS cnt
             FROM public.carros_articulos
             WHERE UPPER(TRIM(articulo_numero)) = $1`,
            [TARGET_SKU]
        );
        const carrosCnt = Number(carrosRes.rows[0]?.cnt || 0);
        if (carrosCnt > 0) {
            throw new Error(`ABORTADO: se encontraron ${carrosCnt} filas en public.carros_articulos para ${TARGET_SKU}`);
        }
        console.log(`Verificación carros_articulos para ${TARGET_SKU}: ${carrosCnt} fila(s) (OK).`);

        // 4. Verificar ingrediente #161 y listas activas (sin modificarlas)
        const ingRes = await client.query(
            `SELECT id, nombre, costo_patron::numeric(14,2) AS costo_patron
             FROM public.ingredientes
             WHERE id = $1
             LIMIT 1`,
            [TARGET_ING_ID]
        );
        if (ingRes.rows.length === 0) {
            throw new Error(`No se encontró el ingrediente #${TARGET_ING_ID}`);
        }
        const ing161 = ingRes.rows[0];
        const ingCostoKg = Number(ing161.costo_patron || 0);
        const targetKg = TARGET_COSTO_BASE / 10;
        console.log(`Ingrediente #${ing161.id} (${ing161.nombre}): costo_patron=${ingCostoKg.toFixed(2)}/kg (target_kg=${targetKg.toFixed(2)}/kg).`);

        const listasRes = await client.query(
            `SELECT la.id, la.lista_id, lp.nombre AS lista_nombre, la.disponible,
                    la.costo_base_sobrescrito::numeric(14,2) AS costo_base_sobrescrito,
                    la.precio_final::numeric(14,2) AS precio_final
             FROM public.bunker_lista_articulos la
             LEFT JOIN public.bunker_listas_precios lp ON lp.id = la.lista_id
             WHERE UPPER(TRIM(la.articulo_numero)) = $1
             ORDER BY la.lista_id ASC`,
            [TARGET_SKU]
        );
        const listasActivas = listasRes.rows.filter(r => r.disponible === true);
        const listasConDesvio = listasActivas.filter(r =>
            r.costo_base_sobrescrito !== null && Math.abs(Number(r.costo_base_sobrescrito) - targetKg) > 1.0
        );
        console.log(`Listas activas de ${TARGET_SKU}: ${listasActivas.length} (desvío > $1/kg vs target: ${listasConDesvio.length}).`);
        if (listasConDesvio.length > 0) {
            console.log('AVISO: algunas listas activas tienen costo_base_sobrescrito distinto al target:');
            for (const l of listasConDesvio) {
                console.log(`  - [${l.lista_id}] ${l.lista_nombre}: sob=${l.costo_base_sobrescrito}/kg, precio_final=${l.precio_final}`);
            }
        }
        if (Math.abs(ingCostoKg - targetKg) > 1.0) {
            console.log(`AVISO: ingrediente #${TARGET_ING_ID} costo_patron (${ingCostoKg.toFixed(2)}) difiere > $1/kg de ${targetKg.toFixed(2)}.`);
        }

        const necesitaBorrarReceta = Boolean(rec);
        const necesitaActualizarCosto = Math.abs(costoActual - TARGET_COSTO_BASE) > 0.01;

        if (!applyMode) {
            console.log('\n[DRY-RUN] Acciones previstas (NO ejecutadas):');
            console.log(`  - Borrar receta_ingredientes de receta_id=${TARGET_RECETA_ID}: ${necesitaBorrarReceta ? 'SÍ' : 'NO (ya ausente)'}`);
            console.log(`  - Borrar recetas id=${TARGET_RECETA_ID}: ${necesitaBorrarReceta ? 'SÍ' : 'NO (ya ausente)'}`);
            console.log(`  - Actualizar bunker_articulos.costo_base de ${TARGET_SKU}: ${necesitaActualizarCosto ? `${costoActual.toFixed(2)} -> ${TARGET_COSTO_BASE.toFixed(2)}` : 'NO (ya alineado)'}`);
            console.log('  - bunker_lista_articulos.precio_final: INTACTO');
            console.log(`  - ingredientes.costo_patron (#${TARGET_ING_ID}): INTACTO`);
            return;
        }

        await client.query('BEGIN');
        inTx = true;

        let riDeleted = 0;
        let recDeleted = 0;
        let costoUpdated = false;

        if (necesitaBorrarReceta) {
            const delRi = await client.query(
                `DELETE FROM public.receta_ingredientes WHERE receta_id = $1`,
                [TARGET_RECETA_ID]
            );
            riDeleted = delRi.rowCount || 0;

            const delRec = await client.query(
                `DELETE FROM public.recetas WHERE id = $1 AND UPPER(TRIM(articulo_numero)) = $2`,
                [TARGET_RECETA_ID, TARGET_SKU]
            );
            recDeleted = delRec.rowCount || 0;
        }

        if (necesitaActualizarCosto) {
            await client.query(
                `UPDATE public.bunker_articulos
                 SET costo_base = $1, updated_at = NOW()
                 WHERE UPPER(TRIM(articulo_id)) = $2`,
                [TARGET_COSTO_BASE, TARGET_SKU]
            );
            costoUpdated = true;
        }

        await client.query('COMMIT');
        inTx = false;

        console.log(`\n[APPLY OK] riDeleted=${riDeleted}, recDeleted=${recDeleted}, costoUpdated=${costoUpdated} (target=${TARGET_COSTO_BASE.toFixed(2)}).`);

        // 5. Verificar post-estado en el Radar (solo lectura)
        const radar = await costosGrafoService.obtenerRadarCostos(pool);
        const filasApn = (radar.divergencias?.listas_b2b || []).filter(
            r => r.disponible === true
                && String(r.articulo_numero || '').trim().toUpperCase() === TARGET_SKU
                && Math.abs(Number(r.diff_precio || 0)) > 1.0
        );
        const refs161 = (radar.alertas_referencia_bulto_ingrediente || []).filter(
            r => Number(r.ingrediente_id) === TARGET_ING_ID
        );
        console.log(`[POST-RADAR] Filas activas > $1 para ${TARGET_SKU}: ${filasApn.length}`);
        console.log(`[POST-RADAR] Alertas de referencia para #${TARGET_ING_ID}: ${refs161.length}`);
    } catch (err) {
        if (inTx) {
            await client.query('ROLLBACK').catch(() => {});
        }
        console.error(`ERROR: ${err.message}`);
        process.exitCode = 1;
    } finally {
        client.release();
        await pool.end();
    }
}

main();
