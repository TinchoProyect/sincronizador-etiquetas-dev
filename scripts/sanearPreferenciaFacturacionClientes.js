#!/usr/bin/env node
'use strict';

/**
 * Saneamiento idempotente de preferencia_facturacion entre public.clientes y public.bunker_clientes.
 *
 * Reglas:
 *  - Caso 1: clientes IN ('ARCA','INTERNO') y bunker_clientes IN ('PREGUNTAR','',NULL)
 *      -> alinea bunker_clientes.preferencia_facturacion = clientes.preferencia_facturacion
 *  - Caso 2: bunker_clientes IN ('ARCA','INTERNO') y clientes IN ('PREGUNTAR','',NULL)
 *      -> alinea clientes.preferencia_facturacion = bunker_clientes.preferencia_facturacion
 *  - Caso 3 (conflicto real ARCA vs INTERNO opuestos):
 *      -> NO modifica nada, solo reporta para revisión manual.
 *
 * Uso:
 *   node scripts/sanearPreferenciaFacturacionClientes.js --dry-run
 *   node scripts/sanearPreferenciaFacturacionClientes.js --apply
 *   (Sobre base productiva 'etiquetas' exige --confirmar-produccion)
 */

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
const { Pool } = require('pg');

const args = process.argv.slice(2);
const applyMode = args.includes('--apply');
const confirmProd = args.includes('--confirmar-produccion');

const dbName = String(process.env.DB_NAME || 'etiquetas_pruebas').trim();
if (dbName.toLowerCase() === 'etiquetas' && applyMode && !confirmProd) {
    console.error('❌ [ABORT] Para ejecutar --apply sobre la base productiva "etiquetas" se requiere --confirmar-produccion.');
    process.exit(1);
}

const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5432', 10),
    database: dbName,
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'taKionga'
});

function normPref(val) {
    const p = String(val || '').trim().toUpperCase();
    return ['ARCA', 'INTERNO', 'PREGUNTAR'].includes(p) ? p : 'PREGUNTAR';
}

async function main() {
    console.log(`🔎 [SANEAR-PREF] Base: ${dbName} | Modo: ${applyMode ? 'APPLY' : 'DRY-RUN'}`);

    const client = await pool.connect();
    try {
        const res = await client.query(`
            SELECT
                c.cliente_id,
                TRIM(COALESCE(c.nombre, '')) AS cli_nombre,
                c.condicion_iva AS cli_iva,
                c.preferencia_facturacion AS cli_pref,
                bc.id AS bunker_id,
                bc.codigo_bunker_cliente,
                bc.lomas_soft_id,
                bc.condicion_iva AS bk_iva,
                bc.preferencia_facturacion AS bk_pref
            FROM public.clientes c
            JOIN public.bunker_clientes bc
              ON bc.lomas_soft_id IS NOT NULL
             AND TRIM(bc.lomas_soft_id) <> ''
             AND NULLIF(REGEXP_REPLACE(TRIM(bc.lomas_soft_id), '[^0-9]', '', 'g'), '')::bigint = c.cliente_id
            ORDER BY c.cliente_id ASC, bc.id ASC
        `);

        const actualizarBunker = [];
        const actualizarLegacy = [];
        const conflictos = [];

        for (const r of res.rows) {
            const pCli = normPref(r.cli_pref);
            const pBk = normPref(r.bk_pref);
            if (pCli === pBk) continue;

            if ((pCli === 'ARCA' || pCli === 'INTERNO') && pBk === 'PREGUNTAR') {
                actualizarBunker.push({ ...r, targetPref: pCli });
            } else if ((pBk === 'ARCA' || pBk === 'INTERNO') && pCli === 'PREGUNTAR') {
                actualizarLegacy.push({ ...r, targetPref: pBk });
            } else {
                conflictos.push({ ...r, pCli, pBk });
            }
        }

        console.log(`📊 Pares clientes <-> bunker_clientes analizados: ${res.rowCount}`);
        console.log(`   • Caso 1 (clientes -> bunker_clientes): ${actualizarBunker.length}`);
        console.log(`   • Caso 2 (bunker_clientes -> clientes): ${actualizarLegacy.length}`);
        console.log(`   • Caso 3 (conflictos reales ARCA vs INTERNO, sin tocar): ${conflictos.length}`);

        if (actualizarBunker.length > 0) {
            console.log('\n--- Caso 1: Actualizar bunker_clientes desde clientes ---');
            actualizarBunker.forEach(r => {
                console.log(`  [${r.cliente_id} / ${r.codigo_bunker_cliente}] ${r.cli_nombre} | ${r.bk_pref || 'NULL'} -> ${r.targetPref} (IVA: ${r.bk_iva || r.cli_iva || '-'})`);
            });
        }
        if (actualizarLegacy.length > 0) {
            console.log('\n--- Caso 2: Actualizar clientes desde bunker_clientes ---');
            actualizarLegacy.forEach(r => {
                console.log(`  [${r.cliente_id} / ${r.codigo_bunker_cliente}] ${r.cli_nombre} | ${r.cli_pref || 'NULL'} -> ${r.targetPref} (IVA: ${r.bk_iva || r.cli_iva || '-'})`);
            });
        }
        if (conflictos.length > 0) {
            console.log('\n⚠️ --- Caso 3: Conflictos reales (requieren decisión manual) ---');
            conflictos.forEach(r => {
                console.log(`  [${r.cliente_id} / ${r.codigo_bunker_cliente}] ${r.cli_nombre} | clientes=${r.pCli} vs bunker=${r.pBk}`);
            });
        }

        if (!applyMode) {
            console.log('\nℹ️ Modo --dry-run finalizado: no se realizaron cambios en la base.');
            return;
        }

        if (actualizarBunker.length === 0 && actualizarLegacy.length === 0) {
            console.log('\n✅ Nada para aplicar (base ya alineada).');
            return;
        }

        await client.query('BEGIN');
        for (const r of actualizarBunker) {
            await client.query(
                `UPDATE public.bunker_clientes
                 SET preferencia_facturacion = $1,
                     updated_at = NOW()
                 WHERE id = $2`,
                [r.targetPref, r.bunker_id]
            );
        }
        for (const r of actualizarLegacy) {
            await client.query(
                `UPDATE public.clientes
                 SET preferencia_facturacion = $1,
                     updated_at = NOW()
                 WHERE cliente_id = $2`,
                [r.targetPref, r.cliente_id]
            );
        }
        await client.query('COMMIT');

        console.log(`\n✅ Saneamiento aplicado con éxito: ${actualizarBunker.length} en bunker_clientes, ${actualizarLegacy.length} en clientes.`);
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        console.error('❌ [SANEAR-PREF] Error:', err.message);
        process.exitCode = 1;
    } finally {
        client.release();
        await pool.end();
    }
}

main();
