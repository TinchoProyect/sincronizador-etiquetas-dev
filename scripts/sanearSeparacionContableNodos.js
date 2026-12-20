'use strict';

/**
 * Script idempotente de saneamiento para migrar al Modelo Contable Único de Tiendas/Nodos:
 * - Pasa todos los nodos a `usar_cuenta_madre_unificada = false` y reactiva sus ledgers técnicos `CB-NODO-xxx`.
 * - Reubica únicamente los movimientos crudos de tienda/nodo (cobros/saldos a favor de vecinos,
 *   canastos, despachos fulfillment, cortesías, reintegros) que hayan quedado dentro de cuentas
 *   comerciales Búnker (`CB-XXXX`, ej. `CB-0006`) hacia su ledger propio (`CB-NODO-001`).
 * - Recalcula `saldo_resultante` y `saldo` de todas las cuentas corrientes afectadas en orden cronológico.
 * - NO liquida automáticamente pedidos pendientes (ej. `#NB-1007`), para que la primera liquidación
 *   neta a `CB-0006` (`-$2.617,00`) se ejecute desde la UI nueva.
 *
 * Uso:
 *   node scripts/sanearSeparacionContableNodos.js --dry-run
 *   node scripts/sanearSeparacionContableNodos.js --apply
 *   node scripts/sanearSeparacionContableNodos.js --dry-run --db=etiquetas
 */

require('dotenv').config();
const { Pool } = require('pg');

const args = process.argv.slice(2);
const applyMode = args.includes('--apply');
const dbArg = args.find(a => a.startsWith('--db='));
const dbName = dbArg ? dbArg.split('=')[1].trim() : (process.env.DB_NAME || 'etiquetas_pruebas');

if (!applyMode && !args.includes('--dry-run')) {
    console.log('ℹ️  Sin flag explícito: ejecutando en modo seguro --dry-run (usar --apply para aplicar cambios).');
}

const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'taKionga',
    database: dbName
});

const TIPOS_CRUDOS_TIENDA = [
    'SALDO_FAVOR_VECINO_NODO',
    'TRANSFERENCIA_VECINO_NODO',
    'CANASTO_NODO',
    'DESPACHO_FULFILLMENT_NODO',
    'REVERSION_CORTESIA_NODO',
    'REINTEGRO_SALDO_FAVOR_VECINO_NODO'
];

async function recalcularSaldoCc(client, ccId) {
    const ccRes = await client.query(
        'SELECT id, codigo_bunker_cliente, COALESCE(saldo_apertura, 0)::numeric(14,2) AS saldo_apertura FROM public.factura_cuentas_corrientes WHERE id = $1::int FOR UPDATE',
        [Number(ccId)]
    );
    if (ccRes.rows.length === 0) return 0;
    let acum = Number(ccRes.rows[0].saldo_apertura || 0);
    const movsRes = await client.query(
        `SELECT id, tipo_movimiento, monto
         FROM public.factura_cuenta_corriente_movimientos
         WHERE cuenta_corriente_id = $1::int
         ORDER BY COALESCE(fecha_movimiento, creado_en) ASC, id ASC`,
        [Number(ccId)]
    );
    for (const m of movsRes.rows) {
        const monto = Number(m.monto || 0);
        acum = String(m.tipo_movimiento || '').toUpperCase() === 'DEBITO'
            ? Number((acum + monto).toFixed(2))
            : Number((acum - monto).toFixed(2));
        await client.query(
            'UPDATE public.factura_cuenta_corriente_movimientos SET saldo_resultante = $1 WHERE id = $2::bigint',
            [acum, m.id]
        );
    }
    await client.query(
        'UPDATE public.factura_cuentas_corrientes SET saldo = $1, actualizada_en = NOW() WHERE id = $2::int',
        [acum, Number(ccId)]
    );
    return acum;
}

async function simularSaldoCc(client, ccId, movsExcluidosSet = new Set(), movsAgregados = []) {
    const ccRes = await client.query(
        'SELECT COALESCE(saldo_apertura, 0)::numeric(14,2) AS saldo_apertura FROM public.factura_cuentas_corrientes WHERE id = $1::int',
        [Number(ccId)]
    );
    let acum = Number(ccRes.rows[0]?.saldo_apertura || 0);
    const movsRes = await client.query(
        `SELECT id, tipo_movimiento, monto, COALESCE(fecha_movimiento, creado_en) AS ts
         FROM public.factura_cuenta_corriente_movimientos
         WHERE cuenta_corriente_id = $1::int`,
        [Number(ccId)]
    );
    const todos = [
        ...movsRes.rows.filter(m => !movsExcluidosSet.has(Number(m.id))),
        ...movsAgregados
    ].sort((a, b) => {
        const ta = new Date(a.ts || 0).getTime();
        const tb = new Date(b.ts || 0).getTime();
        if (ta !== tb) return ta - tb;
        return Number(a.id) - Number(b.id);
    });
    for (const m of todos) {
        const monto = Number(m.monto || 0);
        acum = String(m.tipo_movimiento || '').toUpperCase() === 'DEBITO'
            ? Number((acum + monto).toFixed(2))
            : Number((acum - monto).toFixed(2));
    }
    return acum;
}

async function diagnosticar(client) {
    const nodosRes = await client.query(`
        SELECT nm.id, nm.codigo_nodo, nm.nombre_marca, nm.codigo_bunker_cliente,
               nm.codigo_bunker_cliente_madre,
               COALESCE(nm.usar_cuenta_madre_unificada, false) AS usar_cuenta_madre_unificada,
               cc_sub.id AS sub_cc_id,
               cc_sub.saldo AS sub_cc_saldo,
               cc_sub.estado AS sub_cc_estado
        FROM public.nodos_maestro nm
        LEFT JOIN public.factura_cuentas_corrientes cc_sub
          ON cc_sub.codigo_bunker_cliente = nm.codigo_bunker_cliente
        ORDER BY nm.id ASC
    `);

    const nodosACambiar = nodosRes.rows.filter(
        n => n.usar_cuenta_madre_unificada === true || String(n.sub_cc_estado || '') === 'ARCHIVADA_UNIFICADA'
    );
    const nodoById = new Map(nodosRes.rows.map(n => [Number(n.id), n]));
    const nodoByCodigo = new Map(nodosRes.rows.map(n => [String(n.codigo_nodo || '').toUpperCase(), n]));

    const movsRes = await client.query(`
        SELECT m.id, m.cuenta_corriente_id, cc.codigo_bunker_cliente AS origen_codigo,
               m.tipo_movimiento, m.tipo_comprobante, m.monto, m.saldo_resultante,
               COALESCE(m.fecha_movimiento, m.creado_en) AS ts,
               LEFT(m.descripcion, 85) AS descripcion_corta,
               m.metadatos,
               nle.nodo_id AS lote_nodo_id,
               npv.nodo_id AS ped_nodo_id
        FROM public.factura_cuenta_corriente_movimientos m
        JOIN public.factura_cuentas_corrientes cc ON cc.id = m.cuenta_corriente_id
        LEFT JOIN public.nodos_lotes_estacion nle ON nle.movimiento_cc_id = m.id
        LEFT JOIN public.nodos_pedidos_vecinos npv ON npv.movimiento_pago_cc_id = m.id
        WHERE UPPER(COALESCE(cc.codigo_bunker_cliente, '')) NOT LIKE 'CB-NODO-%'
          AND m.tipo_comprobante = ANY($1::text[])
        ORDER BY COALESCE(m.fecha_movimiento, m.creado_en) ASC, m.id ASC
    `, [TIPOS_CRUDOS_TIENDA]);

    const movsAReubicar = [];
    const movsHuerfanos = [];
    for (const m of movsRes.rows) {
        const meta = (m.metadatos && typeof m.metadatos === 'object') ? m.metadatos : {};
        const metaNid = meta.nodo_id && /^\d+$/.test(String(meta.nodo_id)) ? Number(meta.nodo_id) : null;
        const metaCod = meta.codigo_nodo ? String(meta.codigo_nodo).toUpperCase() : null;
        const nodoDestino =
            (metaNid && nodoById.get(metaNid)) ||
            (m.lote_nodo_id && nodoById.get(Number(m.lote_nodo_id))) ||
            (m.ped_nodo_id && nodoById.get(Number(m.ped_nodo_id))) ||
            (metaCod && nodoByCodigo.get(metaCod)) ||
            null;

        if (!nodoDestino || !nodoDestino.codigo_bunker_cliente) {
            movsHuerfanos.push(m);
            continue;
        }
        movsAReubicar.push({
            ...m,
            destino_nodo_id: Number(nodoDestino.id),
            destino_marca: nodoDestino.nombre_marca,
            destino_codigo: nodoDestino.codigo_bunker_cliente,
            destino_cc_id: nodoDestino.sub_cc_id ? Number(nodoDestino.sub_cc_id) : null
        });
    }

    return { nodos: nodosRes.rows, nodosACambiar, movsAReubicar, movsHuerfanos };
}

async function main() {
    console.log(`🔎 [SANEAMIENTO-CONTABILIDAD-NODOS] Base: ${dbName} | Modo: ${applyMode ? 'APPLY' : 'DRY-RUN'}`);
    const client = await pool.connect();
    try {
        const { nodosACambiar, movsAReubicar, movsHuerfanos } = await diagnosticar(client);

        if (movsHuerfanos.length > 0) {
            console.warn('⚠️  Movimientos crudos sin nodo destino identificable (NO se moverán):');
            console.table(movsHuerfanos.map(m => ({ id: m.id, origen: m.origen_codigo, tipo: m.tipo_comprobante, monto: m.monto })));
        }

        if (nodosACambiar.length === 0 && movsAReubicar.length === 0) {
            console.log('✅ Todos los nodos ya operan separados en su ledger CB-NODO-xxx y no hay movimientos crudos mezclados en cuentas Búnker.');
            return;
        }

        if (nodosACambiar.length > 0) {
            console.log(`\n📌 Nodos a pasar al modelo contable único (${nodosACambiar.length}):`);
            console.table(nodosACambiar.map(n => ({
                id: n.id,
                codigo: n.codigo_nodo,
                marca: n.nombre_marca,
                ledger: n.codigo_bunker_cliente,
                titular: n.codigo_bunker_cliente_madre,
                unificada_antes: n.usar_cuenta_madre_unificada,
                estado_cc_antes: n.sub_cc_estado || 'INEXISTENTE'
            })));
        }

        if (movsAReubicar.length > 0) {
            console.log(`\n📌 Movimientos crudos a reubicar (${movsAReubicar.length}):`);
            console.table(movsAReubicar.map(m => ({
                mov_id: m.id,
                origen: m.origen_codigo,
                destino: m.destino_codigo,
                tipo: m.tipo_movimiento,
                comprobante: m.tipo_comprobante,
                monto: Number(m.monto).toFixed(2),
                desc: m.descripcion_corta
            })));

            // Simular saldos proyectados
            const ccsOrigen = [...new Set(movsAReubicar.map(m => Number(m.cuenta_corriente_id)))];
            const excluidosPorCc = new Map();
            const agregadosPorCc = new Map();
            for (const m of movsAReubicar) {
                const o = Number(m.cuenta_corriente_id);
                if (!excluidosPorCc.has(o)) excluidosPorCc.set(o, new Set());
                excluidosPorCc.get(o).add(Number(m.id));
                if (m.destino_cc_id) {
                    const d = Number(m.destino_cc_id);
                    if (!agregadosPorCc.has(d)) agregadosPorCc.set(d, []);
                    agregadosPorCc.get(d).push(m);
                }
            }
            console.log('\n📊 Proyección de saldos:');
            for (const oId of ccsOrigen) {
                const cur = (await client.query('SELECT codigo_bunker_cliente, saldo FROM public.factura_cuentas_corrientes WHERE id = $1', [oId])).rows[0];
                const proj = await simularSaldoCc(client, oId, excluidosPorCc.get(oId), []);
                console.log(`  • ORIGEN ${cur.codigo_bunker_cliente} (id=${oId}): ${Number(cur.saldo).toFixed(2)}  →  ${proj.toFixed(2)}`);
            }
            for (const [dId, list] of agregadosPorCc.entries()) {
                const cur = (await client.query('SELECT codigo_bunker_cliente, saldo FROM public.factura_cuentas_corrientes WHERE id = $1', [dId])).rows[0];
                const proj = await simularSaldoCc(client, dId, new Set(), list);
                console.log(`  • DESTINO ${cur.codigo_bunker_cliente} (id=${dId}): ${Number(cur.saldo).toFixed(2)}  →  ${proj.toFixed(2)}`);
            }
        }

        if (!applyMode) {
            console.log('\nℹ️  [DRY-RUN] No se modificó ningún dato.');
            return;
        }

        await client.query('BEGIN');

        // 1. Pasar nodos a modelo único y reactivar sus cuentas técnicas CB-NODO-xxx
        const ccPorCodigoCache = new Map();
        for (const n of nodosACambiar) {
            await client.query(
                `UPDATE public.nodos_maestro
                 SET usar_cuenta_madre_unificada = false,
                     updated_at = NOW()
                 WHERE id = $1::int`,
                [Number(n.id)]
            );
            if (n.codigo_bunker_cliente) {
                const ex = await client.query(
                    'SELECT id FROM public.factura_cuentas_corrientes WHERE codigo_bunker_cliente = $1 ORDER BY id ASC LIMIT 1 FOR UPDATE',
                    [n.codigo_bunker_cliente]
                );
                if (ex.rows.length > 0) {
                    await client.query(
                        `UPDATE public.factura_cuentas_corrientes SET estado = 'ACTIVA', actualizada_en = NOW() WHERE id = $1::int`,
                        [ex.rows[0].id]
                    );
                    ccPorCodigoCache.set(n.codigo_bunker_cliente, Number(ex.rows[0].id));
                } else {
                    const ins = await client.query(
                        `INSERT INTO public.factura_cuentas_corrientes (codigo_bunker_cliente, nombre_cuenta, moneda, saldo, estado, saldo_apertura)
                         VALUES ($1, $2, 'ARS', 0.00, 'ACTIVA', 0.00)
                         RETURNING id`,
                        [n.codigo_bunker_cliente, `Cta. Cte. Nodo ${n.nombre_marca || n.codigo_nodo}`]
                    );
                    ccPorCodigoCache.set(n.codigo_bunker_cliente, Number(ins.rows[0].id));
                }
            }
        }

        // 2. Reubicar movimientos crudos hacia su CB-NODO-xxx
        const ccsARecalcular = new Set();
        for (const m of movsAReubicar) {
            let destCcId = m.destino_cc_id || ccPorCodigoCache.get(m.destino_codigo) || null;
            if (!destCcId) {
                const ex = await client.query(
                    'SELECT id FROM public.factura_cuentas_corrientes WHERE codigo_bunker_cliente = $1 ORDER BY id ASC LIMIT 1 FOR UPDATE',
                    [m.destino_codigo]
                );
                if (ex.rows.length > 0) {
                    destCcId = Number(ex.rows[0].id);
                    await client.query(
                        `UPDATE public.factura_cuentas_corrientes SET estado = 'ACTIVA', actualizada_en = NOW() WHERE id = $1::int`,
                        [destCcId]
                    );
                } else {
                    const ins = await client.query(
                        `INSERT INTO public.factura_cuentas_corrientes (codigo_bunker_cliente, nombre_cuenta, moneda, saldo, estado, saldo_apertura)
                         VALUES ($1, $2, 'ARS', 0.00, 'ACTIVA', 0.00)
                         RETURNING id`,
                        [m.destino_codigo, `Cta. Cte. Nodo ${m.destino_marca}`]
                    );
                    destCcId = Number(ins.rows[0].id);
                }
                ccPorCodigoCache.set(m.destino_codigo, destCcId);
            }

            const origenId = Number(m.cuenta_corriente_id);
            await client.query(
                `UPDATE public.factura_cuenta_corriente_movimientos
                 SET cuenta_corriente_id = $1::int,
                     metadatos = COALESCE(metadatos, '{}'::jsonb) || $2::jsonb
                 WHERE id = $3::bigint`,
                [
                    destCcId,
                    JSON.stringify({
                        reubicado_a_ledger_tienda: true,
                        reubicado_desde_cc_id: origenId,
                        reubicado_desde_codigo: m.origen_codigo,
                        nodo_id: m.destino_nodo_id
                    }),
                    Number(m.id)
                ]
            );
            ccsARecalcular.add(origenId);
            ccsARecalcular.add(destCcId);
        }

        // 3. Recalcular todas las cuentas corrientes afectadas (orden determinista por ID)
        const ccsOrdenadas = [...ccsARecalcular].sort((a, b) => a - b);
        for (const ccId of ccsOrdenadas) {
            const nuevoSaldo = await recalcularSaldoCc(client, ccId);
            const info = (await client.query('SELECT codigo_bunker_cliente, estado FROM public.factura_cuentas_corrientes WHERE id = $1', [ccId])).rows[0];
            console.log(`✅ Recalculada ${info.codigo_bunker_cliente} (id=${ccId}, estado=${info.estado}): saldo = ${nuevoSaldo.toFixed(2)}`);
        }

        await client.query('COMMIT');
        console.log(`\n🎉 [APPLY] Saneamiento completado (${nodosACambiar.length} nodo(s) normalizado(s), ${movsAReubicar.length} asiento(s) reubicado(s)).`);
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('❌ [SANEAMIENTO-CONTABILIDAD-NODOS] Error:', err.message);
        process.exitCode = 1;
    } finally {
        client.release();
        await pool.end();
    }
}

main();
