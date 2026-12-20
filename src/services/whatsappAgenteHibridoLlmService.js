/**
 * Motor Híbrido Multi-Agente por 2 Carriles (IA Generativa Gemini 2.5 Flash + Clavijas Deterministas LAMDA)
 * Sistema LAMDA — Consola Comercial & CRM WhatsApp (Fase 3)
 *
 * Arquitectura de 2 Carriles y 8 Especialistas con Prompts Cortos y Enfocados:
 * 📥 CARRIL ENTRANTE (Reactivo):
 *   1. VENTAS_COTIZADOR      — Cotizaciones, exclusiones, fracciones vs. bultos, PDF / Portal B2B
 *   2. COBRANZA_COMPROBANTES — Saldo exacto, acuse de transferencias/comprobantes, CBU Galicia
 *   3. LOGISTICA_ENTREGAS    — Estado real del último presupuesto y hoja de ruta (chofer, fecha, estado)
 *   4. RECLAMO_DEVOLUCION    — Contención sobria y empática sin inventar montos + acceso a Factura / NC
 *
 * 📤 CARRIL SALIENTE (Proactivo):
 *   1. CUENTA_CORRIENTE      — Tono adaptado al tramo real (EN_TERMINO / GRACIA_NATURAL / COMODIN / SALVAVIDAS_FINANCIADO)
 *   2. REACTIVACION_PORTAL   — Anclado en habituales reales, días sin compra e Invitación vs. Link Portal B2B
 *   3. POST_ENTREGA          — Chequeo breve apoyado en la mercadería entregada real (sin repetir saludo si ya hablamos hoy)
 *   4. SALUDO_PUNTUAL        — 1 sola burbuja corta conectada al último contexto real del hilo
 *
 * 👁️ MULTIMODAL:
 *   - transcribirAudioOggConGemini()  -> Imputa consumo al módulo AUDIOS en ia_credito_ledger.json
 *   - leerComprobanteImagenConGemini() -> Extrae banco, fecha, importe, operación, CUIT/titular de comprobantes
 */

const fs = require('fs');
const path = require('path');
const { google } = require('googleapis');
const iaMonitor = require('./iaCreditoMonitorService');
const nodosCaptacionCrm = require('./nodosCaptacionCrmService');

let _vertexAuthClient = null;
let _ultimoUsageGemini = null;
const _cacheRazonamientoHibrido = new Map();

const CARRILES_AGENTES_WA = {
    ENTRANTE: [
        'PROSPECTO_WEB_CALIFICACION',
        'VENTAS_COTIZADOR',
        'COBRANZA_COMPROBANTES',
        'LOGISTICA_ENTREGAS',
        'RECLAMO_DEVOLUCION',
        'NODOS_RESPUESTA',
        'PROVEEDOR_COMPRAS',
        'LIBRE_NO_COMERCIAL'
    ],
    SALIENTE: [
        'CUENTA_CORRIENTE',
        'REACTIVACION_PORTAL',
        'POST_ENTREGA',
        'SALUDO_PUNTUAL',
        'NODOS_SEGUIMIENTO'
    ]
};

const AGENTES_NODOS_SET = new Set(['NODOS_RESPUESTA', 'NODOS_SEGUIMIENTO']);
const AGENTES_EXTERNOS_LIBRES_SET = new Set(['PROVEEDOR_COMPRAS', 'LIBRE_NO_COMERCIAL']);

function esAgenteEspecialistaNodos(agente) {
    return AGENTES_NODOS_SET.has(String(agente || '').trim().toUpperCase());
}

function esAgenteExternoNoB2B(agente) {
    return AGENTES_EXTERNOS_LIBRES_SET.has(String(agente || '').trim().toUpperCase());
}

const DATOS_BANCARIOS_LAMDA = {
    banco: 'Banco Galicia',
    cuenta: '4007844-1 373-4',
    cbu: '0070373230004007844141',
    alias: 'lamda.ser.martin',
    deposito_cajero_24hs: 'Banco Galicia · CTA CTE 4007844-1 373-4 (deposito por cajero automatico / terminal)',
    echeq_regla: 'Disponible SOLO si el cliente tiene Cuenta Corriente habilitada (echeq_habilitado === true)'
};

const VERDADES_OPERATIVAS_LAMDA = [
    'VERDADES OPERATIVAS DURAS DE LAMDA (CUMPLIMIENTO OBLIGATORIO — TONO CALIDO, FIRME Y CERO SERMONEO):',
    '1) DEPOSITO LOGISTICO CERRADO (19 Y 40) — 2 CARRILES DE UBICACION:',
    '   * Consulta fria/general ("donde estan para pasar a ver o comprar?", "tienen local?"): PROHIBIDO dar direccion comercial o invitar a ir a ver/comprar (no hay local al publico ni mostrador ni ventana horaria fija).',
    '   * Si consulta por retiro de su pedido o menciona la esquina ("por donde paso a buscarlo?", "estan en 19 y 41?"): aclarar con calidez que en 19 y 40 (no 41) funciona unicamente nuestro deposito logistico cerrado (no es local al publico ni tiene mostrador con horario fijo de atencion, para evitarle un viaje en vano).',
    '2) ENTREGA VS. RETIRO (ORDEN PRIMERO): Siempre primero se confirma y prepara la orden. La via principal y fuerte de LAMDA es la entrega directa en el punto que indique el cliente (le mandamos link de Punto de Entrega). Retirar por puerta de deposito en 19 y 40 es solo excepcion sobre orden ya cerrada y preparada, coordinando previamente dia y horario puntual.',
    '3) POLITICA ESTRICTA DE PAGO = CERO EFECTIVO SUELTO EN MANO (CONCISO EN VINETAS):',
    '   * Regla definitiva e innegociable: NO recibimos efectivo suelto en mano bajo ninguna modalidad (ni en reparto ni si retira en puerta).',
    '   * En explicaciones/vinetas cortas prioriza redaccion concisa: Transferencia (Alias lamda.ser.martin) o Efectivo mediante Ensobrado anunciado previamente por link (intercambio directo de pedido contra sobre cerrado listo sin conteo en puerta; recibo tras validacion; respetar el instructivo sostiene habilitado el beneficio).',
    '   * Menciona Deposito por cajero 24 hs (Banco Galicia CTA 4007844-1 373-4) o eCheq (UNICAMENTE si datos_bancarios_lamda.echeq_habilitado === true; si es false PROHIBIDO ofrecer eCheq) solo cuando aplique al perfil del cliente o lo consulte, sin recargar mensajes escaneables.',
    '4) SECUENCIA VERTICAL PEDAGOGICA (tipo_burbuja2_determinista = "SECUENCIA_OPERATIVA"): Ante dudas de retiro ("por donde paso", "19 y...", "horario", "te pago en el momento/al retirar") o pedido del operador, dividi la explicacion en 3 globos cortos seguidos y verticales (NUNCA un bloque largo en Burbuja 1):',
    '   * burbuja1_dialogo (2-3 lineas): calidez + aclaracion de que en 19 y 40 funciona solo deposito logistico cerrado (no local al publico ni mostrador fijo) para que no viaje en vano.',
    '   * burbuja2_pedagogica (2 vinetas cortas y escaneables): "• *Entrega:*" entrega directa donde indique (por link) vs. retiro en 19 y 40 solo coordinando dia/horario antes; "• *Pago:*" cero efectivo suelto en mano bajo ninguna modalidad, unicamente Transferencia (lamda.ser.martin) o Efectivo con Ensobrado anunciado previamente por link. Sin precios ni URLs inventadas.',
    '   * burbuja3_cierre (1-2 lineas): pregunta cortita de opciones cerradas para destrabar ya mismo (ej: si prefiere link para envio a su direccion o coordinar horario puntual en 19 y 40, y si prefiere transferencia o sobre).'
].join('\n');

function obtenerContextoHorarioArgentina() {
    const ahora = new Date();
    let horaAr = ahora.getHours();
    let fechaHoraTxt = ahora.toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
    try {
        const parts = new Intl.DateTimeFormat('es-AR', {
            timeZone: 'America/Argentina/Buenos_Aires',
            hour: 'numeric',
            hour12: false
        }).formatToParts(ahora);
        const hPart = parts.find(p => p.type === 'hour');
        if (hPart) horaAr = parseInt(hPart.value, 10);
    } catch (_) {}
    const franja = horaAr < 13 ? 'MAÑANA' : (horaAr < 20 ? 'TARDE' : 'NOCHE');
    const saludoObligatorio = horaAr < 13 ? 'buen día' : (horaAr < 20 ? 'buenas tardes' : 'buenas noches');
    return { horaAr, franja, saludoObligatorio, fechaHoraTxt };
}

/**
 * Capa Determinista de Clavijas de Texto:
 * - Elimina signos de apertura "¿" y "¡"
 * - Reemplaza "interés" / "intereses" por "financiación"
 * - Sincroniza "buen día" / "buenas tardes" / "buenas noches" con la hora real de Argentina
 */
function aplicarClavijasTextoDeterministaWa(texto) {
    if (!texto) return '';
    const { horaAr } = obtenerContextoHorarioArgentina();
    let out = String(texto)
        .replace(/[¿¡]/g, '')
        .replace(/\bintereses\b/gi, 'financiación')
        .replace(/\binter[eé]s\b/gi, 'financiación');

    if (horaAr < 13) {
        out = out
            .replace(/\bBuenas\s+tardes\b/g, 'Buen día')
            .replace(/\bbuenas\s+tardes\b/g, 'buen día')
            .replace(/\bBuenas\s+noches\b/g, 'Buen día')
            .replace(/\bbuenas\s+noches\b/g, 'buen día');
    } else if (horaAr >= 13 && horaAr < 20) {
        out = out
            .replace(/\bBuen\s+d[ií]a\b/g, 'Buenas tardes')
            .replace(/\bbuen\s+d[ií]a\b/g, 'buenas tardes')
            .replace(/\bBuenos\s+d[ií]as\b/g, 'Buenas tardes')
            .replace(/\bbuenos\s+d[ií]as\b/g, 'buenas tardes');
    }
    return out.trim();
}

/**
 * Busca GEMINI_API_KEY (principal y backup) en caliente desde .env / src/facturacion/.env
 */
function leerApiKeyGeminiEnCaliente() {
    const credCentral = iaMonitor.leerCredencialesGeminiEnCaliente();
    const candidatosEnv = [
        path.resolve(__dirname, '../../.env'),
        path.resolve(__dirname, '../facturacion/.env')
    ];
    for (const envPath of candidatosEnv) {
        try {
            if (!fs.existsSync(envPath)) continue;
            const contenido = fs.readFileSync(envPath, 'utf8');
            const matchBackup = contenido.match(/^\s*GEMINI_API_KEY_BACKUP\s*=\s*([^\r\n#]+)/m);
            if (matchBackup && matchBackup[1]) {
                process.env.GEMINI_API_KEY_BACKUP = matchBackup[1].trim().replace(/^["']|["']$/g, '');
            }
            if (!credCentral.disponible) {
                const match = contenido.match(/^\s*GEMINI_API_KEY\s*=\s*([^\r\n#]+)/m);
                if (match && match[1]) {
                    const val = match[1].trim().replace(/^["']|["']$/g, '');
                    if (val.length > 15 && !val.includes('YOUR_GEMINI_API_KEY')) {
                        process.env.GEMINI_API_KEY = val;
                        return val;
                    }
                }
            }
        } catch (_) {}
    }
    if (credCentral.disponible) return credCentral.apiKey;
    const enMemoria = String(process.env.GEMINI_API_KEY || process.env.GOOGLE_GEMINI_API_KEY || '').trim();
    if (enMemoria && enMemoria.length > 15 && !enMemoria.includes('YOUR_GEMINI_API_KEY')) {
        return enMemoria;
    }
    return '';
}

function obtenerModoCredencialGemini() {
    const apiKey = leerApiKeyGeminiEnCaliente();
    const apiKeyBackup = String(process.env.GEMINI_API_KEY_BACKUP || '').trim();
    if (apiKey && apiKey.length > 15) {
        const apiKeys = [apiKey];
        if (apiKeyBackup && apiKeyBackup.length > 15 && apiKeyBackup !== apiKey) {
            apiKeys.push(apiKeyBackup);
        }
        return { disponible: true, modo: 'API_KEY', apiKey, apiKeys };
    }
    const saFile = String(process.env.GOOGLE_SA_KEY_FILE || '').trim();
    const vertexHabilitado = String(process.env.VERTEX_AI_ENABLED || '').trim().toLowerCase() === 'true';
    if (saFile && fs.existsSync(saFile) && vertexHabilitado) {
        return { disponible: true, modo: 'VERTEX_SA', saFile };
    }
    return { disponible: false, modo: 'SIN_CREDENCIAL' };
}

/**
 * Configura pensamiento mínimo según la familia Gemini Flash para evitar bloqueos de 10-22s:
 * - Legacy (1.x, 2.0) y variantes -tts/-image: sin thinkingConfig.
 * - Gemini 2.5: thinkingBudget: 0.
 * - Gemini 3.7 / 3.8 / flash-latest (rechazan 'minimal' y se cuelgan con thinkingBudget=0): thinkingLevel: 'low'.
 * - Gemini 3.5 / flash-lite / 3-flash-preview / 3.1 / 3.6: thinkingLevel: 'minimal'.
 */
function aplicarThinkingBudgetCeroSiFlash(generationConfig, modelName) {
    const m = String(modelName || '').trim().toLowerCase();
    const esLegacyOEspecial = /(?:^|-)gemini-(?:1\.|2\.0)/.test(m) || /(?:-tts|-image)\b/.test(m);
    if (!m || esLegacyOEspecial || !/flash/.test(m)) {
        return generationConfig;
    }
    if (/gemini-2\.5/.test(m)) {
        generationConfig.thinkingConfig = { thinkingBudget: 0 };
    } else if (/gemini-(?:3\.7|3\.8)-flash|gemini-flash-latest/.test(m)) {
        generationConfig.thinkingConfig = { thinkingLevel: 'low' };
    } else {
        generationConfig.thinkingConfig = { thinkingLevel: 'minimal' };
    }
    return generationConfig;
}

const CODIGOS_HTTP_ROTACION_API_KEY = new Set([401, 402, 403, 429]);
const CODIGOS_HTTP_FALLBACK_MODELO = new Set([400, 404, 500, 502, 503, 504]);

/**
 * Invocador unificado de Gemini Flash con modelo rápido/fallback distinto,
 * thinkingConfig adaptado por familia y timeouts amplios (20s primario + 15s fallback).
 */
async function invocarGemini25Flash({
    systemInstruction,
    parts,
    responseSchema = null,
    temperature = 0.15,
    timeoutMs = 36000,
    primaryTimeoutMs = 20000,
    fallbackTimeoutMs = 15000,
    preferirModeloRapido = false,
    maxOutputTokens = null,
    moduloLedger = 'COMERCIAL_CRM',
    detalleLedger = 'Asistente Comercial'
}) {
    const cred = obtenerModoCredencialGemini();
    if (!cred.disponible) {
        throw new Error('GEMINI_NO_CONFIGURADO: Falta configurar GEMINI_API_KEY en .env (o habilitar Vertex AI).');
    }

    const credCentral = iaMonitor.leerCredencialesGeminiEnCaliente();
    const modeloPrimario = iaMonitor.normalizarModeloGeminiValido(credCentral.model || iaMonitor.MODELO_GEMINI_OFICIAL);
    const modelosBase = preferirModeloRapido
        ? ['gemini-3.5-flash', 'gemini-flash-lite-latest', modeloPrimario, ...iaMonitor.MODELOS_GEMINI_FALLBACK]
        : [modeloPrimario, ...iaMonitor.MODELOS_GEMINI_FALLBACK];
    const modelosCandidatos = Array.from(new Set(modelosBase.filter(Boolean)));
    const keysCandidatas = cred.modo === 'API_KEY' ? (cred.apiKeys || [cred.apiKey]) : ['VERTEX'];

    const totalBudgetMs = Math.max(8000, Math.min(Number(timeoutMs) || 36000, 45000));
    const startedAt = Date.now();
    const deadlineAt = startedAt + totalBudgetMs;
    let ultimoError = null;

    for (let keyIdx = 0; keyIdx < keysCandidatas.length; keyIdx++) {
        const activeKey = keysCandidatas[keyIdx];
        const keyTag = cred.modo === 'API_KEY' ? `key#${keyIdx + 1}` : 'vertex';
        let rotarSiguienteKey = false;

        for (let modelIdx = 0; modelIdx < modelosCandidatos.length; modelIdx++) {
            const modelName = modelosCandidatos[modelIdx];
            const restanteMs = deadlineAt - Date.now();
            if (restanteMs < 2500) {
                console.warn(`⏱️ [GEMINI-LLM] Presupuesto total agotado (${Date.now() - startedAt}ms/${totalBudgetMs}ms) antes de probar ${modelName} (${keyTag}, ${detalleLedger}).`);
                break;
            }

            const limiteModelo = modelIdx === 0
                ? Math.max(8000, Number(primaryTimeoutMs) || 20000)
                : Math.max(6000, Number(fallbackTimeoutMs) || 15000);
            const perAttemptTimeout = Math.min(restanteMs, limiteModelo);

            const generationConfig = { temperature };
            if (Number.isFinite(Number(maxOutputTokens)) && Number(maxOutputTokens) > 0) {
                generationConfig.maxOutputTokens = Math.round(Number(maxOutputTokens));
            }
            if (responseSchema) {
                generationConfig.responseMimeType = 'application/json';
                generationConfig.responseSchema = responseSchema;
            }
            aplicarThinkingBudgetCeroSiFlash(generationConfig, modelName);

            const construirUrlYHeaders = async () => {
                const headers = { 'Content-Type': 'application/json' };
                let url = '';
                if (cred.modo === 'API_KEY') {
                    url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(activeKey)}`;
                } else {
                    if (!_vertexAuthClient) {
                        const auth = new google.auth.GoogleAuth({
                            keyFile: cred.saFile,
                            scopes: ['https://www.googleapis.com/auth/cloud-platform']
                        });
                        _vertexAuthClient = await auth.getClient();
                    }
                    const tokenRes = await _vertexAuthClient.getAccessToken();
                    const saJson = JSON.parse(fs.readFileSync(cred.saFile, 'utf8'));
                    const projectId = saJson.project_id;
                    const location = process.env.VERTEX_AI_LOCATION || 'us-central1';
                    url = `https://${location}-aiplatform.googleapis.com/v1/projects/${projectId}/locations/${location}/publishers/google/models/${modelName}:generateContent`;
                    headers.Authorization = `Bearer ${tokenRes.token}`;
                }
                return { url, headers };
            };

            const { url, headers } = await construirUrlYHeaders();
            const ejecutarLlamadaConConfig = async (cfg, timeoutLocalMs) => {
                const bodyPayload = {
                    contents: [{ role: 'user', parts }],
                    generationConfig: cfg
                };
                if (systemInstruction) {
                    bodyPayload.systemInstruction = { parts: [{ text: systemInstruction }] };
                }
                const controller = new AbortController();
                const tAttempt0 = Date.now();
                const timer = setTimeout(() => controller.abort(), timeoutLocalMs);
                try {
                    const res = await fetch(url, {
                        method: 'POST',
                        headers,
                        body: JSON.stringify(bodyPayload),
                        signal: controller.signal
                    });
                    return { res, elapsedMs: Date.now() - tAttempt0 };
                } finally {
                    clearTimeout(timer);
                }
            };

            try {
                let { res, elapsedMs } = await ejecutarLlamadaConConfig(generationConfig, perAttemptTimeout);

                // Fallback limpio si el modelo rechaza thinkingConfig con HTTP 400: reintentar 1 vez sin thinkingConfig
                if (!res.ok && res.status === 400 && generationConfig.thinkingConfig) {
                    const errTxt400 = await res.text().catch(() => '');
                    if (/thinking|INVALID_ARGUMENT/i.test(errTxt400)) {
                        const restanteSinThinking = Math.min(deadlineAt - Date.now(), Math.max(4000, perAttemptTimeout - elapsedMs));
                        if (restanteSinThinking >= 3500) {
                            console.warn(`⚠️ [GEMINI-LLM] ${modelName} rechazó thinkingConfig (HTTP 400); reintentando sin thinkingConfig...`);
                            const cfgSinThinking = { ...generationConfig };
                            delete cfgSinThinking.thinkingConfig;
                            const retryResp = await ejecutarLlamadaConConfig(cfgSinThinking, restanteSinThinking);
                            res = retryResp.res;
                            elapsedMs += retryResp.elapsedMs;
                        }
                    } else {
                        ultimoError = new Error(`Gemini (${modelName}) HTTP 400: ${errTxt400.slice(0, 240)}`);
                        console.warn(`⚠️ [GEMINI-LLM] HTTP 400 en ${modelName} (${keyTag}, ${elapsedMs}ms, ${detalleLedger}): ${errTxt400.slice(0, 160).replace(/\s+/g, ' ')}`);
                        continue;
                    }
                }

                if (!res.ok) {
                    const errTxt = await res.text().catch(() => '');
                    ultimoError = new Error(`Gemini (${modelName}) HTTP ${res.status}: ${errTxt.slice(0, 240)}`);
                    console.warn(`⚠️ [GEMINI-LLM] HTTP ${res.status} en ${modelName} (${keyTag}, ${elapsedMs}ms, ${detalleLedger}): ${errTxt.slice(0, 160).replace(/\s+/g, ' ')}`);
                    iaMonitor.registrarEventoIaSistema({
                        modulo: moduloLedger,
                        detalle: `${detalleLedger} (HTTP ${res.status})`,
                        modelo: modelName,
                        errorMsg: ultimoError.message
                    });
                    if (CODIGOS_HTTP_ROTACION_API_KEY.has(res.status)) {
                        rotarSiguienteKey = true;
                        break;
                    }
                    if (CODIGOS_HTTP_FALLBACK_MODELO.has(res.status)) continue;
                    break;
                }
                const data = await res.json();
                const metricas = iaMonitor.calcularMetricasTokens(data, modelName);
                const thoughtsTokens = Number(data?.usageMetadata?.thoughtsTokenCount || 0);
                _ultimoUsageGemini = {
                    modelName,
                    promptTokens: metricas.promptTokens,
                    completionTokens: metricas.outputTokens,
                    thoughtsTokens,
                    totalTokens: metricas.totalTokens,
                    costoUsd: metricas.costoUsd,
                    latencyMs: elapsedMs,
                    modulo: moduloLedger,
                    timestamp: Date.now()
                };
                iaMonitor.registrarEventoIaSistema({
                    modulo: moduloLedger,
                    detalle: detalleLedger,
                    rawResponseData: data,
                    modelo: modelName
                });
                const partsResp = data?.candidates?.[0]?.content?.parts || [];
                const partTexto = partsResp.find(p => typeof p.text === 'string' && !p.thought) || partsResp[0];
                return String(partTexto?.text || '').trim();
            } catch (err) {
                const fueTimeout = err?.name === 'AbortError' || /aborted/i.test(String(err?.message || ''));
                const motivo = fueTimeout
                    ? `Timeout tras límite intento ${perAttemptTimeout}ms`
                    : (err?.message || 'Error de conexión');
                ultimoError = new Error(`Gemini (${modelName}) ${motivo}`);
                console.warn(`⚠️ [GEMINI-LLM] Fallo en ${modelName} (${keyTag}, ${detalleLedger}): ${motivo}`);
                // Ante timeout o error de red nunca rotar a GEMINI_API_KEY_BACKUP; probar modelo fallback si queda margen en deadlineAt.
            }
        }

        if (!rotarSiguienteKey) break;
    }
    throw ultimoError || new Error('Error invocando Gemini.');
}

/**
 * 🎙️ AGENTE OÍDO MULTIMODAL (Imputado al rubro AUDIOS en ia_credito_ledger.json)
 */
async function transcribirAudioOggConGemini(audioBuffer, mimeType = 'audio/ogg', detalleOrigen = 'Transcripción Audio WA') {
    if (!audioBuffer || audioBuffer.length < 32) {
        throw new Error('Buffer de audio vacío.');
    }
    const rawMime = String(mimeType || 'audio/ogg').split(';')[0].trim().toLowerCase() || 'audio/ogg';
    const candidatosMime = (rawMime === 'application/octet-stream' || !rawMime)
        ? ['audio/webm', 'audio/ogg', 'video/webm']
        : Array.from(new Set([rawMime, 'audio/ogg', 'audio/webm', 'video/webm']));

    const audioBase64 = Buffer.from(audioBuffer).toString('base64');
    const systemPrompt = [
        'Sos el transcriptor experto en español argentino (rioplatense) de LAMDA, distribuidora mayorista de frutos secos, frutas disecadas, frutas glaseadas/escurridas (abrillantadas), cereales, semillas, legumbres, mixes, granolas y barritas.',
        'Escuchá el audio y devolvé ÚNICAMENTE la transcripción exacta en texto plano de lo que dice la persona, sin agregar comentarios ni introducciones.',
        'Prestá especial atención a términos del rubro e instrucciones operativas: higos turcos, higos negros, damasco turco, castañas de cajú, castañas tostadas sin sal, castañas tostadas y saladas, avellanas, almendras Non Pareil / Guara, nueces mariposa / Chandler, fruta abrillantada/escurrida, pasas de uva Flame / Sultanina / Jumbo, arándanos, dátiles, ciruelas Presidente, azúcar mascabo, mixes, granolas, barritas, fracciones chicas, por 1kg/2kg/5kg/10kg, PDF adjunto, lista de precios, transferencia, comprobante, cuenta corriente.'
    ].join(' ');

    const audioStartedAt = Date.now();
    const audioDeadlineMs = 26000;
    let ultimoErr = null;
    for (const mimeIntento of candidatosMime) {
        const restanteAudioMs = audioDeadlineMs - (Date.now() - audioStartedAt);
        if (restanteAudioMs < 4000) break;
        try {
            const texto = await invocarGemini25Flash({
                systemInstruction: systemPrompt,
                parts: [
                    { inlineData: { mimeType: mimeIntento, data: audioBase64 } },
                    { text: 'Transcribí exactamente este mensaje de voz en español argentino.' }
                ],
                temperature: 0.05,
                timeoutMs: Math.min(25000, restanteAudioMs),
                primaryTimeoutMs: 18000,
                fallbackTimeoutMs: 10000,
                preferirModeloRapido: true,
                moduloLedger: 'AUDIOS',
                detalleLedger: detalleOrigen
            });
            const limpio = String(texto || '').replace(/^["'«»]+|["'«»]+$/g, '').trim();
            if (limpio) return limpio;
        } catch (err) {
            ultimoErr = err;
            const msgErr = String(err?.message || '');
            // Solo probar otro MIME ante rechazo de formato/payload (ej. HTTP 400), no multiplicar timeouts o errores de auth/cuota
            if (/Timeout|aborted|HTTP\s*(401|402|403|429)/i.test(msgErr)) break;
        }
    }
    if (ultimoErr) throw ultimoErr;
    return '';
}

/**
 * 👁️ AGENTE VISIÓN MULTIMODAL:
 * Analiza una imagen enviada en el chat (comprobante de transferencia, depósito, cheque o foto de mercadería)
 * y extrae datos estructurados para conciliar sin abrir el celular.
 */
async function leerComprobanteImagenConGemini({ imageBuffer, mimeType = 'image/jpeg', contextoCliente = '' } = {}) {
    if (!imageBuffer || imageBuffer.length < 32) {
        throw new Error('Imagen vacía o inválida para analizar.');
    }
    const cleanMime = String(mimeType || 'image/jpeg').split(';')[0].trim().toLowerCase();
    const mimeFinal = /^image\/(jpeg|jpg|png|webp|gif)$/i.test(cleanMime)
        ? (cleanMime === 'image/jpg' ? 'image/jpeg' : cleanMime)
        : 'image/jpeg';
    const imageBase64 = Buffer.from(imageBuffer).toString('base64');

    const systemInstruction = [
        'Sos el analista visual administrativo de LAMDA (distribuidora mayorista en Argentina).',
        'Inspeccioná la imagen adjunta (habitualmente un comprobante bancario, Mercado Pago, transferencia, depósito, cheque o foto de mercadería) y extraé con precisión absoluta los campos visibles.',
        'Reglas estrictas:',
        '1. JAMÁS inventes dígitos, fechas ni importes que no sean legibles en la imagen. Si un campo no aparece, devolvé "" (o 0 en importe).',
        '2. En "importe" devolvé el número decimal exacto en formato numérico (ej: 254904.92 para "$ 254.904,92").',
        '3. En "resumen_corto" redactá 1 línea clara en español argentino sin signos "¿" ni "¡" (ej: "Transferencia Banco Galicia por $254.904,92 del 19/11 (Op. 849201) - Titular: Sopresatta SRL").'
    ].join('\n');

    const responseSchema = {
        type: 'OBJECT',
        properties: {
            es_comprobante_pago: { type: 'BOOLEAN' },
            tipo_documento: {
                type: 'STRING',
                description: 'TRANSFERENCIA, DEPOSITO, CHEQUE, MERCADO_PAGO, FACTURA, FOTO_MERCADERIA, OTRO'
            },
            banco: { type: 'STRING', description: 'Banco o billetera origen/emisora (ej: Banco Galicia, Mercado Pago, Banco Provincia)' },
            fecha: { type: 'STRING', description: 'Fecha visible del comprobante (ej: 19/11/2026 o 19/11/2026 14:32)' },
            importe: { type: 'NUMBER', description: 'Importe numérico exacto (0 si no aplica)' },
            moneda: { type: 'STRING', description: 'ARS o USD' },
            nro_operacion: { type: 'STRING', description: 'Número de operación, COELSA ID o referencia visible' },
            cuit_titular: { type: 'STRING', description: 'CUIT/CUIL visible del pagador o titular' },
            titular_origen: { type: 'STRING', description: 'Nombre o razón social de quien envía el pago' },
            destinatario: { type: 'STRING', description: 'Cuenta o titular destinatario visible' },
            observaciones: { type: 'STRING', description: 'Detalle adicional breve si hay foto de mercadería, reclamo o leyenda relevante' },
            resumen_corto: { type: 'STRING', description: 'Resumen conciso en 1 sola línea para mostrar en el chat y en el Copiloto' }
        },
        required: [
            'es_comprobante_pago',
            'tipo_documento',
            'banco',
            'fecha',
            'importe',
            'moneda',
            'nro_operacion',
            'cuit_titular',
            'titular_origen',
            'destinatario',
            'observaciones',
            'resumen_corto'
        ]
    };

    const rawText = await invocarGemini25Flash({
        systemInstruction,
        parts: [
            { inlineData: { mimeType: mimeFinal, data: imageBase64 } },
            { text: `Analizá esta imagen del chat${contextoCliente ? ` (cliente: ${contextoCliente})` : ''} y devolvé el JSON estructurado.` }
        ],
        responseSchema,
        temperature: 0.05,
        timeoutMs: 25000,
        primaryTimeoutMs: 16000,
        fallbackTimeoutMs: 10000,
        preferirModeloRapido: true,
        moduloLedger: 'COMERCIAL_CRM',
        detalleLedger: 'Visión Comprobante / Imagen'
    });

    const parsed = JSON.parse(rawText);
    return {
        es_comprobante_pago: Boolean(parsed.es_comprobante_pago),
        tipo_documento: String(parsed.tipo_documento || 'OTRO').trim().toUpperCase(),
        banco: String(parsed.banco || '').trim(),
        fecha: String(parsed.fecha || '').trim(),
        importe: Number(parsed.importe || 0),
        moneda: String(parsed.moneda || 'ARS').trim().toUpperCase(),
        nro_operacion: String(parsed.nro_operacion || '').trim(),
        cuit_titular: String(parsed.cuit_titular || '').trim(),
        titular_origen: String(parsed.titular_origen || '').trim(),
        destinatario: String(parsed.destinatario || '').trim(),
        observaciones: aplicarClavijasTextoDeterministaWa(parsed.observaciones || ''),
        resumen_corto: aplicarClavijasTextoDeterministaWa(parsed.resumen_corto || 'Imagen analizada'),
        _usage: _ultimoUsageGemini || null
    };
}

/**
 * Clasificador liviano de Carril y Agente Especialista cuando agenteObjetivo === 'AUTO'
 * Incorpora detección de Captación de Nodos + convivencia limpia con señales mayoristas entrantes.
 */
function resolverCarrilYAgenteEspecialista({
    carrilSolicitado = '',
    agenteObjetivo = 'AUTO',
    mensajesRecientes = [],
    estadoCuentaDeterminista = {},
    contextoLogistico = {},
    diasSinCompra = null,
    comprobanteLeido = null,
    rolOperativo = null,
    contextoNodos = null,
    categoriaContacto = '',
    frenteActivo = 'AUTO',
    nodoCaptacionJson = null,
    bunkerClienteId = null,
    clienteNombre = '',
    contactoNombre = '',
    contextoWebProspecto = null
}) {
    const arrMsgs = Array.isArray(mensajesRecientes) ? mensajesRecientes : [];
    const ultMsg = arrMsgs.length > 0 ? arrMsgs[arrMsgs.length - 1] : null;
    const ultEntrantes = arrMsgs.filter(m => !m.from_me).slice(-3);
    const txtEntranteNorm = ultEntrantes
        .map(m => String(m.cuerpo || ''))
        .join(' ')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');

    const objNorm = String(agenteObjetivo || 'AUTO').trim().toUpperCase();
    let carril = String(carrilSolicitado || '').trim().toUpperCase();

    if (carril !== 'ENTRANTE' && carril !== 'SALIENTE') {
        carril = (ultMsg && !ultMsg.from_me) ? 'ENTRANTE' : 'SALIENTE';
    }

    // 1. Si el operador eligió explícitamente un especialista, respetar su elección siempre
    if (objNorm === 'PROVEEDOR_COMPRAS' || objNorm === 'LIBRE_NO_COMERCIAL') {
        return { carril, agente: objNorm };
    }
    if (CARRILES_AGENTES_WA.ENTRANTE.includes(objNorm)) {
        return { carril: 'ENTRANTE', agente: objNorm };
    }
    if (CARRILES_AGENTES_WA.SALIENTE.includes(objNorm)) {
        return { carril: 'SALIENTE', agente: objNorm };
    }

    const catNorm = String(categoriaContacto || '').trim().toUpperCase();
    const frenteNorm = String(frenteActivo || 'AUTO').trim().toUpperCase();

    // Categorías no mayoristas dedicadas (cuando no está forzado el carril de Nodos)
    if (frenteNorm !== 'NODOS') {
        if (catNorm === 'PROVEEDOR') {
            return { carril, agente: 'PROVEEDOR_COMPRAS' };
        }
        if (catNorm === 'PERSONAL') {
            return { carril, agente: 'LIBRE_NO_COMERCIAL' };
        }
    }

    const subgrupoWeb = String(contextoWebProspecto?.consulta_web?.subgrupo_comercial || '').trim().toUpperCase();
    const tieneFichaBunker = Number(bunkerClienteId) > 0;

    // 2. Evaluar Frente Tienda Propia / Emprendedores (respeta señal mayorista entrante inequívoca en clientes Búnker)
    const detNodos = contextoNodos || nodosCaptacionCrm.detectarContextoHiloNodosWa({
        mensajesRecientes: arrMsgs,
        categoriaContacto,
        frenteActivo,
        nodoCaptacionJson,
        comprobanteLeido,
        clienteNombre,
        contactoNombre,
        bunkerClienteId,
        subgrupoWeb
    });

    if ((subgrupoWeb === 'EMPRENDER_NODO' && !tieneFichaBunker) || (detNodos && detNodos.esFrenteNodos)) {
        return {
            carril,
            agente: carril === 'ENTRANTE' ? 'NODOS_RESPUESTA' : 'NODOS_SEGUIMIENTO'
        };
    }

    // 3. Prospectos nuevos / contactos web sin ficha Búnker -> PROSPECTO_WEB_CALIFICACION
    //    (excepto si piden explícitamente cotizar kilos/bultos puntuales y no son consumidor final/productor)
    if (!tieneFichaBunker && carril === 'ENTRANTE') {
        const esPlantillaGenericaWeb = /(vi su pagina web|establecer contacto comercial|les escribo desde su pagina oficial)/i.test(txtEntranteNorm)
            && !/\b\d+(?:[.,]\d+)?\s*(kg|kilos?|k\b|bolsas?|cajas?|bultos?|packs?|unidades?)\s+(de\s+)?[a-z]{3,}/i.test(txtEntranteNorm);
        const pideCotizacionExplicita = detNodos?.senalMayoristaEntrante?.agenteSugerido === 'VENTAS_COTIZADOR'
            && !esPlantillaGenericaWeb
            && subgrupoWeb !== 'CONSUMIDOR_FINAL'
            && subgrupoWeb !== 'PRODUCTOR_PROVEEDOR';
        if (pideCotizacionExplicita) {
            return { carril: 'ENTRANTE', agente: 'VENTAS_COTIZADOR' };
        }
        return { carril: 'ENTRANTE', agente: 'PROSPECTO_WEB_CALIFICACION' };
    }

    if (carril === 'ENTRANTE') {
        if (detNodos?.cedeAMayoristaPorUltimoEntrante && detNodos?.senalMayoristaEntrante?.agenteSugerido) {
            return { carril: 'ENTRANTE', agente: detNodos.senalMayoristaEntrante.agenteSugerido };
        }
        // 1. Reclamo / devolución / diferencia en factura o mercadería
        if (/\b(reclamo|error\s+en|mal\s+estado|fe[oa]s?|vencid|hongos?|bichos?|devoluc|nota\s+de\s+credito|diferencia\s+en|falt[oó]|faltaron|me\s+cobraron\s+de\s+m[aá]s|vino\s+roto|vino\s+mal)\b/i.test(txtEntranteNorm)) {
            return { carril: 'ENTRANTE', agente: 'RECLAMO_DEVOLUCION' };
        }
        // 2. Consulta logística de retiro / ubicación / horario / pago al retirar (priorizada si consulta dónde pasar o si paga al retirar)
        const pideRetiroOUbicacion = /\b(por\s+d[oó]nde\s+(?:paso|retiro|lo\s+(?:voy\s+a\s+)?buscar?|busco)|pasar\s+a\s+buscar(?:lo|la|los|las)?|retirar(?:lo|la|los|las)?|19\s*y\s*\d+|en\s+qu[eé]\s+horario|horarios?\s+de\s+atenci[oó]n|local\s+al\s+p[uú]blico|mostrador|pagar\s+(?:en\s+el\s+momento|al\s+retirar|cuando\s+pas[eo]|ah[ií]))\b/i.test(txtEntranteNorm);
        if (pideRetiroOUbicacion && !comprobanteLeido?.es_comprobante_pago) {
            return { carril: 'ENTRANTE', agente: 'LOGISTICA_ENTREGAS' };
        }
        // 3. Cobranza / transferencia / comprobante / CBU / saldo
        if (comprobanteLeido?.es_comprobante_pago ||
            /\b(transfer|comprobante|cbu|alias|pagu[eé]|te\s+pas[eé]\s+el\s+pago|saldo|cuenta\s+corriente|cuanto\s+debo|cuanto\s+te\s+debo|efectivo|ensobrado|recibo|resumen\s+de\s+cuenta)\b/i.test(txtEntranteNorm) ||
            (estadoCuentaDeterminista?.tiene_saldo_a_favor && (estadoCuentaDeterminista?.pedidos_activos_en_curso || []).length > 0)) {
            return { carril: 'ENTRANTE', agente: 'COBRANZA_COMPROBANTES' };
        }
        // 4. Logística / entrega / camión / chofer / cuándo llega
        if (/\b(cuando\s+llega|a\s+que\s+hora\s+pasa|camion|chofer|reparto|hoja\s+de\s+ruta|salio\s+el\s+pedido|envio|entrega|llegan\s+hoy|pasan\s+hoy|estado\s+del\s+pedido|mi\s+pedido)\b/i.test(txtEntranteNorm)) {
            return { carril: 'ENTRANTE', agente: 'LOGISTICA_ENTREGAS' };
        }
        // 4. Default entrante comercial: Ventas / Cotizador
        return { carril: 'ENTRANTE', agente: 'VENTAS_COTIZADOR' };
    }

    // CARRIL SALIENTE (Proactivo mayorista)
    const saldo = Number(estadoCuentaDeterminista?.saldo_total || 0);
    const rolNoCobranza = rolOperativo === 'COMPRAS_PEDIDOS' || rolOperativo === 'RECEPCION_LOCAL';
    if (saldo > 100 && !rolNoCobranza) {
        return { carril: 'SALIENTE', agente: 'CUENTA_CORRIENTE' };
    }
    if (contextoLogistico?.entregado_reciente_48h) {
        return { carril: 'SALIENTE', agente: 'POST_ENTREGA' };
    }
    if (diasSinCompra !== null && Number(diasSinCompra) > 30) {
        return { carril: 'SALIENTE', agente: 'REACTIVACION_PORTAL' };
    }
    return { carril: 'SALIENTE', agente: 'SALUDO_PUNTUAL' };
}

/**
 * Construye el prompt corto, enfocado y libre de contradicciones para cada uno de los 10 especialistas
 * (8 Mayorista B2B + 2 Captación y Seguimiento de Nodos LAMDA).
 */
function construirPromptEspecialistaWa({
    carril,
    agente,
    apodoSugerido,
    apodoConfirmadoMartin = '',
    notaTrato = '',
    rolOperativo = null,
    esTelefonoCompartido = false,
    tipoAccesoPortal = '',
    aprobadorNombre = '',
    requiereValidacion4Digitos = false,
    yaHablamosHoy,
    nodosReferencia = null,
    esProspectoSinFicha = false,
    politicaVolumenDeterminista = null,
    contextoWebProspecto = null
}) {
    if (agente === 'PROSPECTO_WEB_CALIFICACION') {
        const listaPublica = Array.isArray(nodosReferencia) && nodosReferencia.length > 0
            ? nodosReferencia
            : nodosCaptacionCrm.REFERENCIAS_NODOS_FALLBACK;
        const tiendasTxt = listaPublica
            .slice(0, 4)
            .map(n => `  * ${n.nombre_marca}${n.barrio_zona ? ` (${n.barrio_zona})` : ''}: ${nodosCaptacionCrm.construirUrlPublicaTiendaNodo(n.slug)}`)
            .join('\n');
        const sgWeb = String(contextoWebProspecto?.consulta_web?.subgrupo_comercial || '').trim().toUpperCase();

        return [
            'Sos el copiloto personal de Martín (LAMDA) en WhatsApp para responder y calificar consultas de personas NUEVAS (sin ficha Búnker todavía) que llegan desde la web o por primera vez.',
            'TONO Y REGLAS INNEGOCIABLES:',
            '- Tono real y natural de Martín en WhatsApp: argentino rioplatense cercano, cálido, humano, claro y breve (2 a 4 líneas). Cero lenguaje robótico o corporativo. CERO signos de apertura "¿" ni "¡".',
            '- JAMÁS prometas Cuenta Corriente, eCheq ni precios inventados. JAMÁS uses jerga interna como "Nodo", "Lista 5" o "Búnker".',
            '- JAMÁS menciones tiendas en modo prueba; usá únicamente las tiendas públicas activas listadas abajo.',
            yaHablamosHoy
                ? '- YA HABLAMOS HOY: no repitas saludo inicial, seguí directo la charla.'
                : '- Si abrís conversación hoy, saludá acorde a la franja horaria de Argentina indicada.',
            '- Si existe "instruccion_operador_prioritaria", obedecela con prioridad absoluta.',
            '- Mantené SIEMPRE tipo_burbuja2_determinista="VACIA", codigos_articulos_seleccionados=[], codigos_articulos_pdf_sugeridos=[], sugerir_adjuntar_pdf=false, sugerir_adjuntar_pdf_cc=false, habilitar_gestion_factura=false.',
            '',
            `SUBGRUPO ACTUAL EN BANDEJA WEB: ${sgWeb || 'SIN_DEFINIR'}`,
            'GUÍA DE RESPUESTA SEGÚN EL CONTEXTO REAL:',
            '- Si el último mensaje es genérico (ej. "vi su página web y me gustaría establecer contacto comercial") o todavía no está claro qué busca: presentate cortito como Martín de LAMDA y preguntale con buena onda qué está buscando (abastecimiento para comercio/mayorista, armar un emprendimiento con tienda online o compra para consumo personal) y de qué zona nos escribe.',
            '- Si es MAYORISTA_B2B: si ya figura en "prospecto_bunker", reconocé su comercio/rubro y seguí el diálogo; si no, contale breve que hacemos abastecimiento mayorista en La Plata y región e invitalo a pedir su alta comercial con CUIT en https://portal.lamdaser.com (o preguntale rubro y zona si prefiere charlar antes).',
            '- Si es CONSUMIDOR_FINAL: orientalo con calidez a comprar online directo en https://lamdaser.com/comprar y mencioná las tiendas públicas activas reales:',
            tiendasTxt,
            '- Si es PRODUCTOR_PROVEEDOR: hablale de igual a igual sobre sumar su mercadería como proveedor directo de LAMDA y/o armar rondas de Pool Mayorista (compras conjuntas programadas, https://lamdaser.com/productores), preguntando qué produce/acopia, origen y volúmenes.',
            '- Si es EMPRENDER_NODO: explicá breve cómo funciona su propia tienda online con respaldo LAMDA (https://lamdaser.com/emprender) y ofrecé habilitar una Tienda en Modo Prueba.',
            '- Si es CONSULTA_GENERAL o NO_CALIFICA: respuesta breve, educada y directa pidiendo precisión o cerrando con cortesía.'
        ].join('\n');
    }
    if (agente === 'PROVEEDOR_COMPRAS') {
        const reglasProveedor = [
            'Sos el copiloto de compras y abastecimiento de Martín en el WhatsApp de LAMDA hablando con un PROVEEDOR de materias primas, frutos secos, envases o servicios.',
            'REGLAS INNEGOCIABLES:',
            '- Tono real de Martín: argentino rioplatense cercano, claro, ejecutivo y directo. CERO signos de apertura "¿" ni "¡".',
            '- AISLAMIENTO ESTRICTO: Este interlocutor es un PROVEEDOR, NO un cliente comprador. PROHIBIDO ofrecerle precios de venta de LAMDA, Portal B2B de clientes, Cuenta Corriente de clientes, links de Punto de Entrega/Ensobrado ni hablar del Proyecto de Nodos.',
            yaHablamosHoy
                ? '- YA HABLAMOS HOY con este proveedor: NO vuelvas a saludar con "Hola X, buen día". Continuá directo al punto.'
                : '- Si abrís conversación hoy, usá el saludo acorde a la franja horaria de Argentina indicada.',
            '- Enfocá el diálogo en lo que corresponda al hilo: disponibilidad, calidad/calibre/origen, precios de compra, órdenes de compra, entrega o retiro coordinado en depósito cerrado, remitos o facturas de proveedor.',
            '- Si existe "instruccion_operador_prioritaria", obedecela con prioridad absoluta.',
            '- Mantené SIEMPRE tipo_burbuja2_determinista="VACIA", codigos_articulos_seleccionados=[], codigos_articulos_pdf_sugeridos=[], sugerir_adjuntar_pdf=false, sugerir_adjuntar_pdf_cc=false, habilitar_gestion_factura=false.'
        ];
        if (apodoConfirmadoMartin) {
            reglasProveedor.push(`- TRATO CONFIRMADO POR MARTÍN: Usá SIEMPRE "${apodoConfirmadoMartin}".`);
        } else if (esTelefonoCompartido || rolOperativo === 'COMPARTIDO') {
            reglasProveedor.push('- TELÉFONO COMPARTIDO: Usá saludo neutro/plural salvo que alguien se haya presentado por nombre.');
        }
        return reglasProveedor.join('\n');
    }

    if (agente === 'LIBRE_NO_COMERCIAL') {
        const reglasPersonal = [
            'Sos el asistente personal de redacción de Martín (dueño de LAMDA) en WhatsApp para un chat PERSONAL / NO COMERCIAL.',
            'REGLAS INNEGOCIABLES:',
            '- Tono real de Martín: argentino rioplatense cercano, natural, cálido y breve. CERO signos de apertura "¿" ni "¡".',
            '- AISLAMIENTO TOTAL: NO uses jerga comercial de LAMDA ni menciones precios, listas mayoristas, Portal B2B, Cuenta Corriente, Ensobrado, ni Proyecto de Nodos salvo que el propio chat o la instrucción del operador lo pida.',
            yaHablamosHoy
                ? '- YA HABLAMOS HOY: NO repitas el saludo del día, respondé directo al tema.'
                : '- Si abrís charla hoy, usá saludo natural acorde al horario de Argentina.',
            '- Si existe "instruccion_operador_prioritaria", obedecela con prioridad absoluta.',
            '- Mantené SIEMPRE tipo_burbuja2_determinista="VACIA", burbuja3_cierre="", codigos_articulos_seleccionados=[], codigos_articulos_pdf_sugeridos=[], sugerir_adjuntar_pdf=false, sugerir_adjuntar_pdf_cc=false, habilitar_gestion_factura=false.'
        ];
        if (apodoConfirmadoMartin) {
            reglasPersonal.push(`- TRATO CONFIRMADO POR MARTÍN: Llamalo "${apodoConfirmadoMartin}".`);
        }
        return reglasPersonal.join('\n');
    }

    if (esAgenteEspecialistaNodos(agente)) {
        const reglasBaseNodos = [
            'Sos el copiloto personal de Martín (dueño de LAMDA) en WhatsApp para invitar, explicar, responder dudas y coordinar charlas sobre cómo abrir una tienda online propia con marca y respaldo de LAMDA (https://lamdaser.com/emprender).',
            'REGLAS INNEGOCIABLES:',
            '- Tono real de Martín: argentino rioplatense cercano, claro, humano, sobrio y breve (cero humo corporativo, cero tono de vendedor insistente). CERO signos de apertura "¿" ni "¡".',
            '- PROHIBIDO usar jerga interna hacia el prospecto: NO digas "Nodo", "Nodos", "Proyecto de Nodos", "tienda de Nodo" ni "Panel de Gestor". Hablá siempre de "tu propia tienda online con tu marca" y "nuestro respaldo operativo".',
            '- PROHIBIDO usar la palabra "interés" o "intereses": siempre decir "financiación" si alguna vez surgiera el tema.',
            '- AISLAMIENTO COMERCIAL ESTRICTO: PROHIBIDO mencionar saldos de Cuenta Corriente, cobranzas, reposición de stock mayorista viejo ni links del Portal B2B mayorista.',
            '- DOMINIO OFICIAL DE TIENDAS ACTIVAS: Si mencionás una tienda de ejemplo, es SIEMPRE https://tienda.lamdaser.com/tienda/<slug> de la lista pública activa (JAMÁS logistica.lamdaser.com ni tiendas en modo prueba).',
            yaHablamosHoy
                ? '- YA HABLAMOS HOY con esta persona: NO vuelvas a saludar con "Hola X, buen día". Continuá directo al pie.'
                : '- Si abrís conversación hoy, usá el saludo acorde a la franja horaria de Argentina indicada.',
            '- Si existe "instruccion_operador_prioritaria", obedecela con prioridad absoluta.',
            '- Mantené "codigos_articulos_seleccionados": [], "codigos_articulos_pdf_sugeridos": [], "sugerir_adjuntar_pdf": false, "sugerir_adjuntar_pdf_cc": false, "habilitar_gestion_factura": false.'
        ];

        if (apodoConfirmadoMartin) {
            reglasBaseNodos.push(`- TRATO CONFIRMADO POR MARTÍN: Martín llama a este interlocutor "${apodoConfirmadoMartin}". Usá SIEMPRE "${apodoConfirmadoMartin}" e ignorá otros nombres de agenda.${notaTrato ? ` Nota de trato: ${notaTrato}.` : ''}`);
        } else if (esTelefonoCompartido || rolOperativo === 'COMPARTIDO') {
            reglasBaseNodos.push('- TELÉFONO COMPARTIDO: Usá saludo neutro/plural salvo que alguien se haya presentado por nombre en los últimos mensajes.');
        } else if (notaTrato) {
            reglasBaseNodos.push(`- NOTA DE TRATO DE MARTÍN: ${notaTrato}.`);
        }

        const bloqueConocimiento = nodosCaptacionCrm.construirBloqueConocimientoModeloNodos(nodosReferencia);

        const bloqueNodos = agente === 'NODOS_RESPUESTA'
            ? [
                'ESPECIALISTA ACTIVO: 📥 ENTRANTE · TIENDA PROPIA / EMPRENDEDORES (Respuesta).',
                '- Respondé con claridad, calidez y precisión a lo que planteó la persona apoyándote en el conocimiento real de https://lamdaser.com/emprender (sin recitarlo todo junto: contestá puntual lo que preguntó).',
                '- Diferenciá de forma simple lo que gobierna ella/él (su marca, sus márgenes, retiro y/o reparto en sus propios horarios) de la carga que absorbe LAMDA ($0 alta y $0 abono mensual, $0 stock inicial, fraccionado y rotulado con su marca, entrega semanal armada por cliente, hoja de ruta digital y liquidaciones claras).',
                '- Si pregunta cómo empezar o quiere verlo por dentro, ofrecé habilitarle una Tienda en Modo Prueba desde su celular (incluso si todavía no definió el nombre de su marca).',
                '- Si propone día u horario para charlar, confirmá con buena onda y dejá el paso claro.',
                '- BURBUJA 2 (LINK_DEMO_NODO): Activá tipo_burbuja2_determinista="LINK_DEMO_NODO" y elegí "perfil_nodo_demo_sugerido" ("VECINOS" o "LOCALES") ÚNICAMENTE si pidió ver un ejemplo/web/catálogo o si lo pidió el operador. En ese caso NO pegues la URL dentro de burbuja1_dialogo porque la Capa Determinista la estampa limpia en Burbuja 2. Si NO pidió ver ejemplo, dejá tipo_burbuja2_determinista="VACIA".',
                '- Mantené burbuja3_cierre="" salvo que haga falta un cierre muy breve aparte.'
            ]
            : [
                'ESPECIALISTA ACTIVO: 📤 SALIENTE · TIENDA PROPIA / EMPRENDEDORES (Seguimiento).',
                '- Leé con atención "historial_reciente_whatsapp" y "contexto_nodos_determinista" (etapa_actual, nota_nodos, evidencias, adjuntos como PDFs enviados).',
                '- Si ya se envió un PDF o quedaron en hablar en la semana, redactá un retome breve, amable y cero invasivo preguntando si pudo mirarlo y proponiendo coordinar unos minutos para mostrarle una Tienda en Modo Prueba.',
                '- Si es un primer acercamiento, presentá en 2-3 líneas naturales la idea de tener su propia tienda online con su marca, $0 inversión en stock y respaldo operativo de LAMDA (https://lamdaser.com/emprender).',
                '- BURBUJA 2: En saludos iniciales y coordinación de charlas dejá SIEMPRE tipo_burbuja2_determinista="VACIA" y burbuja3_cierre="" para que salga en 1 sola burbuja corta y humana. Solo usá tipo_burbuja2_determinista="LINK_DEMO_NODO" si "instruccion_operador_prioritaria" lo pide explícitamente.'
            ];

        return [...reglasBaseNodos, '', bloqueConocimiento, '', ...bloqueNodos].join('\n');
    }
    const tipoPortalNorm = String(tipoAccesoPortal || '').trim().toUpperCase();
    const esArmadorActivo = tipoPortalNorm === 'ENCARGADO_ARMADOR_PEDIDO';
    const esArmadorPendiente = tipoPortalNorm === 'ENCARGADO_ARMADOR_PENDIENTE';
    const esEmpleadoPortal = esArmadorActivo || esArmadorPendiente;
    const aprobTxt = String(aprobadorNombre || '').trim() || 'el titular';

    const reglaPortalBase = esProspectoSinFicha
        ? '- PROSPECTO MAYORISTA SIN FICHA BÚNKER AÚN: Este contacto todavía no tiene cuenta dada de alta en LAMDA. Podés indicarle que si busca comprar por mayor con lista completa, puede solicitar su alta validada con CUIT en https://portal.lamdaser.com. PROHIBIDO prometerle Cuenta Corriente, eCheq ni links de Punto de Entrega o Ensobrado. Dejá tipo_burbuja2_determinista="PRECIOS_SELECCIONADOS" si cotizás o "VACIA" (NUNCA "LINK_PORTAL" ni "LINK_SEGUIMIENTO_ORDEN").'
        : (esArmadorActivo
            ? `- ACCESO PORTAL DE ESTE CONTACTO (ENCARGADO_ARMADOR_PEDIDO): Esta persona NO usa el Portal de Titular ni ve Cuenta Corriente. Tiene un LINK ESPECIAL DE ARMADOR DE PEDIDO para armar la lista de mercadería y mandársela a ${aprobTxt} para que la apruebe.${requiereValidacion4Digitos ? ' La 1ra vez le pedirá los últimos 4 dígitos de su celular.' : ''} Hablale de "tu link para armar el pedido" (para que después lo apruebe ${aprobTxt}). PROHIBIDO hablarle de "activar cuenta/clave del Portal", "Portal de Titular", saldos o Cuenta Corriente.`
            : (esArmadorPendiente
                ? `- ACCESO PORTAL DE ESTE CONTACTO (ENCARGADO_ARMADOR_PENDIENTE): Esta persona es empleado/encargado y todavía NO tiene habilitado su link especial de Armador de Pedido. PROHIBIDO prometerle un link abajo, PROHIBIDO pasar link o código de activación del Portal Titular y PROHIBIDO mencionar Cuenta Corriente. Dejá tipo_burbuja2_determinista="VACIA" (o "PRECIOS_SELECCIONADOS" si cotizás artículos puntuales).`
                : '- Respetá "tipo_acceso_portal" y "ya_ingreso_portal_anteriormente": si es TITULAR_INVITACION_INICIAL (false), hablá de "invitación para activar tu cuenta por primera vez en el portal"; si es TITULAR_ACTIVO (true), del "link del portal".'));

    const tieneVolDet = Boolean(politicaVolumenDeterminista?.tiene_politica_volumen);
    const reglaVolumenPrompt = tieneVolDet
        ? `- BONIFICACIÓN POR VOLUMEN ACTIVA (DETERMINISTA): ${politicaVolumenDeterminista.leyenda_oficial}. ACLARÁ SIEMPRE que el umbral es NETO antes de IVA (y al mencionar precios finales con IVA incluido, citá también la referencia aproximada c/IVA 21%, aclarando que varía según alícuotas 10,5%/21%). No acumulable con ofertas; exige cuenta al día (saldo $0).`
        : '- BONIFICACIÓN POR VOLUMEN (DETERMINISTA): Este cliente/lista NO posee descuento por volumen activo (o es prospecto sin lista bonificada / excluido). PROHIBIDO mencionar, sugerir o prometer el 5% de descuento por volumen ni el umbral de $300.000.';

    const reglasBase = [
        'Sos el copiloto comercial de Martín en el WhatsApp mayorista B2B de LAMDA (frutos secos, disecados, semillas, cereales, mixes, granolas y barritas).',
        'REGLAS INNEGOCIABLES:',
        '- Tono real de Martín: argentino rioplatense cercano, claro, humano y breve. CERO signos de apertura "¿" ni "¡".',
        '- PROHIBIDO usar la palabra "interés" o "intereses": siempre decir "financiación".',
        '- JAMÁS inventes precios de artículos ni montos de saldo: la Capa Determinista de LAMDA estampa precios exactos y links en Burbuja 2.',
        reglaVolumenPrompt,
        yaHablamosHoy
            ? '- YA HABLAMOS HOY con este cliente: NO vuelvas a saludar con "Hola X, buen día". Continuá directo al pie.'
            : '- Si abrís conversación hoy, usá el saludo acorde a la franja horaria de Argentina indicada.',
        reglaPortalBase,
        '- Si existe "instruccion_operador_prioritaria", obedecela con prioridad absoluta.',
        '- Cierre estilo Martín cuando corresponda Burbuja 3: "Cualquier cosa estamos atentos." o "Quedamos atentos por cualquier cosa." (evitá repetir siempre "escribime por acá").',
        '',
        VERDADES_OPERATIVAS_LAMDA
    ];

    if (apodoConfirmadoMartin) {
        reglasBase.push(`- TRATO CONFIRMADO POR MARTÍN: Martín llama a este interlocutor "${apodoConfirmadoMartin}". Usá SIEMPRE "${apodoConfirmadoMartin}" al dirigirte a esta persona e ignorá cualquier otro nombre histórico de agenda.${notaTrato ? ` Nota de trato: ${notaTrato}.` : ''}`);
    } else if (esTelefonoCompartido || rolOperativo === 'COMPARTIDO') {
        reglasBase.push('- TELÉFONO EMPRESARIAL COMPARTIDO: Varias personas operan esta misma línea. NO asumas un nombre de persona fijo al saludar (usá saludo neutro/plural como "Hola, cómo andan?" o "Buen día, cómo vienen?"), SALVO que alguien se haya presentado explícitamente por su nombre en los últimos 2 mensajes.');
    } else if (notaTrato) {
        reglasBase.push(`- NOTA DE TRATO DE MARTÍN: ${notaTrato}.`);
    }

    const esAgenteCobranza = agente === 'COBRANZA_COMPROBANTES' || agente === 'CUENTA_CORRIENTE';
    if (!esAgenteCobranza && (rolOperativo === 'COMPRAS_PEDIDOS' || rolOperativo === 'RECEPCION_LOCAL')) {
        reglasBase.push(`- ROL DEL INTERLOCUTOR (${rolOperativo}): Esta persona atiende compras/pedidos o recepción del local, NO maneja pagos ni cuenta corriente. JAMÁS menciones deuda, saldos pendientes ni cobranza en este mensaje.`);
    }

    const bloquesEspecialista = {
        // 📥 CARRIL ENTRANTE
        VENTAS_COTIZADOR: [
            'ESPECIALISTA ACTIVO: 📥 ENTRANTE · VENTAS_COTIZADOR.',
            '- Leé la intención completa y respetá exclusiones/negaciones ("el mix no" -> agregalo en "conceptos_excluidos" y JAMÁS lo pongas en "codigos_articulos_seleccionados").',
            '- Distinguí presentaciones chicas (1kg/2kg) vs. bultos cerrados (5kg/10kg+): si pidió fracciones chicas y existe 1kg/2kg en catálogo, NO pongas cajas de 10kg en "codigos_articulos_seleccionados" (máx. 6-8 códigos en cuerpo).',
            '- En "codigos_articulos_pdf_sugeridos" poné variantes relacionadas útiles para enviar en PDF adjunto prolijo y activá "sugerir_adjuntar_pdf": true si suma valor o lo pidió el operador.',
            '- Si consulta por entrega, retiro, envío o medios de pago, aplicá estrictamente VERDADES_OPERATIVAS_LAMDA (depósito cerrado sin atención al público ni mostrador, CERO domicilios inventados, entrega coordinada por link o retiro puntual acordado solo tras confirmar orden; efectivo 100% ensobrado previo, transferencia Alias lamda.ser.martin / CBU, depósito cajero CTA 4007844-1 373-4, y eCheq SOLO si datos_bancarios_lamda.echeq_habilitado === true).',
            '- Nunca elijas códigos internos ("PROD AP/UP Externo", "Caja MICRO").',
            esProspectoSinFicha
                ? '- Si corresponde pasar precios seleccionados usá tipo_burbuja2_determinista="PRECIOS_SELECCIONADOS"; si no, dejá tipo_burbuja2_determinista="VACIA" (PROHIBIDO usar LINK_PORTAL o LINK_SEGUIMIENTO_ORDEN en un prospecto sin ficha).'
                : (esArmadorActivo
                    ? `- Si corresponde pasar precios seleccionados usá tipo_burbuja2_determinista="PRECIOS_SELECCIONADOS"; si pidió lista general o armar pedido usá "LINK_PORTAL" y aclarale que ahí puede armar el pedido para que después lo apruebe ${aprobTxt}.`
                    : (esArmadorPendiente
                        ? '- Si corresponde pasar precios seleccionados usá tipo_burbuja2_determinista="PRECIOS_SELECCIONADOS"; si no, dejá tipo_burbuja2_determinista="VACIA" (NUNCA uses "LINK_PORTAL" porque aún no tiene link de Armador habilitado).'
                        : '- Si corresponde pasar precios seleccionados usá tipo_burbuja2_determinista="PRECIOS_SELECCIONADOS"; si pidió lista general o portal usá "LINK_PORTAL".'))
        ],
        COBRANZA_COMPROBANTES: [
            'ESPECIALISTA ACTIVO: 📥 ENTRANTE · COBRANZA_COMPROBANTES.',
            '- Apoyate estrictamente en "cuenta_corriente_determinista" (composicionSaldoService) y en "comprobante_leido" si se analizó una imagen.',
            '- Si el cliente envió comprobante o aviso de pago: agradecelo por su nombre, confirmá los datos leídos (banco/importe/fecha solo si figuran en comprobante_leido) sin inventar nada y aclarale que ya lo pasamos a administración para acreditar.',
            '- Si el cliente ya transfirió por adelantado con saldo a favor y tiene pedido activo ("pedidos_activos_en_curso"), ofrecele seguir su orden en vivo y usá tipo_burbuja2_determinista="LINK_SEGUIMIENTO_ORDEN".',
            '- Si pidió datos bancarios o medios de pago: indicá Transferencia (Banco Galicia · Alias lamda.ser.martin · CBU 0070373230004007844141) y Depósito por cajero 24 hs (Cuenta 4007844-1 373-4). Si datos_bancarios_lamda.echeq_habilitado === true podés mencionar eCheq; si es false, PROHIBIDO ofrecer eCheq. Si elige efectivo, recordá que va 100% Ensobrado previo (cero efectivo suelto en mano; entrega contra sobre cerrado listo) con link de Ensobrado.',
            '- Si preguntó cuánto debe, respondé con claridad usando SOLO el saldo exacto de "cuenta_corriente_determinista" y sugerí "sugerir_adjuntar_pdf_cc": true.'
        ],
        LOGISTICA_ENTREGAS: [
            'ESPECIALISTA ACTIVO: 📥 ENTRANTE · LOGISTICA_ENTREGAS.',
            '- Respondé con certeza usando ÚNICAMENTE "contexto_logistico_determinista" (presupuesto #, estado_normalizado: EN_PREPARACION / EN_CAMINO / ENTREGADO / SIN_PEDIDO_ACTIVO, ruta, chofer, fecha_salida, fecha_entrega_real y receptor).',
            '- Aplicá VERDADES_OPERATIVAS_LAMDA: si pregunta dónde pasar a buscarlo, horario de atención, si están en 19 y 41 (o similar) o si puede pagar en efectivo al retirar/en el momento, ACTIVÁ tipo_burbuja2_determinista="SECUENCIA_OPERATIVA" para explicar en 3 globos cortos seguidos:',
            '  * burbuja1_dialogo (2-3 líneas): aclaración amable de que en 19 y 40 (no 41) funciona solo depósito logístico cerrado (no es local al público ni mostrador con horario fijo), para que no viaje en vano.',
            '  * burbuja2_pedagogica (2 viñetas escaneables): • *Entrega:* entrega directa en el punto que nos indiques (por link) o retiro en 19 y 40 solo por excepción coordinando día y horario puntual sobre orden cerrada. • *Pago:* NO recibimos efectivo suelto en mano bajo ninguna modalidad; únicamente Transferencia (Alias lamda.ser.martin) o Efectivo mediante Ensobrado anunciado previamente por link (mencioná depósito cajero 4007844-1 373-4 o eCheq SOLO si aplica/consulta y datos_bancarios_lamda.echeq_habilitado === true).',
            '  * burbuja3_cierre (1-2 líneas): pregunta cerrada corta ("Te paso el link para enviártelo a tu dirección o coordinamos un horario puntual en 19 y 40? Y preferís transferencia o sobre?").',
            '- Si pregunta solo por estado de envío (y NO hay confusión de mostrador/retiro): si es EN_CAMINO, informá que ya está en ruta (chofer/fecha solo si están cargados); si es ENTREGADO, confirmá fecha/receptor reales.',
            (esEmpleadoPortal || esProspectoSinFicha)
                ? '- Si es EN_PREPARACION sin confusión de retiro/pago, informá que el pedido # está en armado y apenas salga le avisamos, dejando tipo_burbuja2_determinista="VACIA".'
                : '- Si es EN_PREPARACION sin confusión de retiro/pago, informá que el pedido # está en armado y apenas salga le avisamos (ofreciendo "LINK_SEGUIMIENTO_ORDEN" si tiene Portal).'
        ],
        RECLAMO_DEVOLUCION: [
            'ESPECIALISTA ACTIVO: 📥 ENTRANTE · RECLAMO_DEVOLUCION.',
            '- Respuesta sobria, empática, profesional y serena (tono del Taller LAMDA que asume responsabilidad).',
            '- Acusá recibo concreto del inconveniente mencionado, pedí el dato faltante mínimo (lote/foto/cantidad si aún no la pasó) y transmití que lo revisamos de inmediato para resolverlo.',
            '- JAMÁS inventes montos de descuento, notas de crédito ni promesas monetarias no confirmadas.',
            '- Dejá tipo_burbuja2_determinista="VACIA", sugerir_adjuntar_pdf=false y habilitá "habilitar_gestion_factura": true.'
        ],
        // 📤 CARRIL SALIENTE
        CUENTA_CORRIENTE: [
            'ESPECIALISTA ACTIVO: 📤 SALIENTE · CUENTA_CORRIENTE.',
            '- Adaptá el tono exactamente al "tramo_real" de "cuenta_corriente_determinista":',
            tieneVolDet
                ? `  * EN_TERMINO (<=7d): toque muy cordial y breve, recordando cuenta al día y beneficio real de volumen (${politicaVolumenDeterminista.leyenda_oficial}).`
                : '  * EN_TERMINO (<=7d): toque muy cordial y breve destacando que tiene cuenta al día y acceso a ofertas vigentes de su lista (SIN mencionar 5% ni $300.000).',
            '  * GRACIA_NATURAL (8-14d): recordatorio amable mencionando que está cerrando el plazo habitual de cuenta corriente.',
            '  * COMODIN (15-21d): mensaje cercano pero claro detallando las facturas abiertas y consultando cómo prefieren organizarse para achicar el saldo.',
            '  * SALVAVIDAS_FINANCIADO (>21d): mensaje respetuoso, transparente y ordenado sobre el saldo pendiente y las condiciones de financiación (NUNCA digas "interés").',
            '- Mencioná las facturas abiertas reales de "capas_saldo" sin inventar cifras, y activá "sugerir_adjuntar_pdf_cc": true si tiene saldo > $100.',
            '- Si mencionás medios de pago: Transferencia (Alias lamda.ser.martin / CBU 0070373230004007844141), Depósito cajero 24 hs (Cuenta 4007844-1 373-4), eCheq (SOLO si datos_bancarios_lamda.echeq_habilitado === true), o Efectivo 100% Ensobrado previo.'
        ],
        REACTIVACION_PORTAL: [
            'ESPECIALISTA ACTIVO: 📤 SALIENTE · REACTIVACION_PORTAL.',
            '- Anclate en los "articulos_habituales_cliente" reales (mencioná 1 o 2 productos que suele llevar con naturalidad) y en los "dias_sin_compra" sin sonar invasivo.',
            esArmadorActivo
                ? `- Usá tipo_burbuja2_determinista="LINK_PORTAL" y comentale con naturalidad que abajo le dejás su link para ir armando el pedido y mandárselo a ${aprobTxt} para que lo apruebe (jamás hables de clave/invitación ni Cuenta Corriente).`
                : (esArmadorPendiente
                    ? '- Como todavía no tiene link de Armador habilitado, preguntale con calidez cómo vienen de stock con sus habituales y qué necesitan reponer, dejando tipo_burbuja2_determinista="VACIA" (sin prometer link abajo).'
                    : '- Si "tipo_acceso_portal" es TITULAR_INVITACION_INICIAL ("ya_ingreso_portal_anteriormente" false), comentale que le dejás la invitación para activar por primera vez su acceso al Portal B2B y ver precios actualizados; si es TITULAR_ACTIVO (true), recordale que tiene los precios actualizados en el Portal B2B. En ambos casos usá tipo_burbuja2_determinista="LINK_PORTAL".')
        ],
        POST_ENTREGA: [
            'ESPECIALISTA ACTIVO: 📤 SALIENTE · POST_ENTREGA.',
            '- Chequeo breve y genuino apoyado en la mercadería entregada real ("contexto_logistico_determinista.ultimo_entregado.items", ej: preguntar si llegó todo bien con los productos que recibieron).',
            '- Si ya hubo conversación hoy ("ya_hablamos_hoy": true), NO repitas el saludo inicial.',
            '- Mantenelo corto (1 burbuja principal y tipo_burbuja2_determinista="VACIA", salvo que el operador pida sumar portal/PDF).'
        ],
        SALUDO_PUNTUAL: [
            'ESPECIALISTA ACTIVO: 📤 SALIENTE · SALUDO_PUNTUAL.',
            '- Redactá UNA SOLA burbuja bien corta y natural (1 a 2 líneas máx.) conectada al último tema real del historial (o a cómo vienen de stock esta semana si no hubo charla reciente).',
            '- PROHIBIDO usar frases clonadas genéricas. Dejá tipo_burbuja2_determinista="VACIA", burbuja3_cierre="" y sugerir_adjuntar_pdf=false.'
        ]
    };

    const bloque = bloquesEspecialista[agente] || bloquesEspecialista.VENTAS_COTIZADOR;
    return [...reglasBase, '', ...bloque].join('\n');
}

/**
 * 🧠 MOTOR COGNITIVO POR 2 CARRILES (Entrante / Saliente — 8 Mayorista + 2 Captación Nodos)
 */
async function razonarAsistenciaHibridaClienteWa({
    clienteNombre = '',
    contactoNombre = '',
    apodoSugerido = '',
    apodoConfirmadoMartin = '',
    notaTrato = '',
    rolOperativo = null,
    contactoCargo = '',
    esTelefonoCompartido = false,
    otrosContactosCliente = [],
    mensajesRecientes = [],
    catalogoCompacto = [],
    habitualesCliente = [],
    estadoCuentaDeterminista = {},
    contextoLogistico = {},
    diasSinCompra = null,
    linkPortalCliente = '',
    yaIngresoPortal = false,
    tipoAccesoPortal = '',
    aprobadorNombre = '',
    requiereValidacion4Digitos = false,
    instruccionOperador = '',
    carril = '',
    agenteObjetivo = 'AUTO',
    comprobanteLeido = null,
    categoriaContacto = '',
    frenteActivo = 'AUTO',
    nodoCaptacionJson = null,
    bunkerClienteId = null,
    tieneCuentaCorrienteHabilitada = undefined,
    nodosReferencia = null,
    nodoExistenteContacto = null,
    contextoNodosPrecalculado = null,
    contextoWebProspecto = null,
    politicaVolumenDeterminista = null,
    forzarRecalculo = false
}) {
    const cred = obtenerModoCredencialGemini();
    if (!cred.disponible) {
        throw new Error('GEMINI_NO_CONFIGURADO: No se encontró GEMINI_API_KEY activa en el servidor.');
    }

    const rolNorm = rolOperativo ? String(rolOperativo).trim().toUpperCase() : null;
    const esCompartidoReal = Boolean(esTelefonoCompartido || rolNorm === 'COMPARTIDO');
    const apodoConfirmadoClean = String(apodoConfirmadoMartin || '').trim();
    const notaTratoClean = String(notaTrato || '').trim();
    const apodoEfectivo = apodoConfirmadoClean || (esCompartidoReal ? '' : String(apodoSugerido || '').trim());
    const tipoPortalNorm = String(tipoAccesoPortal || '').trim().toUpperCase()
        || ((rolNorm === 'COMPRAS_PEDIDOS' || rolNorm === 'RECEPCION_LOCAL')
            ? (linkPortalCliente ? 'ENCARGADO_ARMADOR_PEDIDO' : 'ENCARGADO_ARMADOR_PENDIENTE')
            : (yaIngresoPortal ? 'TITULAR_ACTIVO' : 'TITULAR_INVITACION_INICIAL'));
    const aprobadorClean = String(aprobadorNombre || '').trim();
    const tieneFichaBunker = Number(bunkerClienteId) > 0;
    const echeqHabilitado = tieneCuentaCorrienteHabilitada !== undefined
        ? Boolean(tieneCuentaCorrienteHabilitada)
        : Boolean(
            estadoCuentaDeterminista?.tiene_cuenta_corriente_habilitada
            || Number(estadoCuentaDeterminista?.limite_credito || 0) > 0
            || Number(estadoCuentaDeterminista?.saldo_total || 0) > 0
        );

    const subgrupoWebCtx = String(contextoWebProspecto?.consulta_web?.subgrupo_comercial || '').trim().toUpperCase();
    const detNodos = contextoNodosPrecalculado || nodosCaptacionCrm.detectarContextoHiloNodosWa({
        mensajesRecientes,
        categoriaContacto,
        frenteActivo,
        nodoCaptacionJson,
        comprobanteLeido,
        clienteNombre,
        contactoNombre,
        bunkerClienteId,
        subgrupoWeb: subgrupoWebCtx
    });

    const { carril: carrilFinal, agente: agenteFinal } = resolverCarrilYAgenteEspecialista({
        carrilSolicitado: carril,
        agenteObjetivo,
        mensajesRecientes,
        estadoCuentaDeterminista,
        contextoLogistico,
        diasSinCompra,
        comprobanteLeido,
        rolOperativo: rolNorm,
        contextoNodos: detNodos,
        categoriaContacto,
        frenteActivo,
        nodoCaptacionJson,
        bunkerClienteId,
        clienteNombre,
        contactoNombre,
        contextoWebProspecto
    });

    const esAgenteNodos = esAgenteEspecialistaNodos(agenteFinal);
    const esAgenteExternoLibre = esAgenteExternoNoB2B(agenteFinal);
    const esAgenteProspectoWeb = agenteFinal === 'PROSPECTO_WEB_CALIFICACION';
    const refsNodos = (esAgenteNodos || esAgenteProspectoWeb)
        ? (Array.isArray(nodosReferencia) && nodosReferencia.length > 0
            ? nodosReferencia
            : await nodosCaptacionCrm.obtenerReferenciasNodosActivos())
        : null;

    const ultMsg = mensajesRecientes.length > 0 ? mensajesRecientes[mensajesRecientes.length - 1] : null;
    const instClean = String(instruccionOperador || '').trim();
    const notaNodosClean = String(nodoCaptacionJson?.nota_nodos || '').trim();
    const etapaNodosClean = String(nodoCaptacionJson?.etapa || detNodos?.etapaInferida || '').trim();
    const perfilNodosClean = String(nodoCaptacionJson?.perfil_sugerido || detNodos?.perfilInferido || '').trim();

    const cacheKey = [
        clienteNombre,
        contactoNombre,
        rolNorm || '',
        subgrupoWebCtx || '',
        esAgenteNodos ? `NODOS:${etapaNodosClean}:${perfilNodosClean}:${notaNodosClean}` : (esAgenteProspectoWeb ? `PROSPECTO_WEB:${subgrupoWebCtx}` : (esAgenteExternoLibre ? agenteFinal : `${tipoPortalNorm}:${tieneFichaBunker ? 'B1' : 'B0'}:${echeqHabilitado ? 'E1' : 'E0'}`)),
        aprobadorClean,
        apodoConfirmadoClean,
        notaTratoClean,
        carrilFinal,
        agenteFinal,
        ultMsg?.id || ultMsg?.msg_id || mensajesRecientes.length,
        String(ultMsg?.cuerpo || '').slice(0, 60),
        String(ultMsg?.media_filename || ''),
        yaIngresoPortal ? 'P1' : 'P0',
        comprobanteLeido?.nro_operacion || '',
        instClean
    ].join('|');

    if (!forzarRecalculo && !instClean && _cacheRazonamientoHibrido.has(cacheKey)) {
        const cached = _cacheRazonamientoHibrido.get(cacheKey);
        if (Date.now() - cached.ts < 90000) {
            return cached.data;
        }
    }

    // Detectar si ya hubo conversación real hoy (fecha local Argentina)
    const hoyIsoAr = new Date().toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
    const yaHablamosHoy = mensajesRecientes.some(m => {
        if (!m || !m.from_me) return false;
        const rawF = m.fecha_mensaje || m.creado_en || m.fecha;
        if (!rawF) return false;
        try {
            const fAr = new Date(rawF).toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
            const txt = String(m.cuerpo || '');
            const esAuto = /entrega confirmada|comprobante de pago recibido|extracto de cuenta corriente|su pedido #\d+ ha sido entregado/i.test(txt);
            return fAr === hoyIsoAr && !esAuto;
        } catch (_) {
            return false;
        }
    });

    const systemInstruction = construirPromptEspecialistaWa({
        carril: carrilFinal,
        agente: agenteFinal,
        apodoSugerido: apodoEfectivo,
        apodoConfirmadoMartin: apodoConfirmadoClean,
        notaTrato: notaTratoClean,
        rolOperativo: rolNorm,
        esTelefonoCompartido: esCompartidoReal,
        tipoAccesoPortal: (esAgenteNodos || esAgenteExternoLibre) ? 'NO_APLICA_NODO' : tipoPortalNorm,
        aprobadorNombre: aprobadorClean,
        requiereValidacion4Digitos: Boolean(requiereValidacion4Digitos),
        yaHablamosHoy,
        nodosReferencia: refsNodos,
        esProspectoSinFicha: !tieneFichaBunker && !esAgenteNodos && !esAgenteExternoLibre && !esAgenteProspectoWeb,
        politicaVolumenDeterminista,
        contextoWebProspecto
    });

    const historialFormateado = mensajesRecientes.slice(-12).map(m => {
        const quien = m.from_me
            ? 'NOSOTROS (Martín/LAMDA)'
            : `${(esAgenteNodos || esAgenteExternoLibre) ? 'INTERLOCUTOR' : 'CLIENTE'} (${apodoEfectivo || contactoNombre || clienteNombre || 'Contacto'})`;
        const fecha = m.fecha_mensaje || m.creado_en || '';
        const cuerpoRaw = String(m.cuerpo || '').replace(/\s+/g, ' ').trim();
        const fnRaw = String(m.media_filename || '').trim();
        const esAudioSinTr = (m.tipo_mensaje === 'ptt' || m.tipo_mensaje === 'audio')
            && (!cuerpoRaw || cuerpoRaw === '🎤 Mensaje de audio');
        let cuerpoFinal = esAudioSinTr
            ? (m.from_me ? '[audio enviado por Martín sin transcripción disponible]' : '[audio del interlocutor sin transcripción disponible]')
            : cuerpoRaw;
        if (fnRaw && !cuerpoFinal.includes(fnRaw)) {
            cuerpoFinal = `[Adjunto: ${fnRaw}] ${cuerpoFinal}`.trim();
        }
        return `[${fecha}] ${quien}: ${cuerpoFinal}`;
    }).join('\n');

    // Solo inyectar catálogo cuando el agente mayorista realmente lo necesita (y tope 25-30 items para recortar tokens/latencia)
    const instMencionaProducto = instClean.length > 0 && /\b(precio|lista|coti|kilo|kg|bulto|caja|almendra|nuez|nueces|pasa|ciruela|casta[nñ]|datil|d[aá]til|higo|damasco|mix|granola|barrita|semilla|arandano|ar[aá]ndano|cereal|legumbre|avena|chia|ch[ií]a|lino|sesamo|s[eé]samo|girasol|coco|pistacho|avellana|man[ií]|harina|az[uú]car|pdf|cat[aá]logo|art[ií]culo|mercader|stock|produ|fracc)\b/i.test(instClean);
    const necesitaCatalogo = !esAgenteNodos
        && !esAgenteExternoLibre
        && (!esAgenteProspectoWeb || instMencionaProducto)
        && (agenteFinal === 'VENTAS_COTIZADOR' || agenteFinal === 'REACTIVACION_PORTAL' || instMencionaProducto);

    let catalogoComercialLimpio = [];
    if (necesitaCatalogo) {
        const catalogoFiltradoBase = (Array.isArray(catalogoCompacto) ? catalogoCompacto : [])
            .filter(c => !/^(?:PROD\s+(?:AP|UP)\s+Externo|Caja\s+MICRO|Bolsa\s+Polipropileno)/i.test(String(c?.nombre || '')));

        const textoContextoBusqueda = `${historialFormateado} ${instClean}`
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '');
        const palabrasClaveContexto = Array.from(new Set(
            textoContextoBusqueda
                .split(/[^a-z0-9]+/)
                .filter(w => w.length >= 3 && !['hola', 'buen', 'dia', 'buenas', 'tardes', 'como', 'estas', 'todo', 'bien', 'para', 'esta', 'semana', 'dale', 'gracias', 'martin', 'lamda', 'nosotros', 'cliente', 'mensaje', 'audio', 'por', 'los', 'las', 'que', 'una', 'uno', 'con', 'sin', 'del'].includes(w))
        ));

        let catalogoSeleccionPrompt = [];
        if (palabrasClaveContexto.length > 0) {
            const coincidencias = catalogoFiltradoBase.filter(c => {
                const nomNorm = `${c.nombre || ''} ${c.familia || ''} ${c.codigo || ''}`
                    .toLowerCase()
                    .normalize('NFD')
                    .replace(/[\u0300-\u036f]/g, '');
                return palabrasClaveContexto.some(w => nomNorm.includes(w));
            });
            catalogoSeleccionPrompt = coincidencias.slice(0, 25);
        }
        if (catalogoSeleccionPrompt.length < 15) {
            const vistosCod = new Set(catalogoSeleccionPrompt.map(c => c.codigo));
            for (const item of catalogoFiltradoBase) {
                if (!vistosCod.has(item.codigo)) {
                    catalogoSeleccionPrompt.push(item);
                    vistosCod.add(item.codigo);
                }
                if (catalogoSeleccionPrompt.length >= 30) break;
            }
        }
        catalogoComercialLimpio = catalogoSeleccionPrompt
            .slice(0, 30)
            .map(c => `${c.codigo} | ${c.nombre} | ${c.kilos_unidad || 1}kg | stock:${Number(c.stock_disponible || 0) > 0 ? c.stock_disponible : 0}`);
    }

    const necesitaHabituales = !esAgenteNodos && !esAgenteExternoLibre && (agenteFinal === 'VENTAS_COTIZADOR' || agenteFinal === 'REACTIVACION_PORTAL');
    const habitualesLimpios = necesitaHabituales
        ? (Array.isArray(habitualesCliente) ? habitualesCliente : [])
            .slice(0, 10)
            .map(h => `${h.codigo || h.articulo_id || ''} | ${h.nombre || h.descripcion || ''}`)
        : [];

    const incluirCuentaCorrientePayload = !esAgenteNodos && !esAgenteExternoLibre && (agenteFinal === 'COBRANZA_COMPROBANTES' || agenteFinal === 'CUENTA_CORRIENTE');
    const incluirLogisticaPayload = !esAgenteNodos && !esAgenteExternoLibre && (agenteFinal === 'LOGISTICA_ENTREGAS' || agenteFinal === 'POST_ENTREGA' || agenteFinal === 'RECLAMO_DEVOLUCION');
    const incluirDatosBancariosPayload = !esAgenteNodos && !esAgenteExternoLibre && (agenteFinal === 'VENTAS_COTIZADOR' || agenteFinal === 'COBRANZA_COMPROBANTES' || agenteFinal === 'CUENTA_CORRIENTE' || agenteFinal === 'LOGISTICA_ENTREGAS');

    const ctxHorario = obtenerContextoHorarioArgentina();
    const payloadContexto = esAgenteNodos
        ? {
            carril_activo: carrilFinal,
            especialista_activo: agenteFinal,
            hora_local_argentina: `${ctxHorario.fechaHoraTxt} (${ctxHorario.franja} — saludo: "${ctxHorario.saludoObligatorio}")`,
            ya_hablamos_hoy: yaHablamosHoy,
            instruccion_operador_prioritaria: instClean || null,
            interlocutor: {
                nombre_o_negocio: clienteNombre || contactoNombre || 'Contacto',
                contacto_agenda: contactoNombre || null,
                apodo_confianza: apodoEfectivo || null,
                apodo_confirmado_por_martin: apodoConfirmadoClean || null,
                nota_trato: notaTratoClean || null,
                es_cliente_actual_lamda: Boolean(bunkerClienteId),
                es_telefono_compartido: esCompartidoReal
            },
            contexto_nodos_determinista: {
                etapa_actual: etapaNodosClean || 'INVITACION_INICIAL',
                perfil_sugerido: perfilNodosClean || (bunkerClienteId ? 'LOCALES' : 'VECINOS'),
                nota_nodos: notaNodosClean || null,
                motivo_deteccion: detNodos?.motivoDeteccion || '',
                evidencias_hilo: Array.isArray(detNodos?.evidencias) ? detNodos.evidencias : [],
                interlocutor_pidio_ver_ejemplo: Boolean(detNodos?.pideVerEjemplo),
                ya_es_gestor_de_nodo: nodoExistenteContacto ? {
                    nombre_marca: nodoExistenteContacto.nombre_marca,
                    slug: nodoExistenteContacto.slug,
                    url_tienda: nodoExistenteContacto.url_tienda
                } : null,
                tiendas_ejemplo_reales: (refsNodos || []).slice(0, 4).map(n => ({
                    nombre: n.nombre_marca,
                    perfil: n.perfil_operativo,
                    perfil_label: n.perfil_label,
                    url_oficial: n.url_tienda
                }))
            },
            historial_reciente_whatsapp: historialFormateado
        }
        : (esAgenteProspectoWeb
            ? {
                carril_activo: carrilFinal,
                especialista_activo: agenteFinal,
                hora_local_argentina: `${ctxHorario.fechaHoraTxt} (${ctxHorario.franja} — saludo: "${ctxHorario.saludoObligatorio}")`,
                ya_hablamos_hoy: yaHablamosHoy,
                instruccion_operador_prioritaria: instClean || null,
                interlocutor: {
                    nombre: contactoNombre || clienteNombre || 'Contacto',
                    apodo_confianza: apodoEfectivo || null,
                    nota_trato: notaTratoClean || null
                },
                contexto_web_prospecto: contextoWebProspecto || { consulta_web: null, prospecto_bunker: null },
                tiendas_activas_publicas: (refsNodos || []).slice(0, 4).map(n => ({
                    nombre: n.nombre_marca,
                    zona: n.barrio_zona || '',
                    url_oficial: n.url_tienda
                })),
                historial_reciente_whatsapp: historialFormateado
            }
            : (esAgenteExternoLibre
            ? {
                carril_activo: carrilFinal,
                especialista_activo: agenteFinal,
                categoria_contacto: String(categoriaContacto || '').trim().toUpperCase() || (agenteFinal === 'PROVEEDOR_COMPRAS' ? 'PROVEEDOR' : 'PERSONAL'),
                hora_local_argentina: `${ctxHorario.fechaHoraTxt} (${ctxHorario.franja} — saludo: "${ctxHorario.saludoObligatorio}")`,
                ya_hablamos_hoy: yaHablamosHoy,
                instruccion_operador_prioritaria: instClean || null,
                interlocutor: {
                    nombre_o_negocio: clienteNombre || contactoNombre || 'Contacto',
                    contacto_agenda: contactoNombre || null,
                    apodo_confianza: apodoEfectivo || null,
                    apodo_confirmado_por_martin: apodoConfirmadoClean || null,
                    nota_trato: notaTratoClean || null,
                    es_telefono_compartido: esCompartidoReal
                },
                comprobante_leido: comprobanteLeido || undefined,
                historial_reciente_whatsapp: historialFormateado
            }
            : {
                carril_activo: carrilFinal,
                especialista_activo: agenteFinal,
                hora_local_argentina: `${ctxHorario.fechaHoraTxt} (${ctxHorario.franja} — saludo: "${ctxHorario.saludoObligatorio}")`,
                ya_hablamos_hoy: yaHablamosHoy,
                instruccion_operador_prioritaria: instClean || null,
                cliente: {
                    razon_social: clienteNombre,
                    contacto_agenda: contactoNombre,
                    apodo_confianza: apodoEfectivo,
                    apodo_confirmado_por_martin: apodoConfirmadoClean || null,
                    nota_trato: notaTratoClean || null,
                    rol_operativo: rolNorm || 'SIN_DEFINIR',
                    cargo_agenda: contactoCargo || null,
                    es_telefono_compartido: esCompartidoReal,
                    es_prospecto_sin_ficha_bunker: !tieneFichaBunker,
                    tiene_cuenta_corriente_habilitada: echeqHabilitado,
                    otros_contactos_cliente: Array.isArray(otrosContactosCliente) && otrosContactosCliente.length > 0
                        ? otrosContactosCliente.slice(0, 6).map(c => ({ nombre: c.contacto_nombre || c.nombre || '', rol: c.rol_operativo || c.contacto_cargo || '' }))
                        : undefined,
                    dias_sin_compra: diasSinCompra,
                    tipo_acceso_portal: tieneFichaBunker ? tipoPortalNorm : 'SIN_FICHA_BUNKER',
                    aprobador_pedido_nombre: aprobadorClean || null,
                    link_portal_disponible: tieneFichaBunker && tipoPortalNorm !== 'ENCARGADO_ARMADOR_PENDIENTE' && Boolean(linkPortalCliente),
                    ya_ingreso_portal_anteriormente: tieneFichaBunker && tipoPortalNorm === 'TITULAR_ACTIVO'
                },
                cuenta_corriente_determinista: incluirCuentaCorrientePayload ? estadoCuentaDeterminista : undefined,
                contexto_logistico_determinista: incluirLogisticaPayload ? (contextoLogistico || {}) : undefined,
                politica_volumen_determinista: politicaVolumenDeterminista || { tiene_politica_volumen: false, leyenda_oficial: null },
                comprobante_leido: comprobanteLeido || undefined,
                datos_bancarios_lamda: incluirDatosBancariosPayload
                    ? { ...DATOS_BANCARIOS_LAMDA, echeq_habilitado: echeqHabilitado }
                    : undefined,
                articulos_habituales_cliente: habitualesLimpios.length > 0 ? habitualesLimpios : undefined,
                historial_reciente_whatsapp: historialFormateado,
                catalogo_bunker_codigo_nombre_kg_stock: catalogoComercialLimpio.length > 0 ? catalogoComercialLimpio : undefined
            }));

    const responseSchema = {
        type: 'OBJECT',
        properties: {
            situacion_dialogo: { type: 'STRING', description: 'Código breve de situación del chat' },
            titulo_intencion: { type: 'STRING', description: 'Título corto (máx 55 caracteres)' },
            explicacion_razonamiento: { type: 'STRING', description: 'Resumen breve (1 línea) para Martín de qué criterio aplicó el especialista' },
            modo_accion_sugerido: { type: 'STRING', description: 'Código del especialista o acción sugerida' },
            codigos_articulos_seleccionados: {
                type: 'ARRAY',
                items: { type: 'STRING' },
                description: 'Códigos exactos del catálogo para Burbuja 2 (vacío si no corresponde cotizar)'
            },
            codigos_articulos_pdf_sugeridos: {
                type: 'ARRAY',
                items: { type: 'STRING' },
                description: 'Códigos exactos sugeridos para PDF de precios (vacío si no aplica)'
            },
            sugerir_adjuntar_pdf: { type: 'BOOLEAN', description: 'true si conviene adjuntar PDF de lista de precios' },
            sugerir_adjuntar_pdf_cc: { type: 'BOOLEAN', description: 'true si conviene adjuntar PDF de Extracto de Cuenta Corriente' },
            habilitar_gestion_factura: { type: 'BOOLEAN', description: 'true si corresponde habilitar acceso directo a Gestionar Factura / NC' },
            conceptos_excluidos: {
                type: 'ARRAY',
                items: { type: 'STRING' },
                description: 'Productos o términos que el cliente aclaró que NO quiere'
            },
            burbuja1_dialogo: {
                type: 'STRING',
                description: 'Burbuja 1 corta y natural en estilo Martín (sin ¿/¡, sin palabra interés, sin precios inventados)'
            },
            tipo_burbuja2_determinista: {
                type: 'STRING',
                description: 'PRECIOS_SELECCIONADOS, LINK_PORTAL, LINK_SEGUIMIENTO_ORDEN, LINK_DEMO_NODO, SECUENCIA_OPERATIVA o VACIA'
            },
            burbuja2_pedagogica: {
                type: 'STRING',
                description: 'SOLO cuando tipo_burbuja2_determinista es SECUENCIA_OPERATIVA: 2 viñetas escaneables de Entrega y Pago (cero efectivo suelto en mano, Transferencia a lamda.ser.martin o Ensobrado previo por link), sin URLs inventadas. Vacío en el resto.'
            },
            perfil_nodo_demo_sugerido: {
                type: 'STRING',
                description: 'Solo cuando tipo_burbuja2_determinista es LINK_DEMO_NODO: VECINOS, REDES o LOCALES (vacío en el resto)'
            },
            burbuja3_cierre: {
                type: 'STRING',
                description: 'Cierre breve estilo Martín o pregunta de opciones cerradas (vacío si es SALUDO_PUNTUAL, NODOS_SEGUIMIENTO o mensaje único corto)'
            }
        },
        required: [
            'situacion_dialogo',
            'titulo_intencion',
            'explicacion_razonamiento',
            'modo_accion_sugerido',
            'codigos_articulos_seleccionados',
            'codigos_articulos_pdf_sugeridos',
            'sugerir_adjuntar_pdf',
            'sugerir_adjuntar_pdf_cc',
            'habilitar_gestion_factura',
            'conceptos_excluidos',
            'burbuja1_dialogo',
            'tipo_burbuja2_determinista',
            'burbuja2_pedagogica',
            'perfil_nodo_demo_sugerido',
            'burbuja3_cierre'
        ]
    };

    const rawJsonText = await invocarGemini25Flash({
        systemInstruction,
        parts: [{ text: JSON.stringify(payloadContexto) }],
        responseSchema,
        temperature: 0.3,
        timeoutMs: 36000,
        primaryTimeoutMs: 20000,
        fallbackTimeoutMs: 15000,
        preferirModeloRapido: true,
        maxOutputTokens: 900,
        moduloLedger: 'COMERCIAL_CRM',
        detalleLedger: `${carrilFinal} · ${agenteFinal}`
    });

    const parsed = JSON.parse(rawJsonText);

    // Clavijas deterministas por especialista (garantizan cumplimiento estricto de negocio)
    let tipoB2Final = String(parsed.tipo_burbuja2_determinista || 'VACIA').trim().toUpperCase();
    let b1Final = aplicarClavijasTextoDeterministaWa(parsed.burbuja1_dialogo || '')
        .replace(/https?:\/\/logistica\.lamdaser\.com\/tienda\//gi, 'https://tienda.lamdaser.com/tienda/')
        .replace(/\blogistica\.lamdaser\.com\/tienda\//gi, 'tienda.lamdaser.com/tienda/');
    let b3Final = aplicarClavijasTextoDeterministaWa(parsed.burbuja3_cierre || '')
        .replace(/https?:\/\/logistica\.lamdaser\.com\/tienda\//gi, 'https://tienda.lamdaser.com/tienda/')
        .replace(/\blogistica\.lamdaser\.com\/tienda\//gi, 'tienda.lamdaser.com/tienda/');
    let sugerirPdfFinal = Boolean(parsed.sugerir_adjuntar_pdf);
    let sugerirPdfCcFinal = Boolean(parsed.sugerir_adjuntar_pdf_cc);
    let habilitarGestionFacturaFinal = agenteFinal === 'RECLAMO_DEVOLUCION'
        || (Boolean(parsed.habilitar_gestion_factura) && /\b(nota\s+de\s+cr[eé]dito|nc\b|refactur|anular\s+factura|reclamo)\b/i.test(instClean));
    let codsSel = Array.isArray(parsed.codigos_articulos_seleccionados)
        ? parsed.codigos_articulos_seleccionados.map(c => String(c || '').trim()).filter(Boolean)
        : [];
    let codsPdf = Array.isArray(parsed.codigos_articulos_pdf_sugeridos)
        ? parsed.codigos_articulos_pdf_sugeridos.map(c => String(c || '').trim()).filter(Boolean)
        : [];
    let perfilNodoDemoFinal = '';
    let burbuja2DemoNodoTexto = '';
    let burbuja2PedagogicaFinal = '';

    if (esAgenteNodos) {
        // Aislamiento duro de Nodos: cero mezcla de precios mayoristas, PDFs de lista/CC ni Portal B2B
        codsSel = [];
        codsPdf = [];
        sugerirPdfFinal = false;
        sugerirPdfCcFinal = false;
        habilitarGestionFacturaFinal = false;

        const operadorPidióDemo = /\b(link|ejemplo|demo|tienda|paraiso|manso|moro|muestra|ver\s+como\s+queda|web)\b/i.test(instClean);
        const correspondeLinkDemo = tipoB2Final === 'LINK_DEMO_NODO' && (
            operadorPidióDemo
            || (agenteFinal === 'NODOS_RESPUESTA' && Boolean(detNodos?.pideVerEjemplo))
        );

        if (correspondeLinkDemo) {
            const perfilRaw = String(parsed.perfil_nodo_demo_sugerido || perfilNodosClean || 'VECINOS').trim().toUpperCase();
            perfilNodoDemoFinal = nodosCaptacionCrm.PERFILES_NODO_VALIDOS.has(perfilRaw) ? perfilRaw : (perfilNodosClean || 'VECINOS');
            // Solo forzar un slug si existe realmente entre las tiendas públicas activas (cero tiendas en modo_prueba)
            let slugForzado = '';
            const instNorm = String(instClean || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
            const matchRef = (refsNodos || []).find((n) => {
                const sNorm = String(n.slug || '').toLowerCase();
                const nomNorm = String(n.nombre_marca || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
                return (sNorm && instNorm.includes(sNorm)) || (nomNorm && instNorm.includes(nomNorm));
            });
            if (matchRef) {
                slugForzado = matchRef.slug;
                perfilNodoDemoFinal = matchRef.perfil_operativo || perfilNodoDemoFinal;
            }
            tipoB2Final = 'LINK_DEMO_NODO';
            burbuja2DemoNodoTexto = aplicarClavijasTextoDeterministaWa(
                nodosCaptacionCrm.formatearBurbuja2DemoNodo({
                    perfil: perfilNodoDemoFinal,
                    slug: slugForzado,
                    nodosReferencia: refsNodos
                })
            );
        } else {
            tipoB2Final = 'VACIA';
            perfilNodoDemoFinal = '';
            burbuja2DemoNodoTexto = '';
        }

        if (agenteFinal === 'NODOS_SEGUIMIENTO' && !instClean) {
            b3Final = '';
        }
    } else if (agenteFinal === 'SALUDO_PUNTUAL' && !instClean) {
        tipoB2Final = 'VACIA';
        b3Final = '';
        sugerirPdfFinal = false;
        sugerirPdfCcFinal = false;
        codsSel = [];
        codsPdf = [];
    } else if (agenteFinal === 'RECLAMO_DEVOLUCION') {
        habilitarGestionFacturaFinal = true;
        if (!instClean) {
            tipoB2Final = 'VACIA';
            sugerirPdfFinal = false;
            codsSel = [];
        }
    } else if (agenteFinal === 'CUENTA_CORRIENTE' && Number(estadoCuentaDeterminista?.saldo_total || 0) > 100) {
        sugerirPdfCcFinal = true;
    }

    // Blindaje determinista de link Portal por Rol (cero fugas de link titular hacia empleados, Nodos, prospectos o externos)
    if (esAgenteExternoLibre || esAgenteProspectoWeb) {
        tipoB2Final = 'VACIA';
        codsSel = [];
        codsPdf = [];
        sugerirPdfFinal = false;
        sugerirPdfCcFinal = false;
        habilitarGestionFacturaFinal = false;
        if (agenteFinal === 'LIBRE_NO_COMERCIAL' && !instClean) {
            b3Final = '';
        }
    } else if (!esAgenteNodos) {
        if (tipoB2Final === 'LINK_DEMO_NODO') {
            tipoB2Final = 'VACIA';
        }
        if (!tieneFichaBunker && (tipoB2Final === 'LINK_PORTAL' || tipoB2Final === 'LINK_SEGUIMIENTO_ORDEN')) {
            tipoB2Final = 'VACIA';
        }
        if (tipoPortalNorm === 'ENCARGADO_ARMADOR_PENDIENTE' && (tipoB2Final === 'LINK_PORTAL' || tipoB2Final === 'LINK_SEGUIMIENTO_ORDEN')) {
            tipoB2Final = 'VACIA';
        } else if (tipoPortalNorm === 'ENCARGADO_ARMADOR_PEDIDO' && tipoB2Final === 'LINK_SEGUIMIENTO_ORDEN') {
            tipoB2Final = 'VACIA';
        }
        if (tipoB2Final === 'SECUENCIA_OPERATIVA') {
            burbuja2PedagogicaFinal = aplicarClavijasTextoDeterministaWa(parsed.burbuja2_pedagogica || '')
                .replace(/https?:\/\/\S+/gi, '[link a enviar]')
                .trim();
            if (!burbuja2PedagogicaFinal) {
                tipoB2Final = 'VACIA';
            }
        }
    }

    const frenteUtilizadoFinal = esAgenteNodos
        ? 'NODOS'
        : (esAgenteProspectoWeb
            ? 'PROSPECTO_WEB'
            : (esAgenteExternoLibre ? (agenteFinal === 'PROVEEDOR_COMPRAS' ? 'PROVEEDOR' : 'PERSONAL') : 'MAYORISTA'));

    const resultadoBlindado = {
        usando_ia_real: true,
        modo_credencial: cred.modo,
        carril_utilizado: carrilFinal,
        agente_utilizado: agenteFinal,
        frente_utilizado: frenteUtilizadoFinal,
        tipo_acceso_portal: (esAgenteNodos || esAgenteExternoLibre)
            ? 'NO_APLICA_NODO'
            : (tieneFichaBunker ? tipoPortalNorm : 'SIN_FICHA_BUNKER'),
        _usage: _ultimoUsageGemini || null,
        situacion_dialogo: String(parsed.situacion_dialogo || agenteFinal).trim(),
        titulo_intencion: aplicarClavijasTextoDeterministaWa(parsed.titulo_intencion || ''),
        explicacion_razonamiento: aplicarClavijasTextoDeterministaWa(parsed.explicacion_razonamiento || ''),
        modo_accion_sugerido: String(parsed.modo_accion_sugerido || agenteFinal).trim(),
        codigos_articulos_seleccionados: codsSel,
        codigos_articulos_pdf_sugeridos: codsPdf,
        sugerir_adjuntar_pdf: sugerirPdfFinal,
        sugerir_adjuntar_pdf_cc: sugerirPdfCcFinal,
        habilitar_gestion_factura: habilitarGestionFacturaFinal,
        conceptos_excluidos: Array.isArray(parsed.conceptos_excluidos)
            ? parsed.conceptos_excluidos.map(c => String(c || '').trim().toLowerCase()).filter(Boolean)
            : [],
        burbuja1_dialogo: b1Final,
        tipo_burbuja2_determinista: tipoB2Final,
        burbuja2_pedagogica: burbuja2PedagogicaFinal,
        perfil_nodo_demo_sugerido: perfilNodoDemoFinal,
        burbuja2_demo_nodo_texto: burbuja2DemoNodoTexto,
        burbuja3_cierre: b3Final,
        contexto_nodos_detectado: detNodos ? {
            es_frente_nodos: Boolean(detNodos.esFrenteNodos),
            en_seguimiento_nodos: Boolean(detNodos.enSeguimientoNodos),
            etapa_inferida: detNodos.etapaInferida,
            perfil_inferido: detNodos.perfilInferido,
            motivo_deteccion: detNodos.motivoDeteccion,
            cede_a_mayorista_por_ultimo_entrante: Boolean(detNodos.cedeAMayoristaPorUltimoEntrante)
        } : null
    };

    _cacheRazonamientoHibrido.set(cacheKey, { ts: Date.now(), data: resultadoBlindado });
    return resultadoBlindado;
}

module.exports = {
    CARRILES_AGENTES_WA,
    AGENTES_NODOS_SET,
    AGENTES_EXTERNOS_LIBRES_SET,
    esAgenteEspecialistaNodos,
    esAgenteExternoNoB2B,
    DATOS_BANCARIOS_LAMDA,
    VERDADES_OPERATIVAS_LAMDA,
    obtenerModoCredencialGemini,
    aplicarThinkingBudgetCeroSiFlash,
    aplicarClavijasTextoDeterministaWa,
    transcribirAudioOggConGemini,
    leerComprobanteImagenConGemini,
    resolverCarrilYAgenteEspecialista,
    construirPromptEspecialistaWa,
    razonarAsistenciaHibridaClienteWa
};
