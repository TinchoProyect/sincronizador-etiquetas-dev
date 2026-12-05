'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 8 — CREDENCIALES GESTOR Y LIBRETA MULTI-DOMICILIO
 * ============================================================================
 * - Incorpora en `public.nodos_maestro`: `gestor_usuario`, `gestor_password_hash`,
 *   `gestor_sesion_version` e índice único case-insensitive `unq_nodos_maestro_gestor_usuario`.
 * - Incorpora en `public.nodos_vecinos`: `domicilios_guardados` (JSONB).
 * - 100% fast-path read-only cuando ya está aplicado (cero DDL en hot paths HTTP).
 */

const COLS_NM_ETAPA8 = [
    'gestor_usuario',
    'gestor_password_hash',
    'gestor_sesion_version'
];
const COLS_NV_ETAPA8 = ['domicilios_guardados'];
const INDICES_ETAPA8 = ['unq_nodos_maestro_gestor_usuario'];

async function esquemaEtapa8YaAplicado(client) {
    const res = await client.query(
        `SELECT
            (
                SELECT COUNT(*)::int FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_maestro' AND column_name = ANY($1::text[])
            ) AS cols_nm_cnt,
            (
                SELECT COUNT(*)::int FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_vecinos' AND column_name = ANY($2::text[])
            ) AS cols_nv_cnt,
            (
                SELECT COUNT(*)::int FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = ANY($3::text[])
            ) AS indices_cnt`,
        [COLS_NM_ETAPA8, COLS_NV_ETAPA8, INDICES_ETAPA8]
    );
    const r = res.rows[0] || {};
    return Boolean(
        Number(r.cols_nm_cnt || 0) === COLS_NM_ETAPA8.length
        && Number(r.cols_nv_cnt || 0) === COLS_NV_ETAPA8.length
        && Number(r.indices_cnt || 0) === INDICES_ETAPA8.length
    );
}

async function ejecutarMigracionEsquemaEtapa8Nodos(client) {
    await client.query(`
        ALTER TABLE public.nodos_maestro
            ADD COLUMN IF NOT EXISTS gestor_usuario VARCHAR(80),
            ADD COLUMN IF NOT EXISTS gestor_password_hash TEXT,
            ADD COLUMN IF NOT EXISTS gestor_sesion_version INTEGER NOT NULL DEFAULT 1;

        CREATE UNIQUE INDEX IF NOT EXISTS unq_nodos_maestro_gestor_usuario
            ON public.nodos_maestro (LOWER(TRIM(gestor_usuario)))
            WHERE gestor_usuario IS NOT NULL AND TRIM(gestor_usuario) <> '';

        ALTER TABLE public.nodos_vecinos
            ADD COLUMN IF NOT EXISTS domicilios_guardados JSONB NOT NULL DEFAULT '[]'::jsonb;
    `);
}

async function asegurarEsquemaEtapa8Nodos(clientOrDb = null, opciones = {}) {
    const db = require('../config/database');
    const log = opciones?.log !== false;
    const ownsClient = !clientOrDb;
    const client = clientOrDb || (await db.connect());
    try {
        const ya = await esquemaEtapa8YaAplicado(client);
        if (ya) {
            if (log) console.log('✅ [ETAPA8-NODOS] Fast-path read-only OK (0 DDL emitidos).');
            return { fast_path: true, aplico_ddl: false };
        }
        if (ownsClient) await client.query('BEGIN');
        await ejecutarMigracionEsquemaEtapa8Nodos(client);
        if (ownsClient) await client.query('COMMIT');
        if (log) console.log('✅ [ETAPA8-NODOS] Columnas de credenciales gestor y domicilios_guardados aplicadas.');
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
    require('dotenv').config();
    asegurarEsquemaEtapa8Nodos(null, { log: true })
        .then((r) => {
            console.log('Resultado Etapa 8:', JSON.stringify(r));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ Error aplicando Etapa 8:', err);
            process.exit(1);
        });
}

module.exports = {
    COLS_NM_ETAPA8,
    COLS_NV_ETAPA8,
    INDICES_ETAPA8,
    esquemaEtapa8YaAplicado,
    ejecutarMigracionEsquemaEtapa8Nodos,
    asegurarEsquemaEtapa8Nodos
};
