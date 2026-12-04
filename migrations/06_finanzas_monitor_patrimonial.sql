-- Migración 06: Extensión Monitor Patrimonial (Disponibilidades, Cuentas por Cobrar, Pasivos futuros)
-- Módulo: Finanzas / Tesorería (:3004)
-- Aditiva e idempotente: preserva intactas fotos históricas previas de Mercadería.

ALTER TABLE public.finanzas_fotos_patrimoniales_cabecera
    ADD COLUMN IF NOT EXISTS total_disponibilidades NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS total_cuentas_por_cobrar NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS total_saldos_a_favor_clientes NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS total_activos_patrimonial NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS total_activos_financiero NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS total_pasivos NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS patrimonio_neto_estimado NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS resumen_patrimonial_json JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.finanzas_fotos_patrimoniales_detalle
    ADD COLUMN IF NOT EXISTS bloque VARCHAR(40) NOT NULL DEFAULT 'MERCADERIA';

CREATE INDEX IF NOT EXISTS idx_fin_fotos_pat_det_foto_bloque
    ON public.finanzas_fotos_patrimoniales_detalle (foto_id, bloque, bolsillo);
