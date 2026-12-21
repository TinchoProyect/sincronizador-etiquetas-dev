'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 16 — MARGEN LAMDA POR TIENDA Y ARTÍCULO (3 ESCALONES)
 * ============================================================================
 * - Agrega `nodos_maestro.margen_lamda_default_pct` (NUMERIC(6,2) DEFAULT 25.00).
 * - Agrega `nodos_ofertas_gestor.margen_lamda_override_pct` (NUMERIC(6,2) NULL).
 * - Crea índice parcial `idx_nog_nodo_margen_lamda_override`.
 * - 100% fast-path read-only cuando ya está aplicado. Jamás toca precios ni márgenes.
 */

const fs = require('fs');
const path = require('path');

const MIGRATION_44_PATH = path.resolve(__dirname, '../../../migrations/44_nodos_margen_lamda_por_tienda.sql');

async function esquemaEtapa16YaAplicado(client) {
    const res = await client.query(
        `SELECT
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_maestro'
                  AND column_name = 'margen_lamda_default_pct'
            ) AS col_default_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_ofertas_gestor'
                  AND column_name = 'margen_lamda_override_pct'
            ) AS col_override_ok,
            (to_regclass('public.idx_nog_nodo_margen_lamda_override') IS NOT NULL) AS idx_ok`
    );
    const r = res.rows[0] || {};
    return Boolean(r.col_default_ok && r.col_override_ok && r.idx_ok);
}

async function ejecutarMigracionEsquemaEtapa16Nodos(client) {
    const sql44 = fs.readFileSync(MIGRATION_44_PATH, 'utf8');
    await client.query(sql44);
}

async function asegurarEsquemaEtapa16Nodos(clientOrDb = null, opciones = {}) {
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
        if (log) console.log('✅ [ETAPA16-NODOS] Esquema Etapa 16 aplicado.');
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
    asegurarEsquemaEtapa16Nodos(null, { log: true })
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
    asegurarEsquemaEtapa16Nodos
};
