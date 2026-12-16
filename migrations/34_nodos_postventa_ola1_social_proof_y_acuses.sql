-- ============================================================================
-- MIGRACION 34: POSTVENTA OLA 1 (OPT-IN / MODERACION VIDRIERA / ACUSES EMAIL)
-- ============================================================================
-- 100% aditiva e idempotente sobre public.nodos_postventa_feedback:
--   1. Opt-in explícito del cliente y moderación editorial para prueba social.
--   2. Trazabilidad de acuse al comprador (canal, estado y timestamp).
--   3. Índice parcial para consultar reseñas aprobadas de vidriera.

ALTER TABLE public.nodos_postventa_feedback
    ADD COLUMN IF NOT EXISTS autoriza_publicacion BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS publicado_vidriera BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS moderado_por VARCHAR(120) NULL,
    ADD COLUMN IF NOT EXISTS moderado_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS acuse_cliente_canal VARCHAR(30) NULL,
    ADD COLUMN IF NOT EXISTS acuse_cliente_estado VARCHAR(40) NULL,
    ADD COLUMN IF NOT EXISTS acuse_cliente_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS idx_nodos_postventa_vidriera_pub
    ON public.nodos_postventa_feedback (nodo_id, creado_en DESC)
    WHERE autoriza_publicacion = true AND publicado_vidriera = true;
