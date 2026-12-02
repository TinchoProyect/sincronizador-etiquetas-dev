'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 6 — INCIDENCIAS PARAMÉTRICAS, ETIQUETA Y MARGEN PERSONALIZADO
 * ============================================================================
 * - Incorpora en `public.nodos_articulos_catalogo`:
 *   - `modalidad_operativa` (`FRACCIONADO_PLANTA` | `ENVASADO_ORIGEN`)
 *   - `merma_fraccionamiento_pct`, `merma_personalizada`
 *   - `costo_etiqueta_aplicado`, `segundos_personalizados`
 *   - Normalización de tarifas históricas inactivas hacia la tarifa activa del colaborador.
 * - Incorpora en `public.nodos_ofertas_gestor`:
 *   - `margen_personalizado BOOLEAN NOT NULL DEFAULT false` con backfill seguro >= 0.50% de desvío.
 * - Registra el insumo oficial `Etiqueta Térmica Zebra (unidad)` en `public.ingredientes`
 *   y su FK `insumo_etiqueta_default_id` en `public.nodos_configuracion_canal`.
 * - Crea y siembra idempotentemente `public.nodos_reglas_incidencias`.
 * - 100% fast-path read-only cuando ya está aplicado (cero DDL en hot paths HTTP).
 */

const COLS_NAC_ETAPA6 = [
    'modalidad_operativa',
    'merma_fraccionamiento_pct',
    'merma_personalizada',
    'costo_etiqueta_aplicado',
    'segundos_personalizados',
    'nombre_vidriera_base'
];

const INDICES_ETAPA6 = [
    'unq_nri_regla_unica',
    'idx_nri_familia_activo'
];

async function esquemaEtapa6YaAplicado(client) {
    const res = await client.query(
        `SELECT
            (to_regclass('public.nodos_reglas_incidencias') IS NOT NULL) AS tabla_nri_ok,
            (
                SELECT COUNT(*)::int
                FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND table_name = 'nodos_articulos_catalogo'
                  AND column_name = ANY($1::text[])
            ) AS cols_nac_cnt,
            EXISTS (
                SELECT 1
                FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND table_name = 'nodos_ofertas_gestor'
                  AND column_name = 'margen_personalizado'
                  AND is_nullable = 'NO'
            ) AS col_nog_margen_pers_ok,
            EXISTS (
                SELECT 1
                FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND table_name = 'nodos_configuracion_canal'
                  AND column_name = 'insumo_etiqueta_default_id'
            ) AS col_ncc_etiqueta_ok,
            EXISTS (
                SELECT 1
                FROM pg_constraint
                WHERE conname = 'chk_nac_modalidad_operativa'
            ) AS chk_mod_ok,
            (
                SELECT COUNT(*)::int
                FROM pg_indexes
                WHERE schemaname = 'public'
                  AND indexname = ANY($2::text[])
            ) AS indices_cnt`,
        [COLS_NAC_ETAPA6, INDICES_ETAPA6]
    );

    const r = res.rows[0] || {};
    return Boolean(
        r.tabla_nri_ok
        && Number(r.cols_nac_cnt || 0) === COLS_NAC_ETAPA6.length
        && r.col_nog_margen_pers_ok
        && r.col_ncc_etiqueta_ok
        && r.chk_mod_ok
        && Number(r.indices_cnt || 0) === INDICES_ETAPA6.length
    );
}

async function ejecutarMigracionEsquemaEtapa6Nodos(client) {
    // 1. Detectar si es la primera corrida sobre nodos_articulos_catalogo y nodos_ofertas_gestor
    const preCheckRes = await client.query(`
        SELECT
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_articulos_catalogo' AND column_name = 'segundos_personalizados'
            ) AS tenia_seg_pers,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_ofertas_gestor' AND column_name = 'margen_personalizado'
            ) AS tenia_margen_pers
    `);
    const teniaSegPers = Boolean(preCheckRes.rows[0]?.tenia_seg_pers);
    const teniaMargenPers = Boolean(preCheckRes.rows[0]?.tenia_margen_pers);

    // 2. Columnas estructurales en public.nodos_articulos_catalogo
    await client.query(`
        ALTER TABLE public.nodos_articulos_catalogo
            ADD COLUMN IF NOT EXISTS modalidad_operativa VARCHAR(30) NOT NULL DEFAULT 'FRACCIONADO_PLANTA',
            ADD COLUMN IF NOT EXISTS merma_fraccionamiento_pct NUMERIC(6,2) NOT NULL DEFAULT 0.00,
            ADD COLUMN IF NOT EXISTS merma_personalizada BOOLEAN NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS costo_etiqueta_aplicado NUMERIC(12,2) NOT NULL DEFAULT 0.00,
            ADD COLUMN IF NOT EXISTS segundos_personalizados BOOLEAN NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS nombre_vidriera_base TEXT;

        UPDATE public.nodos_articulos_catalogo
        SET modalidad_operativa = 'FRACCIONADO_PLANTA'
        WHERE modalidad_operativa IS NULL OR BTRIM(modalidad_operativa) = '';

        DO $$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_nac_modalidad_operativa') THEN
                ALTER TABLE public.nodos_articulos_catalogo
                    ADD CONSTRAINT chk_nac_modalidad_operativa
                    CHECK (modalidad_operativa IN ('FRACCIONADO_PLANTA', 'ENVASADO_ORIGEN'));
            END IF;
        END $$;
    `);

    if (!teniaSegPers) {
        // Preservar los segundos manuales de las filas preexistentes y normalizar tarifas inactivas hacia la tarifa vigente del colaborador
        await client.query(`
            UPDATE public.nodos_articulos_catalogo
            SET segundos_personalizados = true
            WHERE COALESCE(segundos_fraccionamiento, 0) > 0;

            UPDATE public.nodos_articulos_catalogo nac
            SET tarifa_colaborador_id = COALESCE(
                (
                    SELECT ct_act.id
                    FROM public.colaboradores_tarifas ct_old
                    JOIN public.colaboradores_tarifas ct_act
                      ON ct_act.usuario_id = ct_old.usuario_id
                     AND ct_act.activo = true
                    WHERE ct_old.id = nac.tarifa_colaborador_id
                    ORDER BY ct_act.fecha_desde DESC NULLS LAST, ct_act.id DESC
                    LIMIT 1
                ),
                (
                    SELECT ct_any.id
                    FROM public.colaboradores_tarifas ct_any
                    WHERE ct_any.activo = true
                    ORDER BY ct_any.fecha_desde DESC NULLS LAST, ct_any.id DESC
                    LIMIT 1
                )
            )
            WHERE nac.tarifa_colaborador_id IS NULL
               OR EXISTS (
                   SELECT 1 FROM public.colaboradores_tarifas ct_chk
                   WHERE ct_chk.id = nac.tarifa_colaborador_id
                     AND COALESCE(ct_chk.activo, false) = false
               );
        `);
    }

    // 3. Columna margen_personalizado en public.nodos_ofertas_gestor
    await client.query(`
        ALTER TABLE public.nodos_ofertas_gestor
            ADD COLUMN IF NOT EXISTS margen_personalizado BOOLEAN NOT NULL DEFAULT false;

        UPDATE public.nodos_ofertas_gestor
        SET margen_personalizado = false
        WHERE margen_personalizado IS NULL;

        ALTER TABLE public.nodos_ofertas_gestor
            ALTER COLUMN margen_personalizado SET DEFAULT false,
            ALTER COLUMN margen_personalizado SET NOT NULL;
    `);

    if (!teniaMargenPers) {
        await client.query(`
            UPDATE public.nodos_ofertas_gestor nog
            SET margen_personalizado = true
            FROM public.nodos_maestro nm
            WHERE nm.id = nog.nodo_id
              AND ABS(COALESCE(nog.margen_gestor_pct, 28.00) - COALESCE(nm.margen_gestor_default_pct, 28.00)) >= 0.50;
        `);
    }

    // 4. Insumo oficial "Etiqueta Térmica Zebra (unidad)" y vínculo en public.nodos_configuracion_canal
    await client.query(`
        ALTER TABLE public.nodos_configuracion_canal
            ADD COLUMN IF NOT EXISTS insumo_etiqueta_default_id INTEGER REFERENCES public.ingredientes(id) ON DELETE SET NULL;
    `);

    const cfgEtqRes = await client.query(
        `SELECT insumo_etiqueta_default_id
         FROM public.nodos_configuracion_canal
         WHERE id = 1
         LIMIT 1`
    );
    let etiquetaIngId = cfgEtqRes.rows[0]?.insumo_etiqueta_default_id
        ? Number(cfgEtqRes.rows[0].insumo_etiqueta_default_id)
        : null;

    if (!etiquetaIngId) {
        const existEtqRes = await client.query(
            `SELECT id
             FROM public.ingredientes
             WHERE LOWER(BTRIM(nombre)) = 'etiqueta térmica zebra (unidad)'
                OR LOWER(BTRIM(nombre)) = 'etiqueta termica zebra (unidad)'
             ORDER BY id ASC
             LIMIT 1`
        );
        if (existEtqRes.rows[0]) {
            etiquetaIngId = Number(existEtqRes.rows[0].id);
        } else {
            const insEtqRes = await client.query(
                `INSERT INTO public.ingredientes (
                    nombre, descripcion, unidad_medida, stock_actual, stock_bultos,
                    es_insumo, costo_patron, rol_ingrediente, habilitado_solicitud_nodos,
                    activo, es_envase_fraccionamiento
                 ) VALUES (
                    'Etiqueta Térmica Zebra (unidad)',
                    'Etiqueta térmica adhesiva Zebra para identificación de bolsas fraccionadas en Nodos',
                    'Unidades',
                    0,
                    0,
                    true,
                    20.00,
                    'INSUMO_EMPAQUE',
                    false,
                    true,
                    false
                 )
                 RETURNING id`
            );
            etiquetaIngId = Number(insEtqRes.rows[0].id);
        }

        await client.query(
            `UPDATE public.nodos_configuracion_canal
             SET insumo_etiqueta_default_id = $1
             WHERE id = 1
               AND insumo_etiqueta_default_id IS NULL`,
            [etiquetaIngId]
        );
    }

    // 5. Tabla paramétrica public.nodos_reglas_incidencias + seed inicial idempotente
    await client.query(`
        CREATE TABLE IF NOT EXISTS public.nodos_reglas_incidencias (
            id SERIAL PRIMARY KEY,
            familia_bunker_id INTEGER REFERENCES public.bunker_familias(id) ON DELETE CASCADE,
            es_mix_o_granola BOOLEAN NOT NULL DEFAULT false,
            kilos_min NUMERIC(10,4) NOT NULL DEFAULT 0.0000,
            kilos_max NUMERIC(10,4) NOT NULL DEFAULT 9999.0000,
            merma_fraccionamiento_pct NUMERIC(6,2) NOT NULL DEFAULT 0.50,
            segundos_fraccionamiento_default NUMERIC(10,2),
            margen_lamda_default_pct NUMERIC(6,2) NOT NULL DEFAULT 25.00,
            activo BOOLEAN NOT NULL DEFAULT true,
            notas TEXT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE UNIQUE INDEX IF NOT EXISTS unq_nri_regla_unica
            ON public.nodos_reglas_incidencias (COALESCE(familia_bunker_id, 0), es_mix_o_granola, kilos_min, kilos_max);

        CREATE INDEX IF NOT EXISTS idx_nri_familia_activo
            ON public.nodos_reglas_incidencias (activo, familia_bunker_id, es_mix_o_granola);
    `);

    const familiasExistRes = await client.query(`SELECT id, nombre FROM public.bunker_familias`);
    const familiasSet = new Set(familiasExistRes.rows.map(r => Number(r.id)));

    const reglasSeed = [
        // Tramos globales de segundos fallback por peso
        { fam: null, mix: false, kmin: 0.0000, kmax: 0.3000, merma: 0.50, seg: 90, mg: 25.00, nota: 'Tramo global hogar chico <= 300g (90s)' },
        { fam: null, mix: false, kmin: 0.3001, kmax: 0.6000, merma: 0.50, seg: 120, mg: 25.00, nota: 'Tramo global hogar medio 301g-600g (120s)' },
        { fam: null, mix: false, kmin: 0.6001, kmax: 1.5000, merma: 0.50, seg: 150, mg: 25.00, nota: 'Tramo global hogar grande 601g-1.5kg (150s)' },
        { fam: null, mix: false, kmin: 1.5001, kmax: 9999.0000, merma: 0.50, seg: 180, mg: 25.00, nota: 'Tramo global > 1.5kg (180s)' },
        // Reglas por familia de producto
        { fam: 1, mix: false, kmin: 0.0000, kmax: 9999.0000, merma: 0.50, seg: null, mg: 25.00, nota: 'Frutos Secos puros: merma 0.5%' },
        { fam: 1, mix: true, kmin: 0.0000, kmax: 9999.0000, merma: 1.00, seg: null, mg: 25.00, nota: 'Mixes de Frutos Secos (LDN 3): merma 1.0%' },
        { fam: 26, mix: false, kmin: 0.0000, kmax: 9999.0000, merma: 0.50, seg: null, mg: 25.00, nota: 'Frutas Disecadas: merma 0.5%' },
        { fam: 43, mix: false, kmin: 0.0000, kmax: 9999.0000, merma: 0.50, seg: null, mg: 25.00, nota: 'Legumbres: merma 0.5%' },
        { fam: 27, mix: false, kmin: 0.0000, kmax: 9999.0000, merma: 0.50, seg: null, mg: 25.00, nota: 'Cereales enteros: merma 0.5%' },
        { fam: 27, mix: true, kmin: 0.0000, kmax: 9999.0000, merma: 1.00, seg: null, mg: 25.00, nota: 'Granolas y Cereales mezclados (LDN 6): merma 1.0%' },
        { fam: 2, mix: false, kmin: 0.0000, kmax: 9999.0000, merma: 1.00, seg: null, mg: 25.00, nota: 'Semillas: merma 1.0%' },
        { fam: 45, mix: false, kmin: 0.0000, kmax: 9999.0000, merma: 1.50, seg: null, mg: 25.00, nota: 'Harinas / polvos: merma 1.5%' },
        { fam: 31, mix: false, kmin: 0.0000, kmax: 9999.0000, merma: 1.50, seg: null, mg: 25.00, nota: 'Repostería: merma 1.5%' },
        { fam: 44, mix: false, kmin: 0.0000, kmax: 9999.0000, merma: 1.50, seg: null, mg: 25.00, nota: 'Deshidratados: merma 1.5%' }
    ];

    for (const r of reglasSeed) {
        if (r.fam !== null && !familiasSet.has(r.fam)) continue;
        await client.query(
            `INSERT INTO public.nodos_reglas_incidencias (
                familia_bunker_id, es_mix_o_granola, kilos_min, kilos_max,
                merma_fraccionamiento_pct, segundos_fraccionamiento_default,
                margen_lamda_default_pct, activo, notas
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,true,$8)
             ON CONFLICT ((COALESCE(familia_bunker_id, 0)), es_mix_o_granola, kilos_min, kilos_max) DO NOTHING`,
            [r.fam, r.mix, r.kmin, r.kmax, r.merma, r.seg, r.mg, r.nota]
        );
    }
}

async function asegurarEsquemaEtapa6Nodos(clientOrDb = null, opciones = {}) {
    const db = require('../config/database');
    const log = opciones?.log !== false;
    const ownsClient = !clientOrDb;
    const client = clientOrDb || (await db.connect());
    try {
        const ya = await esquemaEtapa6YaAplicado(client);
        if (ya) {
            if (log) console.log('✅ [ETAPA6-NODOS] Fast-path read-only OK (0 DDL emitidos).');
            return { fast_path: true, aplico_ddl: false };
        }
        if (ownsClient) await client.query('BEGIN');
        await ejecutarMigracionEsquemaEtapa6Nodos(client);
        if (ownsClient) await client.query('COMMIT');
        if (log) console.log('✅ [ETAPA6-NODOS] Incidencias paramétricas, etiqueta Zebra, modalidad_operativa y margen_personalizado aplicados.');
        return { fast_path: false, aplico_ddl: true };
    } catch (err) {
        if (ownsClient) {
            try { await client.query('ROLLBACK'); } catch (_) {}
        }
        throw err;
    } finally {
        if (ownsClient) client.release();
    }
}

if (require.main === module) {
    const path = require('path');
    require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });
    const db = require('../config/database');
    asegurarEsquemaEtapa6Nodos(null, { log: true })
        .then(async (r) => {
            console.log('Resultado Etapa 6:', JSON.stringify(r));
            await db.end();
            setTimeout(() => process.exit(0), 150).unref();
        })
        .catch(async (err) => {
            console.error('❌ [ETAPA6-NODOS] Error:', err);
            await db.end().catch(() => {});
            setTimeout(() => process.exit(1), 150).unref();
        });
}

module.exports = {
    COLS_NAC_ETAPA6,
    INDICES_ETAPA6,
    esquemaEtapa6YaAplicado,
    ejecutarMigracionEsquemaEtapa6Nodos,
    asegurarEsquemaEtapa6Nodos
};
