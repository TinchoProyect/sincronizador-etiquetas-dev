-- ============================================================================
-- MIGRACIÓN 39: Pool Mayorista B2B — Modo "Próximamente" y Termómetro de Interés
-- Idempotente. En Producción ('etiquetas') inicia en 'PROXIMAMENTE';
-- en Laboratorio ('etiquetas_pruebas') inicia en 'ACTIVO'.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.pool_configuracion (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    modo_operacion TEXT NOT NULL DEFAULT 'PROXIMAMENTE' CHECK (modo_operacion IN ('PROXIMAMENTE', 'ACTIVO')),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by_usuario_id INTEGER,
    updated_by_nombre TEXT,
    nota_cambio TEXT
);

INSERT INTO public.pool_configuracion (id, modo_operacion, updated_by_nombre, nota_cambio)
VALUES (
    1,
    CASE WHEN current_database() = 'etiquetas_pruebas' THEN 'ACTIVO' ELSE 'PROXIMAMENTE' END,
    'Sistema LAMDA',
    'Inicialización automática por entorno'
)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.pool_interes_clientes (
    id SERIAL PRIMARY KEY,
    bunker_cliente_id INTEGER NOT NULL UNIQUE REFERENCES public.bunker_clientes(id) ON DELETE CASCADE,
    codigo_bunker_cliente TEXT NOT NULL,
    razon_social TEXT,
    email_usuario_portal TEXT,
    cantidad_visitas INTEGER NOT NULL DEFAULT 1,
    primera_vista_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ultima_vista_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    voto TEXT CHECK (voto IS NULL OR voto IN ('INTERESADO', 'NO_INTERESADO')),
    voto_at TIMESTAMPTZ,
    voto_updated_at TIMESTAMPTZ,
    origen_dispositivo TEXT CHECK (origen_dispositivo IS NULL OR origen_dispositivo IN ('MOVIL', 'PC')),
    ultimo_user_agent TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pool_interes_clientes_voto
    ON public.pool_interes_clientes (voto);

CREATE INDEX IF NOT EXISTS idx_pool_interes_clientes_ultima_vista
    ON public.pool_interes_clientes (ultima_vista_at DESC);
