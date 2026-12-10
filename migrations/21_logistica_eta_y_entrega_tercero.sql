-- Migración 21: Fase A Reparto en Calle (Ventanas Horarias ETA + Entrega a Vecino / Comercio Cercano)
-- 100% aditiva, nullable/default e idempotente. Compatible con Producción y Laboratorio.

-- 1. Ventana horaria estimada en presupuestos (LAMDA directo)
ALTER TABLE public.presupuestos
    ADD COLUMN IF NOT EXISTS ventana_estimada_desde TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS ventana_estimada_hasta TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS ventana_estimada_label TEXT;

COMMENT ON COLUMN public.presupuestos.ventana_estimada_desde IS
    'Inicio de la franja horaria estimada calculada al iniciar la Hoja de Ruta.';
COMMENT ON COLUMN public.presupuestos.ventana_estimada_hasta IS
    'Fin de la franja horaria estimada calculada al iniciar la Hoja de Ruta.';
COMMENT ON COLUMN public.presupuestos.ventana_estimada_label IS
    'Etiqueta legible de ventana estimada (ej. 10:15 a 11:15 hs) informada al cliente.';

-- 2. Registro de entrega a tercero en eventos de entrega (LAMDA directo)
ALTER TABLE public.entregas_eventos
    ADD COLUMN IF NOT EXISTS entregado_a_tercero BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS tercero_referencia_lugar TEXT,
    ADD COLUMN IF NOT EXISTS tercero_telefono VARCHAR(40);

CREATE INDEX IF NOT EXISTS idx_entregas_eventos_presup_fecha
    ON public.entregas_eventos (id_presupuesto, fecha_entrega DESC, id DESC);

COMMENT ON COLUMN public.entregas_eventos.entregado_a_tercero IS
    'Indica si el pedido fue recibido por un vecino, comercio cercano o tercero en lugar del titular.';
COMMENT ON COLUMN public.entregas_eventos.tercero_referencia_lugar IS
    'Referencia del local o domicilio cercano donde se dejó el pedido (ej. Local de lencería a unos metros).';
COMMENT ON COLUMN public.entregas_eventos.tercero_telefono IS
    'Teléfono opcional del tercero/comercio que recibió el pedido.';

-- 3. Ventana horaria estimada + entrega a tercero + foto de respaldo en pedidos de Nodos
ALTER TABLE public.nodos_pedidos_vecinos
    ADD COLUMN IF NOT EXISTS ventana_estimada_desde TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS ventana_estimada_hasta TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS ventana_estimada_label VARCHAR(80),
    ADD COLUMN IF NOT EXISTS entregado_a_tercero BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS entrega_tercero_json JSONB,
    ADD COLUMN IF NOT EXISTS foto_entrega_url TEXT;

CREATE INDEX IF NOT EXISTS idx_nodos_pedidos_entrega_tercero
    ON public.nodos_pedidos_vecinos (nodo_id, fecha_entregado_vecino DESC)
    WHERE entregado_a_tercero = true;

COMMENT ON COLUMN public.nodos_pedidos_vecinos.ventana_estimada_desde IS
    'Inicio de ventana horaria estimada al iniciar la Hoja de Ruta local.';
COMMENT ON COLUMN public.nodos_pedidos_vecinos.ventana_estimada_hasta IS
    'Fin de ventana horaria estimada al iniciar la Hoja de Ruta local.';
COMMENT ON COLUMN public.nodos_pedidos_vecinos.ventana_estimada_label IS
    'Franja horaria estimada Marca Blanca visible al comprador en tracking y WhatsApp.';
COMMENT ON COLUMN public.nodos_pedidos_vecinos.entregado_a_tercero IS
    'Indica si el pedido del Nodo fue entregado a un vecino o comercio cercano.';
COMMENT ON COLUMN public.nodos_pedidos_vecinos.entrega_tercero_json IS
    'Detalle estructurado de entrega a tercero: { nombre, vinculo, lugar_referencia, telefono, foto_url, registrado_at }.';
COMMENT ON COLUMN public.nodos_pedidos_vecinos.foto_entrega_url IS
    'Ruta relativa WebP (/media/nodos/entregas/...) de la foto opcional de respaldo al entregar.';
