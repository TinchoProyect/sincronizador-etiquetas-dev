-- Migración 19: Liquidaciones de Nodos (3 Escenarios), Ganancia Real LAMDA, Custodia Dual y Base Entrega 2 (Ensobrado / Google Auth)
-- 100% aditiva, idempotente y libre de bloqueos riesgosos.

-- 1. public.factura_facturas
ALTER TABLE public.factura_facturas
    ADD COLUMN IF NOT EXISTS es_cortesia BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS liquidacion_nodo_monto NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS costo_empaque_real NUMERIC(14,2) NOT NULL DEFAULT 0.00;

-- 2. public.nodos_pedidos_vecinos
ALTER TABLE public.nodos_pedidos_vecinos
    ADD COLUMN IF NOT EXISTS es_cortesia BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS saldo_favor_aplicado_lamda NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS saldo_favor_aplicado_gestor NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS recaudador_efectivo VARCHAR(20) NULL,
    ADD COLUMN IF NOT EXISTS monto_cobrado_efectivo_real NUMERIC(14,2) NULL,
    ADD COLUMN IF NOT EXISTS efectivo_chofer_rendido BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS efectivo_chofer_rendido_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS pago_efectivo_sobre_id INTEGER NULL,
    ADD COLUMN IF NOT EXISTS codigo_sobre_efectivo VARCHAR(60) NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_nodos_pedidos_vecinos_recaudador_efectivo'
          AND conrelid = 'public.nodos_pedidos_vecinos'::regclass
    ) THEN
        ALTER TABLE public.nodos_pedidos_vecinos
            ADD CONSTRAINT chk_nodos_pedidos_vecinos_recaudador_efectivo
            CHECK (recaudador_efectivo IS NULL OR recaudador_efectivo IN ('GESTOR', 'CHOFER_LAMDA'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_nodos_pedidos_vecinos_sobre_efectivo
    ON public.nodos_pedidos_vecinos (pago_efectivo_sobre_id)
    WHERE pago_efectivo_sobre_id IS NOT NULL;

-- 3. public.nodos_vecinos
ALTER TABLE public.nodos_vecinos
    ADD COLUMN IF NOT EXISTS politica_efectivo VARCHAR(20) NOT NULL DEFAULT 'HEREDAR_NODO',
    ADD COLUMN IF NOT EXISTS saldo_custodia_lamda NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS saldo_custodia_gestor NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS otp_acceso_hash VARCHAR(128) NULL,
    ADD COLUMN IF NOT EXISTS otp_acceso_expira_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS otp_acceso_intentos SMALLINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS google_sub VARCHAR(128) NULL,
    ADD COLUMN IF NOT EXISTS auth_provider VARCHAR(30) NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_nodos_vecinos_politica_efectivo'
          AND conrelid = 'public.nodos_vecinos'::regclass
    ) THEN
        ALTER TABLE public.nodos_vecinos
            ADD CONSTRAINT chk_nodos_vecinos_politica_efectivo
            CHECK (politica_efectivo IN ('HEREDAR_NODO', 'PERMITIR', 'BLOQUEAR'));
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS unq_nodos_vecinos_nodo_google_sub
    ON public.nodos_vecinos (nodo_id, google_sub)
    WHERE google_sub IS NOT NULL;

-- 4. public.nodos_vecinos_movimientos_cc
ALTER TABLE public.nodos_vecinos_movimientos_cc
    ADD COLUMN IF NOT EXISTS custodia_origen VARCHAR(16) NOT NULL DEFAULT 'NINGUNA',
    ADD COLUMN IF NOT EXISTS estado_imputacion VARCHAR(20) NOT NULL DEFAULT 'APLICADO';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_nodos_vecinos_movimientos_cc_custodia_origen'
          AND conrelid = 'public.nodos_vecinos_movimientos_cc'::regclass
    ) THEN
        ALTER TABLE public.nodos_vecinos_movimientos_cc
            ADD CONSTRAINT chk_nodos_vecinos_movimientos_cc_custodia_origen
            CHECK (custodia_origen IN ('LAMDA', 'GESTOR', 'NINGUNA'));
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_nodos_vecinos_movimientos_cc_estado_imputacion'
          AND conrelid = 'public.nodos_vecinos_movimientos_cc'::regclass
    ) THEN
        ALTER TABLE public.nodos_vecinos_movimientos_cc
            ADD CONSTRAINT chk_nodos_vecinos_movimientos_cc_estado_imputacion
            CHECK (estado_imputacion IN ('RESERVADO', 'APLICADO', 'REVERTIDO'));
    END IF;
END $$;

-- 5. public.nodos_liquidaciones_lote
ALTER TABLE public.nodos_liquidaciones_lote
    ADD COLUMN IF NOT EXISTS total_cortesias NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS cantidad_ordenes_cortesia INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS total_pago_rendicion_registrado NUMERIC(14,2) NOT NULL DEFAULT 0.00;
