-- ============================================================================
-- MIGRACIÓN 36: Módulo "Pool Mayorista B2B" (Multi-Actor)
-- Base de datos única fuente de verdad en PostgreSQL LAMDA (:3005)
-- Idempotente y compatible con ejecución repetida al arranque y en migraciones.
-- ============================================================================

-- 1. Productores externos
CREATE TABLE IF NOT EXISTS public.pool_productores (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    codigo TEXT NOT NULL,
    razon_social TEXT NOT NULL,
    nombre_marca TEXT NOT NULL,
    cuit TEXT NOT NULL,
    condicion_iva TEXT NOT NULL DEFAULT 'Responsable Inscripto',
    provincia TEXT,
    localidad TEXT,
    direccion_planta TEXT,
    contacto_nombre TEXT,
    telefono_whatsapp TEXT,
    email TEXT,
    banco_nombre TEXT,
    cbu TEXT,
    alias_bancario TEXT,
    titular_cuenta TEXT,
    logo_archivo_id BIGINT,
    proveedor_id INTEGER REFERENCES public.proveedores(id) ON DELETE SET NULL,
    bunker_cliente_facturacion_id INTEGER REFERENCES public.bunker_clientes(id) ON DELETE SET NULL,
    activo BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_productores_codigo ON public.pool_productores (codigo);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_productores_cuit ON public.pool_productores (cuit);
CREATE INDEX IF NOT EXISTS idx_pool_productores_proveedor ON public.pool_productores (proveedor_id) WHERE proveedor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pool_productores_bunker_cli ON public.pool_productores (bunker_cliente_facturacion_id) WHERE bunker_cliente_facturacion_id IS NOT NULL;

-- 2. Transportistas / Expresos
CREATE TABLE IF NOT EXISTS public.pool_transportistas (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    razon_social TEXT NOT NULL,
    nombre_comercial TEXT NOT NULL,
    cuit TEXT,
    contacto_nombre TEXT,
    telefono_whatsapp TEXT,
    email TEXT,
    zonas_cobertura TEXT,
    activo BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pool_transportistas_activo ON public.pool_transportistas (activo) WHERE activo = TRUE;

-- 3. Campañas / Rondas de Pool Mayorista
CREATE TABLE IF NOT EXISTS public.pool_campanas (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    codigo TEXT NOT NULL,
    slug TEXT NOT NULL,
    productor_id BIGINT NOT NULL REFERENCES public.pool_productores(id),
    estado TEXT NOT NULL DEFAULT 'BORRADOR',
    titulo_comercial TEXT NOT NULL,
    producto_nombre TEXT NOT NULL,
    calibre_categoria TEXT,
    cosecha TEXT,
    origen_texto TEXT,
    tipo_envase TEXT NOT NULL,
    peso_neto_caja_kg NUMERIC(10,3) NOT NULL,
    peso_bruto_caja_kg NUMERIC(10,3),
    dimensiones_caja_cm JSONB NOT NULL DEFAULT '{}'::jsonb,
    condiciones_estiba TEXT,
    notas_tecnicas TEXT,
    cupo_minimo_cajas INTEGER NOT NULL,
    cupo_maximo_cajas INTEGER,
    cajas_reservadas_activas INTEGER NOT NULL DEFAULT 0,
    fecha_corte_sugerida TIMESTAMPTZ,
    fecha_corte_efectiva TIMESTAMPTZ,
    cantidad_prorrogas INTEGER NOT NULL DEFAULT 0,
    precio_productor_neto_caja NUMERIC(14,2),
    alicuota_iva_producto NUMERIC(5,2) NOT NULL DEFAULT 21.00,
    cotizacion_flete_aprobada_id BIGINT,
    pagador_flete TEXT NOT NULL DEFAULT 'PRODUCTOR',
    flete_prorrateado_por_caja NUMERIC(14,2) NOT NULL DEFAULT 0,
    comision_tipo TEXT NOT NULL DEFAULT 'PORCENTAJE',
    comision_valor NUMERIC(14,4) NOT NULL DEFAULT 0,
    comision_neta_por_caja NUMERIC(14,2) NOT NULL DEFAULT 0,
    precio_plano_neto_caja NUMERIC(14,2),
    precio_plano_neto_kg NUMERIC(14,2),
    precio_plano_final_caja NUMERIC(14,2),
    precio_plano_final_kg NUMERIC(14,2),
    snapshot_publicado_json JSONB,
    snapshot_sha256 TEXT,
    snapshot_congelado_at TIMESTAMPTZ,
    publicada_por_usuario_id INTEGER,
    created_by_usuario_id INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_campanas_codigo ON public.pool_campanas (codigo);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_campanas_slug ON public.pool_campanas (slug);
CREATE INDEX IF NOT EXISTS idx_pool_campanas_productor ON public.pool_campanas (productor_id);
CREATE INDEX IF NOT EXISTS idx_pool_campanas_estado ON public.pool_campanas (estado);
CREATE INDEX IF NOT EXISTS idx_pool_campanas_abiertas ON public.pool_campanas (fecha_corte_efectiva)
    WHERE estado IN ('PUBLICADA', 'CUPO_ALCANZADO_ABIERTA');

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_campanas_estado' AND conrelid = 'public.pool_campanas'::regclass) THEN
        ALTER TABLE public.pool_campanas ADD CONSTRAINT chk_pool_campanas_estado CHECK (
            estado IN (
                'BORRADOR','EN_CARGA_PRODUCTOR','EN_COTIZACION_FLETE','EN_REVISION_LAMDA',
                'PUBLICADA','CUPO_ALCANZADO_ABIERTA','EN_DECISION_CORTE','CONFIRMADA_EN_COBRO',
                'LISTA_PARA_DESPACHO','EN_TRANSITO_ORIGEN','EN_DEPOSITO_LAMDA','EN_REPARTO_LOCAL',
                'FINALIZADA_PENDIENTE_LIQUIDACION','CERRADA_LIQUIDADA','CANCELADA_SIN_CUPO','CANCELADA_ADMINISTRATIVA'
            )
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_campanas_peso_pos' AND conrelid = 'public.pool_campanas'::regclass) THEN
        ALTER TABLE public.pool_campanas ADD CONSTRAINT chk_pool_campanas_peso_pos CHECK (peso_neto_caja_kg > 0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_campanas_cupos' AND conrelid = 'public.pool_campanas'::regclass) THEN
        ALTER TABLE public.pool_campanas ADD CONSTRAINT chk_pool_campanas_cupos CHECK (
            cupo_minimo_cajas > 0
            AND (cupo_maximo_cajas IS NULL OR cupo_maximo_cajas >= cupo_minimo_cajas)
            AND cajas_reservadas_activas >= 0
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_campanas_iva' AND conrelid = 'public.pool_campanas'::regclass) THEN
        ALTER TABLE public.pool_campanas ADD CONSTRAINT chk_pool_campanas_iva CHECK (alicuota_iva_producto IN (0, 10.5, 21));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_campanas_pagador_flete' AND conrelid = 'public.pool_campanas'::regclass) THEN
        ALTER TABLE public.pool_campanas ADD CONSTRAINT chk_pool_campanas_pagador_flete CHECK (pagador_flete IN ('PRODUCTOR', 'LAMDA_CON_RECUPERO'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_campanas_comision_tipo' AND conrelid = 'public.pool_campanas'::regclass) THEN
        ALTER TABLE public.pool_campanas ADD CONSTRAINT chk_pool_campanas_comision_tipo CHECK (comision_tipo IN ('PORCENTAJE', 'MONTO_POR_CAJA', 'MONTO_POR_KG'));
    END IF;
END $$;

-- 4. Cotizaciones de flete interjurisdiccional (por link o manual asistida)
CREATE TABLE IF NOT EXISTS public.pool_flete_cotizaciones (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    campana_id BIGINT NOT NULL REFERENCES public.pool_campanas(id) ON DELETE CASCADE,
    transportista_id BIGINT REFERENCES public.pool_transportistas(id) ON DELETE SET NULL,
    nombre_transporte_snapshot TEXT NOT NULL,
    estado TEXT NOT NULL DEFAULT 'SOLICITADA',
    origen_carga TEXT NOT NULL DEFAULT 'LINK_TRANSPORTE',
    cargada_por_usuario_id INTEGER,
    evidencia_archivo_id BIGINT,
    nota_asistida TEXT,
    origen_direccion TEXT NOT NULL,
    destino_direccion TEXT NOT NULL,
    cajas_estimadas INTEGER NOT NULL,
    kilos_totales_estimados NUMERIC(10,2) NOT NULL,
    volumen_m3_estimado NUMERIC(10,3),
    condiciones_estiba TEXT,
    monto_neto NUMERIC(14,2),
    alicuota_iva NUMERIC(5,2) NOT NULL DEFAULT 21.00,
    monto_total NUMERIC(14,2),
    moneda TEXT NOT NULL DEFAULT 'ARS',
    incluye_seguro BOOLEAN NOT NULL DEFAULT FALSE,
    plazo_transito_dias INTEGER,
    validez_hasta TIMESTAMPTZ,
    observaciones_transporte TEXT,
    cotizada_at TIMESTAMPTZ,
    aprobada_at TIMESTAMPTZ,
    aprobada_por_usuario_id INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pool_flete_cot_campana ON public.pool_flete_cotizaciones (campana_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pool_flete_cot_transp ON public.pool_flete_cotizaciones (transportista_id) WHERE transportista_id IS NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_flete_cot_estado' AND conrelid = 'public.pool_flete_cotizaciones'::regclass) THEN
        ALTER TABLE public.pool_flete_cotizaciones ADD CONSTRAINT chk_pool_flete_cot_estado CHECK (
            estado IN ('SOLICITADA','COTIZADA','APROBADA','RECHAZADA','EXPIRADA')
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_flete_cot_origen' AND conrelid = 'public.pool_flete_cotizaciones'::regclass) THEN
        ALTER TABLE public.pool_flete_cotizaciones ADD CONSTRAINT chk_pool_flete_cot_origen CHECK (
            origen_carga IN ('LINK_TRANSPORTE','MANUAL_ASISTIDA_LAMDA')
        );
    END IF;
END $$;

-- 5. Envío troncal consolidado (Planta origen -> Depósito LAMDA La Plata)
CREATE TABLE IF NOT EXISTS public.pool_envios_troncales (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    campana_id BIGINT NOT NULL REFERENCES public.pool_campanas(id) ON DELETE CASCADE,
    cotizacion_aprobada_id BIGINT NOT NULL REFERENCES public.pool_flete_cotizaciones(id),
    transportista_id BIGINT REFERENCES public.pool_transportistas(id) ON DELETE SET NULL,
    estado TEXT NOT NULL DEFAULT 'PENDIENTE_RETIRO',
    numero_guia_remito TEXT,
    patente_vehiculo TEXT,
    chofer_troncal_nombre TEXT,
    chofer_troncal_telefono TEXT,
    cajas_declaradas_origen INTEGER,
    cajas_recibidas_deposito INTEGER,
    cajas_ok INTEGER NOT NULL DEFAULT 0,
    cajas_cuarentena INTEGER NOT NULL DEFAULT 0,
    monto_flete_real_final NUMERIC(14,2),
    fecha_entrega_origen TIMESTAMPTZ,
    fecha_salida_transporte TIMESTAMPTZ,
    fecha_eta_deposito TIMESTAMPTZ,
    fecha_arribo_deposito TIMESTAMPTZ,
    fecha_control_calidad TIMESTAMPTZ,
    usuario_recepcion_id INTEGER,
    observaciones_recepcion TEXT,
    remito_archivo_id BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_envios_campana ON public.pool_envios_troncales (campana_id);
CREATE INDEX IF NOT EXISTS idx_pool_envios_cotizacion ON public.pool_envios_troncales (cotizacion_aprobada_id);
CREATE INDEX IF NOT EXISTS idx_pool_envios_estado ON public.pool_envios_troncales (estado);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_envios_estado' AND conrelid = 'public.pool_envios_troncales'::regclass) THEN
        ALTER TABLE public.pool_envios_troncales ADD CONSTRAINT chk_pool_envios_estado CHECK (
            estado IN ('PENDIENTE_RETIRO','ENTREGADO_A_TRANSPORTE','EN_TRANSITO','ARRIBADO_DEPOSITO','CONTROLADO_OK','CONTROLADO_CON_NOVEDADES')
        );
    END IF;
END $$;

-- 6. Órdenes individuales de compra (Cliente B2B o Prospecto) con soporte QC parcial
CREATE TABLE IF NOT EXISTS public.pool_ordenes (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    codigo_orden TEXT NOT NULL,
    campana_id BIGINT NOT NULL REFERENCES public.pool_campanas(id),
    tipo_comprador TEXT NOT NULL,
    bunker_cliente_id INTEGER REFERENCES public.bunker_clientes(id) ON DELETE SET NULL,
    prospecto_id INTEGER REFERENCES public.bunker_prospectos(id) ON DELETE SET NULL,
    domicilio_id INTEGER REFERENCES public.clientes_domicilios(id) ON DELETE SET NULL,
    comprador_razon_social TEXT NOT NULL,
    comprador_nombre_fantasia TEXT,
    comprador_cuit TEXT NOT NULL,
    comprador_condicion_iva TEXT,
    contacto_nombre TEXT NOT NULL,
    contacto_whatsapp TEXT NOT NULL,
    contacto_email TEXT,
    entrega_direccion TEXT NOT NULL,
    entrega_localidad TEXT NOT NULL DEFAULT 'La Plata',
    entrega_latitud NUMERIC(10,7),
    entrega_longitud NUMERIC(10,7),
    entrega_horario_notas TEXT,
    cantidad_cajas INTEGER NOT NULL,
    kilos_totales NUMERIC(10,3) NOT NULL,
    precio_plano_unitario_neto NUMERIC(14,2) NOT NULL,
    alicuota_iva NUMERIC(5,2) NOT NULL,
    precio_plano_unitario_final NUMERIC(14,2) NOT NULL,
    total_neto NUMERIC(14,2) NOT NULL,
    total_final NUMERIC(14,2) NOT NULL,
    estado TEXT NOT NULL DEFAULT 'RESERVADA',
    estado_pago TEXT NOT NULL DEFAULT 'NO_EXIGIBLE',
    liberado_para_despacho BOOLEAN NOT NULL DEFAULT FALSE,
    liberado_tipo TEXT,
    liberado_at TIMESTAMPTZ,
    liberado_por_actor TEXT,
    liberado_motivo TEXT,
    liberado_evidencia_archivo_id BIGINT,
    comprobante_archivo_id BIGINT,
    comprobante_referencia TEXT,
    comprobante_subido_at TIMESTAMPTZ,
    motivo_rechazo_pago TEXT,
    factura_productor_nro TEXT,
    factura_productor_archivo_id BIGINT,
    cajas_aprobadas_qc INTEGER NOT NULL DEFAULT 0,
    cajas_cuarentena_qc INTEGER NOT NULL DEFAULT 0,
    cajas_entregadas INTEGER NOT NULL DEFAULT 0,
    estado_calidad_deposito TEXT NOT NULL DEFAULT 'PENDIENTE',
    motivo_cuarentena TEXT,
    id_ruta_lamda INTEGER REFERENCES public.rutas(id) ON DELETE SET NULL,
    orden_entrega_lamda INTEGER,
    estado_logistico_lamda TEXT NOT NULL DEFAULT 'BLOQUEADO_SIN_LIBERACION',
    receptor_nombre TEXT,
    receptor_dni TEXT,
    foto_entrega_url TEXT,
    fecha_entrega_real TIMESTAMPTZ,
    observaciones_entrega TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_ordenes_codigo ON public.pool_ordenes (codigo_orden);
CREATE INDEX IF NOT EXISTS idx_pool_ordenes_campana ON public.pool_ordenes (campana_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_pool_ordenes_activas_campana ON public.pool_ordenes (campana_id)
    WHERE estado NOT IN ('CANCELADA_POR_CLIENTE', 'CANCELADA_POOL_NO_COMPLETADO', 'CANCELADA_FALTA_DE_PAGO');
CREATE INDEX IF NOT EXISTS idx_pool_ordenes_bunker_cli ON public.pool_ordenes (bunker_cliente_id) WHERE bunker_cliente_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pool_ordenes_prospecto ON public.pool_ordenes (prospecto_id) WHERE prospecto_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pool_ordenes_ruta ON public.pool_ordenes (id_ruta_lamda) WHERE id_ruta_lamda IS NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_ordenes_tipo_comprador' AND conrelid = 'public.pool_ordenes'::regclass) THEN
        ALTER TABLE public.pool_ordenes ADD CONSTRAINT chk_pool_ordenes_tipo_comprador CHECK (tipo_comprador IN ('CLIENTE_B2B','PROSPECTO'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_ordenes_estado' AND conrelid = 'public.pool_ordenes'::regclass) THEN
        ALTER TABLE public.pool_ordenes ADD CONSTRAINT chk_pool_ordenes_estado CHECK (
            estado IN (
                'RESERVADA','PENDIENTE_PAGO','COMPROBANTE_EN_REVISION','PAGO_LIBERADO',
                'EN_TRANSITO_HACIA_LP','EN_DEPOSITO_LAMDA','EN_REPARTO_LOCAL','ENTREGADA_PARCIAL','ENTREGADA',
                'RETENIDA_CUARENTENA','CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO'
            )
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_ordenes_estado_pago' AND conrelid = 'public.pool_ordenes'::regclass) THEN
        ALTER TABLE public.pool_ordenes ADD CONSTRAINT chk_pool_ordenes_estado_pago CHECK (
            estado_pago IN ('NO_EXIGIBLE','PENDIENTE_COMPROBANTE','COMPROBANTE_SUBIDO','ACREDITADO','CTA_CTE_AUTORIZADA','RECHAZADO')
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_ordenes_liberado_tipo' AND conrelid = 'public.pool_ordenes'::regclass) THEN
        ALTER TABLE public.pool_ordenes ADD CONSTRAINT chk_pool_ordenes_liberado_tipo CHECK (
            liberado_tipo IS NULL OR liberado_tipo IN ('PAGO_ACREDITADO','CUENTA_CORRIENTE_PRODUCTOR','LIBERACION_ASISTIDA_LAMDA')
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_ordenes_qc_estado' AND conrelid = 'public.pool_ordenes'::regclass) THEN
        ALTER TABLE public.pool_ordenes ADD CONSTRAINT chk_pool_ordenes_qc_estado CHECK (
            estado_calidad_deposito IN ('PENDIENTE','APROBADA_TOTAL','PARCIAL_CON_CUARENTENA','CUARENTENA_TOTAL','RESUELTA_RECAMBIO')
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_ordenes_estado_logistico' AND conrelid = 'public.pool_ordenes'::regclass) THEN
        ALTER TABLE public.pool_ordenes ADD CONSTRAINT chk_pool_ordenes_estado_logistico CHECK (
            estado_logistico_lamda IN ('BLOQUEADO_SIN_LIBERACION','PENDIENTE_ASIGNAR','ASIGNADO','EN_CAMINO','ENTREGADO_PARCIAL','ENTREGADO','INCIDENCIA_AUSENTE','RETENIDO_CUARENTENA')
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_ordenes_cantidades_pos' AND conrelid = 'public.pool_ordenes'::regclass) THEN
        ALTER TABLE public.pool_ordenes ADD CONSTRAINT chk_pool_ordenes_cantidades_pos CHECK (
            cantidad_cajas > 0 AND kilos_totales > 0 AND cajas_aprobadas_qc >= 0 AND cajas_cuarentena_qc >= 0 AND cajas_entregadas >= 0
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_orden_qc_sum' AND conrelid = 'public.pool_ordenes'::regclass) THEN
        ALTER TABLE public.pool_ordenes ADD CONSTRAINT chk_pool_orden_qc_sum CHECK (
            cajas_aprobadas_qc + cajas_cuarentena_qc <= cantidad_cajas
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_orden_entregadas_le_aprobadas' AND conrelid = 'public.pool_ordenes'::regclass) THEN
        ALTER TABLE public.pool_ordenes ADD CONSTRAINT chk_pool_orden_entregadas_le_aprobadas CHECK (
            cajas_entregadas <= cajas_aprobadas_qc
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_orden_candado_despacho' AND conrelid = 'public.pool_ordenes'::regclass) THEN
        ALTER TABLE public.pool_ordenes ADD CONSTRAINT chk_pool_orden_candado_despacho CHECK (
            (id_ruta_lamda IS NULL
             AND estado_logistico_lamda NOT IN ('ASIGNADO','EN_CAMINO','ENTREGADO_PARCIAL','ENTREGADO')
             AND cajas_entregadas = 0)
            OR (liberado_para_despacho = TRUE AND cajas_aprobadas_qc > 0)
        );
    END IF;
END $$;

-- 7. Trazabilidad física por caja individual (Cajas lisas + Rótulos Zebra 203 dpi)
CREATE TABLE IF NOT EXISTS public.pool_cajas_rotulos (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    campana_id BIGINT NOT NULL REFERENCES public.pool_campanas(id) ON DELETE CASCADE,
    orden_id BIGINT NOT NULL REFERENCES public.pool_ordenes(id) ON DELETE CASCADE,
    numero_caja_en_orden INTEGER NOT NULL CHECK (numero_caja_en_orden > 0),
    codigo_rotulo TEXT NOT NULL,
    estado_qc TEXT NOT NULL DEFAULT 'PENDIENTE',
    motivo_cuarentena TEXT,
    impreso_count INTEGER NOT NULL DEFAULT 0,
    ultimo_zebra_queue_id INTEGER,
    ultimo_impreso_at TIMESTAMPTZ,
    inspeccionado_por_usuario_id INTEGER,
    inspeccionado_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_cajas_rotulos_codigo ON public.pool_cajas_rotulos (codigo_rotulo);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_cajas_rotulos_orden_num ON public.pool_cajas_rotulos (orden_id, numero_caja_en_orden);
CREATE INDEX IF NOT EXISTS idx_pool_cajas_rotulos_campana ON public.pool_cajas_rotulos (campana_id);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_cajas_rotulos_estado' AND conrelid = 'public.pool_cajas_rotulos'::regclass) THEN
        ALTER TABLE public.pool_cajas_rotulos ADD CONSTRAINT chk_pool_cajas_rotulos_estado CHECK (
            estado_qc IN ('PENDIENTE','APROBADA','CUARENTENA','REEMPLAZADA','ENTREGADA')
        );
    END IF;
END $$;

-- 8. Tokens de acceso externo sin fricción (Productor, Transporte, Prospecto, Tracking)
CREATE TABLE IF NOT EXISTS public.pool_tokens_acceso (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    token_hash TEXT NOT NULL,
    token_prefix TEXT NOT NULL,
    rol TEXT NOT NULL,
    campana_id BIGINT REFERENCES public.pool_campanas(id) ON DELETE CASCADE,
    cotizacion_id BIGINT REFERENCES public.pool_flete_cotizaciones(id) ON DELETE CASCADE,
    orden_id BIGINT REFERENCES public.pool_ordenes(id) ON DELETE CASCADE,
    prospecto_id INTEGER REFERENCES public.bunker_prospectos(id) ON DELETE SET NULL,
    destinatario_label TEXT,
    destinatario_contacto TEXT,
    permisos JSONB NOT NULL DEFAULT '[]'::jsonb,
    activo BOOLEAN NOT NULL DEFAULT TRUE,
    expires_at TIMESTAMPTZ,
    revocado_at TIMESTAMPTZ,
    revocado_por_usuario_id INTEGER,
    ultimo_uso_at TIMESTAMPTZ,
    cantidad_usos INTEGER NOT NULL DEFAULT 0,
    created_by_usuario_id INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_tokens_acceso_hash ON public.pool_tokens_acceso (token_hash);
CREATE INDEX IF NOT EXISTS idx_pool_tokens_acceso_activos ON public.pool_tokens_acceso (token_hash) WHERE activo = TRUE;
CREATE INDEX IF NOT EXISTS idx_pool_tokens_acceso_campana ON public.pool_tokens_acceso (campana_id) WHERE campana_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pool_tokens_acceso_orden ON public.pool_tokens_acceso (orden_id) WHERE orden_id IS NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_tokens_rol' AND conrelid = 'public.pool_tokens_acceso'::regclass) THEN
        ALTER TABLE public.pool_tokens_acceso ADD CONSTRAINT chk_pool_tokens_rol CHECK (
            rol IN ('PRODUCTOR_CAMPANA','TRANSPORTE_COTIZACION','PROSPECTO_INVITACION','TRACKING_ORDEN')
        );
    END IF;
END $$;

-- 9. Archivos y evidencias protegidas en disco externo
CREATE TABLE IF NOT EXISTS public.pool_archivos (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    archivo_uid TEXT NOT NULL,
    campana_id BIGINT REFERENCES public.pool_campanas(id) ON DELETE CASCADE,
    orden_id BIGINT REFERENCES public.pool_ordenes(id) ON DELETE CASCADE,
    envio_troncal_id BIGINT REFERENCES public.pool_envios_troncales(id) ON DELETE CASCADE,
    cotizacion_id BIGINT REFERENCES public.pool_flete_cotizaciones(id) ON DELETE CASCADE,
    categoria TEXT NOT NULL,
    nombre_original TEXT,
    ruta_relativa TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    bytes INTEGER NOT NULL DEFAULT 0,
    sha256 TEXT NOT NULL,
    subido_por_actor_tipo TEXT NOT NULL,
    subido_por_actor_label TEXT,
    activo BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_archivos_uid ON public.pool_archivos (archivo_uid);
CREATE INDEX IF NOT EXISTS idx_pool_archivos_campana ON public.pool_archivos (campana_id) WHERE activo = TRUE;
CREATE INDEX IF NOT EXISTS idx_pool_archivos_orden ON public.pool_archivos (orden_id) WHERE orden_id IS NOT NULL AND activo = TRUE;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_archivos_categoria' AND conrelid = 'public.pool_archivos'::regclass) THEN
        ALTER TABLE public.pool_archivos ADD CONSTRAINT chk_pool_archivos_categoria CHECK (
            categoria IN (
                'FOTO_LOTE','CERTIFICADO_LOTE','COTIZACION_FLETE_ADJUNTO','COMPROBANTE_PAGO',
                'LIBERACION_ASISTIDA_ADJUNTO','FACTURA_PRODUCTOR','REMITO_TRANSPORTE',
                'FOTO_RECEPCION_GALPON','FOTO_CUARENTENA','FOTO_ENTREGA_LOCAL'
            )
        );
    END IF;
END $$;

-- 10. Event Log Inmutable 360° (Auditoría multi-actor + proyección Tracking cliente)
CREATE TABLE IF NOT EXISTS public.pool_eventos_auditoria (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    campana_id BIGINT NOT NULL REFERENCES public.pool_campanas(id) ON DELETE CASCADE,
    orden_id BIGINT REFERENCES public.pool_ordenes(id) ON DELETE CASCADE,
    envio_troncal_id BIGINT REFERENCES public.pool_envios_troncales(id) ON DELETE CASCADE,
    actor_tipo TEXT NOT NULL,
    actor_id TEXT,
    actor_nombre TEXT NOT NULL,
    tipo_evento TEXT NOT NULL,
    entidad_afectada TEXT NOT NULL,
    estado_anterior TEXT,
    estado_nuevo TEXT,
    visible_cliente BOOLEAN NOT NULL DEFAULT FALSE,
    titulo_visible_cliente TEXT,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    archivo_id BIGINT REFERENCES public.pool_archivos(id) ON DELETE SET NULL,
    ip_origen TEXT,
    user_agent TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pool_eventos_campana_fecha ON public.pool_eventos_auditoria (campana_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pool_eventos_orden_visible ON public.pool_eventos_auditoria (orden_id, created_at ASC) WHERE orden_id IS NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_eventos_actor' AND conrelid = 'public.pool_eventos_auditoria'::regclass) THEN
        ALTER TABLE public.pool_eventos_auditoria ADD CONSTRAINT chk_pool_eventos_actor CHECK (
            actor_tipo IN ('LAMDA_ADMIN','LAMDA_DEPOSITO','LAMDA_CHOFER','PRODUCTOR','TRANSPORTE','CLIENTE_B2B','PROSPECTO','SISTEMA')
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_eventos_entidad' AND conrelid = 'public.pool_eventos_auditoria'::regclass) THEN
        ALTER TABLE public.pool_eventos_auditoria ADD CONSTRAINT chk_pool_eventos_entidad CHECK (
            entidad_afectada IN ('CAMPANA','COTIZACION','ENVIO_TRONCAL','ORDEN','CAJA_QC','LIQUIDACION','TOKEN','COMUNICACION')
        );
    END IF;
END $$;

-- 11. Radar comercial deduplicado de vistas de campaña
CREATE TABLE IF NOT EXISTS public.pool_vistas_campana (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    campana_id BIGINT NOT NULL REFERENCES public.pool_campanas(id) ON DELETE CASCADE,
    visitor_key TEXT NOT NULL,
    tipo_visitante TEXT NOT NULL,
    bunker_cliente_id INTEGER REFERENCES public.bunker_clientes(id) ON DELETE SET NULL,
    prospecto_id INTEGER REFERENCES public.bunker_prospectos(id) ON DELETE SET NULL,
    token_acceso_id BIGINT REFERENCES public.pool_tokens_acceso(id) ON DELETE SET NULL,
    label_visitante TEXT,
    primera_vista_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ultima_vista_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    cantidad_vistas INTEGER NOT NULL DEFAULT 1,
    reservo BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_vistas_campana_visitor ON public.pool_vistas_campana (campana_id, visitor_key);
CREATE INDEX IF NOT EXISTS idx_pool_vistas_campana_sin_reserva ON public.pool_vistas_campana (campana_id, ultima_vista_at DESC) WHERE reservo = FALSE;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_vistas_tipo' AND conrelid = 'public.pool_vistas_campana'::regclass) THEN
        ALTER TABLE public.pool_vistas_campana ADD CONSTRAINT chk_pool_vistas_tipo CHECK (
            tipo_visitante IN ('CLIENTE_B2B','PROSPECTO_INVITADO','ANONIMO')
        );
    END IF;
END $$;

-- 12. Liquidación final y conciliación de flete real al Productor
CREATE TABLE IF NOT EXISTS public.pool_liquidaciones (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    campana_id BIGINT NOT NULL REFERENCES public.pool_campanas(id) ON DELETE CASCADE,
    cajas_vendidas_liquidadas INTEGER NOT NULL DEFAULT 0,
    cajas_entregadas INTEGER NOT NULL DEFAULT 0,
    cajas_cuarentena_excluidas INTEGER NOT NULL DEFAULT 0,
    monto_bruto_pool NUMERIC(14,2) NOT NULL DEFAULT 0,
    comision_neta_lamda NUMERIC(14,2) NOT NULL DEFAULT 0,
    alicuota_iva_comision NUMERIC(5,2) NOT NULL DEFAULT 21.00,
    iva_comision_lamda NUMERIC(14,2) NOT NULL DEFAULT 0,
    comision_total_lamda NUMERIC(14,2) NOT NULL DEFAULT 0,
    pagador_flete TEXT NOT NULL DEFAULT 'PRODUCTOR',
    flete_prorrateado_recaudado NUMERIC(14,2) NOT NULL DEFAULT 0,
    monto_flete_cotizado_aprobado NUMERIC(14,2) NOT NULL DEFAULT 0,
    monto_flete_real_final NUMERIC(14,2),
    diferencia_flete NUMERIC(14,2) GENERATED ALWAYS AS (
        COALESCE(flete_prorrateado_recaudado, 0) - COALESCE(monto_flete_real_final, monto_flete_cotizado_aprobado, 0)
    ) STORED,
    destino_diferencia_flete TEXT NOT NULL DEFAULT 'PRODUCTOR',
    ajuste_diferencia_flete_lamda NUMERIC(14,2) NOT NULL DEFAULT 0,
    monto_recupero_flete NUMERIC(14,2) NOT NULL DEFAULT 0,
    total_a_facturar_productor NUMERIC(14,2) NOT NULL DEFAULT 0,
    factura_lamda_id BIGINT REFERENCES public.factura_facturas(id) ON DELETE SET NULL,
    observaciones TEXT,
    estado TEXT NOT NULL DEFAULT 'BORRADOR',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pool_liquidaciones_campana ON public.pool_liquidaciones (campana_id);
CREATE INDEX IF NOT EXISTS idx_pool_liquidaciones_factura ON public.pool_liquidaciones (factura_lamda_id) WHERE factura_lamda_id IS NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_liq_pagador_flete' AND conrelid = 'public.pool_liquidaciones'::regclass) THEN
        ALTER TABLE public.pool_liquidaciones ADD CONSTRAINT chk_pool_liq_pagador_flete CHECK (pagador_flete IN ('PRODUCTOR','LAMDA_CON_RECUPERO'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_liq_destino_dif' AND conrelid = 'public.pool_liquidaciones'::regclass) THEN
        ALTER TABLE public.pool_liquidaciones ADD CONSTRAINT chk_pool_liq_destino_dif CHECK (destino_diferencia_flete IN ('PRODUCTOR','LAMDA','COMPARTIDO_50_50','AJUSTE_MANUAL'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pool_liq_estado' AND conrelid = 'public.pool_liquidaciones'::regclass) THEN
        ALTER TABLE public.pool_liquidaciones ADD CONSTRAINT chk_pool_liq_estado CHECK (estado IN ('BORRADOR','FACTURA_BORRADOR_GENERADA','FACTURADA_ARCA','COBRADA'));
    END IF;
END $$;

-- 13. OTP liviano para reservas de prospectos por link abierto (sin invitación nominal)
CREATE TABLE IF NOT EXISTS public.pool_prospecto_otp (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    campana_id BIGINT NOT NULL REFERENCES public.pool_campanas(id) ON DELETE CASCADE,
    telefono_canonico TEXT NOT NULL,
    otp_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    intentos INTEGER NOT NULL DEFAULT 0,
    usado BOOLEAN NOT NULL DEFAULT FALSE,
    usado_en TIMESTAMPTZ,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pool_prospecto_otp_tel ON public.pool_prospecto_otp (campana_id, telefono_canonico, created_at DESC) WHERE usado = FALSE;

-- ============================================================================
-- TRIGGERS DE BLINDAJE E INMUTABILIDAD
-- ============================================================================

-- A. Inmutabilidad del Snapshot publicado/congelado en pool_campanas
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
            NEW.cupo_maximo_cajas IS DISTINCT FROM OLD.cupo_maximo_cajas OR
            NEW.precio_productor_neto_caja IS DISTINCT FROM OLD.precio_productor_neto_caja OR
            NEW.alicuota_iva_producto IS DISTINCT FROM OLD.alicuota_iva_producto OR
            NEW.pagador_flete IS DISTINCT FROM OLD.pagador_flete OR
            NEW.flete_prorrateado_por_caja IS DISTINCT FROM OLD.flete_prorrateado_por_caja OR
            NEW.comision_tipo IS DISTINCT FROM OLD.comision_tipo OR
            NEW.comision_valor IS DISTINCT FROM OLD.comision_valor OR
            NEW.comision_neta_por_caja IS DISTINCT FROM OLD.comision_neta_por_caja OR
            NEW.precio_plano_neto_caja IS DISTINCT FROM OLD.precio_plano_neto_caja OR
            NEW.precio_plano_neto_kg IS DISTINCT FROM OLD.precio_plano_neto_kg OR
            NEW.precio_plano_final_caja IS DISTINCT FROM OLD.precio_plano_final_caja OR
            NEW.precio_plano_final_kg IS DISTINCT FROM OLD.precio_plano_final_kg OR
            NEW.snapshot_publicado_json IS DISTINCT FROM OLD.snapshot_publicado_json OR
            NEW.snapshot_sha256 IS DISTINCT FROM OLD.snapshot_sha256 OR
            NEW.snapshot_congelado_at IS DISTINCT FROM OLD.snapshot_congelado_at
        ) THEN
            RAISE EXCEPTION 'SNAPSHOT_CONGELADO: No se pueden modificar precios, cupos ni especificaciones técnicas de una campaña con snapshot congelado (%).', OLD.codigo;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pool_campanas_inmutabilidad_snapshot ON public.pool_campanas;
CREATE TRIGGER trg_pool_campanas_inmutabilidad_snapshot
    BEFORE UPDATE ON public.pool_campanas
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pool_campanas_inmutabilidad_snapshot();

-- B. Event Log estrictamente append-only (bloquea UPDATE y DELETE siempre en Producción)
CREATE OR REPLACE FUNCTION public.fn_pool_eventos_append_only()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF current_database() = 'etiquetas_pruebas'
       AND current_setting('lamda.pool_demo_reset', true) = 'etiquetas_pruebas' THEN
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        END IF;
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'AUDIT_LOG_INMUTABLE: pool_eventos_auditoria es append-only (% no permitido).', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS trg_pool_eventos_append_only ON public.pool_eventos_auditoria;
CREATE TRIGGER trg_pool_eventos_append_only
    BEFORE UPDATE OR DELETE ON public.pool_eventos_auditoria
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_pool_eventos_append_only();
