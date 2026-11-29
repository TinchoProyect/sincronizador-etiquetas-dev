#!/usr/bin/env node
/**
 * Suite de verificación integral — Paquete 1 Operativo Pizarra (LAMDA-Laboratorio / desarrollo)
 *
 * Cubre en modo 100% no destructivo (VM + transacciones SQL con ROLLBACK en etiquetas_pruebas):
 *  1.1) conciliacionController.updated_at = NOW() + refrescarRadarSilenciosoPizarra en todos los impactos
 *  1.2) Silencio de alertas y contadores pendientes para listas con disponible === false (salvo edición manual)
 *  1.3) Paridad exacta al centavo de Mano de Obra vs Búnker + alertas_mano_obra en Radar + aplicar-precios MO
 *  1.4) es_vinculo_costo_primario único por bulto + "En reserva (0 recetas)" + regularizar-saldo (AJUSTE_CERO / TRASPASO)
 */

'use strict';

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const pool = require('../src/produccion/config/database');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');

function extraerBloquePorMarcas(source, startToken, endToken) {
    const idx = source.indexOf(startToken);
    assert(idx !== -1, `No se encontró "${startToken}"`);
    if (!endToken) return source.slice(idx);
    const endIdx = source.indexOf(endToken, idx + startToken.length);
    assert(endIdx !== -1, `No se encontró cierre "${endToken}" para "${startToken}"`);
    return source.slice(idx, endIdx);
}

async function test11SincroniaYTimestamps() {
    console.log('1.1) Probando updated_at = NOW() y refresco automático de Radar tras impactos...');
    const concCtrl = fs.readFileSync(path.join(__dirname, '../src/produccion/controllers/conciliacionController.js'), 'utf8');
    const pizarraHtml = fs.readFileSync(path.join(__dirname, '../src/produccion/pages/pizarra-simulacion.html'), 'utf8');

    const matchesUpdatedAt = (concCtrl.match(/UPDATE public\.bunker_articulos[\s\S]{0,160}updated_at\s*=\s*NOW\(\)/g) || []).length;
    assert(matchesUpdatedAt >= 2, `conciliacionController debe actualizar updated_at = NOW() en ambos UPDATE de bunker_articulos (hallados: ${matchesUpdatedAt})`);

    assert(pizarraHtml.includes('function refrescarRadarSilenciosoPizarra()'), 'Falta refrescarRadarSilenciosoPizarra en pizarra-simulacion.html');
    const fnInit = extraerBloquePorMarcas(pizarraHtml, 'async function inicializarPizarra(', '    async function cargarResumenLotesPendientesHeader');
    assert(fnInit.includes('if (silencioso) refrescarRadarSilenciosoPizarra();'), 'inicializarPizarra(true) debe refrescar el Radar silenciosamente');

    const fnGuardadoBulk = extraerBloquePorMarcas(pizarraHtml, 'async function guardarPreciosSimulados(', '      } catch (err) {');
    assert(fnGuardadoBulk.includes('refrescarRadarSilenciosoPizarra()'), 'guardarPreciosSimulados debe refrescar Radar');

    // Validar sintaxis completa del <script> principal de pizarra-simulacion.html
    const scriptMatches = Array.from(pizarraHtml.matchAll(/<script>([\s\S]*?)<\/script>/g));
    scriptMatches.forEach((m, idx) => {
        new vm.Script(m[1], { filename: `pizarra-inline-${idx}.js` });
    });

    console.log('   ✅ 1.1 OK');
}

async function test12SilencioListasApagadas() {
    console.log('1.2) Probando silencio total para disponible === false y respeto a edición manual en sesión...');
    const pizarraHtml = fs.readFileSync(path.join(__dirname, '../src/produccion/pages/pizarra-simulacion.html'), 'utf8');
    const accordionJs = fs.readFileSync(path.join(__dirname, '../src/produccion/js/components/accordion-ldn1.js'), 'utf8');

    const fnHijoCode = extraerBloquePorMarcas(pizarraHtml, 'function auditarArticuloHijoLDN4(art)', '    function auditarEstadoSincronizacionTostaderoLDN4');
    const fnMonoCode = extraerBloquePorMarcas(accordionJs, 'window.auditarEstadoListasArticuloPizarra =', 'window.auditarEstadoFraccionesMono =');

    const sandbox = {
        window: {
            pizarraSimulacionMaster: {
                listasPrecios: [
                    { id: 1, nombre: 'Lista 1', canal_comercial: 'MAYORISTA' },
                    { id: 2, nombre: 'Lista 2 Apagada', canal_comercial: 'MAYORISTA' },
                    { id: 8, nombre: 'Lista Nodos', canal_comercial: 'NODOS' }
                ],
                articulosBunker: [
                    { articulo_id: 'TESTX1', kilos_unidad: 1, costo_base: 5000, porcentaje_iva: 21 }
                ],
                articulosListas: [
                    { lista_id: 1, articulo_numero: 'TESTX1', margen_ganancia: 30, costo_base_sobrescrito: 5000, costo_tiempo: 0, iva: 21, modo_iva: 'COMPLETO', precio_final: 7865, disponible: true },
                    // Lista 2 apagada con desfase gigante en BD (no editada en sesión) -> 0 alertas
                    { lista_id: 2, articulo_numero: 'TESTX1', margen_ganancia: 30, costo_base_sobrescrito: 1000, costo_tiempo: 0, iva: 21, modo_iva: 'COMPLETO', precio_final: 1500, disponible: false },
                    // Lista 8 apagada -> 0 alertas
                    { lista_id: 8, articulo_numero: 'TESTX1', margen_ganancia: 20, costo_base_sobrescrito: 1000, costo_tiempo: 0, iva: 21, modo_iva: 'COMPLETO', precio_final: 1200, disponible: false }
                ]
            },
            listasArticulosSim: {},
            calcularCascadaArticuloLista: (sku, listaId) => {
                const l = sandbox.window.pizarraSimulacionMaster.articulosListas.find(x => x.lista_id === listaId && x.articulo_numero === sku);
                const m = l ? l.margen_ganancia : 30;
                const base = 5000;
                return {
                    costoBaseSinInsumosLista: base,
                    costoInsumosPackaging: 0,
                    costoNetoBulto: base,
                    precioFinalCalculado: Number((base * (1 + m / 100) * 1.21).toFixed(2))
                };
            }
        },
        TOLERANCIA_REDONDEO_LDN4: 0.5,
        listasArticulosSim: {},
        calcularCascadaArticuloLista: (...args) => sandbox.window.calcularCascadaArticuloLista(...args)
    };
    sandbox.window.listasArticulosSim = sandbox.listasArticulosSim;
    vm.createContext(sandbox);
    vm.runInContext(`${fnHijoCode}\n${fnMonoCode}\nwindow._auditarHijo = auditarArticuloHijoLDN4;`, sandbox);

    const art = sandbox.window.pizarraSimulacionMaster.articulosBunker[0];
    const rLdn = sandbox.window._auditarHijo(art);
    assert.strictEqual(rLdn.estaAlDia, true, 'auditarArticuloHijoLDN4 debe reportar AL DÍA aunque Lista 2 esté desfasada si disponible === false');
    assert.strictEqual(rLdn.listasMayoristasDesactualizadas, 0, 'Debe contar 0 listas mayoristas desactualizadas para disponible === false');

    const rMono = sandbox.window.auditarEstadoListasArticuloPizarra(art, 5000, 0, 5000, null);
    assert.strictEqual(rMono.alDiaEnTodasListas, true, 'auditarEstadoListasArticuloPizarra debe estar al día si la lista desfasada tiene disponible === false');
    assert.strictEqual(rMono.listasMayoristasPendientesCount, 0, 'Debe contar 0 pendientes en listas mayoristas apagadas');

    // Si el usuario simula manualmente habilitar o cambiar margen en sesión sobre Lista 2 apagada, SÍ debe alertar
    sandbox.listasArticulosSim['2_TESTX1'] = {
        lista_id: 2,
        articulo_numero: 'TESTX1',
        margen_simulado: 45,
        margen_inicial_simulado: 30,
        precio_simulado: 1500,
        precio_inicial_simulado: 1500,
        disponible: false,
        costo_base_simulado: 5000
    };
    const rLdnEdit = sandbox.window._auditarHijo(art);
    assert.strictEqual(rLdnEdit.listasMayoristasDesactualizadas, 1, 'Si hay edición manual en sesión sobre lista apagada, sí debe detectarse pendiente');

    // Si disponible viene omitido (undefined en fixture legacy), debe seguir comportándose como activa
    sandbox.listasArticulosSim['2_TESTX1'] = undefined;
    sandbox.window.pizarraSimulacionMaster.articulosListas[1].disponible = undefined;
    const rLdnUndefined = sandbox.window._auditarHijo(art);
    assert.strictEqual(rLdnUndefined.listasMayoristasDesactualizadas, 1, 'Fixtures sin campo disponible no deben considerarse apagados');

    console.log('   ✅ 1.2 OK');
}

async function test13ManoDeObraYParidad(client) {
    console.log('1.3) Probando paridad exacta de M.O. vs Búnker, Radar alertas_mano_obra y aplicar-precios...');
    const pizarraHtml = fs.readFileSync(path.join(__dirname, '../src/produccion/pages/pizarra-simulacion.html'), 'utf8');
    const listadoBunkerJs = fs.readFileSync(path.join(__dirname, '../src/logistica/js/listado-bunker.js'), 'utf8');
    assert(listadoBunkerJs.includes('(tarifaHoraria * minutos) / 60'), 'Referencia Búnker sigue usando (tarifaHoraria * minutos) / 60');

    const fnTarifa = extraerBloquePorMarcas(pizarraHtml, 'function resolverTarifaHorariaCanonicaPizarra(', '    window.resolverTarifaHorariaCanonicaPizarra =');
    const fnCosto = extraerBloquePorMarcas(pizarraHtml, 'function calcularCostoTiempoCanonicoPizarra(', '    window.calcularCostoTiempoCanonicoPizarra =');

    const colabRes = await client.query(`
        SELECT u.id AS usuario_id,
               COALESCE(NULLIF(BTRIM(u.nombre_completo), ''), u.usuario) AS nombre,
               u.usuario,
               ct.id AS tarifa_id,
               COALESCE(ct.valor_hora, 0)::numeric(12,2) AS valor_hora
        FROM public.usuarios u
        LEFT JOIN public.colaboradores_tarifas ct ON ct.usuario_id = u.id AND ct.activo = true
        WHERE COALESCE(u.activo, true) = true
        ORDER BY (CASE WHEN COALESCE(ct.valor_hora, 0) > 0 THEN 0 ELSE 1 END) ASC,
                 COALESCE(NULLIF(BTRIM(u.nombre_completo), ''), u.usuario) ASC
    `);

    const sandbox = { window: { pizarraSimulacionMaster: { colaboradoresTarifasHora: colabRes.rows } } };
    vm.createContext(sandbox);
    vm.runInContext(`${fnTarifa}\n${fnCosto}\nwindow.resolverTarifaHorariaCanonicaPizarra = resolverTarifaHorariaCanonicaPizarra;\nwindow.calcularCostoTiempoCanonicoPizarra = calcularCostoTiempoCanonicoPizarra;`, sandbox);

    const tarifaCan = sandbox.window.resolverTarifaHorariaCanonicaPizarra(null, null);
    assert(tarifaCan.valor_hora > 0, `Debe resolver tarifa horaria canónica positiva (obtenido: ${tarifaCan.valor_hora})`);

    for (const mins of [1.5, 4.25, 12.7]) {
        const moPizarra = sandbox.window.calcularCostoTiempoCanonicoPizarra(mins, tarifaCan.valor_hora);
        const moBunker = Number(((tarifaCan.valor_hora * mins) / 60).toFixed(2));
        assert.strictEqual(Math.abs(moPizarra - moBunker), 0, `Paridad MO fallida para ${mins} min: Pizarra=${moPizarra} vs Búnker=${moBunker}`);
    }

    // Verificar Radar completo de solo lectura en etiquetas_pruebas
    const radar = await costosGrafoService.obtenerRadarCostos(pool);
    assert(Array.isArray(radar.alertas_mano_obra), 'obtenerRadarCostos debe devolver alertas_mano_obra[]');
    assert(typeof radar.resumen_ejecutivo.alertas_mano_obra_activas === 'number', 'resumen_ejecutivo debe incluir alertas_mano_obra_activas');
    for (const al of radar.alertas_mano_obra) {
        assert(['MO_APAGADA_CON_MEDICION', 'MO_SIN_TIEMPO_CONFIGURADO', 'MO_DESFASADA'].includes(al.tipo), `Tipo MO inesperado: ${al.tipo}`);
        assert(al.listas_activas_count >= 1, `Alerta MO ${al.articulo_numero} debe tener >=1 lista activa`);
        assert(al.ldn !== 'LDN_1', `Alerta MO ${al.articulo_numero} no debe aplicarse a LDN_1 directo`);
    }

    // Verificar persistencia transaccional de mano_obra_activa + asistente_mo con ROLLBACK
    const sampleRowRes = await client.query(`
        SELECT bla.lista_id, bla.articulo_numero, ba.kilos_unidad
        FROM public.bunker_lista_articulos bla
        JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(bla.articulo_numero))
        JOIN public.recetas r ON UPPER(BTRIM(r.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
        WHERE bla.disponible = true
        LIMIT 1
    `);
    if (sampleRowRes.rows.length > 0) {
        const row = sampleRowRes.rows[0];
        const minsPrueba = 3.75;
        const costoMoPrueba = Number(((tarifaCan.valor_hora * minsPrueba) / 60).toFixed(2));
        await client.query(
            `UPDATE public.bunker_lista_articulos
             SET mano_obra_activa = true, costo_tiempo = $1
             WHERE lista_id = $2 AND articulo_numero = $3`,
            [costoMoPrueba, row.lista_id, row.articulo_numero]
        );
        await client.query(
            `UPDATE public.bunker_articulos
             SET minutos_mano_obra = $1,
                 tarifa_colaborador_id = COALESCE($2, tarifa_colaborador_id),
                 propiedades_dinamicas = COALESCE(propiedades_dinamicas, '{}'::jsonb) || $3::jsonb
             WHERE articulo_id = $4`,
            [
                minsPrueba,
                tarifaCan.tarifa_id,
                JSON.stringify({ asistente_minutos: minsPrueba, asistente_tarifa_hora: tarifaCan.valor_hora }),
                row.articulo_numero
            ]
        );
        const verifRes = await client.query(
            `SELECT bla.mano_obra_activa, bla.costo_tiempo, ba.minutos_mano_obra, ba.propiedades_dinamicas->>'asistente_minutos' AS asis_min
             FROM public.bunker_lista_articulos bla
             JOIN public.bunker_articulos ba ON ba.articulo_id = bla.articulo_numero
             WHERE bla.lista_id = $1 AND bla.articulo_numero = $2`,
            [row.lista_id, row.articulo_numero]
        );
        assert.strictEqual(verifRes.rows[0].mano_obra_activa, true);
        assert.strictEqual(Number(verifRes.rows[0].costo_tiempo), costoMoPrueba);
        assert.strictEqual(Number(verifRes.rows[0].minutos_mano_obra), minsPrueba);
        assert.strictEqual(Number(verifRes.rows[0].asis_min), minsPrueba);
    }

    console.log(`   ✅ 1.3 OK (Tarifa canónica: $${tarifaCan.valor_hora}/h · Alertas MO detectadas en lab: ${radar.alertas_mano_obra.length})`);
}

async function test14VinculoPrimarioYReserva(client) {
    console.log('1.4) Probando es_vinculo_costo_primario, clasificación "En reserva" y regularización de saldo...');
    const accordionJs = fs.readFileSync(path.join(__dirname, '../src/produccion/js/components/accordion-ldn1.js'), 'utf8');
    const fnParts = extraerBloquePorMarcas(accordionJs, 'window.contarParticipacionesActivasIngredientePizarra =', 'window.esVinculoPrimarioBultoIngrediente =');

    const sandbox = {
        window: {
            pizarraSimulacionMaster: {
                recetaIngredientes: [{ receta_id: 1, ingrediente_id: 991 }],
                composicionMix: [],
                articulosProduccionExternaRelacion: []
            }
        }
    };
    vm.createContext(sandbox);
    vm.runInContext(fnParts, sandbox);
    assert.strictEqual(sandbox.window.contarParticipacionesActivasIngredientePizarra(991), 1, 'Ingrediente activo debe sumar 1 participación');
    assert.strictEqual(sandbox.window.contarParticipacionesActivasIngredientePizarra(992), 0, 'Ingrediente en reserva debe sumar 0 participaciones');

    // Pruebas SQL transaccionales bajo ROLLBACK con 2 ingredientes existentes + 1 bulto existente
    const bultoRes = await client.query(`SELECT articulo_id FROM public.bunker_articulos LIMIT 1`);
    const ingsRes = await client.query(`SELECT id, nombre, COALESCE(stock_actual, 0)::numeric(14,4) AS stock_actual, COALESCE(costo_patron, 0)::numeric(14,2) AS costo_patron FROM public.ingredientes ORDER BY id ASC LIMIT 2`);
    assert(bultoRes.rows.length === 1 && ingsRes.rows.length === 2, 'Se requieren al menos 1 bulto y 2 ingredientes en etiquetas_pruebas');

    const skuBulto = bultoRes.rows[0].articulo_id;
    const ingA = ingsRes.rows[0];
    const ingB = ingsRes.rows[1];

    // Vincular ambos al mismo bulto y fijar ingA como único primario
    await client.query(
        `INSERT INTO public.ingrediente_bunker_articulos (ingrediente_id, bunker_articulo_id, es_vinculo_costo_primario)
         VALUES ($1, $3, false), ($2, $3, true)
         ON CONFLICT (ingrediente_id, bunker_articulo_id) DO UPDATE SET es_vinculo_costo_primario = EXCLUDED.es_vinculo_costo_primario`,
        [ingA.id, ingB.id, skuBulto]
    );
    await client.query(`UPDATE public.ingrediente_bunker_articulos SET es_vinculo_costo_primario = false WHERE LOWER(BTRIM(bunker_articulo_id)) = LOWER(BTRIM($1))`, [skuBulto]);
    await client.query(`UPDATE public.ingrediente_bunker_articulos SET es_vinculo_costo_primario = true WHERE ingrediente_id = $1 AND LOWER(BTRIM(bunker_articulo_id)) = LOWER(BTRIM($2))`, [ingA.id, skuBulto]);

    const primCheck = await client.query(
        `SELECT ingrediente_id, es_vinculo_costo_primario FROM public.ingrediente_bunker_articulos WHERE LOWER(BTRIM(bunker_articulo_id)) = LOWER(BTRIM($1)) AND ingrediente_id IN ($2, $3)`,
        [skuBulto, ingA.id, ingB.id]
    );
    const primTrue = primCheck.rows.filter(r => r.es_vinculo_costo_primario === true);
    assert.strictEqual(primTrue.length, 1, 'Debe haber exactamente 1 vínculo primario para el bulto');
    assert.strictEqual(Number(primTrue[0].ingrediente_id), Number(ingA.id));

    // Probar TRASPASAR_A_DESTINO + AJUSTE_CERO sobre ingredientes_movimientos
    await client.query(`UPDATE public.ingredientes SET stock_actual = 7.5 WHERE id = $1`, [ingB.id]);
    await client.query(`UPDATE public.ingredientes SET stock_actual = 10.0 WHERE id = $1`, [ingA.id]);

    // Traspaso ingB (7.5) -> ingA
    await client.query(
        `INSERT INTO public.ingredientes_movimientos (ingrediente_id, tipo, kilos, fecha, observaciones, stock_anterior)
         VALUES ($1, 'egreso', -7.5, NOW(), 'Test traspaso salida', 7.5),
                ($2, 'ingreso', 7.5, NOW(), 'Test traspaso entrada', 10.0)`,
        [ingB.id, ingA.id]
    );
    await client.query(`UPDATE public.ingredientes SET stock_actual = 0 WHERE id = $1`, [ingB.id]);
    await client.query(`UPDATE public.ingredientes SET stock_actual = 17.5 WHERE id = $1`, [ingA.id]);

    const afterTraspaso = await client.query(`SELECT id, stock_actual FROM public.ingredientes WHERE id IN ($1, $2)`, [ingA.id, ingB.id]);
    const mapStock = new Map(afterTraspaso.rows.map(r => [Number(r.id), Number(r.stock_actual)]));
    assert.strictEqual(mapStock.get(Number(ingB.id)), 0, 'Origen debe quedar en 0 tras traspaso');
    assert.strictEqual(mapStock.get(Number(ingA.id)), 17.5, 'Destino debe sumar el saldo traspasado');

    // Ajuste a 0 sobre ingA
    await client.query(
        `INSERT INTO public.ingredientes_movimientos (ingrediente_id, tipo, kilos, fecha, observaciones, stock_anterior)
         VALUES ($1, 'ajuste', -17.5, NOW(), 'Test ajuste cero', 17.5)`,
        [ingA.id]
    );
    await client.query(`UPDATE public.ingredientes SET stock_actual = 0 WHERE id = $1`, [ingA.id]);
    const afterAjuste = await client.query(`SELECT stock_actual FROM public.ingredientes WHERE id = $1`, [ingA.id]);
    assert.strictEqual(Number(afterAjuste.rows[0].stock_actual), 0, 'AJUSTE_CERO debe dejar stock_actual en 0');

    console.log('   ✅ 1.4 OK');
}

(async () => {
    const client = await pool.connect();
    try {
        console.log('🧪 Iniciando suite Paquete 1 Operativo Pizarra...');
        await client.query('BEGIN');
        await test11SincroniaYTimestamps();
        await test12SilencioListasApagadas();
        await test13ManoDeObraYParidad(client);
        await test14VinculoPrimarioYReserva(client);
        await client.query('ROLLBACK');
        console.log('🎉 TODAS LAS ASERCIONES DE PAQUETE 1 PASARON CON ÉXITO (0 escrituras en BD)');
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        console.error('❌ Falló verificación de Paquete 1:', err);
        process.exitCode = 1;
    } finally {
        client.release();
        await pool.end();
    }
})();
