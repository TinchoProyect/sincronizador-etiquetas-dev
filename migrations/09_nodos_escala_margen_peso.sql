-- ============================================================================
-- MIGRACIÓN ETAPA 9 — ESCALA DE MARGEN LAMDA POR PESO DE FRACCIÓN
-- ============================================================================
-- Parametriza el margen inicial sugerido según el gramaje de la fracción en
-- `public.nodos_configuracion_canal.escala_margen_lamda_peso` (JSONB),
-- sin modificar artículos ya aprobados ni listas B2B (Regla N° 0 intacta).
-- Idempotente.

ALTER TABLE public.nodos_configuracion_canal
    ADD COLUMN IF NOT EXISTS escala_margen_lamda_peso JSONB;

UPDATE public.nodos_configuracion_canal
SET escala_margen_lamda_peso = '[
    {"hasta_gramos": 150, "margen_pct": 30},
    {"hasta_gramos": 300, "margen_pct": 28},
    {"hasta_gramos": 600, "margen_pct": 25},
    {"hasta_gramos": 1000, "margen_pct": 25},
    {"hasta_gramos": null, "margen_pct": 22}
]'::jsonb
WHERE id = 1
  AND (
    escala_margen_lamda_peso IS NULL
    OR jsonb_typeof(escala_margen_lamda_peso) <> 'array'
    OR jsonb_array_length(escala_margen_lamda_peso) = 0
  );
