'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 17 — WABA IDEMPOTENTE, COMPRA RÁPIDA Y LINK CARRITO
 * ============================================================================
 * - Agrega `nodos_auth_challenges.respaldo_usado_at` (TIMESTAMPTZ NULL)
 * - Agrega `nodos_auth_challenges.items_carrito_json` (JSONB NULL)
 * - Agrega `nodos_maestro.compra_rapida_migrada_v1` (BOOLEAN) y migra por única
 *   vez `otp_requerido_alta = false` (primer pedido sin fricción OTP; cuentas
 *   existentes siguen protegidas por sesión/OTP).
 * - 100% fast-path read-only cuando ya está aplicado.
 */

const fs = require('fs');
const path = require('path');

const MIGRATION_53_PATH = path.resolve(__dirname, '../../../migrations/53_nodos_waba_idempotente_y_compra_rapida.sql');

async function esquemaEtapa17YaAplicado(client) {
    const res = await client.query(
        `SELECT
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_auth_challenges'
                  AND column_name = 'respaldo_usado_at'
            ) AS col_respaldo_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_auth_challenges'
                  AND column_name = 'items_carrito_json'
            ) AS col_carrito_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_maestro'
                  AND column_name = 'compra_rapida_migrada_v1'
            ) AS col_compra_rapida_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_maestro'
                  AND column_name = 'compra_rapida_migrada_at'
            ) AS col_compra_rapida_at_ok`
    );
    const r = res.rows[0] || {};
    if (!(r.col_respaldo_ok && r.col_carrito_ok && r.col_compra_rapida_ok && r.col_compra_rapida_at_ok)) {
        return false;
    }
    const bfRes = await client.query(
        `SELECT NOT EXISTS (
            SELECT 1 FROM public.nodos_maestro
            WHERE compra_rapida_migrada_at IS NULL
        ) AS backfill_compra_rapida_ok`
    );
    return Boolean(bfRes.rows[0]?.backfill_compra_rapida_ok);
}

async function ejecutarMigracionEsquemaEtapa17Nodos(client) {
    const sql53 = fs.readFileSync(MIGRATION_53_PATH, 'utf8');
    await client.query(sql53);
}

async function asegurarEsquemaEtapa17Nodos(clientOrDb = null, opciones = {}) {
    const db = require('../config/database');
    const log = opciones?.log !== false;
    const ownsClient = !clientOrDb;
    const client = clientOrDb || (await db.connect());
    try {
        const ya = await esquemaEtapa17YaAplicado(client);
        if (ya) {
            if (log) console.log('✅ [ETAPA17-NODOS] Fast-path read-only OK (0 DDL emitidos).');
            return { fast_path: true, aplico_ddl: false };
        }
        if (ownsClient) await client.query('BEGIN');
        await ejecutarMigracionEsquemaEtapa17Nodos(client);
        if (ownsClient) await client.query('COMMIT');
        if (log) console.log('✅ [ETAPA17-NODOS] Esquema Etapa 17 (WABA idempotente + Compra Rápida) aplicado.');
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
    asegurarEsquemaEtapa17Nodos(null, { log: true })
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
    asegurarEsquemaEtapa17Nodos
};
