-- =========================================================================
-- Migracion 23: Trazabilidad de Retiros, Cargo del Contacto y Envío Check-in
-- (Idempotente — Ordenes de Tratamiento / Pre-retiro Público)
-- =========================================================================

ALTER TABLE public.ordenes_tratamiento
    ADD COLUMN IF NOT EXISTS responsable_cargo VARCHAR(80) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS ultimo_envio_checkin_at TIMESTAMPTZ DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS ultimo_envio_checkin_info JSONB DEFAULT NULL;

ALTER TABLE public.ordenes_tratamiento_detalles
    ADD COLUMN IF NOT EXISTS tipo_bulto VARCHAR(40) DEFAULT 'Bolsa',
    ADD COLUMN IF NOT EXISTS codigo_articulo_informado VARCHAR(80) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS numero_lote_informado VARCHAR(80) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS sin_datos_etiqueta BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS motivo_sin_etiqueta TEXT DEFAULT NULL;
