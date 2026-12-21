'use strict';

/**
 * ============================================================================
 * SANEAMIENTO IDEMPOTENTE — MODELO DE 3 ESCALONES (NODOS / LÍNEA 3)
 * ============================================================================
 * Uso:
 *   node scripts/sanearModeloTresEscalonesNodos.js --dry-run [--db=etiquetas_pruebas]
 *   node scripts/sanearModeloTresEscalonesNodos.js --apply   [--db=etiquetas_pruebas]
 *
 * Qué hace (100% transaccional, JAMÁS toca pedidos históricos ni Listas B2B 1–7):
 *   A) Escalón 1 (Capa técnica única):
 *      - Detecta Mixes (`ingrediente_composicion`) cuyo `costo_patron` difiera > $0,50/kg
 *        de la suma viva de sus ingredientes.
 *      - Propaga vía `costosGrafoService` (`solo_canal_nodos: true`, `persistir_costos_base_tecnicos: true`,
 *        `ninguna_lista_b2b: true`) actualizando `ingredientes.costo_patron` (Mixes y Puentes)
 *        y `bunker_articulos.costo_base` de derivados.
 *   B) Escalón 2 (Margen LAMDA por tienda y alineación 1:1 Catálogo ↔ Lista 8):
 *      - Inicializa `nodos_maestro.margen_lamda_default_pct = 25.00` (solo en tiendas que no coincidan si --init-25
 *        o por defecto la primera vez) y alinea `nodos_articulos_catalogo` + `Lista 8` con Opción A.
 *   C) Escalón 3 (Restauración de márgenes del titular + Simbiosis + 0 alertas falsas):
 *      - Restaura ofertas con `COALESCE(margen_personalizado, false) = false` cuyo `margen_gestor_pct`
 *        difiera > 0.01% del `margen_gestor_default_pct` de su tienda, preservando intactas las
 *        ofertas con `margen_personalizado = true`.
 *      - Recalcula simbióticamente `precio_base_nodo_snapshot`, `precio_venta_vecino`,
 *        `ganancia_unitaria_gestor`, fija `modo_fijacion_precio = 'PORCENTAJE'` y limpia
 *        `alerta_cambio_costo = false`.
 */

require('dotenv').config();
const { Pool } = require('pg');
const path = require('path');

const args = process.argv.slice(2);
const applyMode = args.includes('--apply');
const resetLamda25 = args.includes('--reset-lamda-25');
const dbArg = args.find(a => a.startsWith('--db='));
const targetDb = dbArg ? dbArg.split('=')[1].trim() : (process.env.DB_NAME || 'etiquetas_pruebas');

if (targetDb === 'etiquetas' && applyMode && !args.includes('--confirmar-produccion')) {
    console.error('❌ Seguridad: para ejecutar --apply sobre producción (etiquetas) debe pasarse --confirmar-produccion.');
    process.exit(1);
}

const pool = new Pool({
    user: process.env.DB_USER || 'postgres',
    host: process.env.DB_HOST || 'localhost',
    database: targetDb,
    password: process.env.DB_PASSWORD || 'taKionga',
    port: Number(process.env.DB_PORT || 5432)
});

// Asegurar que los servicios cargados usen la misma DB destino cuando corran vía CLI
process.env.DB_NAME = targetDb;

const { ejecutarMigracionEsquemaEtapa16Nodos, esquemaEtapa16YaAplicado } = require('../src/produccion/migrations/asegurarEsquemaEtapa16Nodos');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');
const {
    calcularCostoUnicoProduccionArticulo,
    calcularPrecioBaseTiendaOpA,
    recalcularOfertaSimbioticaPorcentaje,
    resolverTarifaActivaColaborador,
    normalizarModalidadOperativaNodo
} = require('../src/produccion/services/nodosCostosCanonicoService');

async function main() {
    console.log(`\n=== SANEAMIENTO MODELO 3 ESCALONES (${applyMode ? 'APPLY' : 'DRY-RUN'}) — BD: ${targetDb} ===`);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 0) Esquema Etapa 16
        const etapa16Ok = await esquemaEtapa16YaAplicado(client);
        if (!etapa16Ok) {
            console.log('• Esquema Etapa 16 faltante -> se aplicará en esta transacción.');
            await ejecutarMigracionEsquemaEtapa16Nodos(client);
        } else {
            console.log('• Esquema Etapa 16: OK');
        }

        // 1) Auditar Mixes Línea 3 con drift
        const mixesDriftRes = await client.query(`
            SELECT i.id, i.codigo, i.nombre,
                   ROUND(i.costo_patron::numeric, 2) AS costo_guardado,
                   ROUND((SUM(ic.cantidad * sub.costo_patron) / NULLIF(SUM(ic.cantidad), 0))::numeric, 2) AS costo_vivo,
                   ROUND((i.costo_patron - (SUM(ic.cantidad * sub.costo_patron) / NULLIF(SUM(ic.cantidad), 0)))::numeric, 2) AS diff_kg
            FROM public.ingredientes i
            JOIN public.ingrediente_composicion ic ON ic.mix_id = i.id
            JOIN public.ingredientes sub ON sub.id = ic.ingrediente_id
            GROUP BY i.id, i.codigo, i.nombre, i.costo_patron
            HAVING ABS(i.costo_patron - (SUM(ic.cantidad * sub.costo_patron) / NULLIF(SUM(ic.cantidad), 0))) > 0.50
            ORDER BY ABS(i.costo_patron - (SUM(ic.cantidad * sub.costo_patron) / NULLIF(SUM(ic.cantidad), 0))) DESC
        `);

        console.log(`\n[A] Mixes Línea 3 con drift (> $0,50/kg): ${mixesDriftRes.rowCount}`);
        for (const m of mixesDriftRes.rows) {
            console.log(`    • [${m.id}] ${m.nombre}: $${m.costo_guardado} → $${m.costo_vivo} (diff $${m.diff_kg}/kg)`);
        }

        // Propagar costos técnicos en todo el grafo (sin tocar Listas B2B 1–7)
        const simFull = await costosGrafoService.simularCascada(client, { tipo: 'FULL_GRAPH' }, {
            solo_canal_nodos: true,
            persistir_costos_base_tecnicos: true,
            ninguna_lista_b2b: true,
            incluir_canal_nodos: true,
            omitir_b2b_sync: true
        });
        const ingDrift = (simFull.cambios?.ingredientes || []).filter(x => Math.abs(Number(x.costo_nuevo) - Number(x.costo_actual)) > 0.05);
        const artDrift = (simFull.cambios?.articulos || []).filter(x => Math.abs(Number(x.costo_base_nuevo) - Number(x.costo_base_actual)) > 0.05);
        console.log(`    • Ingredientes/Puentes a actualizar: ${ingDrift.length}`);
        for (const x of ingDrift.slice(0, 12)) {
            console.log(`      - [${x.ingrediente_id}] ${x.nombre}: $${Number(x.costo_actual).toFixed(2)} → $${Number(x.costo_nuevo).toFixed(2)}`);
        }
        console.log(`    • Artículos bunker_articulos.costo_base a actualizar: ${artDrift.length}`);
        for (const a of artDrift.slice(0, 12)) {
            console.log(`      - ${a.articulo_id}: $${Number(a.costo_base_actual).toFixed(2)} → $${Number(a.costo_base_nuevo).toFixed(2)}`);
        }

        // Ejecutar persistencia de costos técnicos + Catálogo + Lista 8 (dentro de la misma transacción)
        if (ingDrift.length > 0 || artDrift.length > 0) {
            await costosGrafoService.aplicarCascada(client, simFull, {
                solo_canal_nodos: true,
                persistir_costos_base_tecnicos: true,
                ninguna_lista_b2b: true,
                incluir_canal_nodos: true,
                omitir_b2b_sync: true,
                origen_cambio: 'SANEAMIENTO_3_ESCALONES'
            });
        }

        // 2) Auditar artículos sin costo_base válido en bunker_articulos
        const sinCostoRes = await client.query(`
            SELECT nac.sku_nodo, ba.costo_base, ba.minutos_mano_obra
            FROM public.nodos_articulos_catalogo nac
            LEFT JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(nac.sku_nodo))
            WHERE nac.activo = true AND COALESCE(nac.es_combo, false) = false
              AND (ba.articulo_id IS NULL OR COALESCE(ba.costo_base, 0) <= 0)
        `);
        if (sinCostoRes.rowCount > 0) {
            console.warn(`⚠️ [B] Artículos activos sin costo_base > 0 en bunker_articulos: ${sinCostoRes.rowCount}`);
            for (const sc of sinCostoRes.rows) {
                console.warn(`      - ${sc.sku_nodo} (costo_base=${sc.costo_base})`);
            }
        } else {
            console.log(`\n[B] Cobertura bunker_articulos.costo_base > 0: 100% OK (0 faltantes)`);
        }

        // Estado previo de descalces Catálogo vs Lista 8
        const descalceAntesRes = await client.query(`
            SELECT COUNT(*)::int AS descalzados
            FROM public.nodos_articulos_catalogo nac
            LEFT JOIN public.bunker_lista_articulos bla ON UPPER(BTRIM(bla.articulo_numero)) = UPPER(BTRIM(nac.sku_nodo)) AND bla.lista_id = 8
            WHERE nac.activo = true AND COALESCE(nac.es_combo, false) = false
              AND ABS(nac.precio_base_nodo_final - COALESCE(bla.precio_final, 0)) >= 1
        `);

        // Estado previo por tienda (para reporte claro antes/después)
        const preNodosRes = await client.query(`
            SELECT nm.id, nm.nombre_marca,
                   COALESCE(nm.margen_lamda_default_pct, 25.00) AS m_lamda_ant,
                   COALESCE(nm.margen_gestor_default_pct, 28.00) AS m_gestor_def,
                   COUNT(nog.id)::int AS total_of,
                   COUNT(*) FILTER (WHERE COALESCE(nog.margen_personalizado, false) = true)::int AS pers_cnt,
                   COUNT(*) FILTER (WHERE COALESCE(nog.margen_personalizado, false) = false AND ABS(COALESCE(nog.margen_gestor_pct, 0) - COALESCE(nm.margen_gestor_default_pct, 28.00)) > 0.01)::int AS dist_cnt,
                   COUNT(*) FILTER (WHERE nog.alerta_cambio_costo = true)::int AS alerta_cnt,
                   COUNT(*) FILTER (WHERE COALESCE(nog.modo_fijacion_precio, 'PORCENTAJE') <> 'PORCENTAJE')::int AS no_pct_cnt
            FROM public.nodos_maestro nm
            LEFT JOIN public.nodos_ofertas_gestor nog ON nog.nodo_id = nm.id
            GROUP BY nm.id, nm.nombre_marca, nm.margen_lamda_default_pct, nm.margen_gestor_default_pct
            ORDER BY nm.id ASC
        `);

        // Muestra previa MFSPx500 en Paraíso
        const mfspAntes = (await client.query(`
            SELECT nog.precio_base_nodo_snapshot, nog.margen_gestor_pct, nog.precio_venta_vecino, nog.ganancia_unitaria_gestor, nog.alerta_cambio_costo
            FROM public.nodos_ofertas_gestor nog
            JOIN public.nodos_articulos_catalogo nac ON nac.id = nog.articulo_catalogo_id
            WHERE nog.nodo_id = 1 AND UPPER(BTRIM(nac.sku_nodo)) = 'MFSPX500'
            LIMIT 1
        `)).rows[0] || null;

        // 3) Inicializar margen_lamda_default_pct = 25.00 únicamente si --reset-lamda-25 o columna recién agregada (o si ya difiere en primera corrida)
        let nodosLamdaActualizados = 0;
        if (!etapa16Ok || resetLamda25) {
            const updNm = await client.query(`
                UPDATE public.nodos_maestro
                SET margen_lamda_default_pct = 25.00,
                    updated_at = NOW()
                WHERE COALESCE(margen_lamda_default_pct, -1) <> 25.00
                RETURNING id
            `);
            nodosLamdaActualizados = updNm.rowCount || 0;
        }

        // 4) Restaurar márgenes distorsionados (SOLO margen_personalizado = false)
        const updMargRes = await client.query(`
            UPDATE public.nodos_ofertas_gestor nog
            SET margen_gestor_pct = COALESCE(nm.margen_gestor_default_pct, 28.00),
                modo_fijacion_precio = 'PORCENTAJE',
                alerta_cambio_costo = false,
                updated_at = NOW()
            FROM public.nodos_maestro nm
            WHERE nm.id = nog.nodo_id
              AND COALESCE(nog.margen_personalizado, false) = false
              AND (
                  ABS(COALESCE(nog.margen_gestor_pct, 0) - COALESCE(nm.margen_gestor_default_pct, 28.00)) > 0.01
                  OR COALESCE(nog.modo_fijacion_precio, 'PORCENTAJE') <> 'PORCENTAJE'
                  OR nog.alerta_cambio_costo = true
              )
            RETURNING nog.id
        `);

        // 5) Recalcular 1:1 Catálogo + Lista 8 (Opción A, referencia estándar) + todas las tiendas (simbiosis estricta)
        const nodosService = require('../src/produccion/services/nodosBarrialesService');
        const resRecalc = await nodosService.recalcularOfertasYCatalogoDesdeCostoUnico(client, {
            actualizarCatalogoReferencia: true
        });

        // Verificar descalces después
        const descalceDespuesRes = await client.query(`
            SELECT COUNT(*)::int AS descalzados
            FROM public.nodos_articulos_catalogo nac
            LEFT JOIN public.bunker_lista_articulos bla ON UPPER(BTRIM(bla.articulo_numero)) = UPPER(BTRIM(nac.sku_nodo)) AND bla.lista_id = 8
            WHERE nac.activo = true AND COALESCE(nac.es_combo, false) = false
              AND ABS(nac.precio_base_nodo_final - COALESCE(bla.precio_final, 0)) >= 1
        `);
        const alertasDespuesRes = await client.query(`
            SELECT COUNT(*)::int AS alertas
            FROM public.nodos_ofertas_gestor
            WHERE alerta_cambio_costo = true
        `);
        const mfspDespues = (await client.query(`
            SELECT nog.precio_base_nodo_snapshot, nog.margen_gestor_pct, nog.precio_venta_vecino, nog.ganancia_unitaria_gestor, nog.alerta_cambio_costo,
                   nac.costo_puro_total, nac.precio_base_nodo_final AS cat_ref, bla.precio_final AS l8_ref
            FROM public.nodos_ofertas_gestor nog
            JOIN public.nodos_articulos_catalogo nac ON nac.id = nog.articulo_catalogo_id
            LEFT JOIN public.bunker_lista_articulos bla ON UPPER(BTRIM(bla.articulo_numero)) = UPPER(BTRIM(nac.sku_nodo)) AND bla.lista_id = 8
            WHERE nog.nodo_id = 1 AND UPPER(BTRIM(nac.sku_nodo)) = 'MFSPX500'
            LIMIT 1
        `)).rows[0] || null;

        console.log(`\n[B] Catálogo ↔ Lista 8 descalces: ${descalceAntesRes.rows[0].descalzados} → ${descalceDespuesRes.rows[0].descalzados}`);
        console.log(`    • Nodos inicializados a 25%: ${nodosLamdaActualizados}`);
        console.log(`    • Artículos catálogo/L8 alineados (Opción A): ${resRecalc.catalogo_actualizado}`);
        console.log(`    • Ofertas recalculadas simbióticamente: ${resRecalc.ofertas_actualizadas}`);

        console.log(`\n[C] Resumen por tienda (restauración margen_personalizado = false + 0 alertas falsas):`);
        console.log('    Tienda                  | Def% | Tot | Pers | Distorsion. | Alertas | No-PCT');
        for (const row of preNodosRes.rows) {
            console.log(`    ${String(row.nombre_marca).padEnd(23)} | ${String(row.m_gestor_def).padStart(4)} | ${String(row.total_of).padStart(3)} | ${String(row.pers_cnt).padStart(4)} | ${String(row.dist_cnt).padStart(11)} | ${String(row.alerta_cnt).padStart(7)} | ${String(row.no_pct_cnt).padStart(6)}`);
        }
        console.log(`    • Ofertas actualizadas por restauración/limpieza: ${updMargRes.rowCount}`);
        console.log(`    • Alertas activas después: ${alertasDespuesRes.rows[0].alertas}`);

        if (mfspAntes && mfspDespues) {
            console.log(`\n[Testigo Paraíso · MFSPx500]:`);
            console.log(`    ANTES:   Base $${mfspAntes.precio_base_nodo_snapshot} | Margen ${mfspAntes.margen_gestor_pct}% | Vidriera $${mfspAntes.precio_venta_vecino} | Ganancia $${mfspAntes.ganancia_unitaria_gestor} | Alerta ${mfspAntes.alerta_cambio_costo}`);
            console.log(`    DESPUÉS: Costo único $${mfspDespues.costo_puro_total} | Cat $${mfspDespues.cat_ref} | L8 $${mfspDespues.l8_ref} | Base $${mfspDespues.precio_base_nodo_snapshot} | Margen ${mfspDespues.margen_gestor_pct}% | Vidriera $${mfspDespues.precio_venta_vecino} | Ganancia $${mfspDespues.ganancia_unitaria_gestor} | Alerta ${mfspDespues.alerta_cambio_costo}`);
        }

        const totalPendientes = mixesDriftRes.rowCount
            + ingDrift.length
            + artDrift.length
            + descalceAntesRes.rows[0].descalzados
            + updMargRes.rowCount
            + nodosLamdaActualizados;

        if (applyMode) {
            await client.query('COMMIT');
            console.log(`\n✅ COMMIT aplicado exitosamente en '${targetDb}'.`);
        } else {
            await client.query('ROLLBACK');
            console.log(`\nℹ️ DRY-RUN finalizado (ROLLBACK ejecutado, 0 escrituras). Pendientes detectados: ${totalPendientes}`);
        }
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        console.error('❌ Error en saneamiento:', err);
        process.exit(1);
    } finally {
        client.release();
        await pool.end();
    }
}

main();
