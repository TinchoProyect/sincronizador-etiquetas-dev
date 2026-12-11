// filepath: src/presupuestos/migrations/04_estandarizar_etiqueta_tramo_netos.js
'use strict';

require('dotenv').config();
const { pool } = require('../config/database');

async function estandarizarEtiquetasTramosNetos(db = pool) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');

        const res = await client.query(`
            UPDATE public.bunker_politica_descuento_tramos t
            SET etiqueta = TRIM(t.etiqueta) || ' netos'
            FROM public.bunker_politicas_descuento p
            WHERE t.politica_id = p.id
              AND UPPER(COALESCE(p.aplica_sobre, 'NETO')) = 'NETO'
              AND t.descuento_porcentaje > 0
              AND t.monto_minimo > 0
              AND t.etiqueta ~ '^Supera \\$[0-9.,]+$'
            RETURNING t.id, t.politica_id, t.monto_minimo, t.descuento_porcentaje, t.etiqueta
        `);

        await client.query('COMMIT');
        console.log(`✅ [MIGRACIÓN-04] Etiquetas estandarizadas con base neta: ${res.rowCount} fila(s) actualizada(s).`);
        if (res.rows.length > 0) {
            console.log(res.rows);
        }
        return res.rows;
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('❌ [MIGRACIÓN-04] Error estandarizando etiquetas de tramos:', err.message);
        throw err;
    } finally {
        client.release();
    }
}

if (require.main === module) {
    estandarizarEtiquetasTramosNetos()
        .then(() => process.exit(0))
        .catch(() => process.exit(1));
}

module.exports = { estandarizarEtiquetasTramosNetos };
