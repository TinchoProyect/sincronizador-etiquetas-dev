-- ============================================================================
-- Migración 14: Asignación de Rutas Maestras por Domicilio Específico + Auditoría Punto Alternativo
-- ----------------------------------------------------------------------------
-- 1. Agrega `nodo_vecino_domicilio_id` en `public.logistica_rutas_maestras_asignaciones`
--    manteniendo exclusividad estricta de entidad (CHECK + UNIQUE parcial) y
--    compatibilidad total con reglas previas por `nodo_vecino_id`.
-- 2. Agrega columnas de auditoría en `public.nodos_pedidos_vecinos` para
--    registrar entregas concretadas en punto alternativo y promociones desde PC.
-- 100% aditiva, idempotente y compatible con `auditarDiferenciasEsquemaDb.js`.
-- ============================================================================

ALTER TABLE public.logistica_rutas_maestras_asignaciones
    ADD COLUMN IF NOT EXISTS nodo_vecino_domicilio_id INTEGER REFERENCES public.nodos_vecinos_domicilios(id) ON DELETE CASCADE;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_ruta_maestra_asignacion_entidad_unica'
          AND conrelid = 'public.logistica_rutas_maestras_asignaciones'::regclass
    ) THEN
        ALTER TABLE public.logistica_rutas_maestras_asignaciones
            DROP CONSTRAINT chk_ruta_maestra_asignacion_entidad_unica;
    END IF;

    ALTER TABLE public.logistica_rutas_maestras_asignaciones
        ADD CONSTRAINT chk_ruta_maestra_asignacion_entidad_unica
        CHECK (
            (
                (nodo_vecino_id IS NOT NULL)::int
                + (nodo_vecino_domicilio_id IS NOT NULL)::int
                + (cliente_domicilio_id IS NOT NULL)::int
                + (bunker_cliente_id IS NOT NULL)::int
            ) = 1
        );
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_ruta_maestra_asig_nodo_vecino_domicilio
    ON public.logistica_rutas_maestras_asignaciones (ruta_maestra_id, nodo_vecino_domicilio_id)
    WHERE nodo_vecino_domicilio_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ruta_maestra_asig_nodo_vecino_domicilio
    ON public.logistica_rutas_maestras_asignaciones (nodo_vecino_domicilio_id)
    WHERE nodo_vecino_domicilio_id IS NOT NULL;

ALTER TABLE public.nodos_pedidos_vecinos
    ADD COLUMN IF NOT EXISTS entregado_en_alternativo BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS entrega_alternativa_promovida_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_nodos_pedidos_vecinos_dom_alt
    ON public.nodos_pedidos_vecinos (domicilio_alternativo_id)
    WHERE domicilio_alternativo_id IS NOT NULL;
