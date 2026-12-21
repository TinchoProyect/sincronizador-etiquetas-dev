'use strict';

const assert = require('assert');
const db = require('../src/produccion/config/database');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');

async function main() {
    const dbCheck = await db.query('SELECT current_database() AS db');
    const dbName = dbCheck.rows[0]?.db;
    if (dbName !== 'etiquetas_pruebas') {
        throw new Error(`ABORTADO: este test solo corre en etiquetas_pruebas (actual: ${dbName})`);
    }
    console.log(`🧪 [TEST CRITERIOS] DB verificada: ${dbName}`);

    // Garantizar DDL idempotente antes del backup
    await costosGrafoService.asegurarEsquemaCriteriosCostoIngredientes(db);
    await costosGrafoService.asegurarEsquemaCriteriosCostoIngredientes(db);
    console.log('✅ Test 1a: DDL idempotente OK (2 ejecuciones sin errores)');

    // Snapshot de backup completo para restaurar en finally
    const snapAntes = await costosGrafoService.cargarSnapshotGrafo(db);
    const sub21 = costosGrafoService.resolverSubgrafoImpactado(snapAntes, { tipo: 'INGREDIENTE', ingrediente_id: 21 });
    const ingIdsBackup = Array.from(new Set([21, ...sub21.ingImpactados]));
    const skusBackup = Array.from(new Set(['AP13-15X10', 'AP15+X10', ...sub21.artImpactados]));

    const backupIng = (await db.query(
        `SELECT id, costo_patron, articulo_vinculado_numero,
                costo_fuente_tipo, costo_fuente_detalle, costo_fuente_usuario,
                costo_fuente_actualizado_en, costo_fuente_revision_dias, costo_fuente_snapshot_json
         FROM public.ingredientes
         WHERE id = ANY($1::int[])`,
        [ingIdsBackup]
    )).rows;

    const backupIba = (await db.query(
        `SELECT ingrediente_id, bunker_articulo_id, es_vinculo_costo_primario
         FROM public.ingrediente_bunker_articulos
         WHERE ingrediente_id = 21`
    )).rows;

    const backupArt = (await db.query(
        `SELECT articulo_id, costo_base
         FROM public.bunker_articulos
         WHERE UPPER(BTRIM(articulo_id)) = ANY($1::text[])`,
        [skusBackup]
    )).rows;

    const backupStock = (await db.query(
        `SELECT articulo_numero, stock_consolidado
         FROM public.stock_real_consolidado
         WHERE UPPER(BTRIM(articulo_numero)) = ANY($1::text[])`,
        [['AP13-15X10', 'AP15+X10']]
    )).rows;

    const backupPrecios = (await db.query(
        `SELECT id, precio_final
         FROM public.bunker_lista_articulos
         WHERE UPPER(BTRIM(articulo_numero)) = ANY($1::text[])
         ORDER BY id ASC`,
        [skusBackup]
    )).rows;

    const checkPreciosIntactos = async (label) => {
        const cur = (await db.query(
            `SELECT id, precio_final
             FROM public.bunker_lista_articulos
             WHERE UPPER(BTRIM(articulo_numero)) = ANY($1::text[])
             ORDER BY id ASC`,
            [skusBackup]
        )).rows;
        assert.strictEqual(cur.length, backupPrecios.length, `${label}: cantidad de filas de listas cambió`);
        for (let i = 0; i < cur.length; i++) {
            assert.strictEqual(
                Number(cur[i].precio_final),
                Number(backupPrecios[i].precio_final),
                `${label}: precio_final cambió en bunker_lista_articulos.id=${cur[i].id} (${backupPrecios[i].precio_final} -> ${cur[i].precio_final})`
            );
        }
    };

    try {
        // Asegurar estado inicial limpio de #21 para la prueba (si no estuviera con 0 / 2)
        await db.query(`UPDATE public.stock_real_consolidado SET stock_consolidado = 0 WHERE UPPER(BTRIM(articulo_numero)) = 'AP13-15X10'`);
        await db.query(`UPDATE public.stock_real_consolidado SET stock_consolidado = 2 WHERE UPPER(BTRIM(articulo_numero)) = 'AP15+X10'`);

        // Test 1b: #21 detectado en criterios activos como REVISAR por STOCK_BULTO_ACTIVO_AGOTADO
        const critRes = await costosGrafoService.obtenerCriteriosActivosIngredientes(db);
        assert(critRes.ok && critRes.total >= 10, `Se esperaban >= 10 criterios activos multi-calibre, se obtuvo ${critRes.total}`);
        const crit21 = critRes.criterios.find(c => Number(c.ingrediente_id) === 21);
        assert(crit21, 'No se encontró ingrediente #21 en criterios activos');
        assert.strictEqual(crit21.estado_salud, 'REVISAR', `#21 debería estar REVISAR (actual: ${crit21.estado_salud})`);
        assert(
            crit21.motivos_revision.some(m => m.codigo === 'STOCK_BULTO_ACTIVO_AGOTADO'),
            `#21 debería incluir STOCK_BULTO_ACTIVO_AGOTADO, motivos: ${JSON.stringify(crit21.motivos_revision)}`
        );
        console.log(`✅ Test 1b: ${critRes.total} criterios activos, #21 REVISAR (STOCK_BULTO_ACTIVO_AGOTADO) OK`);

        // Test 2: solo_simular: true (0 escrituras en DB, precios_comerciales_modificados === 0)
        // 2a: con AP13-15X10 (coincide con las listas actuales en etiquetas_pruebas)
        const simAlDia = await costosGrafoService.decidirCriterioCostoIngrediente(db, 21, {
            modo: 'BULTO_PRIMARIO',
            bunker_articulo_id: 'AP13-15X10',
            solo_simular: true
        });
        assert.strictEqual(simAlDia.ok, true);
        assert.strictEqual(simAlDia.solo_simular, true);
        assert.strictEqual(simAlDia.precios_comerciales_modificados, 0);
        assert(simAlDia.skus_que_quedan_al_dia >= 5, `Se esperaban >= 5 SKUs al día con AP13-15X10, se obtuvo ${simAlDia.skus_que_quedan_al_dia}`);
        assert.strictEqual(simAlDia.skus_mayoristas_con_pendiente, 0, `Se esperaban 0 pendientes mayoristas con AP13-15X10, se obtuvo ${simAlDia.skus_mayoristas_con_pendiente}`);

        // 2b: con AP15+X10 ($26.082/kg)
        const simRes = await costosGrafoService.decidirCriterioCostoIngrediente(db, 21, {
            modo: 'BULTO_PRIMARIO',
            bunker_articulo_id: 'AP15+X10',
            solo_simular: true
        });
        assert.strictEqual(simRes.ok, true);
        assert.strictEqual(simRes.solo_simular, true);
        assert.strictEqual(simRes.precios_comerciales_modificados, 0);
        assert.strictEqual(Number(simRes.costo_patron_nuevo), 26082);
        assert(simRes.skus_mayoristas_con_pendiente >= 5, `Se esperaban >= 5 pendientes mayoristas con AP15+X10, se obtuvo ${simRes.skus_mayoristas_con_pendiente}`);
        assert(Number.isFinite(Number(simRes.nodos_ofertas_pendientes)) && Number(simRes.nodos_ofertas_pendientes) >= 0, 'nodos_ofertas_pendientes debe ser un número válido >= 0');
        const ing21PostSim = (await db.query(`SELECT costo_patron, costo_fuente_actualizado_en FROM public.ingredientes WHERE id = 21`)).rows[0];
        assert.strictEqual(Number(ing21PostSim.costo_patron), Number(backupIng.find(x => x.id === 21).costo_patron), 'solo_simular modificó costo_patron!');
        assert.strictEqual(ing21PostSim.costo_fuente_actualizado_en, backupIng.find(x => x.id === 21).costo_fuente_actualizado_en, 'solo_simular modificó costo_fuente_actualizado_en!');
        await checkPreciosIntactos('Test 2 (solo_simular)');
        console.log(`✅ Test 2: solo_simular OK (AP13-15X10 al_dia=${simAlDia.skus_que_quedan_al_dia}/pend=0; AP15+X10 pend_may=${simRes.skus_mayoristas_con_pendiente}/pend_nodos=${simRes.nodos_ofertas_pendientes})`);

        // Test 3: Aplicar BULTO_PRIMARIO -> AP15+X10 en #21
        const aplRes = await costosGrafoService.decidirCriterioCostoIngrediente(db, 21, {
            modo: 'BULTO_PRIMARIO',
            bunker_articulo_id: 'AP15+X10',
            detalle: 'Defendemos stock real de 15+ en galpón',
            usuario: 'TEST_E2E'
        });
        assert.strictEqual(aplRes.ok, true);
        assert.strictEqual(aplRes.aplicado, true);
        assert.strictEqual(aplRes.precios_comerciales_modificados, 0);

        const ibaPost = (await db.query(
            `SELECT bunker_articulo_id, es_vinculo_costo_primario FROM public.ingrediente_bunker_articulos WHERE ingrediente_id = 21 ORDER BY bunker_articulo_id`
        )).rows;
        const prims = ibaPost.filter(r => r.es_vinculo_costo_primario);
        assert.strictEqual(prims.length, 1, `Se esperaba 1 solo vínculo primario en #21, hay ${prims.length}`);
        assert.strictEqual(String(prims[0].bunker_articulo_id).toUpperCase(), 'AP15+X10');

        const ing21PostApl = (await db.query(`SELECT costo_patron, costo_fuente_tipo FROM public.ingredientes WHERE id = 21`)).rows[0];
        assert.strictEqual(Number(ing21PostApl.costo_patron), 26082);
        assert.strictEqual(ing21PostApl.costo_fuente_tipo, 'BULTO_PRIMARIO');

        await checkPreciosIntactos('Test 3 (aplicar BULTO_PRIMARIO)');

        const radarPost3 = await costosGrafoService.obtenerRadarCostos(db);
        const crit21Post3 = radarPost3.criterios_activos.find(c => Number(c.ingrediente_id) === 21);
        assert(crit21Post3, '#21 debe seguir en criterios_activos');
        assert.strictEqual(crit21Post3.estado_salud, 'VIGENTE', `#21 debería estar VIGENTE tras elegir AP15+X10 (motivos: ${JSON.stringify(crit21Post3.motivos_revision)})`);
        console.log(`✅ Test 3: BULTO_PRIMARIO -> AP15+X10 aplicado, #21 VIGENTE, 0 precios comerciales modificados (tec_ing=${aplRes.tecnicos_ingredientes_actualizados}, tec_art=${aplRes.tecnicos_articulos_actualizados})`);

        // Test 4a: Despertadores STOCK_BULTO_ACTIVO_AGOTADO + INGRESO_STOCK_HERMANO
        await db.query(`UPDATE public.stock_real_consolidado SET stock_consolidado = 0 WHERE UPPER(BTRIM(articulo_numero)) = 'AP15+X10'`);
        await db.query(`UPDATE public.stock_real_consolidado SET stock_consolidado = 3 WHERE UPPER(BTRIM(articulo_numero)) = 'AP13-15X10'`);
        const crit4a = (await costosGrafoService.obtenerCriteriosActivosIngredientes(db)).criterios.find(c => Number(c.ingrediente_id) === 21);
        assert.strictEqual(crit4a.estado_salud, 'REVISAR', 'Test 4a: #21 debe despertar en REVISAR');
        assert(crit4a.motivos_revision.some(m => m.codigo === 'STOCK_BULTO_ACTIVO_AGOTADO'), 'Test 4a: falta STOCK_BULTO_ACTIVO_AGOTADO');
        assert(crit4a.motivos_revision.some(m => m.codigo === 'INGRESO_STOCK_HERMANO'), 'Test 4a: falta INGRESO_STOCK_HERMANO');
        console.log('✅ Test 4a: Despertadores STOCK_BULTO_ACTIVO_AGOTADO + INGRESO_STOCK_HERMANO OK');

        // Test 4b: MANUAL_DIRECCION suprime alertas_referencia_bulto_ingrediente mientras está VIGENTE
        await costosGrafoService.decidirCriterioCostoIngrediente(db, 21, {
            modo: 'MANUAL_DIRECCION',
            costo_kilo: 25500,
            detalle: 'Precio objetivo dirección',
            revision_dias: 30,
            usuario: 'TEST_E2E'
        });
        const radar4b = await costosGrafoService.obtenerRadarCostos(db);
        const crit4b = radar4b.criterios_activos.find(c => Number(c.ingrediente_id) === 21);
        assert.strictEqual(crit4b.estado_salud, 'VIGENTE', `Test 4b: MANUAL_DIRECCION debería estar VIGENTE (${JSON.stringify(crit4b.motivos_revision)})`);
        const refAlert4b = (radar4b.alertas_referencia_bulto_ingrediente || []).find(r => Number(r.ingrediente_id) === 21);
        assert(!refAlert4b, 'Test 4b: MANUAL_DIRECCION vigente debe suprimir alerta redundante de bulto primario');
        await checkPreciosIntactos('Test 4b (MANUAL_DIRECCION)');
        console.log('✅ Test 4b: MANUAL_DIRECCION vigente suprime alerta redundante de bulto OK');

        // Test 4c: Despertador CAMBIO_COSTO_ENTRADA
        await db.query(`UPDATE public.bunker_articulos SET costo_base = costo_base + 10000 WHERE UPPER(BTRIM(articulo_id)) = 'AP15+X10'`);
        const crit4c = (await costosGrafoService.obtenerCriteriosActivosIngredientes(db)).criterios.find(c => Number(c.ingrediente_id) === 21);
        assert.strictEqual(crit4c.estado_salud, 'REVISAR', 'Test 4c: debe despertar por cambio de costo de entrada');
        assert(crit4c.motivos_revision.some(m => m.codigo === 'CAMBIO_COSTO_ENTRADA'), `Test 4c: falta CAMBIO_COSTO_ENTRADA (${JSON.stringify(crit4c.motivos_revision)})`);
        console.log('✅ Test 4c: Despertador CAMBIO_COSTO_ENTRADA OK');

        // Test 4d: Despertador PLAZO_REVISION_VENCIDO (31 días)
        await db.query(`UPDATE public.ingredientes SET costo_fuente_actualizado_en = NOW() - INTERVAL '31 days' WHERE id = 21`);
        const crit4d = (await costosGrafoService.obtenerCriteriosActivosIngredientes(db)).criterios.find(c => Number(c.ingrediente_id) === 21);
        assert(crit4d.motivos_revision.some(m => m.codigo === 'PLAZO_REVISION_VENCIDO'), `Test 4d: falta PLAZO_REVISION_VENCIDO (${JSON.stringify(crit4d.motivos_revision)})`);
        console.log('✅ Test 4d: Despertador PLAZO_REVISION_VENCIDO OK');

        // Test 4e: RENOVAR_VIGENCIA vuelve a VIGENTE
        await costosGrafoService.decidirCriterioCostoIngrediente(db, 21, { modo: 'RENOVAR_VIGENCIA', usuario: 'TEST_E2E' });
        const crit4e = (await costosGrafoService.obtenerCriteriosActivosIngredientes(db)).criterios.find(c => Number(c.ingrediente_id) === 21);
        assert.strictEqual(crit4e.estado_salud, 'VIGENTE', `Test 4e: tras RENOVAR_VIGENCIA debe estar VIGENTE (${JSON.stringify(crit4e.motivos_revision)})`);
        console.log('✅ Test 4e: RENOVAR_VIGENCIA OK');

        // Test 4f: VOLVER_AUTOMATICO limpia campos de decisión
        await costosGrafoService.decidirCriterioCostoIngrediente(db, 21, { modo: 'VOLVER_AUTOMATICO', usuario: 'TEST_E2E' });
        const ing4f = (await db.query(`SELECT costo_fuente_tipo, costo_fuente_actualizado_en, costo_fuente_revision_dias, costo_fuente_snapshot_json FROM public.ingredientes WHERE id = 21`)).rows[0];
        assert.strictEqual(ing4f.costo_fuente_tipo, 'BULTO_PRIMARIO');
        assert.strictEqual(ing4f.costo_fuente_actualizado_en, null);
        assert.strictEqual(ing4f.costo_fuente_revision_dias, null);
        assert.strictEqual(ing4f.costo_fuente_snapshot_json, null);
        console.log('✅ Test 4f: VOLVER_AUTOMATICO OK');

        // Test 5: obtenerContextoCriterioIngrediente(21)
        const ctx21 = await costosGrafoService.obtenerContextoCriterioIngrediente(db, 21);
        assert.strictEqual(ctx21.ok, true);
        assert.strictEqual(ctx21.ingrediente.id, 21);
        assert(Array.isArray(ctx21.bultos) && ctx21.bultos.length === 2, 'ctx21 debería traer 2 bultos');
        assert('ultimo_lote' in ctx21 && 'ultima_conciliacion' in ctx21);
        assert(ctx21.sku_principal_reposicion, 'ctx21 debe incluir sku_principal_reposicion');
        console.log(`✅ Test 5: obtenerContextoCriterioIngrediente(21) OK (bultos=${ctx21.bultos.length}, mixes=${ctx21.mixes_afectados.length}, sku_repo=${ctx21.sku_principal_reposicion})`);

        console.log('\n🎉 TODOS LOS TESTS E2E DE CRITERIOS DE COSTO PASARON 100%');
    } finally {
        // Restauración total del estado de datos en etiquetas_pruebas (mantiene DDL columns)
        for (const r of backupIng) {
            await db.query(
                `UPDATE public.ingredientes
                 SET costo_patron = $2,
                     articulo_vinculado_numero = $3,
                     costo_fuente_tipo = $4,
                     costo_fuente_detalle = $5,
                     costo_fuente_usuario = $6,
                     costo_fuente_actualizado_en = $7,
                     costo_fuente_revision_dias = $8,
                     costo_fuente_snapshot_json = $9
                 WHERE id = $1`,
                [
                    r.id,
                    r.costo_patron,
                    r.articulo_vinculado_numero,
                    r.costo_fuente_tipo,
                    r.costo_fuente_detalle,
                    r.costo_fuente_usuario,
                    r.costo_fuente_actualizado_en,
                    r.costo_fuente_revision_dias,
                    r.costo_fuente_snapshot_json ? JSON.stringify(r.costo_fuente_snapshot_json) : null
                ]
            );
        }
        await db.query(`DELETE FROM public.ingrediente_bunker_articulos WHERE ingrediente_id = 21`);
        for (const r of backupIba) {
            await db.query(
                `INSERT INTO public.ingrediente_bunker_articulos (ingrediente_id, bunker_articulo_id, es_vinculo_costo_primario)
                 VALUES ($1, $2, $3)`,
                [r.ingrediente_id, r.bunker_articulo_id, r.es_vinculo_costo_primario]
            );
        }
        for (const r of backupArt) {
            await db.query(
                `UPDATE public.bunker_articulos SET costo_base = $2 WHERE articulo_id = $1`,
                [r.articulo_id, r.costo_base]
            );
        }
        for (const r of backupStock) {
            await db.query(
                `UPDATE public.stock_real_consolidado SET stock_consolidado = $2 WHERE articulo_numero = $1`,
                [r.articulo_numero, r.stock_consolidado]
            );
        }
        console.log('🔄 Estado original de etiquetas_pruebas restaurado limpiamente.');
    }
    process.exit(0);
}

main().catch(err => {
    console.error('❌ FALLO EN TEST CRITERIOS:', err);
    process.exit(1);
});
