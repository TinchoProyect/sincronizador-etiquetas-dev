-- Migración 08: Accesos multi-dispositivo de Gestores (Usuario/Contraseña + Sesión Versionada) y Libreta Multi-Domicilio del Vecino
-- Módulo: Producción / Nodos (:3002)
-- Aditiva e idempotente (IF NOT EXISTS).

ALTER TABLE public.nodos_maestro
    ADD COLUMN IF NOT EXISTS gestor_usuario VARCHAR(80),
    ADD COLUMN IF NOT EXISTS gestor_password_hash TEXT,
    ADD COLUMN IF NOT EXISTS gestor_sesion_version INTEGER NOT NULL DEFAULT 1;

CREATE UNIQUE INDEX IF NOT EXISTS unq_nodos_maestro_gestor_usuario
    ON public.nodos_maestro (LOWER(TRIM(gestor_usuario)))
    WHERE gestor_usuario IS NOT NULL AND TRIM(gestor_usuario) <> '';

ALTER TABLE public.nodos_vecinos
    ADD COLUMN IF NOT EXISTS domicilios_guardados JSONB NOT NULL DEFAULT '[]'::jsonb;
