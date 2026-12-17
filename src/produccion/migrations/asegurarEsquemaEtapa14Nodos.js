'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 14 — ENVÍO FUERA DE ZONA A COORDINAR + REPARTO
 * ============================================================================
 * - Agrega columnas `requiere_aprobacion_envio`, `aprobacion_envio_*`, `reprogramado_reparto_at`
 *   e índice `idx_npv_nodo_pend_aprob_envio` en `public.nodos_pedidos_vecinos`.
 * - Aplica semilla idempotente `coordinacion_fuera_zona` para Paraíso (NODO-001).
 * - 100% fast-path read-only cuando ya está aplicado.
 */

const fs = require('fs');
const path = require('path');

const MIGRATION_28_PATH = path.resolve(__dirname, '../../../migrations/28_nodos_aprobacion_envio_y_reparto.sql');

async function esquemaEtapa14YaAplicado(client) {
    const res = await client.query(
        `SELECT
            (to_regclass('public.idx_npv_nodo_pend_aprob_envio') IS NOT NULL) AS idx_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_pedidos_vecinos' AND column_name = 'requiere_aprobacion_envio'
            ) AS col_req_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_pedidos_vecinos' AND column_name = 'reprogramado_reparto_at'
            ) AS col_reprog_ok,
            NOT EXISTS (
                SELECT 1 FROM public.nodos_maestro
                WHERE (UPPER(COALESCE(codigo_nodo, '')) = 'NODO-001' OR LOWER(COALESCE(slug, '')) = 'paraiso')
                  AND NOT (COALESCE(config_envio_barrial, '{}'::jsonb) ? 'coordinacion_fuera_zona')
            ) AS seed_paraiso_ok`
    );
    const r = res.rows[0] || {};
    return Boolean(r.idx_ok && r.col_req_ok && r.col_reprog_ok && r.seed_paraiso_ok);
}

async function ejecutarMigracionEsquemaEtapa14Nodos(client) {
    const sql = fs.readFileSync(MIGRATION_28_PATH, 'utf8');
    await client.query(sql);
}

async function asegurarEsquemaEtapa14Nodos(clientOrDb = null, opciones = {}) {
    const db = require('../config/database');
    const log = opciones?.log !== false;
    const ownsClient = !clientOrDb;
    const client = clientOrDb || (await db.connect());
    try {
        const ya = await esquemaEtapa14YaAplicado(client);
        if (ya) {
            if (log) console.log('✅ [ETAPA14-NODOS] Fast-path read-only OK (0 DDL emitidos).');
            return { fast_path: true, aplico_ddl: false };
        }
        if (ownsClient) await client.query('BEGIN');
        await ejecutarMigracionEsquemaEtapa14Nodos(client);
        if (ownsClient) await client.query('COMMIT');
        if (log) console.log('✅ [ETAPA14-NODOS] Esquema Etapa 14 aplicado.');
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
    asegurarEsquemaEtapa14Nodos(null, { log: true })
        .then((r) => {
            console.log('Resultado Etapa 14:', JSON.stringify(r));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ Error aplicando Etapa 14:', err);
            process.exit(1);
        });
}

module.exports = {
    esquemaEtapa14YaAplicado,
    ejecutarMigracionEsquemaEtapa14Nodos,
    asegurarEsquemaEtapa14Nodos
};
