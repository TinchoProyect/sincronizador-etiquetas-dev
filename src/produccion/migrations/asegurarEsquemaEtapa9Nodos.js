'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 9 — ESCALA DE MARGEN LAMDA POR PESO DE FRACCIÓN
 * ============================================================================
 * - Incorpora en `public.nodos_configuracion_canal`: `escala_margen_lamda_peso` (JSONB).
 * - Siembra idempotentemente la escala inicial oficial en `id = 1` sin tocar
 *   artículos ya aprobados ni listas mayoristas (Regla N° 0).
 * - 100% fast-path read-only cuando ya está aplicado (cero DDL en hot paths HTTP).
 */

const COLS_NCC_ETAPA9 = ['escala_margen_lamda_peso'];

const ESCALA_MARGEN_LAMDA_PESO_SEED = Object.freeze([
    { hasta_gramos: 150, margen_pct: 30 },
    { hasta_gramos: 300, margen_pct: 28 },
    { hasta_gramos: 600, margen_pct: 25 },
    { hasta_gramos: 1000, margen_pct: 25 },
    { hasta_gramos: null, margen_pct: 22 }
]);

async function esquemaEtapa9YaAplicado(client) {
    const res = await client.query(
        `SELECT
            (
                SELECT COUNT(*)::int
                FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND table_name = 'nodos_configuracion_canal'
                  AND column_name = ANY($1::text[])
            ) AS cols_cnt`,
        [COLS_NCC_ETAPA9]
    );
    const colsOk = Number(res.rows[0]?.cols_cnt || 0) === COLS_NCC_ETAPA9.length;
    if (!colsOk) return false;

    const seedRes = await client.query(
        `SELECT EXISTS (
            SELECT 1
            FROM public.nodos_configuracion_canal
            WHERE id = 1
              AND (
                escala_margen_lamda_peso IS NULL
                OR jsonb_typeof(escala_margen_lamda_peso) <> 'array'
                OR jsonb_array_length(escala_margen_lamda_peso) = 0
              )
        ) AS falta_seed`
    );
    return !Boolean(seedRes.rows[0]?.falta_seed);
}

async function ejecutarMigracionEsquemaEtapa9Nodos(client) {
    await client.query(`
        ALTER TABLE public.nodos_configuracion_canal
            ADD COLUMN IF NOT EXISTS escala_margen_lamda_peso JSONB;
    `);

    await client.query(
        `UPDATE public.nodos_configuracion_canal
         SET escala_margen_lamda_peso = $1::jsonb,
             updated_at = NOW()
         WHERE id = 1
           AND (
             escala_margen_lamda_peso IS NULL
             OR jsonb_typeof(escala_margen_lamda_peso) <> 'array'
             OR jsonb_array_length(escala_margen_lamda_peso) = 0
           )`,
        [JSON.stringify(ESCALA_MARGEN_LAMDA_PESO_SEED)]
    );
}

async function asegurarEsquemaEtapa9Nodos(clientOrDb = null, opciones = {}) {
    const db = require('../config/database');
    const log = opciones?.log !== false;
    const ownsClient = !clientOrDb;
    const client = clientOrDb || (await db.connect());
    try {
        const ya = await esquemaEtapa9YaAplicado(client);
        if (ya) {
            if (log) console.log('✅ [ETAPA9-NODOS] Fast-path read-only OK (0 DDL emitidos).');
            return { fast_path: true, aplico_ddl: false };
        }
        if (ownsClient) await client.query('BEGIN');
        await ejecutarMigracionEsquemaEtapa9Nodos(client);
        if (ownsClient) await client.query('COMMIT');
        if (log) console.log('✅ [ETAPA9-NODOS] Columna escala_margen_lamda_peso aplicada y sembrada.');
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
    asegurarEsquemaEtapa9Nodos(null, { log: true })
        .then((r) => {
            console.log('Resultado Etapa 9:', JSON.stringify(r));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ Error aplicando Etapa 9:', err);
            process.exit(1);
        });
}

module.exports = {
    COLS_NCC_ETAPA9,
    ESCALA_MARGEN_LAMDA_PESO_SEED,
    esquemaEtapa9YaAplicado,
    ejecutarMigracionEsquemaEtapa9Nodos,
    asegurarEsquemaEtapa9Nodos
};
