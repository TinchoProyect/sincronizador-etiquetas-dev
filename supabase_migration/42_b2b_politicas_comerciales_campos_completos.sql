-- =========================================================================
-- Migracion 42: Campos completos de Politicas Comerciales para Portal B2B
-- (Idempotente: ejecuta de forma segura sobre Supabase produccion)
-- =========================================================================

ALTER TABLE public.clientes_b2b_politicas_comerciales
    ADD COLUMN IF NOT EXISTS exige_saldo_cero BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS tolerancia_saldo NUMERIC(12,2) NOT NULL DEFAULT 500.00,
    ADD COLUMN IF NOT EXISTS no_acumulable BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS listas_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS aplica_a_todas BOOLEAN NOT NULL DEFAULT false;

-- Backfill seguro de listas_ids cuando ya exista lista_id legacy
UPDATE public.clientes_b2b_politicas_comerciales
SET listas_ids = jsonb_build_array(lista_id)
WHERE lista_id IS NOT NULL
  AND (listas_ids IS NULL OR jsonb_array_length(listas_ids) = 0);
