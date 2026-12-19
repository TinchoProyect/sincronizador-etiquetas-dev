-- Regla permanente de ciclo de vida: todo Nodo nuevo nace en Modo Prueba (modo_prueba = true) por default.
-- No modifica el estado actual de los nodos ya existentes.
ALTER TABLE public.nodos_maestro
    ALTER COLUMN modo_prueba SET DEFAULT true;
