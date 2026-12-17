-- Etapa 14: Aprobación de envío fuera de zona con bloqueo de pago previo + trazabilidad de reprogramación en reparto
ALTER TABLE public.nodos_pedidos_vecinos
    ADD COLUMN IF NOT EXISTS requiere_aprobacion_envio BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS aprobacion_envio_estado VARCHAR(30),
    ADD COLUMN IF NOT EXISTS aprobacion_envio_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS aprobacion_envio_por VARCHAR(120),
    ADD COLUMN IF NOT EXISTS aprobacion_envio_nota TEXT,
    ADD COLUMN IF NOT EXISTS reprogramado_reparto_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_npv_nodo_pend_aprob_envio
    ON public.nodos_pedidos_vecinos (nodo_id, created_at DESC)
    WHERE estado_operativo = 'PENDIENTE_APROBACION_ENVIO';

-- Semilla idempotente para Paraíso (NODO-001): habilitar coordinación fuera de zona hasta 25 km
UPDATE public.nodos_maestro
SET config_envio_barrial = jsonb_set(
        COALESCE(config_envio_barrial, '{}'::jsonb),
        '{coordinacion_fuera_zona}',
        '{"activo": true, "radio_max_metros": 25000}'::jsonb,
        true
    ),
    updated_at = NOW()
WHERE (UPPER(COALESCE(codigo_nodo, '')) = 'NODO-001' OR LOWER(COALESCE(slug, '')) = 'paraiso')
  AND NOT (COALESCE(config_envio_barrial, '{}'::jsonb) ? 'coordinacion_fuera_zona');
