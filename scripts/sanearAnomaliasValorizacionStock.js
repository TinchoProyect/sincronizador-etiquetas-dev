#!/usr/bin/env node
'use strict';

/**
 * Saneamiento Puntual e Idempotente de Anomalías de Valorización de Stock
 * -------------------------------------------------------------------------
 * Resuelve únicamente:
 *  1. Ingrediente #102 (Arroz Sushi): compensación auditada (-423.72 kg) por error
 *     decimal en movimiento #9379 del 13/10/2026 (428 tipeado en lugar de 4.28).
 *  2. Barrido seguro de basura de Test E2E (#8881, #8882, ART-TEST) verificando
 *     ausencia total de vínculos reales antes de eliminar.
 *  3. Sincronización de bunker_articulos.costo_base al costo exacto de su receta
 *     vigente para EMB-1IUEZ8, HIOX5, LNX5, PALUx5 y SLX5 (Regla N° 0 intacta:
 *     cero cambios en bunker_lista_articulos.precio_final / disponible).
 *
 * Modos de uso:
 *   node scripts/sanearAnomaliasValorizacionStock.js --dry-run
 *   node scripts/sanearAnomaliasValorizacionStock.js --dry-run --cloud
 *   node scripts/sanearAnomaliasValorizacionStock.js --aplicar
 *   node scripts/sanearAnomaliasValorizacionStock.js --aplicar --confirmar-produccion
 */

require('dotenv').config();
const { execSync } = require('child_process');
const { getSharedPool } = require('../src/shared/pgPoolFactory');

const TAG_ARROZ_SUSHI = '[SANEAMIENTO_ARROZ_SUSHI_ID_9379]';
const DELTA_ARROZ_SUSHI = -423.72;
const TARGET_SKUS = ['EMB-1IUEZ8', 'HIOX5', 'LNX5', 'PALUx5', 'SLX5'];
const TARGET_SKUS_UPPER = TARGET_SKUS.map((s) => s.toUpperCase());
const TEST_ING_IDS = [8881, 8882];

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

function fmtMoney(n) {
    const val = Number(n) || 0;
    const sign = val < 0 ? '-' : '';
    const abs = Math.abs(val);
    return `${sign}$${abs.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtSignedMoney(n) {
    const val = round2(n);
    if (val > 0) return `+${fmtMoney(val)}`;
    return fmtMoney(val);
}

function fmtNum(n, dec = 2) {
    return Number(n || 0).toLocaleString('es-AR', {
        minimumFractionDigits: dec,
        maximumFractionDigits: dec
    });
}

function construirSqlAuditoriaJson() {
    const skusArraySql = TARGET_SKUS_UPPER.map((s) => `'${s}'`).join(', ');
    return `
WITH target_skus AS (
  SELECT UNNEST(ARRAY[${skusArraySql}]) AS sku_u
),
ing102 AS (
  SELECT
    i.id,
    i.nombre,
    COALESCE(i.stock_actual, 0)::numeric(14,4) AS stock_actual,
    COALESCE(i.stock_bultos, 0)::numeric(14,4) AS stock_bultos,
    COALESCE(i.costo_patron, 0)::numeric(14,2) AS costo_patron,
    COALESCE(
      (SELECT ba_v.porcentaje_iva FROM public.bunker_articulos ba_v
       WHERE i.articulo_vinculado_numero IS NOT NULL
         AND LOWER(TRIM(ba_v.articulo_id)) = LOWER(TRIM(i.articulo_vinculado_numero))
         AND ba_v.porcentaje_iva IS NOT NULL LIMIT 1),
      21.00
    )::numeric(6,2) AS iva_pct,
    EXISTS (
      SELECT 1 FROM public.ingredientes_movimientos im
      WHERE im.ingrediente_id = 102
        AND im.observaciones LIKE '%${TAG_ARROZ_SUSHI}%'
    ) AS ya_saneado,
    EXISTS (
      SELECT 1 FROM public.ingredientes_movimientos im
      WHERE im.id = 9379 AND im.ingrediente_id = 102 AND im.kilos = 428
    ) AS mov_9379_valido
  FROM public.ingredientes i
  WHERE i.id = 102
),
ing102_movs AS (
  SELECT id, fecha, tipo, kilos, bultos, stock_anterior, carro_id, observaciones
  FROM public.ingredientes_movimientos
  WHERE ingrediente_id = 102 AND id >= 9379
  ORDER BY id ASC
),
test_ings AS (
  SELECT
    i.id,
    i.nombre,
    COALESCE(i.stock_actual, 0)::numeric(14,4) AS stock_actual,
    COALESCE(i.costo_patron, 0)::numeric(14,2) AS costo_patron,
    (SELECT COUNT(*)::int FROM public.ingredientes_movimientos im WHERE im.ingrediente_id = i.id) AS cnt_movs,
    (SELECT COUNT(*)::int FROM public.receta_ingredientes ri WHERE ri.ingrediente_id = i.id) AS cnt_recetas,
    (SELECT COUNT(*)::int FROM public.ingrediente_composicion ic WHERE ic.mix_id = i.id OR ic.ingrediente_id = i.id) AS cnt_composicion,
    (SELECT COUNT(*)::int FROM public.ingrediente_bunker_articulos iba WHERE iba.ingrediente_id = i.id) AS cnt_ing_bunker,
    (SELECT COUNT(*)::int FROM public.ingrediente_articulos_nutrientes ian WHERE ian.ingrediente_id = i.id) AS cnt_nutrientes,
    (SELECT COUNT(*)::int FROM public.ingredientes_stock_usuarios isu WHERE isu.ingrediente_id = i.id) AS cnt_stock_usuarios,
    (SELECT COUNT(*)::int FROM public.colaborador_stock_satelite css WHERE css.ingrediente_id = i.id) AS cnt_satelite,
    (SELECT COUNT(*)::int FROM public.bunker_lotes_destinos bld WHERE bld.destino_id = i.id::text) AS cnt_lotes_dest,
    (SELECT COUNT(*)::int FROM public.mantenimiento_movimientos mm WHERE mm.ingrediente_id = i.id) AS cnt_mant,
    (SELECT COUNT(*)::int FROM public.articulos_produccion_externa_relacion u WHERE u.ingrediente_espejo_id = i.id) AS cnt_up_rel,
    (SELECT COUNT(*)::int FROM public.nodos_articulos_catalogo nac WHERE nac.ingrediente_origen_id = i.id OR nac.insumo_envase_id = i.id) AS cnt_nodos_cat,
    (SELECT COUNT(*)::int FROM public.nodos_propuestas_fracciones npf WHERE npf.ingrediente_sugerido_id = i.id OR npf.insumo_envase_sugerido_id = i.id) AS cnt_nodos_prop,
    (SELECT COUNT(*)::int FROM public.ingredientes_sustituciones_log isl WHERE isl.origen_ingrediente_id = i.id OR isl.destino_ingrediente_id = i.id) AS cnt_sust,
    (SELECT COUNT(*)::int FROM public.ingredientes_ajustes ia WHERE ia.ingrediente_id = i.id) AS cnt_ajustes,
    (SELECT COUNT(*)::int FROM public.ingredientes ih WHERE ih.padre_id = i.id) AS cnt_hijos
  FROM public.ingredientes i
  WHERE i.id = ANY(ARRAY[${TEST_ING_IDS.join(', ')}])
  ORDER BY i.id
),
art_test_info AS (
  SELECT
    (SELECT COUNT(*)::int FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'ART-TEST') AS cnt_src,
    (SELECT COALESCE(SUM(stock_consolidado), 0)::numeric(14,4) FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'ART-TEST') AS stock_src,
    (SELECT COUNT(*)::int FROM public.stock_ventas_movimientos WHERE UPPER(BTRIM(articulo_numero)) = 'ART-TEST') AS cnt_svm,
    (SELECT COUNT(*)::int FROM public.bunker_articulos WHERE UPPER(BTRIM(articulo_id)) = 'ART-TEST') AS cnt_bunker,
    (SELECT COUNT(*)::int FROM public.articulos WHERE UPPER(BTRIM(numero)) = 'ART-TEST') AS cnt_articulos,
    (SELECT COUNT(*)::int FROM public.presupuestos_detalles WHERE UPPER(BTRIM(articulo)) = 'ART-TEST') AS cnt_presupuestos,
    (SELECT COUNT(*)::int FROM public.bunker_lotes_destinos WHERE UPPER(BTRIM(destino_id)) = 'ART-TEST') AS cnt_lotes,
    (SELECT COUNT(*)::int FROM public.mantenimiento_movimientos WHERE UPPER(BTRIM(articulo_numero)) = 'ART-TEST') AS cnt_mant
),
latest_rec AS (
  SELECT DISTINCT ON (UPPER(BTRIM(r.articulo_numero)))
    r.id AS receta_id,
    UPPER(BTRIM(r.articulo_numero)) AS sku_u
  FROM public.recetas r
  WHERE UPPER(BTRIM(r.articulo_numero)) IN (SELECT sku_u FROM target_skus)
  ORDER BY UPPER(BTRIM(r.articulo_numero)), r.fecha_creacion DESC NULLS LAST, r.id DESC
),
skus_audit AS (
  SELECT
    ba.articulo_id,
    COALESCE(ba.descripcion_generada, ba.descripcion, ba.articulo_id) AS descripcion,
    COALESCE(src.stock_consolidado, 0)::numeric(14,4) AS stock_consolidado,
    COALESCE(ba.kilos_unidad, 0)::numeric(12,2) AS kilos_unidad,
    COALESCE(ba.costo_base, 0)::numeric(14,2) AS costo_base_actual,
    COALESCE(ba.porcentaje_iva, 21.00)::numeric(6,2) AS porcentaje_iva,
    lr.receta_id,
    ROUND(COALESCE((
      SELECT SUM(ri.cantidad * COALESCE(i.costo_patron, 0))
      FROM public.receta_ingredientes ri
      JOIN public.ingredientes i ON i.id = ri.ingrediente_id
      WHERE ri.receta_id = lr.receta_id
    ), 0), 2)::numeric(14,2) AS costo_receta,
    COALESCE((SELECT COUNT(*)::int FROM public.receta_insumos r_in WHERE r_in.receta_id = lr.receta_id), 0) AS cnt_receta_insumos,
    COALESCE((SELECT COUNT(*)::int FROM public.receta_articulos r_ar WHERE r_ar.receta_id = lr.receta_id), 0) AS cnt_receta_articulos,
    (
      SELECT STRING_AGG(i.id::text || ':' || i.nombre || ' (' || ROUND(ri.cantidad, 4) || ' x $' || ROUND(COALESCE(i.costo_patron, 0), 2) || ')', ' + ' ORDER BY i.id)
      FROM public.receta_ingredientes ri
      JOIN public.ingredientes i ON i.id = ri.ingrediente_id
      WHERE ri.receta_id = lr.receta_id
    ) AS formula
  FROM target_skus ts
  LEFT JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = ts.sku_u
  LEFT JOIN public.stock_real_consolidado src ON UPPER(BTRIM(src.articulo_numero)) = ts.sku_u
  LEFT JOIN latest_rec lr ON lr.sku_u = ts.sku_u
  ORDER BY ts.sku_u
),
regla0 AS (
  SELECT
    COUNT(*)::int AS filas,
    COALESCE(SUM(COALESCE(precio_final, 0)), 0)::numeric(18,4) AS suma_precio_final,
    COUNT(*) FILTER (WHERE COALESCE(disponible, false) = true)::int AS disponibles
  FROM public.bunker_lista_articulos
  WHERE UPPER(BTRIM(articulo_numero)) IN (SELECT sku_u FROM target_skus)
)
SELECT json_build_object(
  'database', current_database(),
  'timestamp', now(),
  'ing102', (SELECT row_to_json(ing102) FROM ing102 LIMIT 1),
  'ing102_movs', COALESCE((SELECT json_agg(row_to_json(ing102_movs)) FROM ing102_movs), '[]'::json),
  'test_ings', COALESCE((SELECT json_agg(row_to_json(test_ings)) FROM test_ings), '[]'::json),
  'art_test', (SELECT row_to_json(art_test_info) FROM art_test_info),
  'skus', COALESCE((SELECT json_agg(row_to_json(skus_audit)) FROM skus_audit), '[]'::json),
  'regla0', (SELECT row_to_json(regla0) FROM regla0)
)::text AS payload_json;
`;
}

function ejecutarAuditoriaCloudSoloLectura() {
    const sql = [
        'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;',
        'BEGIN READ ONLY;',
        construirSqlAuditoriaJson(),
        'COMMIT;'
    ].join('\n');
    const raw = execSync(
        `ssh -T -o StrictHostKeyChecking=no -o ConnectTimeout=15 ${CLOUD_USER}@${CLOUD_HOST} "sudo -u postgres psql -d ${CLOUD_DB} -v ON_ERROR_STOP=1 -t -A"`,
        { input: sql, encoding: 'utf8', windowsHide: true, timeout: 30000 }
    );
    const jsonLine = raw
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.startsWith('{') && l.endsWith('}'));
    if (!jsonLine) {
        throw new Error(`No se recibió JSON válido desde Cloud psql. Salida:\n${raw}`);
    }
    return JSON.parse(jsonLine);
}

async function ejecutarAuditoriaLocal(client) {
    const res = await client.query(construirSqlAuditoriaJson());
    const raw = res.rows[0]?.payload_json;
    if (!raw) throw new Error('No se obtuvo payload JSON de auditoría local.');
    return JSON.parse(raw);
}

function evaluarPlanSaneamiento(audit) {
    const plan = {
        op1: { estado: 'PENDIENTE', deltaKg: 0, stockAntes: 0, stockDespues: 0, netoAntes: 0, netoDespues: 0, ivaPct: 21, bloqueo: null },
        op2: { ingredientes: [], artTest: null },
        op3: [],
        regla0: audit.regla0 || { filas: 0, suma_precio_final: '0', disponibles: 0 }
    };

    // 1. Arroz Sushi #102
    const ing102 = audit.ing102;
    if (!ing102) {
        plan.op1 = { estado: 'NO_ENCONTRADO', bloqueo: 'Ingrediente #102 no existe en public.ingredientes.' };
    } else {
        const stockAntes = Number(ing102.stock_actual || 0);
        const costoPatron = Number(ing102.costo_patron || 0);
        const ivaPct = Number(ing102.iva_pct || 21);
        const movs = Array.isArray(audit.ing102_movs) ? audit.ing102_movs : [];

        if (ing102.ya_saneado) {
            plan.op1 = {
                estado: 'YA_SANEADO',
                nombre: ing102.nombre,
                stockAntes,
                stockDespues: stockAntes,
                deltaKg: 0,
                costoPatron,
                ivaPct,
                netoAntes: round2(stockAntes * costoPatron),
                netoDespues: round2(stockAntes * costoPatron),
                movsDesde9379: movs,
                bloqueo: null
            };
        } else if (!ing102.mov_9379_valido) {
            plan.op1 = {
                estado: 'BLOQUEADO',
                nombre: ing102.nombre,
                stockAntes,
                stockDespues: stockAntes,
                deltaKg: 0,
                costoPatron,
                ivaPct,
                movsDesde9379: movs,
                bloqueo: 'No se encontró el movimiento origen #9379 (ingrediente_id=102, kilos=428).'
            };
        } else {
            const stockDespues = Number((stockAntes + DELTA_ARROZ_SUSHI).toFixed(4));
            if (stockDespues < -0.0001) {
                plan.op1 = {
                    estado: 'BLOQUEADO',
                    nombre: ing102.nombre,
                    stockAntes,
                    stockDespues,
                    deltaKg: DELTA_ARROZ_SUSHI,
                    costoPatron,
                    ivaPct,
                    movsDesde9379: movs,
                    bloqueo: `El saldo resultante (${stockDespues} kg) sería negativo.`
                };
            } else {
                plan.op1 = {
                    estado: 'A_APLICAR',
                    nombre: ing102.nombre,
                    stockAntes,
                    stockDespues,
                    deltaKg: DELTA_ARROZ_SUSHI,
                    costoPatron,
                    ivaPct,
                    netoAntes: round2(stockAntes * costoPatron),
                    netoDespues: round2(stockDespues * costoPatron),
                    movsDesde9379: movs,
                    bloqueo: null
                };
            }
        }
    }

    // 2A. Ingredientes Test E2E (#8881, #8882)
    const foundIngs = new Map((audit.test_ings || []).map((r) => [Number(r.id), r]));
    for (const id of TEST_ING_IDS) {
        const row = foundIngs.get(id);
        if (!row) {
            plan.op2.ingredientes.push({ id, estado: 'YA_ELIMINADO', nombre: null, stockActual: 0, movs: 0, bloqueos: [] });
            continue;
        }
        const bloqueos = [];
        if (!String(row.nombre || '').toLowerCase().includes('test e2e')) {
            bloqueos.push(`nombre="${row.nombre}" no coincide con Test E2E`);
        }
        const fkChecks = [
            ['receta_ingredientes', row.cnt_recetas],
            ['ingrediente_composicion', row.cnt_composicion],
            ['ingrediente_bunker_articulos', row.cnt_ing_bunker],
            ['ingrediente_articulos_nutrientes', row.cnt_nutrientes],
            ['ingredientes_stock_usuarios', row.cnt_stock_usuarios],
            ['colaborador_stock_satelite', row.cnt_satelite],
            ['bunker_lotes_destinos', row.cnt_lotes_dest],
            ['mantenimiento_movimientos', row.cnt_mant],
            ['articulos_produccion_externa_relacion', row.cnt_up_rel],
            ['nodos_articulos_catalogo', row.cnt_nodos_cat],
            ['nodos_propuestas_fracciones', row.cnt_nodos_prop],
            ['ingredientes_sustituciones_log', row.cnt_sust],
            ['ingredientes_ajustes', row.cnt_ajustes],
            ['ingredientes_hijos', row.cnt_hijos]
        ];
        for (const [tbl, cnt] of fkChecks) {
            if (Number(cnt) > 0) bloqueos.push(`${tbl}=${cnt}`);
        }
        plan.op2.ingredientes.push({
            id,
            estado: bloqueos.length > 0 ? 'BLOQUEADO' : 'A_ELIMINAR',
            nombre: row.nombre,
            stockActual: Number(row.stock_actual || 0),
            movs: Number(row.cnt_movs || 0),
            bloqueos
        });
    }

    // 2B. ART-TEST
    const at = audit.art_test || {};
    const atExiste = Number(at.cnt_src || 0) > 0 || Number(at.cnt_svm || 0) > 0;
    if (!atExiste) {
        plan.op2.artTest = { sku: 'ART-TEST', estado: 'YA_ELIMINADO', cntSrc: 0, stockSrc: 0, cntSvm: 0, bloqueos: [] };
    } else {
        const atBloqueos = [];
        const checks = [
            ['bunker_articulos', at.cnt_bunker],
            ['articulos', at.cnt_articulos],
            ['presupuestos_detalles', at.cnt_presupuestos],
            ['bunker_lotes_destinos', at.cnt_lotes],
            ['mantenimiento_movimientos', at.cnt_mant]
        ];
        for (const [tbl, cnt] of checks) {
            if (Number(cnt) > 0) atBloqueos.push(`${tbl}=${cnt}`);
        }
        plan.op2.artTest = {
            sku: 'ART-TEST',
            estado: atBloqueos.length > 0 ? 'BLOQUEADO' : 'A_ELIMINAR',
            cntSrc: Number(at.cnt_src || 0),
            stockSrc: Number(at.stock_src || 0),
            cntSvm: Number(at.cnt_svm || 0),
            bloqueos: atBloqueos
        };
    }

    // 3. Sincronización bunker_articulos.costo_base
    for (const s of (audit.skus || [])) {
        if (!s.articulo_id) {
            plan.op3.push({ sku: 'DESCONOCIDO', estado: 'NO_ENCONTRADO', bloqueo: 'Artículo faltante en bunker_articulos' });
            continue;
        }
        const stock = Number(s.stock_consolidado || 0);
        const costoAntes = round2(s.costo_base_actual || 0);
        const costoReceta = round2(s.costo_receta || 0);
        const ivaPct = Number(s.porcentaje_iva || 21);
        const bloqueos = [];
        if (!s.receta_id || costoReceta <= 0) bloqueos.push('Sin receta vigente con costo > 0');
        if (Number(s.cnt_receta_insumos || 0) > 0 || Number(s.cnt_receta_articulos || 0) > 0) {
            bloqueos.push('Receta contiene receta_insumos/receta_articulos adicionales');
        }
        const diff = round2(costoReceta - costoAntes);
        const estado = bloqueos.length > 0
            ? 'BLOQUEADO'
            : (Math.abs(diff) < 0.01 ? 'YA_ALINEADO' : 'A_ACTUALIZAR');

        const netoAntes = round2(stock * costoAntes);
        const netoDespues = round2(stock * (estado === 'A_ACTUALIZAR' ? costoReceta : costoAntes));
        const deltaNeto = round2(netoDespues - netoAntes);
        const deltaIva = round2(deltaNeto * (ivaPct / 100));
        const deltaConIva = round2(deltaNeto + deltaIva);

        plan.op3.push({
            sku: s.articulo_id,
            descripcion: s.descripcion,
            estado,
            stock,
            ivaPct,
            recetaId: s.receta_id,
            costoAntes,
            costoDespues: estado === 'A_ACTUALIZAR' ? costoReceta : costoAntes,
            netoAntes,
            netoDespues,
            deltaNeto,
            deltaIva,
            deltaConIva,
            formula: s.formula,
            bloqueos
        });
    }

    return plan;
}

function imprimirReporteAntesDespues(audit, plan, { modoLabel, resultadoAplicacion = null }) {
    console.log('==========================================================================================');
    console.log(`🧹 SANEAMIENTO DE ANOMALÍAS DE VALORIZACIÓN DE STOCK — MODO: ${modoLabel}`);
    console.log(`   Base de datos: ${audit.database} | Fecha servidor: ${audit.timestamp}`);
    console.log('==========================================================================================\n');

    // OP 1
    console.log('1) INGREDIENTE #102 — ARROZ SUSHI (Error decimal retorno mantenimiento 13/10/2026)');
    console.log('------------------------------------------------------------------------------------------');
    if (plan.op1.movsDesde9379 && plan.op1.movsDesde9379.length > 0) {
        console.log('   Movimientos auditados desde ID 9379:');
        for (const m of plan.op1.movsDesde9379) {
            console.log(`     • Mov #${m.id} | ${String(m.fecha).slice(0, 10)} | ${m.tipo} | kilos=${m.kilos} | obs=${m.observaciones}`);
        }
    }
    const op1DeltaNeto = round2((plan.op1.netoDespues || 0) - (plan.op1.netoAntes || 0));
    const op1DeltaIva = round2(op1DeltaNeto * ((plan.op1.ivaPct || 21) / 100));
    const op1DeltaTotal = round2(op1DeltaNeto + op1DeltaIva);
    console.log(`   Estado: ${plan.op1.estado}${plan.op1.bloqueo ? ` (BLOQUEO: ${plan.op1.bloqueo})` : ''}`);
    console.log(`   Stock físico (kg): Antes = ${fmtNum(plan.op1.stockAntes, 2)} kg  ->  Después = ${fmtNum(plan.op1.stockDespues, 2)} kg  (Delta: ${fmtNum(plan.op1.deltaKg, 2)} kg)`);
    console.log(`   Valorización Neto s/IVA: Antes = ${fmtMoney(plan.op1.netoAntes)}  ->  Después = ${fmtMoney(plan.op1.netoDespues)}  (Impacto: ${fmtSignedMoney(op1DeltaNeto)} | IVA 21%: ${fmtSignedMoney(op1DeltaIva)} | Total c/IVA: ${fmtSignedMoney(op1DeltaTotal)})\n`);

    // OP 2
    console.log('2) BARRIDO DE BASURA DE TEST E2E (#8881, #8882, ART-TEST)');
    console.log('------------------------------------------------------------------------------------------');
    for (const ing of plan.op2.ingredientes) {
        console.log(`   • Ingrediente #${ing.id} (${ing.nombre || 'no presente'}): ${ing.estado} | stock_actual=${fmtNum(ing.stockActual, 2)} | movs_test=${ing.movs}${ing.bloqueos.length ? ` | BLOQUEOS: ${ing.bloqueos.join(', ')}` : ' | 0 vínculos reales'}`);
    }
    const at = plan.op2.artTest;
    console.log(`   • Artículo ${at.sku}: ${at.estado} | filas_src=${at.cntSrc} (stock=${fmtNum(at.stockSrc, 2)}) | movs_svm=${at.cntSvm}${at.bloqueos.length ? ` | BLOQUEOS: ${at.bloqueos.join(', ')}` : ' | 0 vínculos reales'}\n`);

    // OP 3
    console.log('3) SINCRONIZACIÓN bunker_articulos.costo_base A RECETA VIGENTE (SIN TOCAR bunker_lista_articulos)');
    console.log('------------------------------------------------------------------------------------------');
    let sumNetoAntes = 0;
    let sumNetoDespues = 0;
    let sumIva105Delta = 0;
    let sumIva21Delta = 0;
    for (const r of plan.op3) {
        sumNetoAntes += r.netoAntes || 0;
        sumNetoDespues += r.netoDespues || 0;
        if (Math.abs((r.ivaPct || 21) - 10.5) < 0.01) sumIva105Delta += r.deltaIva || 0;
        else sumIva21Delta += r.deltaIva || 0;

        console.log(
            `   • ${r.sku.padEnd(11)} | ${r.estado.padEnd(12)} | St=${fmtNum(r.stock, 2).padStart(5)} u. | IVA ${String(r.ivaPct).padStart(4)}% | ` +
            `Costo u.: ${fmtMoney(r.costoAntes).padStart(10)} -> ${fmtMoney(r.costoDespues).padStart(10)} | ` +
            `Stock Neto: ${fmtMoney(r.netoAntes).padStart(10)} -> ${fmtMoney(r.netoDespues).padStart(10)} (${fmtSignedMoney(r.deltaNeto)})`
        );
        if (r.formula) {
            console.log(`     Receta #${r.recetaId}: ${r.formula}`);
        }
    }
    const deltaOp3Neto = round2(sumNetoDespues - sumNetoAntes);
    const deltaOp3Iva105 = round2(sumIva105Delta);
    const deltaOp3Iva21 = round2(sumIva21Delta);
    const deltaOp3TotalIva = round2(deltaOp3Neto + deltaOp3Iva105 + deltaOp3Iva21);

    console.log('------------------------------------------------------------------------------------------');
    console.log(`   Subtotal Op. 3 (5 SKUs Búnker): Antes = ${fmtMoney(sumNetoAntes)} -> Después = ${fmtMoney(sumNetoDespues)}`);
    console.log(`   Impacto Op. 3: Neto s/IVA ${fmtSignedMoney(deltaOp3Neto)} | IVA 10,5% ${fmtSignedMoney(deltaOp3Iva105)} | IVA 21% ${fmtSignedMoney(deltaOp3Iva21)} | Total c/IVA ${fmtSignedMoney(deltaOp3TotalIva)}`);

    const totalImpNeto = round2(op1DeltaNeto + deltaOp3Neto);
    const totalImpIva105 = deltaOp3Iva105;
    const totalImpIva21 = round2(op1DeltaIva + deltaOp3Iva21);
    const totalImpConIva = round2(totalImpNeto + totalImpIva105 + totalImpIva21);

    console.log('==========================================================================================');
    console.log(`📊 IMPACTO CONSOLIDADO SANEAMIENTO (Op. 1 + Op. 3):`);
    console.log(`   Neto s/IVA: ${fmtSignedMoney(totalImpNeto)} | IVA 10,5%: ${fmtSignedMoney(totalImpIva105)} | IVA 21%: ${fmtSignedMoney(totalImpIva21)} | Total c/IVA: ${fmtSignedMoney(totalImpConIva)}`);
    console.log(`🛡️  Regla N° 0 (bunker_lista_articulos para los 5 SKUs): filas=${plan.regla0.filas}, disponibles=${plan.regla0.disponibles}, suma_precio_final=${fmtMoney(plan.regla0.suma_precio_final)} (INTACTO)`);
    if (resultadoAplicacion) {
        console.log(`✅ RESULTADO EJECUCIÓN: ${resultadoAplicacion.mensaje}`);
    }
    console.log('==========================================================================================');
}

function assertSinBloqueos(plan) {
    const errores = [];
    if (plan.op1.bloqueo) errores.push(`Op.1 #102: ${plan.op1.bloqueo}`);
    for (const ing of plan.op2.ingredientes) {
        if (ing.estado === 'BLOQUEADO') errores.push(`Op.2 Ing #${ing.id}: ${ing.bloqueos.join('; ')}`);
    }
    if (plan.op2.artTest && plan.op2.artTest.estado === 'BLOQUEADO') {
        errores.push(`Op.2 ART-TEST: ${plan.op2.artTest.bloqueos.join('; ')}`);
    }
    for (const s of plan.op3) {
        if (s.estado === 'BLOQUEADO' || s.estado === 'NO_ENCONTRADO') {
            errores.push(`Op.3 ${s.sku}: ${(s.bloqueos || [s.bloqueo]).join('; ')}`);
        }
    }
    if (errores.length > 0) {
        throw new Error(`Validación de seguridad falló:\n - ${errores.join('\n - ')}`);
    }
}

async function aplicarEnCliente(client, audit, plan) {
    assertSinBloqueos(plan);

    const regla0Antes = plan.regla0;
    let cambiosAplicados = 0;

    await client.query('BEGIN');
    try {
        // 1. Arroz Sushi #102 — SOLO INSERT en ingredientes_movimientos (el trigger actualiza ingredientes.stock_actual)
        if (plan.op1.estado === 'A_APLICAR') {
            const obs = `${TAG_ARROZ_SUSHI} Compensación error decimal retorno mantenimiento 13/10/2026 (428 kg tipeados en lugar de 4.28 kg; esperado 4.52 kg).`;
            await client.query(
                `INSERT INTO public.ingredientes_movimientos
                    (ingrediente_id, tipo, kilos, bultos, stock_anterior, fecha, observaciones)
                 VALUES ($1, 'ajuste', $2, 0, $3, NOW(), $4)`,
                [102, DELTA_ARROZ_SUSHI, plan.op1.stockAntes, obs]
            );
            const post102 = await client.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 102`);
            const stockPost102 = Number(post102.rows[0]?.stock_actual || 0);
            if (Math.abs(stockPost102 - plan.op1.stockDespues) > 0.001) {
                throw new Error(`Trigger #102 inconsistente: esperado ${plan.op1.stockDespues}, obtenido ${stockPost102}`);
            }
            cambiosAplicados++;
        }

        // 2A. Test E2E ingredientes (#8881, #8882)
        const idsAEliminar = plan.op2.ingredientes.filter((x) => x.estado === 'A_ELIMINAR').map((x) => x.id);
        if (idsAEliminar.length > 0) {
            await client.query(`DELETE FROM public.ingredientes_movimientos WHERE ingrediente_id = ANY($1::int[])`, [idsAEliminar]);
            await client.query(`DELETE FROM public.ingredientes WHERE id = ANY($1::int[])`, [idsAEliminar]);
            cambiosAplicados += idsAEliminar.length;
        }

        // 2B. ART-TEST
        if (plan.op2.artTest && plan.op2.artTest.estado === 'A_ELIMINAR') {
            await client.query(`DELETE FROM public.stock_ventas_movimientos WHERE UPPER(BTRIM(articulo_numero)) = 'ART-TEST'`);
            await client.query(`DELETE FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = 'ART-TEST'`);
            cambiosAplicados++;
        }

        // 3. Sincronización bunker_articulos.costo_base (NUNCA tocar bunker_lista_articulos)
        for (const r of plan.op3) {
            if (r.estado === 'A_ACTUALIZAR') {
                await client.query(
                    `UPDATE public.bunker_articulos
                     SET costo_base = $1, updated_at = NOW()
                     WHERE UPPER(BTRIM(articulo_id)) = UPPER(BTRIM($2))`,
                    [r.costoDespues, r.sku]
                );
                cambiosAplicados++;
            }
        }

        // Verificación estricta Regla N° 0 antes de COMMIT
        const skusArray = TARGET_SKUS_UPPER;
        const r0PostRes = await client.query(
            `SELECT
                COUNT(*)::int AS filas,
                COALESCE(SUM(COALESCE(precio_final, 0)), 0)::numeric(18,4) AS suma_precio_final,
                COUNT(*) FILTER (WHERE COALESCE(disponible, false) = true)::int AS disponibles
             FROM public.bunker_lista_articulos
             WHERE UPPER(BTRIM(articulo_numero)) = ANY($1::text[])`,
            [skusArray]
        );
        const r0Post = r0PostRes.rows[0];
        if (
            Number(r0Post.filas) !== Number(regla0Antes.filas) ||
            Number(r0Post.disponibles) !== Number(regla0Antes.disponibles) ||
            String(r0Post.suma_precio_final) !== String(regla0Antes.suma_precio_final)
        ) {
            throw new Error(`Violación Regla N° 0 detectada en bunker_lista_articulos: antes=${JSON.stringify(regla0Antes)} vs después=${JSON.stringify(r0Post)}`);
        }

        await client.query('COMMIT');
        return {
            ok: true,
            cambiosAplicados,
            mensaje: cambiosAplicados === 0
                ? 'Base ya saneada (0 cambios necesarios — idempotencia verificada).'
                : `Transacción confirmada con ${cambiosAplicados} operación(es) aplicadas y Regla N° 0 verificada.`
        };
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    }
}

async function main() {
    const opts = parseArgs(process.argv);

    if (opts.cloud && opts.aplicar && !opts.confirmarProduccion) {
        throw new Error('Bloqueado: ejecutar --cloud --aplicar sobre Producción requiere explícitamente --confirmar-produccion.');
    }

    if (opts.cloud) {
        if (opts.aplicar) {
            throw new Error('Por política de seguridad de Laboratorio, la ejecución remota directa por SSH con --aplicar debe realizarse desde el nodo titular o mediante el flujo oficial de despliegue.');
        }
        const audit = ejecutarAuditoriaCloudSoloLectura();
        const plan = evaluarPlanSaneamiento(audit);
        imprimirReporteAntesDespues(audit, plan, { modoLabel: 'DRY-RUN CLOUD (SOLO LECTURA)' });
        return;
    }

    const dbName = String(process.env.DB_NAME || 'etiquetas_pruebas').trim();
    if (opts.aplicar && dbName === 'etiquetas' && !opts.confirmarProduccion) {
        throw new Error('Bloqueado: aplicar sobre BD productiva "etiquetas" requiere explícitamente --confirmar-produccion.');
    }

    const pool = getSharedPool({ database: dbName });
    const client = await pool.connect();
    try {
        const audit = await ejecutarAuditoriaLocal(client);
        const plan = evaluarPlanSaneamiento(audit);

        if (!opts.aplicar) {
            imprimirReporteAntesDespues(audit, plan, { modoLabel: `DRY-RUN LOCAL (${dbName})` });
            return;
        }

        const res = await aplicarEnCliente(client, audit, plan);
        imprimirReporteAntesDespues(audit, plan, {
            modoLabel: `APLICAR LOCAL (${dbName})`,
            resultadoAplicacion: res
        });
    } finally {
        client.release();
        await pool.end().catch(() => {});
    }
}

main().catch((err) => {
    console.error('❌ [SANEAR-STOCK] Error:', err.message);
    process.exit(1);
});
