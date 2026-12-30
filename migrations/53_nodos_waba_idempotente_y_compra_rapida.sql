-- ============================================================================
-- MIGRACIÓN 53: WABA CLICK-TO-VERIFY IDEMPOTENTE + COMPRA RÁPIDA + LINK CARRITO
-- ============================================================================
-- 1. Independiza el consumo del código numérico de respaldo de 6 dígitos
--    (`respaldo_usado_at`) del polling GET de estado en `nodos_auth_challenges`.
-- 2. Permite transportar ítems de carrito pre-armados (`items_carrito_json`)
--    en Links Mágicos emitidos desde `/gestor`.
-- 3. Activa por única vez `otp_requerido_alta = false` ("Primer Pedido Rápido
--    sin bloqueo OTP") manteniendo intacta la protección OTP en cuentas
--    existentes sin sesión.

ALTER TABLE public.nodos_auth_challenges
    ADD COLUMN IF NOT EXISTS respaldo_usado_at TIMESTAMPTZ NULL;

ALTER TABLE public.nodos_auth_challenges
    ADD COLUMN IF NOT EXISTS items_carrito_json JSONB NULL;

ALTER TABLE public.nodos_maestro
    ADD COLUMN IF NOT EXISTS compra_rapida_migrada_v1 BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.nodos_maestro
    ALTER COLUMN otp_requerido_alta SET DEFAULT false;

UPDATE public.nodos_maestro
   SET otp_requerido_alta = false,
       compra_rapida_migrada_v1 = true
 WHERE compra_rapida_migrada_v1 = false;

ALTER TABLE public.nodos_maestro
    ALTER COLUMN compra_rapida_migrada_v1 SET DEFAULT true;

-- Columna testigo SIN DEFAULT (siempre NULL al crearse por sync de esquema),
-- garantizando que el backfill se ejecute exactamente 1 vez incluso si
-- `auditarDiferenciasEsquemaDb.js` crea las columnas antes del bootstrap.
ALTER TABLE public.nodos_maestro
    ADD COLUMN IF NOT EXISTS compra_rapida_migrada_at TIMESTAMPTZ NULL;

UPDATE public.nodos_maestro
   SET otp_requerido_alta = false,
       compra_rapida_migrada_v1 = true,
       compra_rapida_migrada_at = NOW()
 WHERE compra_rapida_migrada_at IS NULL;
