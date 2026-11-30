'use strict';

/**
 * Suite de verificación automatizada (100% mockeada, 0 envíos reales)
 * para las Piezas A + B + C + D del envío masivo de saldos por WhatsApp/Email.
 *
 * Ejecutar únicamente en Modo Laboratorio (`etiquetas_pruebas` + `LAMDA_MODO_LABORATORIO=true`).
 */

const assert = require('assert');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
if (dbName !== 'etiquetas_pruebas' || (flagLab !== 'true' && flagLab !== '1')) {
    console.error(`❌ [SEGURIDAD] Abortando: DB_NAME=${dbName}, LAMDA_MODO_LABORATORIO=${flagLab}. Esta suite solo puede ejecutarse en Laboratorio (etiquetas_pruebas).`);
    process.exit(1);
}

// Candado absoluto: prohibir cualquier fetch real a :3004, lamdaser.com, SMTP o red externa
global.fetch = async (url) => {
    throw new Error(`SEGURIDAD: prohibido realizar llamadas HTTP reales en suite de pruebas (${url})`);
};

const { getSharedPool } = require('../src/shared/pgPoolFactory');
const { parsearRespuestaApiSegura } = require('../src/shared/apiSafeParser');
const { esRutaIgnoradaB2BAutoSync } = require('../src/actualizaPrecios/b2bAutoSyncTrigger');
const whatsappService = require('../src/facturacion/services/whatsappService');
const ccCtrl = require('../src/logistica/controllers/cuentaCorrienteController');
const lotesSvc = require('../src/logistica/services/lotesEnvioSaldoService');

function crearMockResponse({ status = 200, contentType = 'application/json', body = '' }) {
    const ok = status >= 200 && status < 300;
    return {
        ok,
        status,
        headers: {
            get(name) {
                if (String(name || '').toLowerCase() === 'content-type') return contentType;
                return null;
            }
        },
        async text() {
            return body;
        }
    };
}

async function testPiezaC() {
    console.log('\n🧪 [1/5] Pieza C: Guardia anti-tormenta ready/authenticated + Cola FIFO + exclusión B2B-AUTO-SYNC...');

    // 1a. Guardia ciclo ready + cooldown 5 min
    const guardia = whatsappService.crearGuardiaCicloReady({ cooldownMs: 5 * 60 * 1000 });
    assert.strictEqual(guardia.debeIgnorarAuthenticated('CONECTANDO'), false);

    const r1 = guardia.registrarReady(1000);
    assert.deepStrictEqual(r1, { primeraVez: true, ejecutarSyncAuto: true }, '1er ready debe inicializar y autorizar sync');
    guardia.marcarSyncAutoEjecutado(1000);
    assert.strictEqual(guardia.debeIgnorarAuthenticated('CONECTADO'), true, 'authenticated con CONECTADO debe ignorarse');

    for (let i = 0; i < 10; i++) {
        const rep = guardia.registrarReady(2000 + i * 100);
        assert.deepStrictEqual(rep, { primeraVez: false, ejecutarSyncAuto: false }, `ready repetido #${i + 1} no debe relanzar sync`);
    }

    guardia.resetearSesion();
    const rPostResetDentroCooldown = guardia.registrarReady(60 * 1000);
    assert.deepStrictEqual(rPostResetDentroCooldown, { primeraVez: true, ejecutarSyncAuto: false }, 'tras reconexión rápida debe respetar cooldown 5 min');

    guardia.resetearSesion();
    const rPostCooldown = guardia.registrarReady(1000 + (5 * 60 * 1000) + 1);
    assert.deepStrictEqual(rPostCooldown, { primeraVez: true, ejecutarSyncAuto: true }, 'vencido el cooldown de 5 min debe volver a habilitar sync');

    // 1b. Cola FIFO estrictamente serial
    const cola = whatsappService.crearColaEnviosFifo();
    assert.strictEqual(cola.tieneEnviosActivos(), false);
    let concurrencia = 0;
    let maxConcurrencia = 0;
    const ordenEjecucion = [];

    const lanzar = (idx, delayMs) => cola.encolar(`tarea-${idx}`, async () => {
        concurrencia += 1;
        maxConcurrencia = Math.max(maxConcurrencia, concurrencia);
        assert.strictEqual(cola.tieneEnviosActivos(), true, 'tieneEnviosActivos debe ser true mientras corre envío');
        await new Promise(r => setTimeout(r, delayMs));
        ordenEjecucion.push(idx);
        concurrencia -= 1;
        return idx * 10;
    });

    const resultadosCola = await Promise.all([lanzar(1, 80), lanzar(2, 60), lanzar(3, 40)]);
    assert.deepStrictEqual(resultadosCola, [10, 20, 30]);
    assert.strictEqual(maxConcurrencia, 1, 'La cola FIFO debe garantizar concurrencia máxima 1');
    assert.deepStrictEqual(ordenEjecucion, [1, 2, 3], 'La cola FIFO debe respetar el orden estricto de llegada');
    assert.strictEqual(cola.tieneEnviosActivos(), false, 'Al finalizar todos los envíos debe liberar estado activo');

    // 1c. Exclusión de previsualizar-lote-saldos y lotes-envio en B2B-AUTO-SYNC
    assert.strictEqual(esRutaIgnoradaB2BAutoSync('/api/logistica/bunker/cuentas-corrientes/previsualizar-lote-saldos'), true);
    assert.strictEqual(esRutaIgnoradaB2BAutoSync('/api/logistica/bunker/cuentas-corrientes/lotes-envio'), true);
    assert.strictEqual(esRutaIgnoradaB2BAutoSync('/api/logistica/bunker/cuentas-corrientes/10/movimientos'), false);

    console.log('✅ [1/5] Pieza C verificada correctamente.');
}

async function testPiezaA() {
    console.log('\n🧪 [2/5] Pieza A: Timeouts dinámicos + cero 502/503/504 + parser tolerante a HTML...');

    const {
        calcularTimeoutWhatsappMs,
        normalizarStatusSeguroCloudflare,
        invocarEnvioDocumentoWhatsappInterno
    } = ccCtrl._testHelpers;

    assert.strictEqual(calcularTimeoutWhatsappMs(1), 45000);
    assert.strictEqual(calcularTimeoutWhatsappMs(2), 50000);
    assert.strictEqual(calcularTimeoutWhatsappMs(3), 75000);
    assert.strictEqual(calcularTimeoutWhatsappMs(5), 90000);

    assert.strictEqual(normalizarStatusSeguroCloudflare(504), 408);
    assert.strictEqual(normalizarStatusSeguroCloudflare(502), 500);
    assert.strictEqual(normalizarStatusSeguroCloudflare(503), 500);
    assert.strictEqual(normalizarStatusSeguroCloudflare(422), 422);

    // Simulación 2 teléfonos OK con mock de fetch
    const res2Tel = await invocarEnvioDocumentoWhatsappInterno({
        destinatarios: '5492215857740, 5492213032083',
        pdfBase64: 'JVBERi0xLjQK',
        filename: 'cuenta_corriente_CB-0028.pdf',
        mensajeTexto: 'Prueba 2 teléfonos',
        timeoutMs: calcularTimeoutWhatsappMs(2),
        fetchImpl: async () => crearMockResponse({
            status: 200,
            body: JSON.stringify({
                success: true,
                data: {
                    resultados: [
                        { numero: '5492215857740', success: true, msgId: 'MOCK_MSG_1' },
                        { numero: '5492213032083', success: true, msgId: 'MOCK_MSG_2' }
                    ]
                }
            })
        })
    });
    assert.strictEqual(res2Tel.ok, true);
    assert.strictEqual(res2Tel.httpStatus, 200);
    assert.strictEqual(res2Tel.msgIds.length, 2);

    // Simulación AbortError (timeout) -> debe responder 408 JSON y estado INCIERTO_TIMEOUT (jamás 504)
    const resAbort = await invocarEnvioDocumentoWhatsappInterno({
        destinatarios: '5492216781162',
        pdfBase64: 'JVBERi0xLjQK',
        filename: 'cuenta_corriente_CB-0055.pdf',
        mensajeTexto: 'Prueba timeout',
        timeoutMs: 25,
        fetchImpl: (_url, opts) => new Promise((_resolve, reject) => {
            opts.signal.addEventListener('abort', () => {
                const err = new Error('The operation was aborted');
                err.name = 'AbortError';
                reject(err);
            });
        })
    });
    assert.strictEqual(resAbort.ok, false);
    assert.strictEqual(resAbort.httpStatus, 408);
    assert.strictEqual(resAbort.estado_entrega, 'INCIERTO_TIMEOUT');

    // Simulación de parser frontend ante HTML Cloudflare 504, HTML 502, JSON 408 y JSON 200
    const p504Html = await parsearRespuestaApiSegura(crearMockResponse({
        status: 504,
        contentType: 'text/html; charset=UTF-8',
        body: '<!DOCTYPE html><html><head><title>504 Gateway Time-out</title></head><body>Cloudflare</body></html>'
    }));
    assert.strictEqual(p504Html.ok, false);
    assert.strictEqual(p504Html.isHtml, true);
    assert.strictEqual(p504Html.incierto, true);
    assert.ok(/Entrega incierta/i.test(p504Html.message), 'Debe advertir entrega incierta ante HTML 504');

    const p502Html = await parsearRespuestaApiSegura(crearMockResponse({
        status: 502,
        contentType: 'text/html',
        body: '<!DOCTYPE html><html><body>502 Bad Gateway</body></html>'
    }));
    assert.strictEqual(p502Html.ok, false);
    assert.strictEqual(p502Html.incierto, true);

    const p408Json = await parsearRespuestaApiSegura(crearMockResponse({
        status: 408,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, estado_entrega: 'INCIERTO_TIMEOUT', message: 'Excedió 45s' })
    }));
    assert.strictEqual(p408Json.ok, false);
    assert.strictEqual(p408Json.incierto, true);
    assert.ok(/verificar en crm whatsapp/i.test(p408Json.message));

    const p200Json = await parsearRespuestaApiSegura(crearMockResponse({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, message: 'Enviado OK' })
    }));
    assert.strictEqual(p200Json.ok, true);
    assert.strictEqual(p200Json.incierto, false);

    console.log('✅ [2/5] Pieza A verificada correctamente.');
}

async function testFastPathDDL(pool) {
    console.log('\n🧪 [3/5] Fast-path DDL (0 DDL en segunda invocación)...');
    const firstRun = await lotesSvc.asegurarEsquemaLotesEnvioCC(pool);
    assert.strictEqual(firstRun.ok, true);

    const secondRun = await lotesSvc.asegurarEsquemaLotesEnvioCC(pool);
    assert.deepStrictEqual(secondRun, { ok: true, fast_path: true, ddl_emitidos: 0 }, 'El segundo arranque debe hacer 0 DDL (fast_path: true)');
    console.log('✅ [3/5] Fast-path DDL verificado:', JSON.stringify(secondRun));
}

async function obtenerCuentasPrueba(pool) {
    const res = await pool.query(`
        SELECT cc.id AS cuenta_corriente_id, cc.saldo,
               bc.id AS cliente_id, bc.codigo_bunker_cliente, bc.cliente_nombre
        FROM public.factura_cuentas_corrientes cc
        JOIN public.bunker_clientes bc ON bc.codigo_bunker_cliente = cc.codigo_bunker_cliente
        WHERE COALESCE(cc.estado, 'ACTIVA') <> 'ARCHIVADA_UNIFICADA'
        ORDER BY cc.id ASC
        LIMIT 2
    `);
    assert.ok(res.rows.length >= 2, 'etiquetas_pruebas debe tener al menos 2 cuentas corrientes activas');
    return res.rows;
}

async function testPiezaDIdempotencia(pool, cuentas) {
    console.log('\n🧪 [4/5] Pieza D: Resguardo idempotente 20 min + bypass forzar_reenvio (BEGIN ... ROLLBACK)...');
    const c1 = cuentas[0];
    const tel1 = '5492219991101';
    const filename1 = `cuenta_corriente_${c1.codigo_bunker_cliente}.pdf`;
    const saldoFmt1 = '$ 150.000,00';

    const txClient = await pool.connect();
    try {
        await txClient.query('BEGIN');

        // Insertar mensaje saliente sintético hace 5 minutos en crm_whatsapp_mensajes
        const msgIdReciente = `MOCK_IDEMP_5M_${Date.now()}`;
        await txClient.query(`
            INSERT INTO public.crm_whatsapp_mensajes (
                msg_id, chat_id, bunker_cliente_id, from_me, cuerpo,
                tipo_mensaje, media_filename, media_mimetype, ack, origen_envio, fecha_mensaje, created_at
            ) VALUES (
                $1, $2, $3, true, $4,
                'document', $5, 'application/pdf', 2, 'lamda_documento',
                LOCALTIMESTAMP - INTERVAL '5 minutes', LOCALTIMESTAMP - INTERVAL '5 minutes'
            )
        `, [
            msgIdReciente,
            `${tel1}@c.us`,
            c1.cliente_id,
            `📄 [${filename1}] Te adjunto resumen.\n\n💰 *Saldo consolidado actual:* *${saldoFmt1}*`,
            filename1
        ]);

        const dup5 = await lotesSvc.verificarDuplicadoEnvioSaldoReciente(txClient, {
            cuentaCorrienteId: c1.cuenta_corriente_id,
            canal: 'WHATSAPP',
            destino: tel1,
            filename: filename1,
            saldoConsolidado: Number(c1.saldo || 0),
            saldoFmt: saldoFmt1,
            modoCorte: 'todo',
            detallado: false
        });
        assert.strictEqual(dup5.duplicado, true, 'Debe bloquear envío duplicado dentro de los 20 minutos');
        assert.strictEqual(dup5.msg_id_previo, msgIdReciente);
        assert.ok(dup5.minutos_desde_envio >= 4 && dup5.minutos_desde_envio <= 6, `Minutos esperados ~5, obtenido: ${dup5.minutos_desde_envio}`);
        assert.ok(/Ya enviado hace \d+ min — evitado duplicado/.test(dup5.mensaje), `Mensaje inesperado: ${dup5.mensaje}`);

        // Insertar mensaje de hace 25 minutos para otro teléfono -> NO debe bloquear
        const tel25 = '5492219991102';
        await txClient.query(`
            INSERT INTO public.crm_whatsapp_mensajes (
                msg_id, chat_id, bunker_cliente_id, from_me, cuerpo,
                tipo_mensaje, media_filename, media_mimetype, ack, origen_envio, fecha_mensaje, created_at
            ) VALUES (
                $1, $2, $3, true, $4,
                'document', $5, 'application/pdf', 2, 'lamda_documento',
                LOCALTIMESTAMP - INTERVAL '25 minutes', LOCALTIMESTAMP - INTERVAL '25 minutes'
            )
        `, [
            `MOCK_IDEMP_25M_${Date.now()}`,
            `${tel25}@c.us`,
            c1.cliente_id,
            `📄 [${filename1}] Te adjunto resumen viejo.`,
            filename1
        ]);

        const dup25 = await lotesSvc.verificarDuplicadoEnvioSaldoReciente(txClient, {
            cuentaCorrienteId: c1.cuenta_corriente_id,
            canal: 'WHATSAPP',
            destino: tel25,
            filename: filename1,
            saldoConsolidado: Number(c1.saldo || 0),
            saldoFmt: saldoFmt1,
            modoCorte: 'todo',
            detallado: false
        });
        assert.strictEqual(dup25.duplicado, false, 'Un envío de hace 25 min debe expirar de la ventana de 20 min');

        // Lote con forzar_reenvio: false -> debe omitir tel1 sin llamar al mock
        let despachosMock = 0;
        const { lote: loteNoForce } = await lotesSvc.crearLoteEnvio(txClient, {
            forzarReenvio: false,
            items: [{
                cliente_id: c1.cliente_id,
                cuenta_corriente_id: c1.cuenta_corriente_id,
                codigo_bunker_cliente: c1.codigo_bunker_cliente,
                cliente_nombre: c1.cliente_nombre,
                saldo_consolidado: Number(c1.saldo || 0),
                saldo_fmt: saldoFmt1,
                whatsapp: [tel1],
                email: []
            }]
        });
        const resNoForce = await lotesSvc.procesarLoteEnvioEnSegundoPlano(loteNoForce.id, {
            runner: txClient,
            pausaEntreItemsMs: 0,
            prepararContextoClienteFn: async () => ({
                filename: filename1,
                saldoInfo: { saldoConsolidado: Number(c1.saldo || 0), saldoConsolidadoFmt: saldoFmt1 },
                parametrosReporte: { modo_corte: 'todo', detallado: false }
            }),
            despacharItemFn: async () => {
                despachosMock += 1;
                return { ok: true, msgId: 'NO_DEBERIA_CORRER' };
            }
        });
        assert.strictEqual(despachosMock, 0, 'Con forzar_reenvio:false no debe invocar despacho real/mock');
        assert.strictEqual(resNoForce.resumen.omitidos_duplicado, 1);
        assert.strictEqual(resNoForce.items[0].estado, 'OMITIDO_DUPLICADO');

        // Lote con forzar_reenvio: true -> sí debe despachar
        const { lote: loteForce } = await lotesSvc.crearLoteEnvio(txClient, {
            forzarReenvio: true,
            items: [{
                cliente_id: c1.cliente_id,
                cuenta_corriente_id: c1.cuenta_corriente_id,
                codigo_bunker_cliente: c1.codigo_bunker_cliente,
                cliente_nombre: c1.cliente_nombre,
                saldo_consolidado: Number(c1.saldo || 0),
                saldo_fmt: saldoFmt1,
                whatsapp: [tel1],
                email: []
            }]
        });
        const resForce = await lotesSvc.procesarLoteEnvioEnSegundoPlano(loteForce.id, {
            runner: txClient,
            pausaEntreItemsMs: 0,
            prepararContextoClienteFn: async () => ({
                filename: filename1,
                saldoInfo: { saldoConsolidado: Number(c1.saldo || 0), saldoConsolidadoFmt: saldoFmt1 },
                parametrosReporte: { modo_corte: 'todo', detallado: false }
            }),
            despacharItemFn: async () => {
                despachosMock += 1;
                return { ok: true, msgId: 'MOCK_FORCED_1', simulated: true };
            }
        });
        assert.strictEqual(despachosMock, 1, 'Con forzar_reenvio:true debe despachar el envío');
        assert.strictEqual(resForce.resumen.enviados, 1);
        assert.strictEqual(resForce.items[0].estado, 'ENVIADO');
        assert.strictEqual(resForce.items[0].msg_id, 'MOCK_FORCED_1');

        await txClient.query('ROLLBACK');
    } catch (err) {
        await txClient.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        txClient.release();
    }

    console.log('✅ [4/5] Pieza D verificada (0 residuos en BD).');
}

async function testPiezaBLotePollingYCancelacion(pool, cuentas) {
    console.log('\n🧪 [5/5] Pieza B: Lote 202 + polling + cache PDF multi-teléfono + cancelación EN_COLA sin cortar ENVIANDO...');
    const [c1, c2] = cuentas;
    const txClient = await pool.connect();

    try {
        await txClient.query('BEGIN');

        // 5a. Lote con cliente de 2 teléfonos + cliente de 1 teléfono
        const preparacionesPorCC = new Map();
        let concurrencia = 0;
        let maxConcurrencia = 0;
        let seqMsg = 0;

        const { lote: lote1 } = await lotesSvc.crearLoteEnvio(txClient, {
            forzarReenvio: true,
            items: [
                {
                    cliente_id: c1.cliente_id,
                    cuenta_corriente_id: c1.cuenta_corriente_id,
                    codigo_bunker_cliente: c1.codigo_bunker_cliente,
                    cliente_nombre: c1.cliente_nombre,
                    saldo_consolidado: Number(c1.saldo || 0),
                    saldo_fmt: '$ 10.000,00',
                    whatsapp: ['5492218880001', '5492218880002'],
                    email: []
                },
                {
                    cliente_id: c2.cliente_id,
                    cuenta_corriente_id: c2.cuenta_corriente_id,
                    codigo_bunker_cliente: c2.codigo_bunker_cliente,
                    cliente_nombre: c2.cliente_nombre,
                    saldo_consolidado: Number(c2.saldo || 0),
                    saldo_fmt: '$ 20.000,00',
                    whatsapp: ['5492218880003'],
                    email: []
                }
            ]
        });

        const estadoInicial = await lotesSvc.obtenerEstadoLote(txClient, lote1.id);
        assert.strictEqual(estadoInicial.lote.estado, 'EN_PROGRESO');
        assert.strictEqual(estadoInicial.resumen.total_items, 3);
        assert.strictEqual(estadoInicial.resumen.en_cola, 3);

        const workerPromise1 = lotesSvc.procesarLoteEnvioEnSegundoPlano(lote1.id, {
            runner: txClient,
            pausaEntreItemsMs: 10,
            prepararContextoClienteFn: async (ccId) => {
                preparacionesPorCC.set(ccId, (preparacionesPorCC.get(ccId) || 0) + 1);
                return {
                    filename: `cuenta_corriente_TEST_${ccId}.pdf`,
                    saldoInfo: { saldoConsolidado: 10000, saldoConsolidadoFmt: '$ 10.000,00' },
                    parametrosReporte: { modo_corte: 'todo', detallado: false }
                };
            },
            despacharItemFn: async ({ item }) => {
                concurrencia += 1;
                maxConcurrencia = Math.max(maxConcurrencia, concurrencia);
                await new Promise(r => setTimeout(r, 35));
                seqMsg += 1;
                concurrencia -= 1;
                return { ok: true, msgId: `MOCK_LOTE1_${seqMsg}_${item.destino}`, simulated: true };
            }
        });

        let estadoPoll = estadoInicial;
        let polls = 0;
        while (!estadoPoll.finalizado && polls < 40) {
            await new Promise(r => setTimeout(r, 30));
            estadoPoll = await lotesSvc.obtenerEstadoLote(txClient, lote1.id);
            polls += 1;
        }
        await workerPromise1;

        assert.strictEqual(estadoPoll.finalizado, true, 'El lote debe finalizar mediante polling');
        assert.strictEqual(estadoPoll.lote.estado, 'COMPLETADO');
        assert.strictEqual(estadoPoll.resumen.enviados, 3);
        assert.strictEqual(maxConcurrencia, 1, 'Los envíos del lote deben ejecutarse en serie estricta');
        assert.strictEqual(preparacionesPorCC.get(Number(c1.cuenta_corriente_id)), 1, 'Cliente con 2 teléfonos debe generar PDF 1 sola vez');

        // 5b. Lote con 4 ítems + cancelación en vuelo (ítem 1 ENVIANDO debe terminar ENVIADO; 2,3,4 CANCELADO)
        const { lote: lote2 } = await lotesSvc.crearLoteEnvio(txClient, {
            forzarReenvio: true,
            items: [
                {
                    cliente_id: c1.cliente_id,
                    cuenta_corriente_id: c1.cuenta_corriente_id,
                    codigo_bunker_cliente: c1.codigo_bunker_cliente,
                    cliente_nombre: c1.cliente_nombre,
                    saldo_consolidado: Number(c1.saldo || 0),
                    saldo_fmt: '$ 10.000,00',
                    whatsapp: ['5492217770001', '5492217770002', '5492217770003', '5492217770004'],
                    email: []
                }
            ]
        });

        let primerItemEnVueloResolve;
        const primerItemEnVueloPromise = new Promise(r => { primerItemEnVueloResolve = r; });

        const workerPromise2 = lotesSvc.procesarLoteEnvioEnSegundoPlano(lote2.id, {
            runner: txClient,
            pausaEntreItemsMs: 10,
            prepararContextoClienteFn: async (ccId) => ({
                filename: `cuenta_corriente_CANCEL_${ccId}.pdf`,
                saldoInfo: { saldoConsolidado: 10000, saldoConsolidadoFmt: '$ 10.000,00' },
                parametrosReporte: { modo_corte: 'todo', detallado: false }
            }),
            despacharItemFn: async ({ item }) => {
                if (item.destino === '5492217770001') {
                    primerItemEnVueloResolve();
                }
                await new Promise(r => setTimeout(r, 150));
                return { ok: true, msgId: `MOCK_LOTE2_${item.destino}`, simulated: true };
            }
        });

        await primerItemEnVueloPromise;
        const cancelResp = await lotesSvc.cancelarLote(txClient, lote2.id);
        assert.strictEqual(cancelResp.cancelados_ahora, 3, 'Debe cancelar exactamente los 3 ítems que seguían EN_COLA');

        const estadoFinalLote2 = await workerPromise2;
        assert.strictEqual(estadoFinalLote2.lote.estado, 'CANCELADO');
        assert.strictEqual(estadoFinalLote2.items[0].estado, 'ENVIADO', 'El ítem que estaba ENVIANDO debe finalizar normalmente como ENVIADO');
        assert.strictEqual(estadoFinalLote2.items[1].estado, 'CANCELADO');
        assert.strictEqual(estadoFinalLote2.items[2].estado, 'CANCELADO');
        assert.strictEqual(estadoFinalLote2.items[3].estado, 'CANCELADO');

        await txClient.query('ROLLBACK');
    } catch (err) {
        await txClient.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        txClient.release();
    }

    console.log('✅ [5/5] Pieza B verificada (0 residuos en BD).');
}

async function main() {
    const pool = getSharedPool({ defaultMax: 10 });
    try {
        await testPiezaC();
        await testPiezaA();
        await testFastPathDDL(pool);
        const cuentas = await obtenerCuentasPrueba(pool);
        await testPiezaDIdempotencia(pool, cuentas);
        await testPiezaBLotePollingYCancelacion(pool, cuentas);
        console.log('\n🎉 SUITE COMPLETA APROBADA (0 envíos reales, 0 residuos en etiquetas_pruebas).');
    } finally {
        await pool.end().catch(() => {});
    }
}

main().catch((err) => {
    console.error('\n❌ FALLÓ LA VERIFICACIÓN:', err);
    process.exit(1);
});
