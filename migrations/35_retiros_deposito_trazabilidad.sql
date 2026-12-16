-- =========================================================================
-- Migración 35: Trazabilidad y Notificaciones de Retiro por Depósito
-- (Aditiva e idempotente sobre public.entregas_eventos)
-- =========================================================================

ALTER TABLE public.entregas_eventos
    ADD COLUMN IF NOT EXISTS usuario_entrega_id INTEGER REFERENCES public.usuarios(id),
    ADD COLUMN IF NOT EXISTS usuario_entrega_nombre TEXT,
    ADD COLUMN IF NOT EXISTS canal_entrega VARCHAR(30),
    ADD COLUMN IF NOT EXISTS notificacion_estado VARCHAR(30),
    ADD COLUMN IF NOT EXISTS notificacion_detalle JSONB;

CREATE INDEX IF NOT EXISTS idx_entregas_eventos_retiro_deposito
    ON public.entregas_eventos (id_presupuesto, fecha_entrega DESC)
    WHERE tipo_evento = 'RETIRO_DEPOSITO';
