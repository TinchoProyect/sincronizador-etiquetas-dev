#!/usr/bin/env node
'use strict';

/**
 * Saneamiento Idempotente de Saldos Residuales en stock_mantenimiento y Sincronización de NCs Externas
 * ---------------------------------------------------------------------------------------------------
 * Resuelve únicamente (sobre artículos presentes en public.bunker_articulos, ignorando legacy):
 *  1. Limpia saldos residuales fantasma en stock_real_consolidado.stock_mantenimiento donde el saldo
 *     real vivo en mantenimiento_movimientos es menor (ej. DEx5, DSSCX10, GDFX1 cerrados/revertidos).
 *     Nunca modifica stock_consolidado (stock sano de Ventas) ni códigos legacy.
 *  2. Sincroniza el estado a 'CONCILIADO' en movimientos vivos 'PENDIENTE' que ya poseen NC APROBADA
 *     en factura_facturas emitida desde Presupuestos/Facturación (ej. #441 CCDEX2 / orden #8234936 -> NC #514),
 *     dejando intacto stock_mantenimiento para que el operador elija el destino físico en pantalla.
 *  3. Verifica invarianza absoluta de Regla N° 0 (0 cambios en bunker_lista_articulos).
 *
 * Modos de uso:
 *   node scripts/sanearMantenimientoYDescartesStock.js --dry-run
 *   node scripts/sanearMantenimientoYDescartesStock.js --dry-run --cloud
 *   node scripts/sanearMantenimientoYDescartesStock.js --aplicar
 *   DB_NAME=etiquetas node scripts/sanearMantenimientoYDescartesStock.js --aplicar --confirmar-produccion
 */

require('dotenv').config();
const { execSync } = require('child_process');
const { getSharedPool } = require('../src/shared/pgPoolFactory');

const CLOUD_HOST = process.env.CLOUD_SSH_HOST || '34.39.187.220';
const CLOUD_USER = process.env.CLOUD_SSH_USER || 'lamda_admin';
const CLOUD_DB = 'etiquetas';

function parseArgs(argv) {
    const flags = new Set(argv.slice(2));
    const aplicar = flags.has('--aplicar');
    const dryRun = flags.has('--dry-run') || !aplicar;
    const cloud = flags.has('--cloud');
    const confirmarProduccion = flags.has('--confirmar-produccion');
    return { aplicar, dryRun, cloud, confirmarProduccion };
}

function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
}

function fmtNum(n, dec = 2) {
    return Number(n || 0).toLocaleString('es-AR', {
        minimumFractionDigits: dec,
        maximumFractionDigits: dec
    });
}

function fmtMoney(n) {
    const val = Number(n) || 0;
    const sign = val < 0 ? '-' : '';
    return `${sign}$${fmtNum(Math.abs(val), 2)}`;
}

function construirSqlAuditoriaJson() {
    return `
WITH vivos_por_bunker AS (
    SELECT
        UPPER(BTRIM(ba.articulo_id)) AS sku_u,
        ba.articulo_id,
        COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), NULLIF(BTRIM(ba.descripcion), ''), ba.articulo_id) AS descripcion,
        COALESCE(ba.costo_base, 0)::numeric(14,2) AS costo_base,
        COALESCE(ba.porcentaje_iva, 21.00)::numeric(6,2) AS porcentaje_iva,
        COALESCE(ba.kilos_unidad, 0)::numeric(12,3) AS kilos_unidad,
        COALESCE((
            SELECT SUM(mm.cantidad)::numeric(14,4)
            FROM public.mantenimiento_movimientos mm
            WHERE mm.estado IN ('PENDIENTE', 'CONCILIADO', 'BORRADOR', 'EN_TRATAMIENTO')
              AND mm.tipo_movimiento IN ('INGRESO', 'TRASLADO_INTERNO_VENTAS', 'TRASLADO_INTERNO_INGREDIENTES', 'RETORNO_TRATAMIENTO', 'RETIRO_TRATAMIENTO')
              AND mm.cantidad > 0.0001
              AND (
                  UPPER(BTRIM(mm.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
                  OR (ba.codigo_barras IS NOT NULL AND BTRIM(ba.codigo_barras) <> '' AND BTRIM(mm.articulo_numero) = BTRIM(ba.codigo_barras))
              )
        ), 0)::numeric(14,4) AS saldo_vivo_real
    FROM public.bunker_articulos ba
),
bunker_mant AS (
    SELECT
        vb.articulo_id,
        vb.descripcion,
        vb.costo_base,
        vb.porcentaje_iva,
        vb.kilos_unidad,
        COALESCE(src.stock_consolidado, 0)::numeric(14,4) AS stock_sano,
        COALESCE(src.stock_mantenimiento, 0)::numeric(14,4) AS stock_mantenimiento_actual,
        vb.saldo_vivo_real,
        (COALESCE(src.stock_mantenimiento, 0) - vb.saldo_vivo_real)::numeric(14,4) AS exceso_fantasma,
        (ABS(COALESCE(src.stock_mantenimiento, 0) - vb.saldo_vivo_real) > 0.0001) AS requiere_ajuste
    FROM vivos_por_bunker vb
    LEFT JOIN public.stock_real_consolidado src
        ON UPPER(BTRIM(src.articulo_numero)) = vb.sku_u
    WHERE COALESCE(src.stock_mantenimiento, 0) > 0.0001
       OR COALESCE(src.stock_mantenimiento, 0) < -0.0001
       OR vb.saldo_vivo_real > 0.0001
    ORDER BY vb.articulo_id
),
legacy_mant AS (
    SELECT
        src.articulo_numero,
        COALESCE(src.stock_mantenimiento, 0)::numeric(14,4) AS stock_mantenimiento,
        COALESCE(src.stock_consolidado, 0)::numeric(14,4) AS stock_sano
    FROM public.stock_real_consolidado src
    WHERE COALESCE(src.stock_mantenimiento, 0) <> 0
      AND NOT EXISTS (
          SELECT 1 FROM public.bunker_articulos ba
          WHERE UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(src.articulo_numero))
      )
    ORDER BY src.articulo_numero
),
ncs_externas_vivas AS (
    SELECT
        mm.id AS mov_id,
        mm.articulo_numero,
        mm.cantidad::numeric(14,4) AS cantidad,
        mm.estado AS mov_estado,
        mm.id_presupuesto_origen,
        p.factura_id AS presup_factura_id,
        ff.id AS nc_id,
        ff.tipo_cbte,
        ff.pto_vta,
        ff.cbte_nro,
        ff.cae,
        ff.estado AS nc_estado_afip,
        ff.fecha_emision,
        EXISTS (
            SELECT 1
            FROM public.stock_ventas_movimientos svm
            WHERE UPPER(BTRIM(svm.articulo_numero)) = UPPER(BTRIM(mm.articulo_numero))
              AND LOWER(COALESCE(svm.origen_ingreso, '')) = 'facturacion'
              AND LOWER(COALESCE(svm.tipo, '')) IN ('ingreso', 'reversion', 'devolucion')
              AND ff.cbte_nro IS NOT NULL
              AND (
                  COALESCE(svm.observaciones, '') ILIKE '%#' || ff.pto_vta::text || '-' || ff.cbte_nro::text || '%'
                  OR COALESCE(svm.observaciones, '') ILIKE '%' || LPAD(COALESCE(ff.pto_vta, 0)::text, 4, '0') || '-' || LPAD(ff.cbte_nro::text, 8, '0') || '%'
              )
        ) AS nc_ya_sumo_stock_ventas
    FROM public.mantenimiento_movimientos mm
    LEFT JOIN public.presupuestos p ON p.id = mm.id_presupuesto_origen
    JOIN public.factura_facturas ff
      ON ff.tipo_cbte IN (3, 8, 13)
     AND ff.estado IN ('APROBADA', 'APROBADA_LOCAL')
     AND (
         (p.factura_id IS NOT NULL AND ff.id = p.factura_id)
         OR (mm.id_presupuesto_origen IS NOT NULL AND ff.presupuesto_id = mm.id_presupuesto_origen)
     )
    WHERE mm.estado IN ('PENDIENTE', 'CONCILIADO', 'BORRADOR', 'EN_TRATAMIENTO')
      AND mm.tipo_movimiento IN ('INGRESO', 'RETIRO_TRATAMIENTO', 'RETORNO_TRATAMIENTO')
      AND mm.cantidad > 0.0001
    ORDER BY mm.id DESC
),
regla0 AS (
    SELECT
        COUNT(*)::int AS total_filas,
        COUNT(*) FILTER (WHERE lista_id <> 8 AND COALESCE(disponible, false) = true)::int AS b2b_activas,
        COALESCE(SUM(COALESCE(precio_final, 0)) FILTER (WHERE lista_id <> 8 AND COALESCE(disponible, false) = true), 0)::numeric(18,4) AS b2b_suma_precio_final
    FROM public.bunker_lista_articulos
)
SELECT jsonb_build_object(
    'db_actual', current_database(),
    'fecha', NOW(),
    'bunker_mant', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM bunker_mant t), '[]'::jsonb),
    'legacy_mant', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM legacy_mant t), '[]'::jsonb),
    'ncs_externas_vivas', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM ncs_externas_vivas t), '[]'::jsonb),
    'regla0', (SELECT to_jsonb(r) FROM regla0 r)
)::text AS payload_json;
`;
}

async function leerEstadoAuditoria({ cloud, pool }) {
    const query = construirSqlAuditoriaJson();
    if (cloud) {
        const sqlScript = [
            'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;',
            'BEGIN READ ONLY;',
            query.trim(),
            'COMMIT;'
        ].join('\n');
        const cmd = `ssh -T -o StrictHostKeyChecking=no ${CLOUD_USER}@${CLOUD_HOST} "sudo -u postgres psql -d ${CLOUD_DB} -t -A -v ON_ERROR_STOP=1"`;
        const out = execSync(cmd, {
            input: sqlScript,
            encoding: 'utf8',
            maxBuffer: 1024 * 1024 * 10
        });
        const firstBrace = out.indexOf('{');
        const lastBrace = out.lastIndexOf('}');
        if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
            throw new Error(`No se recibió JSON desde Cloud SSH. Salida: ${out.slice(0, 300)}`);
        }
        return JSON.parse(out.slice(firstBrace, lastBrace + 1));
    }
    const res = await pool.query(query);
    return JSON.parse(res.rows[0].payload_json);
}

function imprimirReporte(estado, { cloud, dryRun }) {
    const modoTag = dryRun ? (cloud ? 'DRY-RUN SOLO LECTURA EN CLOUD' : 'DRY-RUN LOCAL') : 'RESULTADO TRAS APLICACIÓN';
    console.log('==================================================================================');
    console.log(`🧹 SANEAMIENTO DE MANTENIMIENTO Y DESCARTES (${modoTag} · DB: ${estado.db_actual})`);
    console.log('==================================================================================');

    console.log('\n1) Stock Mantenimiento en Artículos Búnker (Antes -> Después):');
    const rows = estado.bunker_mant || [];
    if (rows.length === 0) {
        console.log('   - Sin ítems Búnker con stock_mantenimiento o movimientos vivos.');
    } else {
        let totalAntesNeto = 0;
        let totalDespuesNeto = 0;
        for (const r of rows) {
            const act = Number(r.stock_mantenimiento_actual || 0);
            const vivo = Number(r.saldo_vivo_real || 0);
            const costo = Number(r.costo_base || 0);
            const netoAntes = round2(act * costo);
            const netoDesp = round2(vivo * costo);
            totalAntesNeto = round2(totalAntesNeto + netoAntes);
            totalDespuesNeto = round2(totalDespuesNeto + netoDesp);
            const acc = r.requiere_ajuste ? `AJUSTAR (${fmtNum(act, 3)} -> ${fmtNum(vivo, 3)})` : 'INTACTO (vivo real)';
            console.log(
                `   • ${r.articulo_id.padEnd(10)} | ${String(r.descripcion).slice(0, 32).padEnd(32)} | ` +
                `Antes: ${fmtNum(act, 3)} u. (${fmtMoney(netoAntes)}) -> Después: ${fmtNum(vivo, 3)} u. (${fmtMoney(netoDesp)}) | ${acc}`
            );
        }
        console.log(
            `   TOTAL CUARENTENA BÚNKER NETO: ${fmtMoney(totalAntesNeto)} -> ${fmtMoney(totalDespuesNeto)} ` +
            `(Delta: ${fmtMoney(round2(totalDespuesNeto - totalAntesNeto))})`
        );
    }

    console.log('\n2) Movimientos vivos en Mantenimiento con NC Aprobada detectada en Facturación:');
    const ncs = estado.ncs_externas_vivas || [];
    if (ncs.length === 0) {
        console.log('   - Ninguno pendiente de sincronizar.');
    } else {
        for (const n of ncs) {
            const pto = String(n.pto_vta || 0).padStart(4, '0');
            const cbt = String(n.cbte_nro || 0).padStart(8, '0');
            const tipoTxt = n.tipo_cbte === 3 ? 'NC A' : (n.tipo_cbte === 8 ? 'NC B' : (n.tipo_cbte === 13 ? 'NC C' : `Cbte ${n.tipo_cbte}`));
            console.log(
                `   • Mov #${n.mov_id} (${n.articulo_numero} x ${fmtNum(n.cantidad, 3)} u.) | Orden #${n.id_presupuesto_origen} | ` +
                `${tipoTxt} ${pto}-${cbt} (CAE ${n.cae || '—'}) | Estado Mov: ${n.mov_estado} -> CONCILIADO | ` +
                `¿NC sumó stock sano antes?: ${n.nc_ya_sumo_stock_ventas ? 'SÍ (bloquear duplicación)' : 'NO (habilitado a liberar a Ventas)'}`
            );
        }
    }

    console.log('\n3) Códigos Legacy fuera de bunker_articulos (IGNORADOS, 0 cambios):');
    const legs = estado.legacy_mant || [];
    if (legs.length === 0) {
        console.log('   - Ninguno.');
    } else {
        for (const l of legs) {
            console.log(`   • ${l.articulo_numero}: stock_mantenimiento=${fmtNum(l.stock_mantenimiento, 3)}, stock_sano=${fmtNum(l.stock_sano, 2)} [SIN TOCAR]`);
        }
    }

    const r0 = estado.regla0 || {};
    console.log(`\n4) Regla N° 0 (bunker_lista_articulos): ${r0.b2b_activas} filas B2B activas | suma=${fmtMoney(r0.b2b_suma_precio_final)} (0 modificaciones)\n`);
}

async function aplicarSaneamiento(pool, estadoAntes) {
    const client = await pool.connect();
    let ajustadosStock = 0;
    let sincronizadosMov = 0;

    try {
        await client.query('BEGIN');

        for (const r of (estadoAntes.bunker_mant || [])) {
            if (!r.requiere_ajuste) continue;
            const vivo = Number(r.saldo_vivo_real || 0);
            const resUpd = await client.query(`
                UPDATE public.stock_real_consolidado
                SET stock_mantenimiento = $1,
                    ultima_actualizacion = NOW()
                WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))
                  AND ABS(COALESCE(stock_mantenimiento, 0) - $1) > 0.0001
                RETURNING articulo_numero, stock_mantenimiento
            `, [vivo, r.articulo_id]);
            ajustadosStock += resUpd.rowCount;
        }

        for (const n of (estadoAntes.ncs_externas_vivas || [])) {
            if (n.mov_estado === 'CONCILIADO') continue;
            const pto = String(n.pto_vta || 0).padStart(4, '0');
            const cbt = String(n.cbte_nro || 0).padStart(8, '0');
            const tag = `[Sync NC #${n.nc_id}: ${pto}-${cbt}]`;
            const resSync = await client.query(`
                UPDATE public.mantenimiento_movimientos
                SET estado = 'CONCILIADO',
                    observaciones = CASE
                        WHEN COALESCE(observaciones, '') LIKE '%' || $2 || '%' THEN observaciones
                        ELSE COALESCE(observaciones, '') || ' ' || $2
                    END
                WHERE id = $1
                  AND estado = 'PENDIENTE'
                RETURNING id
            `, [n.mov_id, tag]);
            sincronizadosMov += resSync.rowCount;
        }

        await client.query('COMMIT');
        return { ajustadosStock, sincronizadosMov };
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }
}

async function main() {
    const opts = parseArgs(process.argv);

    if (opts.aplicar && opts.cloud) {
        console.error('❌ Prohibido usar --aplicar junto a --cloud. Para aplicar en Producción debe ejecutarse en el nodo con DB_NAME=etiquetas --aplicar --confirmar-produccion.');
        process.exit(1);
    }

    const dbName = process.env.DB_NAME || 'etiquetas_pruebas';
    if (opts.aplicar && dbName === 'etiquetas' && !opts.confirmarProduccion) {
        console.error('❌ Seguridad: para aplicar sobre DB_NAME=etiquetas (Producción) debe incluir --confirmar-produccion.');
        process.exit(1);
    }

    const pool = opts.cloud ? null : getSharedPool({ database: dbName });
    try {
        const estadoAntes = await leerEstadoAuditoria({ cloud: opts.cloud, pool });
        imprimirReporte(estadoAntes, { cloud: opts.cloud, dryRun: true });

        if (!opts.aplicar) {
            console.log('ℹ️ Modo --dry-run finalizado: no se modificó ningún dato.');
            return;
        }

        const resApp = await aplicarSaneamiento(pool, estadoAntes);
        console.log(`✅ Saneamiento aplicado: ${resApp.ajustadosStock} saldo(s) residuales limpiados en stock_mantenimiento, ${resApp.sincronizadosMov} movimiento(s) sincronizados a CONCILIADO.`);

        const estadoDespues = await leerEstadoAuditoria({ cloud: false, pool });
        imprimirReporte(estadoDespues, { cloud: false, dryRun: false });

        if (
            Number(estadoAntes.regla0?.b2b_activas) !== Number(estadoDespues.regla0?.b2b_activas) ||
            String(estadoAntes.regla0?.b2b_suma_precio_final) !== String(estadoDespues.regla0?.b2b_suma_precio_final)
        ) {
            throw new Error('¡ALERTA REGLA N° 0! Cambió bunker_lista_articulos inesperadamente.');
        }
    } finally {
        if (pool && typeof pool.end === 'function') {
            await pool.end();
        }
    }
}

main().catch((err) => {
    console.error('❌ Error fatal:', err.message);
    process.exit(1);
});
