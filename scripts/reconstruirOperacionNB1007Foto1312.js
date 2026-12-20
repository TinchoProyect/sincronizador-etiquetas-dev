'use strict';

/**
 * Script transaccional e idempotente para reconstruir la operación #NB-1007 (Paraíso · Diego Ferronato)
 * a la foto histórica exacta del 13/12/2026 (Opción A), coincidiendo con la transferencia real #71728:
 *   - Venta final B2C:            $16.522,00
 *   - Base LAMDA (Lista 8 13/12): $13.171,00
 *   - Retención fiscal s/margen:     $716,00 (IVA $582,00 + IIBB $134,00)
 *   - Débito Canasto CB-NODO-001: $13.887,00
 *   - Comisión neta liquidable:    $2.635,00 (pendiente, liquidacion_id IS NULL)
 *   - Custodia saldo Diego:            $0,00
 *   - Comprobante interno #554:   $16.522,00 (actualización 100% silenciosa, sin reenvío WA/Email)
 *
 * NO toca costos ni precios vigentes del catálogo de Línea 3 (nodos_articulos_catalogo,
 * nodos_ofertas_gestor, bunker_articulos, bunker_lista_articulos, ingredientes).
 *
 * Uso:
 *   node scripts/reconstruirOperacionNB1007Foto1312.js --dry-run
 *   node scripts/reconstruirOperacionNB1007Foto1312.js --apply
 *   node scripts/reconstruirOperacionNB1007Foto1312.js --dry-run --db=etiquetas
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

const TARGET = {
    codigo_pedido: 'NB-1007',
    pedido_id: 11,
    lote_id: 6,
    presupuesto_id: 8234969,
    factura_id: 554,
    vecino_id: 6,
    nodo_id: 1,
    sku: 'MFSPX500',
    venta: 16522.00,
    base: 13171.00,
    ret_iva: 582.00,
    ret_iibb: 134.00,
    ret_total: 716.00,
    debito_canasto: 13887.00,
    comision: 2635.00,
    saldo_ledger_pre_liq: -2635.00,
    custodia_vecino: 0.00,
    fact_neto: 13654.55,
    fact_iva: 2867.45,
    fact_iibb: 526.84,
    fact_dif_iva: 509.24,
    fact_gan_sin_iibb: 1664.78,
    fact_gan_real: 1155.54,
    desc_mov_canasto: 'Retiro Canasto CAN-N01-JUE2412 (1 pedidos vecinales - Jueves 24/12 (Jueves y Viernes)): Base $13.171 + Ret. IVA/IIBB s/Margen $716 — Nodo Paraíso',
    concepto_mov_lote: 'Débito por retiro de Canasto CAN-N01-JUE2412 (1 bolsas · Base $13.171 + Ret. IVA/IIBB $716)'
};

const n = (v) => Number(Number(v || 0).toFixed(2));
const eq = (a, b) => Math.abs(n(a) - n(b)) < 0.005;

async function recalcularSaldoCc(client, ccId) {
    const ccRes = await client.query(
        'SELECT COALESCE(saldo_apertura, 0)::numeric(14,2) AS saldo_apertura FROM public.factura_cuentas_corrientes WHERE id = $1::int FOR UPDATE',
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

async function main() {
    console.log(`🔎 [RECONSTRUIR-NB1007-1312] Base: ${dbName} | Modo: ${applyMode ? 'APPLY' : 'DRY-RUN'}`);
    const client = await pool.connect();
    try {
        await client.query(applyMode ? 'BEGIN' : 'BEGIN READ ONLY');

        const pedRes = await client.query(
            `SELECT * FROM public.nodos_pedidos_vecinos WHERE codigo_pedido = $1 ${applyMode ? 'FOR UPDATE' : ''}`,
            [TARGET.codigo_pedido]
        );
        if (pedRes.rows.length !== 1) {
            throw new Error(`Esperaba exactamente 1 pedido '${TARGET.codigo_pedido}', encontré ${pedRes.rows.length}.`);
        }
        const ped = pedRes.rows[0];
        if (Number(ped.id) !== TARGET.pedido_id) {
            throw new Error(`ID inesperado para ${TARGET.codigo_pedido}: ${ped.id} (esperado ${TARGET.pedido_id}).`);
        }
        if (ped.liquidacion_id !== null && ped.liquidacion_id !== undefined) {
            throw new Error(`ABORTADO: #${TARGET.codigo_pedido} ya fue liquidado (liquidacion_id=${ped.liquidacion_id}).`);
        }

        const itemsRes = await client.query(
            `SELECT * FROM public.nodos_pedidos_items WHERE pedido_id = $1 AND UPPER(sku_nodo) = $2 ${applyMode ? 'FOR UPDATE' : ''}`,
            [TARGET.pedido_id, TARGET.sku]
        );
        if (itemsRes.rows.length !== 1) {
            throw new Error(`Esperaba 1 ítem ${TARGET.sku} en #${TARGET.codigo_pedido}, encontré ${itemsRes.rows.length}.`);
        }
        const item = itemsRes.rows[0];

        const loteRes = await client.query(
            `SELECT * FROM public.nodos_lotes_estacion WHERE id = $1 ${applyMode ? 'FOR UPDATE' : ''}`,
            [TARGET.lote_id]
        );
        if (loteRes.rows.length !== 1) {
            throw new Error(`No se encontró lote #${TARGET.lote_id}.`);
        }
        const lote = loteRes.rows[0];
        if (lote.liquidacion_cerrada || lote.liquidacion_id) {
            throw new Error(`ABORTADO: Lote #${TARGET.lote_id} ya figura liquidado.`);
        }

        const presDetRes = await client.query(
            `SELECT * FROM public.presupuestos_detalles WHERE id_presupuesto = $1 AND UPPER(articulo) = $2 ${applyMode ? 'FOR UPDATE' : ''}`,
            [TARGET.presupuesto_id, TARGET.sku]
        );
        const presDet = presDetRes.rows[0] || null;

        const vecRes = await client.query(
            `SELECT id, nombre_completo, saldo_actual, saldo_custodia_lamda, saldo_custodia_gestor
             FROM public.nodos_vecinos WHERE id = $1 ${applyMode ? 'FOR UPDATE' : ''}`,
            [TARGET.vecino_id]
        );
        if (vecRes.rows.length !== 1) {
            throw new Error(`No se encontró vecino #${TARGET.vecino_id}.`);
        }
        const vec = vecRes.rows[0];

        const vecMovsRes = await client.query(
            `SELECT * FROM public.nodos_vecinos_movimientos_cc
             WHERE vecino_id = $1 AND (pedido_vecino_id = $2 OR id = 25)
             ORDER BY id ASC ${applyMode ? 'FOR UPDATE' : ''}`,
            [TARGET.vecino_id, TARGET.pedido_id]
        );
        const vecMovsApl = vecMovsRes.rows.filter(
            m => Number(m.pedido_vecino_id) === TARGET.pedido_id
                && m.estado_imputacion === 'APLICADO'
                && ['DEBITO_PEDIDO', 'APLICACION_SALDO_FAVOR_LAMDA'].includes(m.tipo_movimiento)
        );
        const vecMovRev = vecMovsRes.rows.filter(m => m.estado_imputacion === 'REVERTIDO');

        const nodoMovsRes = await client.query(
            `SELECT * FROM public.nodos_movimientos_cta_cte
             WHERE nodo_id = $1 AND lote_canasto_id = $2
             ORDER BY id ASC ${applyMode ? 'FOR UPDATE' : ''}`,
            [TARGET.nodo_id, TARGET.lote_id]
        );
        const nMovApl = nodoMovsRes.rows.find(m => m.tipo_movimiento === 'APLICACION_SALDO_FAVOR_VECINO' && Number(m.pedido_vecino_id) === TARGET.pedido_id) || null;
        const nMovDeb = nodoMovsRes.rows.find(m => m.tipo_movimiento === 'DEBITO_RETIRO_LOTE') || null;

        let ccMov = null;
        let ccNodo = null;
        if (lote.movimiento_cc_id) {
            const cmRes = await client.query(
                `SELECT * FROM public.factura_cuenta_corriente_movimientos WHERE id = $1 ${applyMode ? 'FOR UPDATE' : ''}`,
                [Number(lote.movimiento_cc_id)]
            );
            ccMov = cmRes.rows[0] || null;
            if (ccMov) {
                const cRes = await client.query(
                    'SELECT id, codigo_bunker_cliente, saldo, estado FROM public.factura_cuentas_corrientes WHERE id = $1',
                    [Number(ccMov.cuenta_corriente_id)]
                );
                ccNodo = cRes.rows[0] || null;
            }
        }

        const factRes = await client.query(
            `SELECT * FROM public.factura_facturas WHERE id = $1 ${applyMode ? 'FOR UPDATE' : ''}`,
            [TARGET.factura_id]
        );
        const fact = factRes.rows[0] || null;
        let factItem = null;
        if (fact) {
            if (fact.requiere_afip === true || (fact.cae !== null && String(fact.cae).trim() !== '')) {
                throw new Error(`ABORTADO: Factura #${fact.id} tiene CAE/ARCA (requiere_afip=${fact.requiere_afip}, cae=${fact.cae}). No se puede editar silenciosamente.`);
            }
            const fiRes = await client.query(
                `SELECT * FROM public.factura_factura_items WHERE factura_id = $1 ${applyMode ? 'FOR UPDATE' : ''}`,
                [fact.id]
            );
            if (fiRes.rows.length !== 1) {
                throw new Error(`Esperaba 1 ítem en Factura #${fact.id}, encontré ${fiRes.rows.length}.`);
            }
            factItem = fiRes.rows[0];
        }

        // Detectar cambios pendientes (idempotencia)
        const diffs = [];
        const chk = (entidad, campo, actual, objetivo) => {
            if (typeof objetivo === 'number') {
                if (!eq(actual, objetivo)) diffs.push({ entidad, campo, antes: n(actual), despues: n(objetivo) });
            } else if (String(actual ?? '') !== String(objetivo ?? '')) {
                diffs.push({ entidad, campo, antes: actual, despues: objetivo });
            }
        };

        chk('pedido #NB-1007', 'total_vecino', ped.total_vecino, TARGET.venta);
        chk('pedido #NB-1007', 'subtotal_productos_vecino', ped.subtotal_productos_vecino, TARGET.venta);
        chk('pedido #NB-1007', 'total_base_lamda', ped.total_base_lamda, TARGET.base);
        chk('pedido #NB-1007', 'retencion_iva_margen', ped.retencion_iva_margen, TARGET.ret_iva);
        chk('pedido #NB-1007', 'retencion_iibb_margen', ped.retencion_iibb_margen, TARGET.ret_iibb);
        chk('pedido #NB-1007', 'retencion_fiscal_margen', ped.retencion_fiscal_margen, TARGET.ret_total);
        chk('pedido #NB-1007', 'ganancia_total_gestor', ped.ganancia_total_gestor, TARGET.comision);
        chk('pedido #NB-1007', 'monto_acreditado_banco', ped.monto_acreditado_banco, TARGET.venta);
        chk('pedido #NB-1007', 'saldo_favor_aplicado_lamda', ped.saldo_favor_aplicado_lamda, TARGET.venta);

        chk('item #37 MFSPx500', 'precio_unitario_vecino', item.precio_unitario_vecino, TARGET.venta);
        chk('item #37 MFSPx500', 'subtotal_vecino', item.subtotal_vecino, TARGET.venta);
        chk('item #37 MFSPx500', 'precio_unitario_base_lamda', item.precio_unitario_base_lamda, TARGET.base);
        chk('item #37 MFSPx500', 'subtotal_base_lamda', item.subtotal_base_lamda, TARGET.base);
        chk('item #37 MFSPx500', 'ganancia_item_gestor', item.ganancia_item_gestor, TARGET.comision);

        chk('lote #6 CAN-N01-JUE2412', 'total_base_lamda', lote.total_base_lamda, TARGET.base);
        chk('lote #6 CAN-N01-JUE2412', 'total_venta_vecinos', lote.total_venta_vecinos, TARGET.venta);
        chk('lote #6 CAN-N01-JUE2412', 'total_retencion_iva_margen', lote.total_retencion_iva_margen, TARGET.ret_iva);
        chk('lote #6 CAN-N01-JUE2412', 'total_retencion_iibb_margen', lote.total_retencion_iibb_margen, TARGET.ret_iibb);
        chk('lote #6 CAN-N01-JUE2412', 'total_retencion_fiscal_margen', lote.total_retencion_fiscal_margen, TARGET.ret_total);
        chk('lote #6 CAN-N01-JUE2412', 'ganancia_estimada_gestor', lote.ganancia_estimada_gestor, TARGET.comision);

        if (presDet) {
            chk(`presupuesto_det #${presDet.id}`, 'precio1', presDet.precio1, TARGET.base);
            chk(`presupuesto_det #${presDet.id}`, 'valor1', presDet.valor1, TARGET.base);
            chk(`presupuesto_det #${presDet.id}`, 'camp1', presDet.camp1, TARGET.base);
        }

        chk('vecino #6 Diego', 'saldo_actual', vec.saldo_actual, TARGET.custodia_vecino);
        chk('vecino #6 Diego', 'saldo_custodia_lamda', vec.saldo_custodia_lamda, TARGET.custodia_vecino);
        chk('vecino #6 Diego', 'saldo_custodia_gestor', vec.saldo_custodia_gestor, TARGET.custodia_vecino);
        for (const vm of vecMovsApl) {
            chk(`vec_mov #${vm.id} ${vm.tipo_movimiento}`, 'monto', vm.monto, TARGET.venta);
            chk(`vec_mov #${vm.id} ${vm.tipo_movimiento}`, 'saldo_resultante', vm.saldo_resultante, 0);
        }
        for (const vm of vecMovRev) {
            chk(`vec_mov #${vm.id} REVERTIDO`, 'saldo_resultante', vm.saldo_resultante, 0);
        }

        if (nMovApl) chk(`nodos_mov_cc #${nMovApl.id} APL`, 'monto', nMovApl.monto, TARGET.venta);
        if (nMovDeb) {
            chk(`nodos_mov_cc #${nMovDeb.id} DEB`, 'monto', nMovDeb.monto, TARGET.debito_canasto);
            chk(`nodos_mov_cc #${nMovDeb.id} DEB`, 'saldo_resultante', nMovDeb.saldo_resultante, TARGET.saldo_ledger_pre_liq);
        }

        if (ccMov) {
            chk(`cc_mov #${ccMov.id} (${ccNodo?.codigo_bunker_cliente})`, 'monto', ccMov.monto, TARGET.debito_canasto);
            chk(`cc_mov #${ccMov.id} (${ccNodo?.codigo_bunker_cliente})`, 'saldo_resultante', ccMov.saldo_resultante, TARGET.saldo_ledger_pre_liq);
            chk(`cc_mov #${ccMov.id} (${ccNodo?.codigo_bunker_cliente})`, 'descripcion', ccMov.descripcion, TARGET.desc_mov_canasto);
        }

        if (fact && factItem) {
            chk(`fact_item #${factItem.id}`, 'p_unit', factItem.p_unit, TARGET.fact_neto);
            chk(`fact_item #${factItem.id}`, 'imp_neto', factItem.imp_neto, TARGET.fact_neto);
            chk(`fact_item #${factItem.id}`, 'imp_iva', factItem.imp_iva, TARGET.fact_iva);
            chk(`factura #${fact.id}`, 'imp_neto', fact.imp_neto, TARGET.fact_neto);
            chk(`factura #${fact.id}`, 'imp_iva', fact.imp_iva, TARGET.fact_iva);
            chk(`factura #${fact.id}`, 'imp_total', fact.imp_total, TARGET.venta);
            chk(`factura #${fact.id}`, 'imp_iibb', fact.imp_iibb, TARGET.fact_iibb);
            chk(`factura #${fact.id}`, 'imp_dif_iva', fact.imp_dif_iva, TARGET.fact_dif_iva);
            chk(`factura #${fact.id}`, 'ganancia_sin_iibb_total', fact.ganancia_sin_iibb_total, TARGET.fact_gan_sin_iibb);
            chk(`factura #${fact.id}`, 'ganancia_real_total', fact.ganancia_real_total, TARGET.fact_gan_real);
            chk(`factura #${fact.id}`, 'liquidacion_nodo_monto', fact.liquidacion_nodo_monto, TARGET.comision);
        }

        if (diffs.length === 0) {
            await client.query('ROLLBACK');
            console.log('✅ #NB-1007 ya coincide exactamente con la foto histórica del 13/12 (0 cambios pendientes).');
            return;
        }

        console.log(`\n📌 Cambios detectados (${diffs.length}):`);
        console.table(diffs);
        if (!fact) console.log('ℹ️  Factura #554 no presente en esta base (se omitió actualización de factura).');
        if (!ccMov) console.log('ℹ️  Lote #6 sin movimiento_cc_id en esta base (se omitió actualización de cc_mov).');

        if (!applyMode) {
            await client.query('ROLLBACK');
            console.log('\nℹ️  [DRY-RUN] No se modificó ningún dato.');
            return;
        }

        // === APLICAR RECONSTRUCCIÓN ===
        await client.query(
            `UPDATE public.nodos_pedidos_vecinos
             SET total_vecino = $1,
                 subtotal_productos_vecino = $1,
                 total_base_lamda = $2,
                 retencion_iva_margen = $3,
                 retencion_iibb_margen = $4,
                 retencion_fiscal_margen = $5,
                 ganancia_total_gestor = $6,
                 monto_acreditado_banco = $1,
                 saldo_favor_aplicado_lamda = $1,
                 updated_at = NOW()
             WHERE id = $7`,
            [TARGET.venta, TARGET.base, TARGET.ret_iva, TARGET.ret_iibb, TARGET.ret_total, TARGET.comision, TARGET.pedido_id]
        );

        await client.query(
            `UPDATE public.nodos_pedidos_items
             SET precio_unitario_vecino = $1,
                 subtotal_vecino = $1,
                 precio_unitario_base_lamda = $2,
                 subtotal_base_lamda = $2,
                 ganancia_item_gestor = $3
             WHERE id = $4`,
            [TARGET.venta, TARGET.base, TARGET.comision, item.id]
        );

        await client.query(
            `UPDATE public.nodos_lotes_estacion
             SET total_base_lamda = $1,
                 total_venta_vecinos = $2,
                 total_retencion_iva_margen = $3,
                 total_retencion_iibb_margen = $4,
                 total_retencion_fiscal_margen = $5,
                 ganancia_estimada_gestor = $6,
                 updated_at = NOW()
             WHERE id = $7`,
            [TARGET.base, TARGET.venta, TARGET.ret_iva, TARGET.ret_iibb, TARGET.ret_total, TARGET.comision, TARGET.lote_id]
        );

        if (presDet) {
            await client.query(
                `UPDATE public.presupuestos_detalles
                 SET valor1 = $1, precio1 = $1, camp1 = $1, fecha_actualizacion = NOW()
                 WHERE id = $2`,
                [TARGET.base, presDet.id]
            );
        }

        for (const vm of vecMovsApl) {
            await client.query(
                `UPDATE public.nodos_vecinos_movimientos_cc
                 SET monto = $1, saldo_resultante = 0.00
                 WHERE id = $2`,
                [TARGET.venta, vm.id]
            );
        }
        for (const vm of vecMovRev) {
            await client.query(
                `UPDATE public.nodos_vecinos_movimientos_cc
                 SET saldo_resultante = 0.00
                 WHERE id = $1`,
                [vm.id]
            );
        }
        await client.query(
            `UPDATE public.nodos_vecinos
             SET saldo_actual = 0.00,
                 saldo_custodia_lamda = 0.00,
                 saldo_custodia_gestor = 0.00,
                 updated_at = NOW()
             WHERE id = $1`,
            [TARGET.vecino_id]
        );

        if (nMovApl) {
            await client.query(
                `UPDATE public.nodos_movimientos_cta_cte
                 SET monto = $1, saldo_resultante = 0.00
                 WHERE id = $2`,
                [TARGET.venta, nMovApl.id]
            );
        }
        if (nMovDeb) {
            await client.query(
                `UPDATE public.nodos_movimientos_cta_cte
                 SET monto = $1, saldo_resultante = $2, concepto = $3
                 WHERE id = $4`,
                [TARGET.debito_canasto, TARGET.saldo_ledger_pre_liq, TARGET.concepto_mov_lote, nMovDeb.id]
            );
        }

        if (ccMov) {
            const metaPatch = {
                costo_base_lamda: TARGET.base,
                retencion_fiscal_margen: TARGET.ret_total,
                monto_debito_lamda: TARGET.debito_canasto,
                total_venta_vecinos: TARGET.venta,
                ganancia_estimada_gestor: TARGET.comision,
                reconstruido_foto_13_12: true,
                reconstruido_at: new Date().toISOString()
            };
            await client.query(
                `UPDATE public.factura_cuenta_corriente_movimientos
                 SET monto = $1,
                     descripcion = $2,
                     metadatos = COALESCE(metadatos, '{}'::jsonb) || $3::jsonb
                 WHERE id = $4`,
                [TARGET.debito_canasto, TARGET.desc_mov_canasto, JSON.stringify(metaPatch), ccMov.id]
            );
            const nuevoSaldo = await recalcularSaldoCc(client, ccMov.cuenta_corriente_id);
            console.log(`✅ Recalculada ${ccNodo?.codigo_bunker_cliente || ccMov.cuenta_corriente_id}: saldo = ${nuevoSaldo.toFixed(2)}`);
        }

        if (fact && factItem) {
            await client.query(
                `UPDATE public.factura_factura_items
                 SET p_unit = $1, imp_neto = $2, imp_iva = $3
                 WHERE id = $4`,
                [TARGET.fact_neto.toFixed(4), TARGET.fact_neto, TARGET.fact_iva, factItem.id]
            );
            await client.query(
                `UPDATE public.factura_facturas
                 SET imp_neto = $1,
                     imp_iva = $2,
                     imp_total = $3,
                     imp_iibb = $4,
                     imp_dif_iva = $5,
                     ganancia_sin_iibb_total = $6,
                     ganancia_real_total = $7,
                     liquidacion_nodo_monto = $8,
                     updated_at = NOW()
                 WHERE id = $9`,
                [
                    TARGET.fact_neto,
                    TARGET.fact_iva,
                    TARGET.venta,
                    TARGET.fact_iibb,
                    TARGET.fact_dif_iva,
                    TARGET.fact_gan_sin_iibb,
                    TARGET.fact_gan_real,
                    TARGET.comision,
                    fact.id
                ]
            );
            console.log(`✅ Factura interna #${fact.id} actualizada silenciosamente a $${TARGET.venta.toFixed(2)} (sin reenvío WA/Email).`);
        }

        await client.query('COMMIT');
        console.log('\n🎉 [APPLY] Reconstrucción #NB-1007 (foto 13/12) completada con éxito.');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
        await pool.end();
    }
}

main().catch((err) => {
    console.error('❌ [RECONSTRUIR-NB1007-1312] Error:', err.message);
    process.exit(1);
});
