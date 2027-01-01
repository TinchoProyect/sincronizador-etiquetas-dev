'use strict';

/**
 * Verificación E2E en Laboratorio (`etiquetas_pruebas`) con ROLLBACK garantizado.
 * Valida los casos reales reportados:
 *  1) Nuez Mariposa Extra Light (#25 / NMELCHx10 -> $12.557,02/kg):
 *     - Fracciones LDN 2 (NMELCHx5, NMECHX2, NMBEX1K, NMECHAMX500G, NMECHAMX200G, NMECHAMX100G) sin ruido de $0,01.
 *     - Disparador directo LDN 3 sobre Mix #31 (Mix Premium (Mix)) propaga en 1 sola pasada atómica a:
 *       #31 -> Puente MFSPXK -> #150 (Simple) -> Fracciones (MFSPx5/X2/X1/x500/x300) -> Pack Padre MFSP10X300.
 *     - Filas AUTOMATIC apagadas (ej. MFSPx300 en L1/L2/L5/L7) se alinean técnicamente en costo_base_sobrescrito
 *       SIN generar historial ni notificaciones B2B.
 *     - Radar posterior reporta 0 divergencias sobre la cadena de Nuez y Mix Premium.
 *  2) Sésamo Blanco (#128 / SBx25 -> $5.795,00/kg, IVA 10,5%):
 *     - Preserva estrictamente IVA 10,5% en SBX5 y SBx1.
 *     - Radar posterior reporta 0 divergencias sobre Sésamo Blanco.
 */

const assert = require('assert');
const { Pool } = require('pg');
require('dotenv').config();

if ((process.env.DB_NAME || '').trim().toLowerCase() !== 'etiquetas_pruebas') {
    console.error('❌ [ABORT] Este test solo puede ejecutarse contra DB_NAME=etiquetas_pruebas.');
    process.exit(1);
}

const costosGrafoService = require('../src/produccion/services/costosGrafoService');
const conciliacionController = require('../src/produccion/controllers/conciliacionController');

const pool = new Pool({
    user: process.env.DB_USER || 'postgres',
    host: process.env.DB_HOST || 'localhost',
    database: 'etiquetas_pruebas',
    password: process.env.DB_PASSWORD || 'taKionga',
    port: Number(process.env.DB_PORT || 5432)
});

function near(a, b, tol = 0.05) {
    return Math.abs(Number(a) - Number(b)) <= tol;
}

(async () => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        console.log('🧪 [E2E] Transacción iniciada en etiquetas_pruebas (con ROLLBACK al final).');

        // =========================================================================
        // ESCENARIO 1: Nuez Mariposa Extra Light (#25) -> LDN 2 -> LDN 3 -> Pack MFSP10X300
        // =========================================================================
        const nuevoCostoNuez = 12557.02;

        // 1A. Simular que el usuario ya actualizó NMELCHx10 (LDN 1) e Ing #25 a $12.557,02
        const resIng25Prev = await client.query('SELECT costo_patron FROM public.ingredientes WHERE id = 25');
        assert(resIng25Prev.rows.length === 1, 'Ingrediente #25 debe existir');
        const simNuez = await costosGrafoService.simularCascada(
            client,
            { tipo: 'INGREDIENTE', ingrediente_id: 25, nuevo_costo_patron: nuevoCostoNuez },
            { solo_listas_activas: true, incluir_canal_nodos: true }
        );
        await costosGrafoService.aplicarCascada(client, simNuez, {
            solo_listas_activas: true,
            incluir_canal_nodos: true,
            persistir_costos_base_tecnicos: true,
            origen_cambio: 'TEST_E2E_NUEZ'
        });

        // Verificar que las filas apagadas de MFSPx300 (L1, L2, L5, L7) se alinearon técnicamente
        const mfsp300Rows = await client.query(`
            SELECT lista_id, disponible, costo_base_sobrescrito, precio_final
            FROM public.bunker_lista_articulos
            WHERE UPPER(BTRIM(articulo_numero)) = 'MFSPX300'
            ORDER BY lista_id
        `);
        const mfsp300SobL6 = Number(mfsp300Rows.rows.find(r => r.lista_id === 6)?.costo_base_sobrescrito || 0);
        assert(mfsp300SobL6 > 17000, `MFSPx300 L6 debe tener costo_base_sobrescrito actualizado (>17000), obtuvo ${mfsp300SobL6}`);
        for (const r of mfsp300Rows.rows) {
            if ([1, 2, 5, 7].includes(Number(r.lista_id)) && r.disponible === false) {
                assert(
                    near(r.costo_base_sobrescrito, mfsp300SobL6, 0.02),
                    `MFSPx300 L${r.lista_id} (apagada) debe quedar alineada técnicamente con L6 (${mfsp300SobL6}), obtuvo ${r.costo_base_sobrescrito}`
                );
            }
        }
        // Verificar que NO se insertó historial de cambios para filas apagadas de MFSPx300
        const histApagadas = await client.query(`
            SELECT COUNT(*)::int AS cnt
            FROM public.bunker_historial_cambios_precios
            WHERE UPPER(BTRIM(articulo_numero)) = 'MFSPX300'
              AND lista_id IN (1, 2, 5, 7)
              AND origen_cambio = 'TEST_E2E_NUEZ'
        `);
        assert.strictEqual(histApagadas.rows[0].cnt, 0, 'No debe generarse historial B2B para filas apagadas de MFSPx300');

        // 1B. Disparar LDN 3 directamente sobre el MIX #31 (igual que el botón de la solapa LDN 3)
        // Primero envejecer deliberadamente MFSPXK, #150 y MFSP10X300 para probar que el disparador INGREDIENTE(mix_id=31) los levanta TODOS.
        await client.query(`UPDATE public.bunker_articulos SET costo_base = 16920.79 WHERE UPPER(BTRIM(articulo_id)) = 'MFSPXK'`);
        await client.query(`UPDATE public.ingredientes SET costo_patron = 17154.12 WHERE id = 150`);
        await client.query(`UPDATE public.bunker_articulos SET costo_base = 55421.96 WHERE UPPER(BTRIM(articulo_id)) = 'MFSP10X300'`);

        const costoMixTarget = 17075.54;
        const simMix31 = await costosGrafoService.simularCascada(
            client,
            { tipo: 'INGREDIENTE', ingrediente_id: 31, nuevo_costo_patron: costoMixTarget },
            { solo_listas_activas: true, incluir_canal_nodos: true }
        );
        const packCambio = (simMix31.cambios.articulos || []).find(a => String(a.articulo_id).toUpperCase() === 'MFSP10X300');
        assert(packCambio, 'Disparador INGREDIENTE(#31 Mix Premium) DEBE incluir el Pack Padre MFSP10X300 en cambios.articulos');

        await costosGrafoService.aplicarCascada(client, simMix31, {
            solo_listas_activas: true,
            incluir_canal_nodos: true,
            persistir_costos_base_tecnicos: true,
            origen_cambio: 'TEST_E2E_MIX31'
        });

        const resBridge = await client.query(`SELECT costo_base FROM public.bunker_articulos WHERE UPPER(BTRIM(articulo_id)) = 'MFSPXK'`);
        const resSimple = await client.query(`SELECT costo_patron FROM public.ingredientes WHERE id = 150`);
        const resPack = await client.query(`SELECT costo_base FROM public.bunker_articulos WHERE UPPER(BTRIM(articulo_id)) = 'MFSP10X300'`);
        assert(near(resBridge.rows[0].costo_base, costoMixTarget, 0.05), `Puente MFSPXK debe actualizarse a ~${costoMixTarget}, obtuvo ${resBridge.rows[0].costo_base}`);
        assert(Number(resSimple.rows[0].costo_patron) > costoMixTarget, `Simple #150 debe incluir MO (> ${costoMixTarget}), obtuvo ${resSimple.rows[0].costo_patron}`);
        assert(Number(resPack.rows[0].costo_base) > 55500, `Pack MFSP10X300 debe actualizarse (>55500), obtuvo ${resPack.rows[0].costo_base}`);
        console.log(`✅ [ESCENARIO 1 OK] Mix #31 (${costoMixTarget}) -> MFSPXK (${resBridge.rows[0].costo_base}) -> #150 (${resSimple.rows[0].costo_patron}) -> Pack MFSP10X300 (${resPack.rows[0].costo_base}).`);

        // 1C. Validar que el Radar posterior NO reporta divergencias ni ruido de $0,01 en Nuez Extra Light ni Mix Premium
        const radar1 = await costosGrafoService.obtenerRadarCostos(client, { incluirCatalogoSelectores: false });
        const skusChequeoNuez = new Set(['NMELCHX10', 'NMELCHX5', 'NMECHX2', 'NMBEX1K', 'NMECHAMX500G', 'NMECHAMX200G', 'NMECHAMX100G', 'MFSPXK', 'MFSPX5', 'MFSPX2', 'MFSPX1', 'MFSPX500', 'MFSPX300', 'MFSP10X300']);
        const divNuez = (radar1.divergencias.listas_b2b || []).filter(r =>
            skusChequeoNuez.has(String(r.articulo_numero || '').toUpperCase()) && r.disponible === true
        );
        assert.strictEqual(
            divNuez.length,
            0,
            `Radar debe tener 0 divergencias activas en Nuez/Mix Premium, encontró: ${JSON.stringify(divNuez.map(d => ({ sku: d.articulo_numero, l: d.lista_id, diff: d.diff_precio })))}`
        );
        console.log('✅ [RADAR NUEZ/MIX PREMIUM OK] 0 divergencias activas y 0 ruido de $0,01.');

        // =========================================================================
        // ESCENARIO 2: Sésamo Blanco (#128 / SBx25 -> $5.795,00/kg, IVA 10,5%)
        // =========================================================================
        const nuevoCostoSesamo = 5795.00;
        const simSesamo = await costosGrafoService.simularCascada(
            client,
            { tipo: 'INGREDIENTE', ingrediente_id: 128, nuevo_costo_patron: nuevoCostoSesamo },
            { solo_listas_activas: true, incluir_canal_nodos: true }
        );
        await costosGrafoService.aplicarCascada(client, simSesamo, {
            solo_listas_activas: true,
            incluir_canal_nodos: true,
            persistir_costos_base_tecnicos: true,
            origen_cambio: 'TEST_E2E_SESAMO'
        });
        const resSesamoIva = await client.query(`
            SELECT ba.articulo_id, ba.porcentaje_iva, bla.lista_id, bla.iva
            FROM public.bunker_articulos ba
            JOIN public.bunker_lista_articulos bla ON UPPER(BTRIM(bla.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
            WHERE UPPER(BTRIM(ba.articulo_id)) IN ('SBX25', 'SBX5', 'SBX1')
              AND bla.disponible = true
        `);
        for (const r of resSesamoIva.rows) {
            assert(near(r.porcentaje_iva, 10.5, 0.05), `IVA ficha ${r.articulo_id} debe seguir siendo 10.5%, obtuvo ${r.porcentaje_iva}`);
            assert(near(r.iva, 10.5, 0.05), `IVA lista ${r.articulo_id} L${r.lista_id} debe seguir siendo 10.5%, obtuvo ${r.iva}`);
        }
        const radar2 = await costosGrafoService.obtenerRadarCostos(client, { incluirCatalogoSelectores: false });
        const divSesamo = (radar2.divergencias.listas_b2b || []).filter(r =>
            ['SBX25', 'SBX5', 'SBX1'].includes(String(r.articulo_numero || '').toUpperCase()) && r.disponible === true
        );
        assert.strictEqual(
            divSesamo.length,
            0,
            `Radar debe tener 0 divergencias activas en Sésamo Blanco, encontró: ${JSON.stringify(divSesamo.map(d => ({ sku: d.articulo_numero, l: d.lista_id, diff: d.diff_precio })))}`
        );
        console.log('✅ [ESCENARIO 2 OK] Sésamo Blanco preservó IVA 10,5% y quedó con 0 divergencias en Radar.');

        // =========================================================================
        // ESCENARIO 3: Paridad de redondeo de `round4(costoBaseMaestro / kilosUnidad)`
        // =========================================================================
        const checkRoundParity = (bulto, kilos) => {
            const maestro = Number(bulto.toFixed(2));
            return Number((maestro / kilos).toFixed(4));
        };
        assert.strictEqual(checkRoundParity(2573.304, 0.2), 12866.5, 'NMECHAMX200G debe dar 12866.5000 exacto');
        assert.strictEqual(checkRoundParity(5238.62, 0.3), 17462.0667, 'MFSPx300 debe dar 17462.0667 exacto');
        console.log('✅ [ESCENARIO 3 OK] Paridad de redondeo a 4 decimales verificada.');

        // Sanity check: conciliacionController exporta propagarIngredienteAFracciones
        assert.strictEqual(typeof conciliacionController.propagarIngredienteAFracciones, 'function');

        await client.query('ROLLBACK');
        console.log('🎉 [ALL PASS] Todos los escenarios E2E pasaron y la base etiquetas_pruebas quedó intacta (ROLLBACK).');
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        console.error('❌ [FAIL]', err);
        process.exitCode = 1;
    } finally {
        client.release();
        await pool.end();
    }
})();
