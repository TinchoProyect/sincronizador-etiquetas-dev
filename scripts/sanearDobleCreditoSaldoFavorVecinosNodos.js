'use strict';

/**
 * Script idempotente de saneamiento para asientos duplicados `CREDITO_TRANSFERENCIA_LAMDA`
 * generados por el backfill histórico de `nodos_vecinos_movimientos_cc` cuando el pedido
 * ya estaba cubierto (total o parcialmente) por `APLICACION_SALDO_FAVOR_LAMDA` /
 * `APLICACION_SALDO_FAVOR_GESTOR` (ej. asiento #25 de vecino_id = 6 / #NB-1007).
 *
 * Uso:
 *   node scripts/sanearDobleCreditoSaldoFavorVecinosNodos.js --dry-run
 *   node scripts/sanearDobleCreditoSaldoFavorVecinosNodos.js --apply
 *   node scripts/sanearDobleCreditoSaldoFavorVecinosNodos.js --dry-run --db=etiquetas_pruebas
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

const TIPOS_SOLO_CUSTODIA = new Set(['APLICACION_SALDO_FAVOR_LAMDA', 'REVERSION_APLICACION_SALDO_FAVOR_LAMDA']);
const TIPOS_CUSTODIA_LAMDA = new Set([
    'CREDITO_SALDO_FAVOR_BANCO',
    'APLICACION_SALDO_FAVOR_LAMDA',
    'REVERSION_APLICACION_SALDO_FAVOR_LAMDA',
    'DEBITO_REINTEGRO_SALDO_FAVOR_BANCO'
]);

async function simularRecalculoVecino(client, vecinoId, revertirIdsSet = new Set()) {
    const movsRes = await client.query(
        `SELECT id, tipo_movimiento, naturaleza, monto,
                COALESCE(custodia_origen, 'NINGUNA') AS custodia_origen,
                COALESCE(estado_imputacion, 'APLICADO') AS estado_imputacion
         FROM public.nodos_vecinos_movimientos_cc
         WHERE vecino_id = $1::int
         ORDER BY created_at ASC, id ASC`,
        [Number(vecinoId)]
    );

    let saldoAcum = 0;
    let saldoCustodiaAcum = 0;
    const updates = [];
    for (const m of movsRes.rows) {
        const estadoImp = revertirIdsSet.has(Number(m.id))
            ? 'REVERTIDO'
            : String(m.estado_imputacion || 'APLICADO').toUpperCase();
        if (estadoImp === 'REVERTIDO') {
            updates.push({ id: m.id, saldo_resultante: Number(saldoAcum.toFixed(2)) });
            continue;
        }
        const tipo = String(m.tipo_movimiento || '').toUpperCase();
        const nat = String(m.naturaleza || '').toUpperCase();
        const custOrig = String(m.custodia_origen || 'NINGUNA').toUpperCase();
        const monto = Number(m.monto || 0);
        const esSoloCustodia = TIPOS_SOLO_CUSTODIA.has(tipo);
        if (!esSoloCustodia) {
            saldoAcum = nat === 'DEBITO'
                ? Number((saldoAcum + monto).toFixed(2))
                : Number((saldoAcum - monto).toFixed(2));
        }
        const esMovCustodiaLamda = TIPOS_CUSTODIA_LAMDA.has(tipo) || custOrig === 'BANCO_LAMDA';
        if (esMovCustodiaLamda) {
            saldoCustodiaAcum = nat === 'CREDITO'
                ? Number((saldoCustodiaAcum + monto).toFixed(2))
                : Number((saldoCustodiaAcum - monto).toFixed(2));
        }
        updates.push({ id: m.id, saldo_resultante: saldoAcum });
    }
    const saldoCustodiaFinal = Math.max(0, Number(saldoCustodiaAcum.toFixed(2)));
    return { saldoActual: saldoAcum, saldoCustodiaLamda: saldoCustodiaFinal, updates };
}

async function detectarDuplicados(client) {
    const res = await client.query(`
        SELECT m.id AS mov_id,
               m.vecino_id,
               nv.nombre_completo AS vecino_nombre,
               nv.saldo_actual AS saldo_actual_antes,
               nv.saldo_custodia_lamda,
               m.pedido_vecino_id AS pedido_id,
               npv.codigo_pedido,
               npv.total_vecino,
               COALESCE(npv.saldo_favor_aplicado_lamda, 0) AS sf_lamda,
               COALESCE(npv.saldo_favor_aplicado_gestor, 0) AS sf_gestor,
               m.tipo_movimiento,
               m.monto AS monto_duplicado,
               m.referencia_externa,
               m.concepto,
               m.created_at,
               (
                   SELECT COALESCE(SUM(m2.monto), 0)
                   FROM public.nodos_vecinos_movimientos_cc m2
                   WHERE m2.pedido_vecino_id = m.pedido_vecino_id
                     AND COALESCE(m2.estado_imputacion, 'APLICADO') <> 'REVERTIDO'
                     AND m2.tipo_movimiento IN ('APLICACION_SALDO_FAVOR_LAMDA', 'APLICACION_SALDO_FAVOR_GESTOR')
               ) AS total_aplicado_saldo_favor,
               (
                   SELECT COALESCE(SUM(m3.monto), 0)
                   FROM public.nodos_vecinos_movimientos_cc m3
                   WHERE m3.pedido_vecino_id = m.pedido_vecino_id
                     AND COALESCE(m3.estado_imputacion, 'APLICADO') <> 'REVERTIDO'
                     AND m3.tipo_movimiento IN ('CREDITO_TRANSFERENCIA_LAMDA', 'CREDITO_EFECTIVO_GESTOR', 'CREDITO_CORTESIA_BONIFICADA')
               ) AS total_creditos_directos
        FROM public.nodos_vecinos_movimientos_cc m
        JOIN public.nodos_vecinos nv ON nv.id = m.vecino_id
        JOIN public.nodos_pedidos_vecinos npv ON npv.id = m.pedido_vecino_id
        WHERE m.tipo_movimiento = 'CREDITO_TRANSFERENCIA_LAMDA'
          AND COALESCE(m.estado_imputacion, 'APLICADO') <> 'REVERTIDO'
          AND (
              SELECT COUNT(*)
              FROM public.nodos_vecinos_movimientos_cc m2
              WHERE m2.pedido_vecino_id = m.pedido_vecino_id
                AND COALESCE(m2.estado_imputacion, 'APLICADO') <> 'REVERTIDO'
                AND m2.tipo_movimiento IN ('APLICACION_SALDO_FAVOR_LAMDA', 'APLICACION_SALDO_FAVOR_GESTOR')
          ) > 0
        ORDER BY m.id ASC
    `);

    const candidatos = [];
    for (const row of res.rows) {
        const totalVecino = Number(row.total_vecino || 0);
        const totalSf = Math.max(
            Number(row.total_aplicado_saldo_favor || 0),
            Number(row.sf_lamda || 0) + Number(row.sf_gestor || 0)
        );
        const totalCred = Number(row.total_creditos_directos || 0);
        const exceso = Number(((totalSf + totalCred) - totalVecino).toFixed(2));
        const montoMov = Number(row.monto_duplicado || 0);
        const refEsSaldoFavor = String(row.referencia_externa || '').toUpperCase().includes('SALDO-FAVOR');

        // Confirmar doble acreditación real (exceso igual o cercano al movimiento o referencia de saldo a favor ya cubierto)
        if (exceso > 0.01 && (Math.abs(exceso - montoMov) <= 0.05 || (refEsSaldoFavor && totalSf >= totalVecino - 0.01))) {
            candidatos.push(row);
        }
    }
    return candidatos;
}

async function main() {
    console.log(`🔎 [SANEAMIENTO-SALDO-VECINOS] Base: ${dbName} | Modo: ${applyMode ? 'APPLY' : 'DRY-RUN'}`);
    const client = await pool.connect();
    try {
        const duplicados = await detectarDuplicados(client);
        if (duplicados.length === 0) {
            console.log('✅ No se detectaron asientos CREDITO_TRANSFERENCIA_LAMDA duplicados por saldo a favor.');
            return;
        }

        const revertirIds = new Set(duplicados.map(d => Number(d.mov_id)));
        const vecinosAfectados = [...new Set(duplicados.map(d => Number(d.vecino_id)))];
        const proyeccionPorVecino = new Map();
        for (const vid of vecinosAfectados) {
            const proj = await simularRecalculoVecino(client, vid, revertirIds);
            proyeccionPorVecino.set(vid, proj);
        }

        console.table(duplicados.map(d => {
            const proj = proyeccionPorVecino.get(Number(d.vecino_id));
            return {
                mov_id: d.mov_id,
                vecino_id: d.vecino_id,
                vecino_nombre: d.vecino_nombre,
                pedido_id: d.pedido_id,
                codigo_pedido: d.codigo_pedido,
                monto_duplicado: Number(d.monto_duplicado).toFixed(2),
                saldo_actual_antes: Number(d.saldo_actual_antes).toFixed(2),
                saldo_actual_proyectado: proj.saldoActual.toFixed(2),
                saldo_custodia_lamda: proj.saldoCustodiaLamda.toFixed(2),
                referencia: d.referencia_externa
            };
        }));

        if (!applyMode) {
            console.log(`ℹ️  [DRY-RUN] ${duplicados.length} asiento(s) detectado(s). No se modificó ningún dato.`);
            return;
        }

        await client.query('BEGIN');
        for (const d of duplicados) {
            const tag = '[REVERTIDO: saneamiento doble crédito saldo a favor]';
            await client.query(
                `UPDATE public.nodos_vecinos_movimientos_cc
                 SET estado_imputacion = 'REVERTIDO',
                     concepto = CASE WHEN concepto LIKE $2 THEN concepto ELSE concepto || ' ' || $3 END
                 WHERE id = $1::int
                   AND COALESCE(estado_imputacion, 'APLICADO') <> 'REVERTIDO'`,
                [Number(d.mov_id), `%${tag}%`, tag]
            );
        }

        for (const vid of vecinosAfectados) {
            const finalCalc = await simularRecalculoVecino(client, vid, new Set());
            for (const u of finalCalc.updates) {
                await client.query(
                    'UPDATE public.nodos_vecinos_movimientos_cc SET saldo_resultante = $1 WHERE id = $2::int',
                    [u.saldo_resultante, u.id]
                );
            }
            await client.query(
                `UPDATE public.nodos_vecinos
                 SET saldo_actual = $1,
                     saldo_custodia_lamda = $2,
                     updated_at = NOW()
                 WHERE id = $3::int`,
                [finalCalc.saldoActual, finalCalc.saldoCustodiaLamda, Number(vid)]
            );
            console.log(`✅ Vecino #${vid}: saldo_actual = ${finalCalc.saldoActual.toFixed(2)} | saldo_custodia_lamda = ${finalCalc.saldoCustodiaLamda.toFixed(2)}`);
        }

        await client.query('COMMIT');
        console.log(`🎉 [APPLY] Saneamiento completado (${duplicados.length} asiento(s) revertido(s) en ${vecinosAfectados.length} vecino(s)).`);
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('❌ [SANEAMIENTO-SALDO-VECINOS] Error:', err.message);
        process.exitCode = 1;
    } finally {
        client.release();
        await pool.end();
    }
}

main();
