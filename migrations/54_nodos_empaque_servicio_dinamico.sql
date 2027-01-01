-- ============================================================================
-- MIGRACIÓN 54: TARIFARIO DINÁMICO 1-CLIC DE EMPAQUES LAMDA Y ALINEACIÓN CONTABLE
-- ============================================================================
-- 1. Centraliza en `public.nodos_configuracion_canal` el insumo de empaque
--    default (`insumo_empaque_default_id`), la alícuota IVA default y el
--    catálogo editable de empaques de servicio (`catalogo_empaques_servicio`).
-- 2. Backfill idempotente del insumo estándar existente (#199 / 98300928).
-- 3. Recalcula `ganancia_total_gestor` únicamente en pedidos abiertos
--    (`liquidacion_id IS NULL`) donde había quedado sin descontar
--    `costo_empaque_lamda`.

ALTER TABLE public.nodos_configuracion_canal
    ADD COLUMN IF NOT EXISTS insumo_empaque_default_id INTEGER REFERENCES public.ingredientes(id) ON DELETE SET NULL;

ALTER TABLE public.nodos_configuracion_canal
    ADD COLUMN IF NOT EXISTS alicuota_iva_empaque_default_pct NUMERIC(5,2) NOT NULL DEFAULT 21.00;

ALTER TABLE public.nodos_configuracion_canal
    ADD COLUMN IF NOT EXISTS catalogo_empaques_servicio JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Backfill del insumo estándar de empaque desde public.ingredientes (id=199 o codigo=98300928)
UPDATE public.nodos_configuracion_canal ncc
   SET insumo_empaque_default_id = ing.id
  FROM (
      SELECT id
        FROM public.ingredientes
       WHERE id = 199 OR codigo = 98300928
       ORDER BY CASE WHEN id = 199 THEN 0 ELSE 1 END
       LIMIT 1
  ) ing
 WHERE ncc.insumo_empaque_default_id IS NULL;

-- Inicializar catalogo_empaques_servicio si está vacío
UPDATE public.nodos_configuracion_canal ncc
   SET catalogo_empaques_servicio = jsonb_build_array(
       jsonb_build_object(
           'insumo_id', ncc.insumo_empaque_default_id,
           'activo', true,
           'es_default', true,
           'alicuota_iva_pct', COALESCE(ncc.alicuota_iva_empaque_default_pct, 21.00)
       )
   )
 WHERE ncc.insumo_empaque_default_id IS NOT NULL
   AND (ncc.catalogo_empaques_servicio IS NULL OR ncc.catalogo_empaques_servicio = '[]'::jsonb);

-- Backfill contable idempotente: pedidos abiertos (no liquidados, no anulados, no cortesía)
-- cuya ganancia_total_gestor haya quedado sin descontar costo_empaque_lamda
UPDATE public.nodos_pedidos_vecinos npv
   SET ganancia_total_gestor = ROUND(
       (
           COALESCE(npv.total_vecino, 0)
           - COALESCE(npv.total_base_lamda, 0)
           - COALESCE(npv.retencion_fiscal_margen, 0)
           - COALESCE(npv.costo_empaque_lamda, 0)
           - COALESCE(
               NULLIF(COALESCE(npv.costo_flete_lamda, 0), 0),
               CASE WHEN npv.lote_canasto_id IS NULL THEN COALESCE(ep.costo_flete_lamda, 0) ELSE 0 END
           )
           - CASE WHEN npv.lote_canasto_id IS NULL THEN COALESCE(ep.cobertura_fiscal_flete, 0) ELSE 0 END
       )::numeric,
       2
   ),
   updated_at = NOW()
  FROM (
      SELECT p.id, ep_sub.costo_flete_lamda, ep_sub.cobertura_fiscal_flete
        FROM public.nodos_pedidos_vecinos p
        LEFT JOIN public.nodos_pedidos_envios_postales ep_sub ON ep_sub.pedido_id = p.id
       WHERE p.liquidacion_id IS NULL
         AND COALESCE(p.es_cortesia, false) = false
         AND UPPER(COALESCE(p.estado_pago, '')) <> 'CORTESIA_BONIFICADA'
         AND UPPER(COALESCE(p.estado_operativo, '')) NOT IN ('ANULADO', 'DEVUELTO_SIN_ENTREGAR')
         AND COALESCE(p.costo_empaque_lamda, 0) > 0
  ) ep
 WHERE npv.id = ep.id
   AND ABS(
       COALESCE(npv.ganancia_total_gestor, 0) - ROUND(
           (
               COALESCE(npv.total_vecino, 0)
               - COALESCE(npv.total_base_lamda, 0)
               - COALESCE(npv.retencion_fiscal_margen, 0)
               - COALESCE(npv.costo_empaque_lamda, 0)
               - COALESCE(
                   NULLIF(COALESCE(npv.costo_flete_lamda, 0), 0),
                   CASE WHEN npv.lote_canasto_id IS NULL THEN COALESCE(ep.costo_flete_lamda, 0) ELSE 0 END
               )
               - CASE WHEN npv.lote_canasto_id IS NULL THEN COALESCE(ep.cobertura_fiscal_flete, 0) ELSE 0 END
           )::numeric,
           2
       )
   ) >= 0.01;
