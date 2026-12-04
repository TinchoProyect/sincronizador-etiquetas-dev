-- Migración 07: Nodos Barriales — Standby atado a Corte Operativo, Edición/Suspensión/Cancelación, Medios de Pago y Domicilio Estructurado 1:1
-- Módulo: Producción / Nodos (:3002)
-- Aditiva e idempotente (IF NOT EXISTS).

ALTER TABLE public.nodos_maestro
    ADD COLUMN IF NOT EXISTS permitir_transferencia BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE public.nodos_vecinos
    ADD COLUMN IF NOT EXISTS tipo_domicilio VARCHAR(30),
    ADD COLUMN IF NOT EXISTS domicilio_tipo_otro VARCHAR(80),
    ADD COLUMN IF NOT EXISTS domicilio_calle VARCHAR(160),
    ADD COLUMN IF NOT EXISTS domicilio_altura VARCHAR(30),
    ADD COLUMN IF NOT EXISTS domicilio_sin_numero BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS domicilio_piso_depto VARCHAR(60),
    ADD COLUMN IF NOT EXISTS domicilio_entrecalles VARCHAR(160),
    ADD COLUMN IF NOT EXISTS domicilio_referencia VARCHAR(200);

ALTER TABLE public.nodos_pedidos_vecinos
    ADD COLUMN IF NOT EXISTS tipo_domicilio VARCHAR(30),
    ADD COLUMN IF NOT EXISTS domicilio_tipo_otro VARCHAR(80),
    ADD COLUMN IF NOT EXISTS domicilio_calle VARCHAR(160),
    ADD COLUMN IF NOT EXISTS domicilio_altura VARCHAR(30),
    ADD COLUMN IF NOT EXISTS domicilio_sin_numero BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS domicilio_piso_depto VARCHAR(60),
    ADD COLUMN IF NOT EXISTS domicilio_entrecalles VARCHAR(160),
    ADD COLUMN IF NOT EXISTS domicilio_referencia VARCHAR(200),
    ADD COLUMN IF NOT EXISTS fecha_corte_ciclo_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS fecha_corte_ciclo_label VARCHAR(120),
    ADD COLUMN IF NOT EXISTS ciclo_vencido_sin_pago BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS reprogramado_de_fecha_label VARCHAR(120),
    ADD COLUMN IF NOT EXISTS ultimo_aviso_corte_enviado_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS ultimo_aviso_corte_canal VARCHAR(30),
    ADD COLUMN IF NOT EXISTS suspendido_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS suspendido_motivo VARCHAR(300),
    ADD COLUMN IF NOT EXISTS editado_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS editado_por VARCHAR(60),
    ADD COLUMN IF NOT EXISTS reintegro_pendiente_monto NUMERIC(14, 2) NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_npv_corte_ciclo_pendiente
    ON public.nodos_pedidos_vecinos (fecha_corte_ciclo_at)
    WHERE COALESCE(ciclo_vencido_sin_pago, false) = false
      AND COALESCE(estado_operativo, '') <> 'ANULADO';
