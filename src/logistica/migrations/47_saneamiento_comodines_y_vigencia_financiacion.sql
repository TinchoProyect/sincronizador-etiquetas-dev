-- Migración 47: Saneamiento de comodines de cortesía y fecha de vigencia formal
-- Entorno: Idempotente (aplicar primero en etiquetas_pruebas)

ALTER TABLE public.bunker_financiacion_config
    ADD COLUMN IF NOT EXISTS fecha_vigencia_comodines DATE DEFAULT DATE '2026-09-27';

UPDATE public.bunker_financiacion_config
   SET fecha_vigencia_comodines = DATE '2026-09-27'
 WHERE fecha_vigencia_comodines IS NULL;

ALTER TABLE public.bunker_clientes
    ADD COLUMN IF NOT EXISTS salvavidas_cortesias_override_valor INTEGER NULL;

ALTER TABLE public.bunker_clientes
    ADD COLUMN IF NOT EXISTS salvavidas_cortesias_override_anio INTEGER NULL;
