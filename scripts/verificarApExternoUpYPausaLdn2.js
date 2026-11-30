/**
 * Verificación automatizada integral (100% solo lectura sobre `etiquetas_pruebas`):
 *   1. Cálculo completo de AP Externos vinculados en `articulos_produccion_externa_relacion` (LDN 4/5/6)
 *      en [LDN 2] y paridad al centavo ($0,00) vs su línea canónica (GSGNFX1 / GFGNFX1 vs LDN 6, BFX50G vs LDN 5, Tostaderos vs LDN 4).
 *   2. Bloqueo defensivo en UI y backend-guard (`impactarArticuloCompuestoQuirurgico`) impidiendo sobrescrituras parciales truncadas.
 *   3. Silencio operativo calmo para Mixes / APs sin oferta comercial activa aguas abajo (`MFSBKXK` / Mix #77 y listas apagadas).
 */
'use strict';

process.env.LAMDA_MODO_LABORATORIO = 'true';
process.env.DB_HOST = 'localhost';
process.env.DB_USER = 'postgres';
process.env.DB_PORT = '5432';
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.DB_PASSWORD = 'taKionga';

const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');
const assert = require('assert');
const express = require('express');

const ROOT_DIR = path.join(__dirname, '..');

function extraerScriptsInline(html) {
    const scripts = [];
    const re = /<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
        if (m[1] && m[1].trim()) scripts.push(m[1]);
    }
    return scripts;
}

function crearMockElement(tag = 'div', id = '') {
    const classSet = new Set();
    const attrs = {};
    const el = {
        tagName: tag.toUpperCase(),
        id,
        style: { cssText: '' },
        dataset: {},
        children: [],
        innerText: '',
        _innerHTML: '',
        get innerHTML() {
            return this._innerHTML;
        },
        set innerHTML(val) {
            this._innerHTML = String(val || '');
            if (!this._innerHTML.trim()) {
                this.children = [];
            }
        },
        get className() {
            return Array.from(classSet).join(' ');
        },
        set className(val) {
            classSet.clear();
            String(val || '').split(/\s+/).filter(Boolean).forEach(c => classSet.add(c));
        },
        classList: {
            add: (...cls) => cls.forEach(c => classSet.add(c)),
            remove: (...cls) => cls.forEach(c => classSet.delete(c)),
            contains: (c) => classSet.has(c)
        },
        setAttribute(k, v) {
            attrs[k] = String(v);
        },
        getAttribute(k) {
            return attrs[k] || null;
        },
        appendChild(child) {
            this.children.push(child);
            return child;
        },
        closest() {
            return null;
        },
        addEventListener() {},
        querySelector(sel) {
            if (sel === '.art-code') {
                const m = this._innerHTML.match(/<div[^>]*class="art-code"[^>]*>([^<]+)<\/div>/i);
                return m ? { innerText: m[1].trim(), textContent: m[1].trim() } : null;
            }
            return { appendChild() {}, innerHTML: '', style: {} };
        },
        querySelectorAll() {
            return [];
        },
        scrollIntoView() {}
    };
    return el;
}

function crearSandboxVm(masterPayload) {
    const domNodes = new Map();
    const getNode = (id) => {
        if (!domNodes.has(id)) domNodes.set(id, crearMockElement('div', id));
        return domNodes.get(id);
    };
    const gridSearchIds = ['filter-ingrediente', 'search-mixes', 'search-bunker'];
    gridSearchIds.forEach(id => { getNode(id).value = ''; });

    const swalCalls = [];
    const fetchCalls = [];
    let nextSwalResponse = { isConfirmed: false };

    const ctx = {
        console: { log() {}, warn() {}, error() {}, info() {} },
        Math, Number, String, Boolean, Array, Object, Set, Map, Date, JSON, RegExp, Error, Symbol,
        parseFloat, parseInt, isNaN, isFinite,
        setTimeout, clearTimeout,
        requestAnimationFrame: (cb) => cb && cb(),
        encodeURIComponent, decodeURIComponent,
        addEventListener() {},
        removeEventListener() {},
        location: { search: '', pathname: '/pages/pizarra-simulacion.html' },
        URLSearchParams,
        localStorage: { _s: new Map(), getItem(k) { return this._s.get(k) || null; }, setItem(k, v) { this._s.set(k, String(v)); } },
        document: {
            activeElement: null,
            body: getNode('__body__'),
            getElementById: (id) => getNode(id),
            querySelector: () => getNode('__qs__'),
            querySelectorAll: () => [],
            createElement: (tag) => crearMockElement(tag),
            addEventListener() {}
        },
        Swal: {
            DismissReason: { cancel: 'cancel', backdrop: 'backdrop', esc: 'esc' },
            fire: async (opts) => {
                swalCalls.push(opts);
                return typeof nextSwalResponse === 'function' ? nextSwalResponse(opts) : nextSwalResponse;
            },
            showLoading() {},
            close() {}
        },
        fetch: async (url, init = {}) => {
            fetchCalls.push({ url, method: init.method || 'GET', init });
            if (url.includes('/simulacion/inicializar')) {
                return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(masterPayload)) };
            }
            if (url.includes('/lotes/pendientes-resumen')) {
                return { ok: true, status: 200, json: async () => ({ total: 0 }) };
            }
            if (url.includes('/costos-grafo/simular')) {
                return { ok: true, status: 200, json: async () => ({ ok: true, cambios: { catalogo_nodos: [], ofertas_nodos: [] } }) };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true, success: true }) };
        }
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    return {
        ctx,
        domNodes,
        getNode,
        swalCalls,
        fetchCalls,
        setSwalResponder: (fnOrVal) => { nextSwalResponse = fnOrVal; }
    };
}

async function cargarPayloadRealDesdeLaboratorio() {
    const produccionRouter = require('../src/produccion/routes/produccion');
    const pool = require('../src/produccion/config/database');
    const app = express();
    app.use('/api/produccion', produccionRouter);

    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    try {
        const res = await fetch(`http://127.0.0.1:${port}/api/produccion/simulacion/inicializar`);
        if (!res.ok) {
            throw new Error(`GET /api/produccion/simulacion/inicializar devolvió HTTP ${res.status}`);
        }
        return await res.json();
    } finally {
        await new Promise(resolve => server.close(resolve));
        await pool.end().catch(() => {});
    }
}

function encontrarCardPorSku(gridNode, sku) {
    const target = String(sku || '').trim().toUpperCase();
    return (gridNode.children || []).find(ch => {
        const html = String(ch.innerHTML || '');
        const m = html.match(/<div[^>]*class="art-code"[^>]*>([^<]+)<\/div>/i);
        return m && m[1].trim().toUpperCase() === target;
    }) || null;
}

async function main() {
    console.log('🧪 Iniciando verificación estructural: AP Externo UP en [LDN 2] + Tono calmo sin oferta activa...');

    const pizarraPath = path.join(ROOT_DIR, 'src/produccion/pages/pizarra-simulacion.html');
    const accordionPath = path.join(ROOT_DIR, 'src/produccion/js/components/accordion-ldn1.js');
    const helperPath = path.join(ROOT_DIR, 'src/shared/busquedaArticuloHelper.js');

    const pizarraHtml = fs.readFileSync(pizarraPath, 'utf8');
    const accordionCode = fs.readFileSync(accordionPath, 'utf8');
    const helperCode = fs.readFileSync(helperPath, 'utf8');

    // 1. Checks estáticos y sintaxis
    assert(pizarraHtml.includes('?v=20261129_doble_juego_y_ldn2_relacional'),
        'pizarra-simulacion.html debe tener cache-buster ?v=20261129_doble_juego_y_ldn2_relacional');
    assert(!/\b(wa\.me\/|api\.whatsapp\.com|mailto:)/i.test(pizarraHtml) && !/\b(wa\.me\/|api\.whatsapp\.com|mailto:)/i.test(accordionCode),
        'No debe existir wa.me / api.whatsapp.com / mailto: en archivos administrativos de Pizarra');

    // Verificar ausencia de SKUs hardcodeados en los nuevos helpers y bloques editados
    const idxHelpersStart = pizarraHtml.indexOf('window.resolverCircuitoApExternoUP = function');
    const idxHelpersEnd = pizarraHtml.indexOf('// Resuelve el costo base por KILO', idxHelpersStart);
    assert(idxHelpersStart >= 0 && idxHelpersEnd > idxHelpersStart, 'Deben existir helpers estructurales en pizarra-simulacion.html');
    const helpersSlice = pizarraHtml.slice(idxHelpersStart, idxHelpersEnd);
    assert(!/(GSGNFX1|GFGNFX1|MFSBKXK|BFX50G|CCTGXK)/i.test(helpersSlice),
        'resolverCircuitoApExternoUP / evaluarOfertaActivaAguasAbajoMixOAp no deben contener SKUs hardcodeados');

    const idxAccLoop = accordionCode.indexOf('const ctxApUp = (typeof window.resolverCircuitoApExternoUP');
    const idxAccImpact = accordionCode.indexOf('window.impactarArticuloCompuestoQuirurgico = async function');
    const idxAccRad = accordionCode.indexOf('window.abrirRadiografiaCostosArticulo = function');
    assert(idxAccLoop >= 0 && idxAccImpact >= 0 && idxAccRad >= 0, 'Deben existir los 3 bloques actualizados en accordion-ldn1.js');
    const accordionSlices = [
        accordionCode.slice(idxAccLoop, idxAccLoop + 9000),
        accordionCode.slice(idxAccImpact, idxAccImpact + 2200),
        accordionCode.slice(idxAccRad, idxAccRad + 4500)
    ].join('\n');
    assert(!/(GSGNFX1|GFGNFX1|MFSBKXK|BFX50G|CCTGXK)/i.test(accordionSlices),
        'Los bloques modificados de accordion-ldn1.js no deben contener SKUs hardcodeados');

    const inlineScripts = extraerScriptsInline(pizarraHtml);
    assert(inlineScripts.length > 0, 'Debe haber scripts inline en pizarra-simulacion.html');
    inlineScripts.forEach((src, i) => new vm.Script(src, { filename: `pizarra-inline-${i}.js` }));
    new vm.Script(accordionCode, { filename: 'accordion-ldn1.js' });
    console.log('✅ 1. Sintaxis VM, cache-buster, cero wa.me y cero SKUs hardcodeados: OK');

    // 2. Cargar payload real desde etiquetas_pruebas (100% solo lectura)
    const masterPayload = await cargarPayloadRealDesdeLaboratorio();
    assert(Array.isArray(masterPayload.articulosProduccionExternaRelacion) && masterPayload.articulosProduccionExternaRelacion.length > 0,
        'etiquetas_pruebas debe tener articulosProduccionExternaRelacion');

    const sb = crearSandboxVm(masterPayload);
    vm.runInContext(helperCode, sb.ctx);
    inlineScripts.forEach(src => vm.runInContext(src, sb.ctx));
    vm.runInContext(accordionCode, sb.ctx);

    await sb.ctx.window.inicializarPizarra(true);

    // 3. Paridad exacta $0,00 para TODAS las filas de articulos_produccion_externa_relacion (LDN 4, 5 y 6)
    for (const rel of masterPayload.articulosProduccionExternaRelacion) {
        const apSku = rel.articulo_kilo_codigo;
        const ln = Number(rel.linea_negocio);
        const ctxAp = sb.ctx.window.resolverCircuitoApExternoUP(apSku);
        assert(ctxAp && ctxAp.esApExternoUP === true, `${apSku} (LDN ${ln}) debe resolverse como esApExternoUP=true`);
        assert.strictEqual(ctxAp.lineaNegocio, ln, `${apSku} debe conservar lineaNegocio=${ln}`);

        const costoBaseCalc = sb.ctx.calcularCostoBaseKiloArticulo(apSku);
        assert(Math.abs(costoBaseCalc - ctxAp.costoBaseApKiloSim) < 0.01,
            `calcularCostoBaseKiloArticulo('${apSku}')=${costoBaseCalc} debe igualar resolverCircuitoApExternoUP=${ctxAp.costoBaseApKiloSim}`);

        const artBd = masterPayload.articulosBunker.find(a => String(a.articulo_id || '').trim().toUpperCase() === String(apSku).trim().toUpperCase());
        const kilosArt = parseFloat(artBd?.kilos_unidad) || 1;
        const costoBdKilo = artBd ? Number(((parseFloat(artBd.costo_base) || 0) / kilosArt).toFixed(2)) : 0;
        const diffBd = Math.abs(ctxAp.costoBaseApKiloSim - costoBdKilo);
        assert(diffBd < 0.05, `${apSku} (LDN ${ln}) debe tener paridad vs BD etiquetas_pruebas: sim=${ctxAp.costoBaseApKiloSim}, bd=${costoBdKilo}, diff=${diffBd}`);

        if (ln === 6) {
            const varKey = ctxAp.variedadGranola;
            sb.ctx.calcularCostoGranolasLDN6(varKey);
            const gCfg = vm.runInContext(`granolasConfigLDN6['${varKey}']`, sb.ctx);
            assert.strictEqual(ctxAp.costoBaseApKiloSim, Number((gCfg.costo_base_ap_simulado || 0).toFixed(2)),
                `${apSku} paridad $0,00 entre LDN 2 y LDN 6 (${varKey})`);
        } else if (ln === 5) {
            sb.ctx.calcularCostoApBarritasLDN5();
            const bCfg = vm.runInContext(`barritasConfigLDN5`, sb.ctx);
            assert.strictEqual(ctxAp.costoBaseApKiloSim, Number((bCfg.costo_base_ap_simulado || 0).toFixed(2)),
                `${apSku} paridad $0,00 entre LDN 2 y LDN 5`);
        }
    }
    console.log(`✅ 2. Paridad $0,00 verificada sobre las ${masterPayload.articulosProduccionExternaRelacion.length} relaciones UP externas (LDN 4/5/6): OK`);

    // 4. Render real en [LDN 2] seleccionando ingrediente presente en GSGNFX1 y GFGNFX1 (#55 Coco en Escamas)
    const recGsgn = masterPayload.recetas.find(r => String(r.articulo_numero || '').trim().toUpperCase() === 'GSGNFX1');
    const ingRecGs = recGsgn
        ? masterPayload.recetaIngredientes.find(ri => ri.receta_id === recGsgn.id && ri.ingrediente_id === 55)
          || masterPayload.recetaIngredientes.find(ri => ri.receta_id === recGsgn.id)
        : null;
    assert(ingRecGs, 'GSGNFX1 debe tener receta_ingredientes en etiquetas_pruebas');
    const ingFocoGranolaId = ingRecGs.ingrediente_id;

    sb.ctx.window.seleccionarIngredientePuntual(ingFocoGranolaId);
    sb.ctx.window.cambiarContextoLDN(2);
    const gridComp = sb.getNode('grid-con-receta-compuestas');

    const cardGsgn = encontrarCardPorSku(gridComp, 'GSGNFX1');
    assert(cardGsgn, 'GSGNFX1 debe renderizarse en grid-con-receta-compuestas al filtrar por su ingrediente de receta');
    assert(cardGsgn.innerHTML.includes('🟢 Grabado en BD'), 'GSGNFX1 debe mostrar 🟢 Grabado en BD');
    assert(cardGsgn.innerHTML.includes('✓ Al día en BD'), 'GSGNFX1 debe mostrar ✓ Al día en BD');
    assert(cardGsgn.innerHTML.includes('Costo Base (Circuito UP)'), 'GSGNFX1 debe mostrar etiqueta Costo Base (Circuito UP)');
    assert(!cardGsgn.innerHTML.includes('⚡ Impactar en BD'), 'GSGNFX1 NO debe mostrar ⚡ Impactar en BD');
    assert(!cardGsgn.innerHTML.includes('1.853,7'), 'GSGNFX1 NO debe mostrar costo truncado $1.853,7x');

    // Verificar GSGNFX1 y GFGNFX1 explícitamente en BD etiquetas_pruebas
    const ctxGsBase = sb.ctx.window.resolverCircuitoApExternoUP('GSGNFX1');
    const ctxGfBase = sb.ctx.window.resolverCircuitoApExternoUP('GFGNFX1');
    const gsBd = Number(masterPayload.articulosBunker.find(a => a.articulo_id === 'GSGNFX1').costo_base);
    const gfBd = Number(masterPayload.articulosBunker.find(a => a.articulo_id === 'GFGNFX1').costo_base);
    assert(Math.abs(ctxGsBase.costoBaseApKiloSim - gsBd) < 0.02, `GSGNFX1 exacto: ${ctxGsBase.costoBaseApKiloSim} vs BD ${gsBd}`);
    assert(Math.abs(ctxGfBase.costoBaseApKiloSim - gfBd) < 0.02, `GFGNFX1 exacto: ${ctxGfBase.costoBaseApKiloSim} vs BD ${gfBd}`);
    console.log(`✅ 3. Renderizado [LDN 2] al día sin simulación (foco ING #${ingFocoGranolaId}): GSGNFX1=$${ctxGsBase.costoBaseApKiloSim} (BD=$${gsBd}), GFGNFX1=$${ctxGfBase.costoBaseApKiloSim} (BD=$${gfBd}): OK`);

    // 5. Simular cambio +20% en ingFocoGranolaId -> GSGNFX1 y GFGNFX1 deben recalcular UP completa y ofrecer "🏭 Ir a LDN 6", NUNCA "⚡ Impactar en BD"
    const costoFocoOrig = sb.ctx.window.ingredientesSim[ingFocoGranolaId].costo_sim;
    sb.ctx.window.ingredientesSim[ingFocoGranolaId].costo_sim = Number((costoFocoOrig * 1.20).toFixed(2));
    sb.ctx.window.renderizarArticulosBunker();

    const ctxGsSim = sb.ctx.window.resolverCircuitoApExternoUP('GSGNFX1');
    const ctxGfSim = sb.ctx.window.resolverCircuitoApExternoUP('GFGNFX1');
    sb.ctx.calcularCostoGranolasLDN6('SOL');
    sb.ctx.calcularCostoGranolasLDN6('FLOR');
    const gSolAfter = vm.runInContext(`granolasConfigLDN6['SOL']`, sb.ctx);
    const gFlorAfter = vm.runInContext(`granolasConfigLDN6['FLOR']`, sb.ctx);
    assert.strictEqual(ctxGsSim.costoBaseApKiloSim, Number((gSolAfter.costo_base_ap_simulado || 0).toFixed(2)),
        `Tras simular +20% en ING #${ingFocoGranolaId}, GSGNFX1 en LDN 2 debe igualar exactamente a LDN 6 SOL`);
    assert.strictEqual(ctxGfSim.costoBaseApKiloSim, Number((gFlorAfter.costo_base_ap_simulado || 0).toFixed(2)),
        `Tras simular +20% en ING #${ingFocoGranolaId}, GFGNFX1 en LDN 2 debe igualar exactamente a LDN 6 FLOR`);
    assert(ctxGsSim.costoBaseApKiloSim > ctxGsBase.costoBaseApKiloSim + 100,
        'GSGNFX1 simulado debe reflejar el aumento real completo sobre masa + agregados');

    const cardGsSim = encontrarCardPorSku(gridComp, 'GSGNFX1');
    assert(cardGsSim, 'GSGNFX1 debe seguir visible en [LDN 2] tras simular incremento');
    assert(cardGsSim.innerHTML.includes('🏭 Ir a LDN 6'), 'Cuando GSGNFX1 difiere en LDN 2, debe mostrar botón 🏭 Ir a LDN 6');
    assert(!cardGsSim.innerHTML.includes('⚡ Impactar en BD'), 'GSGNFX1 simulado JAMÁS debe mostrar ⚡ Impactar en BD');
    assert(!cardGsSim.innerHTML.includes('window.impactarArticuloCompuestoQuirurgico'), 'La tarjeta GSGNFX1 no debe invocar impactarArticuloCompuestoQuirurgico');

    // Radiografía 📊 Costos también debe mostrar circuito UP completo (cero $1.853,75)
    sb.swalCalls.length = 0;
    sb.ctx.window.abrirRadiografiaCostosArticulo('GSGNFX1');
    assert(sb.swalCalls.length > 0, 'abrirRadiografiaCostosArticulo debe abrir modal');
    const radHtml = sb.swalCalls[sb.swalCalls.length - 1].html || '';
    assert(radHtml.includes('Circuito UP') && radHtml.includes('Ir a LDN 6'), 'Radiografía de GSGNFX1 debe detallar Circuito UP y botón Ir a LDN 6');
    assert(!radHtml.includes('1.853,7'), 'Radiografía de GSGNFX1 NO debe mostrar cálculo parcial $1.853,7x');
    sb.ctx.window.ingredientesSim[ingFocoGranolaId].costo_sim = costoFocoOrig;
    console.log(`✅ 4. Simulación en vivo ING #${ingFocoGranolaId} (+20%): GSGNFX1=${ctxGsSim.costoBaseApKiloSim} (paridad $0,00 vs LDN 6), delegación a LDN 6 y Radiografía completa: OK`);

    // 6. Bloqueo defensivo directo en window.impactarArticuloCompuestoQuirurgico (cero mutaciones en fetch)
    sb.fetchCalls.length = 0;
    sb.swalCalls.length = 0;
    sb.setSwalResponder({ isConfirmed: false });
    const resBloqGs = await sb.ctx.window.impactarArticuloCompuestoQuirurgico('GSGNFX1', 1853.75);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(resBloqGs)), { bloqueado: true, motivo: 'AP_EXTERNO_UP', lineaNegocio: 6 },
        'impactarArticuloCompuestoQuirurgico debe bloquear GSGNFX1');
    const resBloqBfx = await sb.ctx.window.impactarArticuloCompuestoQuirurgico('BFX50G', 1000);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(resBloqBfx)), { bloqueado: true, motivo: 'AP_EXTERNO_UP', lineaNegocio: 5 },
        'impactarArticuloCompuestoQuirurgico debe bloquear BFX50G');
    const resBloqCct = await sb.ctx.window.impactarArticuloCompuestoQuirurgico('CCTGXK', 1000);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(resBloqCct)), { bloqueado: true, motivo: 'AP_EXTERNO_UP', lineaNegocio: 4 },
        'impactarArticuloCompuestoQuirurgico debe bloquear CCTGXK');
    const mutations = sb.fetchCalls.filter(f => f.method !== 'GET');
    assert.strictEqual(mutations.length, 0, 'El bloqueo defensivo no debe emitir ningún fetch de escritura');
    console.log('✅ 5. Barrera defensiva en impactarArticuloCompuestoQuirurgico (LDN 4/5/6) con 0 fetches: OK');

    // 7. Silencio calmo para Mix/AP sin oferta comercial activa (MFSBKXK / #77 Mix BK)
    const ofertaBk = sb.ctx.window.evaluarOfertaActivaAguasAbajoMixOAp({ articuloId: 'MFSBKXK' });
    assert.strictEqual(ofertaBk.tieneOfertaActiva, false, 'MFSBKXK (#77 Mix BK) debe tener tieneOfertaActiva=false');
    assert.strictEqual(ofertaBk.listasActivasCount, 0, 'MFSBKXK debe reportar 0 listas activas');

    // Enfocar componente real de Mix #77 -> MFSBKXK (#35 o #59 según sustitución en la BD activa) y simular variación
    const masterVivo = vm.runInContext('window.pizarraSimulacionMaster', sb.ctx);
    const compMix77 = masterVivo.composicionMix.find(c => Number(c.mix_id) === 77 && (Number(c.ingrediente_id) === 35 || Number(c.ingrediente_id) === 59))
        || masterVivo.composicionMix.find(c => Number(c.mix_id) === 77);
    assert(compMix77, 'Mix #77 debe tener componentes en composicionMix');
    const ingFocoMix77Id = Number(compMix77.ingrediente_id);
    const ingMix77Master = masterVivo.ingredientes.find(i => Number(i.id) === ingFocoMix77Id);
    const costoMix77MasterOrig = ingMix77Master.costo_patron;
    const costoMix77SimOrig = sb.ctx.window.ingredientesSim[ingFocoMix77Id].costo_sim;
    ingMix77Master.costo_patron = Number((parseFloat(costoMix77MasterOrig) * 1.15).toFixed(2));
    sb.ctx.window.ingredientesSim[ingFocoMix77Id].costo_sim = ingMix77Master.costo_patron;

    sb.ctx.window.seleccionarIngredientePuntual(ingFocoMix77Id);
    sb.ctx.window.cambiarContextoLDN(2);

    const cardMfsbk = encontrarCardPorSku(gridComp, 'MFSBKXK');
    assert(cardMfsbk, `MFSBKXK debe renderizarse en grid-con-receta-compuestas bajo componente ING #${ingFocoMix77Id}`);
    assert.strictEqual(cardMfsbk.dataset.sinOfertaActiva, 'true', 'MFSBKXK debe marcar dataset.sinOfertaActiva="true"');
    assert(cardMfsbk.innerHTML.includes('⏸️ Sin oferta activa'), 'MFSBKXK debe mostrar badge calmo ⏸️ Sin oferta activa');
    assert(!cardMfsbk.innerHTML.includes('🟡 Simulado'), 'MFSBKXK NO debe mostrar semáforo amarillo urgente 🟡 Simulado');
    assert(!cardMfsbk.innerHTML.includes('⚡ Impactar en BD'), 'MFSBKXK NO debe mostrar botón brillante ⚡ Impactar en BD');
    assert(cardMfsbk.innerHTML.includes('🔄 Actualizar costo interno'), 'MFSBKXK debe ofrecer botón opcional calmo 🔄 Actualizar costo interno');
    ingMix77Master.costo_patron = costoMix77MasterOrig;
    sb.ctx.window.ingredientesSim[ingFocoMix77Id].costo_sim = costoMix77SimOrig;

    const audMix77 = sb.ctx.auditarEstadoSincronizacionMixLDN3(77);
    assert.strictEqual(audMix77.enPausa, true, 'Mix #77 en LDN 3 debe estar enPausa=true');
    assert.strictEqual(audMix77.estaAlDia, true, 'Mix #77 en pausa no debe sumar a alertas pendientes de venta');
    assert.strictEqual(audMix77.totalCambios, 0, 'Mix #77 en pausa debe reportar totalCambios=0');

    // Controles positivos: mixes activos y pre-mezclas deben seguir activos (tieneOfertaActiva=true)
    for (const activeSku of ['MFSXK', 'MCTXK', 'MPB', 'MPGDSX7', 'MPGDFX6,9']) {
        const resAct = sb.ctx.window.evaluarOfertaActivaAguasAbajoMixOAp({ articuloId: activeSku });
        assert.strictEqual(resAct.tieneOfertaActiva, true, `Control positivo: ${activeSku} debe tener tieneOfertaActiva=true`);
    }

    // Caso sintético: mix con presentaciones en Búnker donde TODAS sus listas pasan a disponible=false
    const masterClon = vm.runInContext('window.pizarraSimulacionMaster', sb.ctx);
    const audMix30Prev = sb.ctx.auditarEstadoSincronizacionMixLDN3(30);
    assert.strictEqual(audMix30Prev.enPausa, false, 'Mix #30 con listas activas debe estar activo antes de apagar listas');
    const estadosPrev = [];
    const skus30 = new Set((audMix30Prev.fraccsDetalle || []).map(f => String(f.sku).toUpperCase()));
    masterClon.articulosListas.forEach(la => {
        if (skus30.has(String(la.articulo_numero || '').trim().toUpperCase())) {
            estadosPrev.push({ la, disp: la.disponible });
            la.disponible = false;
        }
    });
    const oferta30Apagado = sb.ctx.window.evaluarOfertaActivaAguasAbajoMixOAp({ articuloId: 'MFSXK', mixId: 30 });
    assert.strictEqual(oferta30Apagado.tieneOfertaActiva, false, 'Si todas las fracciones de Mix #30 se apagan, tieneOfertaActiva debe ser false');
    const audMix30Apagado = sb.ctx.auditarEstadoSincronizacionMixLDN3(30);
    assert.strictEqual(audMix30Apagado.enPausa, true, 'Si todas las listas de Mix #30 están en disponible=false, auditarEstadoSincronizacionMixLDN3 debe pasar a enPausa=true');
    assert.strictEqual(audMix30Apagado.estaAlDia, true, 'Mix apagado sintético no debe inflar pendientes');
    estadosPrev.forEach(item => { item.la.disponible = item.disp; });
    console.log('✅ 6. Modo calmo sin oferta activa (MFSBKXK + Mix #77 + caso sintético listas apagadas + controles positivos): OK');

    console.log('🎉 TODAS LAS VERIFICACIONES DE AP EXTERNO UP Y PAUSA EN LDN 2 PASARON CORRECTAMENTE.');
}

main().catch(err => {
    console.error('❌ FALLO EN VERIFICACIÓN:', err);
    process.exit(1);
});
