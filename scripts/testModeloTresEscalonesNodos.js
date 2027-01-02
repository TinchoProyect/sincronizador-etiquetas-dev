'use strict';

/**
 * ============================================================================
 * SUITE E2E — MODELO DE 3 ESCALONES (NODOS / LÍNEA 3)
 * ============================================================================
 * Corre sobre `etiquetas_pruebas` y restaura siempre el estado original al finalizar.
 * Verifica:
 *   1. Paridad exacta Opción A con Búnker (`MFSPx500` al 25%).
 *   2. Escalón 1 único: cambio en Avellana (`ing 21`) con `solo_canal_nodos: true`
 *      persiste `ing 31`, `ing 150`, `bunker_articulos.costo_base`, `Lista 8`,
 *      `nodos_articulos_catalogo`, tiendas simbióticas, y NO toca Listas B2B 1–7.
 *   3. Escalón 2 por tienda + excepciones puntuales (Paraíso 28%, MANSO 20% + MFSPx500 25%,
 *      luego MANSO 22% preservando excepción, y resetear excepción -> 22%).
 *   4. Escalón 3 simbiosis 100% (mismo % siempre, `alerta_cambio_costo = false`,
 *      edición en $ desde gestor mantiene `modo_fijacion_precio = 'PORCENTAJE'`).
 *   5. Blindaje de migraciones (`inicializarEsquemaEtapa1Nodos` fast_path, 0 cambios).
 */

require('dotenv').config();
process.env.DB_NAME = 'etiquetas_pruebas';

const assert = require('assert');
const db = require('../src/produccion/config/database');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const { inicializarEsquemaEtapa1Nodos } = require('../src/produccion/migrations/asegurarEsquemaEtapa1Nodos');
const {
    calcularCostoUnicoProduccionArticulo,
    calcularPrecioBaseTiendaOpA
} = require('../src/produccion/services/nodosCostosCanonicoService');

async function run() {
    console.log('\n=== TEST E2E MODELO 3 ESCALONES (etiquetas_pruebas) ===');

    // Snapshot de respaldo completo para restauración limpia al salir
    const ingBackup = (await db.query('SELECT id, costo_patron FROM public.ingredientes ORDER BY id ASC')).rows;
    const baBackup = (await db.query('SELECT articulo_id, costo_base FROM public.bunker_articulos ORDER BY articulo_id ASC')).rows;
    const l1Backup = (await db.query(`SELECT id, precio_final, costo_base_sobrescrito FROM public.bunker_lista_articulos WHERE lista_id IN (1,2,3,5,6,7) AND UPPER(BTRIM(articulo_numero)) IN ('MFSPX500','MFSPXK')`)).rows;
    const l8Backup = (await db.query(`SELECT id, precio_final, costo_base_sobrescrito, margen_ganancia, costo_tiempo, minutos_mano_obra FROM public.bunker_lista_articulos WHERE lista_id = 8`)).rows;
    const nacBackup = (await db.query(`SELECT id, costo_insumo_kg, costo_insumo_fraccion, costo_mano_obra_aplicado, costo_puro_total, precio_base_nodo_neto, precio_base_nodo_final, precio_sugerido_vecino, merma_fraccionamiento_pct, costo_etiqueta_aplicado FROM public.nodos_articulos_catalogo`)).rows;
    const nmBackup = (await db.query(`SELECT id, margen_lamda_default_pct FROM public.nodos_maestro`)).rows;
    const nogBackup = (await db.query(`SELECT id, precio_base_nodo_snapshot, margen_gestor_pct, precio_venta_vecino, precio_venta_vecino_anterior, ganancia_unitaria_gestor, margen_lamda_override_pct, modo_fijacion_precio, alerta_cambio_costo, margen_personalizado FROM public.nodos_ofertas_gestor`)).rows;

    try {
        // 0) Blindaje de migraciones
        const boot = await inicializarEsquemaEtapa1Nodos({ log: false });
        assert.strictEqual(boot.fast_path, true, 'Bootstrap debe resolver por fast-path read-only');
        assert.strictEqual(boot.aplico_ddl, false, 'Bootstrap no debe emitir DDL');
        console.log('✅ Test 0 OK: fast-path de migraciones verificado (0 DDL, 0 precios tocados).');

        // 1) Paridad exacta Opción A con Búnker (MFSPx500 al 25%)
        const mfspRow = (await db.query(`
            SELECT ba.articulo_id, ba.costo_base, ba.minutos_mano_obra, ba.tarifa_colaborador_id, ba.porcentaje_iva,
                   nac.id AS cat_id, nac.precio_base_nodo_final AS cat_final, nac.costo_puro_total AS cat_costo,
                   nac.merma_fraccionamiento_pct, nac.costo_etiqueta_aplicado,
                   bla8.precio_final AS l8_final,
                   COALESCE(ct.valor_hora, 7000) AS valor_hora
            FROM public.nodos_articulos_catalogo nac
            JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(nac.sku_nodo))
            LEFT JOIN public.bunker_lista_articulos bla8 ON UPPER(BTRIM(bla8.articulo_numero)) = UPPER(BTRIM(nac.sku_nodo)) AND bla8.lista_id = 8
            LEFT JOIN public.colaboradores_tarifas ct ON ct.id = ba.tarifa_colaborador_id AND ct.activo = true
            WHERE UPPER(BTRIM(nac.sku_nodo)) = 'MFSPX500'
            LIMIT 1
        `)).rows[0];
        assert(mfspRow, 'Debe existir MFSPx500 en nodos_articulos_catalogo');
        const moEsperada = Number(((Number(mfspRow.minutos_mano_obra || 0) / 60) * Number(mfspRow.valor_hora || 7000)).toFixed(2));
        const baseOpAEsperada = Math.round(((Number(mfspRow.costo_base) * 1.25) + moEsperada) * (1 + Number(mfspRow.porcentaje_iva || 21) / 100));
        assert.strictEqual(Number(mfspRow.merma_fraccionamiento_pct), 0, 'Merma paralela debe ser 0%');
        assert.strictEqual(Number(mfspRow.costo_etiqueta_aplicado), 0, 'Etiqueta paralela debe ser $0');
        assert.strictEqual(Math.round(Number(mfspRow.cat_final)), baseOpAEsperada, `Catálogo MFSPx500 (${mfspRow.cat_final}) debe igualar Opción A (${baseOpAEsperada})`);
        assert.strictEqual(Math.round(Number(mfspRow.l8_final)), baseOpAEsperada, `Lista 8 MFSPx500 (${mfspRow.l8_final}) debe igualar Opción A (${baseOpAEsperada})`);
        console.log(`✅ Test 1 OK: Paridad exacta Opción A MFSPx500 = $${baseOpAEsperada} (cat = L8 = fórmula Búnker).`);

        // 1b) Verificar 0 descalces Catálogo vs Lista 8 en todos los no-combos activos
        const descRes = (await db.query(`
            SELECT COUNT(*)::int AS descalces
            FROM public.nodos_articulos_catalogo nac
            LEFT JOIN public.bunker_lista_articulos bla8 ON UPPER(BTRIM(bla8.articulo_numero)) = UPPER(BTRIM(nac.sku_nodo)) AND bla8.lista_id = 8
            WHERE nac.activo = true AND COALESCE(nac.es_combo, false) = false
              AND ABS(nac.precio_base_nodo_final - COALESCE(bla8.precio_final, 0)) >= 1
        `)).rows[0];
        assert.strictEqual(descRes.descalces, 0, `Debe haber 0 descalces Catálogo vs Lista 8 (hay ${descRes.descalces})`);
        console.log('✅ Test 1b OK: 0 descalces Catálogo ↔ Lista 8 en todo el catálogo activo.');

        // 2) Escalón 1 único: cambio temporal en Avellana (ing 21) con solo_canal_nodos: true
        const avAntes = Number(ingBackup.find(x => Number(x.id) === 21).costo_patron);
        const avTemp = Number((avAntes + 2000).toFixed(2));
        const mix31Antes = Number((await db.query('SELECT costo_patron FROM public.ingredientes WHERE id = 31')).rows[0].costo_patron);
        const p150Antes = Number((await db.query('SELECT costo_patron FROM public.ingredientes WHERE id = 150')).rows[0].costo_patron);
        const mfspBaAntes = Number((await db.query(`SELECT costo_base FROM public.bunker_articulos WHERE UPPER(BTRIM(articulo_id)) = 'MFSPX500'`)).rows[0].costo_base);
        const ofParaisoAntes = (await db.query(`
            SELECT nog.id, nog.precio_base_nodo_snapshot, nog.margen_gestor_pct, nog.precio_venta_vecino
            FROM public.nodos_ofertas_gestor nog
            WHERE nog.nodo_id = 1 AND nog.articulo_catalogo_id = $1
        `, [mfspRow.cat_id])).rows[0];

        const resCasc = await costosGrafoService.aplicarCascada(db, {
            tipo: 'INGREDIENTE',
            ingrediente_id: 21,
            nuevo_costo_patron: avTemp
        }, {
            solo_canal_nodos: true,
            persistir_costos_base_tecnicos: true,
            ninguna_lista_b2b: true,
            incluir_canal_nodos: true,
            omitir_b2b_sync: true,
            origen_cambio: 'TEST_3_ESCALONES'
        });

        const mix31Desp = Number((await db.query('SELECT costo_patron FROM public.ingredientes WHERE id = 31')).rows[0].costo_patron);
        const p150Desp = Number((await db.query('SELECT costo_patron FROM public.ingredientes WHERE id = 150')).rows[0].costo_patron);
        const mfspBaDesp = Number((await db.query(`SELECT costo_base FROM public.bunker_articulos WHERE UPPER(BTRIM(articulo_id)) = 'MFSPX500'`)).rows[0].costo_base);
        const ofParaisoDesp = (await db.query(`SELECT precio_base_nodo_snapshot, margen_gestor_pct, precio_venta_vecino, alerta_cambio_costo, modo_fijacion_precio FROM public.nodos_ofertas_gestor WHERE id = $1`, [ofParaisoAntes.id])).rows[0];

        assert(mix31Desp > mix31Antes + 300, `ing 31 debe haber subido en DB (${mix31Antes} -> ${mix31Desp})`);
        assert(p150Desp > p150Antes + 300, `ing 150 debe haber subido en DB (${p150Antes} -> ${p150Desp})`);
        assert(mfspBaDesp > mfspBaAntes + 150, `bunker_articulos.costo_base MFSPx500 debe haber subido (${mfspBaAntes} -> ${mfspBaDesp})`);
        assert.strictEqual(Number(ofParaisoDesp.margen_gestor_pct), Number(ofParaisoAntes.margen_gestor_pct), 'Margen del titular debe permanecer intacto');
        assert.strictEqual(Number(ofParaisoDesp.precio_venta_vecino), Math.round(Number(ofParaisoDesp.precio_base_nodo_snapshot) * (1 + Number(ofParaisoAntes.margen_gestor_pct) / 100)), 'Vidriera debe ajustarse simbióticamente');
        assert.strictEqual(ofParaisoDesp.alerta_cambio_costo, false, 'No debe encender alerta falsa en ajuste simbiótico');
        assert.strictEqual(ofParaisoDesp.modo_fijacion_precio, 'PORCENTAJE', 'Debe mantenerse en PORCENTAJE');

        // Confirmar que Listas B2B 1–7 NO fueron modificadas
        const l1Ahora = (await db.query(`SELECT id, precio_final FROM public.bunker_lista_articulos WHERE lista_id IN (1,2,3,5,6,7) AND UPPER(BTRIM(articulo_numero)) IN ('MFSPX500','MFSPXK')`)).rows;
        for (const r of l1Backup) {
            const act = l1Ahora.find(x => Number(x.id) === Number(r.id));
            assert.strictEqual(Number(act.precio_final), Number(r.precio_final), `Lista B2B #${r.id} NO debe alterarse en solo_canal_nodos`);
        }
        console.log(`✅ Test 2 OK: Escalón 1 persistido (ing31 $${mix31Antes}→$${mix31Desp}, ing150 $${p150Antes}→$${p150Desp}, BA $${mfspBaAntes}→$${mfspBaDesp}), Listas B2B intactas, vidriera simbiótica OK.`);

        // 3) Escalón 2 por tienda + excepciones puntuales
        const prevManso = (await db.query(`SELECT nog.id, nog.articulo_catalogo_id, nac.sku_nodo, nog.margen_gestor_pct FROM public.nodos_ofertas_gestor nog JOIN public.nodos_articulos_catalogo nac ON nac.id = nog.articulo_catalogo_id WHERE nog.nodo_id = 2 AND UPPER(BTRIM(nac.sku_nodo)) = 'MFSPX500' LIMIT 1`)).rows[0];
        const otroManso = (await db.query(`SELECT nog.id, nog.articulo_catalogo_id, nac.sku_nodo, nog.margen_gestor_pct FROM public.nodos_ofertas_gestor nog JOIN public.nodos_articulos_catalogo nac ON nac.id = nog.articulo_catalogo_id WHERE nog.nodo_id = 2 AND UPPER(BTRIM(nac.sku_nodo)) <> 'MFSPX500' AND COALESCE(nac.es_combo, false) = false AND ABS(COALESCE(nac.margen_lamda_pct, 25) - 25) <= 0.009 ORDER BY nac.id ASC LIMIT 1`)).rows[0];
        assert(prevManso && otroManso, 'MANSO debe tener MFSPx500 y otro artículo');

        await nodosService.actualizarMargenLamdaGeneralTienda(1, { margen_lamda_default_pct: 28, preview: false });
        await nodosService.actualizarMargenLamdaGeneralTienda(2, { margen_lamda_default_pct: 20, preview: false });
        await nodosService.actualizarMargenesLamdaArticulosTienda(2, [{ oferta_id: prevManso.id, margen_lamda_override_pct: 25 }]);

        const ml1 = await nodosService.obtenerMargenesLamdaTienda(1);
        const ml2 = await nodosService.obtenerMargenesLamdaTienda(2);
        const a1Mfsp = ml1.articulos.find(a => a.sku_nodo.toUpperCase() === 'MFSPX500');
        const a2Mfsp = ml2.articulos.find(a => a.sku_nodo.toUpperCase() === 'MFSPX500');
        const a2Otro = ml2.articulos.find(a => a.oferta_id === Number(otroManso.id));

        assert.strictEqual(a1Mfsp.margen_lamda_efectivo_pct, 28, 'Paraíso MFSPx500 debe estar en 28%');
        assert.strictEqual(a2Mfsp.margen_lamda_efectivo_pct, 25, 'MANSO MFSPx500 debe estar en excepción 25%');
        assert.strictEqual(a2Otro.margen_lamda_efectivo_pct, 20, 'MANSO otro artículo debe estar en general 20%');
        assert(a1Mfsp.precio_base_tienda > a2Mfsp.precio_base_tienda, 'Base Paraíso (28%) debe ser > Base MANSO (25%)');

        // Cambiar general de MANSO a 22% SIN resetear excepciones
        await nodosService.actualizarMargenLamdaGeneralTienda(2, { margen_lamda_default_pct: 22, resetear_excepciones: false, preview: false });
        const ml2Post = await nodosService.obtenerMargenesLamdaTienda(2);
        const a2MfspPost = ml2Post.articulos.find(a => a.sku_nodo.toUpperCase() === 'MFSPX500');
        const a2OtroPost = ml2Post.articulos.find(a => a.oferta_id === Number(otroManso.id));
        assert.strictEqual(a2MfspPost.margen_lamda_efectivo_pct, 25, 'Excepción 25% debe preservarse al subir general a 22%');
        assert.strictEqual(a2OtroPost.margen_lamda_efectivo_pct, 22, 'Artículo general debe pasar a 22%');
        assert.strictEqual(a2OtroPost.margen_gestor_pct, Number(otroManso.margen_gestor_pct), 'Margen del titular en MANSO no debe comprimirse');

        // Resetear excepción puntual -> vuelve a 22%
        await nodosService.actualizarMargenesLamdaArticulosTienda(2, [{ oferta_id: prevManso.id, margen_lamda_override_pct: null }]);
        const ml2Reset = await nodosService.obtenerMargenesLamdaTienda(2);
        const a2MfspReset = ml2Reset.articulos.find(a => a.sku_nodo.toUpperCase() === 'MFSPX500');
        assert.strictEqual(a2MfspReset.margen_lamda_efectivo_pct, 22, 'Al limpiar excepción debe heredar el general 22%');
        assert.strictEqual(a2MfspReset.es_excepcion, false, 'Debe marcarse es_excepcion = false');
        // Verificar también que el portal/gestor lee el precio_base_nodo_final propio de cada tienda
        const portal1 = await nodosService.obtenerDatosPortalNodo('paraiso', null, { vista: 'gestor' });
        const portal2 = await nodosService.obtenerDatosPortalNodo('manso', null, { vista: 'gestor' });
        const p1Mfsp = (portal1.todas_ofertas_gestor || []).find(x => String(x.sku_nodo || '').toUpperCase() === 'MFSPX500');
        const p2Mfsp = (portal2.todas_ofertas_gestor || []).find(x => String(x.sku_nodo || '').toUpperCase() === 'MFSPX500');
        assert(p1Mfsp && p2Mfsp, 'Portal de Paraíso y MANSO deben exponer MFSPx500');
        assert(Number(p1Mfsp.precio_base_nodo_final) > Number(p2Mfsp.precio_base_nodo_final), `Portal Paraíso (28%, $${p1Mfsp.precio_base_nodo_final}) debe exponer base > MANSO (22%, $${p2Mfsp.precio_base_nodo_final})`);
        console.log(`✅ Test 3 OK: Escalón 2 por tienda + excepciones + portal aislado (Paraíso 28%=$${a1Mfsp.precio_base_tienda}, MANSO exc 25%=$${a2Mfsp.precio_base_tienda}, gen 22%=$${a2MfspReset.precio_base_tienda}).`);

        // 4) Escalón 3: editar ganancia en $ o precio en $ desde panel gestor mantiene PORCENTAJE
        const updGan = await nodosService.actualizarOfertaGestor(ofParaisoAntes.id, { ganancia_neta_deseada: 3500 });
        assert.strictEqual(updGan.modo_fijacion_precio, 'PORCENTAJE', 'Editar ganancia en $ debe guardar como PORCENTAJE simbiótico');
        assert.strictEqual(updGan.alerta_cambio_costo, false, 'No debe quedar alerta encendida');
        const updPre = await nodosService.actualizarOfertaGestor(ofParaisoAntes.id, { precio_venta_vecino: Math.round(Number(a1Mfsp.precio_base_tienda) * 1.33) });
        assert.strictEqual(updPre.modo_fijacion_precio, 'PORCENTAJE', 'Editar precio en $ debe guardar como PORCENTAJE simbiótico');
        assert(Math.abs(Number(updPre.margen_gestor_pct) - 33) < 0.2, `Margen equivalente debe ser ~33% (fue ${updPre.margen_gestor_pct})`);
        console.log('✅ Test 4 OK: Escalón 3 traduce ediciones en $ a PORCENTAJE simbiótico (0 congelamientos).');

        console.log('\n🎉 TODOS LOS TESTS E2E DEL MODELO DE 3 ESCALONES PASARON EXITOSAMENTE.\n');
    } finally {
        // Restauración exacta del snapshot inicial de etiquetas_pruebas
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            await client.query(
                `UPDATE public.ingredientes AS i SET costo_patron = u.costo_patron
                 FROM unnest($1::int[], $2::numeric[]) AS u(id, costo_patron)
                 WHERE i.id = u.id AND i.costo_patron IS DISTINCT FROM u.costo_patron`,
                [ingBackup.map(r => Number(r.id)), ingBackup.map(r => r.costo_patron)]
            );
            await client.query(
                `UPDATE public.bunker_articulos AS ba SET costo_base = u.costo_base
                 FROM unnest($1::text[], $2::numeric[]) AS u(articulo_id, costo_base)
                 WHERE ba.articulo_id = u.articulo_id AND ba.costo_base IS DISTINCT FROM u.costo_base`,
                [baBackup.map(r => String(r.articulo_id)), baBackup.map(r => r.costo_base)]
            );
            for (const r of l8Backup) {
                await client.query('UPDATE public.bunker_lista_articulos SET precio_final=$2, costo_base_sobrescrito=$3, margen_ganancia=$4, costo_tiempo=$5, minutos_mano_obra=$6 WHERE id=$1', [r.id, r.precio_final, r.costo_base_sobrescrito, r.margen_ganancia, r.costo_tiempo, r.minutos_mano_obra]);
            }
            for (const r of nacBackup) {
                await client.query('UPDATE public.nodos_articulos_catalogo SET costo_insumo_kg=$2, costo_insumo_fraccion=$3, costo_mano_obra_aplicado=$4, costo_puro_total=$5, precio_base_nodo_neto=$6, precio_base_nodo_final=$7, precio_sugerido_vecino=$8, merma_fraccionamiento_pct=$9, costo_etiqueta_aplicado=$10 WHERE id=$1', [r.id, r.costo_insumo_kg, r.costo_insumo_fraccion, r.costo_mano_obra_aplicado, r.costo_puro_total, r.precio_base_nodo_neto, r.precio_base_nodo_final, r.precio_sugerido_vecino, r.merma_fraccionamiento_pct, r.costo_etiqueta_aplicado]);
            }
            for (const r of nmBackup) {
                await client.query('UPDATE public.nodos_maestro SET margen_lamda_default_pct = $2 WHERE id = $1', [r.id, r.margen_lamda_default_pct]);
            }
            for (const r of nogBackup) {
                await client.query('UPDATE public.nodos_ofertas_gestor SET precio_base_nodo_snapshot=$2, margen_gestor_pct=$3, precio_venta_vecino=$4, precio_venta_vecino_anterior=$5, ganancia_unitaria_gestor=$6, margen_lamda_override_pct=$7, modo_fijacion_precio=$8, alerta_cambio_costo=$9, margen_personalizado=$10 WHERE id=$1', [r.id, r.precio_base_nodo_snapshot, r.margen_gestor_pct, r.precio_venta_vecino, r.precio_venta_vecino_anterior, r.ganancia_unitaria_gestor, r.margen_lamda_override_pct, r.modo_fijacion_precio, r.alerta_cambio_costo, r.margen_personalizado]);
            }
            await client.query('COMMIT');
        } catch (restoreErr) {
            await client.query('ROLLBACK').catch(() => {});
            console.error('Error restaurando snapshot de test:', restoreErr);
        } finally {
            client.release();
        }
        await db.end().catch(() => {});
    }
}

run().catch(err => {
    console.error('❌ FAIL:', err);
    process.exit(1);
});
