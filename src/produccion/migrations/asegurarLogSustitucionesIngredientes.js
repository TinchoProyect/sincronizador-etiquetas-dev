'use strict';

/**
 * Migración idempotente con fast-path read-only para crear la tabla de auditoría y reversión
 * `public.ingredientes_sustituciones_log`.
 * En arranques posteriores, al confirmar su existencia vía `information_schema.tables`,
 * retorna de inmediato con `ddl_emitidos: 0`.
 */
async function asegurarLogSustitucionesIngredientes(dbPool) {
    if (!dbPool || typeof dbPool.query !== 'function') {
        return { ok: false, fast_path: false, ddl_emitidos: 0, error: 'Pool DB inválido' };
    }

    const chk = await dbPool.query(`
        SELECT 1
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = 'ingredientes_sustituciones_log'
        LIMIT 1
    `);

    if (chk.rowCount > 0) {
        return { ok: true, fast_path: true, ddl_emitidos: 0 };
    }

    await dbPool.query(`
        CREATE TABLE IF NOT EXISTS public.ingredientes_sustituciones_log (
            id BIGSERIAL PRIMARY KEY,
            creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            operador TEXT NULL,
            origen_ingrediente_id INTEGER NOT NULL REFERENCES public.ingredientes(id),
            origen_nombre TEXT NOT NULL,
            destino_ingrediente_id INTEGER NOT NULL REFERENCES public.ingredientes(id),
            destino_nombre TEXT NOT NULL,
            modo_colision VARCHAR(30) NOT NULL DEFAULT 'SUMAR',
            motivo TEXT NULL,
            formulas_modificadas_count INTEGER NOT NULL DEFAULT 0,
            detalle_json JSONB NOT NULL DEFAULT '{}'::jsonb,
            costos_antes_despues_json JSONB NOT NULL DEFAULT '[]'::jsonb,
            revertido BOOLEAN NOT NULL DEFAULT FALSE,
            revertido_en TIMESTAMPTZ NULL
        )
    `);

    await dbPool.query(`
        CREATE INDEX IF NOT EXISTS idx_ing_sust_log_origen
            ON public.ingredientes_sustituciones_log (origen_ingrediente_id, creado_en DESC);
        CREATE INDEX IF NOT EXISTS idx_ing_sust_log_destino
            ON public.ingredientes_sustituciones_log (destino_ingrediente_id, creado_en DESC);
        CREATE INDEX IF NOT EXISTS idx_ing_sust_log_fecha
            ON public.ingredientes_sustituciones_log (creado_en DESC);
    `);

    return { ok: true, fast_path: false, ddl_emitidos: 2 };
}

module.exports = { asegurarLogSustitucionesIngredientes };
