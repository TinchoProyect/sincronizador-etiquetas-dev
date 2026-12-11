-- =========================================================================
-- Migracion 46: Pre-vinculación Sugerida y Devoluciones Autónomas en Portal B2B
-- (Idempotente: ejecuta de forma segura sobre Supabase Producción)
-- =========================================================================

ALTER TABLE public.clientes_b2b_retiros
    ADD COLUMN IF NOT EXISTS articulo_numero_sugerido TEXT DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS articulo_descripcion_sugerida TEXT DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS articulo_origen_sugerencia TEXT DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS origen_creacion TEXT NOT NULL DEFAULT 'ERP_LOCAL',
    ADD COLUMN IF NOT EXISTS id_orden_local INTEGER DEFAULT NULL;

DROP POLICY IF EXISTS "Clientes pueden iniciar devoluciones autonomas" ON public.clientes_b2b_retiros;
CREATE POLICY "Clientes pueden iniciar devoluciones autonomas" ON public.clientes_b2b_retiros
    FOR INSERT
    TO authenticated
    WITH CHECK (
        cliente_id = (auth.jwt() -> 'app_metadata' ->> 'cliente_id')
        AND estado_logistico IN ('PENDIENTE_CLIENTE', 'PENDIENTE_VALIDACION')
    );
