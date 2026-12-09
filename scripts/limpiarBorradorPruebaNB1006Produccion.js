/**
 * Script idempotente para limpiar el borrador de prueba erróneo #529 generado para #NB-1006
 * en Producción antes del despliegue de Facturación B2C Marca Blanca.
 *
 * Uso:
 *   node scripts/limpiarBorradorPruebaNB1006Produccion.js             (modo --dry-run, solo lectura)
 *   node scripts/limpiarBorradorPruebaNB1006Produccion.js --aplicar   (ejecuta limpieza transaccional)
 */

require('dotenv').config();
const { Pool } = require('pg');

const aplicar = process.argv.includes('--aplicar');

async function main() {
    const pool = new Pool({
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '5432', 10),
        user: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME
    });

    try {
        console.log(`🔍 [LIMPIEZA-529] Base: ${process.env.DB_NAME} | Modo: ${aplicar ? 'APLICAR' : 'DRY-RUN (solo lectura)'}`);

        const facRes = await pool.query(
            `SELECT id, estado, cae, cbte_nro, nro_interno, pto_vta, cliente_id, presupuesto_id, imp_total
             FROM public.factura_facturas
             WHERE id = 529`
        );

        if (facRes.rows.length === 0) {
            console.log('✅ [LIMPIEZA-529] factura_facturas.id = 529 no existe (ya fue limpiado o no aplica en esta base). Sin cambios.');
            return;
        }

        const f = facRes.rows[0];
        console.log('📋 Registro encontrado:', f);

        const esObjetivoValido = (
            f.estado === 'BORRADOR' &&
            !f.cae &&
            !f.cbte_nro &&
            !f.nro_interno &&
            Number(f.presupuesto_id) === 8234946 &&
            Math.abs(Number(f.imp_total) - 5623.00) < 0.05
        );

        if (!esObjetivoValido) {
            console.log('⚠️ [LIMPIEZA-529] El registro #529 no coincide con los criterios exactos de borrador de prueba (BORRADOR / sin CAE / presu 8234946 / $5623.00). Abortando por seguridad.');
            return;
        }

        const itemsRes = await pool.query(
            `SELECT id, descripcion, qty, imp_neto, imp_iva FROM public.factura_factura_items WHERE factura_id = 529 ORDER BY id ASC`
        );
        console.log(`📦 Items vinculados (${itemsRes.rows.length}):`, itemsRes.rows.map(r => r.id));

        const presuRes = await pool.query(
            `SELECT id, estado, factura_id FROM public.presupuestos WHERE id = 8234946`
        );
        console.log('📄 Presupuesto espejo #8234946:', presuRes.rows[0] || null);

        if (!aplicar) {
            console.log('ℹ️ [LIMPIEZA-529] DRY-RUN finalizado. Ejecutá con --aplicar para eliminar el borrador #529, sus items y restaurar el presupuesto #8234946 sin tocar stock ni Cuenta Corriente.');
            return;
        }

        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            const delItems = await client.query(`DELETE FROM public.factura_factura_items WHERE factura_id = 529 RETURNING id`);
            await client.query(`UPDATE public.nodos_pedidos_vecinos SET factura_id = NULL WHERE factura_id = 529`);
            const delFac = await client.query(
                `DELETE FROM public.factura_facturas WHERE id = 529 AND estado = 'BORRADOR' AND cae IS NULL RETURNING id`
            );
            if (delFac.rows.length === 0) {
                throw new Error('No se pudo eliminar factura_facturas.id = 529 (estado cambió durante la transacción).');
            }

            const updPresu = await client.query(
                `UPDATE public.presupuestos
                 SET factura_id = NULL,
                     estado = 'Presupuesto/Orden'
                 WHERE id = 8234946 AND (factura_id = 529 OR estado = 'Enviado a Facturación')
                 RETURNING id, estado, factura_id`
            );

            await client.query('COMMIT');
            console.log(`✅ [LIMPIEZA-529] Limpieza aplicada en transacción atómica:`);
            console.log(`   - Items eliminados: ${delItems.rows.map(r => r.id).join(', ')}`);
            console.log(`   - Factura eliminada: #529`);
            console.log(`   - Presupuesto restaurado:`, updPresu.rows[0] || 'sin cambios');
            console.log(`   - Stock y Cuenta Corriente CB-NODO-005 intactos (0 modificaciones).`);
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }
    } finally {
        await pool.end();
    }
}

main().catch(err => {
    console.error('❌ [LIMPIEZA-529] Error:', err.message);
    process.exit(1);
});
