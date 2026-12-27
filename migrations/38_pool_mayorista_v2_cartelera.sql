-- ============================================================================
-- MIGRACIÓN 38: Pool Mayorista B2B V2 (Cartelera de Salidas Confirmadas)
-- Evolutivo e idempotente sobre migraciones 36 y 37.
-- ============================================================================

-- 1. Acuerdo Marco y Nivel de Confianza de Cobro en Productores
ALTER TABLE public.pool_productores
    ADD COLUMN IF NOT EXISTS proveedor_supabase_id UUID,
    ADD COLUMN IF NOT EXISTS acuerdo_marco_vigente BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS nivel_confianza_cobro TEXT NOT NULL DEFAULT 'NIVEL_1_CONTRA_GUIA',
    ADD COLUMN IF NOT EXISTS puede_publicar_autonomo BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS comision_default_porcentaje NUMERIC(6,2) NOT NULL DEFAULT 8.00,
    ADD COLUMN IF NOT EXISTS comision_minima_por_caja NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS cupo_max_cajas_por_viaje INTEGER DEFAULT 500,
    ADD COLUMN IF NOT EXISTS dias_recepcion_permitidos JSONB NOT NULL DEFAULT '["LUN","MAR","MIE","JUE","VIE"]'::jsonb,
    ADD COLUMN IF NOT EXISTS bloqueo_publicacion_hasta TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS motivo_suspension_acuerdo TEXT,
    ADD COLUMN IF NOT EXISTS porcentaje_sena_default NUMERIC(5,2) NOT NULL DEFAULT 30.00,
    ADD COLUMN IF NOT EXISTS plazo_horas_pago_default INTEGER NOT NULL DEFAULT 48,
    ADD COLUMN IF NOT EXISTS plazo_horas_saldo_default INTEGER NOT NULL DEFAULT 48,
    ADD COLUMN IF NOT EXISTS plazo_horas_arribo_default INTEGER NOT NULL DEFAULT 72;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_prod_nivel_cobro' AND conrelid = 'public.pool_productores'::regclass) THEN
        ALTER TABLE public.pool_productores ADD CONSTRAINT chk_pool_prod_nivel_cobro
            CHECK (nivel_confianza_cobro IN ('NIVEL_1_CONTRA_GUIA', 'NIVEL_2_INMEDIATO'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_prod_comision_nonneg' AND conrelid = 'public.pool_productores'::regclass) THEN
        ALTER TABLE public.pool_productores ADD CONSTRAINT chk_pool_prod_comision_nonneg
            CHECK (comision_default_porcentaje >= 0 AND comision_minima_por_caja >= 0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_prod_sena_pct' AND conrelid = 'public.pool_productores'::regclass) THEN
        ALTER TABLE public.pool_productores ADD CONSTRAINT chk_pool_prod_sena_pct
            CHECK (porcentaje_sena_default > 0 AND porcentaje_sena_default < 100);
    END IF;
END $$;

-- 2. Cartelera de Salidas Confirmadas, 3 Escalones, Plazos, Kill-Switch y Sobrante en pool_campanas
ALTER TABLE public.pool_campanas
    ADD COLUMN IF NOT EXISTS fecha_salida_comprometida TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS fecha_llegada_estimada TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS fecha_limite_pago_anticipado TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS porcentaje_sena NUMERIC(5,2) NOT NULL DEFAULT 30.00,
    ADD COLUMN IF NOT EXISTS plazo_horas_subir_comprobante INTEGER NOT NULL DEFAULT 48,
    ADD COLUMN IF NOT EXISTS plazo_horas_pagar_saldo_arribo INTEGER NOT NULL DEFAULT 48,
    ADD COLUMN IF NOT EXISTS plazo_horas_pago_al_arribo INTEGER NOT NULL DEFAULT 72,
    ADD COLUMN IF NOT EXISTS permite_ampliacion_cupo BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS nivel_confianza_cobro TEXT NOT NULL DEFAULT 'NIVEL_1_CONTRA_GUIA',
    ADD COLUMN IF NOT EXISTS pausada_por_lamda BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS motivo_pausa_lamda TEXT,
    ADD COLUMN IF NOT EXISTS pausada_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS pausada_por_usuario_id INTEGER,
    ADD COLUMN IF NOT EXISTS estado_anterior_pausa TEXT,
    ADD COLUMN IF NOT EXISTS precio_prod_anticipado_neto NUMERIC(14,2),
    ADD COLUMN IF NOT EXISTS precio_prod_sena_neto NUMERIC(14,2),
    ADD COLUMN IF NOT EXISTS precio_prod_arribo_neto NUMERIC(14,2),
    ADD COLUMN IF NOT EXISTS precio_anticipado_neto_caja NUMERIC(14,2),
    ADD COLUMN IF NOT EXISTS precio_anticipado_final_caja NUMERIC(14,2),
    ADD COLUMN IF NOT EXISTS precio_anticipado_final_kg NUMERIC(14,2),
    ADD COLUMN IF NOT EXISTS precio_sena_neto_caja NUMERIC(14,2),
    ADD COLUMN IF NOT EXISTS precio_sena_final_caja NUMERIC(14,2),
    ADD COLUMN IF NOT EXISTS precio_sena_final_kg NUMERIC(14,2),
    ADD COLUMN IF NOT EXISTS precio_arribo_neto_caja NUMERIC(14,2),
    ADD COLUMN IF NOT EXISTS precio_arribo_final_caja NUMERIC(14,2),
    ADD COLUMN IF NOT EXISTS precio_arribo_final_kg NUMERIC(14,2),
    ADD COLUMN IF NOT EXISTS comision_minima_por_caja NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS comision_anticipado_neta_caja NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS comision_sena_neta_caja NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS comision_arribo_neta_caja NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS video_principal_archivo_id BIGINT,
    ADD COLUMN IF NOT EXISTS cajas_enviadas_origen INTEGER,
    ADD COLUMN IF NOT EXISTS cajas_recibidas_lamda INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS cajas_sobrantes_detectadas INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS remanente_derivado_compras BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS remanente_derivado_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS alerta_atraso_despacho BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_campanas_estado' AND conrelid = 'public.pool_campanas'::regclass) THEN
        ALTER TABLE public.pool_campanas DROP CONSTRAINT chk_pool_campanas_estado;
    END IF;
    ALTER TABLE public.pool_campanas ADD CONSTRAINT chk_pool_campanas_estado CHECK (
        estado IN (
            'BORRADOR','EN_CARGA_PRODUCTOR','EN_COTIZACION_FLETE','EN_REVISION_LAMDA',
            'PUBLICADA','CUPO_ALCANZADO_ABIERTA','EN_DECISION_CORTE','CONFIRMADA_EN_COBRO',
            'PUBLICADA_PREVENTA','PAUSADA_POR_LAMDA','CERRADA_PREVENTA_EN_TRANSITO','EN_TRANSITO',
            'LISTA_PARA_DESPACHO','EN_TRANSITO_ORIGEN','EN_DEPOSITO_LAMDA','EN_REPARTO_LOCAL',
            'FINALIZADA_PENDIENTE_LIQUIDACION','CERRADA_LIQUIDADA','CANCELADA_SIN_CUPO','CANCELADA_ADMINISTRATIVA'
        )
    );

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_campanas_nivel_cobro' AND conrelid = 'public.pool_campanas'::regclass) THEN
        ALTER TABLE public.pool_campanas ADD CONSTRAINT chk_pool_campanas_nivel_cobro
            CHECK (nivel_confianza_cobro IN ('NIVEL_1_CONTRA_GUIA', 'NIVEL_2_INMEDIATO'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_pool_campanas_cartelera_v2
    ON public.pool_campanas (fecha_llegada_estimada ASC NULLS LAST)
    WHERE estado IN ('PUBLICADA_PREVENTA', 'PUBLICADA', 'CUPO_ALCANZADO_ABIERTA', 'EN_TRANSITO', 'EN_TRANSITO_ORIGEN', 'CERRADA_PREVENTA_EN_TRANSITO', 'EN_DEPOSITO_LAMDA');

-- Trigger actualizado: protege especificaciones/precios base una vez congelados,
-- pero permite ampliar cupo_maximo_cajas hacia arriba (2do pallet), pausar/reanudar Kill-Switch,
-- cerrar pago anticipado al despachar y actualizar conteos de recepción/sobrante.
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
            NEW.snapshot_sha256 IS DISTINCT FROM OLD.snapshot_sha256 OR
            NEW.snapshot_congelado_at IS DISTINCT FROM OLD.snapshot_congelado_at
        ) THEN
            RAISE EXCEPTION 'SNAPSHOT_CONGELADO: No se pueden modificar precios, especificaciones técnicas ni reducir cupos de una campaña con snapshot congelado (%).', OLD.codigo;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

-- 3. Ampliación de Cupos / Pallets adicionales sobre el mismo viaje
CREATE TABLE IF NOT EXISTS public.pool_campana_cupos (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    campana_id BIGINT NOT NULL REFERENCES public.pool_campanas(id) ON DELETE CASCADE,
    numero_tramo INTEGER NOT NULL,
    cantidad_cajas INTEGER NOT NULL CHECK (cantidad_cajas > 0),
    descripcion_tramo TEXT,
    fecha_incorporacion TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    agregado_por_actor TEXT NOT NULL DEFAULT 'PRODUCTOR',
    cotizacion_flete_id BIGINT REFERENCES public.pool_flete_cotizaciones(id) ON DELETE SET NULL,
    diferencia_flete_acordada NUMERIC(14,2) NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_campana_cupos_tramo
    ON public.pool_campana_cupos (campana_id, numero_tramo);

-- 4. Órdenes V2 (3 Modalidades, Habilitación Nivel 1/2, 1 orden por cliente por viaje)
ALTER TABLE public.pool_ordenes
    ADD COLUMN IF NOT EXISTS modalidad_pago TEXT NOT NULL DEFAULT 'PAGO_ANTICIPADO_TOTAL',
    ADD COLUMN IF NOT EXISTS porcentaje_sena_aplicado NUMERIC(5,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS monto_sena_final NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS monto_saldo_final NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS escalon_precio_nombre TEXT NOT NULL DEFAULT 'ANTICIPADO_TOTAL',
    ADD COLUMN IF NOT EXISTS comision_neta_lamda_caja NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS vencimiento_pago_actual_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS habilitada_para_pagar BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS habilitada_para_pagar_at TIMESTAMPTZ;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_ordenes_estado' AND conrelid = 'public.pool_ordenes'::regclass) THEN
        ALTER TABLE public.pool_ordenes DROP CONSTRAINT chk_pool_ordenes_estado;
    END IF;
    ALTER TABLE public.pool_ordenes ADD CONSTRAINT chk_pool_ordenes_estado CHECK (
        estado IN (
            'RESERVADA','PENDIENTE_PAGO','COMPROBANTE_EN_REVISION','PAGO_LIBERADO',
            'ESPERANDO_CARGA_TRANSPORTE','ESPERANDO_HABILITACION_PAGO','PENDIENTE_SENA',
            'SENA_ACREDITADA_PENDIENTE_SALDO','PENDIENTE_PAGO_AL_ARRIBO','PAGO_TOTAL_ACREDITADO',
            'EN_TRANSITO_HACIA_LP','EN_DEPOSITO_LAMDA','EN_REPARTO_LOCAL','ENTREGADA_PARCIAL','ENTREGADA',
            'RETENIDA_CUARENTENA','CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO'
        )
    );

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_ordenes_modalidad_v2' AND conrelid = 'public.pool_ordenes'::regclass) THEN
        ALTER TABLE public.pool_ordenes ADD CONSTRAINT chk_pool_ordenes_modalidad_v2
            CHECK (modalidad_pago IN ('PAGO_ANTICIPADO_TOTAL', 'RESERVA_CON_SENA', 'RESERVA_PAGO_AL_ARRIBO'));
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_ordenes_unica_bunker_campana
    ON public.pool_ordenes (campana_id, bunker_cliente_id)
    WHERE bunker_cliente_id IS NOT NULL AND estado NOT IN ('CANCELADA_POR_CLIENTE', 'CANCELADA_POOL_NO_COMPLETADO', 'CANCELADA_FALTA_DE_PAGO');

CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_ordenes_unica_prospecto_campana
    ON public.pool_ordenes (campana_id, prospecto_id)
    WHERE prospecto_id IS NOT NULL AND estado NOT IN ('CANCELADA_POR_CLIENTE', 'CANCELADA_POOL_NO_COMPLETADO', 'CANCELADA_FALTA_DE_PAGO');

-- 5. Hitos de Pago por Orden (100% Anticipado, Seña + Saldo, Pago al Arribo)
CREATE TABLE IF NOT EXISTS public.pool_orden_pagos (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    orden_id BIGINT NOT NULL REFERENCES public.pool_ordenes(id) ON DELETE CASCADE,
    campana_id BIGINT NOT NULL REFERENCES public.pool_campanas(id) ON DELETE CASCADE,
    tipo_hito TEXT NOT NULL CHECK (tipo_hito IN ('ANTICIPADO_100', 'SENA', 'SALDO_ARRIBO', 'PAGO_ARRIBO_100')),
    numero_hito INTEGER NOT NULL DEFAULT 1,
    monto_final NUMERIC(14,2) NOT NULL CHECK (monto_final >= 0),
    estado TEXT NOT NULL DEFAULT 'BLOQUEADO_ESPERANDO_GUIA' CHECK (
        estado IN (
            'BLOQUEADO_ESPERANDO_GUIA','BLOQUEADO_ESPERANDO_ARRIBO','EXIGIBLE',
            'COMPROBANTE_SUBIDO','ACREDITADO','RECHAZADO','VENCIDO','CTA_CTE_AUTORIZADA'
        )
    ),
    exigible_desde TIMESTAMPTZ,
    vence_at TIMESTAMPTZ,
    comprobante_archivo_id BIGINT REFERENCES public.pool_archivos(id) ON DELETE SET NULL,
    comprobante_referencia TEXT,
    subido_at TIMESTAMPTZ,
    validado_por_actor TEXT,
    validado_at TIMESTAMPTZ,
    motivo_rechazo TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_orden_pagos_hito
    ON public.pool_orden_pagos (orden_id, tipo_hito);
CREATE INDEX IF NOT EXISTS idx_pool_orden_pagos_campana_estado
    ON public.pool_orden_pagos (campana_id, estado);

-- 6. Muro Público Ordenado de Consultas y Respuestas Multimedia
CREATE TABLE IF NOT EXISTS public.pool_consultas (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    campana_id BIGINT NOT NULL REFERENCES public.pool_campanas(id) ON DELETE CASCADE,
    autor_tipo TEXT NOT NULL CHECK (autor_tipo IN ('CLIENTE_B2B', 'PROSPECTO', 'LAMDA_ADMIN', 'PRODUCTOR')),
    bunker_cliente_id INTEGER REFERENCES public.bunker_clientes(id) ON DELETE SET NULL,
    prospecto_id INTEGER REFERENCES public.bunker_prospectos(id) ON DELETE SET NULL,
    autor_publico_alias TEXT NOT NULL,
    pregunta_texto TEXT NOT NULL,
    fijada BOOLEAN NOT NULL DEFAULT FALSE,
    visible_publico BOOLEAN NOT NULL DEFAULT TRUE,
    moderada_por_usuario_id INTEGER,
    motivo_moderacion TEXT,
    respondida_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pool_consultas_campana
    ON public.pool_consultas (campana_id, fijada DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS public.pool_consulta_respuestas (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    consulta_id BIGINT NOT NULL REFERENCES public.pool_consultas(id) ON DELETE CASCADE,
    campana_id BIGINT NOT NULL REFERENCES public.pool_campanas(id) ON DELETE CASCADE,
    autor_tipo TEXT NOT NULL CHECK (autor_tipo IN ('PRODUCTOR', 'LAMDA_ADMIN')),
    autor_label TEXT NOT NULL,
    texto_respuesta TEXT,
    media_archivos_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    visible_publico BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pool_consulta_respuestas_consulta
    ON public.pool_consulta_respuestas (consulta_id, created_at ASC);

-- 7. Derivaciones Idempotentes de Remanente hacia sistema-gestion-proveedores-2
CREATE TABLE IF NOT EXISTS public.pool_remanente_derivaciones (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    campana_id BIGINT NOT NULL REFERENCES public.pool_campanas(id) ON DELETE CASCADE,
    codigo_derivacion TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    cajas_sobrantes INTEGER NOT NULL CHECK (cajas_sobrantes > 0),
    kilos_sobrantes NUMERIC(10,3) NOT NULL CHECK (kilos_sobrantes > 0),
    costo_unitario_acordado_neto NUMERIC(14,2) NOT NULL DEFAULT 0,
    modalidad_pago_acordada TEXT NOT NULL DEFAULT 'CONSIGNACION_A_ROTACION',
    proveedor_supabase_id UUID,
    supabase_pedido_id BIGINT,
    supabase_recepcion_id BIGINT,
    estado_puente TEXT NOT NULL DEFAULT 'SIMULADO_LAB'
        CHECK (estado_puente IN ('PENDIENTE', 'ENVIADO_SUPABASE', 'SIMULADO_LAB', 'ERROR')),
    payload_enviado JSONB NOT NULL DEFAULT '{}'::jsonb,
    respuesta_supabase JSONB NOT NULL DEFAULT '{}'::jsonb,
    error_ultimo TEXT,
    derivado_por_usuario_id INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_remanente_codigo
    ON public.pool_remanente_derivaciones (codigo_derivacion);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_remanente_idempotency
    ON public.pool_remanente_derivaciones (idempotency_key);
CREATE INDEX IF NOT EXISTS idx_pool_remanente_campana
    ON public.pool_remanente_derivaciones (campana_id);

-- 8. Cajas / Rótulos: soporte para cajas sobrantes derivadas a stock tradicional LAMDA (orden_id NULL)
ALTER TABLE public.pool_cajas_rotulos
    ALTER COLUMN orden_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS tipo_caja TEXT NOT NULL DEFAULT 'ORDEN_POOL';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_cajas_tipo' AND conrelid = 'public.pool_cajas_rotulos'::regclass) THEN
        ALTER TABLE public.pool_cajas_rotulos ADD CONSTRAINT chk_pool_cajas_tipo
            CHECK (tipo_caja IN ('ORDEN_POOL', 'SOBRANTE_COMPRAS_LAMDA'));
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_cajas_rotulos_sobrante_num
    ON public.pool_cajas_rotulos (campana_id, numero_caja_en_orden)
    WHERE orden_id IS NULL;

-- 9. Tokens de Acceso: soporte de Portal Único Multi-Viaje para el Productor (PRODUCTOR_PORTAL)
ALTER TABLE public.pool_tokens_acceso
    ADD COLUMN IF NOT EXISTS productor_id BIGINT REFERENCES public.pool_productores(id) ON DELETE CASCADE;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_tokens_rol' AND conrelid = 'public.pool_tokens_acceso'::regclass) THEN
        ALTER TABLE public.pool_tokens_acceso DROP CONSTRAINT chk_pool_tokens_rol;
    END IF;
    ALTER TABLE public.pool_tokens_acceso ADD CONSTRAINT chk_pool_tokens_rol CHECK (
        rol IN ('PRODUCTOR_CAMPANA', 'PRODUCTOR_PORTAL', 'TRANSPORTE_COTIZACION', 'PROSPECTO_INVITACION', 'TRACKING_ORDEN')
    );
END $$;

CREATE INDEX IF NOT EXISTS idx_pool_tokens_acceso_productor
    ON public.pool_tokens_acceso (productor_id) WHERE productor_id IS NOT NULL;

-- 10. Multimedia en Archivos y Eventos Auditoría V2 + Liquidación V2
ALTER TABLE public.pool_archivos
    ADD COLUMN IF NOT EXISTS duracion_segundos INTEGER;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_pool_archivos_categoria'
          AND conrelid = 'public.pool_archivos'::regclass
          AND pg_get_constraintdef(oid) LIKE '%FLETE_GUIA_CARGA%'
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
                'CONSULTA_MEDIA_FOTO','CONSULTA_MEDIA_VIDEO','CONSULTA_MEDIA_AUDIO','FLETE_GUIA_CARGA'
            )
        );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_pool_eventos_entidad'
          AND conrelid = 'public.pool_eventos_auditoria'::regclass
          AND pg_get_constraintdef(oid) LIKE '%CUPO_VIAJE%'
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_eventos_entidad' AND conrelid = 'public.pool_eventos_auditoria'::regclass) THEN
            ALTER TABLE public.pool_eventos_auditoria DROP CONSTRAINT chk_pool_eventos_entidad;
        END IF;
        ALTER TABLE public.pool_eventos_auditoria ADD CONSTRAINT chk_pool_eventos_entidad CHECK (
            entidad_afectada IN (
                'CAMPANA','COTIZACION','ENVIO_TRONCAL','ORDEN','CAJA_QC','LIQUIDACION','TOKEN','COMUNICACION',
                'CONSULTA','REMANENTE','HITO_PAGO','PRODUCTOR_ACUERDO','CUPO_VIAJE'
            )
        );
    END IF;
END $$;

ALTER TABLE public.pool_liquidaciones
    ADD COLUMN IF NOT EXISTS cajas_sobrantes_sin_comision INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS comision_anticipado_total NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS comision_sena_total NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS comision_arribo_total NUMERIC(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS detalle_escalones_json JSONB NOT NULL DEFAULT '{}'::jsonb;
