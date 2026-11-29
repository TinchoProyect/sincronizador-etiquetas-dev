#!/usr/bin/env node
/**
 * Verificación Integral Bloqueante — Sustitución Controlada de Ingredientes y Buscadores
 * -------------------------------------------------------------------------------------
 * Corre sobre `etiquetas_pruebas` asegurando 0 cambios comerciales reales al finalizar:
 *   - Crea/verifica tabla de auditoría `public.ingredientes_sustituciones_log` (fast-path = 0 DDL).
 *   - Todas las mutaciones de prueba corren dentro de `BEGIN ... ROLLBACK` + `SAVEPOINT`s.
 */
'use strict';

require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const {
    construirTextoBusquedaIngrediente,
    cumpleBusquedaIngredienteLamda
} = require('../src/shared/busquedaArticuloHelper');
const {
    asegurarLogSustitucionesIngredientes
} = require('../src/produccion/migrations/asegurarLogSustitucionesIngredientes');
const sustSvc = require('../src/produccion/services/sustitucionRecetaIngredienteService');

const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    database: 'etiquetas_pruebas',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'taKionga'
});

async function main() {
    console.log('🧪 Iniciando verificación integral de Sustitución de Ingredientes sobre etiquetas_pruebas...');

    // -------------------------------------------------------------------------
    // 1. Buscador LamdaBusqueda extendido a Ingredientes y Mixes (pasa ru 2 / fonética)
    // -------------------------------------------------------------------------
    const ingRes = await pool.query(`
        SELECT i.id, i.codigo, i.nombre, i.descripcion, i.rol_ingrediente, i.unidad_medida,
               i.articulo_vinculado_numero, c.nombre AS categoria_nombre
        FROM public.ingredientes i
        LEFT JOIN public.categorias_ingredientes c ON c.id = i.categoria_id
        ORDER BY i.id ASC
    `);
    const ings = ingRes.rows;
    const ingById = new Map(ings.map(i => [Number(i.id), i]));

    const hitsPasaRu2 = ings.filter(i => cumpleBusquedaIngredienteLamda(i, 'pasa ru 2')).map(i => Number(i.id));
    assert(hitsPasaRu2.includes(59), `'pasa ru 2' debe encontrar #59 Pasa Rubia 2 (obtuvo: ${hitsPasaRu2.join(', ')})`);
    for (const noMatchId of [35, 51, 30, 149]) {
        assert(!hitsPasaRu2.includes(noMatchId), `'pasa ru 2' NO debe incluir #${noMatchId} (obtuvo: ${hitsPasaRu2.join(', ')})`);
    }

    const hitsPasaRubia = ings.filter(i => cumpleBusquedaIngredienteLamda(i, 'pasa rubia')).map(i => Number(i.id));
    assert(hitsPasaRubia.includes(35) && hitsPasaRubia.includes(59), `'pasa rubia' debe encontrar #35 y #59`);

    const damazco = ings.find(i => Number(i.id) === 168 || String(i.nombre || '').toLowerCase().includes('damazco'));
    if (damazco) {
        assert(cumpleBusquedaIngredienteLamda(damazco, 'damasco'), `Fonética 'damasco' debe encontrar #${damazco.id} (${damazco.nombre})`);
    }

    // Simular índice de Mixes con sus componentes (igual a pizarra-simulacion.html)
    const icRes = await pool.query(`SELECT mix_id, ingrediente_id, cantidad FROM public.ingrediente_composicion`);
    const compsPorMix = new Map();
    for (const r of icRes.rows) {
        const mId = Number(r.mix_id);
        if (!compsPorMix.has(mId)) compsPorMix.set(mId, []);
        compsPorMix.get(mId).push(r);
    }
    const mixesQueMatcheanPasaRu2 = [];
    for (const [mixId, comps] of compsPorMix.entries()) {
        const mixIng = ingById.get(mixId);
        const corpusMix = [
            mixIng?.nombre || '',
            mixIng?.codigo || '',
            String(mixId),
            ...comps.map(c => construirTextoBusquedaIngrediente(ingById.get(Number(c.ingrediente_id)) || { id: c.ingrediente_id }))
        ].join(' ');
        if (cumpleBusquedaIngredienteLamda(corpusMix, 'pasa ru 2')) {
            mixesQueMatcheanPasaRu2.push(mixId);
        }
    }
    for (const expMixId of [30, 77, 118, 125]) {
        assert(mixesQueMatcheanPasaRu2.includes(expMixId), `Buscador Mixes con componentes para 'pasa ru 2' debe incluir Mix #${expMixId}`);
    }
    console.log('✅ 1. Buscadores LamdaBusqueda (pasa ru 2 -> #59 y Mixes #30,#77,#118,#125; fonética damasco): OK');

    // -------------------------------------------------------------------------
    // 2. Bootstrap idempotente + fast-path read-only (ingredientes_sustituciones_log)
    // -------------------------------------------------------------------------
    const boot1 = await asegurarLogSustitucionesIngredientes(pool);
    assert(boot1.ok, 'Primer bootstrap de ingredientes_sustituciones_log debe devolver ok=true');
    const boot2 = await asegurarLogSustitucionesIngredientes(pool);
    assert.strictEqual(boot2.ok, true);
    assert.strictEqual(boot2.fast_path, true, 'Segunda corrida debe ir por fast_path=true');
    assert.strictEqual(boot2.ddl_emitidos, 0, 'Segunda corrida debe emitir ddl_emitidos=0');
    console.log(`✅ 2. Bootstrap fast-path read-only (boot1.ddl=${boot1.ddl_emitidos}, boot2.fast_path=${boot2.fast_path}, boot2.ddl=${boot2.ddl_emitidos}): OK`);

    // -------------------------------------------------------------------------
    // 3. obtenerDondeParticipa(#59)
    // -------------------------------------------------------------------------
    const part59 = await sustSvc.obtenerDondeParticipa(pool, 59);
    const mixIds59 = part59.mixes.map(m => m.mix_id).sort((a, b) => a - b);
    assert.deepStrictEqual(mixIds59, [30, 77, 118, 125], `Mixes esperados [30,77,118,125], obtuvo: ${JSON.stringify(mixIds59)}`);
    const recGsgn = part59.recetas_bunker.find(r => r.articulo_numero === 'GSGNFX1');
    assert(recGsgn && recGsgn.up_sync && recGsgn.up_sync.up_relacion_id === 12,
        'donde-participa(#59) debe incluir GSGNFX1 con up_sync.up_relacion_id = 12');
    console.log('✅ 3. donde-participa(#59) -> 4 Mixes (#30,#77,#118,#125) + GSGNFX1 (Sync UP #12): OK');

    // -------------------------------------------------------------------------
    // 4. previsualizarSustitucion(#59 -> #35) 100% solo lectura sobre Grafo
    // -------------------------------------------------------------------------
    const pv = await sustSvc.previsualizarSustitucion(pool, {
        origen_ingrediente_id: 59,
        destino_ingrediente_id: 35,
        selecciones: {
            mix_ids: [30, 77, 118, 125],
            receta_ingredientes_ids: [recGsgn.receta_ingrediente_id],
            sincronizar_up_custom: true
        },
        modo_colision: 'SUMAR'
    });
    assert.strictEqual(pv.ok, true);
    assert.strictEqual(pv.colisiones.length, 0, 'Caso base #59 -> #35 no debe reportar colisiones');

    const findDelta = (id) => (pv.cambios_tecnicos?.ingredientes || []).find(c => Number(c.ingrediente_id) === id);
    const d118 = findDelta(118);
    assert(d118 && Math.abs(d118.costo_actual - 6379.20) <= 0.02 && Math.abs(d118.costo_nuevo - 6554.30) <= 0.02,
        `#118 Mix Color Tropical esperado $6379.20 -> $6554.30, obtuvo: ${JSON.stringify(d118)}`);
    const d131 = findDelta(131);
    assert(d131 && Math.abs(d131.costo_nuevo - 8010.76) <= 0.02,
        `#131 Grana Sol esperado $8010.76, obtuvo: ${JSON.stringify(d131)}`);
    assert.strictEqual(pv.impacto_comercial_solo_lectura.articulos_totales_count, 27,
        `Se esperaban 27 artículos Búnker aguas abajo, obtuvo ${pv.impacto_comercial_solo_lectura.articulos_totales_count}`);
    console.log('✅ 4. previsualizar(#59 -> #35): #118 $6.379,20 -> $6.554,30, #131 $8.010,76, 27 arts Búnker, 0 colisiones: OK');

    // -------------------------------------------------------------------------
    // 5. aplicarSustitucion en transacción BEGIN ... ROLLBACK + Colisiones + Anti-ciclos
    // -------------------------------------------------------------------------
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // Snapshot previo de tablas prohibidas para comprobar 0 cambios
        const sumListasAntes = await client.query(`SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final),0)::text AS sum_p FROM public.bunker_lista_articulos`);
        const sumNodosOfAntes = await client.query(`SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_venta_vecino),0)::text AS sum_p FROM public.nodos_ofertas_gestor`);
        const cntMovsAntes = await client.query(`SELECT COUNT(*)::int AS cnt FROM public.ingredientes_movimientos`);
        const cntAjAntes = await client.query(`SELECT COUNT(*)::int AS cnt FROM public.ingredientes_ajustes`);
        const padre35Antes = (await client.query(`SELECT padre_id FROM public.ingredientes WHERE id = 35`)).rows[0].padre_id;

        // 5A. Reemplazo completo #59 -> #35 dentro de SAVEPOINT sp_apply
        await client.query('SAVEPOINT sp_apply');
        const resAp = await sustSvc.aplicarSustitucion(pool, {
            origen_ingrediente_id: 59,
            destino_ingrediente_id: 35,
            selecciones: {
                mix_ids: [30, 77, 118, 125],
                receta_ingredientes_ids: [recGsgn.receta_ingrediente_id],
                sincronizar_up_custom: true
            },
            modo_colision: 'SUMAR',
            motivo: 'Test regresión #59 -> #35'
        }, { client, operador: 'test_regresion' });

        assert.strictEqual(resAp.ok, true);
        assert.strictEqual(resAp.formulas_modificadas_count, 5);
        assert(resAp.log_id > 0, 'Debe insertar log en ingredientes_sustituciones_log');

        // Verificar cantidades exactas conservadas en ingrediente_composicion
        const icPost = await client.query(`
            SELECT mix_id, ingrediente_id, cantidad::numeric(10,2) AS cant
            FROM public.ingrediente_composicion
            WHERE mix_id IN (30, 77, 118, 125) AND ingrediente_id IN (35, 59)
            ORDER BY mix_id
        `);
        assert.strictEqual(icPost.rowCount, 4);
        assert(icPost.rows.every(r => Number(r.ingrediente_id) === 35), 'Todos los 4 mixes deben apuntar ahora a #35');
        assert.strictEqual(Number(icPost.rows.find(r => r.mix_id === 118).cant), 1.40, 'Mix #118 debe conservar exactamente 1.40 kg');

        // Verificar receta_ingredientes y JSONB UP #12 sincronizados
        const riPost = await client.query(`SELECT ingrediente_id, nombre_ingrediente, cantidad FROM public.receta_ingredientes WHERE id = $1`, [recGsgn.receta_ingrediente_id]);
        assert.strictEqual(Number(riPost.rows[0].ingrediente_id), 35);
        assert.strictEqual(riPost.rows[0].nombre_ingrediente, 'Pasa Rubia');
        const upPost = await client.query(`SELECT ingredientes_custom FROM public.articulos_produccion_externa_relacion WHERE id = 12`);
        const customArr = upPost.rows[0].ingredientes_custom || [];
        assert(customArr.some(x => Number(x.ingrediente_id) === 35 && Number(x.cantidad) === 0.125),
            'UP #12 ingredientes_custom debe quedar sincronizado con #35 (0.125)');
        assert(!customArr.some(x => Number(x.ingrediente_id) === 59), 'UP #12 no debe retener #59');

        // Verificar costo_patron recalculado de Mix #118 y padre_id de #35 intacto
        const c118Post = Number((await client.query(`SELECT costo_patron FROM public.ingredientes WHERE id = 118`)).rows[0].costo_patron);
        assert(Math.abs(c118Post - 6554.30) <= 0.02, `costo_patron BD #118 esperado 6554.30, obtuvo ${c118Post}`);
        const padre35Post = (await client.query(`SELECT padre_id FROM public.ingredientes WHERE id = 35`)).rows[0].padre_id;
        assert.strictEqual(padre35Post, padre35Antes, 'ingredientes.padre_id de #35 no debe modificarse');

        // Verificar log y CERO mutación en precios de venta o historial de stock
        const logRow = (await client.query(`SELECT * FROM public.ingredientes_sustituciones_log WHERE id = $1`, [resAp.log_id])).rows[0];
        assert(logRow && logRow.origen_ingrediente_id === 59 && logRow.destino_ingrediente_id === 35);

        const sumListasDesp = await client.query(`SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final),0)::text AS sum_p FROM public.bunker_lista_articulos`);
        const sumNodosOfDesp = await client.query(`SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_venta_vecino),0)::text AS sum_p FROM public.nodos_ofertas_gestor`);
        const cntMovsDesp = await client.query(`SELECT COUNT(*)::int AS cnt FROM public.ingredientes_movimientos`);
        const cntAjDesp = await client.query(`SELECT COUNT(*)::int AS cnt FROM public.ingredientes_ajustes`);
        assert.deepStrictEqual(sumListasDesp.rows[0], sumListasAntes.rows[0], 'bunker_lista_articulos no debe cambiar');
        assert.deepStrictEqual(sumNodosOfDesp.rows[0], sumNodosOfAntes.rows[0], 'nodos_ofertas_gestor no debe cambiar');
        assert.deepStrictEqual(cntMovsDesp.rows[0], cntMovsAntes.rows[0], 'ingredientes_movimientos no debe cambiar');
        assert.deepStrictEqual(cntAjDesp.rows[0], cntAjAntes.rows[0], 'ingredientes_ajustes no debe cambiar');

        await client.query('ROLLBACK TO SAVEPOINT sp_apply');

        // 5B. Prueba Colisión UNIQUE (#35 ya en Mix #118 con 0.60 kg + #59 con 1.40 kg)
        await client.query('SAVEPOINT sp_colision');
        await client.query(`INSERT INTO public.ingrediente_composicion (mix_id, ingrediente_id, cantidad) VALUES (118, 35, 0.60)`);

        let err409 = null;
        try {
            await sustSvc.aplicarSustitucion(pool, {
                origen_ingrediente_id: 59,
                destino_ingrediente_id: 35,
                selecciones: { mix_ids: [118], receta_ingredientes_ids: [] }
            }, { client });
        } catch (e) { err409 = e; }
        assert(err409 && err409.statusCode === 409 && err409.code === 'COLISION_REQUERIDA', 'Debe exigir resolución de colisión con 409');

        // Modo SUMAR -> 0.60 + 1.40 = 2.00
        await client.query('SAVEPOINT sp_col_sumar');
        await sustSvc.aplicarSustitucion(pool, {
            origen_ingrediente_id: 59,
            destino_ingrediente_id: 35,
            selecciones: { mix_ids: [118], receta_ingredientes_ids: [] },
            modo_colision: 'SUMAR'
        }, { client });
        const sumRow = await client.query(`SELECT cantidad::numeric(10,2) AS c FROM public.ingrediente_composicion WHERE mix_id = 118 AND ingrediente_id = 35`);
        assert.strictEqual(Number(sumRow.rows[0].c), 2.00, 'Colisión SUMAR debe dar 0.60 + 1.40 = 2.00');
        await client.query('ROLLBACK TO SAVEPOINT sp_col_sumar');

        // Modo CONSERVAR_DESTINO -> queda 0.60
        await client.query('SAVEPOINT sp_col_keep');
        await sustSvc.aplicarSustitucion(pool, {
            origen_ingrediente_id: 59,
            destino_ingrediente_id: 35,
            selecciones: { mix_ids: [118], receta_ingredientes_ids: [] },
            modo_colision: 'CONSERVAR_DESTINO'
        }, { client });
        const keepRow = await client.query(`SELECT cantidad::numeric(10,2) AS c FROM public.ingrediente_composicion WHERE mix_id = 118 AND ingrediente_id = 35`);
        assert.strictEqual(Number(keepRow.rows[0].c), 0.60, 'Colisión CONSERVAR_DESTINO debe conservar 0.60');
        await client.query('ROLLBACK TO SAVEPOINT sp_col_keep');
        await client.query('ROLLBACK TO SAVEPOINT sp_colision');

        // 5C. Prueba anti-ciclo
        let errCiclo = null;
        try {
            await sustSvc.aplicarSustitucion(pool, {
                origen_ingrediente_id: 59,
                destino_ingrediente_id: 118,
                selecciones: { mix_ids: [118], receta_ingredientes_ids: [] }
            }, { client });
        } catch (e) { errCiclo = e; }
        assert(errCiclo && errCiclo.statusCode === 400 && errCiclo.code === 'CICLO_DETECTADO', 'Debe bloquear ciclo con 400 CICLO_DETECTADO');

        console.log('✅ 5. Transacción atómica aplicarSustitucion + Sync UP JSONB + Colisiones UNIQUE (409/SUMAR/CONSERVAR_DESTINO) + Anti-ciclos + 0 cambios en precios/historial: OK');
    } finally {
        try { await client.query('ROLLBACK'); } catch (_) {}
        client.release();
    }

    // -------------------------------------------------------------------------
    // 6. Integridad de scripts HTML inline
    // -------------------------------------------------------------------------
    const rootDir = path.resolve(__dirname, '..');
    for (const relPath of [
        'src/produccion/pages/pizarra-simulacion.html',
        'src/produccion/pages/ingredientes.html',
        'src/logistica/pages/listado-bunker.html'
    ]) {
        const html = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
        const scriptMatches = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
        scriptMatches.forEach((m, idx) => {
            const body = m[1].trim();
            if (!body) return;
            try {
                new Function(body);
            } catch (err) {
                throw new Error(`Error de sintaxis en script inline #${idx + 1} de ${relPath}: ${err.message}`);
            }
        });
    }
    console.log('✅ 6. Integridad sintáctica de HTML/JS inline (Pizarra, Ingredientes, Listado Búnker): OK');
    console.log('🎉 VERIFICACIÓN DE SUSTITUCIÓN Y BUSCADORES COMPLETADA CON 0 ERRORES.');
}

main()
    .catch(err => {
        console.error('❌ FALLO EN VERIFICACIÓN:', err);
        process.exitCode = 1;
    })
    .finally(() => pool.end());
