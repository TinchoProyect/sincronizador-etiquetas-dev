#!/usr/bin/env node
/**
 * Verificación integral E2E sobre `etiquetas_pruebas`:
 *  - Suite 1: Saneamiento Chía Gris & Lino (--dry-run y --aplicar) + 0 huérfanos.
 *  - Suite 2: Bloqueo Nivel 1 (409) al intentar eliminar EMB-JYS9SJ (stock 3, carros, facturas, presupuestos, movs).
 *  - Suite 3: Guardrail anti-duplicados (verificarDuplicadosArticulo + crearArticulo 409), hermanos y SKU canónico.
 *  - Suite 4: Alta/clon fiel + actualizarArticuloTransaccional + cero auto-duplicación EMB-* en Nodos + baja limpia Nivel 2 sin 23503 ni huérfanos.
 */

require('dotenv').config();
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.LAMDA_MODO_LABORATORIO = 'true';

const assert = require('assert');
const { execSync } = require('child_process');
const path = require('path');
const { Pool } = require('pg');
const BunkerService = require('../src/logistica/services/bunkerService');
const bunkerController = require('../src/logistica/controllers/bunkerController');
const nodosBarrialesService = require('../src/produccion/services/nodosBarrialesService');

function crearMockRes() {
    const out = { statusCode: 200, body: null };
    return {
        status(code) { out.statusCode = code; return this; },
        json(payload) { out.body = payload; return out; },
        _out: out
    };
}

async function main() {
    const pool = new Pool({
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '5432', 10),
        user: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || 'taKionga',
        database: 'etiquetas_pruebas'
    });

    const sanearScript = path.join(__dirname, 'sanearDuplicadosChiaLino20261202.js');

    try {
        console.log('==================================================================');
        console.log('🧪 SUITE 1: Saneamiento Chía Gris & Lino (--dry-run y --aplicar)');
        console.log('==================================================================');

        // 1.a Dry-run NO debe borrar nada
        const beforeDry = await pool.query(`SELECT COUNT(*)::int AS cnt FROM public.bunker_articulos WHERE articulo_id = ANY($1::text[])`, [['EMB-LDOBCN', 'SCHx1', 'EMB-9EH27N']]);
        execSync(`node "${sanearScript}" --dry-run --db=etiquetas_pruebas`, { stdio: 'inherit' });
        const afterDry = await pool.query(`SELECT COUNT(*)::int AS cnt FROM public.bunker_articulos WHERE articulo_id = ANY($1::text[])`, [['EMB-LDOBCN', 'SCHx1', 'EMB-9EH27N']]);
        assert.strictEqual(beforeDry.rows[0].cnt, afterDry.rows[0].cnt, 'Dry-run modificó filas');

        // 1.b Aplicar sobre etiquetas_pruebas
        execSync(`node "${sanearScript}" --aplicar --db=etiquetas_pruebas`, { stdio: 'inherit' });

        // Verificar EMB-JYS9SJ intacto
        const rChia = await pool.query(
            `SELECT ba.articulo_id, COALESCE(src.stock_consolidado,0)::numeric AS stock
             FROM public.bunker_articulos ba
             LEFT JOIN public.stock_real_consolidado src ON src.articulo_numero = ba.articulo_id
             WHERE LOWER(BTRIM(ba.descripcion_generada)) = 'sem chia gris x 1kg'`
        );
        assert.strictEqual(rChia.rows.length, 1, 'Debe quedar exactamente 1 SEM Chia Gris x 1kg');
        assert.strictEqual(rChia.rows[0].articulo_id, 'EMB-JYS9SJ');
        assert.strictEqual(Number(rChia.rows[0].stock), 3);

        // Verificar SLX1 consolidado
        const rLino = await pool.query(
            `SELECT ba.articulo_id, ba.rubro, ba.sub_rubro, ba.propiedades_dinamicas
             FROM public.bunker_articulos ba
             WHERE LOWER(BTRIM(ba.descripcion_generada)) = 'sem lino x 1kg'`
        );
        assert.strictEqual(rLino.rows.length, 1, 'Debe quedar exactamente 1 SEM Lino x 1kg');
        assert.strictEqual(rLino.rows[0].articulo_id, 'SLX1');
        assert.strictEqual(rLino.rows[0].rubro, 'SEMILLAS');
        assert.strictEqual(rLino.rows[0].sub_rubro, 'LINO');
        assert.strictEqual(rLino.rows[0].propiedades_dinamicas?.canal_nodos_barriales, undefined, 'No debe conservar metadata Nodos');

        const rSlx1Listas = await pool.query(
            `SELECT lista_id, margen_ganancia::numeric AS margen, disponible
             FROM public.bunker_lista_articulos
             WHERE articulo_numero = 'SLX1'
             ORDER BY lista_id ASC`
        );
        const mapL = new Map(rSlx1Listas.rows.map(r => [Number(r.lista_id), r]));
        assert.strictEqual(Number(mapL.get(1).margen), 20);
        assert.strictEqual(Number(mapL.get(2).margen), 38);
        assert.strictEqual(mapL.get(3).disponible, false);
        assert.strictEqual(Number(mapL.get(5).margen), 35);
        assert.strictEqual(mapL.get(6).disponible, false);
        assert.strictEqual(Number(mapL.get(7).margen), 50);
        assert.strictEqual(mapL.get(8).disponible, false, 'Lista 8 debe quedar deshabilitada en SLX1');

        const rSlx1Nodos = await pool.query(`SELECT COUNT(*)::int AS cnt FROM public.nodos_articulos_catalogo WHERE sku_nodo = 'SLX1'`);
        assert.strictEqual(rSlx1Nodos.rows[0].cnt, 0, 'SLX1 no debe estar en nodos_articulos_catalogo');

        const rSlx1Rec = await pool.query(
            `SELECT r.articulo_sugerido_numero, ri.ingrediente_id, ri.fase_produccion
             FROM public.recetas r
             JOIN public.receta_ingredientes ri ON ri.receta_id = r.id
             WHERE r.articulo_numero = 'SLX1'`
        );
        assert.strictEqual(rSlx1Rec.rows[0].articulo_sugerido_numero, 'SLX5');
        assert(rSlx1Rec.rows.some(x => Number(x.ingrediente_id) === 178), 'SLX1 debe tener Bolsa 20x30 (178)');
        assert(rSlx1Rec.rows.every(x => x.fase_produccion === 'interna'), 'SLX1 debe tener fase_produccion=interna');

        console.log('✅ Suite 1 OK.\n');

        console.log('==================================================================');
        console.log('🧪 SUITE 2: Bloqueo Nivel 1 (409) para EMB-JYS9SJ');
        console.log('==================================================================');
        const audChia = await BunkerService.auditarDependenciasBaja(pool, 'EMB-JYS9SJ');
        assert.strictEqual(audChia.existe, true);
        assert.strictEqual(audChia.puede_eliminar, false);
        const tiposBloq = new Set(audChia.bloqueantes.map(b => b.tipo));
        assert(tiposBloq.has('STOCK'), 'Debe detectar STOCK');
        assert(tiposBloq.has('CARROS_PRODUCCION'), 'Debe detectar CARROS_PRODUCCION');
        assert(tiposBloq.has('FACTURAS'), 'Debe detectar FACTURAS');
        assert(tiposBloq.has('PRESUPUESTOS'), 'Debe detectar PRESUPUESTOS');
        assert(tiposBloq.has('MOVIMIENTOS_STOCK'), 'Debe detectar MOVIMIENTOS_STOCK');

        let err409 = null;
        try {
            await BunkerService.eliminarArticuloTransaccional(pool, 'EMB-JYS9SJ');
        } catch (e) {
            err409 = e;
        }
        assert(err409 && err409.statusCode === 409, 'Debe lanzar error 409 al intentar borrar EMB-JYS9SJ');
        console.log('✅ Suite 2 OK:', err409.message, '\n');

        console.log('==================================================================');
        console.log('🧪 SUITE 3: Guardrail anti-duplicados (409), hermanos y SKU canónico');
        console.log('==================================================================');
        const dupChia = await BunkerService.verificarDuplicadosArticulo(pool, {
            crear_local: true,
            es_nuevo: true,
            descripcion_generada: 'SEM Chia Gris x 1kg',
            familia_id: 2,
            articulo_principal: 'Chia',
            propiedades_dinamicas: { posiciones: { pos_1: { eje: 'color', valor: 'Gris' } } },
            kilos_unidad: 1,
            pack_unidades: 1
        });
        assert.strictEqual(dupChia.tiene_duplicados, true);
        assert.strictEqual(dupChia.duplicados[0].articulo_id, 'EMB-JYS9SJ');
        assert.strictEqual(dupChia.duplicados[0].stock_consolidado, 3);

        // Simular POST /articulos clon duplicado de Chia 1kg -> 409
        const resDupCtrl = crearMockRes();
        await bunkerController.crearArticulo({
            db: pool,
            body: {
                articuloData: {
                    crear_local: true,
                    clonar_de_articulo_id: 'SCHx2',
                    familia_id: 2,
                    descripcion: 'Chia',
                    descripcion_abreviada: 'SEM Chia Gris x 1kg',
                    kilos_unidad: 1,
                    pack_unidades: 1,
                    propiedades_dinamicas: {
                        familia_id: 2,
                        articulo_principal: 'Chia',
                        posiciones: { pos_1: { eje: 'color', valor: 'Gris', posicion: 1 } }
                    }
                },
                listasMargenes: []
            }
        }, resDupCtrl);
        assert.strictEqual(resDupCtrl._out.statusCode, 409, 'Controller debe devolver 409 ante clon duplicado');
        assert.strictEqual(resDupCtrl._out.body.duplicado_detectado, true);

        // Simular POST /articulos con codigo_duplicado SLX1 incluso con permitir_duplicado: true -> 409
        const resCodDup = crearMockRes();
        await bunkerController.crearArticulo({
            db: pool,
            body: {
                permitir_duplicado: true,
                articuloData: {
                    articulo_id: 'SLX1',
                    crear_local: false,
                    clonar_de_articulo_id: 'SLX5',
                    familia_id: 2,
                    descripcion: 'Lino',
                    descripcion_abreviada: 'SEM Lino x 1kg',
                    kilos_unidad: 1,
                    pack_unidades: 1,
                    propiedades_dinamicas: { familia_id: 2, articulo_principal: 'Lino', posiciones: {} }
                },
                listasMargenes: []
            }
        }, resCodDup);
        assert.strictEqual(resCodDup._out.statusCode, 409, 'Controller debe bloquear codigo_duplicado incluso con permitir_duplicado');
        assert.strictEqual(resCodDup._out.body.codigo_duplicado, true);

        // Presentaciones hermanas de Chía Gris
        const hermanosChia = await BunkerService.obtenerPresentacionesHermanas(pool, {
            familia_id: 2,
            articulo_principal: 'Chia',
            firma_posiciones: 'color=gris'
        });
        const skusHermanos = hermanosChia.map(h => h.articulo_id);
        for (const reqSku of ['EMB-JYS9SJ', 'SCHx2', 'SCHx5', 'SCHX25']) {
            assert(skusHermanos.includes(reqSku), `Falta hermano ${reqSku} en ${skusHermanos.join(', ')}`);
        }

        // SKU canónico sugerido
        const sug500 = await BunkerService.sugerirSkuCanonicoClon(pool, {
            referente_id: 'SLX5',
            kilos_unidad: 0.5,
            pack_unidades: 1,
            expresado_en_gramos: true
        });
        assert.strictEqual(sug500.sugerido, 'SLX500g');
        assert.strictEqual(sug500.disponible, true);

        const sug1 = await BunkerService.sugerirSkuCanonicoClon(pool, {
            referente_id: 'SLX5',
            kilos_unidad: 1,
            pack_unidades: 1,
            expresado_en_gramos: false
        });
        assert.strictEqual(sug1.sugerido, 'SLX1');
        assert.strictEqual(sug1.disponible, false);
        console.log('✅ Suite 3 OK.\n');

        console.log('==================================================================');
        console.log('🧪 SUITE 4: Alta EMB-* + Receta interna + Sync Nodos sin duplicar + Baja limpia Nivel 2');
        console.log('==================================================================');
        const skuTemp = 'EMB-TST999';
        // Asegurar limpieza previa si quedó de una corrida anterior
        await BunkerService.eliminarArticuloTransaccional(pool, skuTemp).catch(() => {});

        await BunkerService.crearArticuloTransaccional(pool, {
            articulo_id: skuTemp,
            codigo_barras: '9999999991',
            crear_local: true,
            clonar_de_articulo_id: 'SLX5',
            familia_id: 2,
            descripcion: 'Lino',
            descripcion_abreviada: 'SEM Lino x 2kg',
            descripcion_legacy: 'SEM Lino x 2kg',
            costo_base: 5619.40,
            porcentaje_iva: 10.5,
            kilos_unidad: 2,
            pack_unidades: 1,
            rubro: 'SEMILLAS',
            sub_rubro: 'LINO',
            asistente_minutos: 5,
            asistente_colaborador_id: 5,
            costo_tiempo: 583.3333,
            propiedades_dinamicas: {
                familia_id: 2,
                familia_nombre: 'Semillas',
                incluir_familia: true,
                posicion_familia: 'ANTES',
                abreviatura_familia: 'SEM',
                modo_display_familia: 'ABREVIADO',
                articulo_principal: 'Lino',
                posiciones: {}
            },
            receta: {
                activa: true,
                ingredientes: [
                    { ingrediente_id: 81, nombre_ingrediente: 'Semilla de Lino', unidad_medida: 'Kilo', cantidad: 2 },
                    { ingrediente_id: 177, nombre_ingrediente: 'Bolsa 30 x 40', unidad_medida: 'Unidades', cantidad: 1 }
                ]
            }
        }, [
            { lista_id: 1, margen_porcentaje: 20, disponible: true },
            { lista_id: 8, margen_porcentaje: 30, disponible: true }
        ]);

        // Verificar persistencia nativa (fase='interna', puente='SLX5', minutos_mano_obra=5, tarifa_colaborador_id valido)
        const rTempBa = await pool.query(`SELECT minutos_mano_obra, tarifa_colaborador_id FROM public.bunker_articulos WHERE articulo_id = $1`, [skuTemp]);
        assert.strictEqual(Number(rTempBa.rows[0].minutos_mano_obra), 5);
        assert(Number(rTempBa.rows[0].tarifa_colaborador_id) > 0, 'tarifa_colaborador_id debe quedar resuelta a colaboradores_tarifas.id');

        const rTempRec = await pool.query(
            `SELECT r.articulo_sugerido_numero, ri.fase_produccion
             FROM public.recetas r JOIN public.receta_ingredientes ri ON ri.receta_id = r.id
             WHERE r.articulo_numero = $1`,
            [skuTemp]
        );
        assert.strictEqual(rTempRec.rows[0].articulo_sugerido_numero, 'SLX5');
        assert(rTempRec.rows.every(x => x.fase_produccion === 'interna'), 'fase_produccion debe ser interna');

        // Probar actualizarArticuloTransaccional (verifica que no haya ReferenceError)
        await BunkerService.actualizarArticuloTransaccional(pool, skuTemp, {
            familia_id: 2,
            costo_base: 5619.40,
            porcentaje_iva: 10.5,
            kilos_unidad: 2,
            pack_unidades: 1,
            asistente_minutos: 6,
            asistente_colaborador_id: 5,
            costo_tiempo: 700,
            propiedades_dinamicas: { familia_id: 2, articulo_principal: 'Lino', posiciones: {} }
        }, [{ lista_id: 1, margen_porcentaje: 22, disponible: true }]);

        // Disparar sincronización de Nodos (individual + circuito completo) y verificar 0 auto-duplicación!
        const rSyncUno = await nodosBarrialesService.sincronizarCatalogoNodoDesdeBunker(skuTemp);
        assert.strictEqual(rSyncUno.sincronizado, true);
        assert.strictEqual(rSyncUno.sku_nodo, skuTemp);

        await nodosBarrialesService.sincronizarNodosConCircuitoOperativoLamda(null, { ejecutarPaso2Catalogo: true });

        const rDupPostSync = await pool.query(
            `SELECT articulo_id FROM public.bunker_articulos WHERE LOWER(BTRIM(descripcion_generada)) = 'sem lino x 2kg'`
        );
        assert.strictEqual(rDupPostSync.rows.length, 1, `No debe fabricar SKU paralelo para ${skuTemp}; encontrado: ${JSON.stringify(rDupPostSync.rows)}`);
        assert.strictEqual(rDupPostSync.rows[0].articulo_id, skuTemp);

        // Ahora auditar y eliminar limpiamente EMB-TST999 (sin error 23503 ni huérfanos!)
        const audTemp = await BunkerService.auditarDependenciasBaja(pool, skuTemp);
        assert.strictEqual(audTemp.puede_eliminar, true, `Debe poder eliminar sin uso real: ${audTemp.resumen_bloqueo}`);

        const delTemp = await BunkerService.eliminarArticuloTransaccional(pool, skuTemp);
        assert.strictEqual(delTemp.eliminado, true);

        for (const check of [
            ['bunker_articulos', 'articulo_id'],
            ['articulos', 'numero'],
            ['stock_real_consolidado', 'articulo_numero'],
            ['recetas', 'articulo_numero'],
            ['bunker_lista_articulos', 'articulo_numero'],
            ['bunker_margenes', 'articulo_id'],
            ['nodos_articulos_catalogo', 'sku_nodo']
        ]) {
            const rLeft = await pool.query(`SELECT COUNT(*)::int AS cnt FROM public.${check[0]} WHERE ${check[1]} = $1`, [skuTemp]);
            assert.strictEqual(rLeft.rows[0].cnt, 0, `Quedó huérfano en ${check[0]}`);
        }
        console.log('✅ Suite 4 OK.\n');
        console.log('🎉 TODAS LAS SUITES E2E PASARON AL 100% EN `etiquetas_pruebas`.');
    } finally {
        await pool.end();
    }
}

main().catch(err => {
    console.error('❌ FALLO EN VERIFICACIÓN E2E:', err);
    process.exit(1);
});
