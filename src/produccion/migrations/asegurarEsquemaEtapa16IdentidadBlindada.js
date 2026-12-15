'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 16 — IDENTIDAD BLINDADA & WABA OUTBOUND OTP
 * ============================================================================
 * - Agrega `nodos_vecinos.email_verificado_at`, índice único parcial por email
 *   verificado y trazabilidad/cuotas WABA Outbound en `nodos_auth_challenges`.
 * - 100% fast-path read-only cuando ya está aplicado.
 */

const fs = require('fs');
const path = require('path');

const MIGRATION_33_PATH = path.resolve(__dirname, '../../../migrations/33_nodos_identidad_email_verificado_y_waba_outbound.sql');

async function esquemaEtapa16YaAplicado(client) {
    const res = await client.query(
        `SELECT
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_vecinos' AND column_name = 'email_verificado_at'
            ) AS col_email_verif_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_auth_challenges' AND column_name = 'meta_message_id'
            ) AS col_wamid_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_auth_challenges' AND column_name = 'costo_estimado_usd'
            ) AS col_costo_ok,
            (to_regclass('public.unq_nodos_vecinos_nodo_email_verif') IS NOT NULL
             AND to_regclass('public.idx_nodos_auth_challenges_waba_out_created') IS NOT NULL) AS idxs_ok`
    );
    const r = res.rows[0] || {};
    return Boolean(r.col_email_verif_ok && r.col_wamid_ok && r.col_costo_ok && r.idxs_ok);
}

async function ejecutarMigracionEsquemaEtapa16Nodos(client) {
    const sql = fs.readFileSync(MIGRATION_33_PATH, 'utf8');
    await client.query(sql);
}

async function asegurarEsquemaEtapa16IdentidadBlindada(clientOrDb = null, opciones = {}) {
    const db = require('../config/database');
    const log = opciones?.log !== false;
    const ownsClient = !clientOrDb;
    const client = clientOrDb || (await db.connect());
    try {
        const ya = await esquemaEtapa16YaAplicado(client);
        if (ya) {
            if (log) console.log('✅ [ETAPA16-NODOS] Fast-path read-only OK (0 DDL emitidos).');
            return { fast_path: true, aplico_ddl: false };
        }
        if (ownsClient) await client.query('BEGIN');
        await ejecutarMigracionEsquemaEtapa16Nodos(client);
        if (ownsClient) await client.query('COMMIT');
        if (log) console.log('✅ [ETAPA16-NODOS] Esquema de Identidad Blindada y WABA Outbound aplicado.');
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
    asegurarEsquemaEtapa16IdentidadBlindada(null, { log: true })
        .then((r) => {
            console.log('Resultado Etapa 16:', JSON.stringify(r));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ Error aplicando Etapa 16:', err);
            process.exit(1);
        });
}

module.exports = {
    esquemaEtapa16YaAplicado,
    ejecutarMigracionEsquemaEtapa16Nodos,
    asegurarEsquemaEtapa16IdentidadBlindada
};
