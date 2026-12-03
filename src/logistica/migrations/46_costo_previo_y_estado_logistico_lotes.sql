-- Migración 46: Foto inmutable de costo previo por kg en destinos de lotes + metadatos logísticos e índice por fecha
ALTER TABLE public.bunker_lotes_destinos
    ADD COLUMN IF NOT EXISTS costo_referencia_previo_kg NUMERIC(14,4) NULL,
    ADD COLUMN IF NOT EXISTS origen_costo_previo VARCHAR(40) NULL;

ALTER TABLE public.bunker_lotes_vinculos
    ADD COLUMN IF NOT EXISTS costo_logistico_estado VARCHAR(30) NULL,
    ADD COLUMN IF NOT EXISTS envio_tipo VARCHAR(30) NULL;

CREATE INDEX IF NOT EXISTS idx_bunker_lotes_vinculos_fecha
    ON public.bunker_lotes_vinculos (fecha_vinculacion DESC);
