'use strict';

/**
 * Migración idempotente con fast-path read-only para soporte de ajustes en caliente
 * y overrides puntuales en Carros de Producción Internos (Paso 2).
 *
 * Tablas creadas:
 *   1. public.carros_articulos_receta_overrides:
 *      Reemplazos puntuales acotados a un carro (`alcance = 'SOLO_ESTE_CARRO'`) sin
 *      modificar `receta_ingredientes` ni `bunker_articulos.costo_base`.
 *   2. public.carros_cambios_consumo_log:
 *      Auditoría inmutable append-only de cada ajuste de receta/insumo realizado desde
 *      un carro interno (tanto `RECETA_MAESTRA` como `SOLO_ESTE_CARRO`).
 *      No posee ON DELETE CASCADE para preservar trazabilidad histórica.
 */
async function asegurarEsquemaAjustesEnCalienteCarros(dbPool) {
    if (!dbPool || typeof dbPool.query !== 'function') {
        return { ok: false, fast_path: false, ddl_emitidos: 0, error: 'Pool DB inválido' };
    }

    const chk = await dbPool.query(`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN ('carros_articulos_receta_overrides', 'carros_cambios_consumo_log')
    `);

    const existentes = new Set(chk.rows.map(r => r.table_name));
    if (
        existentes.has('carros_articulos_receta_overrides') &&
        existentes.has('carros_cambios_consumo_log')
    ) {
        return { ok: true, fast_path: true, ddl_emitidos: 0 };
    }

    let ddlEmitidos = 0;

    if (!existentes.has('carros_articulos_receta_overrides')) {
        await dbPool.query(`
            CREATE TABLE IF NOT EXISTS public.carros_articulos_receta_overrides (
                id BIGSERIAL PRIMARY KEY,
                carro_id INTEGER NOT NULL REFERENCES public.carros_produccion(id) ON DELETE CASCADE,
                articulo_numero VARCHAR(120) NOT NULL,
                ingredientes_json JSONB NOT NULL,
                motivo TEXT NULL,
                usuario_id INTEGER NULL REFERENCES public.usuarios(id) ON DELETE SET NULL,
                creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                CONSTRAINT unq_carro_art_receta_override UNIQUE (carro_id, articulo_numero)
            )
        `);
        await dbPool.query(`
            CREATE INDEX IF NOT EXISTS idx_carro_receta_ov_carro
                ON public.carros_articulos_receta_overrides (carro_id)
        `);
        ddlEmitidos += 2;
    }

    if (!existentes.has('carros_cambios_consumo_log')) {
        await dbPool.query(`
            CREATE TABLE IF NOT EXISTS public.carros_cambios_consumo_log (
                id BIGSERIAL PRIMARY KEY,
                creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                carro_id INTEGER NOT NULL,
                usuario_id INTEGER NULL,
                usuario_nombre TEXT NULL,
                estado_carro VARCHAR(30) NOT NULL,
                articulo_numero VARCHAR(120) NOT NULL,
                alcance VARCHAR(30) NOT NULL,
                motivo TEXT NULL,
                antes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                despues_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                deltas_stock_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                costo_tecnico_json JSONB NULL
            )
        `);
        await dbPool.query(`
            CREATE INDEX IF NOT EXISTS idx_carros_cambios_consumo_carro
                ON public.carros_cambios_consumo_log (carro_id, creado_en DESC);
            CREATE INDEX IF NOT EXISTS idx_carros_cambios_consumo_art
                ON public.carros_cambios_consumo_log (articulo_numero, creado_en DESC);
        `);
        ddlEmitidos += 2;
    }

    return { ok: true, fast_path: false, ddl_emitidos: ddlEmitidos };
}

module.exports = { asegurarEsquemaAjustesEnCalienteCarros };
