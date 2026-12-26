-- ============================================================================
-- MIGRACIÓN 50: Pool Mayorista B2B — Ola 4
--   1. Configuración oficial Depósito LAMDA La Plata (Av. 19 N° 406) +
--      Escala predeterminada de Gestión LAMDA por volumen (10% / 8% / 6%)
--   2. Aislamiento de productores de pruebas automatizadas + pin/horario planta
--   3. Motor de "Dos Bolsillos Independientes" en pool_campanas (atenciones
--      voluntarias del productor sobre su neto vs escala de comisión LAMDA)
--   4. Compulsa de transportes con pines exactos, ventana de retiro y
--      compromiso formal de fechas (retiro + entrega estimada)
-- 100% idempotente. Evolutiva sobre migraciones 36..49.
-- ============================================================================

-- 1. Configuración operativa global en public.pool_configuracion
ALTER TABLE public.pool_configuracion
    ADD COLUMN IF NOT EXISTS deposito_lamda_direccion TEXT NOT NULL DEFAULT 'Av. 19 N° 406, La Plata, Buenos Aires',
    ADD COLUMN IF NOT EXISTS deposito_lamda_lat NUMERIC(10,7) NOT NULL DEFAULT -34.9185940,
    ADD COLUMN IF NOT EXISTS deposito_lamda_lng NUMERIC(10,7) NOT NULL DEFAULT -57.9717865,
    ADD COLUMN IF NOT EXISTS deposito_lamda_horario_recepcion TEXT NOT NULL DEFAULT 'Lunes a Viernes de 08:00 a 15:00 hs',
    ADD COLUMN IF NOT EXISTS deposito_lamda_referencia_acceso TEXT NOT NULL DEFAULT 'Depósito central LAMDA · Av. 19 entre 40 y 41 (descarga directa en portón)',
    ADD COLUMN IF NOT EXISTS escala_comision_lamda_default_json JSONB NOT NULL DEFAULT '[{"min_cajas":1,"max_cajas":2,"comision_pct":10},{"min_cajas":3,"max_cajas":5,"comision_pct":8},{"min_cajas":6,"max_cajas":null,"comision_pct":6}]'::jsonb;

-- 2. Aislamiento de productores de test + pin/horario de planta por defecto en public.pool_productores
ALTER TABLE public.pool_productores
    ADD COLUMN IF NOT EXISTS es_prueba_automatizada BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS planta_lat NUMERIC(10,7),
    ADD COLUMN IF NOT EXISTS planta_lng NUMERIC(10,7),
    ADD COLUMN IF NOT EXISTS planta_referencia_acceso TEXT,
    ADD COLUMN IF NOT EXISTS planta_horario_retiro_default TEXT DEFAULT 'Lunes a Viernes de 08:00 a 16:00 hs',
    ADD COLUMN IF NOT EXISTS escala_comision_default_json JSONB;

CREATE INDEX IF NOT EXISTS idx_pool_productores_reales_activos
    ON public.pool_productores (id DESC)
    WHERE activo = TRUE AND es_prueba_automatizada = FALSE;

UPDATE public.pool_productores
SET es_prueba_automatizada = TRUE
WHERE COALESCE(es_prueba_automatizada, FALSE) = FALSE
  AND (
      UPPER(COALESCE(codigo, '')) ~ '^(P-OLA2-|PROD-V2TEST-|PROD-O3-|PROD-ESP-|PROD-OLA1TEST|PROD-OLA4-|TEST-)'
      OR nombre_marca ILIKE 'Test Ola%'
  );

-- 3. Motor de "Dos Bolsillos Independientes" en public.pool_campanas
ALTER TABLE public.pool_campanas
    ADD COLUMN IF NOT EXISTS atencion_prod_anticipado_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS atencion_prod_volumen_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS usar_escala_comision_lamda BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS escala_comision_lamda_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS preventa_absorbe_comision_lamda BOOLEAN NOT NULL DEFAULT TRUE;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_pool_campanas_atencion_prod_ant'
          AND conrelid = 'public.pool_campanas'::regclass
    ) THEN
        ALTER TABLE public.pool_campanas
            ADD CONSTRAINT chk_pool_campanas_atencion_prod_ant
            CHECK (atencion_prod_anticipado_pct >= 0 AND atencion_prod_anticipado_pct <= 35);
    END IF;
END $$;

-- Actualizar trigger de inmutabilidad de snapshot preservando excepción controlada de Migración 48
CREATE OR REPLACE FUNCTION public.fn_pool_campanas_inmutabilidad_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD.snapshot_congelado_at IS NOT NULL OR OLD.cajas_reservadas_activas > 0 THEN
        -- Excepción estrictamente acotada para poder destrabar un ensayo privado sin reservas activas
        IF current_setting('lamda.pool_ensayo_reabrir', true) = 'autorizado'
           AND COALESCE(OLD.visibilidad_campana, 'GENERAL') = 'ENSAYO_PRIVADO'
           AND COALESCE(OLD.cajas_reservadas_activas, 0) = 0 THEN
            RETURN NEW;
        END IF;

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
            NEW.atencion_prod_anticipado_pct IS DISTINCT FROM OLD.atencion_prod_anticipado_pct OR
            NEW.atencion_prod_volumen_json IS DISTINCT FROM OLD.atencion_prod_volumen_json OR
            NEW.usar_escala_comision_lamda IS DISTINCT FROM OLD.usar_escala_comision_lamda OR
            NEW.escala_comision_lamda_json IS DISTINCT FROM OLD.escala_comision_lamda_json OR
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

-- 4. Ubicación exacta, ventana horaria y compromiso formal de fechas en compulsa
ALTER TABLE public.pool_flete_compulsas
    ADD COLUMN IF NOT EXISTS origen_lat NUMERIC(10,7),
    ADD COLUMN IF NOT EXISTS origen_lng NUMERIC(10,7),
    ADD COLUMN IF NOT EXISTS origen_referencia_acceso TEXT,
    ADD COLUMN IF NOT EXISTS ventana_retiro_desde DATE,
    ADD COLUMN IF NOT EXISTS ventana_retiro_hasta DATE,
    ADD COLUMN IF NOT EXISTS ventana_retiro_horario TEXT DEFAULT 'Lunes a Viernes de 08:00 a 16:00 hs',
    ADD COLUMN IF NOT EXISTS destino_lat NUMERIC(10,7) DEFAULT -34.9185940,
    ADD COLUMN IF NOT EXISTS destino_lng NUMERIC(10,7) DEFAULT -57.9717865,
    ADD COLUMN IF NOT EXISTS destino_horario_recepcion TEXT DEFAULT 'Lunes a Viernes de 08:00 a 15:00 hs',
    ADD COLUMN IF NOT EXISTS destino_referencia_acceso TEXT;

ALTER TABLE public.pool_flete_cotizaciones
    ADD COLUMN IF NOT EXISTS fecha_retiro_comprometida DATE,
    ADD COLUMN IF NOT EXISTS horario_retiro_estimado TEXT,
    ADD COLUMN IF NOT EXISTS fecha_entrega_estimada DATE,
    ADD COLUMN IF NOT EXISTS cumple_ventana_retiro BOOLEAN DEFAULT TRUE;
