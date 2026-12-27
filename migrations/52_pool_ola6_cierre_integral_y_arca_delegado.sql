-- ============================================================================
-- Migración 52 — Pool Mayorista Ola 6:
--   Bloque 1: Detalle técnico opcional lote, fecha/franja retiro confirmada,
--             gestión CBU/Alias productor, conciliación extracto bancario y
--             descarga PDF liquidación.
--   Bloque 2: Facturación Masiva ARCA (Nivel 1 Paquete Contable/PDFs +
--             Nivel 2 Delegación Oficial wsfe multi-CUIT sin Clave Fiscal).
-- 100% idempotente.
-- ============================================================================

-- 1. Columnas nuevas en pool_campanas
ALTER TABLE public.pool_campanas
    ADD COLUMN IF NOT EXISTS tratamiento_proceso VARCHAR(140),
    ADD COLUMN IF NOT EXISTS vida_util_vencimiento VARCHAR(100),
    ADD COLUMN IF NOT EXISTS fecha_retiro_confirmada DATE,
    ADD COLUMN IF NOT EXISTS franja_retiro_confirmada VARCHAR(120);

-- 2. Columnas nuevas en pool_productores (cuenta bancaria + ARCA delegado wsfe)
ALTER TABLE public.pool_productores
    ADD COLUMN IF NOT EXISTS cuenta_bancaria_actualizada_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS arca_delegacion_estado VARCHAR(32) NOT NULL DEFAULT 'NO_CONFIGURADA',
    ADD COLUMN IF NOT EXISTS arca_pto_vta_ws INTEGER,
    ADD COLUMN IF NOT EXISTS arca_cuit_representante VARCHAR(15) DEFAULT '23248921749',
    ADD COLUMN IF NOT EXISTS arca_ultimo_test_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS arca_ultimo_test_ok BOOLEAN,
    ADD COLUMN IF NOT EXISTS arca_ultimo_test_msg TEXT,
    ADD COLUMN IF NOT EXISTS arca_condicion_iibb VARCHAR(120),
    ADD COLUMN IF NOT EXISTS arca_inicio_actividades VARCHAR(20);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_pool_prod_arca_estado'
          AND conrelid = 'public.pool_productores'::regclass
    ) THEN
        ALTER TABLE public.pool_productores
            ADD CONSTRAINT chk_pool_prod_arca_estado
            CHECK (arca_delegacion_estado IN ('NO_CONFIGURADA', 'PENDIENTE_ACEPTACION', 'ACTIVA', 'ERROR'));
    END IF;
END $$;

-- 3. Tabla de Facturas del Productor (ARCA wsfe delegado / simulado lab / PDF externo)
CREATE TABLE IF NOT EXISTS public.pool_productor_facturas_arca (
    id BIGSERIAL PRIMARY KEY,
    campana_id BIGINT NOT NULL REFERENCES public.pool_campanas(id) ON DELETE CASCADE,
    orden_id BIGINT NOT NULL REFERENCES public.pool_ordenes(id) ON DELETE CASCADE,
    productor_id BIGINT NOT NULL REFERENCES public.pool_productores(id) ON DELETE CASCADE,
    origen_emision VARCHAR(30) NOT NULL,
    cuit_emisor VARCHAR(15) NOT NULL,
    razon_social_emisor VARCHAR(160),
    cuit_receptor VARCHAR(15) NOT NULL,
    razon_social_receptor VARCHAR(160),
    condicion_iva_receptor VARCHAR(60),
    tipo_cbte INTEGER NOT NULL,
    pto_vta INTEGER NOT NULL,
    cbte_nro BIGINT NOT NULL,
    numero_comprobante_fmt VARCHAR(40),
    cae VARCHAR(20),
    cae_vto DATE,
    fecha_emision DATE NOT NULL DEFAULT CURRENT_DATE,
    imp_neto NUMERIC(14,2) NOT NULL DEFAULT 0,
    imp_iva NUMERIC(14,2) NOT NULL DEFAULT 0,
    alicuota_iva NUMERIC(5,2) NOT NULL DEFAULT 10.5,
    imp_total NUMERIC(14,2) NOT NULL DEFAULT 0,
    pdf_archivo_id BIGINT REFERENCES public.pool_archivos(id) ON DELETE SET NULL,
    estado VARCHAR(24) NOT NULL DEFAULT 'EMITIDA',
    error_detalle TEXT,
    metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_pool_prod_fact_origen'
          AND conrelid = 'public.pool_productor_facturas_arca'::regclass
    ) THEN
        ALTER TABLE public.pool_productor_facturas_arca
            ADD CONSTRAINT chk_pool_prod_fact_origen
            CHECK (origen_emision IN ('ARCA_WSFE_DELEGADO', 'ARCA_LAB_SIMULADO', 'PDF_EXTERNO_PRODUCTOR'));
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_pool_prod_fact_estado'
          AND conrelid = 'public.pool_productor_facturas_arca'::regclass
    ) THEN
        ALTER TABLE public.pool_productor_facturas_arca
            ADD CONSTRAINT chk_pool_prod_fact_estado
            CHECK (estado IN ('EMITIDA', 'ERROR', 'ANULADA'));
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS unq_pool_prod_fact_orden_activa
    ON public.pool_productor_facturas_arca (orden_id)
    WHERE estado = 'EMITIDA';

CREATE INDEX IF NOT EXISTS idx_pool_prod_fact_campana
    ON public.pool_productor_facturas_arca (campana_id);

CREATE INDEX IF NOT EXISTS idx_pool_prod_fact_productor
    ON public.pool_productor_facturas_arca (productor_id);

-- 4. Actualizar CHECK constraints de pool_archivos y pool_eventos_auditoria
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_pool_archivos_categoria'
          AND conrelid = 'public.pool_archivos'::regclass
          AND pg_get_constraintdef(oid) LIKE '%EXTRACTO_BANCARIO_PRODUCTOR%'
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_archivos_categoria' AND conrelid = 'public.pool_archivos'::regclass) THEN
            ALTER TABLE public.pool_archivos DROP CONSTRAINT chk_pool_archivos_categoria;
        END IF;
        ALTER TABLE public.pool_archivos ADD CONSTRAINT chk_pool_archivos_categoria CHECK (
            categoria IN (
                'FOTO_LOTE','CERTIFICADO_LOTE','COTIZACION_FLETE_ADJUNTO','COMPROBANTE_PAGO',
                'LIBERACION_ASISTIDA_ADJUNTO','FACTURA_PRODUCTOR','REMITO_TRANSPORTE',
                'FOTO_RECEPCION_GALPON','FOTO_CUARENTENA','FOTO_ENTREGA_LOCAL',
                'VIDEO_PLANTA','VIDEO_PRODUCTO','AUDIO_PRODUCTOR',
                'CONSULTA_MEDIA_FOTO','CONSULTA_MEDIA_VIDEO','CONSULTA_MEDIA_AUDIO','FLETE_GUIA_CARGA',
                'FOTO_PLANTA_PRODUCTOR','VIDEO_PLANTA_PRODUCTOR','CERTIFICADO_PRODUCTOR','LOGO_PRODUCTOR',
                'FACTURA_LAMDA_LOGISTICA',
                'LIQUIDACION_PDF','PAQUETE_CONTABLE_XLSX','FACTURAS_LOTE_ZIP','EXTRACTO_BANCARIO_PRODUCTOR'
            )
        );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_pool_eventos_entidad'
          AND conrelid = 'public.pool_eventos_auditoria'::regclass
          AND pg_get_constraintdef(oid) LIKE '%CUENTA_BANCARIA%'
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_eventos_entidad' AND conrelid = 'public.pool_eventos_auditoria'::regclass) THEN
            ALTER TABLE public.pool_eventos_auditoria DROP CONSTRAINT chk_pool_eventos_entidad;
        END IF;
        ALTER TABLE public.pool_eventos_auditoria ADD CONSTRAINT chk_pool_eventos_entidad CHECK (
            entidad_afectada IN (
                'CAMPANA','COTIZACION','ENVIO_TRONCAL','ORDEN','CAJA_QC','LIQUIDACION','TOKEN','COMUNICACION',
                'CONSULTA','REMANENTE','HITO_PAGO','PRODUCTOR_ACUERDO','CUPO_VIAJE',
                'TRAMO_FLETE','VIDRIERA_PRODUCTOR','PILOTO_ACCESO','COMPULSA_FLETE','TRANSPORTE',
                'FACTURACION_PRODUCTOR','CUENTA_BANCARIA'
            )
        );
    END IF;
END $$;
