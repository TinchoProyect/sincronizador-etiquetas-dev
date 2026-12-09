-- ============================================================================
-- Migración 13: Libreta Multi-Domicilio por Comprador + Franjas Estructuradas
-- ----------------------------------------------------------------------------
-- Tabla `public.nodos_vecinos_domicilios` (relacional por vecino/ámbito) y
-- extensiones nulables en `public.nodos_pedidos_vecinos` (Fase A + base Fase B).
-- 100% aditiva, idempotente y compatible con `auditarDiferenciasEsquemaDb.js`.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.nodos_vecinos_domicilios (
    id SERIAL PRIMARY KEY,
    vecino_id INTEGER NOT NULL REFERENCES public.nodos_vecinos(id) ON DELETE CASCADE,
    nodo_id INTEGER NOT NULL REFERENCES public.nodos_maestro(id) ON DELETE CASCADE,
    legacy_uid VARCHAR(40),
    ambito VARCHAR(16) NOT NULL DEFAULT 'LOCAL'
        CHECK (ambito IN ('LOCAL', 'BARRIAL', 'POSTAL')),
    alias VARCHAR(50) NOT NULL DEFAULT 'Casa',
    icono VARCHAR(16) NOT NULL DEFAULT 'CASA'
        CHECK (icono IN ('CASA', 'TRABAJO', 'COMERCIO', 'FAMILIA', 'OTRO')),
    es_predeterminado BOOLEAN NOT NULL DEFAULT false,
    tipo_domicilio VARCHAR(24) NOT NULL DEFAULT 'CASA',
    domicilio_tipo_otro VARCHAR(80),
    calle VARCHAR(160) NOT NULL,
    altura VARCHAR(30) NOT NULL DEFAULT 'S/N',
    sin_numero BOOLEAN NOT NULL DEFAULT false,
    piso_depto VARCHAR(60),
    entrecalles VARCHAR(160),
    referencia VARCHAR(240),
    localidad VARCHAR(100),
    provincia_codigo VARCHAR(12),
    provincia_nombre VARCHAR(80),
    cp VARCHAR(10),
    latitud DOUBLE PRECISION,
    longitud DOUBLE PRECISION,
    gps_origen VARCHAR(30),
    franja_codigo VARCHAR(24)
        CHECK (franja_codigo IS NULL OR franja_codigo IN ('TODO_EL_DIA', 'MANANA', 'TARDE', 'PERSONALIZADA')),
    franja_desde TIME,
    franja_hasta TIME,
    franja_horaria_preferida VARCHAR(80),
    persona_autorizada VARCHAR(100),
    telefono_alternativo VARCHAR(30),
    activo BOOLEAN NOT NULL DEFAULT true,
    ultimo_uso_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_nvd_franja_valida CHECK (
        (franja_desde IS NULL AND franja_hasta IS NULL)
        OR (franja_desde IS NOT NULL AND franja_hasta IS NOT NULL AND franja_desde < franja_hasta)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_nodos_vecinos_domicilios_default
    ON public.nodos_vecinos_domicilios (vecino_id, ambito)
    WHERE es_predeterminado = true AND activo = true;

CREATE INDEX IF NOT EXISTS idx_nodos_vecinos_domicilios_vecino
    ON public.nodos_vecinos_domicilios (vecino_id, activo, es_predeterminado DESC, ultimo_uso_at DESC NULLS LAST);

CREATE INDEX IF NOT EXISTS idx_nodos_vecinos_domicilios_nodo
    ON public.nodos_vecinos_domicilios (nodo_id, ambito, activo);

-- Extensiones nulables en `public.nodos_pedidos_vecinos` (Fase A + base silenciosa Fase B)
ALTER TABLE public.nodos_pedidos_vecinos
    ADD COLUMN IF NOT EXISTS domicilio_vecino_id INTEGER REFERENCES public.nodos_vecinos_domicilios(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS franja_codigo_cliente VARCHAR(24),
    ADD COLUMN IF NOT EXISTS franja_desde_cliente TIME,
    ADD COLUMN IF NOT EXISTS franja_hasta_cliente TIME,
    ADD COLUMN IF NOT EXISTS franja_horaria_cliente VARCHAR(80),
    ADD COLUMN IF NOT EXISTS domicilio_alternativo_id INTEGER REFERENCES public.nodos_vecinos_domicilios(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS entrega_alternativa_json JSONB;

CREATE INDEX IF NOT EXISTS idx_nodos_pedidos_vecinos_dom_vecino
    ON public.nodos_pedidos_vecinos (domicilio_vecino_id)
    WHERE domicilio_vecino_id IS NOT NULL;
