-- Migración 05: Tablas Inmutables de Fotos Patrimoniales (Capital en Mercadería)
-- Módulo: Finanzas / Tesorería (:3004)
-- Idempotente: segura para ejecutar múltiples veces en Laboratorio y Producción.

CREATE TABLE IF NOT EXISTS public.finanzas_fotos_patrimoniales_cabecera (
    id BIGSERIAL PRIMARY KEY,
    fecha_captura TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    periodo_etiqueta VARCHAR(80) NOT NULL,
    tipo_captura VARCHAR(24) NOT NULL DEFAULT 'MANUAL'
        CHECK (tipo_captura IN ('MANUAL', 'CIERRE_MENSUAL')),
    nota TEXT,
    total_neto_sin_iva NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
    total_iva_105 NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
    total_iva_21 NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
    total_con_iva NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
    total_kilos NUMERIC(14, 3) NOT NULL DEFAULT 0.000,
    total_unidades_insumos NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
    valor_mantenimiento_neto NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
    resumen_bolsillos_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    cotizacion_usd_referencia NUMERIC(14, 4),
    creado_por VARCHAR(120)
);

CREATE INDEX IF NOT EXISTS idx_fin_fotos_pat_fecha
    ON public.finanzas_fotos_patrimoniales_cabecera (fecha_captura DESC, id DESC);

CREATE TABLE IF NOT EXISTS public.finanzas_fotos_patrimoniales_detalle (
    id BIGSERIAL PRIMARY KEY,
    foto_id BIGINT NOT NULL
        REFERENCES public.finanzas_fotos_patrimoniales_cabecera(id) ON DELETE CASCADE,
    bolsillo VARCHAR(40) NOT NULL,
    codigo_o_id VARCHAR(80) NOT NULL,
    descripcion TEXT NOT NULL,
    ldn_o_subtipo VARCHAR(60),
    cantidad NUMERIC(14, 4) NOT NULL DEFAULT 0,
    unidad VARCHAR(24) NOT NULL DEFAULT 'u.',
    kilos_equivalentes NUMERIC(14, 3) NOT NULL DEFAULT 0,
    costo_unitario_neto NUMERIC(14, 2) NOT NULL DEFAULT 0,
    alicuota_iva NUMERIC(6, 2) NOT NULL DEFAULT 21.00,
    subtotal_neto NUMERIC(16, 2) NOT NULL DEFAULT 0,
    subtotal_iva NUMERIC(16, 2) NOT NULL DEFAULT 0,
    subtotal_con_iva NUMERIC(16, 2) NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_fin_fotos_pat_det_foto_bolsillo
    ON public.finanzas_fotos_patrimoniales_detalle (foto_id, bolsillo);
