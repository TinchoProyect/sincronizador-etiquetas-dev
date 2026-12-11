-- =============================================================================
-- Migración 25: Evidencias Multimedia de Retiros (Fotos WebP + Video Corto MP4)
-- Tabla normalizada lista para futuro Legajo de Reclamo a Proveedores
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.retiros_evidencias (
    id BIGSERIAL PRIMARY KEY,
    evidencia_uid VARCHAR(40) UNIQUE NOT NULL,
    id_orden_tratamiento INTEGER REFERENCES public.ordenes_tratamiento(id) ON DELETE CASCADE,
    codigo_qr_hash VARCHAR(128) NOT NULL,
    id_mantenimiento_movimiento INTEGER REFERENCES public.mantenimiento_movimientos(id) ON DELETE SET NULL,
    tipo_media VARCHAR(16) NOT NULL CHECK (tipo_media IN ('foto', 'video')),
    categoria VARCHAR(32) NOT NULL DEFAULT 'defecto',
    articulo_numero VARCHAR(60),
    numero_lote VARCHAR(80),
    proveedor_id INTEGER,
    reclamo_proveedor_id INTEGER,
    motivo_tecnico VARCHAR(180),
    origen_carga VARCHAR(32) NOT NULL DEFAULT 'CHECKIN_PUBLICO',
    ruta_relativa VARCHAR(255) NOT NULL,
    poster_ruta_relativa VARCHAR(255),
    mime_type VARCHAR(64) NOT NULL,
    bytes INTEGER NOT NULL DEFAULT 0,
    width INTEGER,
    height INTEGER,
    duration_sec NUMERIC(5,1),
    tiene_audio BOOLEAN NOT NULL DEFAULT false,
    recortado_max_sec BOOLEAN NOT NULL DEFAULT false,
    sha256 VARCHAR(64) NOT NULL,
    exif_eliminado BOOLEAN NOT NULL DEFAULT true,
    apto_proveedor BOOLEAN NOT NULL DEFAULT true,
    activo BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_retiros_evidencias_orden
    ON public.retiros_evidencias(id_orden_tratamiento)
    WHERE activo = true;

CREATE INDEX IF NOT EXISTS idx_retiros_evidencias_hash
    ON public.retiros_evidencias(codigo_qr_hash)
    WHERE activo = true;

CREATE INDEX IF NOT EXISTS idx_retiros_evidencias_art_lote
    ON public.retiros_evidencias(articulo_numero, numero_lote)
    WHERE activo = true;

CREATE INDEX IF NOT EXISTS idx_retiros_evidencias_reclamo
    ON public.retiros_evidencias(reclamo_proveedor_id)
    WHERE activo = true AND reclamo_proveedor_id IS NOT NULL;
