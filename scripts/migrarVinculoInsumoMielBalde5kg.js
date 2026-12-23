#!/usr/bin/env node
'use strict';

/**
 * Script idempotente para re-apuntar el vínculo primario del Insumo #136 [98300870] Miel
 * desde el pack comercial de frascos [M6x1] ($6.500/kg) hacia el balde industrial
 * [EMB-P2VF21] Miel Pura COLMAG x 5kg ($6.000/kg).
 *
 * Separa limpiamente:
 *   - Circuito Industrial (Planta / UPs): EMB-P2VF21 ($6.000/kg) -> #136 Miel -> Barritas/Granolas
 *   - Circuito Comercial Frascos (Nodos / B2B): M6x1 -> EMB-X70QSD (÷6) y M12x500 -> EMB-CG3S71 (÷12)
 *
 * Modos:
 *   node scripts/migrarVinculoInsumoMielBalde5kg.js --dry-run
 *   node scripts/migrarVinculoInsumoMielBalde5kg.js --apply
 *   (Si la DB no es `etiquetas_pruebas`, exige `--confirmar-produccion`.)
 */

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const pool = require('../src/produccion/config/database');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');

async function capturarEstado(runner) {
    const ingRes = await runner.query(`
        SELECT id, codigo, nombre, costo_patron, articulo_vinculado_numero,
               compra_tiene_credito_fiscal, estado_fiscal_compra,
               cobertura_fiscal_informal_activa, cobertura_fiscal_informal_modo, costo_fuente_tipo
        FROM public.ingredientes
        WHERE id = 136
    `);
    const ibaRes = await runner.query(`
        SELECT ingrediente_id, bunker_articulo_id, es_vinculo_costo_primario
        FROM public.ingrediente_bunker_articulos
        WHERE ingrediente_id = 136
        ORDER BY bunker_articulo_id
    `);
    const artRes = await runner.query(`
        SELECT ba.articulo_id, ba.descripcion_generada, ba.kilos_unidad, ba.costo_base,
               ba.rubro, ba.sub_rubro, ba.no_producido_por_lambda,
               src.no_producido_por_lambda AS src_no_prod,
               src.stock_consolidado
        FROM public.bunker_articulos ba
        LEFT JOIN public.stock_real_consolidado src ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
        WHERE ba.articulo_id IN ('EMB-P2VF21', 'M6x1', 'M12x500', 'EMB-X70QSD', 'EMB-CG3S71')
        ORDER BY ba.articulo_id
    `);
    return {
        ing136: ingRes.rows[0] || null,
        iba136: ibaRes.rows,
        arts: artRes.rows
    };
}

function imprimirEstado(titulo, st) {
    console.log(`\n--- ${titulo} ---`);
    console.log('Ingrediente #136:', st.ing136 ? {
        id: st.ing136.id,
        nombre: st.ing136.nombre,
        costo_patron: st.ing136.costo_patron,
        articulo_vinculado_numero: st.ing136.articulo_vinculado_numero,
        costo_fuente_tipo: st.ing136.costo_fuente_tipo,
        cobertura_activa: st.ing136.cobertura_fiscal_informal_activa
    } : null);
    console.log('ingrediente_bunker_articulos (#136):', st.iba136);
    for (const a of st.arts) {
        if (['EMB-P2VF21', 'M6x1'].includes(a.articulo_id)) {
            console.log(`  [${a.articulo_id}] ${a.descripcion_generada} | $${a.costo_base} (${a.kilos_unidad} kg) | rubro=${a.rubro}/${a.sub_rubro} | no_prod ba/src=${a.no_producido_por_lambda}/${a.src_no_prod}`);
        }
    }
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

    const antes = await capturarEstado(pool);
    imprimirEstado('ANTES', antes);

    if (!antes.ing136) {
        throw new Error('No se encontró el ingrediente #136 (Miel).');
    }
    const balde = antes.arts.find(a => a.articulo_id === 'EMB-P2VF21');
    if (!balde) {
        throw new Error('No se encontró el artículo EMB-P2VF21 (Miel Pura COLMAG x 5kg) en bunker_articulos.');
    }

    if (!aplicar) {
        console.log('\nℹ️ Modo --dry-run (sin escrituras).');
        await pool.end();
        return;
    }

    let cambios = { ba_p2: 0, src_p2: 0, nac_p2: 0, ing136: 0, iba_del: 0, iba_ins: 0 };
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 1. Alinear EMB-P2VF21 como producto comprado a tercero (no_producido_por_lambda=true)
        const rBa = await client.query(`
            UPDATE public.bunker_articulos
            SET no_producido_por_lambda = true,
                rubro = COALESCE(NULLIF(BTRIM(rubro), ''), 'DULCES'),
                sub_rubro = COALESCE(NULLIF(BTRIM(sub_rubro), ''), 'MIEL'),
                updated_at = NOW()
            WHERE articulo_id = 'EMB-P2VF21'
              AND (
                  COALESCE(no_producido_por_lambda, false) IS DISTINCT FROM true
                  OR NULLIF(BTRIM(COALESCE(rubro, '')), '') IS NULL
                  OR NULLIF(BTRIM(COALESCE(sub_rubro, '')), '') IS NULL
              )
        `);
        cambios.ba_p2 = rBa.rowCount;

        const rSrc = await client.query(`
            UPDATE public.stock_real_consolidado
            SET no_producido_por_lambda = true,
                ultima_actualizacion = NOW()
            WHERE UPPER(BTRIM(articulo_numero)) = 'EMB-P2VF21'
              AND COALESCE(no_producido_por_lambda, false) IS DISTINCT FROM true
        `);
        cambios.src_p2 = rSrc.rowCount;

        // 2. Si existiera fila en nodos_articulos_catalogo para EMB-P2VF21, alinear modalidad ENVASADO_ORIGEN
        const rNac = await client.query(`
            UPDATE public.nodos_articulos_catalogo
            SET modalidad_operativa = 'ENVASADO_ORIGEN',
                segundos_fraccionamiento = 0,
                costo_mano_obra_aplicado = 0,
                updated_at = NOW()
            WHERE UPPER(BTRIM(sku_nodo)) = 'EMB-P2VF21'
              AND (
                  modalidad_operativa IS DISTINCT FROM 'ENVASADO_ORIGEN'
                  OR COALESCE(segundos_fraccionamiento, 0) <> 0
                  OR COALESCE(costo_mano_obra_aplicado, 0) <> 0
              )
        `);
        cambios.nac_p2 = rNac.rowCount;

        // 3. Re-apuntar ingrediente #136 Miel -> EMB-P2VF21 (conservando costo_patron=$6.000 y cobertura_activa=false)
        const rIng = await client.query(`
            UPDATE public.ingredientes
            SET articulo_vinculado_numero = 'EMB-P2VF21',
                costo_fuente_tipo = 'BULTO_PRIMARIO'
            WHERE id = 136
              AND (
                  COALESCE(articulo_vinculado_numero, '') IS DISTINCT FROM 'EMB-P2VF21'
                  OR COALESCE(costo_fuente_tipo, '') IS DISTINCT FROM 'BULTO_PRIMARIO'
              )
        `);
        cambios.ing136 = rIng.rowCount;

        // 4. Reemplazar vínculo en ingrediente_bunker_articulos: quitar M6x1 y asegurar EMB-P2VF21 primario
        const rDel = await client.query(`
            DELETE FROM public.ingrediente_bunker_articulos
            WHERE ingrediente_id = 136
              AND UPPER(BTRIM(bunker_articulo_id)) = 'M6X1'
        `);
        cambios.iba_del = rDel.rowCount;

        const rIns = await client.query(`
            INSERT INTO public.ingrediente_bunker_articulos (ingrediente_id, bunker_articulo_id, es_vinculo_costo_primario)
            VALUES (136, 'EMB-P2VF21', true)
            ON CONFLICT (ingrediente_id, bunker_articulo_id)
            DO UPDATE SET es_vinculo_costo_primario = true
            WHERE public.ingrediente_bunker_articulos.es_vinculo_costo_primario IS DISTINCT FROM true
        `);
        cambios.iba_ins = rIns.rowCount;

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }

    const despues = await capturarEstado(pool);
    imprimirEstado('DESPUÉS', despues);
    console.log('\n✅ Cambios aplicados:', JSON.stringify(cambios));

    // Simulación de verificación (solo lectura): comprobar aislamiento total de ambos circuitos
    const simM6 = await costosGrafoService.simularCascada(
        pool,
        { tipo: 'ARTICULO_BUNKER', articulo_id: 'M6x1', nuevo_costo_base: 45000 },
        { incluir_canal_nodos: true }
    );
    const artsM6 = (simM6.cambios.articulos || []).map(a => a.articulo_id);
    const barritasEnM6 = artsM6.filter(id => /^(BF|GDF|GS)/i.test(id));
    console.log(`\n🔍 Verificación M6x1 ($39k->$45k): articulos=${JSON.stringify(artsM6)} | barritas/granolas=${barritasEnM6.length}`);

    const simP2 = await costosGrafoService.simularCascada(
        pool,
        { tipo: 'ARTICULO_BUNKER', articulo_id: 'EMB-P2VF21', nuevo_costo_base: 35000 },
        { incluir_canal_nodos: true }
    );
    const artsP2 = (simP2.cambios.articulos || []).map(a => a.articulo_id);
    const frascosEnP2 = artsP2.filter(id => ['EMB-X70QSD', 'EMB-CG3S71'].includes(id));
    console.log(`🔍 Verificación EMB-P2VF21 ($30k->$35k): total_articulos=${artsP2.length} | frascos_nodos=${frascosEnP2.length}`);

    await pool.end();
}

main().catch(async (err) => {
    console.error('❌ Error en migrarVinculoInsumoMielBalde5kg:', err);
    try { await pool.end(); } catch (_) {}
    process.exit(1);
});
