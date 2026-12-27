-- ============================================================================
-- MIGRACIÓN 45: Pool Mayorista B2B — Ola 1 (MVP de Ensayo Real)
-- 100% idempotente. Evolutiva sobre migraciones 36..40.
-- Cubre:
--   1. Modo Operativo 3 Anillos: PROXIMAMENTE | PILOTO_CONTROLADO | ACTIVO
--      + lista blanca public.pool_clientes_piloto
--   2. Vidriera Institucional Persistente en public.pool_productores + media
--   3. Logística Multi-Tramo en public.pool_flete_tramos
--   4. Esquema Fiscal Dual (Modo A Factura Única / Modo B Desdoblada),
--      alícuotas diferenciadas (10,5% / 21%), beneficios (preventa/volumen),
--      visibilidad por campaña y Garantía Simétrica (cupo -> señas -> luz verde)
--   5. Pre-auditoría LAMDA en public.pool_orden_pagos y desglose fiscal en órdenes
-- ============================================================================

-- 1. Modo Operativo en 3 Anillos y Lista Blanca de Clientes Piloto
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT c.conname
        FROM pg_constraint c
        WHERE c.conrelid = 'public.pool_configuracion'::regclass
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) ILIKE '%modo_operacion%'
    LOOP
        EXECUTE format('ALTER TABLE public.pool_configuracion DROP CONSTRAINT %I', r.conname);
    END LOOP;

    ALTER TABLE public.pool_configuracion
        ADD CONSTRAINT chk_pool_configuracion_modo_operacion
        CHECK (modo_operacion IN ('PROXIMAMENTE', 'PILOTO_CONTROLADO', 'ACTIVO'));
END $$;

CREATE TABLE IF NOT EXISTS public.pool_clientes_piloto (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    bunker_cliente_id INTEGER NOT NULL UNIQUE REFERENCES public.bunker_clientes(id) ON DELETE CASCADE,
    codigo_bunker_cliente TEXT NOT NULL,
    razon_social TEXT,
    habilitado BOOLEAN NOT NULL DEFAULT TRUE,
    origen TEXT NOT NULL DEFAULT 'MANUAL' CHECK (origen IN ('MANUAL', 'TERMOMETRO_INTERES', 'SEED_LAB')),
    nota TEXT,
    habilitado_por_usuario_id INTEGER,
    habilitado_por_nombre TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pool_clientes_piloto_activos
    ON public.pool_clientes_piloto (bunker_cliente_id)
    WHERE habilitado = TRUE;

-- 2. Vidriera Institucional Persistente del Productor + Media Institucional
ALTER TABLE public.pool_productores
    ADD COLUMN IF NOT EXISTS descripcion_institucional TEXT,
    ADD COLUMN IF NOT EXISTS planta_proceso_resumen TEXT,
    ADD COLUMN IF NOT EXISTS rne_numero TEXT,
    ADD COLUMN IF NOT EXISTS rnpa_resumen TEXT,
    ADD COLUMN IF NOT EXISTS certificaciones_badges JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS video_institucional_url TEXT,
    ADD COLUMN IF NOT EXISTS sitio_web_instagram TEXT,
    ADD COLUMN IF NOT EXISTS anos_trayectoria INTEGER;

ALTER TABLE public.pool_archivos
    ADD COLUMN IF NOT EXISTS productor_id BIGINT REFERENCES public.pool_productores(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_pool_archivos_productor
    ON public.pool_archivos (productor_id)
    WHERE productor_id IS NOT NULL AND activo = TRUE;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_pool_archivos_categoria'
          AND conrelid = 'public.pool_archivos'::regclass
          AND pg_get_constraintdef(oid) LIKE '%FACTURA_LAMDA_LOGISTICA%'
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
                'FACTURA_LAMDA_LOGISTICA'
            )
        );
    END IF;
END $$;

-- 3. Logística Multi-Tramo (ej. Origen -> Cabecera CABA -> Depósito LAMDA La Plata)
CREATE TABLE IF NOT EXISTS public.pool_flete_tramos (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    campana_id BIGINT NOT NULL REFERENCES public.pool_campanas(id) ON DELETE CASCADE,
    orden_tramo INTEGER NOT NULL DEFAULT 1 CHECK (orden_tramo > 0),
    nombre_tramo TEXT NOT NULL,
    modalidad_operativa TEXT NOT NULL DEFAULT 'EXPRESO_TERCERO'
        CHECK (modalidad_operativa IN ('EXPRESO_TERCERO', 'COMISIONISTA', 'FLOTA_PROPIA_LAMDA')),
    transportista_id BIGINT REFERENCES public.pool_transportistas(id) ON DELETE SET NULL,
    nombre_transporte TEXT NOT NULL,
    origen_texto TEXT,
    destino_texto TEXT,
    contratante_pagador TEXT NOT NULL DEFAULT 'PRODUCTOR'
        CHECK (contratante_pagador IN ('PRODUCTOR', 'LAMDA_CON_RECUPERO', 'LAMDA_SERVICIO_PROPIO')),
    monto_neto NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (monto_neto >= 0),
    alicuota_iva NUMERIC(5,2) NOT NULL DEFAULT 21.00 CHECK (alicuota_iva IN (0, 10.5, 21)),
    seguro_valor_declarado_neto NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (seguro_valor_declarado_neto >= 0),
    numero_guia_remito TEXT,
    estado_tramo TEXT NOT NULL DEFAULT 'PLANIFICADO'
        CHECK (estado_tramo IN ('PLANIFICADO', 'EN_TRANSITO', 'EN_CABECERA', 'COMPLETADO')),
    observaciones TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pool_flete_tramos_campana
    ON public.pool_flete_tramos (campana_id, orden_tramo ASC);

-- 4. Esquema Fiscal Dual, Beneficios (Preventa/Volumen), Visibilidad y Garantía Simétrica en pool_campanas
ALTER TABLE public.pool_campanas
    ADD COLUMN IF NOT EXISTS visibilidad_campana TEXT NOT NULL DEFAULT 'GENERAL',
    ADD COLUMN IF NOT EXISTS es_ensayo BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS modo_facturacion_pool TEXT NOT NULL DEFAULT 'MODO_A_FACTURA_UNICA_PRODUCTOR',
    ADD COLUMN IF NOT EXISTS regla_activacion_sena TEXT NOT NULL DEFAULT 'AL_COMPLETAR_CUPO',
    ADD COLUMN IF NOT EXISTS habilitar_escalon_anticipo BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS habilitar_escalon_sena BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS habilitar_escalon_arribo BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS flete_multitramo_neto_total NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS flete_multitramo_iva_total NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS diferencial_fiscal_iva_caja NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS desglose_fiscal_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS preventa_primeras_cajas_cupo INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS preventa_primeras_cajas_descuento_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS escala_volumen_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS conformidad_lote_productor_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS conformidad_lote_productor_por TEXT,
    ADD COLUMN IF NOT EXISTS cupo_confirmado_sena_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS ventana_sena_vence_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS despacho_garantizado_autorizado_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS despacho_garantizado_autorizado_por TEXT,
    ADD COLUMN IF NOT EXISTS cajas_garantizadas_absorcion_lamda INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_campanas_visibilidad' AND conrelid = 'public.pool_campanas'::regclass) THEN
        ALTER TABLE public.pool_campanas ADD CONSTRAINT chk_pool_campanas_visibilidad
            CHECK (visibilidad_campana IN ('ENSAYO_PRIVADO', 'SOLO_PILOTO', 'GENERAL'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_campanas_modo_facturacion' AND conrelid = 'public.pool_campanas'::regclass) THEN
        ALTER TABLE public.pool_campanas ADD CONSTRAINT chk_pool_campanas_modo_facturacion
            CHECK (modo_facturacion_pool IN ('MODO_A_FACTURA_UNICA_PRODUCTOR', 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_campanas_regla_sena' AND conrelid = 'public.pool_campanas'::regclass) THEN
        ALTER TABLE public.pool_campanas ADD CONSTRAINT chk_pool_campanas_regla_sena
            CHECK (regla_activacion_sena IN ('AL_COMPLETAR_CUPO', 'CONTRA_GUIA_TRANSPORTE', 'INMEDIATA_NIVEL_2'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_campanas_preventa_cupo' AND conrelid = 'public.pool_campanas'::regclass) THEN
        ALTER TABLE public.pool_campanas ADD CONSTRAINT chk_pool_campanas_preventa_cupo
            CHECK (preventa_primeras_cajas_cupo >= 0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_campanas_preventa_dto' AND conrelid = 'public.pool_campanas'::regclass) THEN
        ALTER TABLE public.pool_campanas ADD CONSTRAINT chk_pool_campanas_preventa_dto
            CHECK (preventa_primeras_cajas_descuento_pct >= 0 AND preventa_primeras_cajas_descuento_pct <= 40);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_campanas_absorcion_nonneg' AND conrelid = 'public.pool_campanas'::regclass) THEN
        ALTER TABLE public.pool_campanas ADD CONSTRAINT chk_pool_campanas_absorcion_nonneg
            CHECK (cajas_garantizadas_absorcion_lamda >= 0);
    END IF;

    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_campanas_estado' AND conrelid = 'public.pool_campanas'::regclass) THEN
        ALTER TABLE public.pool_campanas DROP CONSTRAINT chk_pool_campanas_estado;
    END IF;
    ALTER TABLE public.pool_campanas ADD CONSTRAINT chk_pool_campanas_estado CHECK (
        estado IN (
            'BORRADOR','EN_CARGA_PRODUCTOR','EN_COTIZACION_FLETE','EN_REVISION_LAMDA',
            'PUBLICADA','CUPO_ALCANZADO_ABIERTA','EN_DECISION_CORTE','CONFIRMADA_EN_COBRO',
            'CUPO_CONFIRMADO_INTEGRANDO_SENAS','DESPACHO_GARANTIZADO_AUTORIZADO',
            'PUBLICADA_PREVENTA','PAUSADA_POR_LAMDA','CERRADA_PREVENTA_EN_TRANSITO','EN_TRANSITO',
            'LISTA_PARA_DESPACHO','EN_TRANSITO_ORIGEN','EN_DEPOSITO_LAMDA','EN_REPARTO_LOCAL',
            'FINALIZADA_PENDIENTE_LIQUIDACION','CERRADA_LIQUIDADA','CANCELADA_SIN_CUPO','CANCELADA_ADMINISTRATIVA'
        )
    );
END $$;

CREATE INDEX IF NOT EXISTS idx_pool_campanas_visibilidad
    ON public.pool_campanas (visibilidad_campana, estado);

-- Trigger de inmutabilidad: conserva el blindaje de precios/especificaciones/cupo mínimo una vez congelado,
-- permitiendo únicamente ampliar cupo máximo hacia arriba y actualizar campos operativos de Ola 1
-- (visibilidad_campana, conformidad_lote_productor_*, cupo_confirmado_sena_at, ventana_sena_vence_at,
-- despacho_garantizado_autorizado_*, cajas_garantizadas_absorcion_lamda, pausada_por_lamda y recepción).
CREATE OR REPLACE FUNCTION public.fn_pool_campanas_inmutabilidad_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD.snapshot_congelado_at IS NOT NULL OR OLD.cajas_reservadas_activas > 0 THEN
        IF (
            NEW.titulo_comercial IS DISTINCT FROM OLD.titulo_comercial OR
            NEW.producto_nombre IS DISTINCT FROM OLD.producto_nombre OR
            NEW.calibre_categoria IS DISTINCT FROM OLD.calibre_categoria OR
            NEW.cosecha IS DISTINCT FROM OLD.cosecha OR
            NEW.origen_texto IS DISTINCT FROM OLD.origen_texto OR
            NEW.tipo_envase IS DISTINCT FROM OLD.tipo_envase OR
            NEW.peso_neto_caja_kg IS DISTINCT FROM OLD.peso_neto_caja_kg OR
            NEW.peso_bruto_caja_kg IS DISTINCT FROM OLD.peso_bruto_caja_kg OR
            NEW.dimensiones_caja_cm IS DISTINCT FROM OLD.dimensiones_caja_cm OR
            NEW.condiciones_estiba IS DISTINCT FROM OLD.condiciones_estiba OR
            NEW.cupo_minimo_cajas IS DISTINCT FROM OLD.cupo_minimo_cajas OR
            (NEW.cupo_maximo_cajas IS DISTINCT FROM OLD.cupo_maximo_cajas AND (
                COALESCE(OLD.permite_ampliacion_cupo, FALSE) = FALSE OR
                NEW.cupo_maximo_cajas IS NULL OR
                (OLD.cupo_maximo_cajas IS NOT NULL AND NEW.cupo_maximo_cajas < OLD.cupo_maximo_cajas)
            )) OR
            NEW.precio_productor_neto_caja IS DISTINCT FROM OLD.precio_productor_neto_caja OR
            NEW.precio_prod_anticipado_neto IS DISTINCT FROM OLD.precio_prod_anticipado_neto OR
            NEW.precio_prod_sena_neto IS DISTINCT FROM OLD.precio_prod_sena_neto OR
            NEW.precio_prod_arribo_neto IS DISTINCT FROM OLD.precio_prod_arribo_neto OR
            NEW.alicuota_iva_producto IS DISTINCT FROM OLD.alicuota_iva_producto OR
            NEW.pagador_flete IS DISTINCT FROM OLD.pagador_flete OR
            NEW.flete_prorrateado_por_caja IS DISTINCT FROM OLD.flete_prorrateado_por_caja OR
            NEW.comision_tipo IS DISTINCT FROM OLD.comision_tipo OR
            NEW.comision_valor IS DISTINCT FROM OLD.comision_valor OR
            NEW.comision_minima_por_caja IS DISTINCT FROM OLD.comision_minima_por_caja OR
            NEW.comision_neta_por_caja IS DISTINCT FROM OLD.comision_neta_por_caja OR
            NEW.comision_anticipado_neta_caja IS DISTINCT FROM OLD.comision_anticipado_neta_caja OR
            NEW.comision_sena_neta_caja IS DISTINCT FROM OLD.comision_sena_neta_caja OR
            NEW.comision_arribo_neta_caja IS DISTINCT FROM OLD.comision_arribo_neta_caja OR
            NEW.precio_plano_neto_caja IS DISTINCT FROM OLD.precio_plano_neto_caja OR
            NEW.precio_plano_final_caja IS DISTINCT FROM OLD.precio_plano_final_caja OR
            NEW.precio_anticipado_final_caja IS DISTINCT FROM OLD.precio_anticipado_final_caja OR
            NEW.precio_sena_final_caja IS DISTINCT FROM OLD.precio_sena_final_caja OR
            NEW.precio_arribo_final_caja IS DISTINCT FROM OLD.precio_arribo_final_caja OR
            NEW.modo_facturacion_pool IS DISTINCT FROM OLD.modo_facturacion_pool OR
            NEW.snapshot_sha256 IS DISTINCT FROM OLD.snapshot_sha256 OR
            NEW.snapshot_congelado_at IS DISTINCT FROM OLD.snapshot_congelado_at
        ) THEN
            RAISE EXCEPTION 'SNAPSHOT_CONGELADO: No se pueden modificar precios, especificaciones técnicas ni reducir cupos de una campaña con snapshot congelado (%).', OLD.codigo;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

-- 5. Pre-Auditoría LAMDA y Desglose Fiscal por Orden en pool_ordenes y pool_orden_pagos
ALTER TABLE public.pool_ordenes
    ADD COLUMN IF NOT EXISTS cajas_con_beneficio_preventa INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS descuento_preventa_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS descuento_volumen_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS ahorro_beneficios_total NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS modo_facturacion_aplicado TEXT NOT NULL DEFAULT 'MODO_A_FACTURA_UNICA_PRODUCTOR',
    ADD COLUMN IF NOT EXISTS monto_facturable_productor_neto NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS monto_facturable_productor_iva NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS monto_facturable_productor_final NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS monto_facturable_lamda_neto NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS monto_facturable_lamda_iva NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS monto_facturable_lamda_final NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS factura_lamda_logistica_nro TEXT;

ALTER TABLE public.pool_orden_pagos
    ADD COLUMN IF NOT EXISTS destinatario_cobro TEXT NOT NULL DEFAULT 'PRODUCTOR',
    ADD COLUMN IF NOT EXISTS preauditado_lamda BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS preauditado_lamda_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS preauditado_lamda_por TEXT,
    ADD COLUMN IF NOT EXISTS preauditado_lamda_nota TEXT;

DO $$
DECLARE
    r RECORD;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_orden_pagos_destinatario' AND conrelid = 'public.pool_orden_pagos'::regclass) THEN
        ALTER TABLE public.pool_orden_pagos ADD CONSTRAINT chk_pool_orden_pagos_destinatario
            CHECK (destinatario_cobro IN ('PRODUCTOR', 'LAMDA'));
    END IF;

    -- Dropear cualquier CHECK inline sobre la columna estado de pool_orden_pagos
    FOR r IN
        SELECT c.conname
        FROM pg_constraint c
        WHERE c.conrelid = 'public.pool_orden_pagos'::regclass
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) ILIKE '%estado%'
          AND pg_get_constraintdef(c.oid) ILIKE '%BLOQUEADO_ESPERANDO_GUIA%'
    LOOP
        EXECUTE format('ALTER TABLE public.pool_orden_pagos DROP CONSTRAINT %I', r.conname);
    END LOOP;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_orden_pagos_estado' AND conrelid = 'public.pool_orden_pagos'::regclass) THEN
        ALTER TABLE public.pool_orden_pagos ADD CONSTRAINT chk_pool_orden_pagos_estado CHECK (
            estado IN (
                'BLOQUEADO_ESPERANDO_CUPO','BLOQUEADO_ESPERANDO_GUIA','BLOQUEADO_ESPERANDO_ARRIBO',
                'EXIGIBLE','COMPROBANTE_SUBIDO','PREAUDITADO_LAMDA',
                'ACREDITADO','RECHAZADO','VENCIDO','CTA_CTE_AUTORIZADA'
            )
        );
    END IF;
END $$;

-- 6. Auditoría: ampliar entidades permitidas
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_pool_eventos_entidad'
          AND conrelid = 'public.pool_eventos_auditoria'::regclass
          AND pg_get_constraintdef(oid) LIKE '%COMPULSA_FLETE%'
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_eventos_entidad' AND conrelid = 'public.pool_eventos_auditoria'::regclass) THEN
            ALTER TABLE public.pool_eventos_auditoria DROP CONSTRAINT chk_pool_eventos_entidad;
        END IF;
        ALTER TABLE public.pool_eventos_auditoria ADD CONSTRAINT chk_pool_eventos_entidad CHECK (
            entidad_afectada IN (
                'CAMPANA','COTIZACION','ENVIO_TRONCAL','ORDEN','CAJA_QC','LIQUIDACION','TOKEN','COMUNICACION',
                'CONSULTA','REMANENTE','HITO_PAGO','PRODUCTOR_ACUERDO','CUPO_VIAJE',
                'TRAMO_FLETE','VIDRIERA_PRODUCTOR','PILOTO_ACCESO','COMPULSA_FLETE'
            )
        );
    END IF;
END $$;

-- 7. Reparación idempotente de IDENTITY en tablas pool_* (si un snapshot restaurado perdió la secuencia)
DO $$
DECLARE
    t RECORD;
    max_id BIGINT;
BEGIN
    FOR t IN
        SELECT table_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name LIKE 'pool_%'
          AND column_name = 'id'
          AND data_type IN ('bigint', 'integer')
          AND is_identity = 'NO'
          AND column_default IS NULL
          AND table_name <> 'pool_configuracion'
        ORDER BY table_name
    LOOP
        EXECUTE format('SELECT COALESCE(MAX(id), 0) FROM public.%I', t.table_name) INTO max_id;
        EXECUTE format(
            'ALTER TABLE public.%I ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (START WITH %s)',
            t.table_name,
            GREATEST(max_id + 1, 1)
        );
    END LOOP;
END $$;
