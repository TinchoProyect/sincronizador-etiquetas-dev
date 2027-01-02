-- Etapa 20: Configuración de Receso / Vacaciones por tienda (autogestionable por cada Nodo).
ALTER TABLE public.nodos_maestro
    ADD COLUMN IF NOT EXISTS config_receso JSONB NOT NULL DEFAULT '{}'::jsonb;
