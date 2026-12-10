/**
 * Script idempotente de saneamiento contable y de rentabilidad para #NB-1006 (Cortesía / Prueba comercial).
 * Uso:
 *   node scripts/sanearNB1006CortesiaProduccion.js --dry-run
 *   node scripts/sanearNB1006CortesiaProduccion.js --aplicar
 *   (opcional: --codigo=NB-XXXX para validar sobre un fixture de Laboratorio)
 *
 * Garantías:
 *  - Transaccional (BEGIN / COMMIT / ROLLBACK).
 *  - 100% idempotente: no duplica reversiones si se ejecuta varias veces.
 *  - Jamás modifica stock físico de mercadería ni insumos.
 */
require('dotenv').config();
const { Pool } = require('pg');

const args = process.argv.slice(2);
const aplicar = args.includes('--aplicar');
const dryRun = !aplicar || args.includes('--dry-run');
const codigoArg = (args.find(a => a.startsWith('--codigo=')) || '').split('=')[1] || 'NB-1006';
const codigoPedidoObjetivo = String(codigoArg).trim().toUpperCase();

const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

async function recalcularSaldosCc(client, ccId) {
    const ccRes = await client.query(
        'SELECT saldo_apertura FROM public.factura_cuentas_corrientes WHERE id = $1 LIMIT 1',
        [Number(ccId)]
    );
    const saldoApertura = ccRes.rows.length > 0 ? Number(ccRes.rows[0].saldo_apertura || 0) : 0;
    const movsRes = await client.query(
        `SELECT id, tipo_movimiento, monto
         FROM public.factura_cuenta_corriente_movimientos
         WHERE cuenta_corriente_id = $1
         ORDER BY fecha_movimiento ASC, id ASC`,
        [Number(ccId)]
    );
    let acum = saldoApertura;
    for (const m of movsRes.rows) {
        const val = Number(m.monto || 0);
        if (m.tipo_movimiento === 'DEBITO') acum += val;
        else if (m.tipo_movimiento === 'CREDITO') acum -= val;
        acum = r2(acum);
        await client.query(
            'UPDATE public.factura_cuenta_corriente_movimientos SET saldo_resultante = $1 WHERE id = $2',
            [acum, m.id]
        );
    }
    await client.query(
        'UPDATE public.factura_cuentas_corrientes SET saldo = $1, actualizada_en = NOW() WHERE id = $2',
        [acum, Number(ccId)]
    );
    return acum;
}

async function main() {
    const dbConfig = {
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '5432', 10),
        database: process.env.DB_NAME || 'etiquetas_pruebas',
        user: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || 'taKionga'
    };

    console.log(`🔍 [SANEAR-CORTESIA] Base: ${dbConfig.database}@${dbConfig.host} | Pedido: ${codigoPedidoObjetivo} | Modo: ${dryRun ? 'DRY-RUN (solo lectura/simulación)' : 'APLICAR (escritura atómica)'}`);
    const pool = new Pool(dbConfig);
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const pedRes = await client.query(
            `SELECT npv.*, nm.nombre_marca, nm.codigo_bunker_cliente
             FROM public.nodos_pedidos_vecinos npv
             JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
             WHERE UPPER(npv.codigo_pedido) = $1
             LIMIT 1
             FOR UPDATE OF npv`,
            [codigoPedidoObjetivo]
        );

        if (pedRes.rows.length === 0) {
            throw new Error(`No existe ningún pedido con codigo_pedido = ${codigoPedidoObjetivo} en ${dbConfig.database}`);
        }
        const ped = pedRes.rows[0];
        const motivoCodigo = String(ped.validacion_pago_manual_json?.motivo_codigo || '').toUpperCase();
        if (motivoCodigo !== 'ATENCION_COMERCIAL' && !args.includes('--forzar')) {
            throw new Error(`El pedido ${codigoPedidoObjetivo} tiene motivo_codigo='${motivoCodigo || 'N/A'}' (se esperaba ATENCION_COMERCIAL). Abortando por seguridad.`);
        }

        // Verificar movimiento original en CC si existiera
        let origMov = null;
        if (ped.movimiento_cc_id) {
            const movRes = await client.query(
                `SELECT * FROM public.factura_cuenta_corriente_movimientos WHERE id = $1 LIMIT 1`,
                [Number(ped.movimiento_cc_id)]
            );
            origMov = movRes.rows[0] || null;
        } else {
            const movMetaRes = await client.query(
                `SELECT m.*
                 FROM public.factura_cuenta_corriente_movimientos m
                 JOIN public.factura_cuentas_corrientes cc ON cc.id = m.cuenta_corriente_id
                 WHERE cc.codigo_bunker_cliente = $1
                   AND m.tipo_comprobante = 'DESPACHO_FULFILLMENT_NODO'
                   AND UPPER(COALESCE(m.metadatos->>'codigo_pedido', '')) = $2
                 ORDER BY m.id ASC
                 LIMIT 1`,
                [ped.codigo_bunker_cliente, codigoPedidoObjetivo]
            );
            origMov = movMetaRes.rows[0] || null;
        }

        let yaRevertidoCc = false;
        let montoReversionCc = 0;
        let ccIdObjetivo = origMov ? Number(origMov.cuenta_corriente_id) : null;
        if (origMov && origMov.tipo_movimiento === 'DEBITO') {
            montoReversionCc = r2(origMov.monto);
            const revExistente = await client.query(
                `SELECT id FROM public.factura_cuenta_corriente_movimientos
                 WHERE cuenta_corriente_id = $1
                   AND tipo_comprobante = 'REVERSION_CORTESIA_NODO'
                   AND UPPER(COALESCE(metadatos->>'codigo_pedido', '')) = $2
                 LIMIT 1`,
                [ccIdObjetivo, codigoPedidoObjetivo]
            );
            yaRevertidoCc = revExistente.rows.length > 0;
        }

        // Verificar factura B2C asociada
        const facRes = await client.query(
            `SELECT * FROM public.factura_facturas
             WHERE pedido_nodo_id = $1
               AND COALESCE(estado, '') <> 'ANULADA'
             ORDER BY id DESC
             LIMIT 1
             FOR UPDATE`,
            [Number(ped.id)]
        );
        const fac = facRes.rows[0] || null;

        const modEmpaque = String(ped.empaque_modalidad || '').toUpperCase();
        const costoEmpaqueNeto = modEmpaque === 'PROPIO_GESTOR'
            ? 0
            : r2(Number(ped.costo_empaque_neto || 0) || (Number(ped.empaque_cantidad_usada || 0) * 300));

        let facturaPlan = null;
        if (fac) {
            const merc = r2(fac.costo_mercaderia_total);
            const mo = r2(fac.costo_mano_obra_total);
            const insumos = r2(costoEmpaqueNeto);
            const costoTotalReal = r2(merc + mo + insumos);
            facturaPlan = {
                factura_id: Number(fac.id),
                numero_previo: fac.nro_interno ? `${fac.serie_interna || 'X'}-${fac.nro_interno}` : (fac.cbte_nro || `ID ${fac.id}`),
                imp_total: r2(fac.imp_total),
                costo_mercaderia_total: merc,
                costo_mano_obra_total: mo,
                costo_insumos_antes: r2(fac.costo_insumos_total),
                costo_insumos_despues: insumos,
                costo_estimado_antes: r2(fac.costo_estimado_total),
                costo_estimado_despues: costoTotalReal,
                ganancia_real_antes: r2(fac.ganancia_real_total),
                ganancia_real_despues: r2(-costoTotalReal)
            };
        }

        console.log('📋 Resumen de diagnóstico:');
        console.log(`   - Pedido #${ped.codigo_pedido} (id=${ped.id}, nodo=${ped.nombre_marca}): estado_pago actual='${ped.estado_pago}', es_cortesia=${Boolean(ped.es_cortesia)}, ganancia_gestor=${ped.ganancia_total_gestor}`);
        if (origMov) {
            console.log(`   - CC ${ped.codigo_bunker_cliente} (ccId=${ccIdObjetivo}): débito origen id=${origMov.id} por $${montoReversionCc.toFixed(2)} | ya_revertido=${yaRevertidoCc}`);
        } else {
            console.log(`   - CC ${ped.codigo_bunker_cliente}: sin débito previo que revertir.`);
        }
        if (facturaPlan) {
            console.log(`   - Factura id=${facturaPlan.factura_id} (${facturaPlan.numero_previo}): ganancia_real ${facturaPlan.ganancia_real_antes.toFixed(2)} -> ${facturaPlan.ganancia_real_despues.toFixed(2)} (insumos ${facturaPlan.costo_insumos_antes.toFixed(2)} -> ${facturaPlan.costo_insumos_despues.toFixed(2)})`);
        } else {
            console.log('   - Sin factura asociada activa.');
        }

        if (dryRun) {
            await client.query('ROLLBACK');
            console.log('🔒 [DRY-RUN] Rollback ejecutado. Ningún registro fue modificado.');
            return {
                dry_run: true,
                codigo_pedido: codigoPedidoObjetivo,
                ya_revertido_cc: yaRevertidoCc,
                monto_reversion_cc: montoReversionCc,
                factura_plan: facturaPlan
            };
        }

        // 1) Reclasificar pedido a CORTESIA_BONIFICADA
        await client.query(
            `UPDATE public.nodos_pedidos_vecinos
             SET estado_pago = 'CORTESIA_BONIFICADA',
                 es_cortesia = true,
                 ganancia_total_gestor = 0,
                 retencion_iva_margen = 0,
                 retencion_iibb_margen = 0,
                 retencion_fiscal_margen = 0,
                 updated_at = NOW()
             WHERE id = $1::int`,
            [Number(ped.id)]
        );

        // 2) Compensar débito previo en CC si corresponde (100% idempotente)
        let saldoFinalCc = null;
        if (origMov && origMov.tipo_movimiento === 'DEBITO' && montoReversionCc > 0 && !yaRevertidoCc) {
            await client.query(
                `INSERT INTO public.factura_cuenta_corriente_movimientos (
                    cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                    tipo_comprobante, comprobante_id, descripcion, fecha_movimiento,
                    creado_en, metadatos
                 ) VALUES ($1, 'CREDITO', $2, 0, 'REVERSION_CORTESIA_NODO', NULL, $3, NOW(), NOW(), $4)`,
                [
                    ccIdObjetivo,
                    montoReversionCc,
                    `Reversión por Cortesía Bonificada #${ped.codigo_pedido} (${ped.vecino_nombre}): se bonifica cargo a ${ped.nombre_marca}`,
                    JSON.stringify({
                        pedido_id: Number(ped.id),
                        codigo_pedido: ped.codigo_pedido,
                        movimiento_debito_revertido_id: Number(origMov.id),
                        motivo: 'ATENCION_COMERCIAL'
                    })
                ]
            );
            saldoFinalCc = await recalcularSaldosCc(client, ccIdObjetivo);
        } else if (ccIdObjetivo) {
            const ccNow = await client.query('SELECT saldo FROM public.factura_cuentas_corrientes WHERE id = $1', [ccIdObjetivo]);
            saldoFinalCc = ccNow.rows[0] ? r2(ccNow.rows[0].saldo) : null;
        }

        // 3) Espejo inmutable en nodos_movimientos_cta_cte (idempotente)
        const refExtRev = `REV-CORTESIA-${ped.codigo_pedido}`;
        const revNodoRes = await client.query(
            `SELECT id FROM public.nodos_movimientos_cta_cte
             WHERE nodo_id = $1::int AND referencia_externa = $2 LIMIT 1`,
            [Number(ped.nodo_id), refExtRev]
        );
        if (revNodoRes.rows.length === 0 && montoReversionCc > 0) {
            await client.query(
                `INSERT INTO public.nodos_movimientos_cta_cte (
                    nodo_id, lote_canasto_id, pedido_vecino_id, tipo_movimiento, signo,
                    monto, saldo_resultante, concepto, referencia_externa
                 ) VALUES ($1, NULL, $2, 'REVERSION_DEBITO_CORTESIA', -1, $3, $4, $5, $6)`,
                [
                    Number(ped.nodo_id),
                    Number(ped.id),
                    montoReversionCc,
                    saldoFinalCc !== null ? saldoFinalCc : 0,
                    `Reversión de débito despacho #${ped.codigo_pedido} por Cortesía Bonificada ($0,00 al Nodo)`,
                    refExtRev
                ]
            );
        }

        // 4) Actualizar factura B2C asociada con pérdida real asumida por LAMDA
        if (facturaPlan) {
            await client.query(
                `UPDATE public.factura_facturas
                 SET es_cortesia = true,
                     liquidacion_nodo_monto = 0.00,
                     costo_empaque_real = $1,
                     costo_insumos_total = $2,
                     costo_estimado_total = $3,
                     imp_iibb = 0.00,
                     imp_dif_iva = 0.00,
                     ganancia_sin_iibb_total = $4,
                     ganancia_real_total = $5,
                     foto_capturada = true,
                     updated_at = NOW()
                 WHERE id = $6::int`,
                [
                    facturaPlan.costo_insumos_despues,
                    facturaPlan.costo_insumos_despues,
                    facturaPlan.costo_estimado_despues,
                    facturaPlan.ganancia_real_despues,
                    facturaPlan.ganancia_real_despues,
                    facturaPlan.factura_id
                ]
            );
        }

        await client.query('COMMIT');
        console.log(`✅ [APLICADO] #${ped.codigo_pedido} saneado como CORTESIA_BONIFICADA. Saldo CC=${saldoFinalCc !== null ? '$' + saldoFinalCc.toFixed(2) : 'N/A'}`);
        return {
            dry_run: false,
            codigo_pedido: codigoPedidoObjetivo,
            saldo_final_cc: saldoFinalCc,
            ya_estaba_revertido_cc: yaRevertidoCc,
            factura_actualizada: facturaPlan
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
        await pool.end();
    }
}

if (require.main === module) {
    main()
        .then(() => process.exit(0))
        .catch(err => {
            console.error('❌ [SANEAR-CORTESIA] Error:', err.message);
            process.exit(1);
        });
}

module.exports = { main };
