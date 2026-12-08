-- ============================================================================
-- Migración 12: Rutas Maestras LAMDA (Núcleo Territorial Desacoplado)
-- ----------------------------------------------------------------------------
-- Crea las 4 tablas maestras `public.logistica_rutas_maestras*` y las
-- extensiones nulables en `public.rutas` y `public.nodos_pedidos_vecinos`.
-- Totalmente aislada de `contacto_calle_*`, `bunker_prospectos` y `nodos_reparto_radar`.
-- Idempotente y compatible con `scripts/auditarDiferenciasEsquemaDb.js`.
--
-- CONVENCIÓN DE DÍAS DE SEMANA:
--   0 = Domingo, 1 = Lunes, 2 = Martes, 3 = Miércoles,
--   4 = Jueves,  5 = Viernes, 6 = Sábado
--   (Idéntica a Date.getDay() de JavaScript; NO confundir con contacto_calle_cronograma 1..7)
-- ============================================================================

-- 1. Catálogo Maestro de Vueltas / Rutas de Reparto LAMDA
CREATE TABLE IF NOT EXISTS public.logistica_rutas_maestras (
    id SERIAL PRIMARY KEY,
    codigo VARCHAR(40) NOT NULL UNIQUE,
    nombre VARCHAR(120) NOT NULL,
    descripcion TEXT,
    color VARCHAR(16) NOT NULL DEFAULT '#0ea5e9',
    dia_semana_entrega SMALLINT NOT NULL CHECK (dia_semana_entrega BETWEEN 0 AND 6),
    franja_horaria_entrega VARCHAR(80) NOT NULL DEFAULT '09:00 a 16:00 hs',
    cierre_dia_semana SMALLINT NOT NULL CHECK (cierre_dia_semana BETWEEN 0 AND 6),
    cierre_hora VARCHAR(5) NOT NULL DEFAULT '10:00' CHECK (cierre_hora ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    excepciones_calendario JSONB NOT NULL DEFAULT '[]'::jsonb,
    punto_base_salida_id INTEGER REFERENCES public.puntos_base(id) ON DELETE SET NULL,
    chofer_default_id INTEGER REFERENCES public.usuarios(id) ON DELETE SET NULL,
    vehiculo_default VARCHAR(30),
    tarifa_neta_default NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (tarifa_neta_default >= 0),
    envio_gratis_desde_default NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (envio_gratis_desde_default >= 0),
    capacidad_max_paradas INTEGER CHECK (capacidad_max_paradas IS NULL OR capacidad_max_paradas > 0),
    activo BOOLEAN NOT NULL DEFAULT true,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON COLUMN public.logistica_rutas_maestras.dia_semana_entrega IS
    'Convención 0..6 (0=Domingo, 1=Lunes, 2=Martes, 3=Miércoles, 4=Jueves, 5=Viernes, 6=Sábado). Distinta de contacto_calle_cronograma (1..7).';

COMMENT ON COLUMN public.logistica_rutas_maestras.cierre_dia_semana IS
    'Convención 0..6 (0=Domingo .. 6=Sábado) del día límite de corte para pedidos de la entrega.';

CREATE INDEX IF NOT EXISTS idx_logistica_rutas_maestras_activo_dia
    ON public.logistica_rutas_maestras (activo, dia_semana_entrega);

-- 2. Zonas / Polígonos pertenecientes a cada Ruta Maestra (1..N)
CREATE TABLE IF NOT EXISTS public.logistica_rutas_maestras_zonas (
    id SERIAL PRIMARY KEY,
    ruta_maestra_id INTEGER NOT NULL REFERENCES public.logistica_rutas_maestras(id) ON DELETE CASCADE,
    codigo VARCHAR(40) NOT NULL,
    nombre VARCHAR(120) NOT NULL,
    waypoints_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    ancho_metros INTEGER NOT NULL DEFAULT 500 CHECK (ancho_metros >= 50),
    poligono_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    bbox_min_lat DOUBLE PRECISION,
    bbox_max_lat DOUBLE PRECISION,
    bbox_min_lng DOUBLE PRECISION,
    bbox_max_lng DOUBLE PRECISION,
    centroide_lat DOUBLE PRECISION,
    centroide_lng DOUBLE PRECISION,
    codigos_postales TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    tarifa_neta_override NUMERIC(12, 2) CHECK (tarifa_neta_override IS NULL OR tarifa_neta_override >= 0),
    envio_gratis_desde_override NUMERIC(12, 2) CHECK (envio_gratis_desde_override IS NULL OR envio_gratis_desde_override >= 0),
    orden INTEGER NOT NULL DEFAULT 1,
    activo BOOLEAN NOT NULL DEFAULT true,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_logistica_rutas_maestras_zonas_codigo UNIQUE (ruta_maestra_id, codigo)
);

CREATE INDEX IF NOT EXISTS idx_logistica_rutas_maestras_zonas_ruta
    ON public.logistica_rutas_maestras_zonas (ruta_maestra_id, activo, orden);

-- 3. Habilitación N:M de Rutas Maestras por Nodo Comercial
CREATE TABLE IF NOT EXISTS public.logistica_rutas_maestras_nodos (
    id SERIAL PRIMARY KEY,
    ruta_maestra_id INTEGER NOT NULL REFERENCES public.logistica_rutas_maestras(id) ON DELETE CASCADE,
    nodo_id INTEGER NOT NULL REFERENCES public.nodos_maestro(id) ON DELETE CASCADE,
    autorizado_lamda BOOLEAN NOT NULL DEFAULT true,
    activo_nodo BOOLEAN NOT NULL DEFAULT true,
    modo_coexistencia_postal VARCHAR(30) NOT NULL DEFAULT 'SOLO_RUTA_LOCAL'
        CHECK (modo_coexistencia_postal IN ('SOLO_RUTA_LOCAL', 'REEMPLAZAR_POSTAL', 'PRIORIZAR_CON_POSTAL')),
    cierre_dia_override SMALLINT CHECK (cierre_dia_override IS NULL OR cierre_dia_override BETWEEN 0 AND 6),
    cierre_hora_override VARCHAR(5) CHECK (cierre_hora_override IS NULL OR cierre_hora_override ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    tarifa_neta_override NUMERIC(12, 2) CHECK (tarifa_neta_override IS NULL OR tarifa_neta_override >= 0),
    envio_gratis_desde_override NUMERIC(12, 2) CHECK (envio_gratis_desde_override IS NULL OR envio_gratis_desde_override >= 0),
    titulo_checkout_override VARCHAR(120),
    prioridad SMALLINT NOT NULL DEFAULT 10,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_logistica_rutas_maestras_nodos_par UNIQUE (ruta_maestra_id, nodo_id)
);

CREATE INDEX IF NOT EXISTS idx_logistica_rutas_maestras_nodos_nodo
    ON public.logistica_rutas_maestras_nodos (nodo_id, autorizado_lamda, activo_nodo);

CREATE INDEX IF NOT EXISTS idx_logistica_rutas_maestras_nodos_ruta
    ON public.logistica_rutas_maestras_nodos (ruta_maestra_id);

-- 4. Asignación Explícita Multi-Ruta (Inclusión / Exclusión manual por entidad)
--    NOTA: cliente_domicilio_id y bunker_cliente_id quedan preparados como cimiento silencioso;
--    la operatoria actual se enfoca exclusivamente en nodos y sus vecinos (nodo_vecino_id).
CREATE TABLE IF NOT EXISTS public.logistica_rutas_maestras_asignaciones (
    id SERIAL PRIMARY KEY,
    ruta_maestra_id INTEGER NOT NULL REFERENCES public.logistica_rutas_maestras(id) ON DELETE CASCADE,
    nodo_vecino_id INTEGER REFERENCES public.nodos_vecinos(id) ON DELETE CASCADE,
    cliente_domicilio_id INTEGER REFERENCES public.clientes_domicilios(id) ON DELETE CASCADE,
    bunker_cliente_id INTEGER REFERENCES public.bunker_clientes(id) ON DELETE CASCADE,
    tipo_regla VARCHAR(12) NOT NULL DEFAULT 'INCLUIR' CHECK (tipo_regla IN ('INCLUIR', 'EXCLUIR')),
    motivo VARCHAR(200),
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_ruta_maestra_asignacion_entidad_unica
        CHECK (((nodo_vecino_id IS NOT NULL)::int + (cliente_domicilio_id IS NOT NULL)::int + (bunker_cliente_id IS NOT NULL)::int) = 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ruta_maestra_asig_nodo_vecino
    ON public.logistica_rutas_maestras_asignaciones (ruta_maestra_id, nodo_vecino_id)
    WHERE nodo_vecino_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_ruta_maestra_asig_cliente_domicilio
    ON public.logistica_rutas_maestras_asignaciones (ruta_maestra_id, cliente_domicilio_id)
    WHERE cliente_domicilio_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_ruta_maestra_asig_bunker_cliente
    ON public.logistica_rutas_maestras_asignaciones (ruta_maestra_id, bunker_cliente_id)
    WHERE bunker_cliente_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ruta_maestra_asig_nodo_vecino
    ON public.logistica_rutas_maestras_asignaciones (nodo_vecino_id)
    WHERE nodo_vecino_id IS NOT NULL;

-- 5. Extensiones mínimas y nulables en tablas operativas existentes
ALTER TABLE public.rutas
    ADD COLUMN IF NOT EXISTS ruta_maestra_id INTEGER REFERENCES public.logistica_rutas_maestras(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS fecha_operativa DATE;

CREATE INDEX IF NOT EXISTS idx_rutas_ruta_maestra_fecha
    ON public.rutas (ruta_maestra_id, fecha_operativa)
    WHERE ruta_maestra_id IS NOT NULL;

ALTER TABLE public.nodos_pedidos_vecinos
    ADD COLUMN IF NOT EXISTS ruta_maestra_id INTEGER REFERENCES public.logistica_rutas_maestras(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS ruta_maestra_zona_id INTEGER REFERENCES public.logistica_rutas_maestras_zonas(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS id_ruta_lamda INTEGER REFERENCES public.rutas(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS orden_entrega_lamda INTEGER,
    ADD COLUMN IF NOT EXISTS estado_entrega_lamda VARCHAR(30);

CREATE INDEX IF NOT EXISTS idx_nodos_pedidos_vecinos_ruta_lamda
    ON public.nodos_pedidos_vecinos (id_ruta_lamda, orden_entrega_lamda)
    WHERE id_ruta_lamda IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_nodos_pedidos_vecinos_estado_lamda
    ON public.nodos_pedidos_vecinos (estado_entrega_lamda, fecha_entrega_comprometida)
    WHERE estado_entrega_lamda IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_nodos_pedidos_vecinos_ruta_maestra
    ON public.nodos_pedidos_vecinos (ruta_maestra_id)
    WHERE ruta_maestra_id IS NOT NULL;
