'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 15 — AUTH MULTICANAL MARCA BLANCA
 * ============================================================================
 * - Crea `public.nodos_auth_challenges` + 4 índices aditivos sin modificar
 *   tablas ni columnas existentes.
 * - 100% fast-path read-only cuando ya está aplicado.
 */

const fs = require('fs');
const path = require('path');

const MIGRATION_30_PATH = path.resolve(__dirname, '../../../migrations/30_nodos_auth_multicanal.sql');

async function esquemaEtapa15YaAplicado(client) {
    const res = await client.query(
        `SELECT
            (to_regclass('public.nodos_auth_challenges') IS NOT NULL) AS tbl_challenges_ok,
            (to_regclass('public.idx_nodos_auth_challenges_codigo_pend') IS NOT NULL
             AND to_regclass('public.idx_nodos_auth_challenges_nodo_tipo_created') IS NOT NULL
             AND to_regclass('public.idx_nodos_auth_challenges_email_created') IS NOT NULL
             AND to_regclass('public.idx_nodos_auth_challenges_sim') IS NOT NULL) AS idxs_ok`
    );
    const r = res.rows[0] || {};
    return Boolean(r.tbl_challenges_ok && r.idxs_ok);
}

async function ejecutarMigracionEsquemaEtapa15Nodos(client) {
    const sql = fs.readFileSync(MIGRATION_30_PATH, 'utf8');
    await client.query(sql);
}

async function asegurarEsquemaEtapa15AuthMulticanal(clientOrDb = null, opciones = {}) {
    const db = require('../config/database');
    const log = opciones?.log !== false;
    const ownsClient = !clientOrDb;
    const client = clientOrDb || (await db.connect());
    try {
        const ya = await esquemaEtapa15YaAplicado(client);
        if (ya) {
            if (log) console.log('✅ [ETAPA15-NODOS] Fast-path read-only OK (0 DDL emitidos).');
            return { fast_path: true, aplico_ddl: false };
        }
        if (ownsClient) await client.query('BEGIN');
        await ejecutarMigracionEsquemaEtapa15Nodos(client);
        if (ownsClient) await client.query('COMMIT');
        if (log) console.log('✅ [ETAPA15-NODOS] Esquema de Auth Multicanal Marca Blanca aplicado.');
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
    asegurarEsquemaEtapa15AuthMulticanal(null, { log: true })
        .then((r) => {
            console.log('Resultado Etapa 15:', JSON.stringify(r));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ Error aplicando Etapa 15:', err);
            process.exit(1);
        });
}

module.exports = {
    esquemaEtapa15YaAplicado,
    ejecutarMigracionEsquemaEtapa15Nodos,
    asegurarEsquemaEtapa15AuthMulticanal
};
