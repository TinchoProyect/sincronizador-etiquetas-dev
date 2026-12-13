-- ============================================================================
-- MIGRACIÓN ETAPA 16 — ZONA DE COBERTURA Y GRATUIDAD DE ENVÍO BARRIAL (Nodos)
-- ============================================================================
-- Aditiva 100% no destructiva:
--  - Agrega `config_envio_barrial JSONB NOT NULL DEFAULT '{}'::jsonb` a `public.nodos_maestro`.
--  - Cuando `activo` es false (default `{}`), conserva compatibilidad retroactiva total.

ALTER TABLE public.nodos_maestro
    ADD COLUMN IF NOT EXISTS config_envio_barrial JSONB NOT NULL DEFAULT '{}'::jsonb;
