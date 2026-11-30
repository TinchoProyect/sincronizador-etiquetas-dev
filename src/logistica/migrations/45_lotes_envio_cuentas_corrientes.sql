-- Migración 45: Cola Persistente de Lotes de Envío de Saldos + Resguardo Idempotente (Piezas B y D)
-- Idempotente (segura para re-ejecución y fast-path).

CREATE TABLE IF NOT EXISTS public.cc_lotes_envio (
    id BIGSERIAL PRIMARY KEY,
    estado VARCHAR(30) NOT NULL DEFAULT 'EN_PROGRESO',
    creado_por VARCHAR(120) DEFAULT NULL,
    detallado_forzado BOOLEAN NOT NULL DEFAULT FALSE,
    forzar_reenvio BOOLEAN NOT NULL DEFAULT FALSE,
    cancelado_solicitado BOOLEAN NOT NULL DEFAULT FALSE,
    total_clientes INTEGER NOT NULL DEFAULT 0,
    total_items INTEGER NOT NULL DEFAULT 0,
    metadatos JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ DEFAULT NULL,
    finished_at TIMESTAMPTZ DEFAULT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.cc_lotes_envio_items (
    id BIGSERIAL PRIMARY KEY,
    lote_id BIGINT NOT NULL REFERENCES public.cc_lotes_envio(id) ON DELETE CASCADE,
    orden INTEGER NOT NULL DEFAULT 0,
    cliente_id INTEGER NOT NULL,
    cuenta_corriente_id INTEGER NOT NULL,
    codigo_bunker_cliente VARCHAR(50) NOT NULL,
    cliente_nombre VARCHAR(255) NOT NULL,
    saldo_consolidado NUMERIC(15, 2) DEFAULT NULL,
    saldo_fmt VARCHAR(60) DEFAULT NULL,
    portal_modo VARCHAR(40) DEFAULT NULL,
    canal VARCHAR(20) NOT NULL,
    destino VARCHAR(180) NOT NULL,
    destino_etiqueta VARCHAR(180) DEFAULT NULL,
    filename VARCHAR(255) DEFAULT NULL,
    modo_corte VARCHAR(40) DEFAULT NULL,
    detallado BOOLEAN NOT NULL DEFAULT FALSE,
    idempotency_key VARCHAR(128) DEFAULT NULL,
    estado VARCHAR(30) NOT NULL DEFAULT 'EN_COLA',
    msg_id VARCHAR(180) DEFAULT NULL,
    detalle TEXT DEFAULT NULL,
    error_codigo VARCHAR(60) DEFAULT NULL,
    simulated BOOLEAN NOT NULL DEFAULT FALSE,
    duplicado_previo_at TIMESTAMPTZ DEFAULT NULL,
    duplicado_previo_msg_id VARCHAR(180) DEFAULT NULL,
    started_at TIMESTAMPTZ DEFAULT NULL,
    finished_at TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cc_lotes_envio_estado
    ON public.cc_lotes_envio (estado, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_cc_lotes_envio_items_lote_orden
    ON public.cc_lotes_envio_items (lote_id, orden, id);

CREATE INDEX IF NOT EXISTS idx_cc_lotes_envio_items_idemp_reciente
    ON public.cc_lotes_envio_items (cuenta_corriente_id, canal, destino, created_at DESC)
    WHERE estado IN ('ENVIANDO', 'ENVIADO');

CREATE INDEX IF NOT EXISTS idx_cc_lotes_envio_items_idemp_key
    ON public.cc_lotes_envio_items (idempotency_key, created_at DESC)
    WHERE idempotency_key IS NOT NULL AND estado IN ('ENVIANDO', 'ENVIADO');

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'crm_whatsapp_mensajes'
    ) THEN
        CREATE INDEX IF NOT EXISTS idx_crm_wa_msg_idemp_doc
            ON public.crm_whatsapp_mensajes (chat_id, media_filename, fecha_mensaje DESC)
            WHERE from_me = true AND media_filename IS NOT NULL;
    END IF;
END $$;
