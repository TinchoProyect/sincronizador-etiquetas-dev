-- ============================================================================
-- MIGRACION 33: BLINDAJE DE IDENTIDAD (EMAIL VERIFICADO) Y WABA OUTBOUND OTP
-- ============================================================================
-- 100% aditiva e idempotente:
--   1. Separa verificacion de Email (`email_verificado_at`) respecto de
--      `telefono_verificado_at` en `public.nodos_vecinos`, e impone unicidad
--      por nodo sobre emails verificados.
--   2. Agrega trazabilidad (`meta_message_id`, `costo_estimado_usd`) e indice
--      de cuotas/tope diario para `WABA_OUTBOUND_OTP` en `public.nodos_auth_challenges`.

ALTER TABLE public.nodos_vecinos
    ADD COLUMN IF NOT EXISTS email_verificado_at TIMESTAMPTZ NULL;

CREATE UNIQUE INDEX IF NOT EXISTS unq_nodos_vecinos_nodo_email_verif
    ON public.nodos_vecinos (nodo_id, LOWER(TRIM(email_contacto)))
    WHERE email_verificado_at IS NOT NULL
      AND email_contacto IS NOT NULL
      AND TRIM(email_contacto) <> '';

ALTER TABLE public.nodos_auth_challenges
    ADD COLUMN IF NOT EXISTS meta_message_id VARCHAR(128) NULL,
    ADD COLUMN IF NOT EXISTS costo_estimado_usd NUMERIC(8,4) NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_nodos_auth_challenges_waba_out_created
    ON public.nodos_auth_challenges (created_at DESC, nodo_id, telefono_normalizado)
    WHERE tipo = 'WABA_OUTBOUND_OTP';
