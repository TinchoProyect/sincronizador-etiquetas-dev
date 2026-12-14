'use strict';

/**
 * Sincronización bidireccional idempotente de `no_producido_por_lambda`
 * entre `public.bunker_articulos` y `public.stock_real_consolidado`.
 *
 * Incluye:
 *  - Fast-path 100% solo lectura cuando los 3 triggers ya están activos y no hay
 *    fraccionados con receta activa desincronizados.
 *  - Guarda para nodos Standby en modo `transaction_read_only = on`.
 *  - Triggers `AFTER INSERT/UPDATE` en `bunker_articulos` y `AFTER UPDATE` en
 *    `stock_real_consolidado` con guardia anti-recursión (`pg_trigger_depth() > 1`)
 *    y cláusula `WHEN (IS DISTINCT FROM)`.
 *  - Alineación segura de los fraccionados con receta activa (`modo_abastecimiento <> 'COMPRA_DIRECTA'`,
 *    `bunker_articulos.no_producido_por_lambda = false`, `stock_real_consolidado.no_producido_por_lambda = true`),
 *    excluyendo bultos cerrados auto-referenciados (>= 20 kg sin insumo de empaque).
 */

const FRACCIONADOS_CON_RECETA_ALINEABLES = Object.freeze([
    'MFSTx1',
    'MFSx1',
    'FGKx1K',
    'MFX2,5',
    'MSEGx5',
    'TSEx5'
]);

const TRIGGERS_ESPERADOS = Object.freeze([
    'trg_sync_no_producido_ba_upd',
    'trg_sync_no_producido_ba_ins',
    'trg_sync_no_producido_src_upd'
]);

const ADVISORY_LOCK_KEY = 7820261214;

const WHERE_CONTRADICTORIOS_SQL = `
    COALESCE(ba.no_producido_por_lambda, false) = false
    AND COALESCE(ba.modo_abastecimiento, 'AUTO') <> 'COMPRA_DIRECTA'
    AND COALESCE(src.no_producido_por_lambda, false) = true
    AND EXISTS (
        SELECT 1
        FROM public.recetas r
        JOIN public.receta_ingredientes ri ON ri.receta_id = r.id
        WHERE UPPER(BTRIM(r.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
    )
    AND NOT (
        COALESCE(ba.kilos_unidad, src.kilos_unidad, 0) >= 20
        AND NOT EXISTS (
            SELECT 1
            FROM public.recetas r2
            JOIN public.receta_ingredientes ri2 ON ri2.receta_id = r2.id
            JOIN public.ingredientes i2 ON i2.id = ri2.ingrediente_id
            WHERE UPPER(BTRIM(r2.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
              AND COALESCE(i2.es_insumo, false) = true
        )
    )
`;

async function asegurarSyncNoProducidoPorLambda(runner) {
    if (!runner || typeof runner.query !== 'function') {
        return { ok: false, fast_path: false, triggers_creados: 0, alineados: [], error: 'Runner DB inválido' };
    }

    // 1. Fast-path de solo lectura (compatible con Standby read-only)
    const trgRes = await runner.query(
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
    const triggersActivos = new Set(trgRes.rows.map(r => r.tgname));
    const faltanTriggers = TRIGGERS_ESPERADOS.some(t => !triggersActivos.has(t));

    const desyncRes = await runner.query(
        `SELECT COUNT(*)::int AS cnt
         FROM public.bunker_articulos ba
         JOIN public.stock_real_consolidado src
           ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
         WHERE ${WHERE_CONTRADICTORIOS_SQL}`
    );
    const cantDesync = Number(desyncRes.rows[0]?.cnt || 0);

    if (!faltanTriggers && cantDesync === 0) {
        return { ok: true, fast_path: true, triggers_creados: 0, alineados: [] };
    }

    // 2. Verificar si la base está en modo solo lectura (ej. Standby)
    const roRes = await runner.query('SHOW transaction_read_only');
    if (String(roRes.rows[0]?.transaction_read_only || '').toLowerCase() === 'on') {
        return { ok: true, fast_path: false, skipped_read_only: true, triggers_creados: 0, alineados: [] };
    }

    const isPool = typeof runner.connect === 'function' && typeof runner.release !== 'function';
    const client = isPool ? await runner.connect() : runner;

    try {
        if (isPool) {
            await client.query('BEGIN');
        }
        await client.query('SELECT pg_advisory_xact_lock($1)', [ADVISORY_LOCK_KEY]);

        await client.query(`
            CREATE OR REPLACE FUNCTION public.fn_sync_no_producido_por_lambda()
            RETURNS trigger
            LANGUAGE plpgsql
            AS $$
            BEGIN
                IF pg_trigger_depth() > 1 THEN
                    RETURN NEW;
                END IF;

                IF TG_TABLE_NAME = 'bunker_articulos' THEN
                    UPDATE public.stock_real_consolidado
                    SET no_producido_por_lambda = COALESCE(NEW.no_producido_por_lambda, false),
                        ultima_actualizacion = NOW()
                    WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM(NEW.articulo_id))
                      AND COALESCE(no_producido_por_lambda, false) IS DISTINCT FROM COALESCE(NEW.no_producido_por_lambda, false);
                ELSIF TG_TABLE_NAME = 'stock_real_consolidado' THEN
                    UPDATE public.bunker_articulos
                    SET no_producido_por_lambda = COALESCE(NEW.no_producido_por_lambda, false),
                        updated_at = NOW()
                    WHERE UPPER(BTRIM(articulo_id)) = UPPER(BTRIM(NEW.articulo_numero))
                      AND COALESCE(no_producido_por_lambda, false) IS DISTINCT FROM COALESCE(NEW.no_producido_por_lambda, false);
                END IF;

                RETURN NEW;
            END;
            $$;
        `);

        await client.query(`
            DROP TRIGGER IF EXISTS trg_sync_no_producido_ba_upd ON public.bunker_articulos;
            CREATE TRIGGER trg_sync_no_producido_ba_upd
                AFTER UPDATE OF no_producido_por_lambda ON public.bunker_articulos
                FOR EACH ROW
                WHEN (COALESCE(OLD.no_producido_por_lambda, false) IS DISTINCT FROM COALESCE(NEW.no_producido_por_lambda, false))
                EXECUTE FUNCTION public.fn_sync_no_producido_por_lambda();

            DROP TRIGGER IF EXISTS trg_sync_no_producido_ba_ins ON public.bunker_articulos;
            CREATE TRIGGER trg_sync_no_producido_ba_ins
                AFTER INSERT ON public.bunker_articulos
                FOR EACH ROW
                EXECUTE FUNCTION public.fn_sync_no_producido_por_lambda();

            DROP TRIGGER IF EXISTS trg_sync_no_producido_src_upd ON public.stock_real_consolidado;
            CREATE TRIGGER trg_sync_no_producido_src_upd
                AFTER UPDATE OF no_producido_por_lambda ON public.stock_real_consolidado
                FOR EACH ROW
                WHEN (COALESCE(OLD.no_producido_por_lambda, false) IS DISTINCT FROM COALESCE(NEW.no_producido_por_lambda, false))
                EXECUTE FUNCTION public.fn_sync_no_producido_por_lambda();
        `);

        const resAlign = await client.query(`
            UPDATE public.stock_real_consolidado src
            SET no_producido_por_lambda = false,
                ultima_actualizacion = NOW()
            FROM public.bunker_articulos ba
            WHERE UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
              AND ${WHERE_CONTRADICTORIOS_SQL}
            RETURNING src.articulo_numero
        `);

        if (isPool) {
            await client.query('COMMIT');
        }

        const alineados = resAlign.rows.map(r => r.articulo_numero);
        return {
            ok: true,
            fast_path: false,
            triggers_creados: 3,
            alineados
        };
    } catch (err) {
        if (isPool) {
            try { await client.query('ROLLBACK'); } catch (_) {}
        }
        throw err;
    } finally {
        if (isPool && typeof client.release === 'function') {
            client.release();
        }
    }
}

module.exports = {
    FRACCIONADOS_CON_RECETA_ALINEABLES,
    TRIGGERS_ESPERADOS,
    asegurarSyncNoProducidoPorLambda
};
