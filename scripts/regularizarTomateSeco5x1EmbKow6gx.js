'use strict';

require('dotenv').config();

const { getSharedPool } = require('../src/shared/pgPoolFactory');

const TARGET_SKU = 'EMB-KOW6GX';
const PRESERVED_SKUS = ['TSEx5', 'TSEx3'];

function snapshotPreservados(rows) {
    return (rows || []).map((r) => ({
        articulo_id: r.articulo_id,
        no_producido_por_lambda: r.no_producido_por_lambda,
        modo_abastecimiento: r.modo_abastecimiento,
        minutos_mano_obra: r.minutos_mano_obra !== null ? Number(r.minutos_mano_obra) : null,
        receta_ids: r.receta_ids || [],
        listas_activas: Number(r.listas_activas || 0),
        stock_consolidado: r.stock_consolidado !== null ? Number(r.stock_consolidado) : null
    }));
}

async function leerEstadoPreservados(client) {
    const res = await client.query(`
        SELECT
            ba.articulo_id,
            ba.no_producido_por_lambda,
            ba.modo_abastecimiento,
            ba.minutos_mano_obra,
            COALESCE(
                (SELECT ARRAY_AGG(r.id ORDER BY r.id) FROM public.recetas r WHERE UPPER(BTRIM(r.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))),
                ARRAY[]::integer[]
            ) AS receta_ids,
            COALESCE(
                (SELECT COUNT(*) FROM public.bunker_lista_articulos bla WHERE UPPER(BTRIM(bla.articulo_numero)) = UPPER(BTRIM(ba.articulo_id)) AND COALESCE(bla.disponible, false) = true),
                0
            ) AS listas_activas,
            src.stock_consolidado
        FROM public.bunker_articulos ba
        LEFT JOIN public.stock_real_consolidado src ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
        WHERE ba.articulo_id = ANY($1)
        ORDER BY ba.articulo_id
    `, [PRESERVED_SKUS]);
    return snapshotPreservados(res.rows);
}

async function leerEstadoObjetivo(client) {
    const artRes = await client.query(`
        SELECT
            articulo_id,
            descripcion_generada,
            kilos_unidad,
            costo_base,
            es_pack,
            pack_unidades,
            pack_hijo_codigo,
            no_producido_por_lambda,
            modo_abastecimiento,
            minutos_mano_obra,
            tarifa_colaborador_id,
            propiedades_dinamicas
        FROM public.bunker_articulos
        WHERE UPPER(BTRIM(articulo_id)) = $1
    `, [TARGET_SKU]);

    const recRes = await client.query(`
        SELECT
            r.id,
            r.articulo_numero,
            r.articulo_sugerido_numero,
            (SELECT COUNT(*) FROM public.receta_ingredientes ri WHERE ri.receta_id = r.id) AS cant_ingredientes,
            (SELECT COUNT(*) FROM public.receta_articulos ra WHERE ra.receta_id = r.id) AS cant_articulos
        FROM public.recetas r
        WHERE UPPER(BTRIM(r.articulo_numero)) = $1
        ORDER BY r.id
    `, [TARGET_SKU]);

    const stockRes = await client.query(`
        SELECT articulo_numero, stock_consolidado, no_producido_por_lambda, es_pack, pack_unidades, pack_hijo_codigo
        FROM public.stock_real_consolidado
        WHERE UPPER(BTRIM(articulo_numero)) = $1
    `, [TARGET_SKU]);

    const listasRes = await client.query(`
        SELECT lista_id, disponible, mano_obra_activa, costo_tiempo, minutos_mano_obra, tarifa_colaborador_id, precio_final
        FROM public.bunker_lista_articulos
        WHERE UPPER(BTRIM(articulo_numero)) = $1
        ORDER BY lista_id
    `, [TARGET_SKU]);

    const lotesRes = await client.query(`
        SELECT
            bld.id AS destino_row_id,
            bld.vinculo_id,
            bld.cantidad_asignada,
            bld.kilos_asignados,
            bld.costo_kilo_al_momento,
            blv.lote_codigo_corto,
            blv.proveedor_nombre,
            blv.producto_codigo,
            blv.articulo_descripcion
        FROM public.bunker_lotes_destinos bld
        INNER JOIN public.bunker_lotes_vinculos blv ON blv.id = bld.vinculo_id
        WHERE UPPER(BTRIM(bld.destino_id)) = $1
        ORDER BY blv.fecha_vinculacion DESC NULLS LAST
    `, [TARGET_SKU]);

    return {
        articulo: artRes.rows[0] || null,
        recetas: recRes.rows,
        stock: stockRes.rows[0] || null,
        listas: listasRes.rows,
        lotes: lotesRes.rows
    };
}

/**
 * Regulariza exclusivamente EMB-KOW6GX para que opere como COMPRA_DIRECTA (LDN 1),
 * sin tocar TSEx5, TSEx3, stock físico, vínculos de lote ni listas B2B apagadas.
 */
async function regularizarEmbKow6gx({ db, aplicar = false, confirmarProduccion = false, logger = console } = {}) {
    const pool = db || getSharedPool();
    const dbName = String(process.env.DB_NAME || pool?.options?.database || '').trim();

    if (aplicar && dbName === 'etiquetas' && !confirmarProduccion) {
        throw new Error('Bloqueado: aplicar sobre BD productiva "etiquetas" requiere explícitamente --confirmar-produccion.');
    }

    const client = await pool.connect();
    try {
        const preservadosAntes = await leerEstadoPreservados(client);
        const antes = await leerEstadoObjetivo(client);

        if (!antes.articulo) {
            return {
                ok: true,
                encontrado: false,
                aplicado: false,
                dbName,
                mensaje: `Artículo ${TARGET_SKU} no existe en ${dbName}; nada que regularizar.`,
                antes,
                despues: antes,
                preservadosAntes,
                preservadosDespues: preservadosAntes
            };
        }

        const listasActivas = antes.listas.filter((l) => l.disponible === true);
        if (listasActivas.length > 0) {
            logger.warn(`[REGULARIZAR-${TARGET_SKU}] Aviso: ${listasActivas.length} lista(s) tienen disponible=true y NO serán modificadas.`);
        }

        const recetaIds = antes.recetas.map((r) => Number(r.id)).filter(Boolean);

        if (!aplicar) {
            return {
                ok: true,
                encontrado: true,
                aplicado: false,
                dryRun: true,
                dbName,
                recetaIdsAEliminar: recetaIds,
                listasDisponiblesFalseAActualizar: antes.listas.filter((l) => l.disponible === false).length,
                antes,
                despues: antes,
                preservadosAntes,
                preservadosDespues: preservadosAntes
            };
        }

        await client.query('BEGIN');

        let deletedIng = 0;
        let deletedArt = 0;
        let deletedRec = 0;

        if (recetaIds.length > 0) {
            const delIngRes = await client.query(
                `DELETE FROM public.receta_ingredientes WHERE receta_id = ANY($1::int[])`,
                [recetaIds]
            );
            deletedIng = delIngRes.rowCount || 0;

            const delArtRes = await client.query(
                `DELETE FROM public.receta_articulos WHERE receta_id = ANY($1::int[])`,
                [recetaIds]
            );
            deletedArt = delArtRes.rowCount || 0;

            const delRecRes = await client.query(
                `DELETE FROM public.recetas WHERE id = ANY($1::int[]) AND UPPER(BTRIM(articulo_numero)) = $2`,
                [recetaIds, TARGET_SKU]
            );
            deletedRec = delRecRes.rowCount || 0;
        }

        const updArtRes = await client.query(`
            UPDATE public.bunker_articulos
            SET
                no_producido_por_lambda = true,
                modo_abastecimiento = 'COMPRA_DIRECTA',
                minutos_mano_obra = 0,
                tarifa_colaborador_id = NULL,
                propiedades_dinamicas = COALESCE(propiedades_dinamicas, '{}'::jsonb) - 'asistente_minutos' - 'asistente_colaborador_id',
                updated_at = NOW()
            WHERE UPPER(BTRIM(articulo_id)) = $1
        `, [TARGET_SKU]);

        const updStockRes = await client.query(`
            UPDATE public.stock_real_consolidado
            SET no_producido_por_lambda = true
            WHERE UPPER(BTRIM(articulo_numero)) = $1
        `, [TARGET_SKU]);

        const updListasRes = await client.query(`
            UPDATE public.bunker_lista_articulos
            SET
                mano_obra_activa = false,
                costo_tiempo = 0,
                minutos_mano_obra = 0,
                tarifa_colaborador_id = NULL,
                updated_at = NOW()
            WHERE UPPER(BTRIM(articulo_numero)) = $1
              AND COALESCE(disponible, false) = false
        `, [TARGET_SKU]);

        const despues = await leerEstadoObjetivo(client);
        const preservadosDespues = await leerEstadoPreservados(client);

        if (JSON.stringify(preservadosAntes) !== JSON.stringify(preservadosDespues)) {
            throw new Error(`Abortado: se detectó variación inesperada en artículos preservados (${PRESERVED_SKUS.join(', ')})`);
        }
        if (antes.lotes.length !== despues.lotes.length || JSON.stringify(antes.lotes) !== JSON.stringify(despues.lotes)) {
            throw new Error(`Abortado: los vínculos de lote de ${TARGET_SKU} cambiaron durante la regularización.`);
        }
        if (antes.stock && (!despues.stock || Number(antes.stock.stock_consolidado) !== Number(despues.stock.stock_consolidado))) {
            throw new Error(`Abortado: el stock físico de ${TARGET_SKU} cambió durante la regularización.`);
        }

        await client.query('COMMIT');

        return {
            ok: true,
            encontrado: true,
            aplicado: true,
            dryRun: false,
            dbName,
            cambios: {
                receta_ingredientes_eliminados: deletedIng,
                receta_articulos_eliminados: deletedArt,
                recetas_eliminadas: deletedRec,
                bunker_articulos_actualizados: updArtRes.rowCount || 0,
                stock_real_actualizados: updStockRes.rowCount || 0,
                listas_apagadas_limpiadas: updListasRes.rowCount || 0
            },
            antes,
            despues,
            preservadosAntes,
            preservadosDespues
        };
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const aplicar = args.includes('--aplicar');
    const confirmarProduccion = args.includes('--confirmar-produccion');
    const pool = getSharedPool();

    regularizarEmbKow6gx({ db: pool, aplicar, confirmarProduccion })
        .then((res) => {
            console.log(JSON.stringify({
                modo: aplicar ? 'APLICAR' : 'DRY_RUN',
                ...res
            }, null, 2));
        })
        .catch((err) => {
            console.error('❌ Error regularizando EMB-KOW6GX:', err.message);
            process.exitCode = 1;
        })
        .finally(async () => {
            await pool.end();
        });
}

module.exports = {
    TARGET_SKU,
    PRESERVED_SKUS,
    regularizarEmbKow6gx
};
