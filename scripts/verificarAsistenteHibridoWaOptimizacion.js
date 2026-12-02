/**
 * Script de Verificación Integral (100% Mockeado / Read-Only + ROLLBACK)
 * Verifica Bloques A, B, C y D de la optimización del Asistente Híbrido WA.
 * Uso: node scripts/verificarAsistenteHibridoWaOptimizacion.js
 */

'use strict';

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const assert = require('assert');
const vm = require('vm');
const express = require('express');

let okCount = 0;
function check(label, cond, extra = '') {
    if (!cond) {
        console.error(`❌ FALLO: ${label}${extra ? ` -> ${extra}` : ''}`);
        process.exitCode = 1;
        throw new Error(`Assertion failed: ${label}`);
    }
    okCount++;
    console.log(`✅ [${okCount}] ${label}${extra ? ` (${extra})` : ''}`);
}

function extraerTextoYContarPaginasPdf(pdfBuffer) {
    const rawLatin = pdfBuffer.toString('latin1');
    const pageMatches = rawLatin.match(/\/Type\s*\/Page\b(?!s)/g) || [];
    const textos = [rawLatin];
    const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let match;
    while ((match = streamRegex.exec(rawLatin)) !== null) {
        try {
            const compressed = Buffer.from(match[1], 'latin1');
            const inflated = zlib.inflateSync(compressed).toString('latin1');
            textos.push(inflated);
        } catch (_) {}
    }
    const unido = textos.join('\n');
    return {
        pageCount: pageMatches.length,
        rawText: unido,
        containsText(needle) {
            const norm = needle.toLowerCase();
            if (unido.toLowerCase().includes(norm)) return true;
            const hexDecoded = (unido.match(/<([0-9a-fA-F]{2,})>/g) || [])
                .map(h => {
                    const clean = h.slice(1, -1);
                    let out = '';
                    for (let i = 0; i + 1 < clean.length; i += 2) {
                        out += String.fromCharCode(parseInt(clean.slice(i, i + 2), 16));
                    }
                    return out;
                })
                .join('');
            const hexCleanSpaces = hexDecoded.replace(/\s+/g, ' ');
            if (hexDecoded.toLowerCase().includes(norm) || hexCleanSpaces.toLowerCase().includes(norm)) return true;
            const literalsCompact = (unido.match(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g) || [])
                .map(s => s.slice(1, -1).replace(/\\([()\\])/g, '$1'))
                .join('');
            return literalsCompact.toLowerCase().includes(norm);
        }
    };
}

async function runTests() {
    console.log('🚀 Iniciando verificación integral del Asistente Híbrido WA (100% sin envíos reales)...\n');

    // =========================================================================
    // TEST A: Pool, Single-Flight, Envío Resiliente y Tracker Multi-Burbuja
    // =========================================================================
    console.log('--- TEST A: Pool DB, Single-Flight & Envío Multi-Burbuja Idempotente ---');
    const pool = require('../src/usuarios/pool');
    check('Pool compartido en :3000 subido a defaultMax = 20', pool.options?.max === 20, `max=${pool.options?.max}`);

    const planSvcSrc = fs.readFileSync(path.resolve(__dirname, '../src/app-etiquetas/services/planTrabajoDepositoService.js'), 'utf8');
    check('planTrabajoDepositoService implementa single-flight (inFlightPlanPromise)', /let inFlightPlanPromise = null/.test(planSvcSrc) && /CACHE_TTL_MS = 20 \* 1000/.test(planSvcSrc));

    const serverSrc = fs.readFileSync(path.resolve(__dirname, '../src/app-etiquetas/server.js'), 'utf8');
    check('server.js implementa caché TTL 15s + single-flight + invalidación en /pizarra/resumen_operativo',
        /RESUMEN_OPERATIVO_CACHE_TTL_MS = 15 \* 1000/.test(serverSrc)
        && /inFlightResumenOperativo/.test(serverSrc)
        && /invalidarCacheResumenOperativo\(\)/.test(serverSrc)
    );

    const crmRouter = require('../src/app-etiquetas/routes/crmWhatsappHub');
    const origFetch = global.fetch;
    const origPoolQuery = pool.query.bind(pool);

    // Simular fallo de BD post-envío cuando :3004 ya respondió success: true
    try {
        const appTest = express();
        appTest.use(express.json());
        appTest.use('/api', crmRouter);

        let selectPreCount = 0;
        let fetchUrlCalled = '';
        global.fetch = async (url, opts) => {
            fetchUrlCalled = String(url);
            if (fetchUrlCalled.includes(':3004/facturacion/whatsapp/enviar-mensaje')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ success: true, msgId: 'MOCK_MSG_123', detalles: [{ numero: '5492214001714', success: true, msgId: 'MOCK_MSG_123' }] })
                };
            }
            throw new Error(`Fetch inesperado en Test A: ${fetchUrlCalled}`);
        };
        pool.query = async (sql, params) => {
            const q = String(sql || '');
            if (q.includes('SELECT * FROM public.crm_whatsapp_chats')) {
                selectPreCount++;
            }
            if (q.includes('UPDATE public.crm_whatsapp_chats')) {
                throw new Error('timeout exceeded when trying to connect');
            }
            return origPoolQuery(sql, params);
        };

        const srv = await new Promise(resolve => {
            const s = appTest.listen(0, '127.0.0.1', () => resolve(s));
        });
        const port = srv.address().port;
        try {
            const r = await origFetch(`http://127.0.0.1:${port}/api/crm/whatsapp/chats/32902/enviar`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    mensajeTexto: 'Hola Nacho, te paso el detalle',
                    telefono: '5492214001714'
                })
            });
            const j = await r.json();
            check('POST /chats/:id/enviar con telefono directo evita pre-SELECT bloqueante', selectPreCount === 0);
            check('POST /chats/:id/enviar retorna HTTP 200 + msgId aunque falle UPDATE posterior en BD',
                r.status === 200 && j.success === true && j.msgId === 'MOCK_MSG_123' && /timeout exceeded/i.test(String(j.db_sync_warning || '')),
                `status=${r.status}, msgId=${j.msgId}`
            );
        } finally {
            await new Promise(resolve => srv.close(resolve));
        }
    } finally {
        global.fetch = origFetch;
        pool.query = origPoolQuery;
    }

    // Verificar máquina de estados idempotente multi-burbuja del frontend
    const mesaSrc = fs.readFileSync(path.resolve(__dirname, '../src/app-etiquetas/js/crm-whatsapp-mesa-agentes.js'), 'utf8');
    const hubSrc = fs.readFileSync(path.resolve(__dirname, '../src/app-etiquetas/js/crm-whatsapp-hub.js'), 'utf8');
    check('crm-whatsapp-hub.js implementa _envioProgreso por pieza y no reenvía ENVIADA',
        /_envioProgreso/.test(hubSrc)
        && /prog\.b1 !== 'ENVIADA'/.test(hubSrc)
        && /prog\.b2 !== 'ENVIADA'/.test(hubSrc)
        && /prog\.pdfEnsobrado !== 'ENVIADA'/.test(hubSrc)
    );

    const appGwSrc = fs.readFileSync(path.resolve(__dirname, '../src/logistica/app.js'), 'utf8');
    check('server.js y /gw/3000 deshabilitan ETag/Last-Modified y fuerzan no-store en HTML/JS',
        /etag:\s*false/.test(serverSrc)
        && /lastModified:\s*false/.test(serverSrc)
        && /cacheControl:\s*false/.test(serverSrc)
        && /onProxyRes:/.test(appGwSrc)
        && /no-store, no-cache, must-revalidate, proxy-revalidate/.test(appGwSrc)
    );

    // =========================================================================
    // TEST B: Latencia IA (Thinking Mínimo, 20s/15s, Fallback HTTP 400 y Voz 1 Viaje)
    // =========================================================================
    console.log('\n--- TEST B: Recorte de Latencia IA, Catálogo <= 30 y Dictado de Voz en 1 Viaje ---');
    const llmService = require('../src/services/whatsappAgenteHibridoLlmService');
    const llmSrc = fs.readFileSync(path.resolve(__dirname, '../src/services/whatsappAgenteHibridoLlmService.js'), 'utf8');
    check('invocarGemini25Flash usa timeouts 20s primario / 15s fallback y maxOutputTokens: 900 en razonar',
        /primaryTimeoutMs\s*=\s*20000/.test(llmSrc)
        && /fallbackTimeoutMs\s*=\s*15000/.test(llmSrc)
        && /preferirModeloRapido:\s*true/.test(llmSrc)
        && /maxOutputTokens:\s*900/.test(llmSrc)
    );

    const cfg35 = llmService.aplicarThinkingBudgetCeroSiFlash({}, 'gemini-3.5-flash');
    const cfg38 = llmService.aplicarThinkingBudgetCeroSiFlash({}, 'gemini-3.8-flash');
    const cfg25 = llmService.aplicarThinkingBudgetCeroSiFlash({}, 'gemini-2.5-flash');
    const cfg20 = llmService.aplicarThinkingBudgetCeroSiFlash({}, 'gemini-2.0-flash');
    check('aplicarThinkingBudgetCeroSiFlash asigna thinkingConfig exacto por familia (3.5 minimal, 3.8 low, 2.5 budget=0, 2.0 omitido)',
        cfg35?.thinkingConfig?.thinkingLevel === 'minimal'
        && cfg38?.thinkingConfig?.thinkingLevel === 'low'
        && cfg25?.thinkingConfig?.thinkingBudget === 0
        && cfg20?.thinkingConfig === undefined
    );

    const backupKey = process.env.GEMINI_API_KEY;
    if (!backupKey) process.env.GEMINI_API_KEY = 'MOCK_TEST_KEY';

    try {
        // Test B.0: HTTP 400 por thinkingConfig -> reintenta sin thinkingConfig limpiamente en el mismo modelo
        let callsRetry400 = 0;
        let secondCallHadThinking = true;
        global.fetch = async (url, opts) => {
            callsRetry400++;
            const b = JSON.parse(opts.body);
            if (callsRetry400 === 1) {
                return {
                    ok: false,
                    status: 400,
                    text: async () => JSON.stringify({ error: { code: 400, message: 'Thinking level is not supported for this model', status: 'INVALID_ARGUMENT' } })
                };
            }
            secondCallHadThinking = Boolean(b?.generationConfig?.thinkingConfig);
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    candidates: [{
                        content: {
                            parts: [{
                                text: JSON.stringify({
                                    situacion_dialogo: 'SALUDO',
                                    titulo_intencion: 'Saludo rápido',
                                    explicacion_razonamiento: 'Fallback sin thinking OK.',
                                    modo_accion_sugerido: 'SALUDO_PUNTUAL',
                                    codigos_articulos_seleccionados: [],
                                    codigos_articulos_pdf_sugeridos: [],
                                    sugerir_adjuntar_pdf: false,
                                    sugerir_adjuntar_pdf_cc: false,
                                    habilitar_gestion_factura: false,
                                    conceptos_excluidos: [],
                                    burbuja1_dialogo: 'Hola Sonia, buenas tardes.',
                                    tipo_burbuja2_determinista: 'VACIA',
                                    perfil_nodo_demo_sugerido: '',
                                    burbuja3_cierre: ''
                                })
                            }]
                        }
                    }],
                    usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 20, totalTokenCount: 60 }
                })
            };
        };
        const resRetry400 = await llmService.razonarAsistenciaHibridaClienteWa({
            clienteNombre: 'Sonia Fallback 400',
            contactoNombre: 'Sonia',
            mensajesRecientes: [{ id: 99, from_me: false, cuerpo: 'Hola buenas tardes', fecha_mensaje: '2026-12-01' }],
            agenteObjetivo: 'SALUDO_PUNTUAL',
            bunkerClienteId: 68,
            forzarRecalculo: true
        });
        check('HTTP 400 por thinkingConfig reintenta automáticamente sin thinkingConfig antes de fallar',
            callsRetry400 === 2 && secondCallHadThinking === false && /Sonia/i.test(resRetry400.burbuja1_dialogo)
        );
        // Test B.1: Voz webm en 1 solo viaje
        let voiceFetchCalls = 0;
        let voiceMimeSent = '';
        global.fetch = async (url, opts) => {
            voiceFetchCalls++;
            const body = JSON.parse(opts.body);
            voiceMimeSent = body?.contents?.[0]?.parts?.[0]?.inlineData?.mimeType || '';
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    candidates: [{ content: { parts: [{ text: 'sumale nueces por kilo' }] } }],
                    usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 10, totalTokenCount: 60 }
                })
            };
        };
        const tr = await llmService.transcribirAudioOggConGemini(Buffer.alloc(128, 7), 'audio/webm;codecs=opus', 'Test Voz');
        check('transcribirAudioOggConGemini envía audio/webm nativo en 1 solo viaje', voiceFetchCalls === 1 && voiceMimeSent === 'audio/webm' && tr === 'sumale nueces por kilo');

        // Test B.2: Razonamiento con 120 items -> <= 30 y omite CC en LOGISTICA_ENTREGAS
        let lastBodyPayload = null;
        let lastSysPrompt = '';
        global.fetch = async (url, opts) => {
            const parsedBody = JSON.parse(opts.body);
            lastSysPrompt = parsedBody?.systemInstruction?.parts?.[0]?.text || '';
            lastBodyPayload = JSON.parse(parsedBody?.contents?.[0]?.parts?.[0]?.text || '{}');
            lastBodyPayload._maxOutputTokens = parsedBody?.generationConfig?.maxOutputTokens;
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    candidates: [{
                        content: {
                            parts: [{
                                text: JSON.stringify({
                                    situacion_dialogo: 'COTIZACION',
                                    titulo_intencion: 'Consulta ciruelas',
                                    explicacion_razonamiento: 'Cotización directa.',
                                    modo_accion_sugerido: 'VENTAS_COTIZADOR',
                                    codigos_articulos_seleccionados: ['CIR01'],
                                    codigos_articulos_pdf_sugeridos: [],
                                    sugerir_adjuntar_pdf: false,
                                    sugerir_adjuntar_pdf_cc: false,
                                    habilitar_gestion_factura: false,
                                    conceptos_excluidos: [],
                                    burbuja1_dialogo: 'Buenas tardes Nacho, te paso lo de ciruelas.',
                                    tipo_burbuja2_determinista: 'PRECIOS_SELECCIONADOS',
                                    perfil_nodo_demo_sugerido: '',
                                    burbuja3_cierre: 'Cualquier cosa estamos atentos.'
                                })
                            }]
                        }
                    }],
                    usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 80, totalTokenCount: 380 }
                })
            };
        };

        const fakeCatalog = Array.from({ length: 120 }, (_, i) => ({
            codigo: i === 5 ? 'CIR01' : `ART${String(i).padStart(3, '0')}`,
            nombre: i === 5 ? 'Ciruela Tiernizada s/c x 1kg' : `Producto Generico ${i}`,
            kilos_unidad: 1,
            familia: 'Frutas',
            stock_disponible: 10
        }));

        await llmService.razonarAsistenciaHibridaClienteWa({
            clienteNombre: 'Nacho Test',
            contactoNombre: 'Nacho',
            mensajesRecientes: [{ id: 1, from_me: false, cuerpo: 'Hola tenes ciruelas?', fecha_mensaje: '2026-11-30' }],
            catalogoCompacto: fakeCatalog,
            agenteObjetivo: 'VENTAS_COTIZADOR',
            bunkerClienteId: 96,
            tieneCuentaCorrienteHabilitada: false,
            forzarRecalculo: true
        });
        check('maxOutputTokens = 900 aplicado y catálogo podado a <= 30 artículos',
            lastBodyPayload._maxOutputTokens === 900
            && Array.isArray(lastBodyPayload.catalogo_bunker_codigo_nombre_kg_stock)
            && lastBodyPayload.catalogo_bunker_codigo_nombre_kg_stock.length <= 30,
            `items=${lastBodyPayload.catalogo_bunker_codigo_nombre_kg_stock?.length}`
        );
        check('VENTAS_COTIZADOR omite cuenta_corriente_determinista cuando no aplica y respeta echeq_habilitado=false',
            lastBodyPayload.cuenta_corriente_determinista === undefined
            && lastBodyPayload.datos_bancarios_lamda?.echeq_habilitado === false
        );

        // =========================================================================
        // TEST C: Verdades Operativas, Matriz de Interlocutores y Limpieza Colateral
        // =========================================================================
        console.log('\n--- TEST C: VERDADES_OPERATIVAS_LAMDA, Matriz eCheq / Proveedor / Personal y Limpieza ---');
        check('System Prompt Mayorista inyecta VERDADES_OPERATIVAS_LAMDA refinadas (19 y 40, cero efectivo suelto, SECUENCIA_OPERATIVA)',
            /DEPOSITO LOGISTICO CERRADO \(19 Y 40\)/.test(lastSysPrompt)
            && /CERO EFECTIVO SUELTO EN MANO/i.test(lastSysPrompt)
            && /SECUENCIA_OPERATIVA/.test(lastSysPrompt)
            && /lamda\.ser\.martin/.test(lastSysPrompt)
        );

        // Clasificador caso real Nacho (#CB-0062): "¿por dónde paso a buscar?" + "19 y 41" + "pagar en el momento" -> LOGISTICA_ENTREGAS
        const msgNachoReal = 'Hola disculpame por dónde lo tengo que pasar a buscar te lo puedo pagar en el momento de pasar a buscarlo / Están ahí en 19 y 41 o están en otro lado';
        const clsNacho = llmService.resolverCarrilYAgenteEspecialista({
            carrilSolicitado: 'ENTRANTE',
            agenteObjetivo: 'AUTO',
            mensajesRecientes: [{ from_me: false, cuerpo: msgNachoReal }],
            categoriaContacto: 'CLIENTE_BUNKER',
            frenteActivo: 'AUTO',
            bunkerClienteId: 62
        });
        check('Clasificador enruta caso real Nacho (19 y 41 + pasar a buscar + pagar en momento) a LOGISTICA_ENTREGAS',
            clsNacho.carril === 'ENTRANTE' && clsNacho.agente === 'LOGISTICA_ENTREGAS',
            `agente=${clsNacho.agente}`
        );

        // Mock retorno SECUENCIA_OPERATIVA con burbuja2_pedagogica en LOGISTICA_ENTREGAS
        global.fetch = async (url, opts) => {
            const parsedBody = JSON.parse(opts.body);
            lastSysPrompt = parsedBody?.systemInstruction?.parts?.[0]?.text || '';
            lastBodyPayload = JSON.parse(parsedBody?.contents?.[0]?.parts?.[0]?.text || '{}');
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    candidates: [{
                        content: {
                            parts: [{
                                text: JSON.stringify({
                                    situacion_dialogo: 'RETIRO_VS_ENTREGA',
                                    titulo_intencion: 'Consulta ubicación 19 y 40 y pago en mano',
                                    explicacion_razonamiento: 'Aplica secuencia vertical 3 globos.',
                                    modo_accion_sugerido: 'LOGISTICA_ENTREGAS',
                                    codigos_articulos_seleccionados: [],
                                    codigos_articulos_pdf_sugeridos: [],
                                    sugerir_adjuntar_pdf: false,
                                    sugerir_adjuntar_pdf_cc: false,
                                    habilitar_gestion_factura: false,
                                    conceptos_excluidos: [],
                                    burbuja1_dialogo: 'Hola Nacho! Te aclaro para que no viajes al divino botón: estamos en 19 y 40 (no 41), pero ahí es solo depósito cerrado sin mostrador al público.',
                                    tipo_burbuja2_determinista: 'SECUENCIA_OPERATIVA',
                                    burbuja2_pedagogica: '• *Entrega:* nuestro fuerte es enviarlo directo adonde nos digas (te paso el link). Retiro en 19 y 40 es solo excepción coordinando día y horario puntual antes.\n• *Pago:* no recibimos efectivo suelto en mano; solo Transferencia (lamda.ser.martin) o Efectivo por Ensobrado previo.',
                                    perfil_nodo_demo_sugerido: '',
                                    burbuja3_cierre: 'Te paso el link para enviártelo a tu dirección o coordinamos horario en 19 y 40? Y preferís transferencia o sobre?'
                                })
                            }]
                        }
                    }],
                    usageMetadata: { promptTokenCount: 350, candidatesTokenCount: 110, totalTokenCount: 460 }
                })
            };
        };

        const resSecuenciaOp = await llmService.razonarAsistenciaHibridaClienteWa({
            clienteNombre: 'Nacho',
            contactoNombre: 'Nacho',
            mensajesRecientes: [{ id: 88, from_me: false, cuerpo: msgNachoReal, fecha_mensaje: '2026-12-01' }],
            bunkerClienteId: 62,
            tieneCuentaCorrienteHabilitada: false,
            forzarRecalculo: true
        });
        check('LOGISTICA_ENTREGAS recibe datos_bancarios_lamda y devuelve SECUENCIA_OPERATIVA + burbuja2_pedagogica',
            lastBodyPayload.datos_bancarios_lamda?.alias === 'lamda.ser.martin'
            && resSecuenciaOp.tipo_burbuja2_determinista === 'SECUENCIA_OPERATIVA'
            && /Entrega:/i.test(resSecuenciaOp.burbuja2_pedagogica)
            && /Pago:/i.test(resSecuenciaOp.burbuja2_pedagogica)
        );

        check('Audio y Visión usan preferirModeloRapido: true y Frontend protege SECUENCIA_OPERATIVA + botón 🪜 Explicar operatoria',
            (llmSrc.match(/preferirModeloRapido:\s*true/g) || []).length >= 3
            && /SECUENCIA_OPERATIVA/.test(mesaSrc)
            && /burbuja2_pedagogica/.test(mesaSrc)
            && /esSecuenciaOperativaSync/.test(hubSrc)
            && /btn-wa-quick-explicar-op/.test(hubSrc)
            && /explicarOperatoria3GlobosAsistenteWa/.test(hubSrc)
        );

        await llmService.razonarAsistenciaHibridaClienteWa({
            clienteNombre: 'Cliente con CC',
            contactoNombre: 'Titular',
            mensajesRecientes: [{ id: 2, from_me: false, cuerpo: 'Pasame CBU o eCheq', fecha_mensaje: '2026-11-30' }],
            agenteObjetivo: 'COBRANZA_COMPROBANTES',
            bunkerClienteId: 50,
            tieneCuentaCorrienteHabilitada: true,
            forzarRecalculo: true
        });
        check('COBRANZA_COMPROBANTES con CC activa habilita echeq_habilitado = true',
            lastBodyPayload.datos_bancarios_lamda?.echeq_habilitado === true
        );

        // Clasificador: sin ficha Búnker + categoría PROSPECTO -> VENTAS_COTIZADOR (NO Nodos)
        const clsProsp = llmService.resolverCarrilYAgenteEspecialista({
            carrilSolicitado: 'ENTRANTE',
            agenteObjetivo: 'AUTO',
            mensajesRecientes: [{ from_me: false, cuerpo: 'Hola, venden nueces por caja?' }],
            categoriaContacto: 'PROSPECTO',
            frenteActivo: 'AUTO',
            bunkerClienteId: null
        });
        check('Contacto PROSPECTO sin bunkerClienteId cae en frente Mayorista (VENTAS_COTIZADOR), no PROSPECTO_NODO',
            clsProsp.agente === 'VENTAS_COTIZADOR',
            `agente=${clsProsp.agente}`
        );

        const clsProv = llmService.resolverCarrilYAgenteEspecialista({
            carrilSolicitado: 'ENTRANTE',
            agenteObjetivo: 'AUTO',
            mensajesRecientes: [{ from_me: false, cuerpo: 'Te mando lista de bolsas' }],
            categoriaContacto: 'PROVEEDOR',
            frenteActivo: 'AUTO'
        });
        const resProv = await llmService.razonarAsistenciaHibridaClienteWa({
            clienteNombre: 'BolsaSur SA',
            contactoNombre: 'Vendedor BolsaSur',
            mensajesRecientes: [{ id: 3, from_me: false, cuerpo: 'Te paso factura', fecha_mensaje: '2026-11-30' }],
            categoriaContacto: 'PROVEEDOR',
            bunkerClienteId: null,
            forzarRecalculo: true
        });
        check('PROVEEDOR enruta a PROVEEDOR_COMPRAS y limpia burbuja 2 / catálogo / B2B',
            clsProv.agente === 'PROVEEDOR_COMPRAS'
            && resProv.frente_utilizado === 'PROVEEDOR'
            && resProv.tipo_burbuja2_determinista === 'VACIA'
            && lastBodyPayload.catalogo_bunker_codigo_nombre_kg_stock === undefined
            && /PROVEEDOR/i.test(lastSysPrompt)
        );

        const clsPers = llmService.resolverCarrilYAgenteEspecialista({
            carrilSolicitado: 'ENTRANTE',
            agenteObjetivo: 'AUTO',
            mensajesRecientes: [{ from_me: false, cuerpo: 'Nos juntamos el sábado?' }],
            categoriaContacto: 'PERSONAL',
            frenteActivo: 'AUTO'
        });
        const resPers = await llmService.razonarAsistenciaHibridaClienteWa({
            clienteNombre: 'Amigo',
            contactoNombre: 'Juan',
            mensajesRecientes: [{ id: 4, from_me: false, cuerpo: 'Asado el sábado?', fecha_mensaje: '2026-11-30' }],
            categoriaContacto: 'PERSONAL',
            bunkerClienteId: null,
            forzarRecalculo: true
        });
        check('PERSONAL enruta a LIBRE_NO_COMERCIAL sin burbuja 2/3 ni jerga comercial',
            clsPers.agente === 'LIBRE_NO_COMERCIAL'
            && resPers.frente_utilizado === 'PERSONAL'
            && resPers.tipo_burbuja2_determinista === 'VACIA'
            && resPers.burbuja3_cierre === ''
        );
    } finally {
        global.fetch = origFetch;
        if (backupKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = backupKey;
    }

    const crmHubSrc = fs.readFileSync(path.resolve(__dirname, '../src/app-etiquetas/routes/crmWhatsappHub.js'), 'utf8');
    check('Fallback sin bunker_cliente_id en crmWhatsappHub.js apunta a PROSPECTO (no PROSPECTO_NODO)',
        /effectiveCliId > 0 \? 'CLIENTE_BUNKER' : 'PROSPECTO'/.test(crmHubSrc)
    );

    const pagosCtrlSrc = fs.readFileSync(path.resolve(__dirname, '../src/logistica/controllers/pagosEfectivoController.js'), 'utf8');
    const b2bPagosSrc = fs.readFileSync(path.resolve(__dirname, '../b2b-portal/src/pages/PagosEfectivo.jsx'), 'utf8');
    const b2bEnsSrc = fs.readFileSync(path.resolve(__dirname, '../b2b-portal/src/pages/EnsobradoPublico.jsx'), 'utf8');
    check('Limpieza colateral: sin Av. 19 Nº 406 ni leyendas Entrega en Mostrador (preservando LOCAL)',
        !/Av\.?\s*19/i.test(pagosCtrlSrc)
        && !/Entrega en Mostrador|🏬 Mostrador|en el mostrador/i.test(b2bPagosSrc)
        && !/Entrega en Mostrador|🏬 Mostrador/i.test(b2bEnsSrc)
        && /setModalidadEntrega\('LOCAL'\)/.test(b2bPagosSrc)
        && /setModalidadEntrega\('LOCAL'\)/.test(b2bEnsSrc)
    );

    // =========================================================================
    // TEST D: PDF Instructivo (Exactamente 1 A4) + Links + Guard !clienteId
    // =========================================================================
    console.log('\n--- TEST D: PDF Instructivo Ensobrado (1 A4), Rutas Links y Guard !clienteId ---');
    const ccController = require('../src/logistica/controllers/cuentaCorrienteController');
    const pdfRes = await ccController.obtenerRecomendacionesEnsobradoPdfBuffer();
    const pdfBuf = Buffer.isBuffer(pdfRes) ? pdfRes : pdfRes.buffer;
    const pdfParsed = extraerTextoYContarPaginasPdf(pdfBuf);
    check('PDF Instructivo es Buffer %PDF- válido de exactamente 1 página A4',
        Buffer.isBuffer(pdfBuf) && pdfBuf.slice(0, 5).toString() === '%PDF-' && pdfParsed.pageCount === 1,
        `bytes=${pdfBuf.length}, pages=${pdfParsed.pageCount}`
    );
    check('PDF Instructivo incluye regla explícita cero efectivo suelto e intercambio contra sobre cerrado listo',
        pdfParsed.containsText('efectivo suelto en mano') && pdfParsed.containsText('sobre cerrado listo')
    );

    // Test rutas /link-punto-entrega y /link-ensobrado (reutilización vigente con DB ROLLBACK/mock)
    try {
        const appD = express();
        appD.use(express.json());
        appD.use('/api', crmRouter);

        global.fetch = async (url, opts) => {
            const u = String(url);
            if (u.includes('/api/logistica/domicilios/solicitudes?id_cliente=')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        success: true,
                        solicitudes: [{
                            id: 901,
                            estado: 'PENDIENTE',
                            token: 'TOK_DOM_REUTILIZADO',
                            url_publica: 'https://logistica.lamdaser.com/mi-domicilio/TOK_DOM_REUTILIZADO',
                            creado_en: new Date().toISOString(),
                            fecha_expiracion: new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString()
                        }]
                    })
                };
            }
            if (u.includes('/instructivo-pdf')) {
                return { ok: false, status: 503 };
            }
            throw new Error(`Fetch inesperado en Test D: ${u}`);
        };
        pool.query = async (sql, params) => {
            const q = String(sql || '');
            if (q.includes('FROM public.bunker_clientes')) {
                return {
                    rows: [{
                        id: 96,
                        codigo_bunker_cliente: 'CB-0096',
                        lomas_soft_id: '96',
                        cliente_nombre: 'Nacho Test',
                        razon_social: 'Nacho Test SRL',
                        whatsapp_facturas: '5492214001714'
                    }]
                };
            }
            if (q.includes('FROM public.factura_pagos_efectivo')) {
                return {
                    rows: [{
                        id: 55,
                        codigo_sobre: 'SOB-REUTILIZADO-01',
                        token_publico: 'TOK_ENS_REUT_777',
                        cliente_id: 'CB-0096',
                        fecha_creacion: new Date().toISOString()
                    }]
                };
            }
            return origPoolQuery(sql, params);
        };

        const srvD = await new Promise(resolve => {
            const s = appD.listen(0, '127.0.0.1', () => resolve(s));
        });
        const portD = srvD.address().port;
        try {
            const rDom = await origFetch(`http://127.0.0.1:${portD}/api/crm/whatsapp/clientes/96/link-punto-entrega`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}'
            });
            const jDom = await rDom.json();
            check('POST /link-punto-entrega reutiliza solicitud PENDIENTE vigente (<7 días)',
                rDom.status === 200 && jDom.success && jDom.reutilizada === true && jDom.url_publica.includes('TOK_DOM_REUTILIZADO')
            );

            const rEns = await origFetch(`http://127.0.0.1:${portD}/api/crm/whatsapp/clientes/96/link-ensobrado`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}'
            });
            const jEns = await rEns.json();
            check('POST /link-ensobrado reutiliza sobre PENDIENTE_ENSOBRADO vigente y arma URL Portal B2B',
                rEns.status === 200 && jEns.success && jEns.reutilizada === true && jEns.url_ensobrado.includes('#ensobrado/TOK_ENS_REUT_777')
            );

            const rPdf = await origFetch(`http://127.0.0.1:${portD}/api/crm/whatsapp/instructivo-ensobrado-pdf`);
            const abPdf = Buffer.from(await rPdf.arrayBuffer());
            check('GET /crm/whatsapp/instructivo-ensobrado-pdf devuelve application/pdf %PDF- válido',
                rPdf.status === 200 && /application\/pdf/i.test(rPdf.headers.get('content-type') || '') && abPdf.slice(0, 5).toString() === '%PDF-'
            );
        } finally {
            await new Promise(resolve => srvD.close(resolve));
        }
    } finally {
        global.fetch = origFetch;
        pool.query = origPoolQuery;
    }

    // Test VM rápido de helpers UI + guard !st.clienteId + formatearDatosBancariosLamdaWa
    const elementosMock = {
        'wa-asist-com-status': { style: {}, textContent: '', innerHTML: '' },
        'wa-asist-com-burbuja2': { value: '', rows: 2, style: {} },
        'wa-asist-com-chk-burbuja2': { checked: false },
        'wa-asist-com-burbuja2-wrap': { style: {} }
    };
    const sandbox = {
        window: {},
        document: {
            getElementById: (id) => elementosMock[id] || null,
            addEventListener: () => {}
        },
        console,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        fetch: async () => { throw new Error('fetch no debería llamarse sin clienteId'); },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        navigator: {}
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(mesaSrc, sandbox);
    const bancoSinCc = sandbox.window.formatearDatosBancariosLamdaWa(false);
    const bancoConCc = sandbox.window.formatearDatosBancariosLamdaWa(true);
    check('formatearDatosBancariosLamdaWa incluye Galicia/Alias/CBU/CTA y condiciona eCheq a tieneCC',
        /lamda\.ser\.martin/.test(bancoSinCc)
        && /0070373230004007844141/.test(bancoSinCc)
        && /4007844-1 373-4/.test(bancoSinCc)
        && !/eCheq/i.test(bancoSinCc)
        && /eCheq/i.test(bancoConCc)
    );

    // Transacción DB ROLLBACK comprobando integridad en etiquetas_pruebas
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const cliTestRes = await client.query('SELECT id, codigo_bunker_cliente FROM public.bunker_clientes LIMIT 1');
        check('Conexión transaccional read-only/ROLLBACK a etiquetas_pruebas OK', cliTestRes.rows.length >= 1);
        await client.query('ROLLBACK');
    } finally {
        client.release();
    }

    console.log(`\n🎉 VERIFICACIÓN COMPLETA: ${okCount} aserciones aprobadas (0 errores, 0 envíos reales).`);
    process.exit(0);
}

runTests().catch(err => {
    console.error('💥 Verificación abortada:', err);
    process.exit(1);
});
