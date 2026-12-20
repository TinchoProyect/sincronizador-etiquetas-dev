-- Migración 43: Columnas para Liquidación Flexible de Tiendas/Nodos y Actas de Liquidación
-- Idempotente y segura para ejecución múltiple.

ALTER TABLE public.nodos_liquidaciones_lote
    ADD COLUMN IF NOT EXISTS destino_pago VARCHAR(40) NOT NULL DEFAULT 'CUENTA_CORRIENTE_TITULAR',
    ADD COLUMN IF NOT EXISTS referencia_pago VARCHAR(160),
    ADD COLUMN IF NOT EXISTS lotes_canasto_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb;
