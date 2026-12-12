'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 13 — IDENTIDAD POR TELÉFONO + OTP MARCA BLANCA
 * ============================================================================
 * - Crea `public.nodos_auth_otp` + índices de rate-limit y sandbox.
 * - Crea `public.nodos_vecinos_cambios_telefono` para solicitudes y fusiones.
 * - Agrega `portal_token_emitido_at`, `ultimo_acceso_at`, `pendiente_verificacion_otp`
 *   en `public.nodos_vecinos` y `otp_requerido_alta` en `public.nodos_maestro`.
 * - 100% fast-path read-only cuando ya está aplicado.
 */

const fs = require('fs');
const path = require('path');

const MIGRATION_27_PATH = path.resolve(__dirname, '../../../migrations/27_nodos_identidad_telefono_otp.sql');

async function esquemaEtapa13YaAplicado(client) {
    const res = await client.query(
        `SELECT
            (to_regclass('public.nodos_auth_otp') IS NOT NULL) AS tbl_otp_ok,
            (to_regclass('public.nodos_vecinos_cambios_telefono') IS NOT NULL) AS tbl_cambios_ok,
            (to_regclass('public.idx_nodos_auth_otp_nodo_tel_created') IS NOT NULL
             AND to_regclass('public.idx_nodos_cambios_tel_estado') IS NOT NULL) AS idxs_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_vecinos' AND column_name = 'portal_token_emitido_at'
            ) AS col_nv_emitido_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_vecinos' AND column_name = 'ultimo_acceso_at'
            ) AS col_nv_acceso_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_vecinos' AND column_name = 'pendiente_verificacion_otp'
            ) AS col_nv_pend_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_maestro' AND column_name = 'otp_requerido_alta'
            ) AS col_nm_otp_alta_ok`
    );
    const r = res.rows[0] || {};
    return Boolean(
        r.tbl_otp_ok
        && r.tbl_cambios_ok
        && r.idxs_ok
        && r.col_nv_emitido_ok
        && r.col_nv_acceso_ok
        && r.col_nv_pend_ok
        && r.col_nm_otp_alta_ok
    );
}

async function ejecutarMigracionEsquemaEtapa13Nodos(client) {
    const sql = fs.readFileSync(MIGRATION_27_PATH, 'utf8');
    await client.query(sql);
}

async function asegurarEsquemaEtapa13Nodos(clientOrDb = null, opciones = {}) {
    const db = require('../config/database');
    const log = opciones?.log !== false;
    const ownsClient = !clientOrDb;
    const client = clientOrDb || (await db.connect());
    try {
        const ya = await esquemaEtapa13YaAplicado(client);
        if (ya) {
            if (log) console.log('✅ [ETAPA13-NODOS] Fast-path read-only OK (0 DDL emitidos).');
            return { fast_path: true, aplico_ddl: false };
        }
        if (ownsClient) await client.query('BEGIN');
        await ejecutarMigracionEsquemaEtapa13Nodos(client);
        if (ownsClient) await client.query('COMMIT');
        if (log) console.log('✅ [ETAPA13-NODOS] Esquema de Identidad por Teléfono + OTP aplicado.');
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
    asegurarEsquemaEtapa13Nodos(null, { log: true })
        .then((r) => {
            console.log('Resultado Etapa 13:', JSON.stringify(r));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ Error aplicando Etapa 13:', err);
            process.exit(1);
        });
}

module.exports = {
    esquemaEtapa13YaAplicado,
    ejecutarMigracionEsquemaEtapa13Nodos,
    asegurarEsquemaEtapa13Nodos
};
