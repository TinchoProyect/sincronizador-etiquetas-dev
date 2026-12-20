'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 15 — PRODUCTOS Y RESERVAS LOCALES AL RETIRAR
 * ============================================================================
 * - Agrega columnas `permite_productos_locales_retiro` y `config_productos_locales`
 *   en `public.nodos_maestro` (default `false` / `{}` — 0 impacto en Nodos existentes).
 * - Crea las 3 tablas aisladas `nodos_productos_locales`, `nodos_reservas_locales`
 *   y `nodos_reservas_locales_items` con sus índices.
 * - 100% fast-path read-only cuando ya está aplicado.
 */

const fs = require('fs');
const path = require('path');

const MIGRATION_41_PATH = path.resolve(__dirname, '../../../migrations/41_nodos_productos_y_reservas_locales.sql');
const MIGRATION_42_PATH = path.resolve(__dirname, '../../../migrations/42_nodos_modo_prueba_default_true.sql');
const MIGRATION_43_PATH = path.resolve(__dirname, '../../../migrations/43_nodos_liquidaciones_flexible.sql');

async function esquemaEtapa15YaAplicado(client) {
    const res = await client.query(
        `SELECT
            (to_regclass('public.nodos_productos_locales') IS NOT NULL
             AND to_regclass('public.nodos_reservas_locales') IS NOT NULL
             AND to_regclass('public.nodos_reservas_locales_items') IS NOT NULL
             AND to_regclass('public.idx_nodos_prod_loc_nodo_activo') IS NOT NULL
             AND to_regclass('public.idx_nodos_res_loc_nodo_estado') IS NOT NULL
             AND to_regclass('public.unq_nodos_res_loc_pedido_activo') IS NOT NULL) AS tablas_indices_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_maestro'
                  AND column_name = 'permite_productos_locales_retiro'
            ) AS col_flag_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_maestro'
                  AND column_name = 'config_productos_locales'
            ) AS col_cfg_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_maestro'
                  AND column_name = 'modo_prueba'
                  AND COALESCE(column_default, '') ILIKE 'true%'
            ) AS default_modo_prueba_ok,
            (SELECT COUNT(*)::int FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'nodos_liquidaciones_lote'
               AND column_name IN ('destino_pago', 'referencia_pago', 'lotes_canasto_ids_json')) = 3 AS cols_liq_flex_ok`
    );
    const r = res.rows[0] || {};
    return Boolean(r.tablas_indices_ok && r.col_flag_ok && r.col_cfg_ok && r.default_modo_prueba_ok && r.cols_liq_flex_ok);
}

async function ejecutarMigracionEsquemaEtapa15Nodos(client) {
    const sql41 = fs.readFileSync(MIGRATION_41_PATH, 'utf8');
    await client.query(sql41);
    const sql42 = fs.readFileSync(MIGRATION_42_PATH, 'utf8');
    await client.query(sql42);
    const sql43 = fs.readFileSync(MIGRATION_43_PATH, 'utf8');
    await client.query(sql43);
}

async function asegurarEsquemaEtapa15Nodos(clientOrDb = null, opciones = {}) {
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
        if (log) console.log('✅ [ETAPA15-NODOS] Esquema Etapa 15 aplicado.');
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
    asegurarEsquemaEtapa15Nodos(null, { log: true })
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
    asegurarEsquemaEtapa15Nodos
};
