-- ============================================================================
-- Migración 49: Acceso estable por productor y Modo Espejo (Pool Mayorista)
--   - Guarda el token activo vigente del portal de cada productor para reutilizarlo
--     en lugar de multiplicar tokens nuevos en cada clic.
-- 100% idempotente.
-- ============================================================================

ALTER TABLE public.pool_productores
    ADD COLUMN IF NOT EXISTS portal_token_activo TEXT,
    ADD COLUMN IF NOT EXISTS portal_token_id BIGINT REFERENCES public.pool_tokens_acceso(id) ON DELETE SET NULL;
