-- Etapa 19: Precisión de 4 decimales internos en margen_gestor_pct para preservar
-- precios finales redondeados (ej. $50.000 o $49.999) bajo modo PORCENTAJE simbiótico
-- sin desvíos de $1-$3 en el Radar de Costos.
ALTER TABLE public.nodos_ofertas_gestor
    ALTER COLUMN margen_gestor_pct TYPE NUMERIC(10,4);
