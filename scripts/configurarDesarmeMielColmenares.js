#!/usr/bin/env node
'use strict';

/**
 * Script idempotente de saneamiento y configuración real de Miel Colmenares Magdalena:
 *   - EMB-X70QSD <- M6x1 (6 u.)
 *   - EMB-CG3S71 <- M12x500 (12 u.)
 *
 * Modos:
 *   node scripts/configurarDesarmeMielColmenares.js --dry-run   (solo lectura, previsualiza)
 *   node scripts/configurarDesarmeMielColmenares.js --apply     (aplica en etiquetas_pruebas)
 *
 * Si alguna vez se ejecuta contra otra base (ej. etiquetas), exige `--confirmar-produccion`.
 */

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const pool = require('../src/produccion/config/database');
const { asegurarEsquemaDesarmePack } = require('../src/shared/desarmePackSchemaHelper');
const desarmePackService = require('../src/produccion/services/desarmePackService');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');

const PARES_MIEL = Object.freeze([
    { unidad: 'EMB-X70QSD', pack: 'M6x1', unidades: 6 },
    { unidad: 'EMB-CG3S71', pack: 'M12x500', unidades: 12 }
]);

async function capturarEstado(runner) {
    const skus = ['M6x1', 'M12x500', 'EMB-X70QSD', 'EMB-CG3S71'];
    const artsRes = await runner.query(
        `SELECT ba.articulo_id, ba.descripcion_generada, ba.costo_base, ba.porcentaje_iva,
                ba.rubro, ba.sub_rubro, ba.no_producido_por_lambda,
                ba.es_pack, ba.pack_unidades, ba.pack_hijo_codigo,
                ba.origen_desarme_pack_codigo, ba.origen_desarme_unidades,
                ba.alicuota_iva_compra_real, ba.compra_tiene_credito_fiscal, ba.estado_fiscal_compra,
                ba.cobertura_fiscal_informal_activa, ba.cobertura_fiscal_informal_modo, ba.cobertura_fiscal_informal_pct,
                src.es_pack AS src_es_pack, src.pack_unidades AS src_pack_unidades,
                src.stock_consolidado AS src_stock,
                src.no_producido_por_lambda AS src_no_prod,
                src.origen_desarme_pack_codigo AS src_origen_pack,
                src.origen_desarme_unidades AS src_origen_units,
                bla8.margen_ganancia AS l8_margen,
                bla8.costo_base_sobrescrito AS l8_costo_sob_kg,
                bla8.precio_final AS l8_precio_final,
                nac.id AS nac_id,
                nac.modalidad_operativa AS nac_modalidad,
                nac.costo_puro_total AS nac_costo_puro,
                nac.precio_base_nodo_neto AS nac_base_neto,
                nac.precio_base_nodo_final AS nac_base_final,
                nac.segundos_fraccionamiento AS nac_segs,
                nac.costo_mano_obra_aplicado AS nac_mo,
                (SELECT json_agg(json_build_object(
                    'nodo_id', nog.nodo_id,
                    'publicado', nog.publicado_tienda,
                    'margen_pct', nog.margen_gestor_pct,
                    'base_snap', nog.precio_base_nodo_snapshot,
                    'precio_vecino', nog.precio_venta_vecino,
                    'ganancia_gestor', nog.ganancia_unitaria_gestor
                ) ORDER BY nog.nodo_id)
                 FROM public.nodos_ofertas_gestor nog
                 WHERE nog.articulo_catalogo_id = nac.id
                   AND (nog.nodo_id = 5 OR nog.publicado_tienda = true OR nog.nodo_id IN (1, 6))
                ) AS ofertas_muestra
         FROM public.bunker_articulos ba
         LEFT JOIN public.stock_real_consolidado src ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
         LEFT JOIN public.bunker_lista_articulos bla8 ON UPPER(BTRIM(bla8.articulo_numero)) = UPPER(BTRIM(ba.articulo_id)) AND bla8.lista_id = 8
         LEFT JOIN public.nodos_articulos_catalogo nac ON UPPER(BTRIM(nac.sku_nodo)) = UPPER(BTRIM(ba.articulo_id))
         WHERE ba.articulo_id = ANY($1::text[])
         ORDER BY CASE ba.articulo_id
            WHEN 'M6x1' THEN 1
            WHEN 'EMB-X70QSD' THEN 2
            WHEN 'M12x500' THEN 3
            WHEN 'EMB-CG3S71' THEN 4
            ELSE 9 END`,
        [skus]
    );
    return artsRes.rows;
}

function imprimirComparativa(antes, despues) {
    console.log('\n=============================================================================');
    console.log('📊 COMPARATIVA ANTES vs DESPUÉS — MIEL COLMENARES MAGDALENA');
    console.log('=============================================================================');
    const mapAntes = new Map(antes.map(r => [r.articulo_id, r]));
    for (const d of despues) {
        const a = mapAntes.get(d.articulo_id) || {};
        console.log(`\n▶ [${d.articulo_id}] ${d.descripcion_generada}`);
        console.log(`  Stock físico: ${a.src_stock} -> ${d.src_stock}`);
        console.log(`  Pack / Desarme: es_pack=${a.es_pack}/${a.src_es_pack} -> ${d.es_pack}/${d.src_es_pack} | pack_u=${a.pack_unidades}/${a.src_pack_unidades} -> ${d.pack_unidades}/${d.src_pack_unidades} | origen_desarme=${a.origen_desarme_pack_codigo || 'null'}(${a.origen_desarme_unidades || '-'}) -> ${d.origen_desarme_pack_codigo || 'null'}(${d.origen_desarme_unidades || '-'})`);
        console.log(`  Rubro/Subrubro: ${a.rubro || 'null'}/${a.sub_rubro || 'null'} -> ${d.rubro || 'null'}/${d.sub_rubro || 'null'} | no_producido=${a.no_producido_por_lambda}/${a.src_no_prod} -> ${d.no_producido_por_lambda}/${d.src_no_prod}`);
        console.log(`  Costo base: $${a.costo_base} -> $${d.costo_base} | Cred.Fiscal=${a.compra_tiene_credito_fiscal} -> ${d.compra_tiene_credito_fiscal} | Cobertura=${a.cobertura_fiscal_informal_activa} (${a.cobertura_fiscal_informal_modo}) -> ${d.cobertura_fiscal_informal_activa} (${d.cobertura_fiscal_informal_modo}) | EstadoFiscal=${a.estado_fiscal_compra} -> ${d.estado_fiscal_compra}`);
        if (d.nac_id) {
            console.log(`  Lista Base Nodos (L8): margen=${d.l8_margen}% | costo_sob_kg=$${a.l8_costo_sob_kg} -> $${d.l8_costo_sob_kg} | precio_final=$${a.l8_precio_final} -> $${d.l8_precio_final}`);
            console.log(`  nodos_articulos_catalogo (#${d.nac_id}): modalidad=${a.nac_modalidad} -> ${d.nac_modalidad} | costo_puro=$${a.nac_costo_puro} -> $${d.nac_costo_puro} | base_final=$${a.nac_base_final} -> $${d.nac_base_final} | segs=${d.nac_segs} | MO=$${d.nac_mo}`);
            const ofAntes = new Map((a.ofertas_muestra || []).map(o => [o.nodo_id, o]));
            for (const od of (d.ofertas_muestra || [])) {
                const oa = ofAntes.get(od.nodo_id) || {};
                console.log(`    · Nodo #${od.nodo_id} (pub=${od.publicado}, margen=${od.margen_pct}%): base_snap=$${oa.base_snap} -> $${od.base_snap} | precio_vecino=$${oa.precio_vecino} -> $${od.precio_vecino} | gan_gestor=$${oa.ganancia_gestor} -> $${od.ganancia_gestor}`);
            }
        }
    }
    console.log('\n=============================================================================\n');
}

async function main() {
    const args = process.argv.slice(2);
    const aplicar = args.includes('--apply');
    const confirmarProd = args.includes('--confirmar-produccion');

    const dbRes = await pool.query('SELECT current_database() AS db');
    const dbName = dbRes.rows[0].db;
    console.log(`🔌 Base conectada: ${dbName} | Modo: ${aplicar ? 'APPLY' : 'DRY-RUN'}`);

    if (aplicar && dbName !== 'etiquetas_pruebas' && !confirmarProd) {
        console.error(`❌ BLOQUEO DE SEGURIDAD: --apply sobre "${dbName}" requiere --confirmar-produccion.`);
        process.exit(1);
    }

    await asegurarEsquemaDesarmePack(pool);
    const antes = await capturarEstado(pool);

    if (!aplicar) {
        console.log('ℹ️ Modo --dry-run (sin escrituras). Estado actual:');
        imprimirComparativa(antes, antes);
        await pool.end();
        return;
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 1. Sincronizar M6x1 y M12x500 (es_pack/pack_unidades en src y no_producido_por_lambda en ba -> trigger a src)
        await client.query(`
            UPDATE public.bunker_articulos
            SET es_pack = true,
                pack_unidades = 6,
                no_producido_por_lambda = true,
                updated_at = NOW()
            WHERE articulo_id = 'M6x1'
        `);
        await client.query(`
            UPDATE public.stock_real_consolidado
            SET es_pack = true,
                pack_unidades = 6,
                no_producido_por_lambda = true,
                ultima_actualizacion = NOW()
            WHERE UPPER(BTRIM(articulo_numero)) = 'M6X1'
        `);
        await client.query(`
            UPDATE public.bunker_articulos
            SET es_pack = true,
                pack_unidades = 12,
                no_producido_por_lambda = true,
                updated_at = NOW()
            WHERE articulo_id = 'M12x500'
        `);

        // 2. Configurar ambos pares Top-Down validando con el motor compartido
        for (const par of PARES_MIEL) {
            const val = await desarmePackService.validarVinculoDesarmePack(client, {
                codigoUnidad: par.unidad,
                codigoPack: par.pack,
                unidadesPorPack: par.unidades
            });
            if (!val.ok) {
                throw new Error(`Validación falló para ${par.unidad} <- ${par.pack} (${par.unidades} u.): ${val.mensaje}`);
            }

            const costoUnitExacto = Number((val.pack.costo_base / par.unidades).toFixed(2));
            const fis = val.fiscal_pack;

            await client.query(
                `UPDATE public.bunker_articulos
                 SET origen_desarme_pack_codigo = $2,
                     origen_desarme_unidades = $3,
                     no_producido_por_lambda = true,
                     rubro = COALESCE($4, rubro, 'DULCES'),
                     sub_rubro = COALESCE($5, sub_rubro, 'MIEL'),
                     costo_base = $6,
                     alicuota_iva_compra_real = $7,
                     compra_tiene_credito_fiscal = $8,
                     estado_fiscal_compra = $9,
                     cobertura_fiscal_informal_activa = $10,
                     cobertura_fiscal_informal_modo = $11,
                     cobertura_fiscal_informal_pct = $12,
                     updated_at = NOW()
                 WHERE articulo_id = $1`,
                [
                    par.unidad,
                    val.codigo_pack,
                    par.unidades,
                    val.pack.rubro || 'DULCES',
                    val.pack.sub_rubro || 'MIEL',
                    costoUnitExacto,
                    fis.alicuota_iva_compra_real,
                    fis.compra_tiene_credito_fiscal,
                    fis.estado_fiscal_compra,
                    fis.cobertura_fiscal_informal_activa,
                    fis.cobertura_fiscal_informal_modo,
                    fis.cobertura_fiscal_informal_pct
                ]
            );

            await desarmePackService.sincronizarAprendizajeCanonicoDesdeBunker(client, {
                codigoUnidad: par.unidad,
                codigoPack: val.codigo_pack,
                unidadesPorPack: par.unidades
            });

            await client.query(
                `UPDATE public.nodos_articulos_catalogo
                 SET modalidad_operativa = 'ENVASADO_ORIGEN',
                     segundos_fraccionamiento = 0,
                     costo_mano_obra_aplicado = 0,
                     updated_at = NOW()
                 WHERE UPPER(BTRIM(sku_nodo)) = UPPER(BTRIM($1))`,
                [par.unidad]
            );
        }

        // 3. Propagar costos hacia Lista Base Nodos (L8), nodos_articulos_catalogo y nodos_ofertas_gestor
        //    aislando exclusivamente los 2 unitarios sin tocar listas mayoristas 1-7 de los packs.
        const sim = await costosGrafoService.simularCascada(
            client,
            { tipo: 'FULL_GRAPH' },
            {
                solo_canal_nodos: true,
                ninguna_lista_b2b: true,
                incluir_canal_nodos: true,
                articulos_incluidos: PARES_MIEL.map(p => p.unidad)
            }
        );

        const resCascada = await costosGrafoService.aplicarCascada(client, sim, {
            solo_canal_nodos: true,
            ninguna_lista_b2b: true,
            incluir_canal_nodos: true,
            omitir_b2b_sync: true,
            articulos_incluidos: PARES_MIEL.map(p => p.unidad),
            origen_cambio: 'CONFIG_DESARME_MIEL',
            usuario: 'SCRIPT_SANEAMIENTO'
        });

        console.log('✅ Cascada Nodos aplicada:', JSON.stringify(resCascada.resumen || {}));
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }

    const despues = await capturarEstado(pool);
    imprimirComparativa(antes, despues);
    await pool.end();
}

main().catch(async (err) => {
    console.error('❌ Error en configurarDesarmeMielColmenares:', err);
    try { await pool.end(); } catch (_) {}
    process.exit(1);
});
