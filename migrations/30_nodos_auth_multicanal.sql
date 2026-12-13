-- ============================================================================
-- MIGRACION 30: AUTENTICACION MULTICANAL MARCA BLANCA (WABA / EMAIL / LINK)
-- ============================================================================
-- Tabla aditiva `public.nodos_auth_challenges` para soportar de forma atomica
-- y de un solo uso los flujos WABA Click-to-Verify, Email OTP Marca Blanca y
-- Link Magico emitido por el Gestor, manteniendo intacta `public.nodos_auth_otp`.

CREATE TABLE IF NOT EXISTS public.nodos_auth_challenges (
    id SERIAL PRIMARY KEY,
    nodo_id INTEGER NOT NULL REFERENCES public.nodos_maestro(id) ON DELETE CASCADE,
    tipo VARCHAR(32) NOT NULL,
    estado VARCHAR(24) NOT NULL DEFAULT 'PENDIENTE',
    token_publico VARCHAR(64) NOT NULL UNIQUE,
    codigo_corto VARCHAR(32) NULL,
    secreto_hash VARCHAR(128) NOT NULL,
    destino_email VARCHAR(180) NULL,
    telefono_normalizado VARCHAR(20) NULL,
    vecino_id INTEGER NULL REFERENCES public.nodos_vecinos(id) ON DELETE SET NULL,
    nombre_sugerido VARCHAR(160) NULL,
    portal_token_emitido VARCHAR(120) NULL,
    requiere_nombre BOOLEAN NOT NULL DEFAULT false,
    registro_token_emitido TEXT NULL,
    intentos SMALLINT NOT NULL DEFAULT 0,
    ip_origen VARCHAR(80) NULL,
    visitor_id VARCHAR(120) NULL,
    actor_emisor VARCHAR(120) NULL,
    es_simulacion BOOLEAN NOT NULL DEFAULT false,
    expira_at TIMESTAMPTZ NOT NULL,
    verificado_at TIMESTAMPTZ NULL,
    consumido_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nodos_auth_challenges_codigo_pend
    ON public.nodos_auth_challenges (UPPER(codigo_corto))
    WHERE estado = 'PENDIENTE' AND codigo_corto IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_nodos_auth_challenges_nodo_tipo_created
    ON public.nodos_auth_challenges (nodo_id, tipo, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nodos_auth_challenges_email_created
    ON public.nodos_auth_challenges (nodo_id, LOWER(destino_email), created_at DESC)
    WHERE destino_email IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_nodos_auth_challenges_sim
    ON public.nodos_auth_challenges (nodo_id, id)
    WHERE es_simulacion = true;
