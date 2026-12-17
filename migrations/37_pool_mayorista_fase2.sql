-- ============================================================================
-- MIGRACIÓN 37: Pool Mayorista B2B — Extensiones Fase 2 (Trazabilidad Móvil y Cancelación)
-- 100% idempotente. Complementa 36_pool_mayorista_b2b.sql sin alterar datos existentes.
-- ============================================================================

ALTER TABLE public.pool_ordenes
    ADD COLUMN IF NOT EXISTS foto_entrega_archivo_id BIGINT REFERENCES public.pool_archivos(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS latitud_entrega NUMERIC(10,7),
    ADD COLUMN IF NOT EXISTS longitud_entrega NUMERIC(10,7),
    ADD COLUMN IF NOT EXISTS motivo_cancelacion TEXT,
    ADD COLUMN IF NOT EXISTS cancelada_at TIMESTAMPTZ;

ALTER TABLE public.pool_cajas_rotulos
    ADD COLUMN IF NOT EXISTS entregada_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_pool_ordenes_logistica_disponibles
    ON public.pool_ordenes (campana_id, id)
    WHERE liberado_para_despacho = TRUE AND id_ruta_lamda IS NULL;
