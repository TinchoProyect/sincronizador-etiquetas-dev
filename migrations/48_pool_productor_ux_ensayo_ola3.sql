-- ============================================================================
-- Migración 48: Portal del Productor "Desde los zapatos de Bruno" (Ola 3)
--   - Campos de descarte limpio para borradores/ensayos y notas de transporte del productor
--   - Excepción gobernada en trigger de snapshot EXCLUSIVAMENTE para reabrir lotes
--     en ENSAYO_PRIVADO con 0 cajas reservadas activas.
-- 100% idempotente.
-- ============================================================================

ALTER TABLE public.pool_campanas
    ADD COLUMN IF NOT EXISTS descartada_en_ensayo_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS descartada_motivo TEXT,
    ADD COLUMN IF NOT EXISTS notas_transporte_productor TEXT;

CREATE INDEX IF NOT EXISTS idx_pool_campanas_activas_prod
    ON public.pool_campanas (productor_id, id DESC)
    WHERE descartada_en_ensayo_at IS NULL;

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
