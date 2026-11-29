-- Migración 44: Bandera B2B "Solicitar cotización" para artículos En Suspenso en LAMDA
-- Orden de despliegue cero-downtime:
--   1) Publicar b2b-portal en Cloudflare Pages (soporta requiere_cotizacion con fallback)
--   2) Ejecutar esta migración en Supabase SQL Editor
--   3) Desplegar backend Google Cloud (main) + recalcular En Suspenso + syncB2BPrecios

ALTER TABLE public.clientes_b2b_catalogo_precios
  ADD COLUMN IF NOT EXISTS requiere_cotizacion BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN public.clientes_b2b_catalogo_precios.requiere_cotizacion IS
  'TRUE cuando la fila activa en LAMDA está En Suspenso (precio $0, margen <= 0% o pérdida neta); el portal B2B oculta el precio, muestra Solicitar cotización y bloquea el carrito a $0.';

CREATE INDEX IF NOT EXISTS idx_b2b_catalogo_requiere_cotizacion
  ON public.clientes_b2b_catalogo_precios (lista_id, articulo_numero)
  WHERE requiere_cotizacion = true;
