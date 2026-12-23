'use strict';

/**
 * Esquema aditivo e idempotente para Abastecimiento por Desarme Top-Down
 * (`Pack cerrado en depósito -> Unidad suelta`).
 *
 * Semánticamente separado de los packs virtuales Bottom-Up (`es_pack` / `pack_hijo_codigo`),
 * para jamás afectar valuación en `capitalMercaderiaService`, facturación por pack ni LDN.
 *
 * Incluye:
 *  - Fast-path 100% solo lectura cuando columnas, constraints, índices y trigger ya existen.
 *  - Guarda para nodos Standby (`transaction_read_only = on`).
 *  - Serialización con `pg_advisory_xact_lock`.
 *  - Trigger `AFTER INSERT OR UPDATE` en `public.bunker_articulos` que espeja
 *    `origen_desarme_pack_codigo` y `origen_desarme_unidades` hacia `public.stock_real_consolidado`.
 */

const ADVISORY_LOCK_KEY = 7820261223;
const COLUMNAS_ESPERADAS = Object.freeze([
    'origen_desarme_pack_codigo',
    'origen_desarme_unidades'
]);
const CONSTRAINTS_ESPERADOS = Object.freeze([
    'chk_ba_origen_desarme_valido',
    'chk_src_origen_desarme_valido'
]);
const INDICES_ESPERADOS = Object.freeze([
    'idx_ba_origen_desarme_pack',
    'idx_src_origen_desarme_pack'
]);
const TRIGGER_ESPERADO = 'trg_sync_origen_desarme_ba';

let _esquemaVerificadoCache = false;

function resetearCacheEsquemaDesarmePack() {
    _esquemaVerificadoCache = false;
}

async function esquemaDesarmePackYaAplicado(runner) {
    const [colsRes, consRes, idxRes, trgRes] = await Promise.all([
        runner.query(
            `SELECT table_name, column_name
             FROM information_schema.columns
             WHERE table_schema = 'public'
               AND table_name IN ('bunker_articulos', 'stock_real_consolidado')
               AND column_name = ANY($1::text[])`,
            [COLUMNAS_ESPERADAS]
        ),
        runner.query(
            `SELECT conname
             FROM pg_constraint c
             JOIN pg_class cl ON cl.oid = c.conrelid
             JOIN pg_namespace n ON n.oid = cl.relnamespace
             WHERE n.nspname = 'public'
               AND cl.relname IN ('bunker_articulos', 'stock_real_consolidado')
               AND c.conname = ANY($1::text[])`,
            [CONSTRAINTS_ESPERADOS]
        ),
        runner.query(
            `SELECT indexname
             FROM pg_indexes
             WHERE schemaname = 'public'
               AND tablename IN ('bunker_articulos', 'stock_real_consolidado')
               AND indexname = ANY($1::text[])`,
            [INDICES_ESPERADOS]
        ),
        runner.query(
            `SELECT t.tgname
             FROM pg_trigger t
             JOIN pg_class c ON c.oid = t.tgrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public'
               AND c.relname = 'bunker_articulos'
               AND NOT t.tgisinternal
               AND t.tgenabled <> 'D'
               AND t.tgname = $1`,
            [TRIGGER_ESPERADO]
        )
    ]);

    return (
        colsRes.rowCount === 4 &&
        consRes.rowCount === CONSTRAINTS_ESPERADOS.length &&
        idxRes.rowCount === INDICES_ESPERADOS.length &&
        trgRes.rowCount === 1
    );
}

async function asegurarEsquemaDesarmePack(runner, { force = false } = {}) {
    if (!runner || typeof runner.query !== 'function') {
        return { ok: false, fast_path: false, ddl_emitidos: 0, error: 'Runner DB inválido' };
    }

    if (_esquemaVerificadoCache && !force) {
        return { ok: true, fast_path: true, cached: true, ddl_emitidos: 0 };
    }

    // 1. Fast-path 100% solo lectura (compatible con Standby read-only)
    const yaAplicado = await esquemaDesarmePackYaAplicado(runner);
    if (yaAplicado) {
        _esquemaVerificadoCache = true;
        return { ok: true, fast_path: true, ddl_emitidos: 0 };
    }

    // 2. Guarda para nodos en solo lectura
    const roRes = await runner.query('SHOW transaction_read_only');
    if (String(roRes.rows[0]?.transaction_read_only || '').toLowerCase() === 'on') {
        return { ok: true, fast_path: false, skipped_read_only: true, ddl_emitidos: 0 };
    }

    const isPool = typeof runner.connect === 'function' && typeof runner.release !== 'function';
    const client = isPool ? await runner.connect() : runner;
    let ddlEmitidos = 0;

    try {
        if (isPool) {
            await client.query('BEGIN');
        }
        await client.query('SELECT pg_advisory_xact_lock($1)', [ADVISORY_LOCK_KEY]);

        // Re-check bajo advisory lock
        if (await esquemaDesarmePackYaAplicado(client)) {
            if (isPool) await client.query('COMMIT');
            _esquemaVerificadoCache = true;
            return { ok: true, fast_path: true, ddl_emitidos: 0 };
        }

        await client.query(`
            ALTER TABLE public.bunker_articulos
                ADD COLUMN IF NOT EXISTS origen_desarme_pack_codigo VARCHAR(60),
                ADD COLUMN IF NOT EXISTS origen_desarme_unidades INTEGER;

            ALTER TABLE public.stock_real_consolidado
                ADD COLUMN IF NOT EXISTS origen_desarme_pack_codigo VARCHAR(60),
                ADD COLUMN IF NOT EXISTS origen_desarme_unidades INTEGER;
        `);
        ddlEmitidos += 2;

        // Constraints CHECK idempotentes
        const baChk = await client.query(
            `SELECT 1 FROM pg_constraint
             WHERE conrelid = 'public.bunker_articulos'::regclass
               AND conname = 'chk_ba_origen_desarme_valido'
             LIMIT 1`
        );
        if (baChk.rowCount === 0) {
            await client.query(`
                ALTER TABLE public.bunker_articulos
                ADD CONSTRAINT chk_ba_origen_desarme_valido
                CHECK (
                    (origen_desarme_pack_codigo IS NULL AND origen_desarme_unidades IS NULL)
                    OR (
                        NULLIF(BTRIM(origen_desarme_pack_codigo), '') IS NOT NULL
                        AND origen_desarme_unidades >= 2
                        AND UPPER(BTRIM(origen_desarme_pack_codigo)) <> UPPER(BTRIM(articulo_id))
                    )
                )
            `);
            ddlEmitidos += 1;
        }

        const srcChk = await client.query(
            `SELECT 1 FROM pg_constraint
             WHERE conrelid = 'public.stock_real_consolidado'::regclass
               AND conname = 'chk_src_origen_desarme_valido'
             LIMIT 1`
        );
        if (srcChk.rowCount === 0) {
            await client.query(`
                ALTER TABLE public.stock_real_consolidado
                ADD CONSTRAINT chk_src_origen_desarme_valido
                CHECK (
                    (origen_desarme_pack_codigo IS NULL AND origen_desarme_unidades IS NULL)
                    OR (
                        NULLIF(BTRIM(origen_desarme_pack_codigo), '') IS NOT NULL
                        AND origen_desarme_unidades >= 2
                        AND UPPER(BTRIM(origen_desarme_pack_codigo)) <> UPPER(BTRIM(articulo_numero))
                    )
                )
            `);
            ddlEmitidos += 1;
        }

        // Índices parciales
        await client.query(`
            CREATE INDEX IF NOT EXISTS idx_ba_origen_desarme_pack
                ON public.bunker_articulos (UPPER(BTRIM(origen_desarme_pack_codigo)))
                WHERE origen_desarme_pack_codigo IS NOT NULL;

            CREATE INDEX IF NOT EXISTS idx_src_origen_desarme_pack
                ON public.stock_real_consolidado (UPPER(BTRIM(origen_desarme_pack_codigo)))
                WHERE origen_desarme_pack_codigo IS NOT NULL;
        `);
        ddlEmitidos += 2;

        // Trigger unidireccional bunker_articulos -> stock_real_consolidado
        await client.query(`
            CREATE OR REPLACE FUNCTION public.fn_sync_origen_desarme_ba_a_src()
            RETURNS trigger
            LANGUAGE plpgsql
            AS $$
            BEGIN
                IF pg_trigger_depth() > 1 THEN
                    RETURN NEW;
                END IF;

                UPDATE public.stock_real_consolidado
                SET origen_desarme_pack_codigo = NEW.origen_desarme_pack_codigo,
                    origen_desarme_unidades = NEW.origen_desarme_unidades,
                    ultima_actualizacion = NOW()
                WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM(NEW.articulo_id))
                  AND (
                      origen_desarme_pack_codigo IS DISTINCT FROM NEW.origen_desarme_pack_codigo
                      OR origen_desarme_unidades IS DISTINCT FROM NEW.origen_desarme_unidades
                  );

                RETURN NEW;
            END;
            $$;

            DROP TRIGGER IF EXISTS trg_sync_origen_desarme_ba ON public.bunker_articulos;
            CREATE TRIGGER trg_sync_origen_desarme_ba
                AFTER INSERT OR UPDATE OF origen_desarme_pack_codigo, origen_desarme_unidades
                ON public.bunker_articulos
                FOR EACH ROW
                EXECUTE FUNCTION public.fn_sync_origen_desarme_ba_a_src();
        `);
        ddlEmitidos += 1;

        if (isPool) {
            await client.query('COMMIT');
        }
        _esquemaVerificadoCache = true;
        return { ok: true, fast_path: false, ddl_emitidos: ddlEmitidos };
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
    COLUMNAS_ESPERADAS,
    CONSTRAINTS_ESPERADOS,
    INDICES_ESPERADOS,
    TRIGGER_ESPERADO,
    resetearCacheEsquemaDesarmePack,
    esquemaDesarmePackYaAplicado,
    asegurarEsquemaDesarmePack
};
