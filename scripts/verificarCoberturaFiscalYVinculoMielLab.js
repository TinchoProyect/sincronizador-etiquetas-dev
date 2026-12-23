#!/usr/bin/env node
'use strict';

/**
 * Suite de verificación integral en Laboratorio (`etiquetas_pruebas`) para:
 *   1. Paridad matemática exacta de cobertura fiscal informal (PARIDAD_GANANCIA 21%/10.5%, TASA_FIJA, formal=0)
 *      entre `gobernanzaIvaService`, `costosGrafoService` y la fórmula frontend de Pizarra/Búnker.
 *   2. Payload de `GET /simulacion/inicializar` + lógica `obtenerFinanzasBunkerArticulo`:
 *      0 falsos `⚠️ X lista(s) s/recalcular` en los 5 SKUs de Miel y metadatos de desarme presentes.
 *   3. `BunkerService.obtenerTodosLosArticulos(pool, { search: 'Miel' })`:
 *      `costo_desactualizado === false` en todas las listas activas de los 5 SKUs de Miel.
 *   4. `BunkerService.obtenerRadiografiaFinanciera(pool, 'M6x1')`: expone metadatos fiscales y de desarme.
 *   5. `conciliacionController.sincronizarIngredienteDesdeArticulo`:
 *      - Re-impactando M6x1 a $6.500/kg preserva L1=$69.047,06 y L5=$69.047,06 (cero pérdida de PARIDAD_GANANCIA).
 *      - Subiendo temporalmente M6x1 a $7.500/kg ($45.000/pack) con `sincronizar_nodos: true` calcula L1/L5 con
 *        PARIDAD_GANANCIA, actualiza EMB-X70QSD.costo_base=$7.500 y propaga a L8/Catálogo/Ofertas Nodos,
 *        restaurando íntegramente `etiquetas_pruebas` al terminar.
 *   6. Aislamiento del vínculo #136 Miel -> EMB-P2VF21:
 *      - M6x1 ($39k->$45k) NO toca Barritas/Granolas (BF*, GDF*, GS*), sí toca EMB-X70QSD.
 *      - EMB-P2VF21 ($30k->$35k) SÍ toca #136 y Barritas/Granolas, NO toca EMB-X70QSD / EMB-CG3S71.
 */

const assert = require('assert');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const pool = require('../src/produccion/config/database');
const gobernanzaIvaService = require('../src/produccion/services/gobernanzaIvaService');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');
const BunkerService = require('../src/logistica/services/bunkerService');
const conciliacionController = require('../src/produccion/controllers/conciliacionController');

const SKUS_MIEL = ['EMB-CG3S71', 'EMB-X70QSD', 'EMB-P2VF21', 'M6x1', 'M12x500'];

function cobFrontend(art, costoBulto, ivaVentaPct, iibbPct = 4) {
    const costo = Number(costoBulto) || 0;
    if (!art || art.compra_tiene_credito_fiscal !== false || art.cobertura_fiscal_informal_activa !== true || costo <= 0) {
        return 0;
    }
    const modo = String(art.cobertura_fiscal_informal_modo || 'PARIDAD_GANANCIA').trim().toUpperCase();
    let factor = 0;
    if (modo === 'TASA_FIJA' || modo === 'FIJA' || modo === 'MODALIDAD_B') {
        factor = Math.max(0, Number(art.cobertura_fiscal_informal_pct || 0)) / 100;
    } else {
        const ivaDec = Math.max(0, Number(ivaVentaPct ?? 21)) / 100;
        const iibbDec = Math.max(0, Number(iibbPct ?? 4)) / 100;
        const denom = 1 - ivaDec - (iibbDec * (1 + ivaDec));
        factor = denom > 0.05 ? (ivaDec / denom) : ivaDec;
    }
    return Math.round((costo * factor + 1e-11) * 100) / 100;
}

function mockRes() {
    const obj = { statusCode: 200, body: null };
    obj.status = (c) => { obj.statusCode = c; return obj; };
    obj.json = (b) => { obj.body = b; return obj; };
    return obj;
}

async function snapshotEstadoM6yEmb() {
    const ba = await pool.query(`SELECT articulo_id, costo_base, porcentaje_iva FROM public.bunker_articulos WHERE articulo_id IN ('M6x1', 'EMB-X70QSD')`);
    const bla = await pool.query(`SELECT id, articulo_numero, lista_id, costo_base_sobrescrito, precio_final, iva, margen_ganancia FROM public.bunker_lista_articulos WHERE articulo_numero IN ('M6x1', 'EMB-X70QSD') ORDER BY articulo_numero, lista_id`);
    const nac = await pool.query(`SELECT id, sku_nodo, costo_insumo_kg, costo_insumo_fraccion, costo_puro_total, precio_base_nodo_neto, precio_base_nodo_final, precio_sugerido_vecino FROM public.nodos_articulos_catalogo WHERE sku_nodo = 'EMB-X70QSD'`);
    const nog = await pool.query(`SELECT id, nodo_id, precio_base_nodo_snapshot, precio_venta_vecino, ganancia_unitaria_gestor FROM public.nodos_ofertas_gestor WHERE articulo_catalogo_id = $1`, [nac.rows[0].id]);
    const histMax = await pool.query(`SELECT COALESCE(MAX(id), 0) AS max_id FROM public.cambios_precios_historial`).catch(() => ({ rows: [{ max_id: 0 }] }));
    return { ba: ba.rows, bla: bla.rows, nac: nac.rows[0], nog: nog.rows, histMaxId: Number(histMax.rows[0].max_id || 0) };
}

async function restaurarEstadoM6yEmb(snap) {
    for (const r of snap.ba) {
        await pool.query(`UPDATE public.bunker_articulos SET costo_base=$1, porcentaje_iva=$2, updated_at=NOW() WHERE articulo_id=$3`, [r.costo_base, r.porcentaje_iva, r.articulo_id]);
    }
    for (const r of snap.bla) {
        await pool.query(`UPDATE public.bunker_lista_articulos SET costo_base_sobrescrito=$1, precio_final=$2, iva=$3, margen_ganancia=$4, updated_at=NOW() WHERE id=$5`, [r.costo_base_sobrescrito, r.precio_final, r.iva, r.margen_ganancia, r.id]);
    }
    const n = snap.nac;
    await pool.query(
        `UPDATE public.nodos_articulos_catalogo SET costo_insumo_kg=$1, costo_insumo_fraccion=$2, costo_puro_total=$3, precio_base_nodo_neto=$4, precio_base_nodo_final=$5, precio_sugerido_vecino=$6, updated_at=NOW() WHERE id=$7`,
        [n.costo_insumo_kg, n.costo_insumo_fraccion, n.costo_puro_total, n.precio_base_nodo_neto, n.precio_base_nodo_final, n.precio_sugerido_vecino, n.id]
    );
    for (const o of snap.nog) {
        await pool.query(`UPDATE public.nodos_ofertas_gestor SET precio_base_nodo_snapshot=$1, precio_venta_vecino=$2, ganancia_unitaria_gestor=$3, updated_at=NOW() WHERE id=$4`, [o.precio_base_nodo_snapshot, o.precio_venta_vecino, o.ganancia_unitaria_gestor, o.id]);
    }
    await pool.query(`DELETE FROM public.cambios_precios_historial WHERE id > $1 AND articulo_numero IN ('M6x1', 'EMB-X70QSD')`, [snap.histMaxId]).catch(() => {});
}

async function main() {
    const dbCheck = await pool.query('SELECT current_database() AS db');
    assert.strictEqual(dbCheck.rows[0].db, 'etiquetas_pruebas', `PROHIBIDO correr fuera de etiquetas_pruebas (actual: ${dbCheck.rows[0].db})`);

    console.log('\n🧪 VERIFICANDO COBERTURA FISCAL UNIFICADA, DESARME UI Y VÍNCULO #136 EN etiquetas_pruebas...\n');

    // ------------------------------------------------------------------
    // 1. Paridad matemática exacta (PARIDAD_GANANCIA 21% y 10.5%, TASA_FIJA, formal=0)
    // ------------------------------------------------------------------
    const casos = [
        { art: { compra_tiene_credito_fiscal: false, cobertura_fiscal_informal_activa: true, cobertura_fiscal_informal_modo: 'PARIDAD_GANANCIA' }, costo: 39000, iva: 21 },
        { art: { compra_tiene_credito_fiscal: false, cobertura_fiscal_informal_activa: true, cobertura_fiscal_informal_modo: 'PARIDAD_GANANCIA' }, costo: 30000, iva: 10.5 },
        { art: { compra_tiene_credito_fiscal: false, cobertura_fiscal_informal_activa: true, cobertura_fiscal_informal_modo: 'TASA_FIJA', cobertura_fiscal_informal_pct: 15 }, costo: 42000, iva: 21 },
        { art: { compra_tiene_credito_fiscal: true, cobertura_fiscal_informal_activa: true, cobertura_fiscal_informal_modo: 'PARIDAD_GANANCIA' }, costo: 10000, iva: 21 }
    ];
    for (const c of casos) {
        const back = gobernanzaIvaService.calcularCoberturaFiscalInformal({
            costoBulto: c.costo,
            ivaVentaPct: c.iva,
            iibbPct: 4,
            tieneCreditoFiscal: c.art.compra_tiene_credito_fiscal,
            coberturaActiva: c.art.cobertura_fiscal_informal_activa,
            modo: c.art.cobertura_fiscal_informal_modo,
            tasaFijaPct: c.art.cobertura_fiscal_informal_pct
        }).cobertura_monto;
        const front = cobFrontend(c.art, c.costo, c.iva, 4);
        assert.strictEqual(front, back, `Descalce front vs back en caso ${JSON.stringify(c)}: front=${front} back=${back}`);
    }
    console.log('✅ Test 1 (Paridad matemática cobertura fiscal PARIDAD_GANANCIA 21%/10.5%, TASA_FIJA, formal=0): OK');

    // ------------------------------------------------------------------
    // 2. Lógica de tarjeta [LDN 1] (`obtenerFinanzasBunkerArticulo`): 0 falsos desfasajes en 5 Mieles
    // ------------------------------------------------------------------
    const artsRes = await pool.query(`
        SELECT articulo_id, kilos_unidad, costo_base, porcentaje_iva,
               COALESCE(compra_tiene_credito_fiscal, true) AS compra_tiene_credito_fiscal,
               COALESCE(estado_fiscal_compra, 'SIN_VALIDAR') AS estado_fiscal_compra,
               COALESCE(cobertura_fiscal_informal_activa, false) AS cobertura_fiscal_informal_activa,
               COALESCE(cobertura_fiscal_informal_modo, 'PARIDAD_GANANCIA') AS cobertura_fiscal_informal_modo,
               cobertura_fiscal_informal_pct,
               NULLIF(BTRIM(COALESCE(origen_desarme_pack_codigo, '')), '') AS origen_desarme_pack_codigo,
               origen_desarme_unidades
        FROM public.bunker_articulos
        WHERE articulo_id = ANY($1::text[])
        ORDER BY articulo_id
    `, [SKUS_MIEL]);
    const listasRes = await pool.query(`
        SELECT la.*, COALESCE(blp.canal_comercial, 'MAYORISTA') AS canal_comercial
        FROM public.bunker_lista_articulos la
        JOIN public.bunker_listas_precios blp ON blp.id = la.lista_id
        WHERE la.articulo_numero = ANY($1::text[])
    `, [SKUS_MIEL]);

    for (const art of artsRes.rows) {
        const kilos = parseFloat(art.kilos_unidad || 0);
        const las = listasRes.rows.filter(l => l.articulo_numero === art.articulo_id);
        const patron = las.find(l => l.es_patron === true) || las.find(l => Number(l.lista_id) === 1) || las[0];
        const costoKilo = (patron && parseFloat(patron.costo_base_sobrescrito) > 0)
            ? parseFloat(patron.costo_base_sobrescrito)
            : (parseFloat(art.costo_base) / kilos);
        const costoBulto = costoKilo * kilos;
        let desfasadas = 0;
        for (const la of las) {
            if (la.disponible === false) continue;
            if (String(la.modo_calculo || 'AUTOMATIC').toUpperCase() === 'MANUAL') continue;
            const m = parseFloat(la.margen_ganancia || 0);
            const mo = la.mano_obra_activa !== false ? parseFloat(la.costo_tiempo || 0) : 0;
            const ivaBase = parseFloat(la.iva ?? art.porcentaje_iva ?? 21);
            const modoIva = String(la.modo_iva || 'COMPLETO').toUpperCase();
            let ivaEf = ivaBase;
            if (modoIva === 'MEDIO') ivaEf = ivaBase / 2;
            else if (modoIva === 'SIN' || modoIva === 'EXENTO') ivaEf = 0;
            const cob = cobFrontend(art, costoBulto, ivaEf);
            const rawEsp = (costoBulto * (1 + m / 100) + cob + mo) * (1 + ivaEf / 100);
            const pEsp = String(la.canal_comercial).toUpperCase() === 'NODOS' ? Math.round(rawEsp) : rawEsp;
            const pGrab = parseFloat(la.precio_final || 0);
            if (Math.abs(pEsp - pGrab) > 2.0) {
                console.error(`   ❌ Desfase inesperado [${art.articulo_id}] L${la.lista_id}: esp=${pEsp.toFixed(2)} grab=${pGrab.toFixed(2)}`);
                desfasadas++;
            }
        }
        assert.strictEqual(desfasadas, 0, `${art.articulo_id} no debe mostrar listas s/recalcular`);
    }
    const emb1kg = artsRes.rows.find(a => a.articulo_id === 'EMB-X70QSD');
    assert.strictEqual(emb1kg.origen_desarme_pack_codigo, 'M6x1');
    assert.strictEqual(emb1kg.origen_desarme_unidades, 6);
    console.log('✅ Test 2 (0 falsos ⚠️ lista(s) s/recalcular en los 5 SKUs de Miel + metadatos desarme): OK');

    // ------------------------------------------------------------------
    // 3. BunkerService.obtenerTodosLosArticulos + obtenerRadiografiaFinanciera
    // ------------------------------------------------------------------
    const gridMiel = await BunkerService.obtenerTodosLosArticulos(pool, { search: 'miel' });
    for (const sku of SKUS_MIEL) {
        const row = gridMiel.find(r => r.articulo_id === sku);
        assert.ok(row, `BunkerService debe devolver ${sku}`);
        assert.strictEqual(row.compra_tiene_credito_fiscal, false, `${sku} debe exponer compra_tiene_credito_fiscal=false`);
        assert.strictEqual(row.cobertura_fiscal_informal_activa, true, `${sku} debe exponer cobertura_fiscal_informal_activa=true`);
        for (const m of (row.margenes || [])) {
            if (m.disponible && String(m.modo_calculo || 'AUTOMATIC').toUpperCase() !== 'MANUAL') {
                assert.strictEqual(m.costo_desactualizado, false, `[${sku}] L${m.lista_id} no debe marcarse costo_desactualizado (esp vs grab)`);
            }
        }
    }
    const radM6 = await BunkerService.obtenerRadiografiaFinanciera(pool, 'M6x1');
    assert.strictEqual(radM6.compra_tiene_credito_fiscal, false);
    assert.strictEqual(radM6.cobertura_fiscal_informal_activa, true);
    assert.strictEqual(radM6.cobertura_fiscal_informal_modo, 'PARIDAD_GANANCIA');
    const radEmb = await BunkerService.obtenerRadiografiaFinanciera(pool, 'EMB-X70QSD');
    assert.strictEqual(radEmb.origen_desarme_pack_codigo, 'M6x1');
    assert.strictEqual(radEmb.origen_desarme_unidades, 6);
    console.log('✅ Test 3 (BunkerService obtenerTodosLosArticulos costo_desactualizado=false + obtenerRadiografiaFinanciera): OK');

    // ------------------------------------------------------------------
    // 4. conciliacionController.sincronizarIngredienteDesdeArticulo (preserva cobertura y propaga pack -> hijo -> Nodos)
    // ------------------------------------------------------------------
    const snapAntes = await snapshotEstadoM6yEmb();
    try {
        // 4a. Re-impactar M6x1 con su costo actual ($6.500/kg = $39.000/pack) NO debe bajar L1/L5 ni perder cobertura
        const r4a = mockRes();
        await conciliacionController.sincronizarIngredienteDesdeArticulo({
            body: { articulo_id: 'M6x1', costo_kilo_manual: 6500, iva_manual: 21, sincronizar_nodos: false },
            user: { nombre: 'TEST_E2E' }
        }, r4a);
        assert.strictEqual(r4a.statusCode, 200, JSON.stringify(r4a.body));
        const l1Post4a = await pool.query(`SELECT precio_final FROM public.bunker_lista_articulos WHERE articulo_numero='M6x1' AND lista_id=1`);
        const l5Post4a = await pool.query(`SELECT precio_final FROM public.bunker_lista_articulos WHERE articulo_numero='M6x1' AND lista_id=5`);
        assert.strictEqual(Number(l1Post4a.rows[0].precio_final), 69047.06, 'L1 de M6x1 debe conservar $69.047,06 con PARIDAD_GANANCIA');
        assert.strictEqual(Number(l5Post4a.rows[0].precio_final), 69047.06, 'L5 de M6x1 debe conservar $69.047,06 con PARIDAD_GANANCIA');

        // 4b. Subir M6x1 a $7.500/kg ($45.000/pack) con sincronizar_nodos: true debe coincidir con costosGrafoService.simularCascada
        const simEsp = await costosGrafoService.simularCascada(
            pool,
            { tipo: 'ARTICULO_BUNKER', articulo_id: 'M6x1', nuevo_costo_base: 45000 },
            { incluir_canal_nodos: true }
        );
        const espL1 = (simEsp.cambios.listas_b2b || []).find(l => l.articulo_numero === 'M6x1' && Number(l.lista_id) === 1);
        const espCat = (simEsp.cambios.catalogo_nodos || []).find(c => c.sku_nodo === 'EMB-X70QSD');
        const r4b = mockRes();
        await conciliacionController.sincronizarIngredienteDesdeArticulo({
            body: { articulo_id: 'M6x1', costo_kilo_manual: 7500, iva_manual: 21, sincronizar_nodos: true },
            user: { nombre: 'TEST_E2E' }
        }, r4b);
        assert.strictEqual(r4b.statusCode, 200, JSON.stringify(r4b.body));
        assert.ok((r4b.body.hijos_desarme_actualizados || []).some(h => h.articulo_id === 'EMB-X70QSD' && h.costo_nuevo === 7500), 'Debe actualizar EMB-X70QSD -> $7.500');

        const postL1 = Number((await pool.query(`SELECT precio_final FROM public.bunker_lista_articulos WHERE articulo_numero='M6x1' AND lista_id=1`)).rows[0].precio_final);
        const postEmbBase = Number((await pool.query(`SELECT costo_base FROM public.bunker_articulos WHERE articulo_id='EMB-X70QSD'`)).rows[0].costo_base);
        const postCat = Number((await pool.query(`SELECT precio_base_nodo_final FROM public.nodos_articulos_catalogo WHERE sku_nodo='EMB-X70QSD'`)).rows[0].precio_base_nodo_final);

        assert.ok(Math.abs(postL1 - Number(espL1.precio_nuevo)) <= 0.02, `L1 descalzado vs grafo: post=${postL1} esp=${espL1.precio_nuevo}`);
        assert.strictEqual(postEmbBase, 7500);
        assert.ok(Math.abs(postCat - Number(espCat.precio_base_nodo_final_nuevo)) <= 1, `Catálogo Nodos descalzado vs grafo: post=${postCat} esp=${espCat.precio_base_nodo_final_nuevo}`);
        console.log(`✅ Test 4 (sincronizarIngredienteDesdeArticulo preserva PARIDAD_GANANCIA y propaga M6x1 -> EMB-X70QSD $7.500 / L8 $${postCat}): OK`);
    } finally {
        await restaurarEstadoM6yEmb(snapAntes);
    }

    // ------------------------------------------------------------------
    // 5. Aislamiento del vínculo #136 Miel -> EMB-P2VF21
    // ------------------------------------------------------------------
    const ing136 = (await pool.query(`SELECT articulo_vinculado_numero, costo_patron FROM public.ingredientes WHERE id = 136`)).rows[0];
    assert.strictEqual(ing136.articulo_vinculado_numero, 'EMB-P2VF21');
    assert.strictEqual(Number(ing136.costo_patron), 6000);

    const simM6 = await costosGrafoService.simularCascada(
        pool,
        { tipo: 'ARTICULO_BUNKER', articulo_id: 'M6x1', nuevo_costo_base: 45000 },
        { incluir_canal_nodos: true }
    );
    const artsM6 = (simM6.cambios.articulos || []).map(a => a.articulo_id);
    assert.ok(artsM6.includes('EMB-X70QSD'), 'M6x1 debe impactar EMB-X70QSD');
    assert.strictEqual(artsM6.filter(id => /^(BF|GDF|GS)/i.test(id)).length, 0, 'M6x1 NO debe impactar Barritas/Granolas');

    const simP2 = await costosGrafoService.simularCascada(
        pool,
        { tipo: 'ARTICULO_BUNKER', articulo_id: 'EMB-P2VF21', nuevo_costo_base: 35000 },
        { incluir_canal_nodos: true }
    );
    const artsP2 = (simP2.cambios.articulos || []).map(a => a.articulo_id);
    assert.ok(artsP2.some(id => /^(BF|GDF|GS)/i.test(id)), 'EMB-P2VF21 SÍ debe impactar Barritas/Granolas vía #136');
    assert.strictEqual(artsP2.filter(id => ['EMB-X70QSD', 'EMB-CG3S71'].includes(id)).length, 0, 'EMB-P2VF21 NO debe impactar frascos de Nodos');
    console.log(`✅ Test 5 (Aislamiento #136 Miel -> EMB-P2VF21: M6x1=${JSON.stringify(artsM6)}, EMB-P2VF21=${artsP2.length} arts industriales, 0 cruce): OK`);

    console.log('\n🎉 TODAS LAS VERIFICACIONES DE COBERTURA FISCAL, DESARME UI Y VÍNCULO #136 PASARON AL 100%!\n');
    await pool.end();
}

main().catch(async (err) => {
    console.error('❌ FALLO VERIFICACIÓN:', err);
    try { await pool.end(); } catch (_) {}
    process.exit(1);
});
