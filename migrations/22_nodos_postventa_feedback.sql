-- Fase B (Punto 3): Buzón de Postventa, Reclamos/Comentarios con Foto y Trazabilidad Multi-Nodo
-- Migración idempotente para entornos Laboratorio (etiquetas_pruebas) y Producción (etiquetas)

CREATE TABLE IF NOT EXISTS public.nodos_postventa_feedback (
    id BIGSERIAL PRIMARY KEY,
    nodo_id INTEGER NOT NULL REFERENCES public.nodos_maestro(id) ON DELETE CASCADE,
    pedido_vecino_id BIGINT NOT NULL REFERENCES public.nodos_pedidos_vecinos(id) ON DELETE CASCADE,
    tipo VARCHAR(30) NOT NULL DEFAULT 'COMENTARIO',
    motivo VARCHAR(80),
    calificacion SMALLINT CHECK (calificacion IS NULL OR (calificacion BETWEEN 1 AND 5)),
    comentario TEXT,
    foto_url TEXT,
    estado VARCHAR(30) NOT NULL DEFAULT 'PENDIENTE',
    nota_resolucion TEXT,
    resuelto_por VARCHAR(120),
    resuelto_at TIMESTAMPTZ,
    visto_gestor_at TIMESTAMPTZ,
    visto_lamda_at TIMESTAMPTZ,
    alerta_gestor_wa_enviada BOOLEAN NOT NULL DEFAULT FALSE,
    alerta_gestor_wa_estado VARCHAR(40),
    alerta_gestor_wa_at TIMESTAMPTZ,
    creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nodos_postventa_nodo_estado
    ON public.nodos_postventa_feedback (nodo_id, estado, creado_en DESC);

CREATE INDEX IF NOT EXISTS idx_nodos_postventa_pedido
    ON public.nodos_postventa_feedback (pedido_vecino_id, creado_en DESC);

CREATE INDEX IF NOT EXISTS idx_nodos_postventa_tipo_estado
    ON public.nodos_postventa_feedback (tipo, estado, creado_en DESC);
