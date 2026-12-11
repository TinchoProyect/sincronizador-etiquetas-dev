-- =========================================================================
-- Migracion 45: Trazabilidad Articulo/Lote, Tipo de Envase y Cargo en Retiros B2B
-- (Idempotente: ejecuta de forma segura sobre Supabase produccion)
-- =========================================================================

ALTER TABLE public.clientes_b2b_retiros
    ADD COLUMN IF NOT EXISTS responsable_cargo TEXT DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS tipo_bulto TEXT DEFAULT 'Bolsa',
    ADD COLUMN IF NOT EXISTS codigo_articulo_informado TEXT DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS numero_lote_informado TEXT DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS sin_datos_etiqueta BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS motivo_sin_etiqueta TEXT DEFAULT NULL;
