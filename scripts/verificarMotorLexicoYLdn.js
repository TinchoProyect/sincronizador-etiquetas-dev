#!/usr/bin/env node
/**
 * Verificación Automatizada Bloqueante (Solo Lectura sobre etiquetas_pruebas)
 * Valida:
 *   1. Motor Léxico Único (busquedaArticuloHelper.js): MFBX18, atributos silenciosos, abreviaturas, sinónimos, cero falsos positivos.
 *   2. Paridad en Radar, Nodos, Búnker y Nuevo Presupuesto (:3003) SQL.
 *   3. Clasificador LDN Canónico Único: 0 discrepancias entre Radar, Búnker, Pizarra y Guardrails de negocio (MSEGX400G=LDN2, etc.).
 *   4. Rendimiento EXPLAIN ANALYZE < 25 ms con JIT = off en /:3003/articulos/sugerencias.
 */
'use strict';

require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

// En máquinas sin DLLs nativas de node-canvas (solo usadas para renderizar PNG de ZPL),
// evitar que impida cargar el módulo de Nodos para auditar sus queries SQL y texto_busqueda.
try {
    require('canvas');
} catch (_canvasErr) {
    const canvasPath = require.resolve('canvas');
    require.cache[canvasPath] = {
        id: canvasPath,
        filename: canvasPath,
        loaded: true,
        exports: { createCanvas: () => ({}), loadImage: async () => ({}) }
    };
}

const {
    construirTextoBusquedaArticulo,
    cumpleBusquedaLamda,
    construirSqlLateralLexicoBunker,
    sqlSinTildes,
    normalizarTokenSql
} = require('../src/shared/busquedaArticuloHelper');
const {
    cargarIndiceClasificacionLdn,
    construirIndiceClasificacionLdn,
    clasificarArticuloLdn
} = require('../src/shared/clasificadorLdnService');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');
const BunkerService = require('../src/logistica/services/bunkerService');
const nodosGobernanzaService = require('../src/produccion/services/nodosGobernanzaEscalableService');
const nodosBarrialesService = require('../src/produccion/services/nodosBarrialesService');
const presupuestosController = require('../src/presupuestos/controllers/presupuestos');

const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    database: 'etiquetas_pruebas',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'taKionga'
});

const normSku = (s) => String(s || '').trim().toUpperCase();

async function main() {
    console.log('🧪 Iniciando verificación integral en etiquetas_pruebas (MODO SOLO LECTURA)...');

    // -------------------------------------------------------------------------
    // 1. Verificar Motor Léxico Único sobre artículos reales
    // -------------------------------------------------------------------------
    const artRes = await pool.query(`
        SELECT ba.*, bf.nombre AS familia_nombre, bf.abreviatura AS familia_abreviatura,
               lex_pos.articulo_principal_abreviatura
        FROM public.bunker_articulos ba
        LEFT JOIN public.bunker_familias bf ON bf.id = ba.familia_id
        ${construirSqlLateralLexicoBunker('ba', 'lex_pos')}
        ORDER BY ba.articulo_id ASC
    `);
    const arts = artRes.rows;
    assert(arts.length >= 300, `Catálogo demasiado pequeño: ${arts.length}`);

    const findByQuery = (q) => arts.filter(a => cumpleBusquedaLamda(a, q)).map(a => normSku(a.articulo_id));

    const rMaiFrBa = findByQuery('mai fr ba');
    assert(rMaiFrBa.includes('MFBX18'), `'mai fr ba' debe encontrar MFBX18 (obtuvo: ${rMaiFrBa.join(', ')})`);

    const rMaizFrito = findByQuery('maiz frito');
    for (const sku of ['MFBX18', 'MFQX18', 'MFMYMX18', 'MFX18']) {
        assert(rMaizFrito.includes(sku), `'maiz frito' debe encontrar ${sku} (obtuvo: ${rMaizFrito.join(', ')})`);
    }

    const rCasCajNat = findByQuery('cas caj nat');
    assert(rCasCajNat.includes('CCW4X22,68'), `'cas caj nat' debe encontrar CCW4X22,68 por atributo oculto Natural`);

    const rCasCajPel = findByQuery('cas caj pel');
    assert(rCasCajPel.includes('CCW4X22,68'), `'cas caj pel' debe encontrar CCW4X22,68 por atributo oculto Peladas`);

    const rAbrevPrinc = findByQuery('mai bcoa 18#');
    assert(rAbrevPrinc.includes('MFBX18'), `'mai bcoa 18#' debe encontrar MFBX18 por abreviatura principal + variedad + # aislado`);

    const rSem = findByQuery('sem');
    assert(rSem.some(s => s.startsWith('MSEG') || s.includes('SEM')), `'sem' debe encontrar familia Semillas (abreviatura SEM)`);

    const rSilenciosoKey = findByQuery('silencioso');
    assert(!rSilenciosoKey.includes('MFBX18') && !rSilenciosoKey.includes('CCW4X22,68'),
        `'silencioso' no debe generar falsos positivos contra nombres de claves JSON`);
    console.log('✅ 1. Motor Léxico Único (MFBX18, atributos silenciosos, abreviaturas, # aislado, 0 falsos positivos): OK');

    // -------------------------------------------------------------------------
    // 2. Verificar Radar (costosGrafoService.obtenerRadarCostos)
    // -------------------------------------------------------------------------
    const radar = await costosGrafoService.obtenerRadarCostos(pool, { incluirCatalogoSelectores: true });
    assert(radar && radar.ok && radar.indice_busqueda_sku, 'Radar debe exponer indice_busqueda_sku');
    assert(cumpleBusquedaLamda(radar.indice_busqueda_sku['MFBX18'], 'mai fr ba'), 'Radar indice_busqueda_sku MFBX18 debe matchear mai fr ba');
    for (const sku of ['MFBX18', 'MFQX18', 'MFMYMX18', 'MFX18']) {
        assert(cumpleBusquedaLamda(radar.indice_busqueda_sku[sku], 'maiz frito'), `Radar ${sku} debe matchear maiz frito`);
    }
    assert(cumpleBusquedaLamda(radar.indice_busqueda_sku['CCW4X22,68'], 'cas caj nat'), 'Radar CCW4X22,68 debe matchear cas caj nat');
    assert(cumpleBusquedaLamda(radar.indice_busqueda_sku['CCW4X22,68'], 'cas caj pel'), 'Radar CCW4X22,68 debe matchear cas caj pel');
    assert(!cumpleBusquedaLamda(radar.indice_busqueda_sku['MFBX18'], 'silencioso'), 'Radar MFBX18 no debe matchear silencioso');
    console.log('✅ 2. Radar indice_busqueda_sku y selectores: OK');

    // -------------------------------------------------------------------------
    // 3. Verificar Búnker (obtenerTodosLosArticulos + obtenerRadiografiaFinanciera)
    // -------------------------------------------------------------------------
    const bkrMaiFrBa = await BunkerService.obtenerTodosLosArticulos(pool, { search: 'mai fr ba' });
    assert(bkrMaiFrBa.some(a => normSku(a.articulo_id) === 'MFBX18'), 'Búnker SQL search "mai fr ba" debe traer MFBX18');

    const bkrCasCajNat = await BunkerService.obtenerTodosLosArticulos(pool, { search: 'cas caj nat' });
    assert(bkrCasCajNat.some(a => normSku(a.articulo_id) === 'CCW4X22,68'), 'Búnker SQL search "cas caj nat" debe traer CCW4X22,68');

    const bkrSilencioso = await BunkerService.obtenerTodosLosArticulos(pool, { search: 'silencioso' });
    assert.strictEqual(bkrSilencioso.length, 0, 'Búnker SQL search "silencioso" debe devolver 0 filas');

    const bkrTodos = await BunkerService.obtenerTodosLosArticulos(pool, {});
    const bkrFinMfb = await BunkerService.obtenerRadiografiaFinanciera(pool, 'MFBX18', { solo_local: true });
    assert.strictEqual(bkrFinMfb.ldn_canonica?.id, 1, 'Radiografía Financiera de MFBX18 debe reportar LDN 1');
    console.log('✅ 3. Búnker Listado y Radiografía Financiera: OK');

    // -------------------------------------------------------------------------
    // 4. Verificar Nodos (nodosGobernanzaEscalableService + nodosBarrialesService)
    // -------------------------------------------------------------------------
    const nodosSil = await nodosGobernanzaService.obtenerCatalogoNodosEscalable({ q: 'silencioso', estado: 'todos', limit: 50 }, pool);
    assert.strictEqual((nodosSil.catalogo || []).length, 0, 'Nodos SQL search "silencioso" debe devolver 0');

    const nodosCatTodos = await nodosGobernanzaService.obtenerCatalogoNodosEscalable({ estado: 'todos', limit: 10 }, pool);
    if ((nodosCatTodos.catalogo || []).length > 0) {
        const sample = nodosCatTodos.catalogo[0];
        assert(typeof sample.texto_busqueda === 'string' && sample.texto_busqueda.length > 0,
            'obtenerCatalogoNodosEscalable debe devolver texto_busqueda poblado');
    }

    const fuentesNodos = await nodosGobernanzaService.obtenerPresentacionesPlantaNodosEscalable(pool);
    const flujo1Mfb = (fuentesNodos.articulos_flujo_1 || []).filter(a => cumpleBusquedaLamda(a, 'mai fr ba'));
    assert(flujo1Mfb.some(a => normSku(a.articulo_id) === 'MFBX18'), 'Nodos Fuentes Flujo 1 debe encontrar MFBX18 con "mai fr ba"');

    const plantaLamda = await nodosBarrialesService.obtenerPresentacionesPlantaLamda(pool);
    const plantaLista = plantaLamda.disponiblesParaAdmin || [];
    if (plantaLista.length > 0) {
        assert(typeof plantaLista[0].texto_busqueda === 'string' && plantaLista[0].texto_busqueda.length > 0,
            'obtenerPresentacionesPlantaLamda debe poblar texto_busqueda');
    }

    const fuentes6F = await nodosBarrialesService.obtenerFuentesCostoSeisFlujos(pool);
    const f1Barriales = (fuentes6F.articulos_flujo_1 || []).filter(a => cumpleBusquedaLamda(a, 'mai fr ba'));
    assert(f1Barriales.some(a => normSku(a.articulo_id) === 'MFBX18'), 'nodosBarrialesService.obtenerFuentesCostoSeisFlujos debe encontrar MFBX18 con "mai fr ba"');
    console.log('✅ 4. Nodos Catálogo y Fuentes Flujo 1 (Gobernanza + Barriales): OK');

    // -------------------------------------------------------------------------
    // 5. Verificar Nuevo Presupuesto (:3003) + EXPLAIN ANALYZE < 25ms (JIT = off)
    // -------------------------------------------------------------------------
    const runSugerencias = async (q) => new Promise((resolve, reject) => {
        const req = {
            db: pool,
            query: { q, lista_id: '1', usar_precios_bunker: 'true', limit: '50', cliente_id: '0' }
        };
        const res = {
            statusCode: 200,
            status(code) { this.statusCode = code; return this; },
            json(payload) { resolve({ statusCode: this.statusCode, payload }); }
        };
        presupuestosController.obtenerSugerenciasArticulos(req, res).catch(reject);
    });

    const pMaiFrBa = await runSugerencias('mai fr ba');
    assert(pMaiFrBa.payload?.success && pMaiFrBa.payload.data.some(a => normSku(a.articulo_numero) === 'MFBX18'),
        'Presupuestos :3003 "mai fr ba" debe encontrar MFBX18 en Lista 1');

    const pMaizTilde = await runSugerencias('maíz frito');
    assert(pMaizTilde.payload?.success && pMaizTilde.payload.data.some(a => normSku(a.articulo_numero) === 'MFBX18'),
        'Presupuestos :3003 "maíz frito" (con tilde) debe encontrar MFBX18');

    const pCasNat = await runSugerencias('cas caj nat');
    assert(pCasNat.payload?.success && pCasNat.payload.data.some(a => normSku(a.articulo_numero) === 'CCW4X22,68'),
        'Presupuestos :3003 "cas caj nat" debe encontrar CCW4X22,68');

    const pSil = await runSugerencias('silencioso');
    assert.strictEqual((pSil.payload?.data || []).length, 0, 'Presupuestos :3003 "silencioso" debe devolver 0 falsos positivos');

    // EXPLAIN ANALYZE con JIT = off
    const client = await pool.connect();
    try {
        await client.query('SET jit = off');
        const benchmarkQuery = async (queryText) => {
            const toks = normalizarTokenSql(queryText).split(/\s+/).filter(Boolean);
            const expr = sqlSinTildes(`(
                COALESCE(ba.descripcion_generada, '') || ' ' ||
                COALESCE(ba.descripcion, '') || ' ' ||
                COALESCE(src1.descripcion, src2.descripcion, '') || ' ' ||
                COALESCE(bla.articulo_numero, '') || ' ' ||
                COALESCE(src1.codigo_barras, src2.codigo_barras, ba.articulo_id, bla.articulo_numero) || ' ' ||
                COALESCE(bf.nombre, '') || ' ' ||
                COALESCE(bf.abreviatura, '') || ' ' ||
                COALESCE(ba.rubro, '') || ' ' ||
                COALESCE(ba.sub_rubro, '') || ' ' ||
                COALESCE(lex_pos.texto_diccionario, '')
            )`);
            const params = [];
            const conds = toks.map((t, i) => { params.push(`%${t}%`); return `${expr} LIKE $${i + 1}`; });
            params.push(1);
            const pLista = `$${params.length}`;
            const expSql = `
                EXPLAIN ANALYZE
                SELECT COALESCE(ba.articulo_id, bla.articulo_numero) AS articulo_numero,
                       COALESCE(ba.descripcion_generada, ba.descripcion) AS descripcion
                FROM public.bunker_lista_articulos bla
                LEFT JOIN public.bunker_articulos ba ON ba.articulo_id = bla.articulo_numero
                LEFT JOIN public.bunker_familias bf ON bf.id = ba.familia_id
                ${construirSqlLateralLexicoBunker('ba', 'lex_pos')}
                LEFT JOIN public.stock_real_consolidado src1 ON src1.articulo_numero = bla.articulo_numero
                LEFT JOIN public.stock_real_consolidado src2 ON src2.codigo_barras = bla.articulo_numero AND src1.articulo_numero IS NULL
                WHERE bla.lista_id = ${pLista}
                  AND COALESCE(bla.disponible, false) = true
                  AND COALESCE(bla.precio_final, 0) > 0
                  AND ${conds.join(' AND ')}
                LIMIT 50
            `;
            const exp = await client.query(expSql, params);
            const plan = exp.rows.map(r => r['QUERY PLAN']).join('\n');
            const mExec = /Execution Time:\s*([\d.]+)\s*ms/i.exec(plan);
            const execMs = mExec ? parseFloat(mExec[1]) : 999;
            assert(execMs < 25, `EXPLAIN ANALYZE excedió 25ms (${execMs}ms) para "${queryText}":\n${plan}`);
            return execMs;
        };
        const ms1 = await benchmarkQuery('mai fr ba');
        const ms2 = await benchmarkQuery('cas caj nat');
        console.log(`✅ 5. Presupuestos :3003 SQL + EXPLAIN ANALYZE (JIT=off): "mai fr ba"=${ms1}ms, "cas caj nat"=${ms2}ms (< 25ms): OK`);
    } finally {
        client.release();
    }

    // -------------------------------------------------------------------------
    // 6. Paridad Absoluta de LDN (0 discrepancias sobre los 354 artículos) + Guardrails
    // -------------------------------------------------------------------------
    const snap = await costosGrafoService.cargarSnapshotGrafo(pool);
    const indiceLdn = await cargarIndiceClasificacionLdn(pool);
    const bkrMap = new Map(bkrTodos.map(a => [normSku(a.articulo_id), a]));

    let discrepancias = 0;
    for (const a of arts) {
        const sku = normSku(a.articulo_id);
        const ldnGrafo = costosGrafoService.clasificarLdnArticulo(snap, sku);
        const ldnDirecto = clasificarArticuloLdn(indiceLdn, sku).codigo;
        const bkrArt = bkrMap.get(sku);
        const ldnBunker = bkrArt?.ldn_canonica?.codigo || null;

        if (ldnGrafo !== ldnDirecto || (ldnBunker && ldnBunker !== ldnDirecto)) {
            discrepancias++;
            console.error(`❌ Discrepancia LDN en ${sku}: Grafo=${ldnGrafo}, Directo=${ldnDirecto}, Búnker=${ldnBunker}`);
        }
    }
    assert.strictEqual(discrepancias, 0, `Se detectaron ${discrepancias} discrepancias LDN en el padrón`);

    const assertLdn = (sku, expectedCode, expectedComercial = null) => {
        const res = clasificarArticuloLdn(indiceLdn, sku);
        assert.strictEqual(res.codigo, expectedCode, `${sku} debe ser ${expectedCode}, pero fue ${res.codigo} (${res.motivo})`);
        if (expectedComercial !== null) {
            assert.strictEqual(res.es_comercial, expectedComercial, `${sku} es_comercial debe ser ${expectedComercial}`);
        }
    };

    assertLdn('MFBX18', 'LDN_1', true);
    assertLdn('MFQX18', 'LDN_1', true);
    assertLdn('MFMYMX18', 'LDN_1', true);
    assertLdn('MFX18', 'LDN_1', true);
    assertLdn('PTSx10', 'LDN_1', true);
    assertLdn('CCW4X22,68', 'LDN_1', true);

    assertLdn('MSEGX400G', 'LDN_2', true);
    assertLdn('MSEGx5', 'LDN_2', true);
    assertLdn('PTSx2', 'LDN_2', true);
    assertLdn('PTSX150G', 'LDN_2', true);
    assertLdn('PTS10X150G', 'LDN_2', true);
    assertLdn('PTSx5', 'LDN_2', true);

    assertLdn('MSx5', 'LDN_3', true);
    assertLdn('MCTX5', 'LDN_3', true);
    assertLdn('MFSPx300', 'LDN_3', true);
    assertLdn('MFSP10X300', 'LDN_3', true);

    assertLdn('ATx5', 'LDN_4', true);
    assertLdn('AT10X150', 'LDN_4', true);
    assertLdn('APTSPGUP', 'LDN_4', false);

    assertLdn('BF24X50', 'LDN_5', true);
    assertLdn('BFXP', 'LDN_5', false);
    assertLdn('BFX50G', 'LDN_5', false);

    assertLdn('GDFX200G', 'LDN_6', true);
    assertLdn('GSX200G', 'LDN_6', true);
    assertLdn('GFGN', 'LDN_6', false);
    assertLdn('GSGN', 'LDN_6', false);

    // Validación unitaria explícita para LDN 8 Combos (bunker_combos / es_combo / familia 47)
    const idxComboTest = construirIndiceClasificacionLdn({
        articulos: [{ articulo_id: 'CMBX1', es_combo: true, familia_id: 47 }]
    });
    assert.strictEqual(clasificarArticuloLdn(idxComboTest, 'CMBX1').codigo, 'LDN_8', 'Combo debe clasificar como LDN_8');

    console.log(`✅ 6. Paridad LDN Canónica (${arts.length}/${arts.length} artículos, 0 discrepancias, guardrails MSEGX400G=LDN_2 y Combos=LDN_8): OK`);

    // -------------------------------------------------------------------------
    // 7. Integridad estática HTML/JS, rutas /shared y ausencia de heurísticas
    // -------------------------------------------------------------------------
    const rootDir = path.resolve(__dirname, '..');
    const htmlChecks = [
        'src/produccion/pages/pizarra-simulacion.html',
        'src/logistica/pages/listado-bunker.html',
        'src/logistica/pages/bunker.html',
        'src/presupuestos/pages/crear-presupuesto.html',
        'src/presupuestos/pages/editar-presupuesto.html'
    ];
    for (const relPath of htmlChecks) {
        const html = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
        assert(html.includes('/shared/busqueda-articulo-helper.js'), `${relPath} debe cargar /shared/busqueda-articulo-helper.js`);
        assert(html.includes('?v=20261128_motor_lexico_ldn_canonica'), `${relPath} debe usar el cache-buster ?v=20261128_motor_lexico_ldn_canonica`);
        if (relPath.endsWith('pizarra-simulacion.html')) {
            assert(!/window\.obtenerTextoBusquedaArticulo\s*=[^=]/.test(html),
                'pizarra-simulacion.html no debe redefinir window.obtenerTextoBusquedaArticulo');
        }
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

    for (const relJs of ['src/logistica/js/listado-bunker.js', 'src/logistica/js/bunker.js']) {
        const code = fs.readFileSync(path.join(rootDir, relJs), 'utf8');
        const mFn = code.match(/window\.determinarLineaDeNegocio\s*=\s*function[\s\S]*?\n\};/);
        assert(mFn, `No se encontró window.determinarLineaDeNegocio en ${relJs}`);
        const body = mFn[0];
        for (const forbidden of ["startsWith('m')", "includes('mix')", "includes('tostad')", "includes('barrita')", "includes('granola')"]) {
            assert(!body.includes(forbidden), `${relJs} determinarLineaDeNegocio aún contiene heurística prohibida: ${forbidden}`);
        }
    }

    for (const relApp of ['src/produccion/app.js', 'src/logistica/app.js', 'src/presupuestos/app.js']) {
        const appCode = fs.readFileSync(path.join(rootDir, relApp), 'utf8');
        assert(appCode.includes("'/shared/busqueda-articulo-helper.js'") && appCode.includes('busquedaArticuloHelper.js'),
            `${relApp} debe montar GET /shared/busqueda-articulo-helper.js -> busquedaArticuloHelper.js`);
    }

    // Verificar flexión plural sin typo ("fritos" -> "frita"/"fritas", sin "fritoa")
    assert(cumpleBusquedaLamda({ descripcion: 'Maiz', propiedades_dinamicas: { posiciones: { p1: { valor: 'Fritos' } } } }, 'frita'),
        'Flexión plural Fritos -> frita debe matchear');
    assert(!cumpleBusquedaLamda({ descripcion: 'Maiz', propiedades_dinamicas: { posiciones: { p1: { valor: 'Fritos' } } } }, 'fritoa'),
        'Flexión plural Fritos no debe generar token inválido fritoa');

    console.log('✅ 7. Integridad HTML/JS inline, rutas /shared y cero heurísticas LDN: OK');
    console.log('🎉 TODAS LAS VERIFICACIONES PASARON SIN ERRORES.');
}

main()
    .catch(err => {
        console.error('❌ FALLO DE VERIFICACIÓN:', err);
        process.exitCode = 1;
    })
    .finally(() => pool.end());
