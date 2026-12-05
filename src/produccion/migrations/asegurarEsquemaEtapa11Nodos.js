'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 11 — DISPONIBILIDAD DE STOCK HÍBRIDA EN NODOS
 * ============================================================================
 * - Agrega `disponibilidad_stock_modo` en `public.nodos_articulos_catalogo`:
 *     AUTO (default) | FORZAR_DISPONIBLE | FORZAR_CONSULTAR
 * - Agrega constraint `chk_nodos_articulos_catalogo_disp_modo`.
 * - 100% fast-path read-only cuando ya está aplicado (cero DDL en hot paths).
 */

async function esquemaEtapa11YaAplicado(client) {
    const res = await client.query(
        `SELECT
            EXISTS (
                SELECT 1
                FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND table_name = 'nodos_articulos_catalogo'
                  AND column_name = 'disponibilidad_stock_modo'
            ) AS col_modo_ok,
            EXISTS (
                SELECT 1
                FROM pg_constraint
                WHERE conname = 'chk_nodos_articulos_catalogo_disp_modo'
            ) AS chk_ok`
    );
    const r = res.rows[0] || {};
    return Boolean(r.col_modo_ok && r.chk_ok);
}

async function ejecutarMigracionEsquemaEtapa11Nodos(client) {
    await client.query(`
        ALTER TABLE public.nodos_articulos_catalogo
            ADD COLUMN IF NOT EXISTS disponibilidad_stock_modo VARCHAR(24) NOT NULL DEFAULT 'AUTO';
    `);

    await client.query(`
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1
                FROM pg_constraint
                WHERE conname = 'chk_nodos_articulos_catalogo_disp_modo'
            ) THEN
                ALTER TABLE public.nodos_articulos_catalogo
                    ADD CONSTRAINT chk_nodos_articulos_catalogo_disp_modo
                    CHECK (disponibilidad_stock_modo IN ('AUTO', 'FORZAR_DISPONIBLE', 'FORZAR_CONSULTAR'));
            END IF;
        END $$;
    `);
}

async function asegurarEsquemaEtapa11Nodos(clientOrDb = null, opciones = {}) {
    const db = require('../config/database');
    const log = opciones?.log !== false;
    const ownsClient = !clientOrDb;
    const client = clientOrDb || (await db.connect());
    try {
        const ya = await esquemaEtapa11YaAplicado(client);
        if (ya) {
            if (log) console.log('✅ [ETAPA11-NODOS] Fast-path read-only OK (0 DDL emitidos).');
            return { fast_path: true, aplico_ddl: false };
        }
        if (ownsClient) await client.query('BEGIN');
        await ejecutarMigracionEsquemaEtapa11Nodos(client);
        if (ownsClient) await client.query('COMMIT');
        if (log) console.log('✅ [ETAPA11-NODOS] Columna disponibilidad_stock_modo aplicada.');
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
    asegurarEsquemaEtapa11Nodos(null, { log: true })
        .then((r) => {
            console.log('Resultado Etapa 11:', JSON.stringify(r));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ Error aplicando Etapa 11:', err);
            process.exit(1);
        });
}

module.exports = {
    esquemaEtapa11YaAplicado,
    ejecutarMigracionEsquemaEtapa11Nodos,
    asegurarEsquemaEtapa11Nodos
};
