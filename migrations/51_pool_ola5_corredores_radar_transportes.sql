-- ============================================================================
-- Migración 51 — Pool Mayorista Ola 5:
--   Directorio Inteligente de Transportes por Corredor + Radar de Fuentes Públicas
--   + Gobernanza de Contactos Aportados por el Productor (APORTADO_POR_PRODUCTOR)
-- Totalmente idempotente. Sin restricciones UNIQUE sobre nombre_normalizado para
-- no bloquear pruebas E2E aisladas con es_prueba_automatizada = TRUE.
-- ============================================================================

ALTER TABLE public.pool_transportistas
    ADD COLUMN IF NOT EXISTS nombre_normalizado VARCHAR(140),
    ADD COLUMN IF NOT EXISTS corredor_codigo VARCHAR(60),
    ADD COLUMN IF NOT EXISTS provincias_origen JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS localidades_origen JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS rol_ruta VARCHAR(40) NOT NULL DEFAULT 'POR_CONFIRMAR',
    ADD COLUMN IF NOT EXISTS deposito_origen_direccion TEXT,
    ADD COLUMN IF NOT EXISTS telefono_fijo_comercial VARCHAR(120),
    ADD COLUMN IF NOT EXISTS sitio_web VARCHAR(240),
    ADD COLUMN IF NOT EXISTS horario_publico VARCHAR(240),
    ADD COLUMN IF NOT EXISTS fuente_publica_url VARCHAR(320),
    ADD COLUMN IF NOT EXISTS origen_dato VARCHAR(40) NOT NULL DEFAULT 'MANUAL_LAMDA',
    ADD COLUMN IF NOT EXISTS contacto_aportado_productor_json JSONB,
    ADD COLUMN IF NOT EXISTS tiene_aporte_pendiente BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS es_prueba_automatizada BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_pool_transp_rol_ruta'
          AND conrelid = 'public.pool_transportistas'::regclass
    ) THEN
        ALTER TABLE public.pool_transportistas
            ADD CONSTRAINT chk_pool_transp_rol_ruta
            CHECK (rol_ruta IN (
                'DIRECTO_A_LA_PLATA',
                'TRONCAL_HASTA_CABECERA_CABA',
                'ULTIMA_MILLA_CABA_LP',
                'MULTIRUTA_NACIONAL',
                'POR_CONFIRMAR'
            ));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_pool_transp_origen_dato'
          AND conrelid = 'public.pool_transportistas'::regclass
    ) THEN
        ALTER TABLE public.pool_transportistas
            ADD CONSTRAINT chk_pool_transp_origen_dato
            CHECK (origen_dato IN (
                'MANUAL_LAMDA',
                'CURADO_PUBLICO',
                'RADAR_IA_APROBADO',
                'APORTADO_POR_PRODUCTOR'
            ));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_pool_eventos_entidad'
          AND conrelid = 'public.pool_eventos_auditoria'::regclass
          AND pg_get_constraintdef(oid) LIKE '%TRANSPORTE%'
    ) THEN
        IF EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'chk_pool_eventos_entidad'
              AND conrelid = 'public.pool_eventos_auditoria'::regclass
        ) THEN
            ALTER TABLE public.pool_eventos_auditoria DROP CONSTRAINT chk_pool_eventos_entidad;
        END IF;
        ALTER TABLE public.pool_eventos_auditoria ADD CONSTRAINT chk_pool_eventos_entidad CHECK (
            entidad_afectada IN (
                'CAMPANA','COTIZACION','ENVIO_TRONCAL','ORDEN','CAJA_QC','LIQUIDACION','TOKEN','COMUNICACION',
                'CONSULTA','REMANENTE','HITO_PAGO','PRODUCTOR_ACUERDO','CUPO_VIAJE',
                'TRAMO_FLETE','VIDRIERA_PRODUCTOR','PILOTO_ACCESO','COMPULSA_FLETE','TRANSPORTE'
            )
        );
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_pool_transp_corredor
    ON public.pool_transportistas (corredor_codigo)
    WHERE activo = TRUE;

CREATE INDEX IF NOT EXISTS idx_pool_transp_nombre_norm
    ON public.pool_transportistas (nombre_normalizado)
    WHERE activo = TRUE;

CREATE INDEX IF NOT EXISTS idx_pool_transp_aporte_pend
    ON public.pool_transportistas (tiene_aporte_pendiente)
    WHERE tiene_aporte_pendiente = TRUE;

-- 1. Marcar eventuales registros sintéticos de pruebas E2E
UPDATE public.pool_transportistas
SET es_prueba_automatizada = TRUE,
    updated_at = NOW()
WHERE es_prueba_automatizada = FALSE
  AND nombre_comercial ~* '(^(test|prueba|dummy|mock)\b|\bola[0-9]\b|e2e|sin\s*nombre)';

-- 2. Fusionar y limpiar duplicados vacíos de "Mostto" preservando FKs
DO $$
DECLARE
    v_mostto_canon_id BIGINT;
    v_dup RECORD;
BEGIN
    SELECT id INTO v_mostto_canon_id
    FROM public.pool_transportistas
    WHERE es_prueba_automatizada = FALSE
      AND (
          LOWER(TRIM(nombre_comercial)) LIKE '%mostto%'
          OR LOWER(TRIM(COALESCE(razon_social, ''))) LIKE '%mostto%'
      )
    ORDER BY
        CASE WHEN LOWER(TRIM(nombre_comercial)) LIKE 'transporte%' OR LOWER(TRIM(nombre_comercial)) LIKE 'mostto log%' THEN 0 ELSE 1 END,
        id ASC
    LIMIT 1;

    IF v_mostto_canon_id IS NOT NULL THEN
        FOR v_dup IN
            SELECT id FROM public.pool_transportistas
            WHERE id <> v_mostto_canon_id
              AND es_prueba_automatizada = FALSE
              AND LOWER(TRIM(nombre_comercial)) IN ('mostto', 'transporte mostto', 'mostto logistica')
              AND COALESCE(telefono_whatsapp, '') = ''
              AND COALESCE(email, '') = ''
        LOOP
            UPDATE public.pool_flete_cotizaciones SET transportista_id = v_mostto_canon_id WHERE transportista_id = v_dup.id;
            UPDATE public.pool_envios_troncales SET transportista_id = v_mostto_canon_id WHERE transportista_id = v_dup.id;
            UPDATE public.pool_flete_tramos SET transportista_id = v_mostto_canon_id WHERE transportista_id = v_dup.id;
            DELETE FROM public.pool_transportistas WHERE id = v_dup.id;
        END LOOP;
    END IF;
END $$;

-- 3. Precarga / enriquecimiento curado del corredor Litoral Entre Ríos ↔ CABA / La Plata
--    y etiquetado de Expreso Cuyo Sur en corredor CUYO
DO $$
DECLARE
    v_id BIGINT;
BEGIN
    -- 3.1 MOSTTO Logística y Transporte (limpia .demo.ar y teléfono ficticio 5493446000002)
    SELECT id INTO v_id
    FROM public.pool_transportistas
    WHERE es_prueba_automatizada = FALSE
      AND (nombre_normalizado = 'mostto' OR LOWER(nombre_comercial) LIKE '%mostto%')
    ORDER BY id ASC
    LIMIT 1;

    IF v_id IS NOT NULL THEN
        UPDATE public.pool_transportistas
        SET nombre_comercial = 'MOSTTO Logística y Transporte',
            razon_social = 'Central de Cargas Mostto Hijos S.R.L.',
            nombre_normalizado = 'mostto',
            corredor_codigo = 'LITORAL_ENTRE_RIOS',
            provincias_origen = '["Entre Ríos"]'::jsonb,
            localidades_origen = '["Gualeguaychú","Concepción del Uruguay","Paraná"]'::jsonb,
            rol_ruta = 'DIRECTO_A_LA_PLATA',
            opera_retiro_planta_origen = TRUE,
            opera_cabecera_intermedia = TRUE,
            direccion_cabecera_intermedia = 'Centro Operativo CABA / GBA',
            llega_puerta_la_plata = TRUE,
            deposito_origen_direccion = 'Parque Industrial Gualeguaychú (RN 14 Km 56, Parc. 10) y Bvd. Montana 1269',
            telefono_fijo_comercial = '03446-427444 / 03446-423909',
            telefono_whatsapp = CASE
                WHEN COALESCE(telefono_whatsapp, '') IN ('', '5493446000002') THEN NULL
                ELSE telefono_whatsapp
            END,
            email = CASE
                WHEN COALESCE(email, '') = '' OR email ILIKE '%.demo.ar%' THEN 'mosttogchu@transportemostto.com.ar'
                ELSE email
            END,
            sitio_web = 'https://mostto.ar',
            fuente_publica_url = 'https://mostto.ar',
            horario_publico = 'Lun a Vie 08:00 a 12:00 y 16:00 a 20:00 hs',
            frecuencia_habitual_texto = 'Salidas diarias Entre Ríos ↔ CABA / GBA',
            zonas_cobertura = 'Gualeguaychú / Entre Ríos ↔ CABA / GBA / La Plata',
            origen_dato = CASE WHEN origen_dato = 'APORTADO_POR_PRODUCTOR' THEN origen_dato ELSE 'CURADO_PUBLICO' END,
            activo = TRUE,
            updated_at = NOW()
        WHERE id = v_id;
    ELSE
        INSERT INTO public.pool_transportistas (
            razon_social, nombre_comercial, nombre_normalizado, corredor_codigo,
            provincias_origen, localidades_origen, rol_ruta,
            opera_retiro_planta_origen, opera_cabecera_intermedia, direccion_cabecera_intermedia,
            llega_puerta_la_plata, deposito_origen_direccion, telefono_fijo_comercial,
            telefono_whatsapp, email, sitio_web, fuente_publica_url, horario_publico,
            frecuencia_habitual_texto, zonas_cobertura, origen_dato, calificacion_base_operativa, activo
        ) VALUES (
            'Central de Cargas Mostto Hijos S.R.L.', 'MOSTTO Logística y Transporte', 'mostto', 'LITORAL_ENTRE_RIOS',
            '["Entre Ríos"]'::jsonb, '["Gualeguaychú","Concepción del Uruguay","Paraná"]'::jsonb, 'DIRECTO_A_LA_PLATA',
            TRUE, TRUE, 'Centro Operativo CABA / GBA',
            TRUE, 'Parque Industrial Gualeguaychú (RN 14 Km 56, Parc. 10) y Bvd. Montana 1269', '03446-427444 / 03446-423909',
            NULL, 'mosttogchu@transportemostto.com.ar', 'https://mostto.ar', 'https://mostto.ar', 'Lun a Vie 08:00 a 12:00 y 16:00 a 20:00 hs',
            'Salidas diarias Entre Ríos ↔ CABA / GBA', 'Gualeguaychú / Entre Ríos ↔ CABA / GBA / La Plata', 'CURADO_PUBLICO', 4.60, TRUE
        );
    END IF;

    -- 3.2 Transportes Bogdan (La Cordial) — CTC Villa Soldati
    SELECT id INTO v_id
    FROM public.pool_transportistas
    WHERE es_prueba_automatizada = FALSE
      AND (nombre_normalizado = 'bogdan' OR LOWER(nombre_comercial) LIKE '%bogdan%')
    ORDER BY id ASC
    LIMIT 1;

    IF v_id IS NULL THEN
        INSERT INTO public.pool_transportistas (
            razon_social, nombre_comercial, nombre_normalizado, corredor_codigo,
            provincias_origen, localidades_origen, rol_ruta,
            opera_retiro_planta_origen, opera_cabecera_intermedia, direccion_cabecera_intermedia,
            llega_puerta_la_plata, deposito_origen_direccion, telefono_fijo_comercial,
            telefono_whatsapp, email, sitio_web, fuente_publica_url, horario_publico,
            frecuencia_habitual_texto, zonas_cobertura, origen_dato, calificacion_base_operativa, activo
        ) VALUES (
            'Transportes Bogdan S.R.L.', 'Transportes Bogdan (La Cordial)', 'bogdan', 'LITORAL_ENTRE_RIOS',
            '["Entre Ríos"]'::jsonb, '["Gualeguaychú","Gualeguay"]'::jsonb, 'TRONCAL_HASTA_CABECERA_CABA',
            TRUE, TRUE, 'CTC Villa Soldati (Pergamino 3751, Nave B, Mód. 43, CABA)',
            FALSE, 'Bvd. Montana 1120, Gualeguaychú', '03446-541270 / Central 03444-425847',
            '5493444502244', NULL, 'https://transportesbogdan.com.ar', 'https://transportesbogdan.com.ar',
            'Gualeguaychú: Lun-Vie 08-12 y 16-19 hs · CTC Soldati: Lun-Vie 08-16 hs',
            'Diaria Gualeguaychú → CTC Villa Soldati (CABA)', 'Gualeguaychú / Gualeguay ↔ CTC Villa Soldati (CABA)',
            'CURADO_PUBLICO', 4.50, TRUE
        );
    END IF;

    -- 3.3 Transportes Cruz del Sur (Suc. Gualeguaychú)
    SELECT id INTO v_id
    FROM public.pool_transportistas
    WHERE es_prueba_automatizada = FALSE
      AND (nombre_normalizado = 'cruzdelsur' OR LOWER(nombre_comercial) LIKE '%cruz del sur%')
    ORDER BY id ASC
    LIMIT 1;

    IF v_id IS NULL THEN
        INSERT INTO public.pool_transportistas (
            razon_social, nombre_comercial, nombre_normalizado, corredor_codigo,
            provincias_origen, localidades_origen, rol_ruta,
            opera_retiro_planta_origen, opera_cabecera_intermedia, direccion_cabecera_intermedia,
            llega_puerta_la_plata, deposito_origen_direccion, telefono_fijo_comercial,
            telefono_whatsapp, email, sitio_web, fuente_publica_url, horario_publico,
            frecuencia_habitual_texto, zonas_cobertura, origen_dato, calificacion_base_operativa, activo
        ) VALUES (
            'Transportes Cruz del Sur S.A.', 'Transportes Cruz del Sur (Suc. Gualeguaychú)', 'cruzdelsur', 'NACIONAL',
            '["Entre Ríos","Mendoza","San Juan","Córdoba","Río Negro","Neuquén"]'::jsonb, '["Gualeguaychú"]'::jsonb, 'MULTIRUTA_NACIONAL',
            TRUE, TRUE, 'Centro Operativo Buenos Aires',
            TRUE, 'Bvd. Jurado 458, Gualeguaychú', NULL,
            NULL, NULL, 'https://www.cruzdelsur.com', 'https://www.cruzdelsur.com',
            NULL,
            'Cargas generales y pallets a Buenos Aires y La Plata', 'Red Nacional · Suc. Gualeguaychú ↔ Buenos Aires / La Plata',
            'CURADO_PUBLICO', 4.55, TRUE
        );
    END IF;

    -- 3.4 Expreso LM
    SELECT id INTO v_id
    FROM public.pool_transportistas
    WHERE es_prueba_automatizada = FALSE
      AND (nombre_normalizado = 'lm' OR LOWER(nombre_comercial) LIKE '%expreso lm%')
    ORDER BY id ASC
    LIMIT 1;

    IF v_id IS NULL THEN
        INSERT INTO public.pool_transportistas (
            razon_social, nombre_comercial, nombre_normalizado, corredor_codigo,
            provincias_origen, localidades_origen, rol_ruta,
            opera_retiro_planta_origen, opera_cabecera_intermedia, direccion_cabecera_intermedia,
            llega_puerta_la_plata, deposito_origen_direccion, telefono_fijo_comercial,
            telefono_whatsapp, email, sitio_web, fuente_publica_url, horario_publico,
            frecuencia_habitual_texto, zonas_cobertura, origen_dato, calificacion_base_operativa, activo
        ) VALUES (
            'Expreso LM Logística', 'Expreso LM', 'lm', 'LITORAL_ENTRE_RIOS',
            '["Entre Ríos"]'::jsonb, '["Gualeguaychú"]'::jsonb, 'TRONCAL_HASTA_CABECERA_CABA',
            TRUE, TRUE, 'Cabecera CABA',
            FALSE, 'Gral. Artigas y Lisandro de la Torre, Gualeguaychú', NULL,
            NULL, NULL, 'https://expresolm.com.ar', 'https://expresolm.com.ar',
            NULL,
            'Cargas generales y pesadas Entre Ríos ↔ Buenos Aires', 'Gualeguaychú / Entre Ríos ↔ Cabecera CABA',
            'CURADO_PUBLICO', 4.40, TRUE
        );
    END IF;

    -- 3.5 Etiquetar Expreso Cuyo Sur en corredor CUYO
    UPDATE public.pool_transportistas
    SET corredor_codigo = 'CUYO',
        provincias_origen = '["San Juan","Mendoza"]'::jsonb,
        localidades_origen = '["Pocito","San Juan","Mendoza"]'::jsonb,
        nombre_normalizado = 'cuyosur',
        rol_ruta = CASE WHEN rol_ruta = 'POR_CONFIRMAR' THEN 'DIRECTO_A_LA_PLATA' ELSE rol_ruta END,
        llega_puerta_la_plata = TRUE,
        updated_at = NOW()
    WHERE es_prueba_automatizada = FALSE
      AND LOWER(nombre_comercial) LIKE '%cuyo sur%';
END $$;

-- 4. Normalizar nombre_normalizado restante básico si hubiera otros registros activos
UPDATE public.pool_transportistas
SET nombre_normalizado = LOWER(REGEXP_REPLACE(
    REGEXP_REPLACE(COALESCE(nombre_comercial, ''), '\m(transporte|transportes|expreso|logistica|logística|cargas|s\.?r\.?l\.?|s\.?a\.?|s\.?a\.?s\.?)\M', '', 'gi'),
    '[^a-zA-Z0-9]+', '', 'g'
))
WHERE COALESCE(nombre_normalizado, '') = '';
