'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 19 — PRECISIÓN 4 DECIMALES EN MARGEN GESTOR
 * ============================================================================
 * - Amplía `public.nodos_ofertas_gestor.margen_gestor_pct` a `NUMERIC(10,4)`
 *   para preservar precios finales redondos (ej. $50.000 o $49.999) en modo
 *   `PORCENTAJE` simbiótico sin desvíos de $1-$3 en el Radar de Costos.
 * - 100% fast-path read-only cuando ya está aplicado.
 */

const fs = require('fs');
const path = require('path');

const MIGRATION_55_PATH = path.resolve(__dirname, '../../../migrations/55_nodos_margen_gestor_precision_4dec.sql');

async function esquemaEtapa19YaAplicado(client) {
    const res = await client.query(
        `SELECT EXISTS (
            SELECT 1
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'nodos_ofertas_gestor'
              AND column_name = 'margen_gestor_pct'
              AND COALESCE(numeric_scale, 0) >= 4
        ) AS precision_ok`
    );
    return Boolean(res.rows[0]?.precision_ok);
}

async function ejecutarMigracionEsquemaEtapa19Nodos(client) {
    const sql55 = fs.readFileSync(MIGRATION_55_PATH, 'utf8');
    await client.query(sql55);
}

async function asegurarEsquemaEtapa19Nodos(clientOrDb = null, opciones = {}) {
    const db = require('../config/database');
    const log = opciones?.log !== false;
    const ownsClient = !clientOrDb;
    const client = clientOrDb || (await db.connect());
    try {
        const ya = await esquemaEtapa19YaAplicado(client);
        if (ya) {
            if (log) console.log('✅ [ETAPA19-NODOS] Fast-path read-only OK (0 DDL emitidos).');
            return { fast_path: true, aplico_ddl: false };
        }
        if (ownsClient) await client.query('BEGIN');
        await ejecutarMigracionEsquemaEtapa19Nodos(client);
        if (ownsClient) await client.query('COMMIT');
        if (log) console.log('✅ [ETAPA19-NODOS] Esquema Etapa 19 (margen_gestor_pct NUMERIC(10,4)) aplicado.');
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
    asegurarEsquemaEtapa19Nodos(null, { log: true })
        .then((r) => {
            console.log('Resultado Etapa 19:', JSON.stringify(r));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ Error aplicando Etapa 19:', err);
            process.exit(1);
        });
}

module.exports = {
    esquemaEtapa19YaAplicado,
    ejecutarMigracionEsquemaEtapa19Nodos,
    asegurarEsquemaEtapa19Nodos
};
