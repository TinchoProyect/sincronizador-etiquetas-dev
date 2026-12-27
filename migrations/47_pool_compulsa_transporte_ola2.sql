-- ============================================================================
-- MIGRACIÓN 47: Pool Mayorista B2B — Ola 2 Logística
-- Compulsa / Pool de Cotizaciones de Transporte Multi-Tramo +
-- Desacoplamiento Estructural para Futuro Stock Pulmón / Consignación en LAMDA
-- 100% idempotente. Evolutiva sobre migraciones 36..46.
-- ============================================================================

-- 1. Cabecera desacoplada de Compulsa de Transporte (campana_id NULLABLE)
CREATE TABLE IF NOT EXISTS public.pool_flete_compulsas (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    codigo TEXT NOT NULL,
    productor_id BIGINT NOT NULL REFERENCES public.pool_productores(id) ON DELETE CASCADE,
    campana_id BIGINT REFERENCES public.pool_campanas(id) ON DELETE SET NULL,
    proposito_traslado TEXT NOT NULL DEFAULT 'LOTE_POOL_VENTA',
    modo_contratacion_logistica TEXT NOT NULL DEFAULT 'CONTRATA_LAMDA_INTEGRAL',
    esquema_ruta TEXT NOT NULL DEFAULT 'DIRECTO_O_COMBINADO',
    titulo_compulsa TEXT NOT NULL,
    producto_descripcion TEXT NOT NULL,
    tipo_envase TEXT NOT NULL DEFAULT 'Caja 10 kg',
    cajas_estimadas INTEGER NOT NULL CHECK (cajas_estimadas > 0),
    peso_bruto_caja_kg NUMERIC(10,3) NOT NULL DEFAULT 10.6,
    kilos_totales_estimados NUMERIC(12,2) NOT NULL CHECK (kilos_totales_estimados > 0),
    pallets_estimados NUMERIC(6,2),
    volumen_m3_estimado NUMERIC(10,3),
    valor_declarado_mercaderia NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (valor_declarado_mercaderia >= 0),
    condiciones_estiba TEXT NOT NULL DEFAULT 'Carga seca alimentaria segregada de químicos',
    origen_provincia TEXT,
    origen_localidad TEXT,
    origen_direccion TEXT NOT NULL,
    modalidad_origen_preferida TEXT NOT NULL DEFAULT 'INDISTINTO',
    cabecera_intermedia_sugerida TEXT DEFAULT 'Villa Soldati / CABA',
    destino_direccion TEXT NOT NULL DEFAULT 'Depósito LAMDA La Plata, Buenos Aires',
    fecha_retiro_estimada DATE,
    fecha_limite_ofertas TIMESTAMPTZ,
    notas_operativas TEXT,
    estado TEXT NOT NULL DEFAULT 'ABIERTA',
    tipo_adjudicacion TEXT,
    cotizacion_tramo1_id BIGINT,
    cotizacion_tramo2_id BIGINT,
    flete_neto_adjudicado NUMERIC(14,2) NOT NULL DEFAULT 0,
    flete_seguro_neto_adjudicado NUMERIC(14,2) NOT NULL DEFAULT 0,
    flete_iva_adjudicado NUMERIC(14,2) NOT NULL DEFAULT 0,
    flete_total_adjudicado NUMERIC(14,2) NOT NULL DEFAULT 0,
    creada_por_actor TEXT NOT NULL DEFAULT 'LAMDA_ADMIN',
    adjudicada_por_actor TEXT,
    adjudicada_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_flete_compulsas_codigo
    ON public.pool_flete_compulsas (codigo);
CREATE INDEX IF NOT EXISTS idx_pool_flete_compulsas_campana
    ON public.pool_flete_compulsas (campana_id)
    WHERE campana_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pool_flete_compulsas_productor
    ON public.pool_flete_compulsas (productor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pool_flete_compulsas_abiertas
    ON public.pool_flete_compulsas (estado, created_at DESC)
    WHERE estado IN ('BORRADOR', 'ABIERTA');

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_compulsa_proposito' AND conrelid = 'public.pool_flete_compulsas'::regclass) THEN
        ALTER TABLE public.pool_flete_compulsas ADD CONSTRAINT chk_pool_compulsa_proposito
            CHECK (proposito_traslado IN ('LOTE_POOL_VENTA', 'ENVIO_GUARDA_CONSIGNACION', 'REPOSICION_PULMON_LAMDA'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_compulsa_modo' AND conrelid = 'public.pool_flete_compulsas'::regclass) THEN
        ALTER TABLE public.pool_flete_compulsas ADD CONSTRAINT chk_pool_compulsa_modo
            CHECK (modo_contratacion_logistica IN ('ASUME_PRODUCTOR_PUESTO_LAMDA', 'CONTRATA_PRODUCTOR_CON_COMPULSA', 'CONTRATA_LAMDA_INTEGRAL', 'MIXTO_POR_TRAMOS'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_compulsa_esquema' AND conrelid = 'public.pool_flete_compulsas'::regclass) THEN
        ALTER TABLE public.pool_flete_compulsas ADD CONSTRAINT chk_pool_compulsa_esquema
            CHECK (esquema_ruta IN ('SOLO_DIRECTO', 'MULTI_TRAMO_CABECERA', 'DIRECTO_O_COMBINADO'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_compulsa_mod_origen_pref' AND conrelid = 'public.pool_flete_compulsas'::regclass) THEN
        ALTER TABLE public.pool_flete_compulsas ADD CONSTRAINT chk_pool_compulsa_mod_origen_pref
            CHECK (modalidad_origen_preferida IN ('RETIRO_EN_PLANTA', 'ENTREGA_EN_RECEPTORIA_ORIGEN', 'INDISTINTO'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_compulsa_estado' AND conrelid = 'public.pool_flete_compulsas'::regclass) THEN
        ALTER TABLE public.pool_flete_compulsas ADD CONSTRAINT chk_pool_compulsa_estado
            CHECK (estado IN ('BORRADOR', 'ABIERTA', 'ADJUDICADA', 'CERRADA', 'CANCELADA'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_compulsa_tipo_adj' AND conrelid = 'public.pool_flete_compulsas'::regclass) THEN
        ALTER TABLE public.pool_flete_compulsas ADD CONSTRAINT chk_pool_compulsa_tipo_adj
            CHECK (tipo_adjudicacion IS NULL OR tipo_adjudicacion IN ('DIRECTA_1_TRAMO', 'COMBINADA_2_TRAMOS', 'ASUMIDA_POR_PRODUCTOR', 'FLOTA_PROPIA_LAMDA'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_compulsa_actor_crea' AND conrelid = 'public.pool_flete_compulsas'::regclass) THEN
        ALTER TABLE public.pool_flete_compulsas ADD CONSTRAINT chk_pool_compulsa_actor_crea
            CHECK (creada_por_actor IN ('LAMDA_ADMIN', 'PRODUCTOR'));
    END IF;
END $$;

-- 2. Enriquecer public.pool_transportistas (Capacidades operativas y base de confiabilidad)
ALTER TABLE public.pool_transportistas
    ADD COLUMN IF NOT EXISTS opera_retiro_planta_origen BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS opera_cabecera_intermedia BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS direccion_cabecera_intermedia TEXT,
    ADD COLUMN IF NOT EXISTS llega_puerta_la_plata BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS frecuencia_habitual_texto TEXT,
    ADD COLUMN IF NOT EXISTS calificacion_base_operativa NUMERIC(3,2) NOT NULL DEFAULT 4.50,
    ADD COLUMN IF NOT EXISTS notas_confiabilidad TEXT;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_transp_calif_base' AND conrelid = 'public.pool_transportistas'::regclass) THEN
        ALTER TABLE public.pool_transportistas ADD CONSTRAINT chk_pool_transp_calif_base
            CHECK (calificacion_base_operativa >= 1 AND calificacion_base_operativa <= 5);
    END IF;
END $$;

-- 3. Desacoplar y enriquecer public.pool_flete_cotizaciones
ALTER TABLE public.pool_flete_cotizaciones
    ALTER COLUMN campana_id DROP NOT NULL;

ALTER TABLE public.pool_flete_cotizaciones
    ADD COLUMN IF NOT EXISTS compulsa_id BIGINT REFERENCES public.pool_flete_compulsas(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS tramo_cotizado TEXT NOT NULL DEFAULT 'RUTA_COMPLETA',
    ADD COLUMN IF NOT EXISTS modalidad_origen TEXT NOT NULL DEFAULT 'RETIRO_EN_PLANTA',
    ADD COLUMN IF NOT EXISTS receptoria_origen_direccion TEXT,
    ADD COLUMN IF NOT EXISTS modalidad_destino TEXT NOT NULL DEFAULT 'PUERTA_DEPOSITO_LAMDA_LP',
    ADD COLUMN IF NOT EXISTS cabecera_intermedia_texto TEXT,
    ADD COLUMN IF NOT EXISTS tarifa_base_neta NUMERIC(14,2),
    ADD COLUMN IF NOT EXISTS seguro_modo TEXT NOT NULL DEFAULT 'INCLUIDO_EN_TARIFA',
    ADD COLUMN IF NOT EXISTS seguro_porcentaje NUMERIC(6,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS seguro_monto_neto NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS contratante_pagador TEXT NOT NULL DEFAULT 'PRODUCTOR',
    ADD COLUMN IF NOT EXISTS factura_a_nombre_de TEXT NOT NULL DEFAULT 'PRODUCTOR',
    ADD COLUMN IF NOT EXISTS frecuencia_salidas_texto TEXT,
    ADD COLUMN IF NOT EXISTS solicitada_por_actor TEXT NOT NULL DEFAULT 'LAMDA_ADMIN';

CREATE INDEX IF NOT EXISTS idx_pool_flete_cot_compulsa
    ON public.pool_flete_cotizaciones (compulsa_id, estado)
    WHERE compulsa_id IS NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_flete_cot_tramo' AND conrelid = 'public.pool_flete_cotizaciones'::regclass) THEN
        ALTER TABLE public.pool_flete_cotizaciones ADD CONSTRAINT chk_pool_flete_cot_tramo
            CHECK (tramo_cotizado IN ('RUTA_COMPLETA', 'TRAMO_1_ORIGEN_CABECERA', 'TRAMO_2_CABECERA_DESTINO'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_flete_cot_mod_origen' AND conrelid = 'public.pool_flete_cotizaciones'::regclass) THEN
        ALTER TABLE public.pool_flete_cotizaciones ADD CONSTRAINT chk_pool_flete_cot_mod_origen
            CHECK (modalidad_origen IN ('RETIRO_EN_PLANTA', 'ENTREGA_EN_RECEPTORIA_ORIGEN'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_flete_cot_mod_destino' AND conrelid = 'public.pool_flete_cotizaciones'::regclass) THEN
        ALTER TABLE public.pool_flete_cotizaciones ADD CONSTRAINT chk_pool_flete_cot_mod_destino
            CHECK (modalidad_destino IN ('PUERTA_DEPOSITO_LAMDA_LP', 'DESCARGA_CABECERA_INTERMEDIA'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_flete_cot_seguro_modo' AND conrelid = 'public.pool_flete_cotizaciones'::regclass) THEN
        ALTER TABLE public.pool_flete_cotizaciones ADD CONSTRAINT chk_pool_flete_cot_seguro_modo
            CHECK (seguro_modo IN ('INCLUIDO_EN_TARIFA', 'ADICIONAL_VALOR_DECLARADO', 'SIN_SEGURO'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_flete_cot_contratante' AND conrelid = 'public.pool_flete_cotizaciones'::regclass) THEN
        ALTER TABLE public.pool_flete_cotizaciones ADD CONSTRAINT chk_pool_flete_cot_contratante
            CHECK (contratante_pagador IN ('PRODUCTOR', 'LAMDA_CON_RECUPERO', 'LAMDA_SERVICIO_PROPIO'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_flete_cot_factura_a' AND conrelid = 'public.pool_flete_cotizaciones'::regclass) THEN
        ALTER TABLE public.pool_flete_cotizaciones ADD CONSTRAINT chk_pool_flete_cot_factura_a
            CHECK (factura_a_nombre_de IN ('PRODUCTOR', 'LAMDA', 'SIN_FACTURA_FLOTA_PROPIA'));
    END IF;

    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_flete_cot_origen' AND conrelid = 'public.pool_flete_cotizaciones'::regclass) THEN
        ALTER TABLE public.pool_flete_cotizaciones DROP CONSTRAINT chk_pool_flete_cot_origen;
    END IF;
    ALTER TABLE public.pool_flete_cotizaciones ADD CONSTRAINT chk_pool_flete_cot_origen
        CHECK (origen_carga IN ('LINK_TRANSPORTE', 'MANUAL_ASISTIDA_LAMDA', 'MANUAL_PRODUCTOR', 'FLOTA_PROPIA_LAMDA'));

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_pool_compulsa_cot_t1' AND conrelid = 'public.pool_flete_compulsas'::regclass) THEN
        ALTER TABLE public.pool_flete_compulsas
            ADD CONSTRAINT fk_pool_compulsa_cot_t1
            FOREIGN KEY (cotizacion_tramo1_id) REFERENCES public.pool_flete_cotizaciones(id) ON DELETE SET NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_pool_compulsa_cot_t2' AND conrelid = 'public.pool_flete_compulsas'::regclass) THEN
        ALTER TABLE public.pool_flete_compulsas
            ADD CONSTRAINT fk_pool_compulsa_cot_t2
            FOREIGN KEY (cotizacion_tramo2_id) REFERENCES public.pool_flete_cotizaciones(id) ON DELETE SET NULL;
    END IF;
END $$;

-- 4. Trazabilidad en public.pool_flete_tramos
ALTER TABLE public.pool_flete_tramos
    ADD COLUMN IF NOT EXISTS compulsa_id BIGINT REFERENCES public.pool_flete_compulsas(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS cotizacion_id BIGINT REFERENCES public.pool_flete_cotizaciones(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS modalidad_origen TEXT DEFAULT 'RETIRO_EN_PLANTA',
    ADD COLUMN IF NOT EXISTS modalidad_destino TEXT DEFAULT 'PUERTA_DEPOSITO_LAMDA_LP';

-- 5. Visión futura (Stock Pulmón / Consignación en LAMDA La Plata)
ALTER TABLE public.pool_campanas
    ADD COLUMN IF NOT EXISTS modalidad_abastecimiento_lote TEXT NOT NULL DEFAULT 'DESPACHO_DESDE_ORIGEN',
    ADD COLUMN IF NOT EXISTS modo_contratacion_logistica TEXT NOT NULL DEFAULT 'CONTRATA_LAMDA_INTEGRAL',
    ADD COLUMN IF NOT EXISTS compulsa_flete_activa_id BIGINT REFERENCES public.pool_flete_compulsas(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS valor_declarado_lote NUMERIC(14,2);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_campanas_abastecimiento' AND conrelid = 'public.pool_campanas'::regclass) THEN
        ALTER TABLE public.pool_campanas ADD CONSTRAINT chk_pool_campanas_abastecimiento
            CHECK (modalidad_abastecimiento_lote IN ('DESPACHO_DESDE_ORIGEN', 'STOCK_PULMON_EN_LAMDA', 'MIXTO_PULMON_Y_REPOSICION'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_campanas_modo_log' AND conrelid = 'public.pool_campanas'::regclass) THEN
        ALTER TABLE public.pool_campanas ADD CONSTRAINT chk_pool_campanas_modo_log
            CHECK (modo_contratacion_logistica IN ('ASUME_PRODUCTOR_PUESTO_LAMDA', 'CONTRATA_PRODUCTOR_CON_COMPULSA', 'CONTRATA_LAMDA_INTEGRAL', 'MIXTO_POR_TRAMOS'));
    END IF;
END $$;

-- Desacoplar pool_envios_troncales manteniendo INTACTO uq_pool_envios_campana (NULL != NULL en PostgreSQL)
ALTER TABLE public.pool_envios_troncales
    ALTER COLUMN campana_id DROP NOT NULL,
    ALTER COLUMN cotizacion_aprobada_id DROP NOT NULL;

ALTER TABLE public.pool_envios_troncales
    ADD COLUMN IF NOT EXISTS compulsa_id BIGINT REFERENCES public.pool_flete_compulsas(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS productor_id BIGINT REFERENCES public.pool_productores(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS proposito_traslado TEXT NOT NULL DEFAULT 'LOTE_POOL_VENTA';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_envios_proposito' AND conrelid = 'public.pool_envios_troncales'::regclass) THEN
        ALTER TABLE public.pool_envios_troncales ADD CONSTRAINT chk_pool_envios_proposito
            CHECK (proposito_traslado IN ('LOTE_POOL_VENTA', 'ENVIO_GUARDA_CONSIGNACION', 'REPOSICION_PULMON_LAMDA'));
    END IF;
END $$;

-- Desacoplar pool_tokens_acceso y pool_eventos_auditoria para compulsas independientes (campana_id NULLABLE)
ALTER TABLE public.pool_tokens_acceso
    ALTER COLUMN campana_id DROP NOT NULL;
ALTER TABLE public.pool_tokens_acceso
    ADD COLUMN IF NOT EXISTS compulsa_id BIGINT REFERENCES public.pool_flete_compulsas(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_pool_tokens_compulsa
    ON public.pool_tokens_acceso (compulsa_id)
    WHERE compulsa_id IS NOT NULL;

ALTER TABLE public.pool_eventos_auditoria
    ALTER COLUMN campana_id DROP NOT NULL;
ALTER TABLE public.pool_eventos_auditoria
    ADD COLUMN IF NOT EXISTS compulsa_id BIGINT REFERENCES public.pool_flete_compulsas(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_pool_eventos_compulsa
    ON public.pool_eventos_auditoria (compulsa_id, created_at DESC)
    WHERE compulsa_id IS NOT NULL;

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

-- 6. Reparación idempotente de IDENTITY en tablas pool_*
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
