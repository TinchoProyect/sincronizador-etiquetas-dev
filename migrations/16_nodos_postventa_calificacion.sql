-- Migración 16: Postventa opcional del cliente (confirmación de recepción + calificación con estrellitas y comentario)
-- 100% aditiva, nullable e idempotente. No modifica pedidos, stock ni rutas existentes.

ALTER TABLE public.nodos_pedidos_vecinos
    ADD COLUMN IF NOT EXISTS cliente_confirmo_recepcion_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS calificacion_estrellas SMALLINT,
    ADD COLUMN IF NOT EXISTS calificacion_comentario TEXT,
    ADD COLUMN IF NOT EXISTS calificacion_at TIMESTAMPTZ;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_nodos_pedidos_calificacion_estrellas'
          AND conrelid = 'public.nodos_pedidos_vecinos'::regclass
    ) THEN
        ALTER TABLE public.nodos_pedidos_vecinos
            ADD CONSTRAINT chk_nodos_pedidos_calificacion_estrellas
            CHECK (calificacion_estrellas IS NULL OR (calificacion_estrellas BETWEEN 1 AND 5));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_nodos_pedidos_calificacion_nodo
    ON public.nodos_pedidos_vecinos (nodo_id, calificacion_at DESC)
    WHERE calificacion_estrellas IS NOT NULL;

COMMENT ON COLUMN public.nodos_pedidos_vecinos.cliente_confirmo_recepcion_at IS
    'Timestamp opcional registrado por el cliente al confirmar recepción desde el QR de su hoja A4. Jamás cierra la parada del chofer.';
COMMENT ON COLUMN public.nodos_pedidos_vecinos.calificacion_estrellas IS
    'Calificación opcional de 1 a 5 estrellas enviada por el comprador en Marca Blanca desde el QR postventa.';
COMMENT ON COLUMN public.nodos_pedidos_vecinos.calificacion_comentario IS
    'Comentario u observación opcional postventa enviada por el comprador (visible en Gestión del Nodo).';
COMMENT ON COLUMN public.nodos_pedidos_vecinos.calificacion_at IS
    'Fecha y hora en que el comprador registró o actualizó su calificación postventa.';
