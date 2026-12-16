'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 17 — POSTVENTA OLA 1 (SOCIAL PROOF & ACUSES)
 * ============================================================================
 * - Agrega columnas de opt-in, moderación editorial y trazabilidad de acuses
 *   al comprador en `public.nodos_postventa_feedback`, más índice parcial.
 * - 100% fast-path read-only cuando ya está aplicado.
 */

const fs = require('fs');
const path = require('path');

const MIGRATION_34_PATH = path.resolve(__dirname, '../../../migrations/34_nodos_postventa_ola1_social_proof_y_acuses.sql');

async function esquemaEtapa17YaAplicado(client) {
    const res = await client.query(
        `SELECT
            (
                SELECT COUNT(*)::int FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND table_name = 'nodos_postventa_feedback'
                  AND column_name = ANY(ARRAY[
                    'autoriza_publicacion',
                    'publicado_vidriera',
                    'moderado_por',
                    'moderado_at',
                    'acuse_cliente_canal',
                    'acuse_cliente_estado',
                    'acuse_cliente_at'
                  ])
            ) AS cols_ok,
            (to_regclass('public.idx_nodos_postventa_vidriera_pub') IS NOT NULL) AS idx_ok`
    );
    const r = res.rows[0] || {};
    return Number(r.cols_ok || 0) === 7 && Boolean(r.idx_ok);
}

async function ejecutarMigracionEsquemaEtapa17Nodos(client) {
    const sql = fs.readFileSync(MIGRATION_34_PATH, 'utf8');
    await client.query(sql);
}

async function asegurarEsquemaEtapa17PostventaOla1(clientOrDb = null, opciones = {}) {
    const db = require('../config/database');
    const log = opciones?.log !== false;
    const ownsClient = !clientOrDb;
    const client = clientOrDb || (await db.connect());
    try {
        const ya = await esquemaEtapa17YaAplicado(client);
        if (ya) {
            if (log) console.log('✅ [ETAPA17-POSTVENTA] Fast-path read-only OK (0 DDL emitidos).');
            return { fast_path: true, aplico_ddl: false };
        }
        if (ownsClient) await client.query('BEGIN');
        await ejecutarMigracionEsquemaEtapa17Nodos(client);
        if (ownsClient) await client.query('COMMIT');
        if (log) console.log('✅ [ETAPA17-POSTVENTA] Esquema Postventa Ola 1 aplicado.');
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
    asegurarEsquemaEtapa17PostventaOla1(null, { log: true })
        .then((r) => {
            console.log('Resultado Etapa 17:', JSON.stringify(r));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ Error aplicando Etapa 17:', err);
            process.exit(1);
        });
}

module.exports = {
    esquemaEtapa17YaAplicado,
    ejecutarMigracionEsquemaEtapa17Nodos,
    asegurarEsquemaEtapa17PostventaOla1
};
