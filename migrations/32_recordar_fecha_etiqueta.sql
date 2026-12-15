-- Recordatorio configurable de Fecha de Elaboración y Vencimiento en etiquetas de carros internos
ALTER TABLE public.stock_real_consolidado
    ADD COLUMN IF NOT EXISTS recordar_fecha_etiqueta BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.bunker_articulos
    ADD COLUMN IF NOT EXISTS recordar_fecha_etiqueta BOOLEAN NOT NULL DEFAULT FALSE;

-- Encendido inicial exclusivamente en Grana de Sol x 500 g y Grana de Flor x 500 g
UPDATE public.stock_real_consolidado
   SET recordar_fecha_etiqueta = TRUE,
       ultima_actualizacion = NOW()
 WHERE UPPER(BTRIM(articulo_numero)) IN ('GSX500G', 'GDFX500G');

UPDATE public.bunker_articulos
   SET recordar_fecha_etiqueta = TRUE,
       updated_at = NOW()
 WHERE UPPER(BTRIM(articulo_id)) IN ('GSX500G', 'GDFX500G');
