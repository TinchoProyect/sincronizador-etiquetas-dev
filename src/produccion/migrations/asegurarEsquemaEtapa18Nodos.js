'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 18 — TARIFARIO DINÁMICO 1-CLIC DE EMPAQUES LAMDA
 * ============================================================================
 * - Agrega `nodos_configuracion_canal.insumo_empaque_default_id`
 * - Agrega `nodos_configuracion_canal.alicuota_iva_empaque_default_pct`
 * - Agrega `nodos_configuracion_canal.catalogo_empaques_servicio`
 * - Ejecuta backfill contable idempotente de `ganancia_total_gestor` en
 *   pedidos abiertos con empaque.
 * - 100% fast-path read-only cuando ya está aplicado.
 */

const fs = require('fs');
const path = require('path');

const MIGRATION_54_PATH = path.resolve(__dirname, '../../../migrations/54_nodos_empaque_servicio_dinamico.sql');

async function esquemaEtapa18YaAplicado(client) {
    const res = await client.query(
        `SELECT
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_configuracion_canal'
                  AND column_name = 'insumo_empaque_default_id'
            ) AS col_default_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_configuracion_canal'
                  AND column_name = 'alicuota_iva_empaque_default_pct'
            ) AS col_iva_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_configuracion_canal'
                  AND column_name = 'catalogo_empaques_servicio'
            ) AS col_cat_ok`
    );
    const r = res.rows[0] || {};
    if (!(r.col_default_ok && r.col_iva_ok && r.col_cat_ok)) {
        return false;
    }
    const bfRes = await client.query(
        `SELECT NOT EXISTS (
            SELECT 1 FROM public.nodos_configuracion_canal
            WHERE insumo_empaque_default_id IS NULL
               OR catalogo_empaques_servicio IS NULL
               OR catalogo_empaques_servicio = '[]'::jsonb
        ) AS backfill_ok`
    );
    return Boolean(bfRes.rows[0]?.backfill_ok);
}

async function ejecutarMigracionEsquemaEtapa18Nodos(client) {
    const sql54 = fs.readFileSync(MIGRATION_54_PATH, 'utf8');
    await client.query(sql54);
}

async function asegurarEsquemaEtapa18Nodos(clientOrDb = null, opciones = {}) {
    const db = require('../config/database');
    const log = opciones?.log !== false;
    const ownsClient = !clientOrDb;
    const client = clientOrDb || (await db.connect());
    try {
        const ya = await esquemaEtapa18YaAplicado(client);
        if (ya) {
            if (log) console.log('✅ [ETAPA18-NODOS] Fast-path read-only OK (0 DDL emitidos).');
            return { fast_path: true, aplico_ddl: false };
        }
        if (ownsClient) await client.query('BEGIN');
        await ejecutarMigracionEsquemaEtapa18Nodos(client);
        if (ownsClient) await client.query('COMMIT');
        if (log) console.log('✅ [ETAPA18-NODOS] Esquema Etapa 18 (Tarifario dinámico empaques LAMDA) aplicado.');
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
    asegurarEsquemaEtapa18Nodos(null, { log: true })
        .then((r) => {
            console.log('Resultado Etapa 18:', JSON.stringify(r));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ Error aplicando Etapa 18:', err);
            process.exit(1);
        });
}

module.exports = {
    esquemaEtapa18YaAplicado,
    ejecutarMigracionEsquemaEtapa18Nodos,
    asegurarEsquemaEtapa18Nodos
};
