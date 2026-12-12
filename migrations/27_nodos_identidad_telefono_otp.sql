-- ============================================================================
-- MIGRACION 27: IDENTIDAD POR TELEFONO + OTP MARCA BLANCA + CAMBIOS TELEFONO
-- ============================================================================
-- Agrega soporte de autenticacion OTP por WhatsApp para el comprador final de
-- Nodos, sesion persistente deslizante de 90 dias, fallback controlado cuando
-- :3004 esta offline > 60s para altas nuevas, y auditoria de cambios/fusiones
-- de telefono administradas desde /clientes-nodos.

CREATE TABLE IF NOT EXISTS public.nodos_auth_otp (
    id SERIAL PRIMARY KEY,
    nodo_id INTEGER NOT NULL REFERENCES public.nodos_maestro(id) ON DELETE CASCADE,
    telefono_normalizado VARCHAR(20) NOT NULL,
    codigo_hash VARCHAR(128) NOT NULL,
    expira_at TIMESTAMPTZ NOT NULL,
    intentos SMALLINT NOT NULL DEFAULT 0,
    usado_at TIMESTAMPTZ NULL,
    ip_origen VARCHAR(80) NULL,
    visitor_id VARCHAR(120) NULL,
    es_simulacion BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nodos_auth_otp_nodo_tel_created
    ON public.nodos_auth_otp (nodo_id, telefono_normalizado, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nodos_auth_otp_ip_created
    ON public.nodos_auth_otp (ip_origen, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nodos_auth_otp_visitor_created
    ON public.nodos_auth_otp (visitor_id, created_at DESC)
    WHERE visitor_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_nodos_auth_otp_sim
    ON public.nodos_auth_otp (nodo_id, id)
    WHERE es_simulacion = true;

CREATE TABLE IF NOT EXISTS public.nodos_vecinos_cambios_telefono (
    id SERIAL PRIMARY KEY,
    nodo_id INTEGER NOT NULL REFERENCES public.nodos_maestro(id) ON DELETE CASCADE,
    vecino_id INTEGER NULL REFERENCES public.nodos_vecinos(id) ON DELETE SET NULL,
    vecino_absorbido_id INTEGER NULL REFERENCES public.nodos_vecinos(id) ON DELETE SET NULL,
    tipo_registro VARCHAR(30) NOT NULL DEFAULT 'SOLICITUD_VECINO',
    estado VARCHAR(30) NOT NULL DEFAULT 'PENDIENTE',
    nombre_informado VARCHAR(160) NULL,
    telefono_anterior VARCHAR(30) NULL,
    telefono_nuevo VARCHAR(30) NOT NULL,
    motivo_o_nota TEXT NULL,
    ip_origen VARCHAR(80) NULL,
    visitor_id VARCHAR(120) NULL,
    actor_admin VARCHAR(120) NULL,
    detalle_auditoria_json JSONB NULL,
    resuelto_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nodos_cambios_tel_estado
    ON public.nodos_vecinos_cambios_telefono (estado, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nodos_cambios_tel_nodo
    ON public.nodos_vecinos_cambios_telefono (nodo_id, estado, created_at DESC);

ALTER TABLE public.nodos_vecinos
    ADD COLUMN IF NOT EXISTS portal_token_emitido_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS ultimo_acceso_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS pendiente_verificacion_otp BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.nodos_maestro
    ADD COLUMN IF NOT EXISTS otp_requerido_alta BOOLEAN NOT NULL DEFAULT true;
