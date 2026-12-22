-- =========================================================================
-- Migracion 48: Hardening RLS de clientes_b2b_invitaciones y RPCs SECURITY DEFINER
-- =========================================================================
-- IMPORTANTE: Ejecutar en FASE 2 del despliegue coordinado (48-72h despues
-- de publicar Backend + Cloudflare Pages b2b-portal), una vez que los
-- navegadores/PWAs hayan actualizado su bundle en cache.
-- Idempotente y segura: NO afecta sesiones activas de clientes en auth.users
-- ni corta el funcionamiento del directorio publico DIR-%.
-- =========================================================================

-- 1. Indice parcial para acelerar revocacion/auditoria de invitaciones vigentes
CREATE INDEX IF NOT EXISTS idx_clientes_b2b_invitaciones_cliente_usado
    ON public.clientes_b2b_invitaciones (cliente_id)
    WHERE usado = FALSE AND token NOT LIKE 'DIR-%';

-- 2. Actualizar obtener_estado_invitacion_b2b excluyendo explicitamente filas DIR-%
CREATE OR REPLACE FUNCTION public.obtener_estado_invitacion_b2b(p_codigo TEXT)
RETURNS TABLE (
    estado TEXT,
    cliente_id TEXT,
    nombre_empresa TEXT,
    expires_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clean TEXT;
    v_inv RECORD;
    v_perfil_activo BOOLEAN := FALSE;
BEGIN
    v_clean := LOWER(TRIM(COALESCE(p_codigo, '')));
    IF v_clean !~ '^[a-f0-9]{6,64}$' OR (LENGTH(v_clean) <> 6 AND LENGTH(v_clean) <> 64) THEN
        RETURN QUERY SELECT 'INEXISTENTE'::TEXT, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ;
        RETURN;
    END IF;

    IF LENGTH(v_clean) = 6 THEN
        SELECT i.cliente_id, i.usado, i.expires_at, i.razon_social
        INTO v_inv
        FROM public.clientes_b2b_invitaciones i
        WHERE i.token NOT LIKE 'DIR-%'
          AND LOWER(i.token) LIKE (v_clean || '%')
        ORDER BY i.created_at DESC
        LIMIT 1;
    ELSE
        SELECT i.cliente_id, i.usado, i.expires_at, i.razon_social
        INTO v_inv
        FROM public.clientes_b2b_invitaciones i
        WHERE i.token NOT LIKE 'DIR-%'
          AND LOWER(i.token) = v_clean
        ORDER BY i.created_at DESC
        LIMIT 1;
    END IF;

    IF NOT FOUND THEN
        RETURN QUERY SELECT 'INEXISTENTE'::TEXT, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ;
        RETURN;
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM public.clientes_b2b_perfiles p
        WHERE p.cliente_id = v_inv.cliente_id
    ) INTO v_perfil_activo;

    IF COALESCE(v_inv.usado, FALSE) = TRUE OR v_perfil_activo THEN
        RETURN QUERY SELECT 'USADO'::TEXT, v_inv.cliente_id, v_inv.razon_social, v_inv.expires_at;
        RETURN;
    END IF;

    IF v_inv.expires_at IS NOT NULL AND v_inv.expires_at <= NOW() THEN
        RETURN QUERY SELECT 'EXPIRADO'::TEXT, v_inv.cliente_id, v_inv.razon_social, v_inv.expires_at;
        RETURN;
    END IF;

    RETURN QUERY SELECT 'ACTIVO'::TEXT, v_inv.cliente_id, v_inv.razon_social, v_inv.expires_at;
END;
$$;

REVOKE ALL ON FUNCTION public.obtener_estado_invitacion_b2b(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.obtener_estado_invitacion_b2b(TEXT) TO anon, authenticated;

-- 3. Nueva RPC segura para validar exclusivamente tokens secretos exactos (6 o 64 hex)
-- No expone email sintetico ni telefono completo; bloquea clientes ya activos.
CREATE OR REPLACE FUNCTION public.validar_invitacion_b2b(p_codigo TEXT)
RETURNS TABLE (
    token TEXT,
    cliente_id TEXT,
    razon_social TEXT,
    email_portal_nombre TEXT,
    expires_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clean TEXT;
    v_inv RECORD;
    v_perfil_activo BOOLEAN := FALSE;
BEGIN
    v_clean := LOWER(TRIM(COALESCE(p_codigo, '')));
    IF v_clean !~ '^[a-f0-9]{6,64}$' OR (LENGTH(v_clean) <> 6 AND LENGTH(v_clean) <> 64) THEN
        RETURN;
    END IF;

    IF LENGTH(v_clean) = 6 THEN
        SELECT i.token, i.cliente_id, i.razon_social, i.email_portal_nombre, i.expires_at, i.usado
        INTO v_inv
        FROM public.clientes_b2b_invitaciones i
        WHERE i.token NOT LIKE 'DIR-%'
          AND i.usado = FALSE
          AND i.expires_at > NOW()
          AND LOWER(i.token) LIKE (v_clean || '%')
        ORDER BY i.created_at DESC
        LIMIT 1;
    ELSE
        SELECT i.token, i.cliente_id, i.razon_social, i.email_portal_nombre, i.expires_at, i.usado
        INTO v_inv
        FROM public.clientes_b2b_invitaciones i
        WHERE i.token NOT LIKE 'DIR-%'
          AND i.usado = FALSE
          AND i.expires_at > NOW()
          AND LOWER(i.token) = v_clean
        ORDER BY i.created_at DESC
        LIMIT 1;
    END IF;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM public.clientes_b2b_perfiles p
        WHERE p.cliente_id = v_inv.cliente_id
    ) INTO v_perfil_activo;

    IF v_perfil_activo THEN
        RETURN;
    END IF;

    RETURN QUERY SELECT
        v_inv.token,
        v_inv.cliente_id,
        v_inv.razon_social,
        v_inv.email_portal_nombre,
        v_inv.expires_at;
END;
$$;

REVOKE ALL ON FUNCTION public.validar_invitacion_b2b(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.validar_invitacion_b2b(TEXT) TO anon, authenticated;

-- 4. Endurecimiento RLS sobre public.clientes_b2b_invitaciones
ALTER TABLE public.clientes_b2b_invitaciones ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Permitir SELECT para anon y authenticated" ON public.clientes_b2b_invitaciones;
DROP POLICY IF EXISTS "Permitir UPDATE para anon y authenticated" ON public.clientes_b2b_invitaciones;
DROP POLICY IF EXISTS "Permitir SELECT directorio DIR para anon y authenticated" ON public.clientes_b2b_invitaciones;

-- Solo lectura publica de filas de directorio (DIR-%), nunca de tokens secretos de invitacion
CREATE POLICY "Permitir SELECT directorio DIR para anon y authenticated"
    ON public.clientes_b2b_invitaciones
    FOR SELECT
    TO anon, authenticated
    USING (token LIKE 'DIR-%');
