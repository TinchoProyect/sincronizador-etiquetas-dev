-- ============================================================================
-- MIGRACIÓN ETAPA 10 — RADAR UNIFICADO, IDENTITY STITCHING Y CARRITOS POR NODO
-- ============================================================================
-- - Agrega `telefonos_internos_prueba` en `nodos_configuracion_canal`.
-- - Agrega `rol_trafico` en `nodos_tienda_visitantes` y `nodos_tienda_eventos`.
-- - Crea `nodos_tienda_carritos_activos` (UNIQUE (visitor_id, nodo_id)) con
--   backfill idempotente desde `nodos_tienda_visitantes`.
-- - 100% aditiva e idempotente.

ALTER TABLE public.nodos_configuracion_canal
    ADD COLUMN IF NOT EXISTS telefonos_internos_prueba JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.nodos_tienda_visitantes
    ADD COLUMN IF NOT EXISTS rol_trafico VARCHAR(24) NOT NULL DEFAULT 'CLIENTE';

UPDATE public.nodos_tienda_visitantes
SET rol_trafico = CASE WHEN es_admin_gestor THEN 'NODO_GESTOR' ELSE 'CLIENTE' END
WHERE rol_trafico = 'CLIENTE'
  AND es_admin_gestor = true;

CREATE INDEX IF NOT EXISTS idx_nodos_visitantes_tel_norm
    ON public.nodos_tienda_visitantes (telefono_normalizado)
    WHERE telefono_normalizado IS NOT NULL;

ALTER TABLE public.nodos_tienda_eventos
    ADD COLUMN IF NOT EXISTS rol_trafico VARCHAR(24) NOT NULL DEFAULT 'CLIENTE';

UPDATE public.nodos_tienda_eventos
SET rol_trafico = CASE
    WHEN es_ia_bot THEN 'BOT'
    WHEN es_admin_gestor THEN 'NODO_GESTOR'
    ELSE 'CLIENTE'
END
WHERE rol_trafico = 'CLIENTE'
  AND (es_admin_gestor = true OR es_ia_bot = true);

CREATE INDEX IF NOT EXISTS idx_nodos_eventos_nodo_rol_created
    ON public.nodos_tienda_eventos (nodo_id, rol_trafico, created_at DESC);

CREATE TABLE IF NOT EXISTS public.nodos_tienda_carritos_activos (
    id BIGSERIAL PRIMARY KEY,
    visitor_id VARCHAR(80) NOT NULL,
    nodo_id INTEGER NOT NULL REFERENCES public.nodos_maestro(id) ON DELETE CASCADE,
    vecino_id INTEGER REFERENCES public.nodos_vecinos(id) ON DELETE SET NULL,
    vecino_nombre VARCHAR(160),
    vecino_telefono VARCHAR(60),
    telefono_normalizado VARCHAR(40),
    rol_trafico VARCHAR(24) NOT NULL DEFAULT 'CLIENTE',
    es_admin_gestor BOOLEAN NOT NULL DEFAULT false,
    estado VARCHAR(24) NOT NULL DEFAULT 'EN_TIENDA',
    unidades INTEGER NOT NULL DEFAULT 0,
    subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
    items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    ultimo_paso_checkout VARCHAR(120),
    origen_trafico VARCHAR(64) DEFAULT 'Directo',
    dispositivo_modo VARCHAR(32) DEFAULT 'Celular',
    sistema_operativo VARCHAR(64) DEFAULT 'Otro',
    pedido_id_convertido INTEGER REFERENCES public.nodos_pedidos_vecinos(id) ON DELETE SET NULL,
    abierto_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    actualizado_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT unq_nodos_carritos_activos_vis_nodo UNIQUE (visitor_id, nodo_id),
    CONSTRAINT chk_nodos_carritos_estado CHECK (estado IN ('EN_TIENDA', 'ABANDONADO', 'CONVERTIDO', 'VACIADO')),
    CONSTRAINT chk_nodos_carritos_rol CHECK (rol_trafico IN ('CLIENTE', 'NODO_GESTOR', 'LAMDA_SUPERADMIN', 'BOT'))
);

CREATE INDEX IF NOT EXISTS idx_nodos_carritos_activos_nodo_estado_upd
    ON public.nodos_tienda_carritos_activos (nodo_id, estado, actualizado_at DESC);

CREATE INDEX IF NOT EXISTS idx_nodos_carritos_activos_tel_norm
    ON public.nodos_tienda_carritos_activos (telefono_normalizado)
    WHERE telefono_normalizado IS NOT NULL;

INSERT INTO public.nodos_tienda_carritos_activos (
    visitor_id, nodo_id, vecino_id, vecino_nombre, vecino_telefono, telefono_normalizado,
    rol_trafico, es_admin_gestor, estado, unidades, subtotal, items_json,
    origen_trafico, dispositivo_modo, sistema_operativo, abierto_at, actualizado_at
)
SELECT
    v.visitor_id,
    v.carrito_actual_nodo_id,
    v.vecino_id,
    v.vecino_nombre,
    v.vecino_telefono,
    v.telefono_normalizado,
    COALESCE(NULLIF(v.rol_trafico, ''), CASE WHEN v.es_admin_gestor THEN 'NODO_GESTOR' ELSE 'CLIENTE' END),
    COALESCE(v.es_admin_gestor, false),
    CASE
        WHEN EXTRACT(EPOCH FROM (NOW() - COALESCE(v.carrito_actualizado_at, v.ultima_visita_at, NOW()))) >= 600
        THEN 'ABANDONADO'
        ELSE 'EN_TIENDA'
    END,
    v.carrito_actual_unidades,
    COALESCE(v.carrito_actual_subtotal, 0),
    COALESCE(v.carrito_actual_json, '[]'::jsonb),
    COALESCE(v.ultimo_origen_trafico, 'Directo'),
    COALESCE(v.dispositivo_modo, 'Celular'),
    COALESCE(v.sistema_operativo, 'Otro'),
    COALESCE(v.carrito_actualizado_at, v.ultima_visita_at, NOW()),
    COALESCE(v.carrito_actualizado_at, v.ultima_visita_at, NOW())
FROM public.nodos_tienda_visitantes v
WHERE v.carrito_actual_nodo_id IS NOT NULL
  AND COALESCE(v.carrito_actual_unidades, 0) > 0
  AND EXISTS (SELECT 1 FROM public.nodos_maestro nm WHERE nm.id = v.carrito_actual_nodo_id)
ON CONFLICT (visitor_id, nodo_id) DO NOTHING;
