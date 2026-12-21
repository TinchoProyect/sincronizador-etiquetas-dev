-- Migración 44: Modelo 3 Escalones — Margen LAMDA por Tienda (general) y por Artículo (excepción puntual)
ALTER TABLE public.nodos_maestro
    ADD COLUMN IF NOT EXISTS margen_lamda_default_pct NUMERIC(6,2) NOT NULL DEFAULT 25.00;

ALTER TABLE public.nodos_ofertas_gestor
    ADD COLUMN IF NOT EXISTS margen_lamda_override_pct NUMERIC(6,2);

CREATE INDEX IF NOT EXISTS idx_nog_nodo_margen_lamda_override
    ON public.nodos_ofertas_gestor (nodo_id)
    WHERE margen_lamda_override_pct IS NOT NULL;
