-- ============================================================================
-- Migración 20: Índices de rendimiento para Pizarra Principal y búsquedas Búnker
-- ----------------------------------------------------------------------------
-- Evita Seq Scans repetidos en bunker_articulos.codigo_barras durante
-- joins laterales de pedidos activos y consolida lectura parcial de presupuestos.
-- 100% aditiva e idempotente.
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_bunker_articulos_codigo_barras
    ON public.bunker_articulos (codigo_barras)
    WHERE codigo_barras IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_presupuestos_pizarra_activos
    ON public.presupuestos (estado, secuencia, fecha DESC)
    WHERE activo = true;

ANALYZE public.bunker_articulos;
ANALYZE public.presupuestos;
