-- =========================================================================
-- Migracion 47: Condicion frente al IVA en Perfiles B2B y Lookup Seguro de Invitaciones
-- (Aditiva e Idempotente: segura sobre Supabase Produccion sin cortar sesiones)
-- =========================================================================

-- 1. Condicion frente al IVA sincronizada desde bunker_clientes / clientes
ALTER TABLE public.clientes_b2b_perfiles
    ADD COLUMN IF NOT EXISTS condicion_iva TEXT DEFAULT NULL;

COMMENT ON COLUMN public.clientes_b2b_perfiles.condicion_iva IS
    'Condicion fiscal del cliente (Responsable Inscripto, Monotributo, Consumidor Final, Exento) para definir la vista por defecto Con/Sin IVA.';

-- 2. Consulta publica minima de estado de token (?t=<6chars> o 64 chars)
-- Nunca expone emails sinteticos, telefonos ni el token completo cuando esta usado/expirado.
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
    IF v_clean !~ '^[a-f0-9]{6,64}$' THEN
        RETURN QUERY SELECT 'INEXISTENTE'::TEXT, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ;
        RETURN;
    END IF;

    IF LENGTH(v_clean) = 6 THEN
        SELECT i.cliente_id, i.usado, i.expires_at, i.razon_social
        INTO v_inv
        FROM public.clientes_b2b_invitaciones i
        WHERE LOWER(i.token) LIKE (v_clean || '%')
        ORDER BY i.created_at DESC
        LIMIT 1;
    ELSE
        SELECT i.cliente_id, i.usado, i.expires_at, i.razon_social
        INTO v_inv
        FROM public.clientes_b2b_invitaciones i
        WHERE LOWER(i.token) = v_clean
        ORDER BY i.created_at DESC
        LIMIT 1;
    END IF;

    IF NOT FOUND THEN
        RETURN QUERY SELECT 'INEXISTENTE'::TEXT, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ;
        RETURN;
    END IF;

    -- Verificar tambien si el cliente ya tiene perfil activo aunque esa invitacion antigua figurara sin consumir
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
