-- ============================================================================
-- MIGRACIÓN 46: Pool Mayorista — Pase Directo Nominal / Calle y Alta Diferida
-- Evolutivo e idempotente sobre migraciones 36..45.
-- ============================================================================

-- 1. Vincular tokens de invitación nominal directamente a bunker_clientes
ALTER TABLE public.pool_tokens_acceso
    ADD COLUMN IF NOT EXISTS bunker_cliente_id INTEGER REFERENCES public.bunker_clientes(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_pool_tokens_acceso_bunker_cliente
    ON public.pool_tokens_acceso (bunker_cliente_id)
    WHERE bunker_cliente_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_pool_tokens_acceso_prospecto
    ON public.pool_tokens_acceso (prospecto_id)
    WHERE prospecto_id IS NOT NULL;

-- 2. Asegurar columnas fiscales estructuradas en bunker_prospectos
ALTER TABLE public.bunker_prospectos
    ADD COLUMN IF NOT EXISTS cuit_cuil VARCHAR(20),
    ADD COLUMN IF NOT EXISTS razon_social VARCHAR(255),
    ADD COLUMN IF NOT EXISTS condicion_iva VARCHAR(120);

CREATE INDEX IF NOT EXISTS idx_bunker_prospectos_cuit_cuil
    ON public.bunker_prospectos (cuit_cuil)
    WHERE cuit_cuil IS NOT NULL AND activo = TRUE;

-- 3. Referencia de factura local LAMDA Modo B al comprador + índice para altas pendientes
ALTER TABLE public.pool_ordenes
    ADD COLUMN IF NOT EXISTS factura_lamda_comprador_id BIGINT REFERENCES public.factura_facturas(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_pool_ordenes_pendiente_bunker
    ON public.pool_ordenes (campana_id, prospecto_id)
    WHERE bunker_cliente_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_pool_ordenes_factura_lamda_comp
    ON public.pool_ordenes (factura_lamda_comprador_id)
    WHERE factura_lamda_comprador_id IS NOT NULL;

-- 4. Ampliar CHECK constraint de origen en pool_clientes_piloto
DO $$
DECLARE
    r RECORD;
BEGIN
    IF to_regclass('public.pool_clientes_piloto') IS NOT NULL THEN
        FOR r IN
            SELECT c.conname
            FROM pg_constraint c
            WHERE c.conrelid = 'public.pool_clientes_piloto'::regclass
              AND c.contype = 'c'
              AND pg_get_constraintdef(c.oid) ILIKE '%origen%'
        LOOP
            EXECUTE format('ALTER TABLE public.pool_clientes_piloto DROP CONSTRAINT %I', r.conname);
        END LOOP;

        ALTER TABLE public.pool_clientes_piloto
            ADD CONSTRAINT chk_pool_clientes_piloto_origen
            CHECK (origen IN (
                'MANUAL',
                'TERMOMETRO_INTERES',
                'SEED_LAB',
                'PASE_NOMINAL_POOL',
                'AUTO_CUIT_POOL',
                'ALTA_DIFERIDA_POOL'
            ));
    END IF;
END $$;
