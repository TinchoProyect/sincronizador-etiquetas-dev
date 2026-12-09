'use strict';

/**
 * Saneamiento idempotente de presupuestos espejo de pedidos de Nodos Locales
 * (LISTO_RUTA_LAMDA + sin ruta asignada + PENDIENTE_ASIGNAR/REPROGRAMADO) que hayan quedado
 * marcados prematuramente como `secuencia = 'Entregado' / estado = 'Entregado'`.
 *
 * NO modifica stock, movimientos ni asientos contables de Cuenta Corriente.
 * Uso:
 *   node scripts/alinearPedidosNodosListosProduccion.js --dry-run
 *   node scripts/alinearPedidosNodosListosProduccion.js
 */

const path = require('path');
try {
    require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
} catch (_) {}

const { Pool } = require('pg');

async function alinearPedidosNodosListos(runner = null, { dryRun = false } = {}) {
    const db = runner || new Pool({
        user: process.env.DB_USER || 'postgres',
        host: process.env.DB_HOST || 'localhost',
        database: process.env.DB_NAME || 'etiquetas',
        password: process.env.DB_PASSWORD,
        port: Number(process.env.DB_PORT || 5432)
    });
    const ownsPool = !runner;

    try {
        const candRes = await db.query(`
            SELECT
                npv.id AS pedido_id,
                npv.codigo_pedido,
                npv.vecino_nombre,
                npv.estado_operativo,
                npv.estado_entrega_lamda,
                npv.secuencia_operativa_lamda,
                p.id AS presupuesto_id,
                p.estado AS presupuesto_estado_actual,
                p.secuencia AS presupuesto_secuencia_actual,
                p.estado_logistico AS presupuesto_estado_logistico_actual
            FROM public.nodos_pedidos_vecinos npv
            JOIN public.presupuestos p
              ON p.id = npv.presupuesto_id_local
            WHERE npv.estado_operativo = 'LISTO_RUTA_LAMDA'
              AND npv.id_ruta_lamda IS NULL
              AND COALESCE(npv.estado_entrega_lamda, '') IN ('PENDIENTE_ASIGNAR', 'REPROGRAMADO')
              AND COALESCE(p.activo, true) = true
              AND (
                  COALESCE(p.secuencia, '') = 'Entregado'
                  OR COALESCE(p.estado, '') = 'Entregado'
                  OR COALESCE(npv.secuencia_operativa_lamda, '') = 'Entregado'
              )
            ORDER BY npv.id ASC
        `);

        if (dryRun || candRes.rows.length === 0) {
            return {
                dry_run: dryRun,
                detectados: candRes.rows.length,
                actualizados: 0,
                pedidos: candRes.rows
            };
        }

        const presIds = Array.from(new Set(candRes.rows.map(r => Number(r.presupuesto_id)).filter(Boolean)));
        const npvIds = Array.from(new Set(candRes.rows.map(r => Number(r.pedido_id)).filter(Boolean)));

        await db.query('BEGIN');
        try {
            const updP = await db.query(
                `UPDATE public.presupuestos
                 SET estado = 'Presupuesto/Orden',
                     secuencia = 'Pedido_Listo',
                     estado_logistico = 'EN_RUTA_LOCAL_NODO',
                     fecha_actualizacion = CURRENT_TIMESTAMP AT TIME ZONE 'America/Argentina/Buenos_Aires'
                 WHERE id = ANY($1::int[])
                   AND COALESCE(activo, true) = true`,
                [presIds]
            );
            await db.query(
                `UPDATE public.nodos_pedidos_vecinos
                 SET secuencia_operativa_lamda = 'Pedido_Listo',
                     updated_at = NOW()
                 WHERE id = ANY($1::int[])
                   AND estado_operativo = 'LISTO_RUTA_LAMDA'
                   AND id_ruta_lamda IS NULL`,
                [npvIds]
            );
            await db.query('COMMIT');
            return {
                dry_run: false,
                detectados: candRes.rows.length,
                actualizados: updP.rowCount || 0,
                pedidos: candRes.rows
            };
        } catch (txErr) {
            await db.query('ROLLBACK').catch(() => {});
            throw txErr;
        }
    } finally {
        if (ownsPool) {
            await db.end().catch(() => {});
        }
    }
}

if (require.main === module) {
    const dryRun = process.argv.includes('--dry-run');
    alinearPedidosNodosListos(null, { dryRun })
        .then((res) => {
            console.log(`🔧 [ALINEAR-NODOS-LISTOS] DB=${process.env.DB_NAME || 'etiquetas'} | dry_run=${res.dry_run} | detectados=${res.detectados} | actualizados=${res.actualizados}`);
            if (res.pedidos.length > 0) {
                console.log(JSON.stringify(res.pedidos, null, 2));
            }
        })
        .catch((err) => {
            console.error('❌ [ALINEAR-NODOS-LISTOS] Error:', err);
            process.exit(1);
        });
}

module.exports = { alinearPedidosNodosListos };
