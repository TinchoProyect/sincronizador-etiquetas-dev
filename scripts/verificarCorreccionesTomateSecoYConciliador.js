'use strict';

/**
 * Verificación Integral sobre `etiquetas_pruebas` — Caso EMB-KOW6GX ("Tomate Seco 5 x 1kg") + PUEBLO VIEJO SRL
 * ----------------------------------------------------------------------------------------------------------
 * Ejecuta pruebas reales sobre PostgreSQL `etiquetas_pruebas` + Supabase `tabla_maestra_operativa` + sandboxes VM:
 *   1. Idempotencia y preservación del script `regularizarTomateSeco5x1EmbKow6gx.js` (dry-run + 2x aplicar)
 *   2. Pizarra LDN 1 (`accordion-ldn1.js`): particionarIngredientesPizarra (bulto subdividido es_pack sin hijo) + aviso puente a LDN 2
 *   3. Clonador Búnker (`bunkerService.js` + `bunker.js` + `bunker.html`): no clonar receta si `no_producido_por_lambda = true`
 *   4. Radar Modo Foco (`consolaImpactoCascada.js`): banner con accesos directos, SIMULAR puntual y aviso de listas apagadas
 *   5. Conciliador Inteligente (`conciliacionArticulosService.js`): Solapa 1 (Lotes), Solapa 2 (Proveedor Habitual Pueblo Viejo) y Solapa 3 (raíces gemelas)
 */

require('dotenv').config();
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.LAMDA_MODO_LABORATORIO = 'true';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { getSharedPool } = require('../src/shared/pgPoolFactory');
const { regularizarEmbKow6gx } = require('./regularizarTomateSeco5x1EmbKow6gx');
const BunkerService = require('../src/logistica/services/bunkerService');
const conciliacionService = require('../src/produccion/services/conciliacionArticulosService');
const helperBusqueda = require('../src/shared/busquedaArticuloHelper');

const FIXTURE_SKU = 'EMB-KOW6GX';
const CLONE_TEST_SKU = 'TEST-CLON-TS5X1';
const PRESERVED_SKUS = ['TSEx5', 'TSEx3'];

async function snapshotPreservados(pool) {
    const res = await pool.query(`
        SELECT
            ba.articulo_id,
            ba.no_producido_por_lambda,
            ba.modo_abastecimiento,
            ba.minutos_mano_obra,
            COALESCE((SELECT ARRAY_AGG(r.id ORDER BY r.id) FROM public.recetas r WHERE UPPER(BTRIM(r.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))), ARRAY[]::integer[]) AS receta_ids,
            COALESCE((SELECT COUNT(*) FROM public.bunker_lista_articulos bla WHERE UPPER(BTRIM(bla.articulo_numero)) = UPPER(BTRIM(ba.articulo_id)) AND COALESCE(bla.disponible, false) = true), 0) AS listas_activas,
            COALESCE((SELECT ARRAY_AGG(bla.lista_id || ':' || bla.disponible || ':' || COALESCE(bla.precio_final, 0) ORDER BY bla.lista_id) FROM public.bunker_lista_articulos bla WHERE UPPER(BTRIM(bla.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))), ARRAY[]::text[]) AS listas_snapshot,
            src.stock_consolidado
        FROM public.bunker_articulos ba
        LEFT JOIN public.stock_real_consolidado src ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
        WHERE ba.articulo_id = ANY($1)
        ORDER BY ba.articulo_id
    `, [PRESERVED_SKUS]);
    return res.rows;
}

async function limpiarFixtures(pool) {
    const skus = [FIXTURE_SKU, CLONE_TEST_SKU];
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const vinculosRes = await client.query(`
            SELECT DISTINCT vinculo_id
            FROM public.bunker_lotes_destinos
            WHERE UPPER(BTRIM(destino_id)) = ANY($1)
        `, [skus]);
        const vinculoIds = vinculosRes.rows.map((r) => r.vinculo_id).filter(Boolean);

        await client.query(`DELETE FROM public.bunker_lotes_destinos WHERE UPPER(BTRIM(destino_id)) = ANY($1)`, [skus]);
        if (vinculoIds.length > 0) {
            await client.query(`DELETE FROM public.bunker_lotes_vinculos WHERE id = ANY($1::uuid[])`, [vinculoIds]);
        }

        const recRes = await client.query(`SELECT id FROM public.recetas WHERE UPPER(BTRIM(articulo_numero)) = ANY($1)`, [skus]);
        const recIds = recRes.rows.map((r) => Number(r.id)).filter(Boolean);
        if (recIds.length > 0) {
            await client.query(`DELETE FROM public.receta_ingredientes WHERE receta_id = ANY($1::int[])`, [recIds]);
            await client.query(`DELETE FROM public.receta_articulos WHERE receta_id = ANY($1::int[])`, [recIds]);
            await client.query(`DELETE FROM public.recetas WHERE id = ANY($1::int[])`, [recIds]);
        }

        await client.query(`DELETE FROM public.bunker_lista_articulos WHERE UPPER(BTRIM(articulo_numero)) = ANY($1)`, [skus]);
        await client.query(`DELETE FROM public.stock_real_consolidado WHERE UPPER(BTRIM(articulo_numero)) = ANY($1)`, [skus]);
        await client.query(`DELETE FROM public.bunker_articulos WHERE UPPER(BTRIM(articulo_id)) = ANY($1)`, [skus]);
        await client.query(`DELETE FROM public.articulos WHERE UPPER(BTRIM(numero)) = ANY($1)`, [skus]);
        await client.query('COMMIT');
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }
}

async function crearFixtureEmbKow6gx(pool) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(`DELETE FROM public.bunker_articulos WHERE UPPER(BTRIM(articulo_id)) = $1`, [FIXTURE_SKU]);

        const tarifaRes = await client.query(`SELECT tarifa_colaborador_id FROM public.bunker_articulos WHERE articulo_id = 'TSEx5' LIMIT 1`);
        const tarifaId = tarifaRes.rows[0]?.tarifa_colaborador_id || 3;

        const listasRes = await client.query(`SELECT id FROM public.bunker_listas_precios ORDER BY id ASC LIMIT 4`);
        const listaIds = listasRes.rows.map((r) => Number(r.id));
        assert(listaIds.length > 0, 'Debe haber al menos 1 lista en bunker_listas_precios');

        const propsDyn = {
            articulo_principal: 'Tomate',
            codigo_barras_local: '8233634767',
            asistente_minutos: 5,
            asistente_colaborador_id: 5,
            posiciones: {
                pos_1: { eje: 'tratamiento', valor: 'Seco', abreviatura: 'SCO' }
            }
        };

        await client.query(`
            INSERT INTO public.bunker_articulos (
                articulo_id, descripcion, descripcion_generada, kilos_unidad, costo_base, porcentaje_iva,
                moneda, rubro, sub_rubro, familia_id, es_pack, pack_unidades, pack_hijo_codigo, es_combo,
                no_producido_por_lambda, modo_abastecimiento, minutos_mano_obra, tarifa_colaborador_id, propiedades_dinamicas
            ) VALUES (
                $1, 'Tomate', 'Tomate Seco 5 x 1kg', 5.00, 44428.70, 21.00,
                'ARS', 'DESHIDRATADOS', 'TOMATE', 44, true, 5, NULL, false,
                false, 'AUTO', 5, $2, $3::jsonb
            )
        `, [FIXTURE_SKU, tarifaId, JSON.stringify(propsDyn)]);

        const recInsert = await client.query(`
            INSERT INTO public.recetas (articulo_numero, descripcion, articulo_sugerido_numero)
            VALUES ($1, 'Receta heredada por clonado desde TSEx5', 'TSEx5')
            RETURNING id
        `, [FIXTURE_SKU]);
        const recetaId = recInsert.rows[0].id;

        await client.query(`
            INSERT INTO public.receta_ingredientes (receta_id, nombre_ingrediente, unidad_medida, cantidad, ingrediente_id)
            VALUES ($1, 'Tomate Seco', 'kg', 5, 52)
        `, [recetaId]);

        await client.query(`
            INSERT INTO public.stock_real_consolidado (
                articulo_numero, descripcion, stock_consolidado, no_producido_por_lambda, es_pack, pack_unidades, pack_hijo_codigo, kilos_unidad
            ) VALUES ($1, 'Tomate Seco 5 x 1kg', 2, false, true, 5, NULL, 5)
            ON CONFLICT (articulo_numero) DO UPDATE SET
                stock_consolidado = 2,
                no_producido_por_lambda = false,
                es_pack = true,
                pack_unidades = 5,
                pack_hijo_codigo = NULL
        `, [FIXTURE_SKU]);

        for (const listaId of listaIds) {
            await client.query(`
                INSERT INTO public.bunker_lista_articulos (
                    lista_id, articulo_numero, margen_ganancia, costo_tiempo, iva, precio_final,
                    disponible, mano_obra_activa, minutos_mano_obra, tarifa_colaborador_id
                ) VALUES ($1, $2, 30, 583.3333, 21, 58145, false, true, 5, $3)
            `, [listaId, FIXTURE_SKU, tarifaId]);
        }

        const vincRes = await client.query(`
            INSERT INTO public.bunker_lotes_vinculos (
                lote_id_supabase, costo_bruto_ingresado, costo_kilo_calculado, cantidad_total_lote,
                fecha_vinculacion, usuario_vinculador, lote_codigo_corto, proveedor_nombre,
                articulo_descripcion, producto_codigo, numero_remito
            ) VALUES (
                'test-supabase-lote-emb-kow6gx', 9638.84, 9638.84, 10,
                NOW(), 'verificacion_lab', 'L8GZHKSP', 'PUEBLO VIEJO SRL',
                'TOMATE DESHIDRATADO EXPORTACION 5KG', 'OCR-1YJPPJ4', 'MULTI-1796307926632'
            ) RETURNING id
        `);
        const vinculoId = vincRes.rows[0].id;

        await client.query(`
            INSERT INTO public.bunker_lotes_destinos (
                vinculo_id, tipo_destino, destino_id, cantidad_asignada, kilos_asignados, costo_kilo_al_momento
            ) VALUES ($1, 'ARTICULO_BUNKER', $2, 2.00, 10.00, 9638.84)
        `, [vinculoId, FIXTURE_SKU]);

        await client.query('COMMIT');
        return { recetaId, listaIds, tarifaId };
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        client.release();
    }
}

async function run() {
    const rootDir = path.resolve(__dirname, '..');
    const pool = getSharedPool();
    const dbCheck = await pool.query('SELECT current_database() AS db_name');
    const dbName = dbCheck.rows[0]?.db_name;
    assert.strictEqual(dbName, 'etiquetas_pruebas', `Ejecución abortada: BD actual es "${dbName}" (debe ser etiquetas_pruebas).`);

    const preservadosInicio = await snapshotPreservados(pool);
    assert.strictEqual(preservadosInicio.length, 2, 'TSEx5 y TSEx3 deben existir en etiquetas_pruebas');

    await limpiarFixtures(pool);

    try {
        console.log('🧪 Creando fixture temporal EMB-KOW6GX en etiquetas_pruebas...');
        const fix = await crearFixtureEmbKow6gx(pool);

        // =====================================================================
        // TEST 1: Script idempotente regularizarTomateSeco5x1EmbKow6gx.js
        // =====================================================================
        const dryRes = await regularizarEmbKow6gx({ db: pool, aplicar: false });
        assert.strictEqual(dryRes.ok, true);
        assert.strictEqual(dryRes.encontrado, true);
        assert.strictEqual(dryRes.aplicado, false);
        assert.strictEqual(dryRes.recetaIdsAEliminar.length, 1);

        const app1 = await regularizarEmbKow6gx({ db: pool, aplicar: true });
        assert.strictEqual(app1.ok, true);
        assert.strictEqual(app1.aplicado, true);
        assert.strictEqual(app1.cambios.recetas_eliminadas, 1);
        assert.strictEqual(app1.cambios.listas_apagadas_limpiadas, fix.listaIds.length);
        assert.strictEqual(app1.despues.recetas.length, 0);
        assert.strictEqual(app1.despues.articulo.no_producido_por_lambda, true);
        assert.strictEqual(app1.despues.articulo.modo_abastecimiento, 'COMPRA_DIRECTA');
        assert.strictEqual(Number(app1.despues.articulo.minutos_mano_obra), 0);
        assert.strictEqual(app1.despues.articulo.tarifa_colaborador_id, null);
        assert.strictEqual(app1.despues.articulo.propiedades_dinamicas.asistente_minutos, undefined);
        assert.strictEqual(app1.despues.articulo.propiedades_dinamicas.asistente_colaborador_id, undefined);
        assert.strictEqual(Number(app1.despues.stock.stock_consolidado), 2);
        assert.strictEqual(app1.despues.stock.no_producido_por_lambda, true);
        assert.strictEqual(app1.despues.lotes.length, 1);
        assert.strictEqual(app1.despues.lotes[0].lote_codigo_corto, 'L8GZHKSP');
        assert(app1.despues.listas.every((l) => l.disponible === false && l.mano_obra_activa === false && Number(l.costo_tiempo) === 0),
            'Todas las listas de EMB-KOW6GX deben quedar con disponible=false y mano_obra limpia en 0');

        // Idempotencia: segunda corrida no falla y hace 0 bajas de receta
        const app2 = await regularizarEmbKow6gx({ db: pool, aplicar: true });
        assert.strictEqual(app2.ok, true);
        assert.strictEqual(app2.cambios.recetas_eliminadas, 0);
        assert.strictEqual(app2.despues.recetas.length, 0);
        console.log('✅ [TEST 1] regularizarTomateSeco5x1EmbKow6gx.js (dry-run + idempotencia 2x + preservación stock/lotes/listas): OK');

        // =====================================================================
        // TEST 2: Pizarra LDN 1 (accordion-ldn1.js) — Pack sin hijo + aviso puente a LDN 2
        // =====================================================================
        const domAcc = {};
        function mkEl(id) {
            const classes = new Set();
            const attrs = {};
            const el = {
                id: id || '',
                value: '',
                innerHTML: '',
                innerText: '',
                style: {},
                children: [],
                parentNode: null,
                get firstChild() { return el.children[0] || null; },
                classList: {
                    add: (...cs) => cs.forEach((c) => classes.add(c)),
                    remove: (...cs) => cs.forEach((c) => classes.delete(c)),
                    contains: (c) => classes.has(c)
                },
                setAttribute: (k, v) => { attrs[k] = v; },
                getAttribute: (k) => attrs[k] ?? null,
                querySelector: () => null,
                querySelectorAll: () => [],
                closest: () => null,
                focus: () => {},
                scrollIntoView: () => {},
                appendChild(child) {
                    child.parentNode = el;
                    el.children.push(child);
                    if (child.id) domAcc[child.id] = child;
                    return child;
                },
                insertBefore(newNode) {
                    newNode.parentNode = el;
                    el.children.unshift(newNode);
                    if (newNode.id) domAcc[newNode.id] = newNode;
                    return newNode;
                },
                remove() {
                    if (el.parentNode && Array.isArray(el.parentNode.children)) {
                        el.parentNode.children = el.parentNode.children.filter((c) => c !== el);
                    }
                    if (el.id) delete domAcc[el.id];
                }
            };
            if (id) domAcc[id] = el;
            return el;
        }
        [
            'search-articulos',
            'ldn1-accordions-wrapper',
            'accordion-sin-receta',
            'accordion-con-receta',
            'grid-sin-receta',
            'grid-con-receta-mono',
            'grid-con-receta-compuestas',
            'grid-con-receta-up',
            'grid-ingredientes-relacionados',
            'grid-insumos-puente',
            'grid-insumos-huerfanos',
            'articulos-title',
            'badge-sin-receta'
        ].forEach((id) => mkEl(id));
        domAcc['search-articulos'].value = 'tom sec';
        domAcc['ldn1-accordions-wrapper'].appendChild(domAcc['accordion-sin-receta']);
        domAcc['ldn1-accordions-wrapper'].appendChild(domAcc['accordion-con-receta']);

        let contextoCambiadoA = null;
        const ctxAcc = {
            window: {},
            document: {
                getElementById: (id) => domAcc[id] || null,
                querySelector: () => null,
                querySelectorAll: () => [],
                closest: () => null,
                createElement: () => mkEl(''),
                addEventListener() {}
            },
            LamdaBusqueda: helperBusqueda,
            cambiarContextoLDN: (ctx) => { contextoCambiadoA = ctx; },
            filtrarIngredientesUI: () => {},
            setTimeout: (fn) => { try { fn(); } catch (_) {} return 0; },
            clearTimeout: () => {},
            console
        };
        ctxAcc.window = ctxAcc;
        ctxAcc.window.contextoLDN = 1;
        ctxAcc.window.pizarraSimulacionMaster = {
            ingredientes: [
                { id: 52, nombre: 'Tomate Seco', codigo: '98300052', rol_ingrediente: 'COMERCIALIZACION_DIRECTA', costo_patron: 8842.98, articulo_vinculado_numero: 'EMB-KOW6GX' },
                { id: 999, nombre: 'Pack Hijo Test', codigo: 'PACK-1', rol_ingrediente: 'COMERCIALIZACION_DIRECTA', costo_patron: 1000, articulo_vinculado_numero: 'PACK-PADRE-CON-HIJO' }
            ],
            articulosBunker: [
                { articulo_id: 'EMB-KOW6GX', descripcion: 'Tomate', descripcion_generada: 'Tomate Seco 5 x 1kg', kilos_unidad: 5, costo_base: 44428.70, es_pack: true, pack_unidades: 5, pack_hijo_codigo: null, tiene_receta: false, no_producido_por_lambda: true, ldn_codigo: 'LDN_1', listas_disponibles_count: 0, listas_activas_ids: [], stock_consolidado: 2, familia_id: 44, familia_nombre: 'Deshidratados' },
                { articulo_id: 'PACK-PADRE-CON-HIJO', descripcion: 'Pack', descripcion_generada: 'Pack Con Hijo Real', kilos_unidad: 5, costo_base: 5000, es_pack: true, pack_unidades: 5, pack_hijo_codigo: 'TSEx5', tiene_receta: false, no_producido_por_lambda: true, ldn_codigo: 'LDN_1', listas_disponibles_count: 1, listas_activas_ids: [1], stock_consolidado: 0, familia_id: 44, familia_nombre: 'Deshidratados' },
                { articulo_id: 'TSEx5', descripcion: 'Tomate', descripcion_generada: 'Tomate Seco x 5kg', kilos_unidad: 5, costo_base: 45000, es_pack: false, tiene_receta: true, no_producido_por_lambda: false, ldn_codigo: 'LDN_2', listas_disponibles_count: 2, listas_activas_ids: [1, 2], stock_consolidado: 1, familia_id: 44, familia_nombre: 'Deshidratados' },
                { articulo_id: 'TSEx3', descripcion: 'Tomate', descripcion_generada: 'Tomate Seco x 3kg', kilos_unidad: 3, costo_base: 27000, es_pack: false, tiene_receta: true, no_producido_por_lambda: false, ldn_codigo: 'LDN_2', listas_disponibles_count: 2, listas_activas_ids: [1, 2], stock_consolidado: 4, familia_id: 44, familia_nombre: 'Deshidratados' }
            ],
            recetas: [],
            recetaIngredientes: [],
            composicionMix: [],
            articulosListas: [],
            lotes: []
        };
        ctxAcc.pizarraSimulacionMaster = ctxAcc.window.pizarraSimulacionMaster;
        ctxAcc.contextoLDN = 1;

        vm.createContext(ctxAcc);
        vm.runInContext(fs.readFileSync(path.join(rootDir, 'src/produccion/js/components/accordion-ldn1.js'), 'utf8'), ctxAcc);

        const part = ctxAcc.window.particionarIngredientesPizarra(ctxAcc.window.pizarraSimulacionMaster);
        assert(part.skusComercializacionDirecta.has('emb-kow6gx'),
            'EMB-KOW6GX (es_pack=true, pack_hijo_codigo=null) debe permanecer en skusComercializacionDirecta');
        assert(!part.skusComercializacionDirecta.has('pack-padre-con-hijo'),
            'PACK-PADRE-CON-HIJO (pack_hijo_codigo!=null) NO debe entrar en skusComercializacionDirecta');
        assert(part.materiasPrimasVinculadas.some((i) => i.id === 52),
            'Ingrediente #52 vinculado a EMB-KOW6GX debe quedar en materiasPrimasVinculadas y no huérfano');
        assert(part.ingredientesHuerfanos.some((i) => i.id === 999),
            'Ingrediente #999 vinculado únicamente a PACK-PADRE-CON-HIJO queda fuera de materiasPrimasVinculadas');

        ctxAcc.window.pizarraFamiliasDesplegadas = new Set(['44']);
        ctxAcc.window.pizarraSubfamiliasDesplegadas = new Set(['44___tomate']);
        ctxAcc.window.renderizarArticulosBunkerLDN1();
        const collectHtml = (node) => {
            if (!node) return '';
            const own = String(node.innerHTML || '');
            const kids = Array.isArray(node.children) ? node.children.map(collectHtml).join('\n') : '';
            return `${own}\n${kids}`;
        };
        const cardsLdn1Html = collectHtml(domAcc['grid-sin-receta']);
        assert(cardsLdn1Html.includes('EMB-KOW6GX') && cardsLdn1Html.includes('Tomate Seco 5 x 1kg'),
            'LDN 1 debe renderizar EMB-KOW6GX en grid-sin-receta con buscador "tom sec" aunque tenga listas apagadas');
        const avisoPuenteEl = domAcc['aviso-puente-ldn1-a-ldn2'];
        assert(avisoPuenteEl && avisoPuenteEl.style.display === 'flex',
            'LDN 1 debe crear y mostrar aviso-puente-ldn1-a-ldn2 cuando "tom sec" coincide con artículos en LDN 2');
        assert(avisoPuenteEl.innerHTML.includes('TSEx5') && avisoPuenteEl.innerHTML.includes('TSEx3'),
            'Aviso puente debe listar TSEx5 y TSEx3 detectados en LDN 2');
        ctxAcc.window.irALdn2DesdeAvisoBusqueda();
        assert.strictEqual(contextoCambiadoA, 2, 'Botón puente debe llamar a cambiarContextoLDN(2)');
        console.log('✅ [TEST 2] accordion-ldn1.js (bulto subdividido sin hijo + aviso puente a LDN 2): OK');

        // =====================================================================
        // TEST 3: Clonador Búnker — no_producido_por_lambda=true no clona receta
        // =====================================================================
        const refRes = await pool.query(`
            SELECT articulo_id, descripcion, descripcion_generada, kilos_unidad, familia_id, rubro, sub_rubro, porcentaje_iva, moneda
            FROM public.bunker_articulos WHERE articulo_id = 'TSEx5' LIMIT 1
        `);
        const refTse = refRes.rows[0];
        assert(refTse, 'TSEx5 debe existir para probar clonación');

        const bunkerHtml = fs.readFileSync(path.join(rootDir, 'src/logistica/pages/bunker.html'), 'utf8');
        const bunkerJs = fs.readFileSync(path.join(rootDir, 'src/logistica/js/bunker.js'), 'utf8');
        assert(bunkerHtml.includes('id="aviso_receta_heredada_clon"'), 'bunker.html debe incluir aviso_receta_heredada_clon');
        assert(bunkerJs.includes('window.limpiarRecetaYManoObraFormulario'), 'bunker.js debe exponer limpiarRecetaYManoObraFormulario');

        const clonPayload = {
            articulo_id: CLONE_TEST_SKU,
            descripcion: 'Tomate',
            descripcion_abreviada: 'Tomate',
            descripcion_generada: 'Test Clon Compra Directa 5x1',
            kilos_unidad: 5,
            costo_base: 44428.70,
            porcentaje_iva: Number(refTse.porcentaje_iva || 21),
            moneda: refTse.moneda || 'ARS',
            rubro: refTse.rubro || 'DESHIDRATADOS',
            sub_rubro: refTse.sub_rubro || 'TOMATE',
            familia_id: refTse.familia_id || 44,
            es_pack: true,
            pack_unidades: 5,
            pack_hijo_codigo: null,
            no_producido_por_lambda: true,
            modo_abastecimiento: 'COMPRA_DIRECTA',
            minutos_mano_obra: 0,
            tarifa_colaborador_id: null,
            clonar_de_id: 'TSEx5',
            receta: { activa: false },
            propiedades_dinamicas: {
                articulo_principal: 'Tomate',
                posiciones: { pos_1: { eje: 'tratamiento', valor: 'Seco', abreviatura: 'SCO' } }
            }
        };
        const listasClon = [
            { lista_id: fix.listaIds[0], margen_ganancia: 30, disponible: false, mano_obra_activa: false, costo_tiempo: 0 }
        ];
        await BunkerService.crearArticuloTransaccional(pool, clonPayload, listasClon, [], false);

        const recClon = await pool.query(`SELECT id FROM public.recetas WHERE UPPER(BTRIM(articulo_numero)) = $1`, [CLONE_TEST_SKU]);
        assert.strictEqual(recClon.rowCount, 0, 'Clonar desde TSEx5 con no_producido_por_lambda=true NO debe crear receta');

        const artClon = await pool.query(`
            SELECT no_producido_por_lambda, modo_abastecimiento, minutos_mano_obra, tarifa_colaborador_id, propiedades_dinamicas
            FROM public.bunker_articulos WHERE UPPER(BTRIM(articulo_id)) = $1
        `, [CLONE_TEST_SKU]);
        assert.strictEqual(artClon.rows[0].no_producido_por_lambda, true);
        assert.strictEqual(Number(artClon.rows[0].minutos_mano_obra || 0), 0);
        assert.strictEqual(artClon.rows[0].tarifa_colaborador_id, null);
        assert(!artClon.rows[0].propiedades_dinamicas?.asistente_minutos, 'asistente_minutos no debe persistir cuando Compra Directa');

        const listaClon = await pool.query(`
            SELECT mano_obra_activa, costo_tiempo, minutos_mano_obra, disponible
            FROM public.bunker_lista_articulos WHERE UPPER(BTRIM(articulo_numero)) = $1
        `, [CLONE_TEST_SKU]);
        assert(listaClon.rows.every((l) => l.disponible === false && l.mano_obra_activa === false && Number(l.costo_tiempo) === 0));
        console.log('✅ [TEST 3] Clonador Búnker (`no_producido_por_lambda=true` bloquea clonado de receta y MO): OK');

        // =====================================================================
        // TEST 4: Radar Modo Foco (`consolaImpactoCascada.js`)
        // =====================================================================
        const bodyRadar = { innerHTML: '' };
        const domRadar = {
            'consola-cascada-body': bodyRadar,
            'consola-cascada-preview': { innerHTML: '' },
            'consola-cascada-tabla-scroll': { innerHTML: '' },
            'consola-cascada-status': { innerHTML: '' },
            'modal-consola-cascada': { style: {} },
            'cascada-search-input': { value: '' },
            'cascada-nuevo-costo-input': { value: '' }
        };
        const radarMock = {
            ok: true,
            total_desfases_activos: 0,
            total_desfases_secundarios: 0,
            alertas_costo_cero: [],
            alertas_ganancia_baja: [],
            alertas_en_suspenso: [],
            alertas_nodos_en_suspenso: [],
            alertas_mano_obra: [],
            inconsistencias_estructurales: [],
            resumen_ejecutivo: { en_suspenso_activas: 0, alertas_ganancia_baja_activas: 0, alertas_mano_obra_activas: 0, inconsistencias_activas: 0 },
            selectores: {
                listas: [{ id: 1, nombre: 'Lista Nico', canal_comercial: 'MAYORISTA' }],
                ingredientes: [],
                articulos_bunker: [{
                    articulo_id: 'EMB-KOW6GX',
                    nombre: 'Tomate Seco 5 x 1kg',
                    costo_base: 44428.70,
                    ldn_codigo: 'LDN_1',
                    tiene_receta: false,
                    no_producido_por_lambda: true,
                    listas_activas_count: 0,
                    listas_totales_count: 7,
                    costo_ultimo_lote_kg: 9638.84,
                    lote_codigo_corto: 'L8GZHKSP'
                }]
            },
            divergencias: {
                listas_b2b: [],
                catalogo_nodos: [],
                ofertas_nodos: [],
                articulos: [],
                ingredientes: [],
                listas_manuales_omitidas: []
            }
        };
        const ctxRadar = {
            window: {},
            document: {
                getElementById: (id) => domRadar[id] || null,
                createElement: () => ({ id: '', style: {}, innerHTML: '' }),
                body: { appendChild() {} },
                addEventListener() {}
            },
            localStorage: { getItem: () => null, setItem() {} },
            fetch: async (url) => {
                if (url.includes('/radar')) return { ok: true, json: async () => radarMock };
                return { ok: true, json: async () => ({ ok: true, cambios: { listas_b2b: [], catalogo_nodos: [], ofertas_nodos: [], articulos: [], ingredientes: [], listas_manuales_omitidas: [] }, resumen: {} }) };
            },
            setTimeout, console
        };
        ctxRadar.window = ctxRadar;
        vm.createContext(ctxRadar);
        vm.runInContext(fs.readFileSync(path.join(rootDir, 'src/produccion/js/components/consolaImpactoCascada.js'), 'utf8'), ctxRadar);

        await ctxRadar.window.abrirConsolaImpactoCascada({ skusEnfocados: ['EMB-KOW6GX'], etiquetaFiltro: 'Lote Pueblo Viejo EMB-KOW6GX' });
        assert(bodyRadar.innerHTML.includes('🎯 Radar Enfocado (1 SKU)'), 'Foco single SKU debe renderizar encabezado enfocado');
        assert(bodyRadar.innerHTML.includes('🤖 Conciliar IA (ver lote)'), 'Banner de foco debe incluir Conciliar IA (ver lote)');
        assert(bodyRadar.innerHTML.includes('🔎 Ver en Pizarra (LDN 1)'), 'Banner de foco debe detectar LDN 1 aun antes de cargar pizarraSimulacionMaster');
        assert(bodyRadar.innerHTML.includes('💰 Finanzas Búnker'), 'Banner de foco debe incluir Finanzas Búnker');
        assert(bodyRadar.innerHTML.includes('⚡ Simular Costo Puntual'), 'Banner de foco debe incluir Simular Costo Puntual');
        assert(bodyRadar.innerHTML.includes('⚡ Simular Cambio de Costo Puntual'), 'Modo foco 1 SKU debe habilitar toggle DISPARADOR');
        assert(bodyRadar.innerHTML.includes('disponible = false') && bodyRadar.innerHTML.includes('9.638,84'),
            'Incluso antes de hidratar pizarraSimulacionMaster debe aclarar listas apagadas y diferencia con lote ($9.638,84)');

        // Simular llegada tardía de /simulacion/inicializar -> _consolaCascadaRefrescarSiAbierta()
        domRadar['modal-consola-cascada'].style.display = 'flex';
        ctxRadar.window.pizarraSimulacionMaster = {
            articulosBunker: [{
                articulo_id: 'EMB-KOW6GX',
                descripcion_generada: 'Tomate Seco 5 x 1kg',
                kilos_unidad: 5,
                costo_base: 44428.70,
                tiene_receta: false,
                ldn_canonica: { ldn: 1, codigo: 'LDN_1' }
            }],
            articulosListas: [1, 2, 3, 5, 6, 7, 8].map((lid) => ({
                lista_id: lid, articulo_numero: 'EMB-KOW6GX', disponible: false
            })),
            lotes: [{ destino_id: 'EMB-KOW6GX', lote_codigo_corto: 'L8GZHKSP', costo_kilo_al_momento: 9638.84 }]
        };
        ctxRadar.window._consolaCascadaRefrescarSiAbierta();
        assert(bodyRadar.innerHTML.includes('7 lista(s) B2B apagadas') && bodyRadar.innerHTML.includes('9.638,84'),
            '_consolaCascadaRefrescarSiAbierta debe re-renderizar con el conteo real de 7 listas apagadas y lote $9.638,84');

        await ctxRadar.window._consolaCascadaSimularSkuFoco('EMB-KOW6GX');
        assert(bodyRadar.innerHTML.includes('ARTICULO_BUNKER') && bodyRadar.innerHTML.includes('EMB-KOW6GX'),
            '_consolaCascadaSimularSkuFoco debe abrir modo DISPARADOR preseleccionando EMB-KOW6GX');
        console.log('✅ [TEST 4] consolaImpactoCascada.js (Modo Foco 1 SKU sin race de carga, accesos directos y simulador): OK');

        // =====================================================================
        // TEST 5: Conciliador Solapas 1, 2 y 3 + Pueblo Viejo SRL
        // =====================================================================
        const resSinTags = await conciliacionService.buscarCandidatosTablaMaestra(FIXTURE_SKU, null);
        assert(resSinTags.capa_lotes.length >= 1 && resSinTags.capa_lotes.some((l) => l.lote_codigo_corto === 'L8GZHKSP'),
            'Solapa 1 (Lotes) debe listar L8GZHKSP de PUEBLO VIEJO SRL a $9.638,84/kg');
        assert(resSinTags.capa_habitual.length >= 1,
            'Solapa 2 (Proveedor habitual) debe rescatar ofertas de PUEBLO VIEJO SRL automáticamente');
        assert(resSinTags.capa_habitual.some((o) => String(o.proveedor_nombre || '').toUpperCase().includes('PUEBLO VIEJO') && String(o.codigo_proveedor || '').toUpperCase().includes('OCR-P9AH78')),
            `Solapa 2 debe incluir PUEBLO VIEJO SRL · OCR-P9AH78 (encontrados: ${resSinTags.capa_habitual.map((o) => `${o.proveedor_nombre}:${o.codigo_proveedor}`).join(', ')})`);
        assert(!resSinTags.capa_habitual.some((o) => /aceite|conserva/i.test(String(o.descripcion_proveedor || ''))),
            'Solapa 2 nunca debe incluir derivados en aceite/conserva');

        await conciliacionService.guardarEstrategiaConsolidada(FIXTURE_SKU, [
            { texto: 'seco', columna: 'DESCRIPCION', modo: 'INCLUIR' },
            { texto: 'tomate', columna: 'DESCRIPCION', modo: 'INCLUIR' }
        ], []);
        const resConTags = await conciliacionService.buscarCandidatosTablaMaestra(FIXTURE_SKU, null);
        assert(resConTags.capa_operador.exactos.some((o) => String(o.proveedor_nombre || '').toUpperCase().includes('PUEBLO VIEJO')),
            'Solapa 3 ("seco" + "tomate") debe capturar PUEBLO VIEJO SRL ("TOMATE DESHIDRATADO EXPORTACION") por raíz gemela');

        await conciliacionService.guardarEstrategiaConsolidada(FIXTURE_SKU, [
            { texto: 'seco', columna: 'DESCRIPCION', modo: 'INCLUIR' },
            { texto: 'tom', columna: 'DESCRIPCION', modo: 'INCLUIR' }
        ], []);
        const resTagsTom = await conciliacionService.buscarCandidatosTablaMaestra(FIXTURE_SKU, null);
        assert(resTagsTom.capa_operador.exactos.some((o) => String(o.proveedor_nombre || '').toUpperCase().includes('PUEBLO VIEJO')),
            'Solapa 3 ("seco" + "tom") debe capturar PUEBLO VIEJO SRL');

        // Unit tests de raíces gemelas en evaluarTagDescripcionOperador
        const ev = (desc, tag, modo = 'INCLUIR') => conciliacionService.evaluarTagDescripcionOperador(desc, tag, modo);
        assert.strictEqual(ev('tomate deshidratado exportacion 1x10', 'seco', 'INCLUIR'), true);
        assert.strictEqual(ev('tomate deshidratado exportacion 1x10', 'seco', 'EXCLUIR'), true, 'EXCLUIR "seco" NO debe expandir a deshidratado');
        assert.strictEqual(ev('tomate seco en rama', 'seco', 'EXCLUIR'), false, 'EXCLUIR "seco" debe excluir match literal "seco"');
        assert.strictEqual(ev('tomate en rama seco', 'deshidratad', 'INCLUIR'), true);
        assert.strictEqual(ev('castana de india pelada', 'caju', 'INCLUIR'), true);
        assert.strictEqual(ev('mani tostado sabor cajun', 'castana', 'INCLUIR'), false, 'cajun NO debe matchear castana');
        assert.strictEqual(ev('uva sultanina sin semilla', 'pasa', 'INCLUIR'), true);
        assert.strictEqual(ev('jugo de uva concentrado', 'pasas', 'INCLUIR'), false, 'uva genérica NO debe matchear pasas');
        assert.strictEqual(ev('quinua blanca organica', 'quinoa', 'INCLUIR'), true);
        assert.strictEqual(ev('pina glaseada cubos', 'anana', 'INCLUIR'), true);
        assert.strictEqual(ev('fruta abrillantada mix', 'escurrida', 'INCLUIR'), true);
        console.log(`✅ [TEST 5] Conciliador IA (Solapa 1=${resSinTags.capa_lotes.length}, Solapa 2=${resSinTags.capa_habitual.length}, Solapa 3="seco+tomate":${resConTags.capa_operador.exactos.length}): OK`);

        console.log('🎉 BATERÍA COMPLETA DE VERIFICACIÓN TOMATE SECO / CONCILIADOR PASÓ SIN ERRORES.');
    } finally {
        await limpiarFixtures(pool);
        const preservadosFin = await snapshotPreservados(pool);
        assert.deepStrictEqual(preservadosFin, preservadosInicio, 'CRÍTICO: TSEx5 y TSEx3 deben permanecer 100% idénticos');
        await pool.end();
    }
}

run().catch((err) => {
    console.error('❌ ERROR EN VERIFICACIÓN TOMATE SECO / CONCILIADOR:', err);
    process.exit(1);
});
