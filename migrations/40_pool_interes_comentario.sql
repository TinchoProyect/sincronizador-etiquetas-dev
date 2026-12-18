-- ============================================================================
-- MIGRACIÓN 40: Pool Mayorista B2B — Comentario opcional de interés cliente
-- Idempotente.
-- ============================================================================

ALTER TABLE public.pool_interes_clientes
    ADD COLUMN IF NOT EXISTS comentario TEXT,
    ADD COLUMN IF NOT EXISTS comentario_at TIMESTAMPTZ;
