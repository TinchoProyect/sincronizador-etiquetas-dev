'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 20 — MODO RECESO / VACACIONES POR TIENDA
 * ============================================================================
 * - Agrega `public.nodos_maestro.config_receso JSONB NOT NULL DEFAULT '{}'::jsonb`
 *   para que cualquier Nodo pueda programar y autogestionar períodos de receso.
 * - 100% fast-path read-only cuando ya está aplicado.
 */

const fs = require('fs');
const path = require('path');

const MIGRATION_56_PATH = path.resolve(__dirname, '../../../migrations/56_nodos_receso_temporal_tienda.sql');

async function esquemaEtapa20YaAplicado(client) {
    const res = await client.query(
        `SELECT EXISTS (
            SELECT 1
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'nodos_maestro'
              AND column_name = 'config_receso'
        ) AS col_ok`
    );
    return Boolean(res.rows[0]?.col_ok);
}

async function ejecutarMigracionEsquemaEtapa20Nodos(client) {
    const sql56 = fs.readFileSync(MIGRATION_56_PATH, 'utf8');
    await client.query(sql56);
}

async function asegurarEsquemaEtapa20Nodos(clientOrDb = null, opciones = {}) {
    const db = require('../config/database');
    const log = opciones?.log !== false;
    const ownsClient = !clientOrDb;
    const client = clientOrDb || (await db.connect());
    try {
        const ya = await esquemaEtapa20YaAplicado(client);
        if (ya) {
            if (log) console.log('✅ [ETAPA20-NODOS] Fast-path read-only OK (0 DDL emitidos).');
            return { fast_path: true, aplico_ddl: false };
        }
        if (ownsClient) await client.query('BEGIN');
        await ejecutarMigracionEsquemaEtapa20Nodos(client);
        if (ownsClient) await client.query('COMMIT');
        if (log) console.log('✅ [ETAPA20-NODOS] Esquema Etapa 20 (nodos_maestro.config_receso) aplicado.');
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
    asegurarEsquemaEtapa20Nodos(null, { log: true })
        .then((r) => {
            console.log('Resultado Etapa 20:', JSON.stringify(r));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ Error aplicando Etapa 20:', err);
            process.exit(1);
        });
}

module.exports = {
    esquemaEtapa20YaAplicado,
    ejecutarMigracionEsquemaEtapa20Nodos,
    asegurarEsquemaEtapa20Nodos
};
