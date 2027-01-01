/**
 * Test E2E en Runtime Real — SKUs Exclusivos de Canal Nodos (47 artículos, incl. NMECHAMX100G)
 * y Eliminación del Falso Aviso "Canal Nodos quedó pendiente" / "Sin cambios para impactar"
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const pool = require('../src/produccion/config/database');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');

const rootDir = path.join(__dirname, '..');

function mkEl(id = '') {
    const classes = new Set();
    return {
        id,
        value: '',
        innerHTML: '',
        innerText: '',
        style: {},
        children: [],
        parentElement: null,
        parentNode: null,
        classList: {
            add: (c) => classes.add(c),
            remove: (c) => classes.delete(c),
            contains: (c) => classes.has(c)
        },
        setAttribute() {},
        appendChild(c) { this.children.push(c); return c; },
        closest() { return null; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        addEventListener() {}
    };
}

function cargarAccordionEnVm(masterData) {
    const els = {};
    const ctx = {
        window: {},
        document: {
            getElementById: (id) => (els[id] = els[id] || mkEl(id)),
            querySelector: () => null,
            querySelectorAll: () => [],
            createElement: () => mkEl(''),
            addEventListener: () => {}
        },
        console: { ...console, log: () => {} },
        setTimeout: () => 0,
        clearTimeout: () => {},
        fetch: async () => ({ ok: true, json: async () => ({ success: true }) }),
        Swal: { fire: async () => ({ isConfirmed: false }), showLoading: () => {} },
        Set, Map, Math, Number, String, Array, Object, Boolean, Date, JSON, RegExp,
        parseFloat, parseInt, isNaN, isFinite
    };
    ctx.window = ctx;
    ctx.window.pizarraSimulacionMaster = masterData;
    ctx.pizarraSimulacionMaster = masterData;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(rootDir, 'src/produccion/js/components/accordion-ldn1.js'), 'utf8'), ctx);
    return ctx;
}

async function main() {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // Simular que en Producción ING #25 ya se actualizó a $12.557,02/kg y se propagó a todas sus fracciones (incluido NMECHAMX100G)
        const nuevoCostoIng25 = 12557.02;
        await client.query(`UPDATE public.bunker_articulos SET costo_base = $1 WHERE articulo_id = 'NMELCHx10'`, [nuevoCostoIng25 * 10]);
        await client.query(`UPDATE public.ingredientes SET costo_patron = $1 WHERE id = 25`, [nuevoCostoIng25]);
        await costosGrafoService.aplicarCascada(
            client,
            { tipo: 'INGREDIENTE', ingrediente_id: 25, nuevo_costo_patron: nuevoCostoIng25 },
            { incluir_canal_nodos: true, solo_listas_activas: false, min_diff_precio: 0 }
        );

        const [
            artsRes, ingsRes, linksRes, recsRes, riRes, compRes, listasRes, artListasRes, insumosListasRes, upRes
        ] = await Promise.all([
            client.query(`
                SELECT ba.articulo_id, ba.descripcion, ba.descripcion_generada, ba.costo_base,
                       ba.porcentaje_iva, ba.kilos_unidad, ba.pack_hijo_codigo, ba.pack_unidades,
                       ba.es_pack, COALESCE(ba.es_combo, false) AS es_combo,
                       COALESCE(ba.no_producido_por_lambda, false) AS no_producido_por_lambda,
                       COALESCE(ba.modo_abastecimiento, 'AUTO') AS modo_abastecimiento,
                       ba.familia_id, ba.propiedades_dinamicas, ba.rubro, ba.sub_rubro,
                       EXISTS (SELECT 1 FROM public.recetas r WHERE r.articulo_numero = ba.articulo_id) AS tiene_receta
                FROM public.bunker_articulos ba
            `),
            client.query(`SELECT id, codigo, nombre, articulo_vinculado_numero, es_insumo, unidad_medida, costo_patron, stock_actual FROM public.ingredientes`),
            client.query(`SELECT ingrediente_id, bunker_articulo_id FROM public.ingrediente_bunker_articulos`),
            client.query(`SELECT id, articulo_numero, descripcion FROM public.recetas`),
            client.query(`SELECT receta_id, ingrediente_id, cantidad, fase_produccion FROM public.receta_ingredientes`),
            client.query(`SELECT mix_id, ingrediente_id, cantidad FROM public.ingrediente_composicion`),
            client.query(`SELECT id, nombre, COALESCE(canal_comercial, 'MAYORISTA') AS canal_comercial, activa FROM public.bunker_listas_precios WHERE activa = true`),
            client.query(`SELECT id, lista_id, articulo_numero, margen_ganancia, costo_base_sobrescrito, costo_tiempo, iva, precio_final, modo_calculo, modo_iva, es_patron, disponible, COALESCE(mano_obra_activa, true) AS mano_obra_activa FROM public.bunker_lista_articulos`),
            client.query(`SELECT id, lista_articulo_id, insumo_articulo_numero, cantidad, costo_unitario_capturado, incluido FROM public.bunker_lista_insumos`),
            client.query(`SELECT id, articulo_produccion_codigo, articulo_kilo_codigo, articulo_premezcla_codigo, ingrediente_espejo_id, linea_negocio FROM public.articulos_produccion_externa_relacion`)
        ]);

        const linksByIng = new Map();
        for (const l of linksRes.rows) {
            if (!linksByIng.has(l.ingrediente_id)) linksByIng.set(l.ingrediente_id, []);
            linksByIng.get(l.ingrediente_id).push({ codigo: l.bunker_articulo_id, articulo_id: l.bunker_articulo_id });
        }
        const masterData = {
            articulosBunker: artsRes.rows,
            ingredientes: ingsRes.rows.map(i => ({ ...i, bunker_articulos: linksByIng.get(i.id) || [] })),
            recetas: recsRes.rows,
            recetaIngredientes: riRes.rows,
            composicionMix: compRes.rows,
            listasPrecios: listasRes.rows,
            articulosListas: artListasRes.rows,
            insumosListas: insumosListasRes.rows,
            articulosProduccionExternaRelacion: upRes.rows,
            lotes: []
        };

        const ctx = cargarAccordionEnVm(masterData);

        // TEST 1: Ningún artículo exclusivo de Nodos (0 filas mayoristas) debe acusar listas mayoristas faltantes
        const exclusivosNodos = masterData.articulosBunker.filter(a => {
            if (!a.tiene_receta || Number(a.familia_id || 0) === 42) return false;
            const las = masterData.articulosListas.filter(la => String(la.articulo_numero).toLowerCase() === String(a.articulo_id).toLowerCase());
            const mayCount = las.filter(la => Number(la.lista_id) !== 8).length;
            const nodAct = las.some(la => Number(la.lista_id) === 8 && la.disponible !== false);
            return mayCount === 0 && nodAct;
        });
        assert(exclusivosNodos.length >= 40, `Deben detectarse >= 40 artículos exclusivos de Nodos (detectados: ${exclusivosNodos.length})`);

        let falsosMayoristas = 0;
        for (const art of exclusivosNodos) {
            const cBd = parseFloat(art.costo_base) || 0;
            const aud = ctx.window.auditarEstadoListasArticuloPizarra(art, cBd, 0, cBd, null);
            if (aud.listasMayoristasPendientesCount > 0) {
                falsosMayoristas++;
                console.error('FALSO MAYORISTA:', art.articulo_id, aud);
            }
        }
        assert.strictEqual(falsosMayoristas, 0, '0 artículos exclusivos de Nodos deben acusar listas mayoristas inexistentes');

        const estado25 = ctx.window.auditarEstadoFraccionesMono(25);
        const row100 = estado25.rowsData.find(r => r.sku === 'NMECHAMX100G');
        assert(row100, 'NMECHAMX100G debe estar en auditarEstadoFraccionesMono(25)');
        assert.strictEqual(row100.dispLista1, false, 'NMECHAMX100G no debe figurar con Lista 1 activa');
        assert.strictEqual(row100.dispLista8, true, 'NMECHAMX100G debe figurar con Lista 8 (Nodos) activa');
        assert.strictEqual(row100.estaSincronizado, true, 'NMECHAMX100G debe quedar 100% Al día tras propagar');
        assert.strictEqual(estado25.pendientes, 0, 'ING #25 debe quedar con 0 pendientes mayoristas');
        assert.strictEqual(estado25.todosAlDia, true, 'ING #25 debe quedar todosAlDia=true tras sincronizar Nodos');
        console.log(`✅ [TEST 1] ${exclusivosNodos.length} SKUs exclusivos de Nodos (incl. NMECHAMX100G): 0 falsos pendientes "6 list."`);

        // TEST 2: Si ING #25 sube sin propagar aún a NMECHAMX100G, debe marcar pendiente SIN acusar 6 listas mayoristas
        const ing25 = masterData.ingredientes.find(i => i.id === 25);
        ing25.costo_patron = 13500;
        const estado25Suba = ctx.window.auditarEstadoFraccionesMono(25);
        const row100Suba = estado25Suba.rowsData.find(r => r.sku === 'NMECHAMX100G');
        const aud100Suba = ctx.window.auditarEstadoListasArticuloPizarra(
            masterData.articulosBunker.find(a => a.articulo_id === 'NMECHAMX100G'),
            row100Suba.costoBaseTotal, 0, row100Suba.costoOficialBD, { hayDesfaseIngrediente: false, costoVivoSim: 13500, costoPatronBD: 13500 }
        );
        assert.strictEqual(aud100Suba.listasMayoristasPendientesCount, 0, 'En suba, NMECHAMX100G debe tener 0 listas mayoristas pendientes');
        assert.strictEqual(aud100Suba.listasNodosPendientesCount, 1, 'En suba, NMECHAMX100G debe acusar exactamente 1 lista Nodos (L8) pendiente');
        assert.strictEqual(aud100Suba.soloNodosPendiente, false, 'Porque costo_base también difiere');
        console.log('✅ [TEST 2] Suba real en NMECHAMX100G: 0 falsas listas mayoristas, 1 lista Nodos (L8) pendiente');

        // TEST 3: Verificar renderAvisoPostNodosPizarra cuando hayCambiosPendientesNodos === false
        const pizarraHtml = fs.readFileSync(path.join(rootDir, 'src/produccion/pages/pizarra-simulacion.html'), 'utf8');
        const fnMatch = pizarraHtml.match(/function renderAvisoPostNodosPizarra[\s\S]*?\n    \}/);
        assert(fnMatch, 'Debe existir renderAvisoPostNodosPizarra en pizarra-simulacion.html');
        const ctxAviso = { window: { abrirConsolaImpactoCascada: () => {} } };
        vm.createContext(ctxAviso);
        vm.runInContext(fnMatch[0], ctxAviso);
        const htmlAlDia = ctxAviso.renderAvisoPostNodosPizarra(false, { tieneNodos: true, hayCambiosPendientesNodos: false, skusNodos: ['MFSPX1', 'MFSPx300'], ofertasCount: 0 }, 'Mix #31');
        assert(!htmlAlDia.includes('quedó pendiente'), 'No debe mostrar "Canal Nodos quedó pendiente" si no hay cambios reales en Nodos');
        assert(!htmlAlDia.includes('Revisar Nodos en Radar Enfocado'), 'No debe incitar a abrir Radar cuando Nodos ya está al día');
        assert(htmlAlDia.includes('ya estaba al día'), 'Debe confirmar discretamente que Canal Nodos ya estaba al día');
        console.log('✅ [TEST 3] renderAvisoPostNodosPizarra: no emite falso aviso "quedó pendiente" cuando Nodos está al día');

        // TEST 4: Verificar consolaImpactoCascada.js contabiliza Lista Base Nodos (L8) en totalImpactos
        const consolaSrc = fs.readFileSync(path.join(rootDir, 'src/produccion/js/components/consolaImpactoCascada.js'), 'utf8');
        assert(consolaSrc.includes('let filasListaBaseNodos = 0;'), 'consolaImpactoCascada.js debe contabilizar filasListaBaseNodos');
        assert(consolaSrc.includes('filasMayoristas + filasListaBaseNodos + catNodos.length + ofeNodos.length'), 'totalImpactos debe incluir filasListaBaseNodos');
        assert(consolaSrc.includes("['catalogo_nodos', 'puerta_nodos', 'ofertas_nodos'].includes(tabIniRaw)"), 'abrirConsolaImpactoCascada debe pre-seleccionar nodos con cambios al abrir en tab Nodos');
        console.log('✅ [TEST 4] consolaImpactoCascada.js: Lista Base Nodos (L8) contabilizada en totalImpactos y pre-selección en tab Nodos OK');

        console.log('\n🎉 TODOS LOS TESTS E2E DE NODOS EXCLUSIVOS Y CASCADA LDN 2/LDN 3 PASARON EXITOSAMENTE');
    } finally {
        await client.query('ROLLBACK');
        client.release();
        await pool.end();
    }
}

main().catch(err => {
    console.error('❌ FALLO EN TEST E2E:', err);
    process.exitCode = 1;
});
