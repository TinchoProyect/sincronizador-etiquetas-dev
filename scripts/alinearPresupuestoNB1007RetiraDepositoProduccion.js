'use strict';

/**
 * Script idempotente para alinear el presupuesto espejo `8234969 / NB-1007` en Producción
 * desde `Pedido_Listo` hacia `Retira_Deposito` (`estado = 'Retira por Deposito'`,
 * `estado_logistico = 'PENDIENTE'`).
 *
 * REGLA ESTRICTA DE NEGOCIO:
 *  - Saca `8234969 / NB-1007` de `Pedido_Listo` y del Pool de Logística de camionetas LAMDA
 *    sin alterar `nodos_pedidos_vecinos` (sigue en Hito 3 + `en_hoja_ruta = true`), stock ni
 *    cuenta corriente, para que la Opción B lo muestre en `🛵 En Reparto de Nodos` y Matías
 *    cierre definitivamente stock + CC cuando confirme desde la alerta de su panel.
 *  - Si `8234969 / NB-1007` no existe o ya salió de `Pedido_Listo`, hace no-op limpio (exit 0).
 *
 * Uso:
 *   node scripts/alinearPresupuestoNB1007RetiraDepositoProduccion.js            # --dry-run (default)
 *   node scripts/alinearPresupuestoNB1007RetiraDepositoProduccion.js --aplicar  # aplica en DB
 */

require('dotenv').config();
const db = require('../src/produccion/config/database');

async function run() {
    const aplicar = process.argv.includes('--aplicar');
    const dbName = process.env.DB_NAME || '(desconocida)';
    console.log(`\n🔧 Alineación presupuesto espejo 8234969 (NB-1007) — Modo: ${aplicar ? 'APLICAR' : 'DRY-RUN'} — DB: ${dbName}`);

    const client = await db.connect();
    try {
        const [presRes, npvRes] = await Promise.all([
            client.query(
                `SELECT id, id_presupuesto_ext, id_cliente, secuencia, estado, estado_logistico, activo
                 FROM public.presupuestos
                 WHERE id = 8234969 AND id_presupuesto_ext = 'NB-1007'
                 LIMIT 1`
            ),
            client.query(
                `SELECT id, nodo_id, codigo_pedido, hito_tracking_actual, estado_operativo, estado_pago,
                        en_hoja_ruta, incluido_reparto_manual, stock_descontado_deposito
                 FROM public.nodos_pedidos_vecinos
                 WHERE codigo_pedido = 'NB-1007' AND nodo_id = 1
                 LIMIT 1`
            )
        ]);

        const pres = presRes.rows[0] || null;
        const npv = npvRes.rows[0] || null;

        if (!pres || !npv) {
            console.log(`ℹ️ No se encontró el par presupuesto 8234969 / NB-1007 en ${dbName}. No-op limpio.`);
            return { ok: true, sin_objetivo: true, dry_run: !aplicar };
        }

        console.log('📄 Estado actual:', { presupuestos_8234969: pres, nodos_pedidos_vecinos_NB1007: npv });

        if (!pres.activo || pres.secuencia !== 'Pedido_Listo') {
            console.log(`ℹ️ Presupuesto 8234969 ya no está en Pedido_Listo activo (secuencia=${pres.secuencia}, activo=${pres.activo}). No-op idempotente.`);
            return { ok: true, ya_alineado: true, dry_run: !aplicar };
        }

        if (Number(npv.hito_tracking_actual) !== 3) {
            console.log(`ℹ️ NB-1007 ya avanzó de Hito 3 (hito=${npv.hito_tracking_actual}, estado=${npv.estado_operativo}). No-op seguro.`);
            return { ok: true, hito_avanzado: true, dry_run: !aplicar };
        }

        if (!aplicar) {
            console.log('🧪 DRY-RUN finalizado sin escribir en DB. Pasar --aplicar para actualizar 8234969 -> Retira_Deposito (PENDIENTE).');
            return { ok: true, dry_run: true, aplicaria: true };
        }

        await client.query('BEGIN');
        const updRes = await client.query(
            `UPDATE public.presupuestos
                SET secuencia = 'Retira_Deposito',
                    estado = 'Retira por Deposito',
                    estado_logistico = 'PENDIENTE',
                    fecha_actualizacion = CURRENT_TIMESTAMP AT TIME ZONE 'America/Argentina/Buenos_Aires'
              WHERE id = 8234969
                AND id_presupuesto_ext = 'NB-1007'
                AND secuencia = 'Pedido_Listo'
                AND activo = true
              RETURNING id, id_presupuesto_ext, secuencia, estado, estado_logistico`
        );
        await client.query('COMMIT');
        console.log('✅ Presupuesto 8234969 alineado a Retira_Deposito (sin tocar Hito 3, stock ni CC de NB-1007):', updRes.rows[0] || null);
        return { ok: true, dry_run: false, actualizado: updRes.rowCount };
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
        await db.end().catch(() => {});
    }
}

if (require.main === module) {
    run()
        .then(() => process.exit(0))
        .catch((err) => {
            console.error('❌ Error en alineación 8234969 / NB-1007:', err.message);
            process.exit(1);
        });
}

module.exports = { run };
