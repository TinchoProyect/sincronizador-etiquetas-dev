#!/usr/bin/env node
/**
 * Verificación Integral — Foco Estricto por Ingrediente, Blindaje saneamientoLinea6 y UI sin Jerga JSONB
 * ---------------------------------------------------------------------------------------------------------
 * 100% no destructivo sobre `etiquetas_pruebas`: todas las mutaciones de BD corren bajo `BEGIN ... ROLLBACK`.
 */
'use strict';

require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { Pool } = require('pg');

const sustSvc = require('../src/produccion/services/sustitucionRecetaIngredienteService');
const { ejecutarSaneamientoLinea6 } = require('../src/produccion/migrations/saneamientoLinea6');

const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    database: 'etiquetas_pruebas',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'taKionga'
});

function extraerBloque(source, startMarker, endMarker) {
    const idxIni = source.indexOf(startMarker);
    assert(idxIni >= 0, `No se encontró el marcador de inicio: ${startMarker}`);
    const idxFin = source.indexOf(endMarker, idxIni);
    assert(idxFin > idxIni, `No se encontró el marcador de fin: ${endMarker}`);
    return source.slice(idxIni, idxFin);
}

function crearMockDomParaPizarra() {
    const elements = new Map();
    const makeEl = (id) => {
        const el = {
            id,
            style: { display: '' },
            innerText: '',
            innerHTML: '',
            title: '',
            attributes: {},
            classList: {
                _set: new Set(),
                add(...cls) { cls.forEach(c => this._set.add(c)); },
                remove(...cls) { cls.forEach(c => this._set.delete(c)); },
                contains(c) { return this._set.has(c); }
            },
            setAttribute(k, v) { this.attributes[k] = String(v); },
            removeAttribute(k) { delete this.attributes[k]; },
            querySelector() { return makeEl(`${id}__child`); }
        };
        elements.set(id, el);
        return el;
    };

    for (let f = 1; f <= 8; f++) {
        makeEl(`ldn-btn-${f}`);
        makeEl(`ldn-badge-${f}`);
    }
    makeEl('ldn-incidence-status');
    makeEl('ldn-incidence-status-text');
    makeEl('dashboard-container');
    makeEl('nodos-cotizador-container');
    makeEl('combos-ldn8-container');
    makeEl('left-panel');
    makeEl('right-panel');
    makeEl('articulos-title');
    makeEl('left-panel-title');
    makeEl('btn-tab-mixes');
    makeEl('btn-tab-articulos-puente');
    makeEl('btn-tab-ingredientes-simples');
    makeEl('btn-tab-tostaderos');
    makeEl('contrast-section');

    const tabs = Array.from({ length: 8 }, (_, idx) => makeEl(`__tab_${idx + 1}`));
    return {
        elements,
        document: {
            getElementById(id) {
                return elements.get(id) || makeEl(id);
            },
            querySelectorAll(sel) {
                if (sel === '.ldn-tab') return tabs;
                return [];
            },
            querySelector() { return makeEl('__qs'); }
        }
    };
}

async function testPersistenciaSaneamientoLinea6(client) {
    console.log('1) Probando persistencia de sustitución #59 -> #35 tras ejecutarSaneamientoLinea6()...');
    const partAntes = await sustSvc.obtenerDondeParticipa(client, 59);
    const totalAntes =
        (partAntes.mixes?.length || 0) +
        (partAntes.recetas_bunker?.length || 0) +
        (partAntes.ups_directas?.length || 0);
    assert(totalAntes > 0, 'En etiquetas_pruebas #59 debe tener participaciones iniciales antes de sustituir');

    // Enriquecimiento legible en UP #12 antes del reemplazo
    const gsgnSync = (partAntes.recetas_bunker || []).find(r => r.up_sync && Number(r.up_sync.up_relacion_id) === 12);
    if (gsgnSync) {
        assert.strictEqual(gsgnSync.up_sync.ingrediente_espejo_nombre, 'Grana Sol',
            'up_sync debe incluir ingrediente_espejo_nombre legible (Grana Sol)');
        assert(String(gsgnSync.up_sync.descripcion_generada || '').toLowerCase().includes('grana sol'),
            'up_sync debe incluir descripcion_generada legible');
    }

    const resSust = await sustSvc.aplicarSustitucion(client, {
        origen_ingrediente_id: 59,
        destino_ingrediente_id: 35,
        selecciones: {
            mix_ids: (partAntes.mixes || []).map(m => m.mix_id),
            receta_ingredientes_ids: (partAntes.recetas_bunker || []).map(r => r.receta_ingrediente_id),
            up_relacion_ids: (partAntes.ups_directas || []).map(u => u.up_relacion_id),
            nodos_catalogo_ids: (partAntes.nodos_catalogo || []).map(n => n.id),
            nodos_propuestas_ids: (partAntes.nodos_propuestas || []).map(p => p.id),
            sincronizar_up_custom: true
        },
        modo_colision: 'SUMAR',
        motivo: 'Verificación automatizada #59 -> #35 y blindaje L6'
    }, { client });
    assert.strictEqual(resSust.ok, true);

    const partPostSust = await sustSvc.obtenerDondeParticipa(client, 59);
    assert.strictEqual(partPostSust.mixes.length, 0);
    assert.strictEqual(partPostSust.recetas_bunker.length, 0);
    assert.strictEqual(partPostSust.ups_directas.length, 0);
    assert.strictEqual(partPostSust.nodos_catalogo.length, 0);
    assert.strictEqual(partPostSust.nodos_propuestas.length, 0);

    // Ejecutar saneamientoLinea6 (simula reinicio de PRODUCCION)
    const resSan = await ejecutarSaneamientoLinea6(client);
    assert.strictEqual(resSan.relaciones_custom_actualizadas, 0,
        'ejecutarSaneamientoLinea6 NO debe sobreescribir ingredientes_custom ya poblados');

    const up12Post = await client.query(`SELECT ingredientes_custom FROM public.articulos_produccion_externa_relacion WHERE id = 12`);
    const custom12 = Array.isArray(up12Post.rows[0]?.ingredientes_custom) ? up12Post.rows[0].ingredientes_custom : [];
    assert(!custom12.some(x => Number(x.ingrediente_id) === 59),
        'UP #12.ingredientes_custom NO debe volver a incluir a #59 tras ejecutarSaneamientoLinea6()');
    assert(custom12.some(x => Number(x.ingrediente_id) === 35),
        'UP #12.ingredientes_custom debe conservar a #35 tras ejecutarSaneamientoLinea6()');

    const partPostSan = await sustSvc.obtenerDondeParticipa(client, 59);
    const totalPostSan =
        partPostSan.mixes.length +
        partPostSan.recetas_bunker.length +
        partPostSan.ups_directas.length +
        partPostSan.nodos_catalogo.length +
        partPostSan.nodos_propuestas.length;
    assert.strictEqual(totalPostSan, 0,
        'donde-participa(59) debe devolver 0 participaciones totales tras ejecutarSaneamientoLinea6()');

    // Probar modo inicialización (seed) solo cuando ingredientes_custom está vacío: debe derivar desde receta_ingredientes (#35), jamás #59
    await client.query(`UPDATE public.articulos_produccion_externa_relacion SET ingredientes_custom = '[]'::jsonb WHERE id = 12`);
    const resSeed = await ejecutarSaneamientoLinea6(client);
    assert.strictEqual(resSeed.relaciones_custom_actualizadas, 1,
        'Solo si ingredientes_custom está vacío debe inicializarlo desde receta_ingredientes real');
    const up12Seed = await client.query(`SELECT ingredientes_custom FROM public.articulos_produccion_externa_relacion WHERE id = 12`);
    const customSeed = up12Seed.rows[0]?.ingredientes_custom || [];
    assert(customSeed.some(x => Number(x.ingrediente_id) === 35) && !customSeed.some(x => Number(x.ingrediente_id) === 59),
        'El seed vacío de UP #12 debe tomar #35 de receta_ingredientes y nunca volver a #59');

    console.log('   ✅ Persistencia post-sustitución y blindaje de saneamientoLinea6: OK (0 regresiones a #59)');
}

async function testFocoEstrictoAuditarIncidencia(client) {
    console.log('2) Probando auditarIncidenciaLineasNegocio sin contaminación por PRx10 ni hardcodes...');

    // Construir master realista post-sustitución leyendo las mismas consultas clave de /simulacion/inicializar
    const [ingsQ, compQ, recsQ, recIngQ, recArtQ, artsQ, upQ] = await Promise.all([
        client.query(`SELECT id, codigo, nombre, rol_ingrediente, articulo_vinculado_numero, costo_patron FROM public.ingredientes ORDER BY id`),
        client.query(`SELECT mix_id, ingrediente_id, cantidad FROM public.ingrediente_composicion`),
        client.query(`SELECT id, articulo_numero, articulo_sugerido_numero, descripcion FROM public.recetas`),
        client.query(`SELECT receta_id, ingrediente_id, cantidad, fase_produccion FROM public.receta_ingredientes`),
        client.query(`SELECT receta_id, articulo_numero FROM public.receta_articulos`),
        client.query(`
            SELECT ba.articulo_id, ba.descripcion, ba.descripcion_generada,
                   EXISTS (SELECT 1 FROM public.recetas r WHERE UPPER(BTRIM(r.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))) AS tiene_receta,
                   ba.es_pack, ba.pack_hijo_codigo
            FROM public.bunker_articulos ba
        `),
        client.query(`
            SELECT id, articulo_produccion_codigo, articulo_kilo_codigo, multiplicador_ingredientes,
                   ingredientes_custom, articulo_premezcla_codigo, ingrediente_espejo_id,
                   linea_negocio, insumos_fase_externa_json
            FROM public.articulos_produccion_externa_relacion
            WHERE UPPER(BTRIM(articulo_produccion_codigo)) <> UPPER(BTRIM(articulo_kilo_codigo))
            ORDER BY id
        `)
    ]);

    // Simular en RAM escenario exacto de Producción tras reemplazo #59 -> #35: ambos #35 y #59 vinculados a PRx10
    const ingredientes = ingsQ.rows.map(i => {
        if (Number(i.id) === 35 || Number(i.id) === 59) {
            return { ...i, articulo_vinculado_numero: 'PRx10', bunker_articulos: [{ codigo: 'PRx10', articulo_id: 'PRx10' }] };
        }
        return i;
    });

    const pizarraHtml = fs.readFileSync(path.join(__dirname, '../src/produccion/pages/pizarra-simulacion.html'), 'utf8');
    const bloqueAudit = extraerBloque(
        pizarraHtml,
        'function parsearListaJsonItemsPizarra(val)',
        'function filtrarArticulosDirectos()'
    );
    const bloqueIds = extraerBloque(
        pizarraHtml,
        'function obtenerIdsInsumosDeArticuloSeleccionado()',
        'function setFiltroMixesLDN3(modo)'
    );

    const mockDom = crearMockDomParaPizarra();
    const sandbox = {
        window: null,
        document: mockDom.document,
        contextoLDN: 1,
        articuloSeleccionadoId: null,
        granolaSeleccionadaLDN6: 'SOL',
        console,
        parseFloat,
        parseInt,
        Number,
        String,
        Boolean,
        Array,
        Set,
        Map,
        JSON,
        switchTab: () => {},
        recalcularCascada: () => {},
        actualizarPreciosDirectos: () => {},
        renderizarArticulosBunker: () => {},
        renderizarMixes: () => {},
        renderizarArticulosPuente: () => {},
        renderizarIngredientesSimples: () => {},
        renderizarTostaderosLDN4: () => {},
        renderizarBarritasLDN5: () => {},
        renderizarGranolasLDN6: () => {},
        actualizarBannerCambios: () => {},
        actualizarBadgesTimonLDN3: () => {},
        seleccionarArticulo: (artId) => {
            sandbox.articuloSeleccionadoId = artId;
            sandbox.window.articuloSeleccionadoId = artId;
            if (Number(sandbox.contextoLDN || 1) === 1) {
                sandbox.window.ingredienteSeleccionadoId = null;
                sandbox.window.ingredienteRaizTrazadoId = null;
                sandbox.window.ultimoIngredienteSeleccionadoId = null;
            }
            sandbox.window.auditarIncidenciaLineasNegocio(artId);
        }
    };
    sandbox.window = sandbox;
    sandbox.window.contextoLDN = 1;
    sandbox.window.tostaderosConfigsLDN4 = upQ.rows
        .filter(u => Number(u.linea_negocio) === 4)
        .map(u => ({
            up_codigo: u.articulo_produccion_codigo,
            ap_codigo: u.articulo_kilo_codigo,
            ing_id: u.ingrediente_espejo_id ? Number(u.ingrediente_espejo_id) : null,
            crudo_sku: null,
            titulo: u.articulo_kilo_codigo
        }));
    sandbox.window.pizarraSimulacionMaster = {
        ingredientes,
        composicionMix: compQ.rows,
        recetas: recsQ.rows,
        recetaIngredientes: recIngQ.rows,
        recetaArticulos: recArtQ.rows,
        articulosBunker: artsQ.rows,
        articulosProduccionExternaRelacion: upQ.rows
    };

    vm.createContext(sandbox);
    vm.runInContext(`${bloqueAudit}\n${bloqueIds}`, sandbox);

    // 2A) Foco estricto en #59 (que comparte PRx10 con #35, pero ya no está en mixes ni recetas ni UP #12)
    sandbox.window.ingredienteSeleccionadoId = 59;
    sandbox.window.articuloSeleccionadoId = null;
    const inc59 = sandbox.window.auditarIncidenciaLineasNegocio(null, 59);
    assert.deepStrictEqual(sandbox.window.targetIngIdsActivos, [59], 'targetIngIdsActivos debe contener exclusivamente [59]');
    assert.strictEqual(inc59[1].count, 1, 'LDN 1 debe contar el bulto vinculado PRx10 (= 1)');
    assert.strictEqual(inc59[2].count, 0, 'LDN 2 debe marcar 0 para #59 (sin contaminación de #35)');
    assert.strictEqual(inc59[3].count, 0, 'LDN 3 debe marcar 0 para #59 (sin contaminación de #35)');
    assert.strictEqual(inc59[4].count, 0, 'LDN 4 debe marcar 0 para #59');
    assert.strictEqual(inc59[5].count, 0, 'LDN 5 debe marcar 0 para #59');
    assert.strictEqual(inc59[6].count, 0, 'LDN 6 debe marcar 0 para #59 (0 hardcodes)');

    const pill59 = mockDom.elements.get('ldn-incidence-status-text').innerHTML;
    assert(pill59.includes('[ING #59]') && pill59.includes('Pasa Rubia 2') && pill59.includes('Vínculo: [PRx10]'),
        `Chip de foco puntual debe mostrar "[ING #59] Pasa Rubia 2 · Vínculo: [PRx10]", recibió: ${pill59}`);

    // Verificar cambio de contexto a LDN 2, 3 y 6 sin reinyectar PRx10 ni encender falsos badges
    sandbox.window.cambiarContextoLDN(2);
    assert.strictEqual(sandbox.window.articuloRaizTrazadoId, null, 'LDN 2 no debe setear articuloRaizTrazadoId = PRx10');
    assert.strictEqual(Number(mockDom.elements.get('ldn-btn-2').attributes['data-incidencia-count']), 0);
    sandbox.window.cambiarContextoLDN(3);
    assert.deepStrictEqual(Array.from(sandbox.window.obtenerIdsInsumosDeArticuloSeleccionado()), [59],
        'obtenerIdsInsumosDeArticuloSeleccionado en LDN 3 debe aislar [59]');
    assert.strictEqual(Number(mockDom.elements.get('ldn-btn-3').attributes['data-incidencia-count']), 0);
    sandbox.window.cambiarContextoLDN(6);
    assert.strictEqual(sandbox.window.ingredienteRaizTrazadoId, 59, 'LDN 6 debe conservar ingredienteRaizTrazadoId = 59');
    assert.strictEqual(Number(mockDom.elements.get('ldn-btn-6').attributes['data-incidencia-count']), 0,
        'LDN 6 debe permanecer en 0 aun al cambiar a la solapa LDN 6 desde foco #59');

    // 2B) Contraste: clic en Bulto PRx10 en LDN 1 SÍ debe expandir hermanos (#35 y #59) y encender LDN 2/3/6
    sandbox.window.cambiarContextoLDN(1);
    sandbox.window.ingredienteSeleccionadoId = null;
    const incPrx10 = sandbox.window.auditarIncidenciaLineasNegocio('PRx10', null);
    assert(sandbox.window.targetIngIdsActivos.includes(35) && sandbox.window.targetIngIdsActivos.includes(59),
        'Foco Bulto LDN 1 sobre PRx10 sí debe reunir #35 y #59');
    assert.strictEqual(incPrx10[1].count, 1);
    assert(incPrx10[2].count > 0 && incPrx10[3].count > 0 && incPrx10[6].count >= 1,
        'Foco Bulto PRx10 debe encender LDN 2, LDN 3 y LDN 6 por #35');

    // 2C) Contraste: foco puntual en #35 (enfriando #59, encendiendo #35 en vivo sin hardcodes)
    const inc35 = sandbox.window.auditarIncidenciaLineasNegocio(null, 35);
    assert.deepStrictEqual(sandbox.window.targetIngIdsActivos, [35]);
    assert.strictEqual(inc35[1].count, 1);
    assert(inc35[2].count > 0 && inc35[3].count > 0 && inc35[6].count === 1,
        `Foco puntual #35 debe detectar LDN 2 (>0), LDN 3 (>0) y LDN 6 (=1 Grana Sol), obtuvo: ${JSON.stringify(inc35)}`);

    // 2D) Validar LDN 5 dinámicamente con Miel (#136) vs ingrediente ajeno (#60)
    const inc136 = sandbox.window.auditarIncidenciaLineasNegocio(null, 136);
    assert(inc136[5].count >= 1, 'LDN 5 debe detectar dinámicamente #136 Miel desde articulosProduccionExternaRelacion.insumos_fase_externa_json');
    assert(inc136[6].count >= 1, 'LDN 6 debe detectar dinámicamente #136 Miel');

    const inc60 = sandbox.window.auditarIncidenciaLineasNegocio(null, 60);
    assert.strictEqual(inc60[5].count, 0, '#60 Pasa de Uva Negra no debe encender LDN 5');
    assert.strictEqual(inc60[6].count, 0, '#60 Pasa de Uva Negra no debe encender LDN 6');

    console.log('   ✅ Foco estricto por ingrediente y auditoría LDN 1..6 sin hardcodes: OK');
}

async function testModalSinJergaJsonb(client) {
    console.log('3) Probando etiquetas legibles y 0 jerga JSONB en modalSustitucionIngrediente.js...');
    const modalPath = path.join(__dirname, '../src/produccion/js/components/modalSustitucionIngrediente.js');
    const modalCode = fs.readFileSync(modalPath, 'utf8');

    // Verificación estática en UI del modal y cache-busters
    assert(!/jsonb/i.test(modalCode), 'modalSustitucionIngrediente.js no debe contener jerga "JSONB"');
    const pizarraHtmlCb = fs.readFileSync(path.join(__dirname, '../src/produccion/pages/pizarra-simulacion.html'), 'utf8');
    const ingHtmlCb = fs.readFileSync(path.join(__dirname, '../src/produccion/pages/ingredientes.html'), 'utf8');
    assert(pizarraHtmlCb.includes('/js/components/accordion-ldn1.js?v=20261129_foco_ingrediente_up_l6'),
        'pizarra-simulacion.html debe tener cache-buster actualizado de accordion-ldn1.js');
    assert(pizarraHtmlCb.includes('/js/components/modalSustitucionIngrediente.js?v=20261129_foco_ingrediente_up_l6'),
        'pizarra-simulacion.html debe tener cache-buster actualizado de modalSustitucionIngrediente.js');
    assert(ingHtmlCb.includes('/js/components/modalSustitucionIngrediente.js?v=20261129_foco_ingrediente_up_l6'),
        'ingredientes.html debe tener cache-buster actualizado de modalSustitucionIngrediente.js');

    // Simular respuesta de donde-participa donde UP #12 aparece en ups_directas Y otro caso en up_sync
    const partMock = {
        ok: true,
        ingrediente: {
            id: 59,
            nombre: 'Pasa Rubia 2',
            costo_patron: 4500,
            stock_actual: 10,
            unidad_medida: 'Kilo',
            articulo_vinculado_numero: 'PRx10'
        },
        mixes: [],
        recetas_bunker: [
            {
                receta_ingrediente_id: 474,
                receta_id: 136,
                articulo_numero: 'GSGNFX1',
                descripcion_generada: 'PROD AP Externo Grana sol x 1kg',
                ldn: 'LDN_6',
                ldn_tag: 'LDN 6',
                cantidad: 0.125,
                fase_produccion: 'interna',
                up_sync: {
                    up_relacion_id: 12,
                    linea_negocio: 6,
                    articulo_produccion_codigo: 'GSGN',
                    articulo_kilo_codigo: 'GSGNFX1',
                    ingrediente_espejo_nombre: 'Grana Sol',
                    descripcion_generada: 'PROD AP Externo Grana sol x 1kg'
                }
            }
        ],
        ups_directas: [
            {
                up_relacion_id: 12,
                linea_negocio: 6,
                articulo_produccion_codigo: 'GSGN',
                articulo_kilo_codigo: 'GSGNFX1',
                ingrediente_espejo_id: 131,
                ingrediente_espejo_nombre: 'Grana Sol',
                descripcion_generada: 'PROD AP Externo Grana sol x 1kg',
                nombre_legible: 'Grana Sol',
                en_ingredientes_custom: [{ cantidad: 0.125, unidad_medida: 'Kilo', fase_produccion: 'interna' }],
                en_insumos_fase_externa: []
            }
        ],
        nodos_catalogo: [],
        nodos_propuestas: []
    };

    const bodyEl = { id: 'sust-rec-body', innerHTML: '' };
    const overlayEl = { id: 'modal-sustitucion-ingrediente', style: { display: 'none' }, innerHTML: '' };
    const sandbox = {
        window: null,
        document: {
            activeElement: null,
            body: { appendChild: () => {} },
            createElement: () => ({ id: '', style: {}, innerHTML: '' }),
            getElementById: (id) => (id === 'sust-rec-body' ? bodyEl : (id === 'modal-sustitucion-ingrediente' ? overlayEl : null))
        },
        fetch: async (url) => {
            if (String(url).includes('/donde-participa')) {
                return { ok: true, json: async () => partMock };
            }
            if (String(url).includes('/api/produccion/ingredientes')) {
                return { ok: true, json: async () => [{ id: 35, nombre: 'Pasa Rubia', costo_patron: 4625, stock_actual: 20 }] };
            }
            return { ok: true, json: async () => ({ ok: true }) };
        },
        console,
        Number,
        String,
        Boolean,
        Array,
        Set,
        Map,
        encodeURIComponent
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(modalCode, sandbox);

    await sandbox.window.abrirModalSustitucionIngrediente(59);

    assert(!/jsonb/i.test(bodyEl.innerHTML), `HTML renderizado del modal NO debe mostrar "JSONB": ${bodyEl.innerHTML}`);
    assert(bodyEl.innerHTML.includes('Unidades Productivas Externas (1)'),
        'El encabezado debe mostrar "Unidades Productivas Externas (1)"');
    assert(bodyEl.innerHTML.includes('LDN 6 · Grana Sol'),
        'La fila UP debe mostrar "LDN 6 · Grana Sol"');
    assert(bodyEl.innerHTML.includes('[GSGNFX1]') && bodyEl.innerHTML.includes('PROD AP Externo Grana sol x 1kg'),
        'La fila UP debe mostrar el SKU y descripción oficial legible de Grana Sol');
    assert(bodyEl.innerHTML.includes('Vinculada a UP #12 (Grana Sol · GSGN)'),
        'El badge de receta debe mostrar "Vinculada a UP #12 (Grana Sol · GSGN)"');

    // Verificar además enriquecimiento real de obtenerDondeParticipa en PostgreSQL
    const partReal = await sustSvc.obtenerDondeParticipa(client, 59);
    const itemUp = (partReal.recetas_bunker || []).find(r => r.up_sync && Number(r.up_sync.up_relacion_id) === 12)?.up_sync
        || (partReal.ups_directas || []).find(u => Number(u.up_relacion_id) === 12);
    assert(itemUp && itemUp.ingrediente_espejo_nombre === 'Grana Sol' && itemUp.descripcion_generada,
        'obtenerDondeParticipa real en BD debe enriquecer UP #12 con ingrediente_espejo_nombre y descripcion_generada');

    console.log('   ✅ Modal Dónde participa sin jerga JSONB y con nombres legibles: OK');
}

async function main() {
    console.log('🧪 Iniciando verificación integral de Foco Estricto Ingrediente, Saneamiento L6 y UI sin Jerga...');
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await testModalSinJergaJsonb(client);
        await testPersistenciaSaneamientoLinea6(client);
        await testFocoEstrictoAuditarIncidencia(client);
        console.log('🎉 TODAS LAS VERIFICACIONES SUPERADAS (ROLLBACK limpio sin modificar etiquetas_pruebas).');
    } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
        await pool.end();
    }
}

main().catch((err) => {
    console.error('❌ Falló verificarFocoIngredienteYSaneamientoL6:', err);
    process.exit(1);
});
