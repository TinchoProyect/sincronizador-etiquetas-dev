-- ============================================================================
-- MIGRACION 26: MODO PRUEBA (SANDBOX) POR NODO + BASE IDENTIDAD TELEFONO
-- ============================================================================
-- Agrega soporte de Modo Prueba aislado (es_simulacion) sobre todas las tablas
-- transaccionales de Nodos, manteniendo 0% impacto en Producción real / ARCA / Stock.

ALTER TABLE public.nodos_maestro
    ADD COLUMN IF NOT EXISTS modo_prueba BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS modo_prueba_activado_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS modo_prueba_activado_por VARCHAR(120) NULL;

ALTER TABLE public.nodos_pedidos_vecinos
    ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.nodos_lotes_estacion
    ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.nodos_liquidaciones_lote
    ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.nodos_movimientos_cta_cte
    ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.nodos_vecinos
    ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS telefono_verificado_at TIMESTAMPTZ NULL;

ALTER TABLE public.nodos_vecinos_movimientos_cc
    ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.nodos_propuestas_fracciones
    ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS simulacion_cotizacion_json JSONB NULL;

ALTER TABLE public.nodos_propuestas_combos
    ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS simulacion_cotizacion_json JSONB NULL;

ALTER TABLE public.nodos_tienda_eventos
    ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.nodos_tienda_carritos_activos
    ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.nodos_tienda_visitantes
    ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false;

-- Ampliar CHECK de reserva_stock_estado para admitir 'SIMULADA' (cero impacto en stock real)
ALTER TABLE public.nodos_pedidos_vecinos
    DROP CONSTRAINT IF EXISTS chk_npv_reserva_stock_estado;
ALTER TABLE public.nodos_pedidos_vecinos
    ADD CONSTRAINT chk_npv_reserva_stock_estado
    CHECK (reserva_stock_estado IN ('NINGUNA', 'ACTIVA', 'CONFIRMADA', 'LIBERADA', 'EXPIRADA', 'SIMULADA'));

-- Particionar índice único de canasto por ventana según es_simulacion (evita colisión real vs sandbox)
ALTER TABLE public.nodos_lotes_estacion
    DROP CONSTRAINT IF EXISTS unq_nodo_ventana_canasto;
DROP INDEX IF EXISTS public.unq_nodo_ventana_canasto;
CREATE UNIQUE INDEX IF NOT EXISTS unq_nodo_ventana_canasto
    ON public.nodos_lotes_estacion (nodo_id, fecha_entrega_label, es_simulacion);

-- Índices parciales para lecturas de resumen y purga atómica veloz de filas simuladas
CREATE INDEX IF NOT EXISTS idx_nodos_pedidos_vecinos_sim
    ON public.nodos_pedidos_vecinos (nodo_id, id) WHERE es_simulacion = true;
CREATE INDEX IF NOT EXISTS idx_nodos_lotes_estacion_sim
    ON public.nodos_lotes_estacion (nodo_id, id) WHERE es_simulacion = true;
CREATE INDEX IF NOT EXISTS idx_nodos_liquidaciones_lote_sim
    ON public.nodos_liquidaciones_lote (nodo_id, id) WHERE es_simulacion = true;
CREATE INDEX IF NOT EXISTS idx_nodos_movimientos_cta_cte_sim
    ON public.nodos_movimientos_cta_cte (nodo_id, id) WHERE es_simulacion = true;
CREATE INDEX IF NOT EXISTS idx_nodos_vecinos_sim
    ON public.nodos_vecinos (nodo_id, id) WHERE es_simulacion = true;
CREATE INDEX IF NOT EXISTS idx_nodos_vecinos_mov_cc_sim
    ON public.nodos_vecinos_movimientos_cc (nodo_id, id) WHERE es_simulacion = true;
CREATE INDEX IF NOT EXISTS idx_nodos_prop_fracc_sim
    ON public.nodos_propuestas_fracciones (nodo_solicitante_id, id) WHERE es_simulacion = true;
CREATE INDEX IF NOT EXISTS idx_nodos_prop_combos_sim
    ON public.nodos_propuestas_combos (nodo_solicitante_id, id) WHERE es_simulacion = true;
CREATE INDEX IF NOT EXISTS idx_nodos_tienda_eventos_sim
    ON public.nodos_tienda_eventos (nodo_id, id) WHERE es_simulacion = true;
CREATE INDEX IF NOT EXISTS idx_nodos_tienda_carritos_sim
    ON public.nodos_tienda_carritos_activos (nodo_id, id) WHERE es_simulacion = true;
CREATE INDEX IF NOT EXISTS idx_nodos_tienda_visitantes_sim
    ON public.nodos_tienda_visitantes (ultimo_nodo_id, id) WHERE es_simulacion = true;
