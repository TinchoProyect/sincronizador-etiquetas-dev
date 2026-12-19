-- ============================================================================
-- Migración 41 — Etapa 15 Nodos: Productos y Reservas Locales al Retirar
-- Alternativa 2 (Vidriera Unificada con Reserva Local 100% aislada del
-- circuito contable, fiscal, stock y conciliación bancaria de LAMDA).
-- Idempotente y sin impacto en Nodos existentes (flag default = false).
-- ============================================================================

ALTER TABLE public.nodos_maestro
    ADD COLUMN IF NOT EXISTS permite_productos_locales_retiro BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS config_productos_locales JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS public.nodos_productos_locales (
    id SERIAL PRIMARY KEY,
    nodo_id INTEGER NOT NULL REFERENCES public.nodos_maestro(id) ON DELETE CASCADE,
    nombre VARCHAR(160) NOT NULL,
    presentacion VARCHAR(80) NOT NULL DEFAULT '',
    categoria VARCHAR(100) NOT NULL DEFAULT 'Directo del productor',
    descripcion TEXT DEFAULT '',
    precio_local NUMERIC(14,2) NOT NULL CHECK (precio_local >= 0),
    disponible BOOLEAN NOT NULL DEFAULT true,
    stock_local_cantidad INTEGER CHECK (stock_local_cantidad IS NULL OR stock_local_cantidad >= 0),
    activo BOOLEAN NOT NULL DEFAULT true,
    orden INTEGER NOT NULL DEFAULT 100,
    foto_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nodos_prod_loc_nodo_activo
    ON public.nodos_productos_locales (nodo_id, activo, disponible, orden, id);

CREATE TABLE IF NOT EXISTS public.nodos_reservas_locales (
    id SERIAL PRIMARY KEY,
    codigo_reserva VARCHAR(32) NOT NULL UNIQUE,
    nodo_id INTEGER NOT NULL REFERENCES public.nodos_maestro(id) ON DELETE CASCADE,
    vecino_id INTEGER REFERENCES public.nodos_vecinos(id) ON DELETE SET NULL,
    pedido_vecino_id INTEGER REFERENCES public.nodos_pedidos_vecinos(id) ON DELETE SET NULL,
    tracking_token VARCHAR(64) NOT NULL UNIQUE,
    vecino_nombre VARCHAR(180) NOT NULL,
    vecino_telefono VARCHAR(40) NOT NULL,
    vecino_email VARCHAR(160),
    fecha_retiro_label VARCHAR(140),
    ventana_horaria_label VARCHAR(180),
    subtotal_local NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    estado_reserva VARCHAR(32) NOT NULL DEFAULT 'RESERVADO'
        CHECK (estado_reserva IN ('RESERVADO', 'LISTO_RETIRAR', 'ENTREGADO', 'ANULADO')),
    cobro_local_confirmado BOOLEAN NOT NULL DEFAULT false,
    medio_cobro_local VARCHAR(32),
    confirmado_entrega_check BOOLEAN NOT NULL DEFAULT false,
    entregado_at TIMESTAMPTZ,
    entregado_por VARCHAR(140),
    observaciones TEXT DEFAULT '',
    es_simulacion BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nodos_res_loc_nodo_estado
    ON public.nodos_reservas_locales (nodo_id, estado_reserva, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nodos_res_loc_vecino
    ON public.nodos_reservas_locales (vecino_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS unq_nodos_res_loc_pedido_activo
    ON public.nodos_reservas_locales (pedido_vecino_id)
    WHERE pedido_vecino_id IS NOT NULL AND estado_reserva <> 'ANULADO';

CREATE TABLE IF NOT EXISTS public.nodos_reservas_locales_items (
    id SERIAL PRIMARY KEY,
    reserva_local_id INTEGER NOT NULL REFERENCES public.nodos_reservas_locales(id) ON DELETE CASCADE,
    producto_local_id INTEGER REFERENCES public.nodos_productos_locales(id) ON DELETE SET NULL,
    nombre_producto VARCHAR(180) NOT NULL,
    presentacion VARCHAR(80) NOT NULL DEFAULT '',
    cantidad INTEGER NOT NULL CHECK (cantidad > 0),
    precio_unitario_local NUMERIC(14,2) NOT NULL,
    subtotal_local NUMERIC(14,2) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nodos_res_loc_items_reserva
    ON public.nodos_reservas_locales_items (reserva_local_id);
