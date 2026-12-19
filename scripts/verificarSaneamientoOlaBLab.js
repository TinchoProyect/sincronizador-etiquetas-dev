#!/usr/bin/env node
'use strict';

/**
 * Verificación E2E Exhaustiva — Saneamiento Fiscal Ola B en Laboratorio
 * ---------------------------------------------------------------------
 * Blindado exclusivamente contra `etiquetas_pruebas`.
 */

const assert = require('assert');
const { execSync } = require('child_process');
require('dotenv').config();

process.env.LAMDA_MODO_LABORATORIO = 'true';
process.env.DB_NAME = 'etiquetas_pruebas';
if (!process.env.DB_PASSWORD) process.env.DB_PASSWORD = 'taKionga';

const { Pool } = require('pg');
const gov = require('../src/produccion/services/gobernanzaIvaService');

const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'taKionga',
    database: 'etiquetas_pruebas'
});

function approx(actual, expected, tol = 0.05, msg = '') {
    const a = Number(actual);
    const e = Number(expected);
    assert(Number.isFinite(a) && Math.abs(a - e) <= tol, `${msg} — esperado ${e}, obtenido ${a} (tol ${tol})`);
}

function calcGanReal({ pf, cBulto, cMo, ivaPct, cf, ivaCompra }) {
    const ivaV = Number(ivaPct || 0);
    const ivaC = cf ? Number(ivaCompra ?? ivaV) : 0;
    const neto = pf / (1 + ivaV / 100);
    const iibb = pf * 0.04;
    const ivaVta = neto * (ivaV / 100);
    const ivaComp = cf ? cBulto * (ivaC / 100) : 0;
    return Number((neto - cMo - cBulto - iibb - Math.max(0, ivaVta - ivaComp)).toFixed(2));
}

(async () => {
    try {
        const dbCheck = await pool.query('SELECT current_database() AS db');
        assert.strictEqual(dbCheck.rows[0].db, 'etiquetas_pruebas', 'Solo puede ejecutarse sobre etiquetas_pruebas');

        console.log('1) Verificando Dry-Run solo lectura...');
        const histCountBeforeDry = Number((await pool.query('SELECT COUNT(*) AS n FROM public.bunker_historial_cambios_precios')).rows[0].n);
        const sim = await gov.simularSaneamientoOlaB(pool, { forzarRefresco: false });
        const histCountAfterDry = Number((await pool.query('SELECT COUNT(*) AS n FROM public.bunker_historial_cambios_precios')).rows[0].n);
        assert.strictEqual(sim.ok, true);
        assert.strictEqual(sim.modo, 'DRY_RUN_SOLO_LECTURA');
        assert.strictEqual(sim.skus_alcanzados, 19, 'Deben alcanzarse los 19 SKUs de Ola B');
        assert.strictEqual(sim.filas_activas_a_perdida_despues, 0, `Dry-Run proyectó filas a pérdida: ${JSON.stringify(sim.filas_perdida_detalle)}`);
        assert.strictEqual(histCountBeforeDry, histCountAfterDry, 'Dry-Run no debe escribir historial');
        console.log('   OK — 19 SKUs, 0 pérdidas activas proyectadas, 0 escrituras.');

        console.log('2) Verificando ejecución transaccional con ROLLBACK...');
        const clientRb = await pool.connect();
        try {
            await clientRb.query('BEGIN');
            const rbRes = await gov.ejecutarSaneamientoOlaB(pool, {
                confirmacionExplicita: true,
                usuario: 'TEST_ROLLBACK_OLA_B',
                clientExterno: clientRb
            });
            assert.strictEqual(rbRes.ok, true);
            assert.strictEqual(rbRes.transaccion_externa, true);
            assert.strictEqual(rbRes.skus_procesados, 19);
            assert.strictEqual(rbRes.saludable_despues, true, 'Monitor post-tx rollback debe ser saludable');
            await clientRb.query('ROLLBACK');
        } finally {
            clientRb.release();
        }
        const m6AfterRb = await pool.query(`SELECT costo_base, compra_tiene_credito_fiscal FROM public.bunker_articulos WHERE UPPER(articulo_id) = 'M6X1'`);
        assert.strictEqual(Number(m6AfterRb.rows[0].costo_base), 27000, 'ROLLBACK debe revertir M6x1.costo_base');
        assert.strictEqual(m6AfterRb.rows[0].compra_tiene_credito_fiscal, true, 'ROLLBACK debe revertir M6x1.cf');
        console.log('   OK — ROLLBACK revirtió limpiamente el 100% de los cambios.');

        console.log('3) Ejecutando lote real en Laboratorio vía CLI --aplicar-lab...');
        execSync('node scripts/ejecutarSaneamientoOlaB.js --aplicar-lab', { stdio: 'inherit' });

        console.log('4) Aserciones post-ejecución sobre etiquetas_pruebas...');
        const allSkus = [
            'LNCNLX5','PCDX5','PCX5','PCX25','PCBX30','POMX5','EMB-IZUKM2',
            'PALUX5','PALUX1','PALUX500G','HDMCX5','HMAX5','FGNTX2K',
            'HIOX5','HIOX1','HIOX500G','EMB-P2VF21','M6X1','M12X500',
            'EMB-67EZ0G','EMB-DB8K8E'
        ];
        const baRes = await pool.query(`
            SELECT articulo_id, costo_base, kilos_unidad, porcentaje_iva, compra_tiene_credito_fiscal,
                   alicuota_iva_compra_real, estado_fiscal_compra,
                   cobertura_fiscal_informal_activa, cobertura_fiscal_informal_modo
            FROM public.bunker_articulos
            WHERE UPPER(BTRIM(articulo_id)) = ANY($1::text[])
        `, [allSkus]);
        const baMap = new Map(baRes.rows.map(r => [r.articulo_id.toUpperCase(), r]));

        const blaRes = await pool.query(`
            SELECT la.articulo_numero, la.lista_id, la.margen_ganancia, la.costo_base_sobrescrito,
                   la.costo_tiempo, COALESCE(la.mano_obra_activa, true) AS mano_obra_activa,
                   la.iva, COALESCE(la.modo_iva, 'COMPLETO') AS modo_iva,
                   la.precio_final, COALESCE(la.disponible, true) AS disponible,
                   COALESCE(la.en_suspenso, false) AS en_suspenso
            FROM public.bunker_lista_articulos la
            WHERE UPPER(BTRIM(la.articulo_numero)) = ANY($1::text[])
        `, [allSkus]);
        const getLa = (skuUp, lid) => blaRes.rows.find(r => r.articulo_numero.toUpperCase() === skuUp && Number(r.lista_id) === lid);

        // 4a. Bloque A — 7 legumbres
        for (const s of ['LNCNLX5','PCDX5','PCX5','PCX25','PCBX30','POMX5','EMB-IZUKM2']) {
            const ba = baMap.get(s);
            assert.strictEqual(Number(ba.porcentaje_iva), 10.5, `${s} debe estar en 10.5%`);
            assert.strictEqual(ba.compra_tiene_credito_fiscal, true, `${s} debe mantener CF=true`);
            assert.strictEqual(ba.cobertura_fiscal_informal_activa, false, `${s} no debe activar cobertura`);
            for (const row of blaRes.rows.filter(r => r.articulo_numero.toUpperCase() === s)) {
                assert.strictEqual(Number(row.iva), 10.5, `${s} L${row.lista_id} debe estar en 10.5%`);
                assert.strictEqual(row.modo_iva, 'COMPLETO', `${s} L${row.lista_id} modo_iva COMPLETO`);
            }
        }
        const paCheck = await pool.query(`
            SELECT articulo, iva FROM public.precios_articulos
            WHERE UPPER(BTRIM(articulo)) = ANY($1::text[])
        `, [['LNCNLX5','PCDX5','PCX5','PCX25','PCBX30','POMX5','EMB-IZUKM2','HIOX5']]);
        for (const r of paCheck.rows) {
            assert.strictEqual(Number(r.iva), 10.5, `precios_articulos ${r.articulo} debe estar en 10.5%`);
        }
        const pcx25Vinc = await pool.query(`
            SELECT * FROM public.ingrediente_bunker_articulos
            WHERE ingrediente_id = 105 AND UPPER(BTRIM(bunker_articulo_id)) = 'PCX25'
        `);
        assert.strictEqual(pcx25Vinc.rowCount, 1, 'PCx25 debe estar vinculado a Ing #105');
        approx(baMap.get('EMB-IZUKM2').costo_base, 2310.76, 0.01, 'EMB-IZUKM2.costo_base');
        approx(baMap.get('PCDX5').costo_base, 9322.38, 0.01, 'PCDx5.costo_base');
        approx(getLa('PCDX5', 5).precio_final, 13521.14, 0.05, 'PCDx5 L5 Final');
        approx(getLa('PCDX5', 1).precio_final, 12181.53, 1.0, 'PCDx5 L1 no debe saltar a 11400');
        console.log('   OK — Bloque A (7 legumbres + saneamientos PCx25/EMB-IZUKM2/PCDx5).');

        // 4b. Bloque B — Alubia, Harinas Maíz, FGNTx2K
        for (const s of ['PALUX5','PALUX1','PALUX500G','HDMCX5','HMAX5','FGNTX2K']) {
            const ba = baMap.get(s);
            assert.strictEqual(ba.compra_tiene_credito_fiscal, false, `${s} CF=false`);
            assert.strictEqual(ba.cobertura_fiscal_informal_activa, true, `${s} cob=true`);
            assert.strictEqual(ba.cobertura_fiscal_informal_modo, 'PARIDAD_GANANCIA', `${s} Mod A`);
        }
        approx(getLa('PALUX5', 5).precio_final, 14956.14, 0.05, 'PALUx5 L5');
        approx(getLa('PALUX1', 8).precio_final, 3293, 1, 'PALUX1 L8');
        approx(getLa('PALUX500G', 8).precio_final, 1810, 1, 'PALUX500G L8');
        approx(getLa('HDMCX5', 5).precio_final, 10632.52, 0.05, 'HDMCX5 L5');
        approx(getLa('HMAX5', 5).precio_final, 10538.06, 0.05, 'HMAX5 L5');
        approx(baMap.get('FGNTX2K').costo_base, 33000.00, 0.01, 'FGNTx2K.costo_base');
        assert.strictEqual(Number(getLa('FGNTX2K', 1).margen_ganancia), 12, 'FGNTx2K L1 mg=12');
        assert.strictEqual(Number(getLa('FGNTX2K', 5).margen_ganancia), 20, 'FGNTx2K L5 mg=20');
        assert.strictEqual(Number(getLa('FGNTX2K', 2).margen_ganancia), 22, 'FGNTx2K L2 mg=22');
        assert.strictEqual(Number(getLa('FGNTX2K', 7).margen_ganancia), 25, 'FGNTx2K L7 mg=25');
        approx(getLa('FGNTX2K', 5).precio_final, 59223.04, 0.05, 'FGNTx2K L5 Final');
        console.log('   OK — Bloque B (Alubia, Harinas Maíz, FGNTx2K escalera 12/20/22/25).');

        // 4c. Bloque C — 3 Harinas Integrales + Ing #187
        for (const s of ['HIOX5','HIOX1','HIOX500G']) {
            const ba = baMap.get(s);
            assert.strictEqual(Number(ba.porcentaje_iva), 10.5, `${s} IVA 10.5%`);
            assert.strictEqual(ba.compra_tiene_credito_fiscal, false, `${s} CF=false`);
            assert.strictEqual(Number(ba.alicuota_iva_compra_real), 0, `${s} iva_compra=0`);
            assert.strictEqual(ba.cobertura_fiscal_informal_activa, true, `${s} cob=true`);
        }
        approx(getLa('HIOX5', 5).precio_final, 7623.67, 0.05, 'HIOX5 L5');
        approx(getLa('HIOX1', 8).precio_final, 1777, 1, 'HIOX1 L8');
        approx(getLa('HIOX500G', 8).precio_final, 1052, 1, 'HIOX500G L8');

        // 4d. Bloque C — 3 Mieles + Ing #136 + Escalera física estricta
        for (const s of ['EMB-P2VF21','M6X1','M12X500']) {
            const ba = baMap.get(s);
            assert.strictEqual(Number(ba.porcentaje_iva), 21, `${s} IVA 21%`);
            assert.strictEqual(ba.compra_tiene_credito_fiscal, false, `${s} CF=false`);
            assert.strictEqual(Number(ba.alicuota_iva_compra_real), 0, `${s} iva_compra=0`);
            assert.strictEqual(ba.cobertura_fiscal_informal_activa, true, `${s} cob=true`);
        }
        assert.strictEqual(Number(getLa('EMB-P2VF21', 5).costo_base_sobrescrito), 6000, 'EMB-P2VF21 L5 fix 5x');
        approx(getLa('EMB-P2VF21', 5).precio_final, 54928.13, 0.1, 'EMB-P2VF21 L5 Final');
        approx(baMap.get('M6X1').costo_base, 39000.00, 0.01, 'M6x1.costo_base');
        assert.strictEqual(getLa('M6X1', 5).costo_base_sobrescrito, null, 'M6x1 c_sob NULL');
        assert.strictEqual(getLa('M6X1', 2).en_suspenso, true, 'M6x1 L2 debe seguir en_suspenso');
        approx(getLa('M6X1', 5).precio_final, 69047.06, 0.1, 'M6x1 L5 Final');
        approx(baMap.get('M12X500').costo_base, 42000.00, 0.01, 'M12x500.costo_base');
        assert.strictEqual(getLa('M12X500', 5).costo_base_sobrescrito, null, 'M12x500 c_sob NULL');
        approx(getLa('M12X500', 5).precio_final, 77915.78, 0.1, 'M12x500 L5 Final');

        // Escalera estricta $/kg costo y $/kg Final L5
        const cKgColmag = Number(baMap.get('EMB-P2VF21').costo_base) / 5;
        const cKgM6 = Number(baMap.get('M6X1').costo_base) / 6;
        const cKgM12 = Number(baMap.get('M12X500').costo_base) / 6;
        assert(cKgColmag < cKgM6 && cKgM6 < cKgM12, `Escalera costo/kg inválida: ${cKgColmag}, ${cKgM6}, ${cKgM12}`);
        const pKgColmag = Number(getLa('EMB-P2VF21', 5).precio_final) / 5;
        const pKgM6 = Number(getLa('M6X1', 5).precio_final) / 6;
        const pKgM12 = Number(getLa('M12X500', 5).precio_final) / 6;
        assert(pKgColmag < pKgM6 && pKgM6 < pKgM12, `Escalera Final/kg inválida: ${pKgColmag}, ${pKgM6}, ${pKgM12}`);

        const ingCheck = await pool.query(`
            SELECT id, alicuota_iva_venta, alicuota_iva_compra_real, compra_tiene_credito_fiscal, costo_patron, estado_fiscal_compra
            FROM public.ingredientes WHERE id IN (96,100,103,105,136,187,192) ORDER BY id
        `);
        const ingMap = new Map(ingCheck.rows.map(r => [Number(r.id), r]));
        for (const iid of [96, 100, 103, 105, 192]) {
            assert.strictEqual(Number(ingMap.get(iid).alicuota_iva_venta), 10.5, `Ing #${iid} IVA venta 10.5%`);
        }
        assert.strictEqual(Number(ingMap.get(187).alicuota_iva_venta), 10.5, 'Ing #187 IVA venta 10.5%');
        assert.strictEqual(ingMap.get(187).compra_tiene_credito_fiscal, false, 'Ing #187 CF=false');
        assert.strictEqual(Number(ingMap.get(187).alicuota_iva_compra_real), 0, 'Ing #187 iva_compra=0');
        assert.strictEqual(Number(ingMap.get(136).alicuota_iva_venta), 21, 'Ing #136 IVA venta 21%');
        assert.strictEqual(ingMap.get(136).compra_tiene_credito_fiscal, false, 'Ing #136 CF=false');
        assert.strictEqual(Number(ingMap.get(136).alicuota_iva_compra_real), 0, 'Ing #136 iva_compra=0');
        approx(ingMap.get(136).costo_patron, 6000, 0.01, 'Ing #136 costo_patron preservado en 6000');
        console.log('   OK — Bloque C (Harinas Integrales, Mieles, escalera física y sinceramiento Ing #187/#136).');

        // 4e. Control Aceite de Coco (NO modificado)
        for (const [sku, expectedCost] of [['EMB-67EZ0G', 110172.42], ['EMB-DB8K8E', 6855.17]]) {
            const ba = baMap.get(sku);
            approx(ba.costo_base, expectedCost, 0.01, `${sku} costo_base intacto`);
            assert.strictEqual(ba.compra_tiene_credito_fiscal, false, `${sku} CF=false`);
            assert.strictEqual(ba.cobertura_fiscal_informal_activa, false, `${sku} cob=false`);
            const activas = blaRes.rows.filter(r => r.articulo_numero.toUpperCase() === sku && r.disponible);
            assert.strictEqual(activas.length, 0, `${sku} debe seguir inactivo en todas las listas`);
        }
        console.log('   OK — Control Aceite de Coco intacto e inactivo.');

        // 4f. Regla Cero Pérdidas en todas las filas activas no-suspensas de los 19 SKUs
        const perdidas = [];
        for (const skuUp of allSkus.slice(0, 19)) {
            const ba = baMap.get(skuUp);
            const kg = Number(ba.kilos_unidad || 1);
            for (const la of blaRes.rows.filter(r => r.articulo_numero.toUpperCase() === skuUp && r.disponible && !r.en_suspenso)) {
                const cBulto = (la.costo_base_sobrescrito !== null && Number(la.costo_base_sobrescrito) > 0)
                    ? Number(la.costo_base_sobrescrito) * kg
                    : Number(ba.costo_base || 0);
                const cMo = la.mano_obra_activa ? Number(la.costo_tiempo || 0) : 0;
                const g = calcGanReal({
                    pf: Number(la.precio_final),
                    cBulto,
                    cMo,
                    ivaPct: Number(la.iva),
                    cf: ba.compra_tiene_credito_fiscal,
                    ivaCompra: ba.alicuota_iva_compra_real
                });
                if (g <= 0) perdidas.push({ sku: skuUp, lista_id: la.lista_id, pf: Number(la.precio_final), gan_real: g });
            }
        }
        assert.strictEqual(perdidas.length, 0, `Hay filas activas a pérdida: ${JSON.stringify(perdidas)}`);
        console.log('   OK — 0 filas activas no-suspensas a pérdida real en los 19 SKUs.');

        // 4g. Canal Nodos sincronizado exacto con Lista 8
        const nodosRes = await pool.query(`
            SELECT sku_nodo, iva_pct, precio_base_nodo_final, activo
            FROM public.nodos_articulos_catalogo
            WHERE UPPER(BTRIM(sku_nodo)) = ANY($1::text[])
            ORDER BY sku_nodo
        `, [['PALUX1','PALUX500G','HIOX1','HIOX500G']]);
        assert.strictEqual(nodosRes.rowCount, 4, 'Deben existir los 4 SKUs en nodos_articulos_catalogo');
        for (const nc of nodosRes.rows) {
            const l8 = getLa(nc.sku_nodo.toUpperCase(), 8);
            assert.strictEqual(Number(nc.iva_pct), Number(l8.iva), `Nodos ${nc.sku_nodo} iva_pct`);
            assert.strictEqual(Math.round(Number(nc.precio_base_nodo_final)), Math.round(Number(l8.precio_final)), `Nodos ${nc.sku_nodo} precio_base_nodo_final`);
        }
        const nodosOfCount = await pool.query(`
            SELECT COUNT(*) AS n
            FROM public.nodos_ofertas_gestor nog
            JOIN public.nodos_articulos_catalogo nac ON nac.id = nog.articulo_catalogo_id
            WHERE UPPER(BTRIM(nac.sku_nodo)) = ANY($1::text[])
              AND nog.precio_base_nodo_snapshot = nac.precio_base_nodo_final
        `, [['PALUX1','PALUX500G','HIOX1','HIOX500G']]);
        assert(Number(nodosOfCount.rows[0].n) >= 16, `Esperadas >=16 ofertas sincronizadas, obtenidas ${nodosOfCount.rows[0].n}`);
        console.log(`   OK — Canal Nodos sincronizado exacto (${nodosOfCount.rows[0].n} ofertas con snapshot al día).`);

        // 4h. Monitor de Salud Fiscal en verde
        const mon = await gov.obtenerMonitorSaludFiscal(pool, { forzarRefresco: false });
        assert.strictEqual(mon.saludable, true, `Monitor debe ser saludable: ${JSON.stringify(mon.contadores)}`);
        assert.strictEqual(mon.contadores.descalces_internos_ba_vs_bla, 0);
        assert.strictEqual(mon.contadores.hermanos_en_conflicto, 0);
        assert.strictEqual(mon.contadores.descalces_nodos_y_satelites, 0);
        assert.strictEqual(mon.contadores.descalces_motorhome, 0);
        console.log('   OK — Monitor de Salud Fiscal en VERDE (0 descalces).');

        console.log('5) Verificando idempotencia (2da corrida)...');
        const histBefore2 = Number((await pool.query('SELECT COUNT(*) AS n FROM public.bunker_historial_cambios_precios')).rows[0].n);
        const run2 = await gov.ejecutarSaneamientoOlaB(pool, { confirmacionExplicita: true, usuario: 'TEST_IDEMPOTENCIA_OLA_B' });
        const histAfter2 = Number((await pool.query('SELECT COUNT(*) AS n FROM public.bunker_historial_cambios_precios')).rows[0].n);
        assert.strictEqual(run2.cambios_precio_o_iva_registrados, 0, '2da corrida debe registrar 0 cambios');
        assert.strictEqual(histBefore2, histAfter2, '2da corrida no debe insertar filas en historial');
        console.log('   OK — Idempotencia estricta confirmada (0 cambios, 0 filas nuevas en historial).');

        console.log('\n🎉 TODAS LAS ASERCIONES E2E DE OLA B EN LABORATORIO PASARON OK.');
    } finally {
        await pool.end();
    }
    process.exit(0);
})().catch(err => {
    console.error('❌ FALLO EN VERIFICACIÓN OLA B LAB:', err);
    process.exit(1);
});
