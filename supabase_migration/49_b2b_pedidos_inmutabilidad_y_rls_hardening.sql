-- =====================================================================
-- Migración 49: Inmutabilidad de Pedidos B2B avanzados + Hardening RLS
-- Proyecto: Portal de Clientes B2B — Sistema LAMDA
-- Objetivos:
--   1. Agregar columnas `bloqueado_edicion` y `reemplaza_pedido_id`.
--   2. Backfill de `bloqueado_edicion = true` en pedidos facturados o avanzados.
--   3. Eliminar las políticas permisivas `UPDATE USING (true)` de Migración 17
--      en cabecera e ítems.
--   4. Reemplazar por políticas RLS acotadas + triggers BEFORE UPDATE de
--      defensa en profundidad (preservando convivencia con QR/PWA viejas).
--   5. Publicar 3 RPCs SECURITY DEFINER (`SET search_path = ''`):
--      - b2b_reemplazar_pedido_portal (authenticated, atómico)
--      - b2b_registrar_recepcion_qr (anon, authenticated)
--      - b2b_registrar_reclamo_qr (anon, authenticated)
-- =====================================================================

-- 1. Columnas e índice parcial
ALTER TABLE public.clientes_b2b_pedidos_cabecera
    ADD COLUMN IF NOT EXISTS bloqueado_edicion BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.clientes_b2b_pedidos_cabecera
    ADD COLUMN IF NOT EXISTS reemplaza_pedido_id UUID NULL
    REFERENCES public.clientes_b2b_pedidos_cabecera(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_pedidos_b2b_reemplaza_pedido_id
    ON public.clientes_b2b_pedidos_cabecera(reemplaza_pedido_id)
    WHERE reemplaza_pedido_id IS NOT NULL;

-- Backfill idempotente de pedidos ya facturados o avanzados
UPDATE public.clientes_b2b_pedidos_cabecera
   SET bloqueado_edicion = true
 WHERE bloqueado_edicion = false
   AND (
       COALESCE(facturado, false) = true
       OR estado IN (
           'En Proceso',
           'Listo para Entregar',
           'Listo para retirar',
           'En ruta',
           'Entregado',
           'Reclamado'
       )
   );

-- 2. Eliminar políticas UPDATE permisivas y políticas redundantes anteriores
DROP POLICY IF EXISTS "Permitir actualizacion publica de recepcion por UUID" ON public.clientes_b2b_pedidos_cabecera;
DROP POLICY IF EXISTS "Permitir actualizacion anonima de recepcion por UUID" ON public.clientes_b2b_pedidos_cabecera;
DROP POLICY IF EXISTS "Permitir actualizacion autenticada de recepcion por UUID" ON public.clientes_b2b_pedidos_cabecera;
DROP POLICY IF EXISTS "Clientes pueden modificar sus propios pedidos en borrador" ON public.clientes_b2b_pedidos_cabecera;
DROP POLICY IF EXISTS "Clientes pueden modificar sus propios pedidos en borrador o pen" ON public.clientes_b2b_pedidos_cabecera;
DROP POLICY IF EXISTS "Clientes pueden modificar sus propios pedidos en borrador o pendientes de facturar" ON public.clientes_b2b_pedidos_cabecera;
DROP POLICY IF EXISTS "Clientes pueden modificar sus propios pedidos editables" ON public.clientes_b2b_pedidos_cabecera;
DROP POLICY IF EXISTS "Recepcion QR compatible solo entrega o reclamo" ON public.clientes_b2b_pedidos_cabecera;

-- 2.a Política estricta para clientes autenticados (solo pedidos aún editables)
CREATE POLICY "Clientes pueden modificar sus propios pedidos editables"
    ON public.clientes_b2b_pedidos_cabecera
    FOR UPDATE
    TO authenticated
    USING (
        cliente_id = ((select auth.jwt()) -> 'app_metadata' ->> 'cliente_id')
        AND (
            ((select auth.jwt()) -> 'app_metadata' ->> 'rol') = 'Dueno'
            OR ((select auth.jwt()) -> 'app_metadata' -> 'permisos') ? 'compras'
        )
        AND estado IN ('Borrador', 'Pendiente', 'En Preparacion', 'Standby', 'Archivado')
        AND COALESCE(facturado, false) = false
        AND COALESCE(bloqueado_edicion, false) = false
    )
    WITH CHECK (
        cliente_id = ((select auth.jwt()) -> 'app_metadata' ->> 'cliente_id')
        AND (
            ((select auth.jwt()) -> 'app_metadata' ->> 'rol') = 'Dueno'
            OR ((select auth.jwt()) -> 'app_metadata' -> 'permisos') ? 'compras'
        )
        AND estado IN ('Borrador', 'Pendiente', 'En Preparacion', 'Standby', 'Archivado', 'CANCELLED', 'Cancelado')
        AND COALESCE(facturado, false) = false
        AND COALESCE(bloqueado_edicion, false) = false
    );

-- 2.b Política transicional segura para pestañas viejas de RecepcionPedido por QR
-- (jamás permite CANCELLED ni mutar montos/ítems; reforzada por trigger BEFORE UPDATE)
CREATE POLICY "Recepcion QR compatible solo entrega o reclamo"
    ON public.clientes_b2b_pedidos_cabecera
    FOR UPDATE
    TO anon, authenticated
    USING (
        estado IN ('Listo para Entregar', 'Listo para retirar', 'En ruta', 'Entregado')
    )
    WITH CHECK (
        estado IN ('Entregado', 'Reclamado')
        AND recibido_por_nombre IS NOT NULL
        AND length(trim(recibido_por_nombre)) > 0
    );

-- 2.c Ítems: eliminar USING (true) y acotar compatibilidad QR a auditoría de pedidos despachables
DROP POLICY IF EXISTS "Permitir actualizacion anonima de items por UUID" ON public.clientes_b2b_pedidos_items;
DROP POLICY IF EXISTS "Recepcion QR compatible items solo auditoria" ON public.clientes_b2b_pedidos_items;

CREATE POLICY "Recepcion QR compatible items solo auditoria"
    ON public.clientes_b2b_pedidos_items
    FOR UPDATE
    TO anon, authenticated
    USING (
        EXISTS (
            SELECT 1
              FROM public.clientes_b2b_pedidos_cabecera c
             WHERE c.id = clientes_b2b_pedidos_items.pedido_id
               AND c.estado IN ('Listo para Entregar', 'Listo para retirar', 'En ruta', 'Entregado', 'Reclamado')
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1
              FROM public.clientes_b2b_pedidos_cabecera c
             WHERE c.id = clientes_b2b_pedidos_items.pedido_id
               AND c.estado IN ('Listo para Entregar', 'Listo para retirar', 'En ruta', 'Entregado', 'Reclamado')
        )
    );

-- 3. Triggers BEFORE UPDATE de defensa en profundidad
CREATE OR REPLACE FUNCTION public.fn_b2b_pedidos_cabecera_inmutabilidad()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    v_jwt_role text;
    v_es_servicio boolean;
    v_es_recepcion_qr boolean;
BEGIN
    -- Mantener updated_at siempre fresco si el UPDATE no envió uno nuevo
    IF NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
        NEW.updated_at := pg_catalog.now();
    END IF;

    v_jwt_role := COALESCE(pg_catalog.current_setting('request.jwt.claim.role', true), '');
    IF v_jwt_role = '' THEN
        BEGIN
            v_jwt_role := COALESCE((NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'), '');
        EXCEPTION WHEN OTHERS THEN
            v_jwt_role := '';
        END;
    END IF;

    v_es_servicio := (
        current_user IN ('postgres', 'supabase_admin', 'service_role')
        OR v_jwt_role = 'service_role'
        OR COALESCE(pg_catalog.current_setting('app.b2b_rpc_bypass', true), '') = 'on'
    );

    IF v_es_servicio THEN
        RETURN NEW;
    END IF;

    -- Ningún rol no-servicio puede alterar campos de autoridad del backend
    IF NEW.cliente_id IS DISTINCT FROM OLD.cliente_id
       OR NEW.facturado IS DISTINCT FROM OLD.facturado
       OR NEW.bloqueado_edicion IS DISTINCT FROM OLD.bloqueado_edicion
       OR NEW.entregado_chofer_nombre IS DISTINCT FROM OLD.entregado_chofer_nombre
       OR NEW.entregado_chofer_fecha IS DISTINCT FROM OLD.entregado_chofer_fecha
       OR NEW.reemplaza_pedido_id IS DISTINCT FROM OLD.reemplaza_pedido_id
    THEN
        RAISE EXCEPTION 'PEDIDO_BLOQUEADO_INMUTABLE: no se pueden modificar campos protegidos del pedido.'
            USING ERRCODE = 'P0001';
    END IF;

    -- Si el pedido ya está facturado, bloqueado por depósito o fuera de estados editables:
    -- únicamente admitir actualización pura de recepción o reclamo por QR.
    IF COALESCE(OLD.facturado, false) = true
       OR COALESCE(OLD.bloqueado_edicion, false) = true
       OR OLD.estado NOT IN ('Borrador', 'Pendiente', 'En Preparacion', 'Standby', 'Archivado')
    THEN
        v_es_recepcion_qr := (
            OLD.estado IN ('Listo para Entregar', 'Listo para retirar', 'En ruta', 'Entregado')
            AND NEW.estado IN ('Entregado', 'Reclamado')
            AND NEW.recibido_por_nombre IS NOT NULL
            AND pg_catalog.length(pg_catalog.btrim(NEW.recibido_por_nombre)) > 0
            AND NEW.subtotal IS NOT DISTINCT FROM OLD.subtotal
            AND NEW.descuento IS NOT DISTINCT FROM OLD.descuento
            AND NEW.iva IS NOT DISTINCT FROM OLD.iva
            AND NEW.total IS NOT DISTINCT FROM OLD.total
            AND NEW.observaciones IS NOT DISTINCT FROM OLD.observaciones
            AND NEW.es_edicion IS NOT DISTINCT FROM OLD.es_edicion
            AND NEW.fecha_pedido IS NOT DISTINCT FROM OLD.fecha_pedido
            AND NEW.sync_mensaje IS NOT DISTINCT FROM OLD.sync_mensaje
        );

        IF NOT v_es_recepcion_qr THEN
            RAISE EXCEPTION 'PEDIDO_BLOQUEADO_INMUTABLE: el pedido ya avanzó en preparación o está aprobado y no puede modificarse ni cancelarse.'
                USING ERRCODE = 'P0001';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_b2b_pedidos_cabecera_inmutabilidad ON public.clientes_b2b_pedidos_cabecera;
CREATE TRIGGER trg_b2b_pedidos_cabecera_inmutabilidad
    BEFORE UPDATE ON public.clientes_b2b_pedidos_cabecera
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_b2b_pedidos_cabecera_inmutabilidad();

CREATE OR REPLACE FUNCTION public.fn_b2b_pedidos_items_inmutabilidad()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    v_jwt_role text;
    v_es_servicio boolean;
    v_estado_padre text;
    v_facturado_padre boolean;
    v_bloqueado_padre boolean;
BEGIN
    v_jwt_role := COALESCE(pg_catalog.current_setting('request.jwt.claim.role', true), '');
    IF v_jwt_role = '' THEN
        BEGIN
            v_jwt_role := COALESCE((NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'), '');
        EXCEPTION WHEN OTHERS THEN
            v_jwt_role := '';
        END;
    END IF;

    v_es_servicio := (
        current_user IN ('postgres', 'supabase_admin', 'service_role')
        OR v_jwt_role = 'service_role'
        OR COALESCE(pg_catalog.current_setting('app.b2b_rpc_bypass', true), '') = 'on'
    );

    IF v_es_servicio THEN
        RETURN NEW;
    END IF;

    SELECT c.estado, COALESCE(c.facturado, false), COALESCE(c.bloqueado_edicion, false)
      INTO v_estado_padre, v_facturado_padre, v_bloqueado_padre
      FROM public.clientes_b2b_pedidos_cabecera c
     WHERE c.id = OLD.pedido_id;

    IF v_estado_padre IS DISTINCT FROM 'Borrador'
       OR v_facturado_padre = true
       OR v_bloqueado_padre = true
    THEN
        IF NEW.pedido_id IS DISTINCT FROM OLD.pedido_id
           OR NEW.producto_codigo IS DISTINCT FROM OLD.producto_codigo
           OR NEW.producto_descripcion IS DISTINCT FROM OLD.producto_descripcion
           OR NEW.cantidad IS DISTINCT FROM OLD.cantidad
           OR NEW.precio_unitario IS DISTINCT FROM OLD.precio_unitario
           OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
        THEN
            RAISE EXCEPTION 'PEDIDO_BLOQUEADO_INMUTABLE: no se pueden alterar artículos ni precios de un pedido confirmado.'
                USING ERRCODE = 'P0001';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_b2b_pedidos_items_inmutabilidad ON public.clientes_b2b_pedidos_items;
CREATE TRIGGER trg_b2b_pedidos_items_inmutabilidad
    BEFORE UPDATE ON public.clientes_b2b_pedidos_items
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_b2b_pedidos_items_inmutabilidad();

-- 4. RPC atómico de reemplazo en edición (solo authenticated)
CREATE OR REPLACE FUNCTION public.b2b_reemplazar_pedido_portal(
    p_pedido_anterior_id uuid,
    p_subtotal numeric,
    p_descuento numeric,
    p_total numeric,
    p_observaciones text,
    p_sync_mensaje text,
    p_items jsonb
)
RETURNS public.clientes_b2b_pedidos_cabecera
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_jwt jsonb;
    v_cliente_id text;
    v_rol text;
    v_permisos jsonb;
    v_prev public.clientes_b2b_pedidos_cabecera%ROWTYPE;
    v_new public.clientes_b2b_pedidos_cabecera%ROWTYPE;
    v_item jsonb;
BEGIN
    v_jwt := COALESCE(auth.jwt(), '{}'::jsonb);
    v_cliente_id := NULLIF(pg_catalog.btrim(COALESCE(v_jwt -> 'app_metadata' ->> 'cliente_id', '')), '');
    v_rol := COALESCE(v_jwt -> 'app_metadata' ->> 'rol', '');
    v_permisos := COALESCE(v_jwt -> 'app_metadata' -> 'permisos', '[]'::jsonb);

    IF v_cliente_id IS NULL OR (v_rol <> 'Dueno' AND NOT (v_permisos ? 'compras')) THEN
        RAISE EXCEPTION 'NO_AUTORIZADO: el usuario no tiene permisos de compra para reemplazar pedidos.'
            USING ERRCODE = '42501';
    END IF;

    IF p_items IS NULL OR pg_catalog.jsonb_typeof(p_items) <> 'array' OR pg_catalog.jsonb_array_length(p_items) = 0 THEN
        RAISE EXCEPTION 'ITEMS_INVALIDOS: debe enviar al menos un artículo para reemplazar el pedido.'
            USING ERRCODE = '22023';
    END IF;

    -- Bloqueo pesimista sobre el pedido original para impedir condiciones de carrera
    SELECT *
      INTO v_prev
      FROM public.clientes_b2b_pedidos_cabecera
     WHERE id = p_pedido_anterior_id
     FOR UPDATE;

    IF NOT FOUND OR v_prev.cliente_id IS DISTINCT FROM v_cliente_id THEN
        RAISE EXCEPTION 'PEDIDO_NO_ENCONTRADO: no se encontró el pedido original para editar.'
            USING ERRCODE = 'P0002';
    END IF;

    IF COALESCE(v_prev.facturado, false) = true
       OR COALESCE(v_prev.bloqueado_edicion, false) = true
       OR v_prev.estado NOT IN ('Borrador', 'Pendiente', 'En Preparacion', 'Standby', 'Archivado')
    THEN
        RAISE EXCEPTION 'PEDIDO_BLOQUEADO_INMUTABLE: el pedido original ya avanzó en preparación o fue aprobado y no puede reemplazarse.'
            USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_catalog.set_config('app.b2b_rpc_bypass', 'on', true);

    INSERT INTO public.clientes_b2b_pedidos_cabecera (
        cliente_id,
        subtotal,
        descuento,
        total,
        observaciones,
        estado,
        sync_estado,
        sync_mensaje,
        es_edicion,
        reemplaza_pedido_id,
        bloqueado_edicion
    ) VALUES (
        v_cliente_id,
        COALESCE(p_subtotal, 0),
        COALESCE(p_descuento, 0),
        COALESCE(p_total, 0),
        p_observaciones,
        'Borrador',
        'Pendiente',
        p_sync_mensaje,
        true,
        p_pedido_anterior_id,
        false
    )
    RETURNING * INTO v_new;

    FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(p_items)
    LOOP
        INSERT INTO public.clientes_b2b_pedidos_items (
            pedido_id,
            producto_codigo,
            producto_descripcion,
            cantidad,
            precio_unitario,
            subtotal
        ) VALUES (
            v_new.id,
            COALESCE(v_item ->> 'producto_codigo', ''),
            COALESCE(v_item ->> 'producto_descripcion', ''),
            COALESCE((v_item ->> 'cantidad')::numeric, 0),
            COALESCE((v_item ->> 'precio_unitario')::numeric, 0),
            COALESCE((v_item ->> 'subtotal')::numeric, 0)
        );
    END LOOP;

    UPDATE public.clientes_b2b_pedidos_cabecera
       SET estado = 'CANCELLED',
           updated_at = pg_catalog.now()
     WHERE id = p_pedido_anterior_id;

    PERFORM pg_catalog.set_config('app.b2b_rpc_bypass', 'off', true);

    RETURN v_new;
END;
$$;

REVOKE ALL ON FUNCTION public.b2b_reemplazar_pedido_portal(uuid, numeric, numeric, numeric, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.b2b_reemplazar_pedido_portal(uuid, numeric, numeric, numeric, text, text, jsonb) TO authenticated;

-- 5. RPC de recepción física por QR (anon + authenticated)
CREATE OR REPLACE FUNCTION public.b2b_registrar_recepcion_qr(
    p_pedido_id uuid,
    p_nombre text,
    p_apellido text DEFAULT NULL,
    p_telefono text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_nombre_limpio text;
    v_pedido public.clientes_b2b_pedidos_cabecera%ROWTYPE;
BEGIN
    v_nombre_limpio := pg_catalog.btrim(COALESCE(p_nombre, ''));
    IF v_nombre_limpio = '' THEN
        RAISE EXCEPTION 'NOMBRE_REQUERIDO: el nombre de quien recibe es obligatorio.'
            USING ERRCODE = '22023';
    END IF;

    SELECT *
      INTO v_pedido
      FROM public.clientes_b2b_pedidos_cabecera
     WHERE id = p_pedido_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'PEDIDO_NO_ENCONTRADO: remito no encontrado.'
            USING ERRCODE = 'P0002';
    END IF;

    IF v_pedido.estado IN ('Borrador', 'CANCELLED', 'Cancelado', 'Eliminado') THEN
        RAISE EXCEPTION 'ESTADO_NO_ELEGIBLE: no se puede registrar recepción sobre un pedido en estado %.', v_pedido.estado
            USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_catalog.set_config('app.b2b_rpc_bypass', 'on', true);

    UPDATE public.clientes_b2b_pedidos_cabecera
       SET estado = 'Entregado',
           recibido_por_nombre = v_nombre_limpio,
           recibido_por_apellido = NULLIF(pg_catalog.btrim(COALESCE(p_apellido, '')), ''),
           recibido_por_telefono = NULLIF(pg_catalog.btrim(COALESCE(p_telefono, '')), ''),
           recibido_fecha = pg_catalog.now(),
           updated_at = pg_catalog.now()
     WHERE id = p_pedido_id;

    PERFORM pg_catalog.set_config('app.b2b_rpc_bypass', 'off', true);

    RETURN pg_catalog.jsonb_build_object(
        'ok', true,
        'id', p_pedido_id,
        'estado', 'Entregado'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.b2b_registrar_recepcion_qr(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.b2b_registrar_recepcion_qr(uuid, text, text, text) TO anon, authenticated;

-- 6. RPC de reclamo / auditoría en recepción por QR (anon + authenticated)
CREATE OR REPLACE FUNCTION public.b2b_registrar_reclamo_qr(
    p_pedido_id uuid,
    p_nombre text,
    p_apellido text DEFAULT NULL,
    p_telefono text DEFAULT NULL,
    p_motivo text DEFAULT 'Reclamo',
    p_foto_1 text DEFAULT NULL,
    p_foto_2 text DEFAULT NULL,
    p_comentarios text DEFAULT NULL,
    p_items jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_nombre_limpio text;
    v_pedido public.clientes_b2b_pedidos_cabecera%ROWTYPE;
    v_item jsonb;
    v_items_actualizados integer := 0;
BEGIN
    v_nombre_limpio := pg_catalog.btrim(COALESCE(p_nombre, ''));
    IF v_nombre_limpio = '' THEN
        RAISE EXCEPTION 'NOMBRE_REQUERIDO: el nombre de quien recibe es obligatorio.'
            USING ERRCODE = '22023';
    END IF;

    SELECT *
      INTO v_pedido
      FROM public.clientes_b2b_pedidos_cabecera
     WHERE id = p_pedido_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'PEDIDO_NO_ENCONTRADO: remito no encontrado.'
            USING ERRCODE = 'P0002';
    END IF;

    IF v_pedido.estado IN ('Borrador', 'CANCELLED', 'Cancelado', 'Eliminado') THEN
        RAISE EXCEPTION 'ESTADO_NO_ELEGIBLE: no se puede registrar reclamo sobre un pedido en estado %.', v_pedido.estado
            USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_catalog.set_config('app.b2b_rpc_bypass', 'on', true);

    UPDATE public.clientes_b2b_pedidos_cabecera
       SET estado = 'Reclamado',
           recibido_por_nombre = v_nombre_limpio,
           recibido_por_apellido = NULLIF(pg_catalog.btrim(COALESCE(p_apellido, '')), ''),
           recibido_por_telefono = NULLIF(pg_catalog.btrim(COALESCE(p_telefono, '')), ''),
           recibido_fecha = pg_catalog.now(),
           motivo_reclamo_recepcion = COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_motivo, '')), ''), 'Reclamo'),
           foto_reclamo_1 = p_foto_1,
           foto_reclamo_2 = p_foto_2,
           comentarios_recepcion = NULLIF(pg_catalog.btrim(COALESCE(p_comentarios, '')), ''),
           reclamado_fecha = pg_catalog.now(),
           sync_estado = 'Pendiente',
           updated_at = pg_catalog.now()
     WHERE id = p_pedido_id;

    IF p_items IS NOT NULL AND pg_catalog.jsonb_typeof(p_items) = 'array' THEN
        FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(p_items)
        LOOP
            IF (v_item ->> 'id') IS NOT NULL AND pg_catalog.btrim(v_item ->> 'id') <> '' THEN
                UPDATE public.clientes_b2b_pedidos_items
                   SET cantidad_recibida = (v_item ->> 'cantidad_recibida')::numeric,
                       motivo_incidencia = NULLIF(pg_catalog.btrim(COALESCE(v_item ->> 'motivo_incidencia', '')), ''),
                       comentarios = NULLIF(pg_catalog.btrim(COALESCE(v_item ->> 'comentarios', '')), '')
                 WHERE id = (v_item ->> 'id')::uuid
                   AND pedido_id = p_pedido_id;
                v_items_actualizados := v_items_actualizados + 1;
            END IF;
        END LOOP;
    END IF;

    PERFORM pg_catalog.set_config('app.b2b_rpc_bypass', 'off', true);

    RETURN pg_catalog.jsonb_build_object(
        'ok', true,
        'id', p_pedido_id,
        'estado', 'Reclamado',
        'items_actualizados', v_items_actualizados
    );
END;
$$;

REVOKE ALL ON FUNCTION public.b2b_registrar_reclamo_qr(uuid, text, text, text, text, text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.b2b_registrar_reclamo_qr(uuid, text, text, text, text, text, text, text, jsonb) TO anon, authenticated;
