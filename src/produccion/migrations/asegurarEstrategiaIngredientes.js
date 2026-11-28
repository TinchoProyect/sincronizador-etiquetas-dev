'use strict';

/**
 * Migración idempotente con fast-path read-only para agregar `estrategia_busqueda_json JSONB NULL`
 * a `public.ingredientes`, permitiendo persistir Filtros Soberanos (Capa 3) directamente sobre
 * ingredientes de fábrica (incluidos los huérfanos sin artículo Búnker vinculado).
 */
async function asegurarEstrategiaIngredientes(dbPool) {
    if (!dbPool || typeof dbPool.query !== 'function') {
        return { ok: false, fast_path: false, ddl_emitidos: 0, error: 'Pool DB inválido' };
    }

    const chk = await dbPool.query(`
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'ingredientes'
          AND column_name = 'estrategia_busqueda_json'
        LIMIT 1
    `);

    if (chk.rowCount > 0) {
        return { ok: true, fast_path: true, ddl_emitidos: 0 };
    }

    await dbPool.query(`
        ALTER TABLE public.ingredientes
        ADD COLUMN IF NOT EXISTS estrategia_busqueda_json JSONB NULL
    `);

    return { ok: true, fast_path: false, ddl_emitidos: 1 };
}

module.exports = { asegurarEstrategiaIngredientes };
