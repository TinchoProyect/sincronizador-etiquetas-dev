'use strict';

require('dotenv').config();
process.env.DB_NAME = 'etiquetas_pruebas';

const assert = require('assert');
const db = require('../src/produccion/config/database');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');
const nodosBarrialesService = require('../src/produccion/services/nodosBarrialesService');
const nodosGobernanzaEscalableService = require('../src/produccion/services/nodosGobernanzaEscalableService');
const {
    MIGRACION_KEY,
    calibrarEscaleraBarritasNodos
} = require('../src/produccion/scripts/calibrarEscaleraBarritasNodos');

const EXPECTED = {
    BF24X50: { margen: 57, base: 38845, unid: 24, pvp28: 49722, pvp30: 50499, pvp35: 52441 },
    BF5X50:  { margen: 75, base: 8749,  unid: 5,  pvp28: 11199, pvp30: 11374, pvp35: 11811 },
    BF3X50:  { margen: 80, base: 6094,  unid: 3,  pvp28: 7800,  pvp30: 7922,  pvp35: 8227 }
};

async function run() {
    console.log('\n=== TEST E2E CALIBRACION ESCALERA BARRITAS FLOR EN 7 TIENDAS ===');

    // 1) Asegurar que la calibración esté aplicada y validada en nodos_articulos_catalogo + Lista 8
    const catRows = (await db.query(`
        SELECT id, sku_nodo, margen_lamda_pct, precio_base_nodo_final, activo
        FROM public.nodos_articulos_catalogo
        WHERE UPPER(BTRIM(sku_nodo)) IN ('BF24X50', 'BF5X50', 'BF3X50')
        ORDER BY sku_nodo
    `)).rows;
    assert.strictEqual(catRows.length, 3, 'Deben existir los 3 SKUs de Barritas Flor en nodos_articulos_catalogo');

    for (const row of catRows) {
        const exp = EXPECTED[String(row.sku_nodo).toUpperCase()];
        assert.strictEqual(Number(row.margen_lamda_pct), exp.margen, `${row.sku_nodo} margen_lamda_pct debe ser ${exp.margen}, obtuvo ${row.margen_lamda_pct}`);
        assert(Math.abs(Number(row.precio_base_nodo_final) - exp.base) <= 2, `${row.sku_nodo} precio_base_nodo_final debe ser ~$${exp.base}, obtuvo $${row.precio_base_nodo_final}`);
    }

    const l8Rows = (await db.query(`
        SELECT articulo_numero, margen_ganancia, precio_final
        FROM public.bunker_lista_articulos
        WHERE lista_id = 8
          AND UPPER(BTRIM(articulo_numero)) IN ('BF24X50', 'BF5X50', 'BF3X50')
        ORDER BY articulo_numero
    `)).rows;
    assert.strictEqual(l8Rows.length, 3, 'Deben existir los 3 SKUs en Lista 8');
    for (const row of l8Rows) {
        const exp = EXPECTED[String(row.articulo_numero).toUpperCase()];
        assert.strictEqual(Number(row.margen_ganancia), exp.margen, `Lista 8 ${row.articulo_numero} margen_ganancia debe ser ${exp.margen}, obtuvo ${row.margen_ganancia}`);
        assert(Math.abs(Number(row.precio_final) - exp.base) <= 2, `Lista 8 ${row.articulo_numero} precio_final debe ser ~$${exp.base}, obtuvo $${row.precio_final}`);
    }
    console.log('✅ CASO 1 OK: Catálogo Nodos y Lista 8 alineados (BF24X50 57% $38845 / BF5X50 75% $8749 / BF3X50 80% $6094).');

    // 2) Validar las 7 tiendas activas: misma base, margen_gestor_pct intacto, PVP exacto y orden unitario estricto
    const ofs = (await db.query(`
        SELECT nm.id AS nodo_id, nm.nombre_marca, nac.sku_nodo,
               nog.precio_base_nodo_snapshot, nog.margen_lamda_override_pct,
               nog.margen_gestor_pct, nog.precio_venta_vecino, nog.ganancia_unitaria_gestor
        FROM public.nodos_ofertas_gestor nog
        JOIN public.nodos_maestro nm ON nm.id = nog.nodo_id
        JOIN public.nodos_articulos_catalogo nac ON nac.id = nog.articulo_catalogo_id
        WHERE UPPER(BTRIM(nac.sku_nodo)) IN ('BF24X50', 'BF5X50', 'BF3X50')
          AND COALESCE(nm.activo, true) = true
        ORDER BY nm.id, nac.sku_nodo
    `)).rows;
    const nodoIds = [...new Set(ofs.map(o => Number(o.nodo_id)))];
    assert.strictEqual(nodoIds.length, 7, `Se esperaban 7 tiendas activas, se encontraron ${nodoIds.length}`);

    for (const nId of nodoIds) {
        const delNodo = ofs.filter(o => Number(o.nodo_id) === nId);
        const o24 = delNodo.find(o => o.sku_nodo === 'BF24X50');
        const o5 = delNodo.find(o => o.sku_nodo === 'BF5X50');
        const o3 = delNodo.find(o => o.sku_nodo === 'BF3X50');
        assert(o24 && o5 && o3, `Nodo #${nId} debe tener las 3 barritas`);
        for (const o of [o24, o5, o3]) {
            const exp = EXPECTED[o.sku_nodo];
            assert.strictEqual(o.margen_lamda_override_pct, null, `Nodo #${nId} ${o.sku_nodo} no debe tener override residual`);
            assert(Math.abs(Number(o.precio_base_nodo_snapshot) - exp.base) <= 2, `Nodo #${nId} ${o.sku_nodo} base debe ser ~$${exp.base}, obtuvo $${o.precio_base_nodo_snapshot}`);
            const mg = Number(o.margen_gestor_pct);
            if (Math.abs(mg - 28) < 0.01) {
                assert(Math.abs(Number(o.precio_venta_vecino) - exp.pvp28) <= 3, `Nodo #${nId} ${o.sku_nodo} PVP 28% esperado ~$${exp.pvp28}, obtuvo $${o.precio_venta_vecino}`);
            } else if (Math.abs(mg - 30) < 0.01) {
                assert(Math.abs(Number(o.precio_venta_vecino) - exp.pvp30) <= 3, `Nodo #${nId} ${o.sku_nodo} PVP 30% esperado ~$${exp.pvp30}, obtuvo $${o.precio_venta_vecino}`);
            } else if (Math.abs(mg - 35) < 0.01) {
                assert(Math.abs(Number(o.precio_venta_vecino) - exp.pvp35) <= 3, `Nodo #${nId} ${o.sku_nodo} PVP 35% esperado ~$${exp.pvp35}, obtuvo $${o.precio_venta_vecino}`);
            }
        }
        const u24 = Number(o24.precio_venta_vecino) / 24;
        const u5 = Number(o5.precio_venta_vecino) / 5;
        const u3 = Number(o3.precio_venta_vecino) / 3;
        assert(u24 < u5 && u5 < u3, `Nodo #${nId} (${o24.nombre_marca}): orden unitario roto -> 24u=$${u24.toFixed(2)}, 5u=$${u5.toFixed(2)}, 3u=$${u3.toFixed(2)}`);
    }
    console.log('✅ CASO 2 OK: Las 7 tiendas activas tienen base uniforme, márgenes propios preservados y orden estricto 24u < 5u < 3u.');

    // 3) Validar Radar de Costos: 0 pendientes para barritas y CMBBAYMIX750
    const radar = await costosGrafoService.obtenerRadarCostos(db, { incluirCatalogoSelectores: false });
    const pendientesObjetivo = (radar.puerta_nodos_estado?.por_nodo || [])
        .flatMap(n => n.ofertas || [])
        .filter(o => ['BF24X50', 'BF5X50', 'BF3X50', 'CMBBAYMIX750'].includes(String(o.sku_nodo || '').toUpperCase()));
    assert.strictEqual(pendientesObjetivo.length, 0, `Radar debe mostrar 0 pendientes en barritas/combo, encontró ${pendientesObjetivo.length}`);
    console.log('✅ CASO 3 OK: Radar de Costos en 0 pendientes para BF24X50, BF5X50, BF3X50 y CMBBAYMIX750.');

    // 4) Validar sello único de idempotencia: no pisa ediciones futuras del operador
    const checkSello = await db.query(
        `SELECT migraciones_puntuales_aplicadas ->> $1 AS aplicada_at FROM public.nodos_configuracion_canal WHERE id = 1`,
        [MIGRACION_KEY]
    );
    assert(checkSello.rows[0]?.aplicada_at, `Debe existir el sello ${MIGRACION_KEY} en nodos_configuracion_canal`);

    const cat24 = catRows.find(r => r.sku_nodo === 'BF24X50');
    const originalMargen24 = Number(cat24.margen_lamda_pct);
    try {
        await nodosGobernanzaEscalableService.cambiarEstadoActivoCatalogoNodo(cat24.id, { margen_lamda_pct: 59 });
        const reRun = await calibrarEscaleraBarritasNodos({ log: false });
        assert.strictEqual(reRun.ya_aplicada, true, 'Segunda ejecución sin force debe retornar ya_aplicada = true');
        const checkMargen = await db.query('SELECT margen_lamda_pct FROM public.nodos_articulos_catalogo WHERE id = $1', [cat24.id]);
        assert.strictEqual(Number(checkMargen.rows[0].margen_lamda_pct), 59, 'No debe pisar una edición posterior del operador');
    } finally {
        await nodosGobernanzaEscalableService.cambiarEstadoActivoCatalogoNodo(cat24.id, { margen_lamda_pct: originalMargen24 });
    }
    console.log('✅ CASO 4 OK: Sello único de idempotencia verificado (no pisa ajustes posteriores del operador).');

    console.log('\n🎉 TODOS LOS TESTS E2E DE CALIBRACION BARRITAS FLOR PASARON OK.');
}

run()
    .then(async () => { await db.end(); process.exit(0); })
    .catch(async (err) => {
        console.error('❌ FALLO TEST E2E CALIBRACION:', err);
        try { await db.end(); } catch (_) {}
        process.exit(1);
    });
