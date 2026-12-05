-- ============================================================================
-- MIGRACIÓN ETAPA 11 — MODO HÍBRIDO DE DISPONIBILIDAD DE STOCK EN TIENDA NODOS
-- ============================================================================
-- - Incorpora `disponibilidad_stock_modo` en `public.nodos_articulos_catalogo`:
--     * AUTO (default): respaldo determinista de 4 capas en depósito + reservas
--     * FORZAR_DISPONIBLE: habilita venta aunque el stock automático dé 0
--     * FORZAR_CONSULTAR: muestra "Sin stock momentáneo" + botón "Consultar"
-- - 100% aditiva e idempotente.

ALTER TABLE public.nodos_articulos_catalogo
    ADD COLUMN IF NOT EXISTS disponibilidad_stock_modo VARCHAR(24) NOT NULL DEFAULT 'AUTO';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_nodos_articulos_catalogo_disp_modo'
    ) THEN
        ALTER TABLE public.nodos_articulos_catalogo
            ADD CONSTRAINT chk_nodos_articulos_catalogo_disp_modo
            CHECK (disponibilidad_stock_modo IN ('AUTO', 'FORZAR_DISPONIBLE', 'FORZAR_CONSULTAR'));
    END IF;
END $$;
