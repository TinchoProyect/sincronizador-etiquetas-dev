-- Migración 15: Auditoría inmutable de validación manual de pagos por Nodo ("Llave con Tapa de Seguridad")
-- 100% aditiva, nullable e idempotente. No modifica datos ni extractos bancarios existentes.

ALTER TABLE public.nodos_pedidos_vecinos
    ADD COLUMN IF NOT EXISTS validacion_pago_manual_json JSONB;

COMMENT ON COLUMN public.nodos_pedidos_vecinos.validacion_pago_manual_json IS
    'Auditoría inmutable cuando el Gestor o Administración habilita y valida manualmente el pago de un pedido (metodo_validacion=MANUAL_GESTOR, motivo_codigo, motivo_label, observacion, actor, origen, validado_at). Sin generar créditos bancarios ficticios.';
