-- Migración 18: Facturación B2C Marca Blanca para Pedidos de Nodos (NL-*)
-- Agrega trazabilidad de pedido/nodo, snapshots inmutables de receptor y emisor Marca Blanca en factura_facturas,
-- y vínculo directo factura_id en nodos_pedidos_vecinos.
-- 100% aditiva, idempotente y libre de bloqueos riesgosos.

ALTER TABLE public.factura_facturas
    ADD COLUMN IF NOT EXISTS pedido_nodo_id INTEGER NULL,
    ADD COLUMN IF NOT EXISTS nodo_id INTEGER NULL,
    ADD COLUMN IF NOT EXISTS es_venta_nodo_b2c BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS receptor_snapshot_json JSONB NULL,
    ADD COLUMN IF NOT EXISTS emisor_nodo_snapshot_json JSONB NULL;

CREATE INDEX IF NOT EXISTS idx_factura_facturas_pedido_nodo
    ON public.factura_facturas (pedido_nodo_id)
    WHERE pedido_nodo_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_factura_facturas_nodo_b2c
    ON public.factura_facturas (nodo_id)
    WHERE es_venta_nodo_b2c = true;

ALTER TABLE public.nodos_pedidos_vecinos
    ADD COLUMN IF NOT EXISTS factura_id INTEGER NULL;

CREATE INDEX IF NOT EXISTS idx_nodos_pedidos_vecinos_factura_id
    ON public.nodos_pedidos_vecinos (factura_id)
    WHERE factura_id IS NOT NULL;
