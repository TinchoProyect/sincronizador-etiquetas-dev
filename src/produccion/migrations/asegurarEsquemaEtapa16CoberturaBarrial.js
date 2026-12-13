'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 16 — COBERTURA BARRIAL (`CoberturaBarrial v1`)
 * ============================================================================
 * - Agrega `public.nodos_maestro.config_envio_barrial JSONB NOT NULL DEFAULT '{}'::jsonb`.
 * - 100% aditiva, no destructiva y fast-path read-only cuando ya existe.
 */

const fs = require('fs');
const path = require('path');

const MIGRATION_31_PATH = path.resolve(__dirname, '../../../migrations/31_nodos_cobertura_barrial.sql');

async function esquemaEtapa16YaAplicado(client) {
    const res = await client.query(
        `SELECT EXISTS (
            SELECT 1
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'nodos_maestro'
              AND column_name = 'config_envio_barrial'
        ) AS col_ok`
    );
    return Boolean(res.rows[0]?.col_ok);
}

async function ejecutarMigracionEsquemaEtapa16Nodos(client) {
    const sql = fs.readFileSync(MIGRATION_31_PATH, 'utf8');
    await client.query(sql);
}

async function asegurarEsquemaEtapa16CoberturaBarrial(clientOrDb = null, opciones = {}) {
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
        if (log) console.log('✅ [ETAPA16-NODOS] Columna config_envio_barrial agregada a public.nodos_maestro.');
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
    asegurarEsquemaEtapa16CoberturaBarrial(null, { log: true })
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
    asegurarEsquemaEtapa16CoberturaBarrial
};
