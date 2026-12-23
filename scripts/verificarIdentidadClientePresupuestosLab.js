'use strict';

/**
 * Suite de Regresión Anti-Colisión de Identidad de Cliente (Nivel 1 — SOLO LECTURA)
 *
 * Verifica en `etiquetas_pruebas` (`LAMDA_MODO_LABORATORIO=true`) que ninguna ruta o servicio
 * del circuito de Presupuestos, Estado de Cuenta, Crédito Anticipado, Políticas de Descuento,
 * Precios, Sugerencias, Auditoría de Rentabilidad o Envíos WA/Email confunda jamás un código
 * comercial legacy (`id_cliente` / `clientes.cliente_id` / `lomas_soft_id`) con una PK interna
 * `public.bunker_clientes.id`.
 */

process.env.DB_NAME = 'etiquetas_pruebas';
process.env.LAMDA_MODO_LABORATORIO = 'true';
require('dotenv').config();
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.LAMDA_MODO_LABORATORIO = 'true';

const assert = require('assert');
const path = require('path');
const { spawn } = require('child_process');
const { Pool } = require('pg');

const PORT_PRESU = 3199;

const {
    sqlJoinClientesDesdePresupuesto,
    sqlLateralBunkerDesdePresupuesto,
    resolverClienteBunkerComercial,
    validarCoherenciaFiscalCliente
} = require('../src/shared/clienteIdentidadHelper');
const estadoCuentaPresupuestoService = require('../src/presupuestos/services/estadoCuentaPresupuestoService');
const creditoAnticipadoService = require('../src/shared/creditoAnticipadoService');
const PoliticasDescuentoService = require('../src/presupuestos/services/politicasDescuentoService');
const presupuestoEstadoCuentaHelper = require('../src/shared/presupuestoEstadoCuentaHelper');

const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || 5432,
    database: 'etiquetas_pruebas',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'taKionga'
});

async function esperarServidor(url, timeoutMs = 25000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const resp = await fetch(url);
            if (resp.ok) return;
        } catch (_) {}
        await new Promise(r => setTimeout(r, 350));
    }
    throw new Error(`Timeout esperando servidor en ${url}`);
}

async function run() {
    let srvProc = null;
    try {
        console.log('==================================================================');
        console.log('🛡️ SUITE ANTI-COLISIÓN DE IDENTIDAD DE CLIENTE (NIVEL 1 — LAB)');
        console.log('==================================================================');

        // Confirmar aislamiento estricto
        const dbNameRow = (await pool.query('SELECT current_database() AS db')).rows[0];
        assert.strictEqual(dbNameRow.db, 'etiquetas_pruebas', 'Solo se permite ejecutar contra etiquetas_pruebas');

        // =====================================================================
        // TEST 1: Helper SSOT — 6 pares doble-Búnker, 4 legacy puros, PK tipada y CB-0063
        // =====================================================================
        const paresDobles = [
            { inputs: ['15', '015', '0015', 'CB-0070', 'cb-0070'], esperadoCb: 'CB-0070', esperadoId: 109, esperadoLista: 'Gastronomicos', prohibidoCb: 'CB-0004' },
            { inputs: ['26', '026', '0026', 'CB-0035'], esperadoCb: 'CB-0035', esperadoId: 49, esperadoLista: 'Dietetica', prohibidoCb: 'CB-0014' },
            { inputs: ['42', '042', '0042', 'CB-0014'], esperadoCb: 'CB-0014', esperadoId: 26, esperadoLista: 'Dietetica', prohibidoCb: 'CB-0028' },
            { inputs: ['44', '044', '0044', 'CB-0057'], esperadoCb: 'CB-0057', esperadoId: 88, esperadoLista: 'Dietetica', prohibidoCb: 'CB-0030' },
            { inputs: ['95', '095', '0095', 'CB-0056'], esperadoCb: 'CB-0056', esperadoId: 87, esperadoLista: 'Gastronomicos', prohibidoCb: 'CB-NODO-002' },
            { inputs: ['105', '0105', 'CB-0009'], esperadoCb: 'CB-0009', esperadoId: 21, esperadoLista: 'Dietetica', prohibidoCb: 'CB-0069' }
        ];

        for (const par of paresDobles) {
            for (const inp of par.inputs) {
                const res = await resolverClienteBunkerComercial(pool, inp, { incluirLista: true });
                assert.ok(res, `Debe resolver ${inp} -> ${par.esperadoCb}`);
                assert.strictEqual(res.codigo_bunker_cliente, par.esperadoCb, `Input '${inp}' debe resolver ${par.esperadoCb}, no ${res.codigo_bunker_cliente}`);
                assert.notStrictEqual(res.codigo_bunker_cliente, par.prohibidoCb, `Input '${inp}' jamás debe cruzar a ${par.prohibidoCb}`);
                assert.strictEqual(res.bunker_cliente_id, par.esperadoId, `Input '${inp}' debe tener bc.id=${par.esperadoId}`);
                assert.strictEqual(res.lista_nombre, par.esperadoLista, `Input '${inp}' debe resolver lista ${par.esperadoLista}`);
            }
        }

        // Legacy sin ficha Búnker (deben devolver null, jamás colisionar con bc.id)
        for (const legSinBunker of ['7', '07', '14', '21', '85']) {
            const res = await resolverClienteBunkerComercial(pool, legSinBunker, { incluirLista: true });
            assert.strictEqual(res, null, `Legacy sin Búnker '${legSinBunker}' debe resolver null, no ${res?.codigo_bunker_cliente}`);
        }

        // Lookup tipado explícito por bunkerClienteId (debe devolver CB-0004 Mariana Guglielmin)
        const pk15 = await resolverClienteBunkerComercial(pool, { bunkerClienteId: 15 }, { incluirLista: true });
        assert.ok(pk15, 'Lookup tipado { bunkerClienteId: 15 } debe existir');
        assert.strictEqual(pk15.codigo_bunker_cliente, 'CB-0004');
        assert.strictEqual(pk15.lista_nombre, 'Berisso');

        // Cliente Búnker sin lomas_soft_id (CB-0063, id=97)
        const cb63 = await resolverClienteBunkerComercial(pool, 'CB-0063', { incluirLista: true });
        assert.ok(cb63 && cb63.bunker_cliente_id === 97, 'CB-0063 debe resolver bc.id=97');
        const id97 = await resolverClienteBunkerComercial(pool, '97', { incluirLista: true });
        assert.strictEqual(id97, null, 'Escalar "97" no debe colisionar con bc.id=97 (CB-0063 sin lomas_soft_id)');

        // Guardrail CUIT
        assert.strictEqual(validarCoherenciaFiscalCliente('20-30427545-7', '20304275457', 'test-ok').ok, true);
        assert.strictEqual(validarCoherenciaFiscalCliente('20-30427545-7', '27278213329', 'test-discrepancia-esperada').ok, false);

        console.log('✅ Test 1 PASS — Helper SSOT resuelve 6 pares dobles, 4 legacy puros, PK tipada y CB-0063 sin cruces');

        // =====================================================================
        // TEST 2: Servicios de Estado de Cuenta, Crédito Anticipado, WA/Email y Políticas
        // =====================================================================
        const ec15 = await estadoCuentaPresupuestoService.obtenerEstadoCuentaParaPresupuesto(8234963, pool);
        assert.strictEqual(ec15.tiene_cuenta, true);
        assert.strictEqual(ec15.codigo_bunker_cliente, 'CB-0070');
        assert.strictEqual(ec15.cliente_cuit, '20304275457');
        assert.strictEqual(ec15.saldo_capital, 0);
        assert.strictEqual(ec15.estado_saldo, 'AL_DIA');

        const wa15 = presupuestoEstadoCuentaHelper.construirMensajeWhatsappPresupuesto({
            numero: 8234963,
            esPedido: false,
            incluirEstadoCuenta: true,
            estadoCuenta: ec15,
            totalPresupuesto: ec15.total_presupuesto_calculado
        });
        assert.ok(/al d[ií]a/i.test(wa15) && /0,00/.test(wa15), `WA #8234963 debe indicar cuenta al día $ 0,00. Recibido: ${wa15}`);
        assert.ok(!/341\.623|GUGLIELMIN|CB-0004|00000223/i.test(wa15), `WA #8234963 no debe filtrar datos de CB-0004. Recibido: ${wa15}`);

        const detEmail15 = presupuestoEstadoCuentaHelper.construirDetalleEmailEstadoCuenta(ec15, ec15.total_presupuesto_calculado);
        const detEmail15Str = JSON.stringify(detEmail15);
        assert.ok(!/341\.623|GUGLIELMIN|CB-0004|00000223/i.test(detEmail15Str), 'Email #8234963 no debe filtrar datos de CB-0004');

        const ctx15 = await creditoAnticipadoService.obtenerContextoPresupuestoCredito(8234963, pool);
        assert.strictEqual(ctx15.presupuesto.bunker_cliente_id, 109);
        assert.strictEqual(ctx15.presupuesto.codigo_bunker_cliente, 'CB-0070');

        const ben15 = await creditoAnticipadoService.evaluarBeneficioPagoAnticipadoPresupuesto(8234963, null, pool);
        assert.strictEqual(ben15.califica, false, 'Gastronomicos (CB-0070) no debe calificar para 5% OFF');

        // Resto de los pares doble-Búnker
        const checksPresuDobles = [
            { presuId: 8234922, idCli: '26', cb: 'CB-0035', bcId: 49, prohibido: 'CB-0014' },
            { presuId: 8234924, idCli: '42', cb: 'CB-0014', bcId: 26, prohibido: 'CB-0028' },
            { presuId: 8234796, idCli: '44', cb: 'CB-0057', bcId: 88, prohibido: 'CB-0030' },
            { presuId: 8234738, idCli: '95', cb: 'CB-0056', bcId: 87, prohibido: 'CB-NODO-002' },
            { presuId: 8234968, idCli: '105', cb: 'CB-0009', bcId: 21, prohibido: 'CB-0069' }
        ];
        for (const ck of checksPresuDobles) {
            const ec = await estadoCuentaPresupuestoService.obtenerEstadoCuentaParaPresupuesto(ck.presuId, pool);
            assert.strictEqual(ec.tiene_cuenta, true, `Presu #${ck.presuId} (${ck.idCli}) debe tener CC`);
            assert.strictEqual(ec.codigo_bunker_cliente, ck.cb, `Presu #${ck.presuId} debe ser ${ck.cb}, no ${ec.codigo_bunker_cliente}`);
            assert.notStrictEqual(ec.codigo_bunker_cliente, ck.prohibido);
            const ctx = await creditoAnticipadoService.obtenerContextoPresupuestoCredito(ck.presuId, pool);
            assert.strictEqual(ctx.presupuesto.bunker_cliente_id, ck.bcId, `Contexto crédito #${ck.presuId} debe ser bc.id=${ck.bcId}`);
        }

        // 4 legacy sin Búnker
        for (const presuLeg of [8234132, 8234107, 8233906, 8234064]) {
            const ecLeg = await estadoCuentaPresupuestoService.obtenerEstadoCuentaParaPresupuesto(presuLeg, pool);
            assert.strictEqual(ecLeg.tiene_cuenta, false, `Presu legacy #${presuLeg} no debe tener CC`);
            assert.strictEqual(ecLeg.motivo_sin_cuenta, 'SIN_CLIENTE_BUNKER', `Presu legacy #${presuLeg} debe dar SIN_CLIENTE_BUNKER`);
        }

        // listarPedidosPendientesLiberacionParaBanco ejecuta limpio
        const pendientesBanco = await creditoAnticipadoService.listarPedidosPendientesLiberacionParaBanco(pool);
        assert.ok(Array.isArray(pendientesBanco), 'listarPedidosPendientesLiberacionParaBanco debe retornar un array');

        // PoliticasDescuentoService
        const pol15 = await PoliticasDescuentoService.obtenerPoliticaPorCliente('15', pool);
        assert.strictEqual(pol15.codigo_bunker_cliente, 'CB-0070');
        assert.strictEqual(pol15.lista_nombre, 'Gastronomicos');
        assert.strictEqual(pol15.saldo_cuenta_corriente, 0);

        const pol26 = await PoliticasDescuentoService.obtenerPoliticaPorCliente('26', pool);
        assert.strictEqual(pol26.codigo_bunker_cliente, 'CB-0035');
        assert.strictEqual(pol26.lista_nombre, 'Dietetica');

        const pol42 = await PoliticasDescuentoService.obtenerPoliticaPorCliente('42', pool);
        assert.strictEqual(pol42.codigo_bunker_cliente, 'CB-0014');
        assert.strictEqual(pol42.lista_nombre, 'Dietetica');

        const pol44 = await PoliticasDescuentoService.obtenerPoliticaPorCliente('44', pool);
        assert.strictEqual(pol44.codigo_bunker_cliente, 'CB-0057');
        assert.strictEqual(pol44.lista_nombre, 'Dietetica');

        const pol7 = await PoliticasDescuentoService.obtenerPoliticaPorCliente('7', pool);
        assert.strictEqual(pol7.codigo_bunker_cliente, null, 'Legacy 7 no debe vincularse a CB-0002 en PoliticasDescuentoService');

        const polPk15 = await PoliticasDescuentoService.obtenerPoliticaPorCliente({ bunkerClienteId: 15 }, pool);
        assert.strictEqual(polPk15.codigo_bunker_cliente, 'CB-0004');
        assert.strictEqual(polPk15.lista_nombre, 'Berisso');

        console.log('✅ Test 2 PASS — Servicios de Estado Cuenta, Crédito, WA/Email y Políticas 100% aislados');

        // =====================================================================
        // TEST 3: Endpoints HTTP reales contra servidor Presupuestos Lab (:3199)
        // =====================================================================
        let srvLogTail = '';
        srvProc = spawn(process.execPath, [path.join(__dirname, '../src/presupuestos/app.js')], {
            cwd: path.join(__dirname, '..'),
            env: {
                ...process.env,
                DB_NAME: 'etiquetas_pruebas',
                LAMDA_MODO_LABORATORIO: 'true',
                PRESUPUESTOS_PORT: String(PORT_PRESU)
            },
            stdio: ['ignore', 'pipe', 'pipe']
        });
        srvProc.stdout.on('data', d => { srvLogTail = (srvLogTail + d.toString('utf8')).slice(-3000); });
        srvProc.stderr.on('data', d => { srvLogTail = (srvLogTail + d.toString('utf8')).slice(-3000); });
        try {
            await esperarServidor(`http://127.0.0.1:${PORT_PRESU}/health`, 25000);
        } catch (err) {
            console.error('--- LOG SERVIDOR 3199 ---\n' + srvLogTail);
            throw err;
        }
        const base = `http://127.0.0.1:${PORT_PRESU}/api/presupuestos`;

        // impresion-extras
        const extrasCases = [
            { id: 8234963, tieneCuenta: true, cb: 'CB-0070', lista: 'Gastronomicos' },
            { id: 8234922, tieneCuenta: true, cb: 'CB-0035', lista: 'Dietetica' },
            { id: 8234924, tieneCuenta: true, cb: 'CB-0014', lista: 'Dietetica' },
            { id: 8234796, tieneCuenta: true, cb: 'CB-0057', lista: 'Dietetica' },
            { id: 8234132, tieneCuenta: false, cb: null, lista: null }
        ];
        for (const ecCase of extrasCases) {
            const resp = await fetch(`${base}/${ecCase.id}/impresion-extras`);
            assert.strictEqual(resp.status, 200, `GET /${ecCase.id}/impresion-extras HTTP 200`);
            const json = await resp.json();
            assert.strictEqual(json.success, true);
            assert.strictEqual(json.data.estado_cuenta.tiene_cuenta, ecCase.tieneCuenta);
            if (ecCase.tieneCuenta) {
                assert.strictEqual(json.data.estado_cuenta.codigo_bunker_cliente, ecCase.cb);
                if (json.data.politica_comercial) {
                    assert.strictEqual(json.data.politica_comercial.lista_nombre, ecCase.lista);
                }
            }
        }

        // contexto-comercial
        const ctxHttp15 = await (await fetch(`${base}/contexto-comercial/15`)).json();
        assert.strictEqual(ctxHttp15.success, true);
        assert.strictEqual(ctxHttp15.data.cliente.codigo_bunker_cliente, 'CB-0070');

        const ctxHttp26 = await (await fetch(`${base}/contexto-comercial/26`)).json();
        assert.strictEqual(ctxHttp26.success, true);
        assert.strictEqual(ctxHttp26.data.cliente.codigo_bunker_cliente, 'CB-0035');

        // precios & sugerencias (verifica la lista exacta sin cruce Berisso/Gastronomicos)
        const pre15 = await (await fetch(`${base}/precios?cliente_id=15&articulo_numero=FGCX1K&usar_precios_bunker=true`)).json();
        assert.strictEqual(pre15.success, true);
        assert.strictEqual(pre15.data.lista_id, 7, `precios cliente 15 debe usar lista 7 (Gastronomicos), recibió ${pre15.data.lista_id}`);
        assert.strictEqual(pre15.data.lista_nombre, 'Gastronomicos');
        assert.ok(Math.abs(pre15.data.valor1 - 44100) < 5, `FGCX1K neto Gastronomicos esperado ~44100, recibió ${pre15.data.valor1}`);

        const sug15 = await (await fetch(`${base}/articulos/sugerencias?q=FGCX1K&cliente_id=15&usar_precios_bunker=true`)).json();
        assert.strictEqual(sug15.success, true);
        const fgcItem = (sug15.data || []).find(a => a.codigo === 'FGCX1K' || a.articulo_numero === 'FGCX1K' || a.codigo_barras === 'FGCX1K');
        assert.ok(fgcItem, 'Sugerencias debe encontrar FGCX1K para cliente 15');
        assert.strictEqual(fgcItem.lista_nombre, 'Gastronomicos', `sugerencias cliente 15 debe usar Gastronomicos, recibió ${fgcItem.lista_nombre}`);

        const pre42 = await (await fetch(`${base}/precios?cliente_id=42&articulo_numero=CRx25B&usar_precios_bunker=true`)).json();
        assert.strictEqual(pre42.success, true);
        assert.strictEqual(pre42.data.lista_id, 5, `precios cliente 42 debe usar lista 5 (Dietetica), recibió ${pre42.data.lista_id}`);
        assert.strictEqual(pre42.data.lista_nombre, 'Dietetica');

        const pre44 = await (await fetch(`${base}/precios?cliente_id=44&articulo_numero=MCR50/60X5&usar_precios_bunker=true`)).json();
        assert.strictEqual(pre44.success, true);
        assert.strictEqual(pre44.data.lista_id, 5, `precios cliente 44 debe usar lista 5 (Dietetica), recibió ${pre44.data.lista_id}`);
        assert.strictEqual(pre44.data.lista_nombre, 'Dietetica');

        // auditoria-rentabilidad
        const audCases = [
            { cliente_id: 15, listaEsperada: 'Gastronomicos' },
            { cliente_id: 42, listaEsperada: 'Dietetica' },
            { cliente_id: 44, listaEsperada: 'Dietetica' }
        ];
        for (const ac of audCases) {
            const respAud = await fetch(`${base}/auditoria-rentabilidad`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    cliente_id: ac.cliente_id,
                    usar_precios_bunker: true,
                    items: [{ articulo: 'FGCX1K', descripcion: 'Fruta Glaseada Cereza x 1kg', cantidad: 1, valor1: 40000, iva: 21 }]
                })
            });
            assert.strictEqual(respAud.status, 200);
            const jsonAud = await respAud.json();
            assert.strictEqual(jsonAud.success, true);
            assert.strictEqual(
                jsonAud.data.cabecera.lista_bunker_nombre,
                ac.listaEsperada,
                `auditoria-rentabilidad cliente ${ac.cliente_id} debe resolver ${ac.listaEsperada}, recibió ${jsonAud.data.cabecera.lista_bunker_nombre}`
            );
        }

        console.log('✅ Test 3 PASS — Endpoints HTTP (impresion-extras, contexto-comercial, precios, sugerencias, auditoria) verificados');

        // =====================================================================
        // TEST 4: Barrido integral sobre el 100% de los presupuestos en etiquetas_pruebas
        // =====================================================================
        const sweepRes = await pool.query(`
            SELECT
                p.id,
                TRIM(COALESCE(p.id_cliente, '')) AS id_cliente,
                c.cliente_id AS legacy_cliente_id,
                c.cuit AS legacy_cuit,
                bc.id AS bc_id,
                bc.codigo_bunker_cliente,
                bc.lomas_soft_id,
                bc.cuit_cuil AS bc_cuit,
                EXISTS (
                    SELECT 1 FROM public.bunker_clientes bc_chk
                    WHERE TRIM(COALESCE(p.id_cliente, '')) ~ '^[0-9]+$'
                      AND LENGTH(TRIM(COALESCE(p.id_cliente, ''))) < 10
                      AND TRIM(COALESCE(bc_chk.lomas_soft_id, '')) ~ '^[0-9]+$'
                      AND LENGTH(TRIM(COALESCE(bc_chk.lomas_soft_id, ''))) < 10
                      AND CAST(TRIM(bc_chk.lomas_soft_id) AS integer) = CAST(TRIM(p.id_cliente) AS integer)
                ) AS existe_bunker_por_lomas
            FROM public.presupuestos p
            ${sqlJoinClientesDesdePresupuesto('p', 'c')}
            ${sqlLateralBunkerDesdePresupuesto('p', 'c', 'bc')}
            ORDER BY p.id ASC
        `);

        let total = 0;
        let resueltosBunker = 0;
        let legacySinBunker = 0;
        let crucesLomas = 0;
        let falsosPositivosLegacy = 0;
        const discrepanciasCuit = [];
        const clientesCuitVistos = new Set();

        for (const r of sweepRes.rows) {
            total += 1;
            const esNum = /^[0-9]+$/.test(r.id_cliente) && r.id_cliente.length < 10;
            const idNum = esNum ? parseInt(r.id_cliente, 10) : null;

            if (r.bc_id !== null) {
                resueltosBunker += 1;
                if (esNum) {
                    const lomasNum = (r.lomas_soft_id && /^[0-9]+$/.test(String(r.lomas_soft_id).trim()))
                        ? parseInt(String(r.lomas_soft_id).trim(), 10)
                        : null;
                    if (!r.existe_bunker_por_lomas) {
                        falsosPositivosLegacy += 1;
                        console.error(`❌ Falso positivo legacy en presu #${r.id} (id_cliente='${r.id_cliente}') -> ${r.codigo_bunker_cliente}`);
                    } else if (lomasNum !== idNum) {
                        crucesLomas += 1;
                        console.error(`❌ Cruce lomas_soft_id en presu #${r.id} (id_cliente='${r.id_cliente}') -> ${r.codigo_bunker_cliente} (lomas='${r.lomas_soft_id}')`);
                    }
                }
                const cLeg = String(r.legacy_cuit || '').replace(/\D/g, '');
                const cBc = String(r.bc_cuit || '').replace(/\D/g, '');
                if (cLeg.length >= 8 && cBc.length >= 8 && cLeg !== cBc) {
                    const k = `${r.id_cliente}|${r.codigo_bunker_cliente}|${cLeg}|${cBc}`;
                    if (!clientesCuitVistos.has(k)) {
                        clientesCuitVistos.add(k);
                        discrepanciasCuit.push({
                            ejemplo_presu: r.id,
                            id_cliente: r.id_cliente,
                            codigo_bunker: r.codigo_bunker_cliente,
                            legacy_cuit: cLeg,
                            bunker_cuit: cBc
                        });
                    }
                }
            } else {
                legacySinBunker += 1;
                if (r.existe_bunker_por_lomas) {
                    crucesLomas += 1;
                    console.error(`❌ Falso negativo en presu #${r.id} (id_cliente='${r.id_cliente}') -> NULL aunque existe en bunker_clientes`);
                }
            }
        }

        assert.strictEqual(crucesLomas, 0, `Barrido global detectó ${crucesLomas} cruces o falsos negativos de lomas_soft_id`);
        assert.strictEqual(falsosPositivosLegacy, 0, `Barrido global detectó ${falsosPositivosLegacy} falsos positivos legacy`);

        console.log(`✅ Test 4 PASS — Barrido 100% presupuestos: total=${total}, resueltos_bunker=${resueltosBunker}, legacy_sin_bunker=${legacySinBunker}, cruces_id=0, falsos_positivos=0`);
        if (discrepanciasCuit.length > 0) {
            console.log(`ℹ️ Discrepancias históricas de CUIT detectadas (mismo lomas_soft_id, revisar datos maestros): ${discrepanciasCuit.length}`);
            console.table(discrepanciasCuit);
        } else {
            console.log('ℹ️ Coherencia fiscal CUIT (Legacy ↔ Búnker): 0 discrepancias en toda la tabla.');
        }

        console.log('\n🎉 SUITE ANTI-COLISIÓN NIVEL 1: 100% PASS (SOLO LECTURA, 0 RESIDUOS)');
    } finally {
        if (srvProc) {
            try { srvProc.kill('SIGTERM'); } catch (_) {}
        }
        await pool.end();
    }
}

run().catch(err => {
    console.error('❌ FALLO EN SUITE ANTI-COLISIÓN:', err);
    process.exit(1);
});
