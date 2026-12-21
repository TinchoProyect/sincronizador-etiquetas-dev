'use strict';

/**
 * ============================================================================
 * SUITE E2E — ETAPA 1: GOBERNANZA HUMANA, RADAR INFALIBLE Y CONTROL POR NODO
 * ============================================================================
 * Corre sobre `etiquetas_pruebas` y restaura exactamente el snapshot inicial al finalizar.
 * Verifica los 8 invariantes de Etapa 1:
 *   1. Cura del Radar Ciego (5 SKUs activos de Mix Premium detectados aunque costo_base esté al día).
 *   2. Alerta de Eslabón 0 sin falsos positivos (#51 presente; insumos puros / secundarios / inactivos ausentes).
 *   3. Silencio comercial (Mix Almafrut MFSAFx5 y Mix BK MFSBKx5 fuera de desfases activos).
 *   4. Anti-serrucho multi-calibre (AP15+X10 no pisa #21 ni Mix Premium salvo adopción explícita).
 *   5. Envases de pack en bunker_lista_insumos (#177 alcanza MFSP10X300).
 *   6. Gobernanza sin automatismos (dispararCascadaNodosPostCommitAsync no muta precios solo).
 *   7. Puerta de Nodos apagada + visibilidad del acumulado en Radar.
 *   8. Control individual por Nodo (abrir solo [1, 2] mantiene intactos [3..7] y el Radar lo refleja).
 */

require('dotenv').config();
process.env.DB_NAME = 'etiquetas_pruebas';

const assert = require('assert');
const db = require('../src/produccion/config/database');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');
const { dispararCascadaNodosPostCommitAsync } = require('../src/produccion/services/nodosCostosCanonicoService');

async function run() {
    console.log('\n=== TEST E2E ETAPA 1: GOBERNANZA Y RADAR INFALIBLE (etiquetas_pruebas) ===');

    // Respaldo completo para restauración exacta en finally
    const ingBackup = (await db.query('SELECT id, costo_patron FROM public.ingredientes ORDER BY id ASC')).rows;
    const baBackup = (await db.query('SELECT articulo_id, costo_base, updated_at FROM public.bunker_articulos ORDER BY articulo_id ASC')).rows;
    const blaBackup = (await db.query(`
        SELECT id, costo_base_sobrescrito, precio_final, margen_ganancia, costo_tiempo,
               mano_obra_activa, tarifa_colaborador_id, minutos_mano_obra, updated_at,
               en_suspenso, motivo_suspenso, suspenso_desde
        FROM public.bunker_lista_articulos
        ORDER BY id ASC
    `)).rows;
    const nacBackup = (await db.query(`
        SELECT id, costo_insumo_kg, costo_insumo_fraccion, merma_fraccionamiento_pct,
               costo_envase_aplicado, costo_etiqueta_aplicado, tarifa_colaborador_id,
               valor_hora_aplicado, segundos_fraccionamiento, costo_mano_obra_aplicado,
               costo_puro_total, precio_base_nodo_neto, precio_base_nodo_final,
               precio_sugerido_vecino, updated_at
        FROM public.nodos_articulos_catalogo
        ORDER BY id ASC
    `)).rows;
    const nogBackup = (await db.query(`
        SELECT id, precio_base_nodo_snapshot, margen_gestor_pct, precio_venta_vecino,
               precio_venta_vecino_anterior, ganancia_unitaria_gestor,
               modo_fijacion_precio, alerta_cambio_costo, updated_at
        FROM public.nodos_ofertas_gestor
        ORDER BY id ASC
    `)).rows;
    const histMaxId = Number((await db.query('SELECT COALESCE(MAX(id), 0) AS m FROM public.bunker_historial_cambios_precios')).rows[0].m);
    const notifMaxId = Number((await db.query('SELECT COALESCE(MAX(id), 0) AS m FROM public.bunker_notificaciones_cambios_clientes')).rows[0].m);

    try {
        // Test 1: Cura del Radar Ciego
        const radar = await costosGrafoService.obtenerRadarCostos(db, { incluirCatalogoSelectores: true });
        const skusActivos = new Set(
            (radar.divergencias?.listas_b2b || [])
                .filter(r => r.disponible === true && String(r.canal_comercial || 'MAYORISTA').toUpperCase() !== 'NODOS' && Math.abs(Number(r.diff_precio || 0)) > 1)
                .map(r => String(r.articulo_numero || '').trim().toUpperCase())
        );
        for (const sku of ['MFSP10X300', 'MFSPX1', 'MFSPX2', 'MFSPX300', 'MFSPX5']) {
            assert(skusActivos.has(sku), `Test 1 FAIL: El Radar debe detectar el desfase oculto de ${sku}`);
        }
        assert(Array.isArray(radar.selectores?.nodos) && radar.selectores.nodos.length >= 7, 'Test 1 FAIL: selectores.nodos debe incluir los nodos activos');
        console.log(`✅ Test 1 OK: Radar Ciego curado — detecta los 5 SKUs de Mix Premium (${skusActivos.size} SKUs activos totales).`);

        // Test 2: Alerta de Eslabón 0 sin falsos positivos
        const refs = radar.alertas_referencia_bulto_ingrediente || [];
        const ref51 = refs.find(r => Number(r.ingrediente_id) === 51);
        assert(ref51 && ref51.bulto_sku === 'CCP3X22.68', 'Test 2 FAIL: Debe alertar #51 Castaña de Cajú Partida vs CCP3X22.68');
        for (const idPuro of [45, 61, 167, 184, 185]) {
            assert(!refs.some(r => Number(r.ingrediente_id) === idPuro), `Test 2 FAIL: Insumo puro sin bulto #${idPuro} NO debe generar falsa alerta`);
        }
        assert(!refs.some(r => Number(r.ingrediente_id) === 117), 'Test 2 FAIL: #117 Almendra Guara (solo en mixes inactivos) debe permanecer silenciada');
        assert(!refs.some(r => r.bulto_sku === 'AP15+X10'), 'Test 2 FAIL: Calibre secundario AP15+X10 NO debe generar falsa alerta de referencia');
        console.log(`✅ Test 2 OK: Eslabón 0 preciso (${refs.length} alerta(s), #51 presente, 0 falsos positivos en insumos puros/secundarios/inactivos).`);

        // Test 3: Silencio comercial
        assert(!skusActivos.has('MFSAFX5'), 'Test 3 FAIL: MFSAFx5 no debe aparecer en desfases activos');
        assert(!skusActivos.has('MFSBKX5'), 'Test 3 FAIL: MFSBKx5 no debe aparecer en desfases activos');
        console.log('✅ Test 3 OK: Silencio comercial respetado (Mix Almafrut y Mix BK fuera del Radar activo).');

        // Test 4: Anti-serrucho multi-calibre (AP15+X10 -> secundario de #21)
        const simSec = await costosGrafoService.simularCascada(db, {
            tipo: 'ARTICULO_BUNKER',
            articulo_id: 'AP15+X10',
            nuevo_costo_base: 290000
        }, { incluir_canal_nodos: false });
        assert(
            !(simSec.cambios?.ingredientes || []).some(i => Number(i.ingrediente_id) === 21),
            'Test 4 FAIL: AP15+X10 (calibre secundario) NO debe modificar ingrediente #21 por defecto'
        );
        const omit21 = (simSec.calibres_secundarios_omitidos || []).find(c => Number(c.ingrediente_id) === 21);
        assert(omit21 && omit21.bulto_primario_sku === 'AP13-15X10', 'Test 4 FAIL: Debe reportar #21 en calibres_secundarios_omitidos con referencia AP13-15X10');

        const simAdopt = await costosGrafoService.simularCascada(db, {
            tipo: 'ARTICULO_BUNKER',
            articulo_id: 'AP15+X10',
            nuevo_costo_base: 290000,
            adoptar_calibre_secundario: true
        }, { incluir_canal_nodos: false });
        assert(
            (simAdopt.cambios?.ingredientes || []).some(i => Number(i.ingrediente_id) === 21),
            'Test 4 FAIL: Con adoptar_calibre_secundario=true SÍ debe propagar a #21'
        );
        console.log('✅ Test 4 OK: Anti-serrucho multi-calibre verificado (AP15+X10 protegido por defecto, adoptable explícitamente).');

        // Test 5: Envases de pack en bunker_lista_insumos (#177 -> MFSP10X300)
        const simIns177 = await costosGrafoService.simularCascada(db, {
            tipo: 'INGREDIENTE',
            ingrediente_id: 177,
            nuevo_costo_patron: 200
        }, { incluir_canal_nodos: false });
        assert(
            (simIns177.cambios?.listas_b2b || []).some(r => String(r.articulo_numero || '').toUpperCase() === 'MFSP10X300'),
            'Test 5 FAIL: Cambiar insumo #177 debe incluir MFSP10X300 en listas_b2b'
        );
        console.log('✅ Test 5 OK: Envases de pack (bunker_lista_insumos) incluidos en subgrafo (#177 → MFSP10X300).');

        // Test 6: Gobernanza sin automatismos
        const avAntes = Number(ingBackup.find(i => Number(i.id) === 21).costo_patron);
        const catAntes = (await db.query(`SELECT id, precio_base_nodo_final FROM public.nodos_articulos_catalogo WHERE UPPER(BTRIM(sku_nodo)) = 'MFSPX1'`)).rows[0];
        const hookRes = dispararCascadaNodosPostCommitAsync(
            { tipo: 'INGREDIENTE', ingrediente_id: 21, nuevo_costo_patron: avAntes + 5000 },
            { origen: 'TEST_GOBERNANZA_ETAPA1' }
        );
        assert.strictEqual(hookRes.ejecutado, false, 'Test 6 FAIL: Hook NO debe ejecutarse automáticamente');
        assert.strictEqual(hookRes.diferido_al_radar, true, 'Test 6 FAIL: Hook debe quedar diferido al Radar');
        await new Promise(r => setTimeout(r, 250));
        const catDespHook = (await db.query(`SELECT precio_base_nodo_final FROM public.nodos_articulos_catalogo WHERE id = $1`, [catAntes.id])).rows[0];
        assert.strictEqual(Number(catDespHook.precio_base_nodo_final), Number(catAntes.precio_base_nodo_final), 'Test 6 FAIL: El hook automático no debe modificar catálogo de Nodos');
        console.log('✅ Test 6 OK: Gobernanza humana blindada (0 automatismos invasivos en background).');

        // Test 7: Puerta de Nodos apagada + visibilidad del acumulado en Radar
        const ofAntesMap = new Map(nogBackup.map(o => [Number(o.id), { base: Number(o.precio_base_nodo_snapshot), vecino: Number(o.precio_venta_vecino), margen: Number(o.margen_gestor_pct) }]));
        const l8AntesMap = new Map(
            (await db.query('SELECT id, precio_final FROM public.bunker_lista_articulos WHERE lista_id = 8')).rows
                .map(r => [Number(r.id), Number(r.precio_final)])
        );

        await costosGrafoService.aplicarCascada(db, {
            tipo: 'INGREDIENTE',
            ingrediente_id: 21,
            nuevo_costo_patron: avAntes + 2000
        }, {
            incluir_canal_nodos: false,
            nodos_seleccionados: [],
            omitir_b2b_sync: true,
            origen_cambio: 'TEST_ETAPA1_MAYORISTAS'
        });

        const catDesp7 = (await db.query(`SELECT precio_base_nodo_final FROM public.nodos_articulos_catalogo WHERE id = $1`, [catAntes.id])).rows[0];
        assert.strictEqual(Number(catDesp7.precio_base_nodo_final), Number(catAntes.precio_base_nodo_final), 'Test 7 FAIL: Catálogo Nodos no debe cambiar con Puerta cerrada');
        const l8Desp7 = (await db.query('SELECT id, precio_final FROM public.bunker_lista_articulos WHERE lista_id = 8')).rows;
        for (const r of l8Desp7) {
            assert.strictEqual(Number(r.precio_final), l8AntesMap.get(Number(r.id)), `Test 7 FAIL: Lista 8 fila ${r.id} no debe cambiar con Puerta cerrada`);
        }

        const radarPost7 = await costosGrafoService.obtenerRadarCostos(db);
        assert(radarPost7.puerta_nodos_estado.nodos_con_pendientes > 0, 'Test 7 FAIL: Radar debe reportar acumulado pendiente en Puerta de Nodos');
        assert(radarPost7.puerta_nodos_estado.total_ofertas_pendientes > 0, 'Test 7 FAIL: Radar debe contar ofertas pendientes en Nodos');
        console.log(`✅ Test 7 OK: Puerta cerrada respetada (0 cambios en Nodos/L8) y acumulado visible (${radarPost7.puerta_nodos_estado.nodos_con_pendientes} nodo(s), ${radarPost7.puerta_nodos_estado.total_ofertas_pendientes} oferta(s), prom. ${radarPost7.puerta_nodos_estado.variacion_pct_promedio}%).`);

        // Test 8: Control individual por Nodo (abrir solo [1, 2] y retener [3..7])
        const resParcial = await costosGrafoService.aplicarCascada(db, {
            tipo: 'FULL_GRAPH'
        }, {
            ninguna_lista_b2b: true,
            incluir_canal_nodos: true,
            nodos_seleccionados: [1, 2],
            omitir_b2b_sync: true,
            origen_cambio: 'TEST_ETAPA1_NODOS_1_2'
        });
        assert(Array.isArray(resParcial.resumen?.nodos_actualizados_ids), 'Test 8 FAIL: Falta nodos_actualizados_ids en resumen');
        assert(resParcial.resumen.nodos_actualizados_ids.every(id => id === 1 || id === 2), 'Test 8 FAIL: Solo deben actualizarse nodos 1 y 2');

        const ofDesp8 = (await db.query(`
            SELECT og.id, og.nodo_id, og.precio_base_nodo_snapshot, og.precio_venta_vecino, og.margen_gestor_pct, nac.sku_nodo
            FROM public.nodos_ofertas_gestor og
            JOIN public.nodos_articulos_catalogo nac ON nac.id = og.articulo_catalogo_id
            WHERE UPPER(BTRIM(nac.sku_nodo)) = 'MFSPX1'
            ORDER BY og.nodo_id ASC
        `)).rows;
        for (const o of ofDesp8) {
            const prev = ofAntesMap.get(Number(o.id));
            if (Number(o.nodo_id) === 1 || Number(o.nodo_id) === 2) {
                assert(Number(o.precio_base_nodo_snapshot) > prev.base, `Test 8 FAIL: Nodo ${o.nodo_id} debió actualizar base MFSPX1`);
                assert.strictEqual(Number(o.margen_gestor_pct), prev.margen, `Test 8 FAIL: Margen del gestor en nodo ${o.nodo_id} debe preservarse`);
            } else {
                assert.strictEqual(Number(o.precio_base_nodo_snapshot), prev.base, `Test 8 FAIL: Nodo retenido ${o.nodo_id} NO debe cambiar base`);
                assert.strictEqual(Number(o.precio_venta_vecino), prev.vecino, `Test 8 FAIL: Nodo retenido ${o.nodo_id} NO debe cambiar precio vecino`);
            }
        }

        const radarPost8 = await costosGrafoService.obtenerRadarCostos(db);
        const pn1 = radarPost8.puerta_nodos_estado.por_nodo.find(n => n.nodo_id === 1);
        const pn2 = radarPost8.puerta_nodos_estado.por_nodo.find(n => n.nodo_id === 2);
        const otrosPend = radarPost8.puerta_nodos_estado.por_nodo.filter(n => n.nodo_id >= 3 && n.ofertas_pendientes > 0);
        assert(pn1 && pn1.al_dia === true, 'Test 8 FAIL: Nodo 1 (Paraíso) debe figurar al día tras actualizarse');
        assert(pn2 && pn2.al_dia === true, 'Test 8 FAIL: Nodo 2 (MANSO) debe figurar al día tras actualizarse');
        assert(otrosPend.length > 0, 'Test 8 FAIL: Los nodos retenidos (3..7) deben continuar figurando con pendientes en Radar');
        console.log(`✅ Test 8 OK: Control individual por Nodo verificado (Paraíso y MANSO al día; ${otrosPend.length} nodo(s) retenidos siguen visibles en Radar).`);

        console.log('\n🎉 TODOS LOS TESTS E2E DE ETAPA 1 PASARON EXITOSAMENTE.\n');
    } finally {
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            await client.query('DELETE FROM public.bunker_notificaciones_cambios_clientes WHERE id > $1', [notifMaxId]);
            await client.query('DELETE FROM public.bunker_historial_cambios_precios WHERE id > $1', [histMaxId]);
            await client.query(
                `UPDATE public.ingredientes AS i SET costo_patron = u.costo_patron
                 FROM unnest($1::int[], $2::numeric[]) AS u(id, costo_patron)
                 WHERE i.id = u.id AND i.costo_patron IS DISTINCT FROM u.costo_patron`,
                [ingBackup.map(r => Number(r.id)), ingBackup.map(r => r.costo_patron)]
            );
            await client.query(
                `UPDATE public.bunker_articulos AS ba SET costo_base = u.costo_base, updated_at = u.updated_at
                 FROM unnest($1::text[], $2::numeric[], $3::timestamptz[]) AS u(articulo_id, costo_base, updated_at)
                 WHERE ba.articulo_id = u.articulo_id
                   AND (ba.costo_base IS DISTINCT FROM u.costo_base OR ba.updated_at IS DISTINCT FROM u.updated_at)`,
                [baBackup.map(r => String(r.articulo_id)), baBackup.map(r => r.costo_base), baBackup.map(r => r.updated_at)]
            );
            await client.query(
                `UPDATE public.bunker_lista_articulos AS bla
                 SET costo_base_sobrescrito = u.c_sob, precio_final = u.p_fin, margen_ganancia = u.mrg,
                     costo_tiempo = u.c_t, mano_obra_activa = u.mo_a, tarifa_colaborador_id = u.t_id,
                     minutos_mano_obra = u.min_mo, updated_at = u.upd,
                     en_suspenso = u.en_s, motivo_suspenso = u.mot_s, suspenso_desde = u.s_d
                 FROM unnest($1::int[], $2::numeric[], $3::numeric[], $4::numeric[], $5::numeric[], $6::boolean[], $7::int[], $8::numeric[], $9::timestamptz[], $10::boolean[], $11::text[], $12::timestamptz[])
                      AS u(id, c_sob, p_fin, mrg, c_t, mo_a, t_id, min_mo, upd, en_s, mot_s, s_d)
                 WHERE bla.id = u.id`,
                [
                    blaBackup.map(r => Number(r.id)), blaBackup.map(r => r.costo_base_sobrescrito),
                    blaBackup.map(r => r.precio_final), blaBackup.map(r => r.margen_ganancia),
                    blaBackup.map(r => r.costo_tiempo), blaBackup.map(r => r.mano_obra_activa),
                    blaBackup.map(r => r.tarifa_colaborador_id), blaBackup.map(r => r.minutos_mano_obra),
                    blaBackup.map(r => r.updated_at), blaBackup.map(r => r.en_suspenso),
                    blaBackup.map(r => r.motivo_suspenso), blaBackup.map(r => r.suspenso_desde)
                ]
            );
            await client.query(
                `UPDATE public.nodos_articulos_catalogo AS nac
                 SET costo_insumo_kg = u.c_kg, costo_insumo_fraccion = u.c_fr, merma_fraccionamiento_pct = u.merma,
                     costo_envase_aplicado = u.c_env, costo_etiqueta_aplicado = u.c_etq, tarifa_colaborador_id = u.t_id,
                     valor_hora_aplicado = u.vh, segundos_fraccionamiento = u.segs, costo_mano_obra_aplicado = u.c_mo,
                     costo_puro_total = u.c_puro, precio_base_nodo_neto = u.p_neto, precio_base_nodo_final = u.p_fin,
                     precio_sugerido_vecino = u.p_sug, updated_at = u.upd
                 FROM unnest($1::int[], $2::numeric[], $3::numeric[], $4::numeric[], $5::numeric[], $6::numeric[], $7::int[], $8::numeric[], $9::numeric[], $10::numeric[], $11::numeric[], $12::numeric[], $13::numeric[], $14::numeric[], $15::timestamp[])
                      AS u(id, c_kg, c_fr, merma, c_env, c_etq, t_id, vh, segs, c_mo, c_puro, p_neto, p_fin, p_sug, upd)
                 WHERE nac.id = u.id`,
                [
                    nacBackup.map(r => Number(r.id)), nacBackup.map(r => r.costo_insumo_kg),
                    nacBackup.map(r => r.costo_insumo_fraccion), nacBackup.map(r => r.merma_fraccionamiento_pct),
                    nacBackup.map(r => r.costo_envase_aplicado), nacBackup.map(r => r.costo_etiqueta_aplicado),
                    nacBackup.map(r => r.tarifa_colaborador_id), nacBackup.map(r => r.valor_hora_aplicado),
                    nacBackup.map(r => r.segundos_fraccionamiento), nacBackup.map(r => r.costo_mano_obra_aplicado),
                    nacBackup.map(r => r.costo_puro_total), nacBackup.map(r => r.precio_base_nodo_neto),
                    nacBackup.map(r => r.precio_base_nodo_final), nacBackup.map(r => r.precio_sugerido_vecino),
                    nacBackup.map(r => r.updated_at)
                ]
            );
            await client.query(
                `UPDATE public.nodos_ofertas_gestor AS og
                 SET precio_base_nodo_snapshot = u.p_snap, margen_gestor_pct = u.mrg, precio_venta_vecino = u.p_vec,
                     precio_venta_vecino_anterior = u.p_ant, ganancia_unitaria_gestor = u.gan,
                     modo_fijacion_precio = u.modo, alerta_cambio_costo = u.alerta, updated_at = u.upd
                 FROM unnest($1::int[], $2::numeric[], $3::numeric[], $4::numeric[], $5::numeric[], $6::numeric[], $7::text[], $8::boolean[], $9::timestamp[])
                      AS u(id, p_snap, mrg, p_vec, p_ant, gan, modo, alerta, upd)
                 WHERE og.id = u.id`,
                [
                    nogBackup.map(r => Number(r.id)), nogBackup.map(r => r.precio_base_nodo_snapshot),
                    nogBackup.map(r => r.margen_gestor_pct), nogBackup.map(r => r.precio_venta_vecino),
                    nogBackup.map(r => r.precio_venta_vecino_anterior), nogBackup.map(r => r.ganancia_unitaria_gestor),
                    nogBackup.map(r => r.modo_fijacion_precio), nogBackup.map(r => r.alerta_cambio_costo),
                    nogBackup.map(r => r.updated_at)
                ]
            );
            await client.query('COMMIT');
            console.log('🔄 Snapshot original de etiquetas_pruebas restaurado al 100%.');
        } catch (restoreErr) {
            await client.query('ROLLBACK').catch(() => {});
            console.error('❌ Error restaurando snapshot:', restoreErr);
            process.exitCode = 1;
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
