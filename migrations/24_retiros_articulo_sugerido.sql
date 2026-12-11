-- =========================================================================
-- Migracion 24: Pre-vinculación Sugerida de Artículo desde Check-in Público / B2B
-- (Idempotente — Ordenes de Tratamiento -> Mantenimiento)
-- =========================================================================

ALTER TABLE public.ordenes_tratamiento_detalles
    ADD COLUMN IF NOT EXISTS articulo_numero_sugerido VARCHAR(100) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS articulo_descripcion_sugerida TEXT DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS articulo_origen_sugerencia VARCHAR(40) DEFAULT NULL;
