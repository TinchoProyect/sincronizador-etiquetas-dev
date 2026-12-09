-- Migración 17: Control de Empaque en Mesa de Armado, Política por Nodo ($300+IVA o Propio Gestor)
-- y Saneamiento de Insumo id = 199 (Bolsa papel madera 38 x 25,5 cm).
-- 100% aditiva e idempotente (no modifica stock_actual ni pedidos existentes en Producción).

DO $$
DECLARE
    v_existe_199 BOOLEAN;
    v_seq_name TEXT;
BEGIN
    SELECT EXISTS(SELECT 1 FROM public.ingredientes WHERE id = 199) INTO v_existe_199;

    IF v_existe_199 THEN
        UPDATE public.ingredientes
        SET nombre = 'Bolsa papel madera 38 x 25,5 cm',
            descripcion = COALESCE(NULLIF(BTRIM(descripcion), ''), 'Bolsas papel madera para Nodos'),
            unidad_medida = COALESCE(NULLIF(BTRIM(unidad_medida), ''), 'Unidades'),
            sector_id = COALESCE(sector_id, 14),
            es_insumo = true,
            es_envase_fraccionamiento = false,
            rol_ingrediente = 'INSUMO_EMPAQUE',
            habilitado_solicitud_nodos = false,
            costo_patron = 300.00,
            activo = true
        WHERE id = 199;
    ELSE
        -- Si ya existe otro registro con código 98300928, evitar colisión única asignando código libre si hiciera falta
        IF EXISTS (SELECT 1 FROM public.ingredientes WHERE codigo = 98300928) THEN
            INSERT INTO public.ingredientes (
                id, nombre, descripcion, unidad_medida, stock_actual,
                codigo, sector_id, es_insumo, costo_patron,
                rol_ingrediente, habilitado_solicitud_nodos, activo, es_envase_fraccionamiento
            ) VALUES (
                199,
                'Bolsa papel madera 38 x 25,5 cm',
                'Bolsas papel madera para Nodos',
                'Unidades',
                130,
                COALESCE((SELECT MAX(codigo) + 1 FROM public.ingredientes), 98300929),
                14,
                true,
                300.00,
                'INSUMO_EMPAQUE',
                false,
                true,
                false
            );
        ELSE
            INSERT INTO public.ingredientes (
                id, nombre, descripcion, unidad_medida, stock_actual,
                codigo, sector_id, es_insumo, costo_patron,
                rol_ingrediente, habilitado_solicitud_nodos, activo, es_envase_fraccionamiento
            ) VALUES (
                199,
                'Bolsa papel madera 38 x 25,5 cm',
                'Bolsas papel madera para Nodos',
                'Unidades',
                130,
                98300928,
                14,
                true,
                300.00,
                'INSUMO_EMPAQUE',
                false,
                true,
                false
            );
        END IF;
    END IF;

    v_seq_name := pg_get_serial_sequence('public.ingredientes', 'id');
    IF v_seq_name IS NOT NULL THEN
        PERFORM setval(
            v_seq_name,
            GREATEST((SELECT COALESCE(MAX(id), 1) FROM public.ingredientes), 199),
            true
        );
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.presupuestos_empaques_insumos (
    id SERIAL PRIMARY KEY,
    presupuesto_id INTEGER NOT NULL,
    id_presupuesto_ext VARCHAR(80),
    pedido_vecino_id INTEGER REFERENCES public.nodos_pedidos_vecinos(id) ON DELETE SET NULL,
    nodo_id INTEGER REFERENCES public.nodos_maestro(id) ON DELETE SET NULL,
    ingrediente_id INTEGER NOT NULL REFERENCES public.ingredientes(id) ON DELETE RESTRICT,
    cantidad NUMERIC(10,3) NOT NULL CHECK (cantidad > 0),
    modalidad_empaque VARCHAR(30) NOT NULL DEFAULT 'LAMDA_ESTANDAR',
    costo_unitario_neto NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    alicuota_iva_pct NUMERIC(5,2) NOT NULL DEFAULT 21.00,
    iva_monto NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    costo_total_final NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    movimiento_ingrediente_id INTEGER REFERENCES public.ingredientes_movimientos(id) ON DELETE SET NULL,
    origen VARCHAR(40) NOT NULL DEFAULT 'VERIFICACION_CONTINUA',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_presup_empaques_presupuesto_id
    ON public.presupuestos_empaques_insumos (presupuesto_id);
CREATE INDEX IF NOT EXISTS idx_presup_empaques_pedido_vecino_id
    ON public.presupuestos_empaques_insumos (pedido_vecino_id);
CREATE INDEX IF NOT EXISTS idx_presup_empaques_ingrediente_id
    ON public.presupuestos_empaques_insumos (ingrediente_id);

ALTER TABLE public.nodos_maestro
    ADD COLUMN IF NOT EXISTS config_empaque JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.nodos_pedidos_vecinos
    ADD COLUMN IF NOT EXISTS empaque_modalidad VARCHAR(30),
    ADD COLUMN IF NOT EXISTS empaque_insumo_id INTEGER REFERENCES public.ingredientes(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS empaque_cantidad_usada INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS empaque_cantidad_facturada INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS costo_empaque_neto NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS iva_empaque NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS costo_empaque_lamda NUMERIC(14,2) NOT NULL DEFAULT 0.00;

ALTER TABLE public.nodos_liquidaciones_lote
    ADD COLUMN IF NOT EXISTS total_costo_empaque_neto NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS total_iva_empaque NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS total_costo_empaque_lamda NUMERIC(14,2) NOT NULL DEFAULT 0.00;

-- Seed idempotente por Nodo (solo si aún no posee configuración)
UPDATE public.nodos_maestro
SET config_empaque = jsonb_build_object(
        'modalidad', 'LAMDA_ESTANDAR',
        'insumo_id', 199,
        'criterio_cobro', 'FIJO_PRUDENCIAL',
        'costo_unitario_neto', 300.00,
        'alicuota_iva_pct', 21.00
    ),
    updated_at = NOW()
WHERE LOWER(COALESCE(slug, '')) = 'pulpha'
  AND (
      config_empaque IS NULL
      OR config_empaque = '{}'::jsonb
      OR NULLIF(BTRIM(COALESCE(config_empaque->>'modalidad', '')), '') IS NULL
  );

UPDATE public.nodos_maestro
SET config_empaque = jsonb_build_object(
        'modalidad', 'SIN_EMPAQUE',
        'insumo_id', NULL,
        'criterio_cobro', 'CONSUMO_REAL',
        'costo_unitario_neto', 0.00,
        'alicuota_iva_pct', 21.00
    ),
    updated_at = NOW()
WHERE LOWER(COALESCE(slug, '')) <> 'pulpha'
  AND (
      config_empaque IS NULL
      OR config_empaque = '{}'::jsonb
      OR NULLIF(BTRIM(COALESCE(config_empaque->>'modalidad', '')), '') IS NULL
  );
