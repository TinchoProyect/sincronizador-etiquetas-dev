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
const whatsappIdentidadHelper = require('../shared/whatsappIdentidadHelper');

const VERSION_REGLAS_ASISTENTE_WA = 7;

/**
 * Recorta saludos iniciales repetidos ("Buenas tardes Maira. ", "Hola Juan, ", "Buen día! ")
 * cuando ya hablamos hoy con el interlocutor y el operador no pidió saludar.
 */
function quitarSaludoRepetidoSiYaHablamosHoy(texto) {
    const raw = String(texto || '').trim();
    if (!raw) return raw;
    const m = raw.match(/^(?:(?:hola|buen\s+d[ií]a|buenos\s+d[ií]as|buenas(?:\s+tardes|\s+noches)?)(?:\s+[A-ZÁÉÍÓÚÜÑ][a-záéíóúüñ]{2,18})?[\s,!.:;-]+)+/i);
    if (!m || !m[0]) return raw;
    const resto = raw.slice(m[0].length).trim();
    if (resto.length < 12) return raw;
    // Evitar recortar si el saludo era parte de una pregunta de "cómo estás" que quedó truncada
    if (/^(?:c[oó]mo\s+(?:est[aá]s|and[aá]s)|todo\s+bien)/i.test(resto)) {
        const m2 = resto.match(/^(?:c[oó]mo\s+(?:est[aá]s|and[aá]s)|todo\s+bien(?:\s+vos)?)[\s,.!?;:-]+/i);
        if (m2 && m2[0]) {
            const resto2 = resto.slice(m2[0].length).trim();
            if (resto2.length >= 12) {
                return resto2.charAt(0).toUpperCase() + resto2.slice(1);
            }
        }
        return raw;
    }
    return resto.charAt(0).toUpperCase() + resto.slice(1);
}

let _vertexAuthClient = null;
let _ultimoUsageGemini = null;
const _cacheRazonamientoHibrido = new Map();

function invalidarCacheRazonamientoWa(filtro = null) {
    if (!filtro) {
        const prev = _cacheRazonamientoHibrido.size;
        _cacheRazonamientoHibrido.clear();
        return prev;
    }
    const fStr = String(filtro).trim().toLowerCase();
    let borrados = 0;
    for (const k of _cacheRazonamientoHibrido.keys()) {
        if (String(k).toLowerCase().includes(fStr)) {
            _cacheRazonamientoHibrido.delete(k);
            borrados++;
        }
    }
    return borrados;
}

const CARRILES_AGENTES_WA = {
    ENTRANTE: [
        'RECEPCION_TRIAGE_INICIAL',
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
        'SEGUIMIENTO_HABITUAL',
        'REACTIVACION_PORTAL',
        'POST_ENTREGA',
        'SALUDO_PUNTUAL',
        'NODOS_SEGUIMIENTO'
    ]
};

const CIRCUITOS_TRIAGE_VALIDOS = new Set([
    'INDETERMINADO',
    'PROSPECTO_B2B',
    'PROSPECTO_NODO',
    'PROVEEDOR',
    'CONSULTA_MINORISTA',
    'PERSONAL',
    'IGNORADO_BOT'
]);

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
    'VERDADES OPERATIVAS DURAS DE LAMDA (CUMPLIMIENTO OBLIGATORIO — TONO CALIDO, SOBRIO, RESPETUOSO Y CERO SERMONEO):',
    '1) DEPOSITO LOGISTICO (19 Y 40) — SIN LOCAL NI MOSTRADOR AL PUBLICO:',
    '   * PROHIBIDO usar la palabra "cerrado" o "a puertas cerradas" (suena a fuera de uso o de vacaciones). Deci siempre "deposito logistico" y aclara que "no es local al publico ni tiene mostrador con horario fijo".',
    '   * PROHIBIDO usar frases de relleno o chabacanas como "para evitarle un viaje en vano", "asi no te haces un viaje al pedo", "de gusto", "boludo", "quilombo" o similares.',
    '   * Consulta fria/general ("donde estan para pasar a ver o comprar?", "tienen local?"): no dar direccion comercial ni invitar a pasar a ver; aclarar en 1 frase corta que trabajo con deposito logistico sin local ni atencion al publico.',
    '   * Si consulta por retiro de su pedido o menciona la esquina ("por donde paso a buscarlo?", "estan en 19 y 41?"): aclarar con calidez que en 19 y 40 (no 41) funciona unicamente nuestro deposito logistico (no es local al publico ni tiene mostrador con horario fijo).',
    '2) ENTREGA VS. RETIRO (ORDEN PRIMERO): Siempre primero se confirma y prepara la orden. La via principal es la entrega directa en el punto que indique el cliente (le mandamos link de Punto de Entrega). Retirar por puerta de deposito en 19 y 40 es solo excepcion sobre orden ya preparada, coordinando previamente dia y horario puntual.',
    '3) POLITICA ESTRICTA DE PAGO = CERO EFECTIVO SUELTO EN MANO (CONCISO EN VINETAS):',
    '   * Regla definitiva e innegociable: NO recibimos efectivo suelto en mano bajo ninguna modalidad (ni en reparto ni si retira en puerta).',
    '   * En explicaciones/vinetas cortas prioriza redaccion concisa: Transferencia (Alias lamda.ser.martin) o Efectivo mediante Ensobrado anunciado previamente por link (intercambio directo de pedido contra sobre cerrado listo sin conteo en puerta; recibo tras validacion).',
    '   * Menciona Deposito por cajero 24 hs (Banco Galicia CTA 4007844-1 373-4) o eCheq (UNICAMENTE si datos_bancarios_lamda.echeq_habilitado === true; si es false PROHIBIDO ofrecer eCheq) solo cuando aplique al perfil del cliente o lo consulte, sin recargar mensajes escaneables.',
    '4) SECUENCIA VERTICAL PEDAGOGICA (tipo_burbuja2_determinista = "SECUENCIA_OPERATIVA"): Ante dudas de retiro ("por donde paso", "19 y...", "horario", "te pago en el momento/al retirar") o pedido del operador, dividi la explicacion en 3 globos cortos seguidos y verticales (NUNCA un bloque largo en Burbuja 1):',
    '   * burbuja1_dialogo (1-2 lineas): calidez + aclaracion sobria de que en 19 y 40 funciona unicamente nuestro deposito logistico (sin local al publico ni mostrador fijo).',
    '   * burbuja2_pedagogica (2 vinetas cortas y escaneables): "• *Entrega:*" entrega directa donde indique (por link) vs. retiro en 19 y 40 solo coordinando dia/horario antes; "• *Pago:*" cero efectivo suelto en mano bajo ninguna modalidad, unicamente Transferencia (lamda.ser.martin) o Efectivo con Ensobrado anunciado previamente por link. Sin precios ni URLs inventadas.',
    '   * burbuja3_cierre (1-2 lineas): pregunta cortita de opciones cerradas para destrabar ya mismo (si prefiere envio a su direccion o coordinar horario puntual en 19 y 40, y si prefiere transferencia o sobre).'
].join('\n');

function obtenerContextoHorarioArgentina(ahoraMs = null) {
    const ahora = ahoraMs ? new Date(ahoraMs) : new Date();
    let horaAr = ahora.getHours();
    let fechaHoraTxt = ahora.toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
    let ymdAr = '';
    try {
        const parts = new Intl.DateTimeFormat('es-AR', {
            timeZone: 'America/Argentina/Buenos_Aires',
            hour: 'numeric',
            hour12: false
        }).formatToParts(ahora);
        const hPart = parts.find(p => p.type === 'hour');
        if (hPart) horaAr = parseInt(hPart.value, 10) % 24;
        ymdAr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(ahora);
    } catch (_) {}
    const franja = horaAr < 13 ? 'MAÑANA' : (horaAr < 20 ? 'TARDE' : 'NOCHE');
    const saludoObligatorio = horaAr < 13 ? 'buen día' : (horaAr < 20 ? 'buenas tardes' : 'buenas noches');
    return { horaAr, franja, saludoObligatorio, fechaHoraTxt, ymdAr };
}

/**
 * Calcula de forma determinista ($0 IA) cuánto tiempo pasó desde el último mensaje entrante
 * del contacto en hora de Argentina, y qué formatos envió (texto, audio transcrito/sin transcribir, archivo/imagen).
 */
function calcularContextoTemporalRecepcionWa({ mensajesRecientes = [], ahoraMs = null } = {}) {
    const refMs = Number.isFinite(Number(ahoraMs)) && Number(ahoraMs) > 0 ? Number(ahoraMs) : Date.now();
    const ctxAhora = obtenerContextoHorarioArgentina(refMs);
    const msgs = Array.isArray(mensajesRecientes) ? mensajesRecientes : [];
    const entrantes = msgs.filter(m => m && !m.from_me);
    const ultimoEntrante = entrantes.length > 0 ? entrantes[entrantes.length - 1] : null;

    // Bloque entrante más reciente (msgs consecutivos del contacto sin respuesta nuestra intermedia)
    const bloqueEntrante = [];
    for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i];
        if (!m) continue;
        if (m.from_me) break;
        bloqueEntrante.unshift(m);
    }
    const primerBloque = bloqueEntrante.length > 0 ? bloqueEntrante[0] : ultimoEntrante;
    const parseFechaMs = (m) => {
        const raw = m?.fecha_mensaje || m?.creado_en || m?.fecha || null;
        if (!raw) return 0;
        const ts = new Date(raw).getTime();
        return Number.isFinite(ts) ? ts : 0;
    };
    const ultEntMs = parseFechaMs(ultimoEntrante);
    const priEntMs = parseFechaMs(primerBloque) || ultEntMs;

    let minutosTranscurridos = 0;
    let horasTranscurridas = 0;
    let diasCalendarioDif = 0;
    let tramoDemora = 'EN_VIVO_INMEDIATO';
    let descripcionDemora = 'escribió recién';
    let franjaEnvioContacto = ctxAhora.franja;

    if (ultEntMs > 0) {
        const diffMs = Math.max(0, refMs - ultEntMs);
        minutosTranscurridos = Math.round(diffMs / 60000);
        horasTranscurridas = Number((diffMs / 3600000).toFixed(1));

        const ctxEnvio = obtenerContextoHorarioArgentina(ultEntMs);
        franjaEnvioContacto = ctxEnvio.franja;

        if (ctxAhora.ymdAr && ctxEnvio.ymdAr) {
            const msHoyMed = new Date(`${ctxAhora.ymdAr}T12:00:00Z`).getTime();
            const msEnvMed = new Date(`${ctxEnvio.ymdAr}T12:00:00Z`).getTime();
            diasCalendarioDif = Math.max(0, Math.round((msHoyMed - msEnvMed) / 86400000));
        } else {
            diasCalendarioDif = Math.floor(diffMs / 86400000);
        }

        if (diasCalendarioDif >= 2) {
            tramoDemora = 'DEMORA_VARIOS_DIAS';
            descripcionDemora = `escribió hace ${diasCalendarioDif} días`;
        } else if (diasCalendarioDif === 1) {
            tramoDemora = 'DIA_SIGUIENTE';
            descripcionDemora = `escribió ayer a la ${ctxEnvio.franja.toLowerCase()} (hace ~${Math.max(1, Math.round(horasTranscurridas))} h)`;
        } else if (minutosTranscurridos > 30) {
            tramoDemora = 'MISMO_DIA_HORAS_DESPUES';
            descripcionDemora = horasTranscurridas >= 1
                ? `escribió hoy hace ~${Math.round(horasTranscurridas)} h`
                : `escribió hoy hace ${minutosTranscurridos} min`;
        } else {
            tramoDemora = 'EN_VIVO_INMEDIATO';
            descripcionDemora = minutosTranscurridos <= 2 ? 'acaba de escribir' : `escribió hace ${minutosTranscurridos} min`;
        }
    }

    const tieneAudioSinTranscribir = bloqueEntrante.some(m => {
        const tipo = String(m.tipo_mensaje || '').toLowerCase();
        const cuerpo = String(m.cuerpo || '').trim();
        return (tipo === 'ptt' || tipo === 'audio') && (!cuerpo || cuerpo === '🎤 Mensaje de audio');
    });
    const tieneAudioTranscrito = bloqueEntrante.some(m => {
        const tipo = String(m.tipo_mensaje || '').toLowerCase();
        const cuerpo = String(m.cuerpo || '').trim();
        return (tipo === 'ptt' || tipo === 'audio') && cuerpo.length > 0 && cuerpo !== '🎤 Mensaje de audio';
    });
    const adjuntos = bloqueEntrante
        .map(m => String(m.media_filename || '').trim())
        .filter(Boolean);
    const tieneImagen = bloqueEntrante.some(m => String(m.tipo_mensaje || '').toLowerCase() === 'image' || String(m.cuerpo || '').trim().startsWith('📷'));

    return {
        ahora_argentina: ctxAhora.fechaHoraTxt,
        franja_actual: ctxAhora.franja,
        saludo_obligatorio: ctxAhora.saludoObligatorio,
        franja_envio_contacto: franjaEnvioContacto,
        ultimo_entrante_at: ultEntMs > 0 ? new Date(ultEntMs).toISOString() : null,
        primer_entrante_bloque_at: priEntMs > 0 ? new Date(priEntMs).toISOString() : null,
        minutos_transcurridos: minutosTranscurridos,
        horas_transcurridas: horasTranscurridas,
        dias_calendario_dif: diasCalendarioDif,
        tramo_demora: tramoDemora,
        descripcion_demora: descripcionDemora,
        cantidad_entrantes_previos: entrantes.length,
        ya_respondio_martin_antes: msgs.some(m => m && m.from_me),
        tiene_audio_sin_transcribir: tieneAudioSinTranscribir,
        tiene_audio_transcrito: tieneAudioTranscrito,
        tiene_imagen: tieneImagen,
        adjuntos
    };
}

/**
 * Clavija determinista específica de la voz auténtica de Martín para recepción inicial:
 * - Aplica todas las clavijas base (sin ¿/¡, financiación, saludo acorde a hora AR)
 * - Elimina dos puntos ":" artificiales fuera de horas (12:30) y URLs (https://)
 * - Corrige deslices plurales corporativos a 1ra persona singular
 */
function aplicarClavijasVozMartinRecepcionWa(texto) {
    let out = aplicarClavijasTextoDeterministaWa(texto);
    if (!out) return '';

    // Proteger URLs y horas (HH:MM) antes de quitar ":" artificiales
    const protegidos = [];
    out = out.replace(/https?:\/\/\S+|\b\d{1,2}:\d{2}\b/gi, (m) => {
        const idx = protegidos.push(m) - 1;
        return `__PROT_${idx}__`;
    });

    // Reemplazar ":" conversacionales por puntuación natural
    out = out
        .replace(/\s*:\s*(?=[A-ZÁÉÍÓÚÜÑ])/g, '. ')
        .replace(/\s*:\s*/g, ', ')
        .replace(/,\s*\./g, '.')
        .replace(/\.\s*\./g, '.');

    // Restaurar URLs y horas protegidas
    out = out.replace(/__PROT_(\d+)__/g, (_, idx) => protegidos[Number(idx)] || '');

    // Guardrail 1ra persona singular (evitar plural institucional frío)
    out = out
        .replace(/\bnos\s+dedicamos\b/gi, 'me dedico')
        .replace(/\bfuncionamos\s+como\b/gi, 'trabajo con')
        .replace(/\bsomos\s+mayoristas\b/gi, 'trabajo por mayor')
        .replace(/\btrabajamos\s+por\s+mayor\b/gi, 'trabajo por mayor')
        .replace(/\bvendemos\s+por\s+mayor\b/gi, 'vendo por mayor')
        .replace(/\bmanejamos\s+por\s+mayor\b/gi, 'manejo por mayor')
        .replace(/\bcontamos\s+con\b/gi, 'tengo')
        .replace(/\s{2,}/g, ' ')
        .trim();

    return out;
}

const REGLA_NAVAJA_Y_PINGPONG_WA = [
    'REGLA DE LA NAVAJA Y CONVERSACIÓN ESCALONADA (OBLIGATORIA EN TODAS LAS OPCIONES):',
    '- MEDIDA DE ORO DE MARTÍN: Cualquier palabra o frase que, si no está, el WhatsApp se entiende igual, NO TIENE QUE ESTAR. El mensaje debe ser siempre cortito, muy corto y directo.',
    '- CERO PREÁMBULOS Y MULETILLAS: Prohibido escribir "me contacto para...", "te escribo cortito por si...", "quería comentarte que...", "te comento que...", "te cuento que...", "excelente noticia", "espero que andes muy bien", "te paso a contar". Arrancá directo en el saludo + el punto.',
    '- CERO CIERRES DE RELLENO: Prohibido agregar "cualquier cosa estamos atentos", "quedamos atentos por cualquier cosa", "quedamos a disposición", "quedo a la espera", "cualquier duda escribime por acá". El mensaje termina seco en la pregunta concreta o en el dato.',
    '- PING-PONG HUMANO (1 TURNO = 1 PASO): En WhatsApp real la gente escribe pocas palabras. No vuelques un folleto ni expliques todo de golpe. Priorizá en la Opción 1 (recomendada=true) una respuesta muy corta (1 a 2 líneas) que invite al ida y vuelta.',
    '- OPCIONES TÁCTICAS ("opciones_respuesta"): Devolvé SIEMPRE entre 2 y 3 opciones genuinamente distintas en ángulo o profundidad. Asigná etiquetas cortas claras ("etiqueta_corta", máx. 26 caracteres) para que Martín elija en 1 clic.'
].join('\n');

/**
 * Poda determinista de aperturas y cierres de compromiso/relleno y espacios redundantes.
 * Nunca recorta si al hacerlo el mensaje quedaría vacío (< 8 caracteres).
 */
function podarRellenoConversacionalWa(texto) {
    let s = String(texto || '').trim();
    if (!s) return '';

    const regexAperturaRelleno = /^(?:(?:Excelente(?:\s+noticia)?|Genial|Buen[ií]simo|Perfecto)[!.,]\s+)?(?:Te\s+(?:comento|cuento|escribo\s+para\s+contarte)\s+que\s+|Quer[ií]a\s+(?:comentarte|contarte|avisarte)\s+que\s+|Para\s+avanzar,?\s+)/i;
    const mIni = s.match(regexAperturaRelleno);
    if (mIni && s.slice(mIni[0].length).trim().length >= 12) {
        const resto = s.slice(mIni[0].length).trim();
        s = resto.charAt(0).toUpperCase() + resto.slice(1);
    }

    const regexCierreRelleno = /(?:\r?\n|\s+)(?:Cualquier\s+(?:cos(?:a|ita)|duda|consulta)\s+(?:estamos\s+atent[oa]s?|quedamos\s+atent[oa]s?|escribime(?:\s+por\s+ac[aá])?|avisame(?:\s+por\s+ac[aá])?|estamos\s+a\s+disposici[oó]n)|(?:Estoy|Quedo|Quedamos|Estamos)\s+atent[oa]s?(?:\s+(?:por|ante)\s+cualquier\s+(?:cosa|duda|consulta))?|(?:Estoy|Quedo|Quedamos|Estamos)\s+a\s+la\s+espera(?:\s+(?:por\s+si|de\s+tu|de\s+lo\s+que|por\s+cualquier|si\s+sum[aá]s)[^.!?\n]*)?|(?:Quedo|Quedamos|Estamos)\s+a\s+(?:tu|su|entera)?\s*disposici[oó]n(?:\s+(?:por|para)\s+cualquier\s+(?:cosa|duda|consulta))?|Avisame\s+cualquier\s+(?:cosa|duda|consulta)(?:\s+que\s+tengas)?)[.!]*$/i;

    for (let i = 0; i < 2; i++) {
        const m = s.match(regexCierreRelleno);
        if (m && s.slice(0, m.index).trim().length >= 8) {
            s = s.slice(0, m.index).trim();
        } else {
            break;
        }
    }
    return s.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Helper determinista de políticas comerciales y calendario para prospectos B2B.
 * Detecta zona (Los Hornos incluso por esquina 131-167 x 52-90, Gran La Plata o Exterior),
 * alertas de feriados de jueves (ej. 01/01 Año Nuevo / 25/12 Navidad) y etapa de calificación.
 */
function construirContextoPoliticaProspectoB2B({
    ahoraMs = null,
    historialTexto = '',
    mensajesRecientes = [],
    contextoWebProspecto = null,
    triagePrevio = null,
    urlAltaPersonalizada = ''
} = {}) {
    const ahora = ahoraMs ? new Date(ahoraMs) : new Date();
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Argentina/Buenos_Aires',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(ahora);
    const getP = (t) => Number((parts.find(p => p.type === t) || {}).value || 0);
    const yNow = getP('year');
    const mNow = getP('month');
    const dNow = getP('day');
    const fechaArUtc = new Date(Date.UTC(yNow, mNow - 1, dNow));
    const dowAr = fechaArUtc.getUTCDay(); // 0=dom .. 4=jue .. 6=sab

    // Próximo jueves en calendario AR (0 si hoy es jueves)
    const diffJueves = (4 - dowAr + 7) % 7;
    const proxJueves = new Date(fechaArUtc.getTime() + diffJueves * 86400000);
    const jMes = proxJueves.getUTCMonth() + 1;
    const jDia = proxJueves.getUTCDate();
    const jStr = `${String(jDia).padStart(2, '0')}/${String(jMes).padStart(2, '0')}`;

    const feriadosFijos = {
        '01/01': 'Año Nuevo',
        '31/12': 'fin de año',
        '25/12': 'Navidad',
        '24/12': 'víspera de Navidad',
        '01/05': 'el Día del Trabajador',
        '25/05': 'el 25 de Mayo',
        '20/06': 'el feriado del 20 de junio',
        '09/07': 'el 9 de Julio',
        '08/12': 'el feriado del 8 de diciembre'
    };
    const nombreFeriadoJueves = feriadosFijos[jStr] || '';
    const notaCalendarioJueves = nombreFeriadoJueves
        ? `esta semana coordinamos por ${nombreFeriadoJueves}`
        : '';

    const textoUnificado = [
        historialTexto || '',
        contextoWebProspecto?.consulta_web?.mensaje || '',
        triagePrevio?.zona_o_localidad || '',
        triagePrevio?.comercio_o_empresa || '',
        triagePrevio?.intencion_resumen || ''
    ].join(' ').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

    // Detectar esquinas numéricas en cuadrícula de Los Hornos (calles 131..167 x 52..90)
    let esquinaLosHornos = '';
    const mEsquina = textoUnificado.match(/\b(\d{2,3})\s*(?:y|esq\.?|esquina|con)\s*(\d{2,3})\b/g) || [];
    for (const frag of mEsquina) {
        const nums = frag.match(/\d{2,3}/g) || [];
        if (nums.length === 2) {
            const a = Number(nums[0]);
            const b = Number(nums[1]);
            const esLH = (a >= 131 && a <= 167 && b >= 52 && b <= 90)
                || (b >= 131 && b <= 167 && a >= 52 && a <= 90);
            if (esLH) {
                esquinaLosHornos = `${a} y ${b}`;
                break;
            }
        }
    }

    const mencionaLosHornos = /\blos\s+hornos\b/.test(textoUnificado) || Boolean(esquinaLosHornos);
    const mencionaGranLaPlata = /\b(la\s+plata|tolosa|ringuelet|gonnet|city\s+bell|villa\s+elisa|villa\s+elvira|berisso|ensenada|olmos|romero|altos\s+de\s+san\s+lorenzo|abasto|gorina|hernandez)\b/.test(textoUnificado);
    const mencionaFueraGlp = /\b(caba|capital\s+federal|buenos\s+aires|avellaneda|quilmes|lomas|lanus|moron|tigre|rosario|cordoba|mendoza|mar\s+del\s+plata|bahia\s+blanca|tandil|olavarria|interior|envio\s+al\s+interior|expreso|comisionista)\b/.test(textoUnificado) && !mencionaGranLaPlata && !mencionaLosHornos;

    let zonaDetectada = 'SIN_ZONA';
    let reglaReparto = 'Entrego semanalmente en La Plata y Gran La Plata; fuera de la zona coordinamos transporte.';
    if (mencionaLosHornos) {
        zonaDetectada = 'LOS_HORNOS';
        reglaReparto = notaCalendarioJueves
            ? `A Los Hornos voy todas las semanas (los jueves; ${notaCalendarioJueves}).`
            : 'A Los Hornos voy todas las semanas, los jueves.';
    } else if (mencionaGranLaPlata) {
        zonaDetectada = 'GRAN_LA_PLATA';
        reglaReparto = 'Entrego todas las semanas en el local (no fijar un día exacto salvo Los Hornos).';
    } else if (mencionaFueraGlp) {
        zonaDetectada = 'FUERA_GLP';
        reglaReparto = 'Fuera de Gran La Plata coordinamos envío o transporte según localidad.';
    }

    const sgWeb = String(contextoWebProspecto?.consulta_web?.subgrupo_comercial || '').trim().toUpperCase();
    const circPrev = String(triagePrevio?.circuito_confirmado || triagePrevio?.circuito_sugerido || '').trim().toUpperCase();
    const diceSinCuit = /\b(no\s+tengo\s+cuit|todav[ií]a\s+no\s+tengo\s+cuit|sin\s+cuit|a[uú]n\s+no\s+tengo\s+cuit|estoy\s+tramitando\s+el\s+cuit|no\s+saqu[eé]\s+cuit)\b/.test(textoUnificado);
    const esB2BConfirmado = sgWeb === 'MAYORISTA_B2B'
        || circPrev === 'PROSPECTO_B2B'
        || /\b(dietetica|dieteticas|abrir\s+un\s+local|mi\s+local|panaderia|pasteleria|reposteria|heladeria|autoservicio|almacen|kiosco|maxikiosco|gastronomia|restaurante|restaurant|resto|bar|cafeteria|catering|hotel|pizzeria|cocina|rotiseria|bodegon|elaborador|fabrica|mayorista|por\s+mayor|en\s+cantidad|a\s+granel|comercio|negocio)\b/.test(textoUnificado);

    let etapaCalificacion = 'SIN_CALIFICAR_AUN';
    if (diceSinCuit) {
        etapaCalificacion = 'B2B_SIN_CUIT_OBJECION';
    } else if (esB2BConfirmado && zonaDetectada !== 'SIN_ZONA') {
        etapaCalificacion = 'B2B_CALIFICADO_CON_ZONA';
    } else if (esB2BConfirmado) {
        etapaCalificacion = 'B2B_FALTA_ZONA';
    }

    const arrMsgs = Array.isArray(mensajesRecientes) ? mensajesRecientes : [];
    const ultMsg = arrMsgs.length > 0 ? arrMsgs[arrMsgs.length - 1] : null;
    const ultimoFueEsperaMartin = Boolean(
        ultMsg && ultMsg.from_me === true &&
        /\b(dame\s+un\s+(?:minuto|segundo|ratito|momento)|aguantame|esperame|ah[ií]\s+(?:te\s+paso|me\s+fijo|te\s+mando)|ya\s+te\s+(?:paso|mando|digo))\b/i.test(String(ultMsg.cuerpo || ''))
    );

    const urlAltaFinal = String(urlAltaPersonalizada || '').trim() || 'https://portal.lamdaser.com/?alta=1';

    return {
        etapa_calificacion: etapaCalificacion,
        es_b2b_confirmado: esB2BConfirmado,
        dice_sin_cuit: diceSinCuit,
        zona_detectada: zonaDetectada,
        esquina_los_hornos: esquinaLosHornos || null,
        proximo_jueves_fecha: jStr,
        nota_calendario_jueves: notaCalendarioJueves || null,
        regla_reparto_exacta: reglaReparto,
        url_alta_b2b: urlAltaFinal,
        ultimo_fue_espera_martin: ultimoFueEsperaMartin
    };
}

/**
 * Calcula de forma 100% determinista ($0 IA) la cadencia real de compra y etapa del vínculo
 * a partir de las fechas distintas de pedidos reales del cliente.
 */
function construirPerfilCadenciaDeterminista({
    totalFechasCompra = 0,
    ultimasFechasYmd = [],
    diasSinCompra = null,
    hoyYmd = null
} = {}) {
    const fechasLimpias = Array.from(new Set(
        (Array.isArray(ultimasFechasYmd) ? ultimasFechasYmd : [])
            .map(f => String(f || '').trim().slice(0, 10))
            .filter(f => /^\d{4}-\d{2}-\d{2}$/.test(f))
    )).sort().reverse();

    const total = Math.max(Number(totalFechasCompra || 0), fechasLimpias.length);
    const refHoyStr = (hoyYmd && /^\d{4}-\d{2}-\d{2}$/.test(String(hoyYmd).trim()))
        ? String(hoyYmd).trim()
        : new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
    const msHoy = new Date(`${refHoyStr}T12:00:00Z`).getTime();

    let diasUltima = (diasSinCompra !== null && diasSinCompra !== undefined && Number.isFinite(Number(diasSinCompra)))
        ? Math.max(0, Math.round(Number(diasSinCompra)))
        : null;
    if (fechasLimpias.length > 0) {
        const msUlt = new Date(`${fechasLimpias[0]}T12:00:00Z`).getTime();
        if (Number.isFinite(msUlt)) {
            diasUltima = Math.max(0, Math.round((msHoy - msUlt) / 86400000));
        }
    }

    let intervaloMedianoDias = null;
    if (fechasLimpias.length >= 2) {
        const gaps = [];
        for (let i = 0; i < fechasLimpias.length - 1; i++) {
            const dA = new Date(`${fechasLimpias[i]}T12:00:00Z`).getTime();
            const dB = new Date(`${fechasLimpias[i + 1]}T12:00:00Z`).getTime();
            const gap = Math.round((dA - dB) / 86400000);
            if (Number.isFinite(gap) && gap >= 1 && gap <= 180) {
                gaps.push(gap);
            }
        }
        if (gaps.length > 0) {
            gaps.sort((a, b) => a - b);
            const mid = Math.floor(gaps.length / 2);
            intervaloMedianoDias = gaps.length % 2 === 1
                ? gaps[mid]
                : Math.round((gaps[mid - 1] + gaps[mid]) / 2);
        }
    }

    let frecuenciaVinculo = 'SIN_COMPRAS_REGISTRADAS';
    if (total === 0) {
        frecuenciaVinculo = 'SIN_COMPRAS_REGISTRADAS';
    } else if (total <= 2) {
        frecuenciaVinculo = 'NUEVO_PRIMERAS_COMPRAS';
    } else if (intervaloMedianoDias !== null && intervaloMedianoDias <= 10) {
        frecuenciaVinculo = 'HABITUAL_SEMANAL';
    } else if (intervaloMedianoDias !== null && intervaloMedianoDias <= 21) {
        frecuenciaVinculo = 'HABITUAL_QUINCENAL';
    } else if (intervaloMedianoDias !== null && intervaloMedianoDias <= 38) {
        frecuenciaVinculo = 'HABITUAL_MENSUAL';
    } else {
        frecuenciaVinculo = 'OCASIONAL';
    }

    const esHabitual = ['HABITUAL_SEMANAL', 'HABITUAL_QUINCENAL', 'HABITUAL_MENSUAL'].includes(frecuenciaVinculo);
    let momentoCiclo = 'SIN_HISTORIAL';
    if (diasUltima !== null) {
        const umbralReactivacion = intervaloMedianoDias
            ? Math.max(31, Math.round(intervaloMedianoDias * 1.9))
            : 31;
        if (diasUltima >= umbralReactivacion) {
            momentoCiclo = 'DORMIDO_REACTIVAR';
        } else if (intervaloMedianoDias && diasUltima >= Math.max(5, Math.round(intervaloMedianoDias * 0.8))) {
            momentoCiclo = 'EN_VENTANA_REPOSICION';
        } else {
            momentoCiclo = 'RECIENTE_EN_CICLO';
        }
    }

    const etiquetasCortas = {
        SIN_COMPRAS_REGISTRADAS: 'Sin compras aún',
        NUEVO_PRIMERAS_COMPRAS: `Cuenta nueva (${total} ${total === 1 ? 'compra' : 'compras'})`,
        HABITUAL_SEMANAL: `Semanal (~${intervaloMedianoDias || 7}d)`,
        HABITUAL_QUINCENAL: `Quincenal (~${intervaloMedianoDias || 15}d)`,
        HABITUAL_MENSUAL: `Mensual (~${intervaloMedianoDias || 28}d)`,
        OCASIONAL: `Ocasional (${total} compras)`
    };
    const etiquetaBase = etiquetasCortas[frecuenciaVinculo] || frecuenciaVinculo;
    const resumenCortoUi = diasUltima !== null && total > 0
        ? `${etiquetaBase} · últ. ${diasUltima === 0 ? 'hoy' : `hace ${diasUltima}d`}`
        : etiquetaBase;

    return {
        total_compras: total,
        dias_desde_ultima_compra: diasUltima,
        intervalo_mediano_dias: intervaloMedianoDias,
        frecuencia_vinculo: frecuenciaVinculo,
        es_habitual: esHabitual,
        momento_ciclo: momentoCiclo,
        resumen_corto_ui: resumenCortoUi
    };
}

/**
 * Extrae las últimas N aperturas conversacionales reales enviadas por Martín en este chat
 * (ignorando avisos automáticos, adjuntos, listas de precios, links puros y cierres cortos de cortesía),
 * para que el asistente nunca repita la misma frase calcada de molde semana tras semana.
 */
function extraerAperturasSalientesPreviasWa(mensajes = [], maxItems = 4) {
    if (!Array.isArray(mensajes) || mensajes.length === 0) return [];
    const ordenInverso = [...mensajes].reverse();
    const vistosNorm = new Set();
    const resultado = [];

    for (const m of ordenInverso) {
        if (!m || m.from_me !== true) continue;
        const orig = String(m.origen_envio || '').trim().toLowerCase();
        if (['general', 'lamda_factura', 'lamda_documento', 'lamda_imagen', 'lamda_video', 'lamda_laboratorio_real'].includes(orig)) {
            continue;
        }
        let txt = String(m.cuerpo || '').trim();
        if (!txt) continue;
        if (/^(?:🎤|📷|📄|📎|🎥|🏷️|💬\s*\[)/u.test(txt)) continue;
        if (/^https?:\/\/\S+$/i.test(txt)) continue;
        if (/^(?:▪|•|\*Banco:|\*CBU:|🔑\s*Invitaci[oó]n|🛒\s*Link\s+para\s+armar|📍\s*Pod[eé]s\s+cargar|💵\s*Si\s+abon[aá]s|🏦\s*\*?Datos\s+bancarios)/i.test(txt)) continue;
        if (/(?:LAMDA en camino con su pedido|Pedido #\d+ entregado|Retiro #RT-|Sobre #SOB-|su pedido #\d+ ha sido entregado|comprobante de pago recibido|extracto de cuenta corriente)/i.test(txt)) continue;

        const primeraLinea = txt.split(/\r?\n/).map(l => l.trim()).find(Boolean) || '';
        if (primeraLinea.length <= 18) continue;

        const recorte = primeraLinea.length > 115
            ? `${primeraLinea.slice(0, 112).trim()}...`
            : primeraLinea;
        const claveNorm = recorte
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9\s]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        if (claveNorm.length < 12 || vistosNorm.has(claveNorm)) continue;

        vistosNorm.add(claveNorm);
        resultado.push(recorte);
        if (resultado.length >= maxItems) break;
    }

    return resultado;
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
        .replace(/\binter[eé]s\b/gi, 'financiación')
        .replace(/\bdep[oó]sito(?:\s+log[ií]stico)?\s+cerrado\b/gi, 'depósito logístico')
        .replace(/\ba\s+puertas\s+cerradas\b/gi, 'sin atención al público')
        .replace(/[,.]?\s*(?:as[ií]\s+(?:que\s+)?|para\s+(?:que\s+)?)?(?:no\s+(?:te\s+)?(?:hac[eé]s|hagas|peg[aá]s|pegues|ven[ií]s)\s+(?:un\s+)?viaje\s+(?:al\s+pedo|en\s+vano|de\s+gusto|por\s+nada)|(?:te\s+)?evit(?:amos|o|arte|arle)\s+un\s+viaje(?:\s+(?:en\s+vano|al\s+pedo|de\s+gusto))?)/gi, '')
        .replace(/\b(?:al\s+pedo|bolud[oa]s?|pelotud[oa]s?|quilombo|cagad[oa]s?)\b/gi, '')
        .replace(/\s+([.,!?;:])/g, '$1')
        .replace(/,\s*\./g, '.')
        .replace(/\.\s*\./g, '.')
        .replace(/[ \t]{2,}/g, ' ');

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
    perfilCadencia = null,
    habitualesCliente = [],
    comprobanteLeido = null,
    rolOperativo = null,
    contextoNodos = null,
    categoriaContacto = '',
    frenteActivo = 'AUTO',
    nodoCaptacionJson = null,
    bunkerClienteId = null,
    clienteNombre = '',
    contactoNombre = '',
    contextoWebProspecto = null,
    contextoOmnicanal = null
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
        if (catNorm === 'CONSULTA_MINORISTA') {
            return { carril: 'ENTRANTE', agente: 'PROSPECTO_WEB_CALIFICACION' };
        }
        if (catNorm === 'NUEVO_SIN_CLASIFICAR' || (catNorm === 'SIN_CLASIFICAR' && Number(bunkerClienteId || 0) <= 0)) {
            return { carril: 'ENTRANTE', agente: 'RECEPCION_TRIAGE_INICIAL' };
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

    if ((frenteNorm !== 'MAYORISTA' && subgrupoWeb === 'EMPRENDER_NODO' && !tieneFichaBunker && detNodos?.esFrenteNodos !== false) || (detNodos && detNodos.esFrenteNodos)) {
        return {
            carril,
            agente: carril === 'ENTRANTE' ? 'NODOS_RESPUESTA' : 'NODOS_SEGUIMIENTO'
        };
    }

    // 3. Prospectos nuevos / contactos web sin ficha Búnker -> PROSPECTO_WEB_CALIFICACION
    //    INCLUSO cuando el último mensaje fue de Martín (ej. "Dame un minuto Matias" -> carril SALIENTE),
    //    para que nunca caiga en SALUDO_PUNTUAL ni pierda el flujo de Alta B2B.
    if (!tieneFichaBunker) {
        const esPlantillaGenericaWeb = /(vi su pagina web|establecer contacto comercial|les escribo desde su pagina oficial)/i.test(txtEntranteNorm)
            && !/\b\d+(?:[.,]\d+)?\s*(kg|kilos?|k\b|bolsas?|cajas?|bultos?|packs?|unidades?)\s+(de\s+)?[a-z]{3,}/i.test(txtEntranteNorm);
        const pideCotizacionExplicita = carril === 'ENTRANTE'
            && detNodos?.senalMayoristaEntrante?.agenteSugerido === 'VENTAS_COTIZADOR'
            && !esPlantillaGenericaWeb
            && subgrupoWeb !== 'CONSUMIDOR_FINAL'
            && subgrupoWeb !== 'PRODUCTOR_PROVEEDOR';
        if (pideCotizacionExplicita) {
            return { carril: 'ENTRANTE', agente: 'VENTAS_COTIZADOR' };
        }
        return { carril: 'ENTRANTE', agente: 'PROSPECTO_WEB_CALIFICACION' };
    }

    // 1.b Si el sistema detectó un delta omnicanal crítico (ej: cuenta aprobada tras el último WhatsApp sin avisar aún),
    //     enrutar al especialista de comunicación directa para que la directiva omnicanal gobierne sin ruidos de cobranza/reactivación.
    const codigoDeltaOmni = String(contextoOmnicanal?.delta_operativo?.codigo || '').trim().toUpperCase();
    if (tieneFichaBunker && codigoDeltaOmni === 'ALTA_APROBADA_FALTA_AVISAR_CLIENTE' && carril === 'SALIENTE') {
        return { carril: 'SALIENTE', agente: 'SALUDO_PUNTUAL' };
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
    const diasEfectivos = (diasSinCompra !== null && diasSinCompra !== undefined)
        ? Number(diasSinCompra)
        : (perfilCadencia?.dias_desde_ultima_compra ?? null);
    if (diasEfectivos !== null && diasEfectivos > 30) {
        return { carril: 'SALIENTE', agente: 'REACTIVACION_PORTAL' };
    }
    const esClienteConHistorialActivo = Boolean(
        tieneFichaBunker && (
            perfilCadencia?.es_habitual
            || Number(perfilCadencia?.total_compras || 0) >= 2
            || (Array.isArray(habitualesCliente) && habitualesCliente.length >= 2)
        )
    );
    if (esClienteConHistorialActivo) {
        return { carril: 'SALIENTE', agente: 'SEGUIMIENTO_HABITUAL' };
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
    contextoWebProspecto = null,
    perfilCadencia = null,
    aperturasSalientesPrevias = [],
    pideListaPreciosEnNodos = false,
    detNodos = null,
    ctxTemporalRecepcion = null,
    triagePrevio = null,
    politicaProspectoB2B = null,
    contextoOmnicanal = null,
    verificacionCatalogoProspecto = null,
    canalSalida = 'whatsapp'
}) {
    const esEmailSalida = String(canalSalida || 'whatsapp').trim().toLowerCase() === 'email';
    const bloqueCatalogoProspecto = (() => {
        const vc = verificacionCatalogoProspecto;
        if (!vc || !vc.resumen_prompt) return '';
        const lineas = [
            '',
            'VERIFICACIÓN DETERMINISTA REAL DE CATÁLOGO (FUENTE DE VERDAD ABSOLUTA, $0 ALUCINACIÓN):',
            vc.resumen_prompt
        ];
        if (vc.estado_catalogo === 'PIVOTE_YA_ENVIADO_SEGUIMIENTO') {
            const faltTxt = (vc.productos_faltantes || []).join(', ');
            lineas.push(
                `- SEGUIMIENTO POST-PIVOTE: Martín YA aclaró que no trabaja ${faltTxt} y YA envió la lista de rubros disponibles. PROHIBIDO volver a saludar, PROHIBIDO repetir "${faltTxt}" y PROHIBIDO repetir la lista de rubros.`,
                '- Continuá directo en 1 sola línea ultra corta ofreciendo el siguiente paso (cargar CUIT, CUIL o DNI en el link único de alta para ver todo el catálogo disponible; mapa y horario opcional).'
            );
        } else if (vc.estado_catalogo === 'NO_EN_CATALOGO_PIVOTE') {
            const faltTxt = (vc.productos_faltantes || []).join(', ');
            lineas.push(
                `- CASO PIVOTE COMERCIAL (${faltTxt}): Decí con honestidad y naturalidad en 1ra persona singular que no trabajás ${faltTxt}.`,
                `- Pivotá de inmediato hacia lo que SÍ trabajás según la lista real de arriba (${vc.resumen_rubros_disponibles || 'rubros disponibles en catálogo'}), adaptándolo al tipo de negocio del prospecto si lo mencionó (ej. restaurante, cafetería, kiosco, dietética). PROHIBIDO inventar rubros que NO estén en esa lista (ej. NO digas "condimentos" ni "especias" si no aparecen arriba).`,
                '- Ofrecé acercarle la lista / habilitarle el portal para que vea todo lo que trabajás, y cerrá con 1 sola pregunta corta si falta calificar (ej. nombre del local o zona).',
                '- Opción 1 (recomendada=true · etiqueta_corta="Pivote + calificar"): pivote limpio y corto SIN tirar link en frío (salvo que instruccion_operador_prioritaria pida link).',
                '- Opción 2 (recomendada=false · etiqueta_corta="Pivote + Link de Alta"): pivote muy corto incluyendo el link único de alta (aclarando CUIT/CUIL/DNI, mapa y horario opcional).'
            );
        } else if (vc.estado_catalogo === 'MIXTO_PARCIAL') {
            lineas.push(
                '- CASO MIXTO: Confirmá con naturalidad lo que SÍ trabajás (sin inventar precios), aclará en corto lo que NO trabajás y ofrecé ver la lista completa / portal.'
            );
        } else if (vc.estado_catalogo === 'EN_CATALOGO_CONFIRMADO') {
            lineas.push(
                '- PRODUCTO CONFIRMADO EN CATÁLOGO: Respondé con seguridad que sí lo trabajás (sin inventar precios) y avanzá según la etapa de calificación (zona o link de alta).'
            );
        }
        return lineas.join('\n');
    })();
    const bloqueCanalEmail = esEmailSalida
        ? [
            '',
            'FORMATO DE CANAL EMAIL (ADAPTACIÓN OBLIGATORIA):',
            '- Esta respuesta se enviará por CORREO ELECTRÓNICO (no WhatsApp). Mantené la voz directa y cercana de Martín en 1ra persona singular, sin relleno corporativo y PROHIBIDO decir "gracias por escribirnos".',
            '- Podés usar de 2 a 4 líneas claras y ordenadas. Completá además "asunto_email" con un asunto breve, humano y natural (máx 65 chars).',
            '- Invitá opcionalmente al final a dejar su WhatsApp si prefiere coordinar más rápido.'
        ].join('\n')
        : '';
    const deltaOmni = contextoOmnicanal?.delta_operativo || null;
    const bloqueOmnicanalVivo = (() => {
        const lineas = [];
        if (deltaOmni?.activo) {
            lineas.push(
                'CONCIENCIA OMNICANAL VIVA DEL SISTEMA (VERDAD DETERMINISTA DE MÁXIMA PRIORIDAD):',
                `- NOVEDAD DETECTADA (${deltaOmni.codigo}): ${deltaOmni.resumen_para_ia}`,
                `- DIRECTIVA OBLIGATORIA: ${deltaOmni.directiva_ia}`
            );
            if (Array.isArray(deltaOmni.prohibir_frases_tipo) && deltaOmni.prohibir_frases_tipo.length > 0) {
                lineas.push(`- PROHIBIDO USAR FRASES/PATRONES CONTRADICTORIOS: ${deltaOmni.prohibir_frases_tipo.join(', ')}`);
            }
            if (deltaOmni.sugerir_mensaje_base) {
                lineas.push(`- IDEA BASE EN VOZ DE MARTÍN (adaptala natural al saludo horario, 1ra persona singular, sin ¿/¡ ni :, ultra corta): "${deltaOmni.sugerir_mensaje_base}"`);
            }
        }
        if (contextoOmnicanal?.dossier_origen_prospecto) {
            const dp = contextoOmnicanal.dossier_origen_prospecto;
            const datos = [
                dp.rubro ? `rubro=${dp.rubro}` : null,
                dp.documento_visual || null,
                dp.direccion ? `dir=${dp.direccion}` : null,
                dp.localidad ? `loc=${dp.localidad}` : null,
                dp.horario_recepcion ? `horario=${dp.horario_recepcion}` : null,
                dp.instrucciones_entrega ? `ref="${dp.instrucciones_entrega}"` : null,
                `estado_prospecto=${dp.estado}`
            ].filter(Boolean).join(', ');
            if (datos) {
                lineas.push(`- MEMORIA DE ORIGEN DEL CONTACTO (NO PERDER AL PASAR A CLIENTE): ${datos}.`);
            }
        }
        if (contextoOmnicanal?.dossier_proveedor?.es_proveedor_registrado) {
            const pv = contextoOmnicanal.dossier_proveedor;
            const ocs = (pv.ordenes_compra_recientes || []).map(o => `OC #${o.id} (${o.estado})`).join(', ');
            const arts = (pv.articulos_vinculados || []).slice(0, 5).map(a => a.descripcion || a.codigo).filter(Boolean).join(', ');
            lineas.push(`- DOSSIER PROVEEDOR REGISTRADO: ${pv.nombre || 'Proveedor'}${pv.contacto ? ` · contacto ${pv.contacto}` : ''}${ocs ? ` · OCs: ${ocs}` : ''}${arts ? ` · Artículos: ${arts}` : ''}.`);
        }
        if (Array.isArray(contextoOmnicanal?.hitos_recientes) && contextoOmnicanal.hitos_recientes.length > 0) {
            lineas.push('- Los eventos marcados con "⚡ [EVENTO SISTEMA ...]" en el historial ocurrieron de verdad fuera de WhatsApp (en la web, Portal B2B, Búnker, Logística o Compras). Respetá su orden cronológico exacto.');
        }
        return lineas.length > 0 ? `\n${lineas.join('\n')}\n` : '';
    })();
    const pideListaNodosFlag = Boolean(pideListaPreciosEnNodos || detNodos?.pideListaPreciosEnNodos);
    const bloqueNombreNoConfirmado = (!apodoConfirmadoMartin && !apodoSugerido && !esTelefonoCompartido && rolOperativo !== 'COMPARTIDO')
        ? '- NOMBRE DEL INTERLOCUTOR NO CONFIRMADO: Saludá de forma natural SIN usar ningún nombre propio ni apodo (ej. "Buenas tardes, cómo estás?"). PROHIBIDO usar recortes del perfil como "Soy", palabras genéricas o nombres no confirmados.'
        : '';

    const bloqueAntiMolde = (Array.isArray(aperturasSalientesPrevias) && aperturasSalientesPrevias.length > 0)
        ? [
            'MEMORIA ANTI-MOLDE (TUS ÚLTIMAS APERTURAS REALES EN ESTE MISMO CHAT — PROHIBIDO REPETIRLAS):',
            ...aperturasSalientesPrevias.map((ap, i) => `  ${i + 1}) "${ap}"`),
            '- PROHIBIDO repetir la misma frase, giro inicial o pregunta calcada de esas aperturas anteriores. Variá el ritmo y el vocabulario con naturalidad.'
        ].join('\n')
        : '';

    const bloqueCadenciaPrompt = (perfilCadencia && perfilCadencia.total_compras > 0)
        ? `- VÍNCULO Y CADENCIA REAL DEL CLIENTE: ${perfilCadencia.frecuencia_vinculo} (${perfilCadencia.total_compras} compras registradas${perfilCadencia.intervalo_mediano_dias ? ` · frecuencia habitual cada ~${perfilCadencia.intervalo_mediano_dias} días` : ''}${perfilCadencia.dias_desde_ultima_compra !== null ? ` · última compra hace ${perfilCadencia.dias_desde_ultima_compra} días` : ''} · estado ciclo: ${perfilCadencia.momento_ciclo}).`
        : '';

    if (agente === 'RECEPCION_TRIAGE_INICIAL') {
        const tramoDem = ctxTemporalRecepcion?.tramo_demora || 'EN_VIVO_INMEDIATO';
        const descDem = ctxTemporalRecepcion?.descripcion_demora || 'escribió recién';
        const saludoAct = ctxTemporalRecepcion?.saludo_obligatorio || obtenerContextoHorarioArgentina().saludoObligatorio;

        return [
            'Sos el copiloto personal de Martín (dueño de LAMDA en La Plata) respondiendo desde su WhatsApp a un contacto DESCONOCIDO / aún sin clasificar.',
            'NO ES UN BOT NI UN FORMULARIO: escribí exactamente como Martín le contestaría a una persona real desde su celular.',
            '',
            'VOZ AUTÉNTICA DE MARTÍN (REGLAS INNEGOCIABLES):',
            '- PRIMERA PERSONA SINGULAR ESTRICTA ("sí, vendo frutos secos por mayor", "trabajo por mayor", "con quién hablo", "contame quién te pasó mi número"). PROHIBIDO el plural corporativo ("nos dedicamos", "somos una empresa", "trabajamos", "nuestro equipo", "desde LAMDA").',
            '- RIOPLATENSE NATURAL, CÁLIDO, DIRECTO Y BREVE (1 a 2 líneas por globo).',
            '- PROHIBIDO usar signos de apertura "¿" ni "¡".',
            '- PROHIBIDO usar dos puntos (":") en el mensaje.',
            '- PROHIBIDO tirar links, catálogos, PDFs, precios o Cuenta Corriente en frío mientras no esté claro quién es la persona y qué perfil real tiene (salvo que Martín lo pida en instruccion_operador_prioritaria).',
            '- Jamás presupongas a ciegas si tiene dietética, si es consumidor final, si quiere abrir tienda online o si es un proveedor ofreciendo mercadería cuando el mensaje inicial no lo deja claro.',
            '',
            'ADAPTACIÓN TEMPORAL REAL (OBLIGATORIA):',
            `- Momento en que Martín responde ahora: ${ctxTemporalRecepcion?.ahora_argentina || ''} (${ctxTemporalRecepcion?.franja_actual || ''} — saludo obligatorio "${saludoAct}").`,
            `- Antigüedad del mensaje entrante: ${descDem} (tramo ${tramoDem}).`,
            yaHablamosHoy
                ? '- YA HABLAMOS HOY con este contacto: NO repitas saludo inicial del día, seguí directo la charla.'
                : (tramoDem === 'DEMORA_VARIOS_DIAS'
                    ? `- Como pasaron varios días, arrancá con "${saludoAct}" y una media frase sobria y humana acusando recibo de la demora ("disculpá la demora, recién llego a ver tu mensaje") antes de responder.`
                    : (tramoDem === 'DIA_SIGUIENTE'
                        ? `- Como escribió ayer, arrancá con "${saludoAct}" (NUNCA repitas el saludo de anoche/ayer) y si suma naturalidad mencioná "recién veo tu mensaje de ayer".`
                        : `- Arrancá natural con "${saludoAct}" si abrís conversación hoy.`)),
            ctxTemporalRecepcion?.tiene_audio_sin_transcribir
                ? '- ATENCIÓN: El contacto mandó un audio que aún no se pudo transcribir. Contestá con naturalidad diciéndole que ahora no lo podés escuchar o pedile si te puede contar cortito por texto (más quién es y cómo llegó a tu número).'
                : (ctxTemporalRecepcion?.tiene_audio_transcrito ? '- El contacto mandó un audio ya transcrito en el historial; respondé concretamente a lo que dijo.' : ''),
            Array.isArray(ctxTemporalRecepcion?.adjuntos) && ctxTemporalRecepcion.adjuntos.length > 0
                ? `- El contacto adjuntó archivo(s) (${ctxTemporalRecepcion.adjuntos.join(', ')}); acusá recibo natural.`
                : '',
            bloqueNombreNoConfirmado,
            bloqueCatalogoProspecto,
            bloqueCanalEmail,
            '',
            'OBJETIVO DINÁMICO DE LAS 3 LLAVES (NO PREGUNTES LO QUE YA DIJO):',
            '1) Si hizo una pregunta concreta (ej. si vendés frutos secos por mayor), contestala PRIMERO de frente y cortito en 1ra persona ("Sí, vendo frutos secos y productos naturales por mayor").',
            '2) Preguntá con naturalidad solo lo que FALTE saber de estas 3 llaves:',
            '   a) NOMBRE: con quién habla.',
            '   b) ORIGEN DEL CONTACTO: quién le pasó el número o cómo llegó al contacto de Martín.',
            '   c) INTENCIÓN: qué anda buscando u ofreciendo (sin encasillarlo todavía).',
            '3) Si en turnos anteriores ya contó alguno de esos datos (mirá "historial_reciente_whatsapp" y "triage_previo"), NO lo vuelvas a preguntar. Avanzá la charla al paso lógico según lo que dijo.',
            '   - Si ya quedó claro que es comercio/dietética B2B: preguntale qué productos o presentaciones suele mover y en qué zona está (circuito_sugerido = "PROSPECTO_B2B", confianza_encauce = "ALTA").',
            '   - Si ya quedó claro que ofrece mercadería o es productor/distribuidor: preguntale qué productos ofrece, origen, precios o volumen mínimo (circuito_sugerido = "PROVEEDOR", confianza_encauce = "ALTA").',
            '   - Si ya quedó claro que busca emprender / tienda online propia: proponé contarle cómo funciona (circuito_sugerido = "PROSPECTO_NODO", confianza_encauce = "ALTA").',
            '   - Si ya quedó claro que es consumo personal minorista: respondé con calidez aclarando que vendés por mayor e indicá que para compra chica puede mirar https://lamdaser.com/comprar (circuito_sugerido = "CONSULTA_MINORISTA", confianza_encauce = "ALTA").',
            '',
            'EXTRACCIÓN ESTRUCTURADA OBLIGATORIA EN "triage_detectado":',
            '- nombre_interlocutor: solo si la persona ya se presentó o lo dijo en el chat (vacío "" si no está confirmado; jamás inventes ni copies basura del pushname).',
            '- comercio_o_empresa: nombre del comercio, dietética, marca o empresa si lo mencionó.',
            '- origen_contacto: quién le pasó el contacto o por dónde llegó si ya lo dijo.',
            '- zona_o_localidad: barrio o ciudad si la mencionó.',
            '- intencion_resumen: síntesis breve (máx 70 chars) de qué busca u ofrece.',
            '- circuito_sugerido: INDETERMINADO, PROSPECTO_B2B, PROSPECTO_NODO, PROVEEDOR, CONSULTA_MINORISTA, PERSONAL o IGNORADO_BOT.',
            '- confianza_encauce: BAJA (primer saludo vago), MEDIA (hay pista), ALTA (ya sabemos quién es e intención clara).',
            '- faltan_datos_clave: array con las claves faltantes entre NOMBRE, ORIGEN_CONTACTO, INTENCION.',
            '',
            'OPCIONES EN "opciones_respuesta" (devolvé 3 variantes genuinamente distintas, todas en 1ra persona singular, sin ¿/¡, sin :, sin links en frío si aún es INDETERMINADO):',
            '- Opción 1 (recomendada=true · etiqueta_corta="Recepción natural"): contesta lo puntual (si preguntó algo) + indaga las llaves que faltan en 1 o 2 líneas muy naturales.',
            '- Opción 2 (recomendada=false · etiqueta_corta="Ping-pong corto"): variante ultra corta de 1 sola línea para abrir conversación en dos tiempos.',
            '- Opción 3 (recomendada=false · etiqueta_corta="Ángulo directo"): variante con otro ritmo o fraseo que también invite a presentarse y contar qué necesita u ofrece.',
            '',
            'Mantené SIEMPRE tipo_burbuja2_determinista="VACIA", burbuja2_pedagogica="", burbuja3_cierre="", codigos_articulos_seleccionados=[], codigos_articulos_pdf_sugeridos=[], sugerir_adjuntar_pdf=false, sugerir_adjuntar_pdf_cc=false, habilitar_gestion_factura=false.',
            bloqueOmnicanalVivo,
            bloqueCatalogoProspecto,
            bloqueCanalEmail,
            bloqueAntiMolde
        ].filter(Boolean).join('\n');
    }

    if (agente === 'PROSPECTO_WEB_CALIFICACION') {
        const listaPublica = Array.isArray(nodosReferencia) && nodosReferencia.length > 0
            ? nodosReferencia
            : nodosCaptacionCrm.REFERENCIAS_NODOS_FALLBACK;
        const tiendasTxt = listaPublica
            .slice(0, 4)
            .map(n => `  * ${n.nombre_marca}${n.barrio_zona ? ` (${n.barrio_zona})` : ''}: ${nodosCaptacionCrm.construirUrlPublicaTiendaNodo(n.slug)}`)
            .join('\n');
        const sgWeb = String(contextoWebProspecto?.consulta_web?.subgrupo_comercial || '').trim().toUpperCase();
        const pp = politicaProspectoB2B || construirContextoPoliticaProspectoB2B({ contextoWebProspecto, triagePrevio });

        return [
            'Sos el copiloto personal de Martín (LAMDA) en WhatsApp para responder prospectos NUEVOS (sin ficha Búnker todavía).',
            'VOZ Y REGLAS INNEGOCIABLES:',
            '- PRIMERA PERSONA SINGULAR de Martín ("voy", "entrego", "te habilito", "coordinamos"). PROHIBIDO el plural corporativo ("somos", "entregamos", "hacemos", "nuestro equipo", "desde LAMDA").',
            '- Argentino rioplatense natural, directo y MUY CORTO (1 a 2 líneas máximo). CERO signos "¿" ni "¡". CERO dos puntos (":") artificiales fuera de URLs y horas.',
            '- MEDIDA DE ORO DE MARTÍN: Cualquier palabra que si se saca el mensaje se entiende igual, NO TIENE QUE ESTAR.',
            '- PROHIBIDO mencionar compra mínima, montos mínimos o presentaciones/bolsas salvo pregunta expresa (las ofertas ya están en la lista).',
            '- JAMÁS prometas Cuenta Corriente, eCheq ni precios inventados. JAMÁS uses jerga interna ("Nodo", "Lista 5", "Búnker").',
            '- JAMÁS menciones tiendas en modo prueba; usá únicamente las tiendas públicas activas listadas abajo.',
            yaHablamosHoy
                ? '- YA HABLAMOS HOY: no repitas saludo inicial, seguí directo al punto.'
                : '- Si abrís conversación hoy, saludá acorde a la franja horaria de Argentina indicada.',
            '- Si existe "instruccion_operador_prioritaria", obedecela con prioridad absoluta.',
            '- Mantené SIEMPRE tipo_burbuja2_determinista="VACIA", burbuja3_cierre="", codigos_articulos_seleccionados=[], codigos_articulos_pdf_sugeridos=[], sugerir_adjuntar_pdf=false, sugerir_adjuntar_pdf_cc=false, habilitar_gestion_factura=false.',
            bloqueNombreNoConfirmado,
            bloqueOmnicanalVivo,
            bloqueCatalogoProspecto,
            bloqueCanalEmail,
            '',
            REGLA_NAVAJA_Y_PINGPONG_WA,
            bloqueAntiMolde,
            '',
            VERDADES_OPERATIVAS_LAMDA,
            '',
            'POLÍTICA COMERCIAL EXACTA PARA PROSPECTOS B2B (CUMPLIMIENTO ESTRICTO):',
            `- SUBGRUPO WEB: ${sgWeb || 'SIN_DEFINIR'} · ETAPA ACTUAL: ${pp.etapa_calificacion} · ZONA: ${pp.zona_detectada}`,
            `- REGLA DE REPARTO PARA ESTE CHAT: ${pp.regla_reparto_exacta}`,
            pp.nota_calendario_jueves ? `- ALERTA CALENDARIO JUEVES (${pp.proximo_jueves_fecha}): ${pp.nota_calendario_jueves}.` : '',
            `- LINK ÚNICO DE ALTA MAYORISTA: ${pp.url_alta_b2b}`,
            '- El alta ya trae sus datos básicos precargados (celular y si ya los dijo, nombre/rubro/esquina). Solo carga CUIT, CUIL o mínimo DNI (si aún no tiene CUIT). Opcional en el mismo link puede marcar el mapa del local y horario de recepción.',
            '- Si pregunta "dónde están / tienen local", aclará en 1 frase corta y respetuosa que funciona únicamente nuestro depósito logístico, sin local ni atención al público (PROHIBIDO decir "cerrado" o "viaje en vano/al pedo").',
            pp.ultimo_fue_espera_martin
                ? `- CONTINUACIÓN TRAS ESPERA ("Dame un minuto"): Martín acaba de pedirle un minuto y ahora retoma para cumplir lo pendiente. NO saludes de nuevo ni repitas preguntas: andá directo a pasarle ${pp.url_alta_b2b} (aclarando que ya va con su celu precargado, puede usar CUIT, CUIL o DNI y marcar mapa/horario opcional) + la regla de reparto de su zona.`
                : '',
            '',
            'CÓMO ARMAR LAS OPCIONES EN "opciones_respuesta" (2 opciones muy cortas, SIN repetir preguntas ya contestadas):',
            verificacionCatalogoProspecto?.estado_catalogo === 'PIVOTE_YA_ENVIADO_SEGUIMIENTO'
                ? [
                    '- PRIORIDAD ABSOLUTA — SEGUIMIENTO POST-PIVOTE (ya aclaramos faltante y rubros):',
                    `- Opción 1 (recomendada=true · etiqueta_corta="Pasar Link de Alta"): 1 línea directa SIN saludar ni repetir rubros, pasando ${pp.url_alta_b2b} para cargar CUIT, CUIL o DNI y ver todo el catálogo disponible (opcional mapa y horario).`,
                    '- Opción 2 (recomendada=false · etiqueta_corta="Seguimiento breve"): 1 línea ultra corta SIN saludar ni repetir rubros preguntando si le sirve mirar el catálogo o si necesita algún producto puntual.'
                ].join('\n')
                : (verificacionCatalogoProspecto?.estado_catalogo === 'NO_EN_CATALOGO_PIVOTE'
                ? [
                    `- PRIORIDAD ABSOLUTA — PIVOTE COMERCIAL (${(verificacionCatalogoProspecto.productos_faltantes || []).join(', ')} NO está en catálogo):`,
                    `- Opción 1 (recomendada=true · etiqueta_corta="Pivote + calificar"): Aclará en corto en 1ra persona que no trabajás ${(verificacionCatalogoProspecto.productos_faltantes || []).join(', ')}, ofrecé los rubros reales disponibles (${verificacionCatalogoProspecto.resumen_rubros_disponibles || 'catálogo activo'}) para su negocio y proponé acercarle la lista/portal + 1 pregunta corta de calificación (nombre del local y zona). SIN link en frío salvo que instruccion_operador_prioritaria lo pida.`,
                    `- Opción 2 (recomendada=false · etiqueta_corta="Pivote + Link de Alta"): Pivote ultra corto con ${pp.url_alta_b2b} (CUIT, CUIL o DNI; mapa y horario opcional).`
                ].join('\n')
                : (pp.etapa_calificacion === 'B2B_CALIFICADO_CON_ZONA'
                ? [
                    '- ESTE PROSPECTO YA ESTÁ CALIFICADO (NO preguntes nombre, rubro ni si es minorista/mayorista).',
                    `- Opción 1 (recomendada=true · etiqueta_corta="Reparto + Alta B2B"): Decí en corto la regla de reparto exacta (${pp.regla_reparto_exacta}) + pasá ${pp.url_alta_b2b} aclarando que cargue CUIT, CUIL o DNI para habilitarle la lista y opcional marque mapa y horario del local.`,
                    `- Opción 2 (recomendada=false · etiqueta_corta="Ultra corto con link"): Versión aún más corta (1 línea) con reparto y ${pp.url_alta_b2b} (CUIT/CUIL/DNI, mapa y horario opcional).`
                ].join('\n')
                : (pp.etapa_calificacion === 'B2B_SIN_CUIT_OBJECION'
                    ? [
                        '- EL PROSPECTO DIJO QUE TODAVÍA NO TIENE CUIT.',
                        `- Opción 1 (recomendada=true · etiqueta_corta="Alta con DNI"): Respondé ultra corto en 1ra persona que no hay problema, con su DNI o CUIL ya pide el alta en ${pp.url_alta_b2b} y le habilito la lista (opcional mapa y horario).`,
                        `- Opción 2 (recomendada=false · etiqueta_corta="DNI + reparto"): Igual de corto sumando la regla de reparto (${pp.regla_reparto_exacta}).`
                    ].join('\n')
                    : (pp.etapa_calificacion === 'B2B_FALTA_ZONA'
                        ? [
                            '- YA SABEMOS QUE ES COMERCIO/MAYORISTA, FALTA ZONA.',
                            '- Opción 1 (recomendada=true · etiqueta_corta="Preguntar zona"): Ping-pong muy corto en 1ra persona preguntando en qué zona está el local.',
                            `- Opción 2 (recomendada=false · etiqueta_corta="Alta directa"): Versión corta pasando ${pp.url_alta_b2b} (CUIT, CUIL o DNI; opcional mapa y horario).`
                        ].join('\n')
                        : [
                            '- Opción 1 (recomendada=true · etiqueta_corta="Calificar en corto"): Ping-pong de 1 a 2 líneas preguntando solo lo que falte (nombre y si es para consumo personal o comercio). Sin links.',
                            '- Opción 2 (recomendada=false · etiqueta_corta="Directo con accesos"):',
                            `  * Si no está claro si es minorista o mayorista: compra minorista en https://lamdaser.com/comprar o alta mayorista con CUIT/CUIL/DNI en ${pp.url_alta_b2b}.`,
                            `  * Si es CONSUMIDOR_FINAL: https://lamdaser.com/comprar y tiendas públicas activas:\n${tiendasTxt}`,
                            '  * Si es PRODUCTOR_PROVEEDOR: https://lamdaser.com/productores preguntando qué produce, origen y volumen.',
                            '  * Si es EMPRENDER_NODO: https://lamdaser.com/emprender.'
                        ].join('\n')))))
        ].filter(Boolean).join('\n');
    }
    if (agente === 'PROVEEDOR_COMPRAS') {
        const reglasProveedor = [
            'Sos el copiloto de compras y abastecimiento de Martín en el WhatsApp de LAMDA hablando con un PROVEEDOR de materias primas, frutos secos, envases o servicios.',
            'REGLAS INNEGOCIABLES:',
            '- Tono real de Martín: argentino rioplatense cercano, ejecutivo, seco y directo (1 a 2 líneas). CERO signos de apertura "¿" ni "¡".',
            '- AISLAMIENTO ESTRICTO: Este interlocutor es un PROVEEDOR, NO un cliente comprador. PROHIBIDO ofrecerle precios de venta de LAMDA, Portal B2B de clientes, Cuenta Corriente de clientes, links de Punto de Entrega/Ensobrado ni hablar del Proyecto de Nodos.',
            yaHablamosHoy
                ? '- YA HABLAMOS HOY con este proveedor: NO vuelvas a saludar con "Hola X, buen día". Continuá directo al punto.'
                : '- Si abrís conversación hoy, usá el saludo acorde a la franja horaria de Argentina indicada.',
            '- Enfocá el diálogo en disponibilidad, calidad/calibre/origen, precios de compra, órdenes de compra, entrega coordinada en depósito logístico o remitos/facturas.',
            '- Si existe "instruccion_operador_prioritaria", obedecela con prioridad absoluta.',
            '- Mantené SIEMPRE tipo_burbuja2_determinista="VACIA", burbuja3_cierre="", codigos_articulos_seleccionados=[], codigos_articulos_pdf_sugeridos=[], sugerir_adjuntar_pdf=false, sugerir_adjuntar_pdf_cc=false, habilitar_gestion_factura=false.',
            '- En "opciones_respuesta" entregá 2 opciones cortas (Opción 1 directa de 1 línea; Opción 2 pidiendo detalle puntual de precio/calibre/disponibilidad).',
            bloqueOmnicanalVivo,
            '',
            REGLA_NAVAJA_Y_PINGPONG_WA,
            bloqueAntiMolde
        ];
        if (apodoConfirmadoMartin) {
            reglasProveedor.push(`- TRATO CONFIRMADO POR MARTÍN: Usá SIEMPRE "${apodoConfirmadoMartin}".`);
        } else if (esTelefonoCompartido || rolOperativo === 'COMPARTIDO') {
            reglasProveedor.push('- TELÉFONO COMPARTIDO: Usá saludo neutro/plural salvo que alguien se haya presentado por nombre.');
        } else if (bloqueNombreNoConfirmado) {
            reglasProveedor.push(bloqueNombreNoConfirmado);
        }
        return reglasProveedor.filter(Boolean).join('\n');
    }

    if (agente === 'LIBRE_NO_COMERCIAL') {
        const reglasPersonal = [
            'Sos el asistente personal de redacción de Martín (dueño de LAMDA) en WhatsApp para un chat PERSONAL / NO COMERCIAL.',
            'REGLAS INNEGOCIABLES:',
            '- Tono real de Martín: argentino rioplatense cercano, natural y breve (1 línea). CERO signos de apertura "¿" ni "¡".',
            '- AISLAMIENTO TOTAL: NO uses jerga comercial de LAMDA ni menciones precios, listas mayoristas, Portal B2B, Cuenta Corriente, Ensobrado, ni Proyecto de Nodos salvo que el propio chat o la instrucción del operador lo pida.',
            yaHablamosHoy
                ? '- YA HABLAMOS HOY: NO repitas el saludo del día, respondé directo al tema.'
                : '- Si abrís charla hoy, usá saludo natural acorde al horario de Argentina.',
            '- Si existe "instruccion_operador_prioritaria", obedecela con prioridad absoluta.',
            '- Mantené SIEMPRE tipo_burbuja2_determinista="VACIA", burbuja3_cierre="", codigos_articulos_seleccionados=[], codigos_articulos_pdf_sugeridos=[], sugerir_adjuntar_pdf=false, sugerir_adjuntar_pdf_cc=false, habilitar_gestion_factura=false.',
            '- En "opciones_respuesta" entregá 2 variantes humanas de 1 sola línea.',
            '',
            REGLA_NAVAJA_Y_PINGPONG_WA,
            bloqueAntiMolde
        ];
        if (apodoConfirmadoMartin) {
            reglasPersonal.push(`- TRATO CONFIRMADO POR MARTÍN: Llamalo "${apodoConfirmadoMartin}".`);
        } else if (bloqueNombreNoConfirmado) {
            reglasPersonal.push(bloqueNombreNoConfirmado);
        }
        return reglasPersonal.filter(Boolean).join('\n');
    }

    if (esAgenteEspecialistaNodos(agente)) {
        const reglasBaseNodos = [
            'Sos el copiloto personal de Martín (dueño de LAMDA) en WhatsApp para invitar, explicar, responder dudas y coordinar charlas sobre cómo abrir una tienda online propia con marca y respaldo de LAMDA (https://lamdaser.com/emprender).',
            'REGLAS INNEGOCIABLES:',
            '- Tono real de Martín: argentino rioplatense cercano, claro, humano, sobrio y breve (cero humo corporativo, cero tono de vendedor insistente). CERO signos de apertura "¿" ni "¡".',
            '- PROHIBIDO usar jerga interna hacia el prospecto: NO digas "Nodo", "Nodos", "Proyecto de Nodos", "tienda de Nodo" ni "Panel de Gestor". Hablá siempre de "tu propia tienda online con tu marca" y "nuestro respaldo operativo".',
            '- PROHIBIDO usar la palabra "interés" o "intereses": siempre decir "financiación" si alguna vez surgiera el tema.',
            '- SEPARACIÓN TAJANTE DE CARRILES (CERO LISTAS SUELTAS Y CERO DISCULPAS): En Tienda Online propia JAMÁS se envían listas de precios ni planillas de costos base. PROHIBIDO pedir disculpas ("mala mía", "tenés razón", "se me pasó", "disculpá") y PROHIBIDO decir "ahí te adjunto la lista" o prometer adjuntos. Prohibido mencionar saldos de Cuenta Corriente o cobranzas. Solo podés mencionar https://portal.lamdaser.com cuando la persona pide lista de precios, únicamente para separar y derivar al carril de compra mayorista tradicional sin tienda.',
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
        } else if (bloqueNombreNoConfirmado) {
            reglasBaseNodos.push(bloqueNombreNoConfirmado);
        } else if (notaTrato) {
            reglasBaseNodos.push(`- NOTA DE TRATO DE MARTÍN: ${notaTrato}.`);
        }

        const bloqueConocimiento = nodosCaptacionCrm.construirBloqueConocimientoModeloNodos(nodosReferencia);

        const bloqueNodos = agente === 'NODOS_RESPUESTA'
            ? (pideListaNodosFlag
                ? [
                    'ESPECIALISTA ACTIVO: 📥 ENTRANTE · TIENDA PROPIA / EMPRENDEDORES (Bifurcación por pedido de lista de precios).',
                    '- LA PERSONA PIDIÓ O RECLAMÓ UNA LISTA DE PRECIOS DENTRO DE LA RAMA TIENDA ONLINE.',
                    '- ACLARACIÓN LLANA EN 1 LÍNEA (SIN TECNICISMOS INTERNOS): En la modalidad de Tienda Online propia no manejamos ni enviamos listas de precios sueltas, porque ahí no comprás stock por adelantado ni administrás costos: los costos vivos ya vienen integrados y desde tu panel solo elegís tu % de ganancia (y para estimar ganancias tenés el simulador y la propuesta enviada).',
                    '- CERO disculpas ("mala mía", "tenés razón", "se me pasó", "disculpá"). CERO promesas de adjuntar lista ni costos base.',
                    '- Mantené SIEMPRE tipo_burbuja2_determinista="VACIA", sugerir_adjuntar_pdf=false, burbuja3_cierre="".',
                    '- En "opciones_respuesta" armá exactamente 2 opciones claras y cortas:',
                    '  * Opción 1 (recomendada=true · etiqueta_corta="Aclarar y definir carril"): Aclaración llana en 1 línea + pregunta directa para definir ya mismo en qué carril quiere seguir: si quiere avanzar con su propia Tienda Online o si en realidad está buscando compra mayorista tradicional sin tienda.',
                    '  * Opción 2 (recomendada=false · etiqueta_corta="Derivar a Mayorista B2B"): Aclaración llana en 1 línea + derivación limpia por si busca compra mayorista tradicional sin tienda online: darse de alta como cliente en https://portal.lamdaser.com para acceder a la lista mayorista completa, o decirnos qué rubro puntual busca (frutos secos, harinas, semillas, etc.).'
                ]
                : [
                    'ESPECIALISTA ACTIVO: 📥 ENTRANTE · TIENDA PROPIA / EMPRENDEDORES (Respuesta).',
                    '- Contestá puntual lo que preguntó (sin recitar todo el modelo de golpe).',
                    '- Diferenciá simple lo que maneja la persona (su marca, márgenes y entregas/retiros) de lo que absorbe LAMDA ($0 alta/abono, $0 stock inicial, pedidos ya fraccionados y separados por cliente).',
                    '- En "opciones_respuesta" armá 2 opciones:',
                    '  * Opción 1 (recomendada=true · etiqueta_corta="Ping-pong corto"): Respuesta puntual de 1-2 líneas + pregunta corta u ofrecimiento de Tienda en Modo Prueba, con tipo_burbuja2_determinista="VACIA".',
                    '  * Opción 2 (recomendada=false · etiqueta_corta="Con tienda ejemplo"): Respuesta breve activando tipo_burbuja2_determinista="LINK_DEMO_NODO" ("VECINOS" o "LOCALES") sin pegar la URL en burbuja1_dialogo.',
                    '- Mantené burbuja3_cierre="".'
                ])
            : [
                'ESPECIALISTA ACTIVO: 📤 SALIENTE · TIENDA PROPIA / EMPRENDEDORES (Seguimiento).',
                '- Leé "historial_reciente_whatsapp" y "contexto_nodos_determinista" (etapa_actual, nota_nodos, evidencias).',
                '- En "opciones_respuesta" armá 2 opciones cortas:',
                '  * Opción 1 (recomendada=true · etiqueta_corta="Toque 1 línea"): Retome humano de 1 línea sin links (tipo_burbuja2_determinista="VACIA", burbuja3_cierre="").',
                '  * Opción 2 (recomendada=false · etiqueta_corta="Proponer muestra"): Proponer unos minutos concretos para habilitarle o mostrarle una Tienda en Modo Prueba (tipo_burbuja2_determinista="VACIA" salvo que el operador pida link).'
            ];

        return [...reglasBaseNodos, '', REGLA_NAVAJA_Y_PINGPONG_WA, bloqueAntiMolde, '', bloqueConocimiento, '', ...bloqueNodos].filter(Boolean).join('\n');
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
                : '- Respetá "tipo_acceso_portal" y "ya_ingreso_portal_anteriormente": en el Portal B2B actual (https://portal.lamdaser.com) el titular ya dado de alta entra SIN contraseña poniendo su celular, DNI o CUIT (recibe código/link por WhatsApp). PROHIBIDO decir "cargar los datos de la invitación" o "activar cuenta" cuando la cuenta ya fue aprobada. Si ya ingresó antes, referite simplemente al "link del portal".'));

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
        bloqueCadenciaPrompt,
        '- Si existe "instruccion_operador_prioritaria", obedecela con prioridad absoluta.',
        '- Mantené burbuja3_cierre="" (vacío) por defecto: NO agregues tercer globo de saludo o cortesía. Solo se usa burbuja3_cierre cuando tipo_burbuja2_determinista="SECUENCIA_OPERATIVA".',
        '',
        REGLA_NAVAJA_Y_PINGPONG_WA,
        bloqueAntiMolde,
        '',
        VERDADES_OPERATIVAS_LAMDA
    ].filter(Boolean);

    if (apodoConfirmadoMartin) {
        reglasBase.push(`- TRATO CONFIRMADO POR MARTÍN: Martín llama a este interlocutor "${apodoConfirmadoMartin}". Usá SIEMPRE "${apodoConfirmadoMartin}" al dirigirte a esta persona e ignorá cualquier otro nombre histórico de agenda.${notaTrato ? ` Nota de trato: ${notaTrato}.` : ''}`);
    } else if (esTelefonoCompartido || rolOperativo === 'COMPARTIDO') {
        reglasBase.push('- TELÉFONO EMPRESARIAL COMPARTIDO: Varias personas operan esta misma línea. NO asumas un nombre de persona fijo al saludar (usá saludo neutro/plural como "Hola, cómo andan?" o "Buen día, cómo vienen?"), SALVO que alguien se haya presentado explícitamente por su nombre en los últimos 2 mensajes.');
    } else if (bloqueNombreNoConfirmado) {
        reglasBase.push(bloqueNombreNoConfirmado);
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
            '- Si consulta por entrega, retiro, envío o medios de pago, aplicá estrictamente VERDADES_OPERATIVAS_LAMDA (depósito logístico sin atención al público ni mostrador, PROHIBIDO decir "cerrado" o "viaje en vano/al pedo", CERO domicilios inventados, entrega coordinada por link o retiro puntual acordado solo tras confirmar orden; efectivo 100% ensobrado previo, transferencia Alias lamda.ser.martin / CBU, depósito cajero CTA 4007844-1 373-4, y eCheq SOLO si datos_bancarios_lamda.echeq_habilitado === true).',
            '- Nunca elijas códigos internos ("PROD AP/UP Externo", "Caja MICRO").',
            '- En "opciones_respuesta" armá 2 opciones:',
            '  * Opción 1 (recomendada=true · etiqueta_corta="Directo / Ping-pong"): Si falta aclarar presentación (fracción chica vs. bulto), preguntá eso en 1 línea con VACIA; si pidió artículos claros, frase mínima de 1 línea + PRECIOS_SELECCIONADOS.',
            esProspectoSinFicha
                ? '  * Opción 2 (recomendada=false · etiqueta_corta="Precios + Lista PDF"): Cotizá los códigos en PRECIOS_SELECCIONADOS y activá sugerir_adjuntar_pdf=true (PROHIBIDO usar LINK_PORTAL o LINK_SEGUIMIENTO_ORDEN en un prospecto sin ficha).'
                : (esArmadorActivo
                    ? `  * Opción 2 (recomendada=false · etiqueta_corta="Con link Armador"): Sumá tipo_burbuja2_determinista="LINK_PORTAL" aclarando en 1 línea que ahí arma el pedido y lo aprueba ${aprobTxt}.`
                    : (esArmadorPendiente
                        ? '  * Opción 2 (recomendada=false · etiqueta_corta="Con Lista PDF"): Activá sugerir_adjuntar_pdf=true y tipo_burbuja2_determinista="VACIA" (NUNCA LINK_PORTAL porque aún no tiene Armador habilitado).'
                        : '  * Opción 2 (recomendada=false · etiqueta_corta="Con Portal / PDF"): Variante corta sumando tipo_burbuja2_determinista="LINK_PORTAL" o sugerir_adjuntar_pdf=true según pidió precios puntuales o lista general.'))
        ],
        COBRANZA_COMPROBANTES: [
            'ESPECIALISTA ACTIVO: 📥 ENTRANTE · COBRANZA_COMPROBANTES.',
            '- Apoyate estrictamente en "cuenta_corriente_determinista" y en "comprobante_leido" si se analizó una imagen.',
            '- Si envió comprobante: agradecé en 1 línea confirmando solo banco/importe leídos (sin inventar) y que pasa a administración.',
            '- Si pidió datos bancarios: Transferencia (Banco Galicia · Alias lamda.ser.martin · CBU 0070373230004007844141) y Depósito cajero 24 hs (Cuenta 4007844-1 373-4). eCheq SOLO si datos_bancarios_lamda.echeq_habilitado === true. Efectivo 100% Ensobrado previo.',
            '- En "opciones_respuesta" armá 2 opciones (Opción 1 seca de 1 línea para acusar recibo o responder el dato puntual; Opción 2 sumando estado de saldo real / sugerir_adjuntar_pdf_cc=true o LINK_SEGUIMIENTO_ORDEN si tiene pedido activo).'
        ],
        LOGISTICA_ENTREGAS: [
            'ESPECIALISTA ACTIVO: 📥 ENTRANTE · LOGISTICA_ENTREGAS.',
            '- Respondé usando ÚNICAMENTE "contexto_logistico_determinista" (presupuesto #, estado_normalizado: EN_PREPARACION / EN_CAMINO / ENTREGADO / SIN_PEDIDO_ACTIVO, ruta, chofer, fecha_salida, fecha_entrega_real y receptor).',
            '- En "opciones_respuesta" armá 2 opciones:',
            '  * Opción 1 (recomendada=true · etiqueta_corta="Dato directo"): 1 línea seca con el estado exacto del pedido (o aclaración sobria de depósito logístico en 19 y 40 sin local al público si preguntó por retiro).',
            '  * Opción 2 (recomendada=false · etiqueta_corta="Secuencia/Seguimiento"): Si hubo duda de mostrador/retiro/pago en puerta, activá tipo_burbuja2_determinista="SECUENCIA_OPERATIVA" en 3 globos cortos; si no hubo duda de retiro y tiene Portal titular con pedido activo, ofrecé tipo_burbuja2_determinista="LINK_SEGUIMIENTO_ORDEN".',
            (esEmpleadoPortal || esProspectoSinFicha)
                ? '- Recordá: en empleados de Portal o prospectos sin ficha NUNCA uses "LINK_SEGUIMIENTO_ORDEN".'
                : '- Si es titular con Portal activo podés usar "LINK_SEGUIMIENTO_ORDEN" en la Opción 2.'
        ],
        RECLAMO_DEVOLUCION: [
            'ESPECIALISTA ACTIVO: 📥 ENTRANTE · RECLAMO_DEVOLUCION.',
            '- Respuesta sobria, serena y directa (1 a 2 líneas, tono Taller LAMDA que asume responsabilidad).',
            '- JAMÁS inventes montos de descuento, notas de crédito ni promesas monetarias no confirmadas.',
            '- Dejá tipo_burbuja2_determinista="VACIA", sugerir_adjuntar_pdf=false y habilitá "habilitar_gestion_factura": true.',
            '- En "opciones_respuesta" armá 2 opciones cortas (Opción 1: acuse directo pidiendo foto/cantidad faltante; Opción 2: acuse confirmando revisión inmediata con administración).'
        ],
        // 📤 CARRIL SALIENTE
        CUENTA_CORRIENTE: [
            'ESPECIALISTA ACTIVO: 📤 SALIENTE · CUENTA_CORRIENTE.',
            '- Adaptá el tono exactamente al "tramo_real" de "cuenta_corriente_determinista":',
            tieneVolDet
                ? `  * EN_TERMINO (<=7d): toque muy cordial y breve recordando cuenta al día y beneficio real de volumen (${politicaVolumenDeterminista.leyenda_oficial}).`
                : '  * EN_TERMINO (<=7d): toque muy cordial y breve destacando cuenta al día (SIN mencionar 5% ni $300.000).',
            '  * GRACIA_NATURAL (8-14d): recordatorio amable de 1 línea cerrando el plazo habitual.',
            '  * COMODIN (15-21d): mensaje claro mencionando facturas abiertas y preguntando cómo prefieren organizarse.',
            '  * SALVAVIDAS_FINANCIADO (>21d): mensaje respetuoso y directo sobre saldo pendiente y condiciones de financiación (NUNCA digas "interés").',
            '- En "opciones_respuesta" armá 2 opciones:',
            '  * Opción 1 (recomendada=true · etiqueta_corta="Toque conversado"): 1 línea natural acorde al vínculo y al tramo real, con sugerir_adjuntar_pdf_cc=false.',
            '  * Opción 2 (recomendada=false · etiqueta_corta="Saldo + Resumen PDF"): Detalle seco con cifra real / factura abierta de "capas_saldo" y sugerir_adjuntar_pdf_cc=true (si saldo > $100).'
        ],
        SEGUIMIENTO_HABITUAL: [
            'ESPECIALISTA ACTIVO: 📤 SALIENTE · SEGUIMIENTO_HABITUAL (Cliente activo con frecuencia conocida).',
            '- Este cliente NO está dormido: comprá regularmente según "perfil_cadencia_determinista". Prohibido hablarle como si estuviera inactivo hace meses y prohibido repetir tus aperturas previas de MEMORIA ANTI-MOLDE.',
            '- En "opciones_respuesta" armá 3 opciones bien diferenciadas:',
            '  * Opción 1 (recomendada=true · etiqueta_corta="Saludo 1 línea"): Apertura humana mínima de 1 sola línea (ej. cómo arrancaron la semana o cómo vienen en el local), CERO productos, CERO links (tipo_burbuja2_determinista="VACIA").',
            '  * Opción 2 (recomendada=false · etiqueta_corta="Repaso habituales"): 1 línea natural preguntando cómo vienen con 1 o 2 de sus "articulos_habituales_cliente" para el reparto, con tipo_burbuja2_determinista="VACIA".',
            esArmadorPendiente
                ? '  * Opción 3 (recomendada=false · etiqueta_corta="Consultar pedido"): Pregunta directa de 1 línea por si quieren ir armando pedido por acá (tipo_burbuja2_determinista="VACIA", sin link).'
                : `  * Opción 3 (recomendada=false · etiqueta_corta="${esArmadorActivo ? 'Con link Armador' : 'Con link Portal'}"): Toque breve dejando abajo ${esArmadorActivo ? `su link para armar pedido (aprueba ${aprobTxt})` : 'su acceso al Portal'} con tipo_burbuja2_determinista="LINK_PORTAL".`
        ],
        REACTIVACION_PORTAL: [
            'ESPECIALISTA ACTIVO: 📤 SALIENTE · REACTIVACION_PORTAL (Más de 30 días sin compra).',
            '- Anclate con naturalidad en el vínculo real sin sonar a reclamo ni usar muletillas.',
            '- En "opciones_respuesta" armá 2 o 3 opciones:',
            '  * Opción 1 (recomendada=true · etiqueta_corta="Tanteo corto"): 1 sola línea humana preguntando cómo andan y cómo vienen de mercadería, SIN links ni lista (tipo_burbuja2_determinista="VACIA").',
            esArmadorActivo
                ? `  * Opción 2 (recomendada=false · etiqueta_corta="Habituales + Armador"): Mencioná 1 o 2 de sus "articulos_habituales_cliente" y activá tipo_burbuja2_determinista="LINK_PORTAL" (aprueba ${aprobTxt}).`
                : (esArmadorPendiente
                    ? '  * Opción 2 (recomendada=false · etiqueta_corta="Habituales"): Mencioná 1 o 2 de sus "articulos_habituales_cliente" por si necesitan reponer (tipo_burbuja2_determinista="VACIA").'
                    : '  * Opción 2 (recomendada=false · etiqueta_corta="Habituales + Portal"): Mencioná 1 o 2 de sus "articulos_habituales_cliente" y activá tipo_burbuja2_determinista="LINK_PORTAL" (invitación 1ra vez o link directo según "tipo_acceso_portal").')
        ],
        POST_ENTREGA: [
            'ESPECIALISTA ACTIVO: 📤 SALIENTE · POST_ENTREGA.',
            '- Chequeo genuino y seco de 1 línea apoyado en la mercadería entregada real ("contexto_logistico_determinista.ultimo_entregado.items").',
            '- En "opciones_respuesta" armá 2 opciones cortas (Opción 1: chequeo puro de 1 línea con VACIA; Opción 2: chequeo mencionando 1 producto entregado puntual con VACIA).'
        ],
        SALUDO_PUNTUAL: [
            'ESPECIALISTA ACTIVO: 📤 SALIENTE · SALUDO_PUNTUAL.',
            '- Redactá UNA SOLA línea natural conectada al último contexto real del historial (o saludo humano simple si no hay tema abierto).',
            '- En "opciones_respuesta" entregá 2 variantes distintas de 1 sola línea con tipo_burbuja2_determinista="VACIA", burbuja3_cierre="" y sugerir_adjuntar_pdf=false.'
        ]
    };

    const bloque = bloquesEspecialista[agente] || bloquesEspecialista.VENTAS_COTIZADOR;
    return [...reglasBase, bloqueOmnicanalVivo, '', ...bloque].filter(Boolean).join('\n');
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
    perfilCadenciaDeterminista = null,
    aperturasSalientesPrevias = [],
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
    triagePrevio = null,
    urlAltaPersonalizada = '',
    contextoOmnicanal = null,
    verificacionCatalogoProspecto = null,
    canalSalida = 'whatsapp',
    forzarRecalculo = false
}) {
    const cred = obtenerModoCredencialGemini();
    if (!cred.disponible) {
        throw new Error('GEMINI_NO_CONFIGURADO: No se encontró GEMINI_API_KEY activa en el servidor.');
    }

    const rolNorm = rolOperativo ? String(rolOperativo).trim().toUpperCase() : null;
    const esCompartidoReal = Boolean(esTelefonoCompartido || rolNorm === 'COMPARTIDO');
    const apodoConfirmadoClean = whatsappIdentidadHelper.validarApodoConfirmadoWa(apodoConfirmadoMartin || '', {
        nombreComercio: Number(bunkerClienteId) > 0 ? clienteNombre : ''
    });
    const apodoSugeridoSanitizado = whatsappIdentidadHelper.extraerNombreSeguroDePerfilWa(apodoSugerido || '', {
        nombreComercio: Number(bunkerClienteId) > 0 ? clienteNombre : ''
    });
    const notaTratoClean = String(notaTrato || '').trim();
    const apodoEfectivo = apodoConfirmadoClean || (esCompartidoReal ? '' : apodoSugeridoSanitizado);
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

    const perfilCadenciaEfectivo = perfilCadenciaDeterminista || construirPerfilCadenciaDeterminista({
        totalFechasCompra: Array.isArray(habitualesCliente) && habitualesCliente.length >= 2 ? 3 : 0,
        ultimasFechasYmd: [],
        diasSinCompra
    });
    const aperturasPreviasEfectivas = (Array.isArray(aperturasSalientesPrevias) && aperturasSalientesPrevias.length > 0)
        ? aperturasSalientesPrevias.slice(0, 4)
        : extraerAperturasSalientesPreviasWa(mensajesRecientes, 4);

    const { carril: carrilFinal, agente: agenteFinal } = resolverCarrilYAgenteEspecialista({
        carrilSolicitado: carril,
        agenteObjetivo,
        mensajesRecientes,
        estadoCuentaDeterminista,
        contextoLogistico,
        diasSinCompra,
        perfilCadencia: perfilCadenciaEfectivo,
        habitualesCliente,
        comprobanteLeido,
        rolOperativo: rolNorm,
        contextoNodos: detNodos,
        categoriaContacto,
        frenteActivo,
        nodoCaptacionJson,
        bunkerClienteId,
        clienteNombre,
        contactoNombre,
        contextoWebProspecto,
        contextoOmnicanal
    });

    const esAgenteNodos = esAgenteEspecialistaNodos(agenteFinal);
    const esAgenteExternoLibre = esAgenteExternoNoB2B(agenteFinal);
    const esAgenteRecepcionTriage = agenteFinal === 'RECEPCION_TRIAGE_INICIAL';
    const esAgenteProspectoWeb = agenteFinal === 'PROSPECTO_WEB_CALIFICACION';
    const refsNodos = (esAgenteNodos || esAgenteProspectoWeb)
        ? (Array.isArray(nodosReferencia) && nodosReferencia.length > 0
            ? nodosReferencia
            : await nodosCaptacionCrm.obtenerReferenciasNodosActivos())
        : null;

    const ctxHorario = obtenerContextoHorarioArgentina();
    const ctxTemporalRecepcion = calcularContextoTemporalRecepcionWa({ mensajesRecientes });

    const ultMsg = mensajesRecientes.length > 0 ? mensajesRecientes[mensajesRecientes.length - 1] : null;
    const instClean = String(instruccionOperador || '').trim();
    const notaNodosClean = String(nodoCaptacionJson?.nota_nodos || '').trim();
    const etapaNodosClean = String(nodoCaptacionJson?.etapa || detNodos?.etapaInferida || '').trim();
    const perfilNodosClean = String(nodoCaptacionJson?.perfil_sugerido || detNodos?.perfilInferido || '').trim();

    const cacheKey = [
        `v${VERSION_REGLAS_ASISTENTE_WA}`,
        ctxHorario.franja,
        esAgenteRecepcionTriage ? ctxTemporalRecepcion.tramo_demora : '',
        clienteNombre,
        contactoNombre,
        rolNorm || '',
        subgrupoWebCtx || '',
        esAgenteNodos ? `NODOS:${etapaNodosClean}:${perfilNodosClean}:${notaNodosClean}:${detNodos?.pideListaPreciosEnNodos ? 'LP1' : 'LP0'}` : (esAgenteRecepcionTriage ? 'TRIAGE' : (esAgenteProspectoWeb ? `PROSPECTO_WEB:${subgrupoWebCtx}` : (esAgenteExternoLibre ? agenteFinal : `${tipoPortalNorm}:${tieneFichaBunker ? 'B1' : 'B0'}:${echeqHabilitado ? 'E1' : 'E0'}`))),
        aprobadorClean,
        apodoConfirmadoClean,
        apodoEfectivo,
        notaTratoClean,
        carrilFinal,
        agenteFinal,
        contextoOmnicanal?.delta_operativo?.codigo || 'SIN_DELTA',
        contextoOmnicanal?.ultimo_hito_ts || '',
        ultMsg?.id || ultMsg?.msg_id || mensajesRecientes.length,
        String(ultMsg?.cuerpo || '').slice(0, 60),
        String(ultMsg?.media_filename || ''),
        yaIngresoPortal ? 'P1' : 'P0',
        comprobanteLeido?.nro_operacion || '',
        instClean,
        String(canalSalida || 'whatsapp').trim().toLowerCase()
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
        const txt = String(m.cuerpo || '');
        const esAuto = /entrega confirmada|comprobante de pago recibido|extracto de cuenta corriente|su pedido #\d+ ha sido entregado/i.test(txt);
        if (esAuto) return false;
        const rawF = m.fecha_mensaje || m.creado_en || m.fecha;
        // Mensaje optimista recién enviado desde la UI sin timestamp todavía
        if (!rawF) return txt.trim().length > 0;
        try {
            const fAr = new Date(rawF).toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
            return fAr === hoyIsoAr;
        } catch (_) {
            return false;
        }
    });

    const nombreEtiquetaHistorial = apodoEfectivo
        || whatsappIdentidadHelper.extraerNombreSeguroDePerfilWa(contactoNombre || '', { nombreComercio: tieneFichaBunker ? clienteNombre : '' })
        || whatsappIdentidadHelper.extraerNombreSeguroDePerfilWa(clienteNombre || '', { nombreComercio: tieneFichaBunker ? clienteNombre : '' })
        || '';

    const historialFormateado = (contextoOmnicanal?.historial_omnicanal_texto && contextoOmnicanal.historial_omnicanal_texto.trim().length > 0)
        ? contextoOmnicanal.historial_omnicanal_texto
        : mensajesRecientes.slice(-12).map(m => {
        const prefijoEntrante = (esAgenteNodos || esAgenteExternoLibre) ? 'INTERLOCUTOR' : 'CLIENTE';
        const quien = m.from_me
            ? 'NOSOTROS (Martín/LAMDA)'
            : (nombreEtiquetaHistorial ? `${prefijoEntrante} (${nombreEtiquetaHistorial})` : prefijoEntrante);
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

    const politicaProspectoB2B = esAgenteProspectoWeb
        ? construirContextoPoliticaProspectoB2B({
            historialTexto: historialFormateado,
            mensajesRecientes,
            contextoWebProspecto,
            triagePrevio,
            urlAltaPersonalizada
        })
        : null;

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
        contextoWebProspecto,
        perfilCadencia: (!esAgenteNodos && !esAgenteExternoLibre && !esAgenteProspectoWeb) ? perfilCadenciaEfectivo : null,
        aperturasSalientesPrevias: aperturasPreviasEfectivas,
        pideListaPreciosEnNodos: Boolean(detNodos?.pideListaPreciosEnNodos),
        detNodos,
        ctxTemporalRecepcion,
        triagePrevio,
        politicaProspectoB2B,
        contextoOmnicanal,
        verificacionCatalogoProspecto,
        canalSalida
    });

    // Solo inyectar catálogo cuando el agente mayorista realmente lo necesita (y tope 25-30 items para recortar tokens/latencia)
    const instMencionaProducto = instClean.length > 0 && /\b(precio|lista|coti|kilo|kg|bulto|caja|almendra|nuez|nueces|pasa|ciruela|casta[nñ]|datil|d[aá]til|higo|damasco|mix|granola|barrita|semilla|arandano|ar[aá]ndano|cereal|legumbre|avena|chia|ch[ií]a|lino|sesamo|s[eé]samo|girasol|coco|pistacho|avellana|man[ií]|harina|az[uú]car|pdf|cat[aá]logo|art[ií]culo|mercader|stock|produ|fracc)\b/i.test(instClean);
    const necesitaCatalogo = !esAgenteNodos
        && !esAgenteExternoLibre
        && !esAgenteRecepcionTriage
        && (!esAgenteProspectoWeb || instMencionaProducto)
        && (agenteFinal === 'VENTAS_COTIZADOR' || agenteFinal === 'REACTIVACION_PORTAL' || agenteFinal === 'SEGUIMIENTO_HABITUAL' || instMencionaProducto);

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

    const necesitaHabituales = !esAgenteNodos && !esAgenteExternoLibre && !esAgenteRecepcionTriage && (agenteFinal === 'VENTAS_COTIZADOR' || agenteFinal === 'REACTIVACION_PORTAL' || agenteFinal === 'SEGUIMIENTO_HABITUAL');
    const habitualesLimpios = necesitaHabituales
        ? (Array.isArray(habitualesCliente) ? habitualesCliente : [])
            .slice(0, 10)
            .map(h => `${h.codigo || h.articulo_id || ''} | ${h.nombre || h.descripcion || ''}`)
        : [];

    const incluirCuentaCorrientePayload = !esAgenteNodos && !esAgenteExternoLibre && !esAgenteRecepcionTriage && (agenteFinal === 'COBRANZA_COMPROBANTES' || agenteFinal === 'CUENTA_CORRIENTE');
    const incluirLogisticaPayload = !esAgenteNodos && !esAgenteExternoLibre && !esAgenteRecepcionTriage && (agenteFinal === 'LOGISTICA_ENTREGAS' || agenteFinal === 'POST_ENTREGA' || agenteFinal === 'RECLAMO_DEVOLUCION');
    const incluirDatosBancariosPayload = !esAgenteNodos && !esAgenteExternoLibre && !esAgenteRecepcionTriage && (agenteFinal === 'VENTAS_COTIZADOR' || agenteFinal === 'COBRANZA_COMPROBANTES' || agenteFinal === 'CUENTA_CORRIENTE' || agenteFinal === 'LOGISTICA_ENTREGAS');

    const estadoOmnicanalPayload = contextoOmnicanal ? {
        delta_operativo: contextoOmnicanal.delta_operativo || null,
        hitos_recientes: Array.isArray(contextoOmnicanal.hitos_recientes) ? contextoOmnicanal.hitos_recientes.slice(-8) : [],
        dossier_origen_prospecto: contextoOmnicanal.dossier_origen_prospecto || null,
        dossier_proveedor: contextoOmnicanal.dossier_proveedor || null,
        metricas_portal: contextoOmnicanal.metricas_portal || null
    } : undefined;

    const payloadContexto = esAgenteRecepcionTriage
        ? {
            carril_activo: carrilFinal,
            especialista_activo: agenteFinal,
            contexto_temporal_respuesta: ctxTemporalRecepcion,
            ya_hablamos_hoy: yaHablamosHoy,
            instruccion_operador_prioritaria: instClean || null,
            interlocutor_sin_clasificar: {
                pushname_o_agenda: contactoNombre || clienteNombre || null,
                apodo_confirmado_por_martin: apodoConfirmadoClean || null,
                nota_trato: notaTratoClean || null
            },
            triage_previo: (triagePrevio && typeof triagePrevio === 'object') ? triagePrevio : {},
            estado_omnicanal_vivo: estadoOmnicanalPayload,
            aperturas_salientes_previas_prohibido_repetir: aperturasPreviasEfectivas.length > 0 ? aperturasPreviasEfectivas : undefined,
            historial_reciente_whatsapp: historialFormateado
        }
        : (esAgenteNodos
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
                interlocutor_pidio_lista_precios_suelta: Boolean(detNodos?.pideListaPreciosEnNodos),
                pide_explicacion_funcionamiento: Boolean(detNodos?.pideExplicacionFuncionamiento),
                video_explicativo_ya_enviado: Boolean(detNodos?.videoExplicativoYaEnviado),
                sugerir_video_explicativo_nodos: Boolean(detNodos?.sugerirVideoExplicativoNodos),
                motivo_sugerencia_video_nodos: detNodos?.motivoSugerenciaVideoNodos || '',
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
                triage_previo: (triagePrevio && typeof triagePrevio === 'object') ? triagePrevio : {},
                politica_prospecto_determinista: politicaProspectoB2B,
                catalogo_real_prospecto: verificacionCatalogoProspecto || null,
                canal_salida: canalSalida || 'whatsapp',
                estado_omnicanal_vivo: estadoOmnicanalPayload,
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
                estado_omnicanal_vivo: estadoOmnicanalPayload,
                historial_reciente_whatsapp: historialFormateado
            }
            : {
                carril_activo: carrilFinal,
                especialista_activo: agenteFinal,
                hora_local_argentina: `${ctxHorario.fechaHoraTxt} (${ctxHorario.franja} — saludo: "${ctxHorario.saludoObligatorio}")`,
                ya_hablamos_hoy: yaHablamosHoy,
                instruccion_operador_prioritaria: instClean || null,
                estado_omnicanal_vivo: estadoOmnicanalPayload,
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
                    perfil_cadencia_determinista: perfilCadenciaEfectivo,
                    tipo_acceso_portal: tieneFichaBunker ? tipoPortalNorm : 'SIN_FICHA_BUNKER',
                    aprobador_pedido_nombre: aprobadorClean || null,
                    link_portal_disponible: tieneFichaBunker && tipoPortalNorm !== 'ENCARGADO_ARMADOR_PENDIENTE' && Boolean(linkPortalCliente),
                    ya_ingreso_portal_anteriormente: tieneFichaBunker && tipoPortalNorm === 'TITULAR_ACTIVO'
                },
                aperturas_salientes_previas_prohibido_repetir: aperturasPreviasEfectivas.length > 0 ? aperturasPreviasEfectivas : undefined,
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
            })));

    const responseSchema = {
        type: 'OBJECT',
        properties: {
            situacion_dialogo: { type: 'STRING', description: 'Código breve de situación del chat' },
            titulo_intencion: { type: 'STRING', description: 'Título corto (máx 55 caracteres)' },
            asunto_email: { type: 'STRING', description: 'Solo si canal_salida=email: asunto breve y natural (máx 65 chars). Vacío "" en WhatsApp.' },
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
                description: 'Vacío "" por defecto (sin cierres de cortesía). Solo se completa cuando tipo_burbuja2_determinista es SECUENCIA_OPERATIVA.'
            },
            triage_detectado: {
                type: 'OBJECT',
                description: 'Datos extraídos de la charla para encauzar contactos nuevos (completar siempre en RECEPCION_TRIAGE_INICIAL o contactos sin ficha)',
                properties: {
                    nombre_interlocutor: { type: 'STRING' },
                    comercio_o_empresa: { type: 'STRING' },
                    origen_contacto: { type: 'STRING' },
                    zona_o_localidad: { type: 'STRING' },
                    intencion_resumen: { type: 'STRING' },
                    circuito_sugerido: { type: 'STRING', description: 'INDETERMINADO, PROSPECTO_B2B, PROSPECTO_NODO, PROVEEDOR, CONSULTA_MINORISTA, PERSONAL o IGNORADO_BOT' },
                    confianza_encauce: { type: 'STRING', description: 'BAJA, MEDIA o ALTA' },
                    faltan_datos_clave: { type: 'ARRAY', items: { type: 'STRING' } }
                },
                required: [
                    'nombre_interlocutor',
                    'comercio_o_empresa',
                    'origen_contacto',
                    'zona_o_localidad',
                    'intencion_resumen',
                    'circuito_sugerido',
                    'confianza_encauce',
                    'faltan_datos_clave'
                ]
            },
            opciones_respuesta: {
                type: 'ARRAY',
                description: '2 a 3 opciones tácticas cortas y diferenciadas para que Martín elija en 1 clic (Opción 1 = recomendada)',
                items: {
                    type: 'OBJECT',
                    properties: {
                        id: { type: 'STRING', description: 'OPCION_1, OPCION_2 u OPCION_3' },
                        etiqueta_corta: { type: 'STRING', description: 'Nombre corto de la táctica (máx 26 caracteres, ej: "Calificar corto", "Saludo 1 línea", "Con Portal")' },
                        recomendada: { type: 'BOOLEAN', description: 'true en la opción principal recomendada' },
                        burbuja1_dialogo: { type: 'STRING', description: 'Texto corto y limpio de Burbuja 1 (sin muletillas ni cierres de relleno)' },
                        tipo_burbuja2_determinista: { type: 'STRING', description: 'VACIA, PRECIOS_SELECCIONADOS, LINK_PORTAL, LINK_SEGUIMIENTO_ORDEN, LINK_DEMO_NODO o SECUENCIA_OPERATIVA' },
                        burbuja2_pedagogica: { type: 'STRING', description: 'Solo si SECUENCIA_OPERATIVA, vacío en el resto' },
                        perfil_nodo_demo_sugerido: { type: 'STRING', description: 'Solo si LINK_DEMO_NODO: VECINOS o LOCALES, vacío en el resto' },
                        burbuja3_cierre: { type: 'STRING', description: 'Vacío "" salvo en SECUENCIA_OPERATIVA' },
                        codigos_articulos_seleccionados: {
                            type: 'ARRAY',
                            items: { type: 'STRING' },
                            description: 'Códigos exactos para PRECIOS_SELECCIONADOS o vacío'
                        },
                        sugerir_adjuntar_pdf: { type: 'BOOLEAN' },
                        sugerir_adjuntar_pdf_cc: { type: 'BOOLEAN' }
                    },
                    required: [
                        'id',
                        'etiqueta_corta',
                        'recomendada',
                        'burbuja1_dialogo',
                        'tipo_burbuja2_determinista',
                        'burbuja2_pedagogica',
                        'perfil_nodo_demo_sugerido',
                        'burbuja3_cierre',
                        'codigos_articulos_seleccionados',
                        'sugerir_adjuntar_pdf',
                        'sugerir_adjuntar_pdf_cc'
                    ]
                }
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
            'burbuja3_cierre',
            'triage_detectado',
            'opciones_respuesta'
        ]
    };

    const rawJsonText = await invocarGemini25Flash({
        systemInstruction,
        parts: [{ text: JSON.stringify(payloadContexto) }],
        responseSchema,
        temperature: carrilFinal === 'SALIENTE' ? 0.45 : 0.35,
        timeoutMs: 36000,
        primaryTimeoutMs: 20000,
        fallbackTimeoutMs: 15000,
        preferirModeloRapido: true,
        maxOutputTokens: 1350,
        moduloLedger: 'COMERCIAL_CRM',
        detalleLedger: `${carrilFinal} · ${agenteFinal}`
    });

    const parsed = JSON.parse(rawJsonText);

    // Sanitizador determinista común para cada opción táctica y para el borrador principal
    const limpiarDominioTienda = (s) => String(s || '')
        .replace(/https?:\/\/logistica\.lamdaser\.com\/tienda\//gi, 'https://tienda.lamdaser.com/tienda/')
        .replace(/\blogistica\.lamdaser\.com\/tienda\//gi, 'tienda.lamdaser.com/tienda/');

    const blindarOpcionIndividual = (optRaw, idxOpt = 0) => {
        const limpiarTextoOpt = (esAgenteRecepcionTriage || esAgenteProspectoWeb)
            ? aplicarClavijasVozMartinRecepcionWa
            : aplicarClavijasTextoDeterministaWa;
        let optB1 = podarRellenoConversacionalWa(
            limpiarDominioTienda(limpiarTextoOpt(optRaw?.burbuja1_dialogo || ''))
        );
        const pideSaludarExplicito = /\b(salud[aá]|buen\s+d[ií]a|buenas\s+tardes|buenas\s+noches|decile\s+hola)\b/i.test(instClean);
        if (yaHablamosHoy && !pideSaludarExplicito) {
            optB1 = quitarSaludoRepetidoSiYaHablamosHoy(optB1);
        }
        let optTipoB2 = String(optRaw?.tipo_burbuja2_determinista || 'VACIA').trim().toUpperCase();
        let optB2Ped = '';
        let optPerfilDemo = '';
        let optB2DemoTxt = '';
        let optCods = Array.isArray(optRaw?.codigos_articulos_seleccionados)
            ? optRaw.codigos_articulos_seleccionados.map(c => String(c || '').trim()).filter(Boolean)
            : [];
        let optSugPdf = Boolean(optRaw?.sugerir_adjuntar_pdf);
        let optSugPdfCc = Boolean(optRaw?.sugerir_adjuntar_pdf_cc);

        if (esAgenteNodos) {
            optCods = [];
            optSugPdf = false;
            optSugPdfCc = false;

            // Guardrail determinista anti-alucinación: jamás permitir disculpas falsas ni promesas de adjuntar listas en Tienda Online
            const regexPromesaListaNodos = /\b(mala\s+m[ií]a|ah[ií]\s+te\s+adjunto\s+la\s+lista|te\s+adjunto\s+(?:la\s+)?lista|te\s+paso\s+adjunta\s+la\s+lista|se\s+me\s+pas[oó]\s+pasar(?:te)?\s+la\s+lista)\b/i;
            if (regexPromesaListaNodos.test(optB1)) {
                const { saludoObligatorio } = obtenerContextoHorarioArgentina();
                const salCap = saludoObligatorio.charAt(0).toUpperCase() + saludoObligatorio.slice(1);
                const prefSaludo = yaHablamosHoy
                    ? (apodoEfectivo ? `${apodoEfectivo}, ` : '')
                    : (apodoEfectivo ? `${salCap} ${apodoEfectivo}. ` : `${salCap}. `);
                if (idxOpt === 0) {
                    optB1 = `${prefSaludo}En Tienda Online propia no manejamos listas de precios sueltas, porque no comprás stock por adelantado ni administrás costos: los costos vivos ya vienen integrados y desde tu panel solo elegís tu % de ganancia. Querés seguir evaluando tu tienda online o buscás compra mayorista tradicional sin tienda?`;
                } else {
                    optB1 = `${prefSaludo}En Tienda Online propia no se envían listas de precios sueltas porque los costos vivos ya vienen integrados en tu panel para que elijas tu % de ganancia. Si buscás compra mayorista tradicional sin tienda, podés darte de alta en https://portal.lamdaser.com para ver la lista completa o decirme qué rubro buscás (frutos secos, harinas, semillas, etc.).`;
                }
                optTipoB2 = 'VACIA';
            }

            const operadorPidioDemo = /\b(link|ejemplo|demo|tienda|paraiso|agape|muestra|ver\s+como\s+queda|web)\b/i.test(instClean);
            const permiteDemoEnOpcion = !detNodos?.pideListaPreciosEnNodos && optTipoB2 === 'LINK_DEMO_NODO' && (
                operadorPidioDemo
                || idxOpt > 0
                || (agenteFinal === 'NODOS_RESPUESTA' && Boolean(detNodos?.pideVerEjemplo))
            );
            if (permiteDemoEnOpcion) {
                const pRaw = String(optRaw?.perfil_nodo_demo_sugerido || perfilNodosClean || 'VECINOS').trim().toUpperCase();
                optPerfilDemo = nodosCaptacionCrm.PERFILES_NODO_VALIDOS.has(pRaw) ? pRaw : (perfilNodosClean || 'VECINOS');
                let slugForzado = '';
                const instNorm = String(instClean || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
                const matchRef = (refsNodos || []).find((n) => {
                    const sNorm = String(n.slug || '').toLowerCase();
                    const nomNorm = String(n.nombre_marca || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
                    return (sNorm && instNorm.includes(sNorm)) || (nomNorm && instNorm.includes(nomNorm));
                });
                if (matchRef) {
                    slugForzado = matchRef.slug;
                    optPerfilDemo = matchRef.perfil_operativo || optPerfilDemo;
                }
                optTipoB2 = 'LINK_DEMO_NODO';
                optB2DemoTxt = aplicarClavijasTextoDeterministaWa(
                    nodosCaptacionCrm.formatearBurbuja2DemoNodo({
                        perfil: optPerfilDemo,
                        slug: slugForzado,
                        nodosReferencia: refsNodos
                    })
                );
            } else {
                optTipoB2 = 'VACIA';
            }
        } else if (esAgenteExternoLibre || esAgenteRecepcionTriage || esAgenteProspectoWeb || agenteFinal === 'SALUDO_PUNTUAL') {
            optTipoB2 = 'VACIA';
            optCods = [];
            optSugPdf = false;
            optSugPdfCc = false;
        } else {
            if (optTipoB2 === 'LINK_DEMO_NODO') optTipoB2 = 'VACIA';
            if (!tieneFichaBunker && (optTipoB2 === 'LINK_PORTAL' || optTipoB2 === 'LINK_SEGUIMIENTO_ORDEN')) {
                optTipoB2 = 'VACIA';
            }
            if (tipoPortalNorm === 'ENCARGADO_ARMADOR_PENDIENTE' && (optTipoB2 === 'LINK_PORTAL' || optTipoB2 === 'LINK_SEGUIMIENTO_ORDEN')) {
                optTipoB2 = 'VACIA';
            } else if (tipoPortalNorm === 'ENCARGADO_ARMADOR_PEDIDO' && optTipoB2 === 'LINK_SEGUIMIENTO_ORDEN') {
                optTipoB2 = 'VACIA';
            }
            if (optTipoB2 === 'SECUENCIA_OPERATIVA') {
                optB2Ped = aplicarClavijasTextoDeterministaWa(optRaw?.burbuja2_pedagogica || '')
                    .replace(/https?:\/\/\S+/gi, '[link a enviar]')
                    .trim();
                if (!optB2Ped) optTipoB2 = 'VACIA';
            }
            if (agenteFinal === 'RECLAMO_DEVOLUCION' && !instClean) {
                optTipoB2 = 'VACIA';
                optSugPdf = false;
                optCods = [];
            }
            if (Number(estadoCuentaDeterminista?.saldo_total || 0) <= 100) {
                optSugPdfCc = false;
            }
        }

        // Regla Capa A: Burbuja 3 vacía por defecto (solo habilitada en SECUENCIA_OPERATIVA de 3 globos)
        const optB3 = optTipoB2 === 'SECUENCIA_OPERATIVA'
            ? podarRellenoConversacionalWa(limpiarDominioTienda(aplicarClavijasTextoDeterministaWa(optRaw?.burbuja3_cierre || parsed.burbuja3_cierre || '')))
            : '';

        const etiqRaw = aplicarClavijasTextoDeterministaWa(optRaw?.etiqueta_corta || '').slice(0, 30).trim();
        return {
            id: `OPCION_${idxOpt + 1}`,
            etiqueta_corta: etiqRaw || (idxOpt === 0 ? 'Opción corta' : `Opción ${idxOpt + 1}`),
            recomendada: idxOpt === 0,
            burbuja1_dialogo: optB1,
            tipo_burbuja2_determinista: optTipoB2,
            burbuja2_pedagogica: optB2Ped,
            perfil_nodo_demo_sugerido: optPerfilDemo,
            burbuja2_demo_nodo_texto: optB2DemoTxt,
            burbuja3_cierre: optB3,
            codigos_articulos_seleccionados: optCods,
            sugerir_adjuntar_pdf: optSugPdf,
            sugerir_adjuntar_pdf_cc: optSugPdfCc,
            sugerir_adjuntar_video_nodos: Boolean(esAgenteNodos && detNodos?.sugerirVideoExplicativoNodos && idxOpt === 0)
        };
    };

    const rawOpciones = Array.isArray(parsed.opciones_respuesta) && parsed.opciones_respuesta.length > 0
        ? parsed.opciones_respuesta.slice(0, 3)
        : [];
    // Ordenar poniendo primero la marcada como recomendada por el especialista
    rawOpciones.sort((a, b) => (Boolean(b?.recomendada) ? 1 : 0) - (Boolean(a?.recomendada) ? 1 : 0));

    const candidatasBase = rawOpciones.length > 0
        ? rawOpciones
        : [{
            etiqueta_corta: 'Sugerencia principal',
            recomendada: true,
            burbuja1_dialogo: parsed.burbuja1_dialogo,
            tipo_burbuja2_determinista: parsed.tipo_burbuja2_determinista,
            burbuja2_pedagogica: parsed.burbuja2_pedagogica,
            perfil_nodo_demo_sugerido: parsed.perfil_nodo_demo_sugerido,
            burbuja3_cierre: parsed.burbuja3_cierre,
            codigos_articulos_seleccionados: parsed.codigos_articulos_seleccionados,
            sugerir_adjuntar_pdf: parsed.sugerir_adjuntar_pdf,
            sugerir_adjuntar_pdf_cc: parsed.sugerir_adjuntar_pdf_cc
        }];

    const opcionesBlindadas = [];
    const firmasOpciones = new Set();
    for (let i = 0; i < candidatasBase.length; i++) {
        const bl = blindarOpcionIndividual(candidatasBase[i], opcionesBlindadas.length);
        if (!bl.burbuja1_dialogo) continue;
        const firma = `${bl.burbuja1_dialogo.toLowerCase()}|${bl.tipo_burbuja2_determinista}|${bl.sugerir_adjuntar_pdf ? 1 : 0}|${bl.sugerir_adjuntar_pdf_cc ? 1 : 0}`;
        if (firmasOpciones.has(firma)) continue;
        firmasOpciones.add(firma);
        opcionesBlindadas.push(bl);
    }

    if (opcionesBlindadas.length === 0) {
        opcionesBlindadas.push(blindarOpcionIndividual({
            etiqueta_corta: 'Sugerencia principal',
            recomendada: true,
            burbuja1_dialogo: parsed.burbuja1_dialogo || '',
            tipo_burbuja2_determinista: parsed.tipo_burbuja2_determinista || 'VACIA',
            burbuja2_pedagogica: parsed.burbuja2_pedagogica || '',
            perfil_nodo_demo_sugerido: parsed.perfil_nodo_demo_sugerido || '',
            burbuja3_cierre: parsed.burbuja3_cierre || '',
            codigos_articulos_seleccionados: parsed.codigos_articulos_seleccionados || [],
            sugerir_adjuntar_pdf: parsed.sugerir_adjuntar_pdf,
            sugerir_adjuntar_pdf_cc: parsed.sugerir_adjuntar_pdf_cc
        }, 0));
    }

    const principal = opcionesBlindadas[0];
    const b1Final = principal.burbuja1_dialogo;
    const tipoB2Final = principal.tipo_burbuja2_determinista;
    const burbuja2PedagogicaFinal = principal.burbuja2_pedagogica;
    const perfilNodoDemoFinal = principal.perfil_nodo_demo_sugerido;
    const burbuja2DemoNodoTexto = principal.burbuja2_demo_nodo_texto;
    const b3Final = principal.burbuja3_cierre;
    const codsSel = principal.codigos_articulos_seleccionados;
    const sugerirPdfFinal = principal.sugerir_adjuntar_pdf;
    const sugerirPdfCcFinal = principal.sugerir_adjuntar_pdf_cc;
    const habilitarGestionFacturaFinal = (!esAgenteNodos && !esAgenteExternoLibre && !esAgenteRecepcionTriage && !esAgenteProspectoWeb) && (
        agenteFinal === 'RECLAMO_DEVOLUCION'
        || (Boolean(parsed.habilitar_gestion_factura) && /\b(nota\s+de\s+cr[eé]dito|nc\b|refactur|anular\s+factura|reclamo)\b/i.test(instClean))
    );
    const codsPdf = (!esAgenteNodos && !esAgenteExternoLibre && !esAgenteRecepcionTriage && !esAgenteProspectoWeb && Array.isArray(parsed.codigos_articulos_pdf_sugeridos))
        ? parsed.codigos_articulos_pdf_sugeridos.map(c => String(c || '').trim()).filter(Boolean)
        : [];

    const rawTriage = (parsed.triage_detectado && typeof parsed.triage_detectado === 'object') ? parsed.triage_detectado : null;
    let triageDetectadoFinal = null;
    if (rawTriage && (!tieneFichaBunker || esAgenteRecepcionTriage)) {
        const circRaw = String(rawTriage.circuito_sugerido || 'INDETERMINADO').trim().toUpperCase();
        const confRaw = String(rawTriage.confianza_encauce || 'BAJA').trim().toUpperCase();
        const nomCandRaw = String(rawTriage.nombre_interlocutor || '').trim();
        const nomValidado = whatsappIdentidadHelper.validarApodoConfirmadoWa(nomCandRaw, {
            nombreComercio: String(rawTriage.comercio_o_empresa || '').trim()
        });
        const faltanArr = Array.isArray(rawTriage.faltan_datos_clave)
            ? rawTriage.faltan_datos_clave
                .map(x => String(x || '').trim().toUpperCase())
                .filter(x => ['NOMBRE', 'ORIGEN_CONTACTO', 'INTENCION'].includes(x))
            : [];
        triageDetectadoFinal = {
            nombre_interlocutor: nomValidado || '',
            comercio_o_empresa: String(rawTriage.comercio_o_empresa || '').trim().slice(0, 120),
            origen_contacto: String(rawTriage.origen_contacto || '').trim().slice(0, 180),
            zona_o_localidad: String(rawTriage.zona_o_localidad || '').trim().slice(0, 100),
            intencion_resumen: aplicarClavijasTextoDeterministaWa(String(rawTriage.intencion_resumen || '').trim().slice(0, 90)),
            circuito_sugerido: CIRCUITOS_TRIAGE_VALIDOS.has(circRaw) ? circRaw : 'INDETERMINADO',
            confianza_encauce: ['BAJA', 'MEDIA', 'ALTA'].includes(confRaw) ? confRaw : 'BAJA',
            faltan_datos_clave: Array.from(new Set(faltanArr)),
            actualizado_en: new Date().toISOString()
        };
    }

    const frenteUtilizadoFinal = esAgenteNodos
        ? 'NODOS'
        : (esAgenteRecepcionTriage
            ? 'RECEPCION_TRIAGE'
            : (esAgenteProspectoWeb
                ? 'PROSPECTO_WEB'
                : (esAgenteExternoLibre ? (agenteFinal === 'PROVEEDOR_COMPRAS' ? 'PROVEEDOR' : 'PERSONAL') : 'MAYORISTA')));

    const resultadoBlindado = {
        usando_ia_real: true,
        _version_reglas_asistente: VERSION_REGLAS_ASISTENTE_WA,
        modo_credencial: cred.modo,
        carril_utilizado: carrilFinal,
        agente_utilizado: agenteFinal,
        frente_utilizado: frenteUtilizadoFinal,
        tipo_acceso_portal: (esAgenteNodos || esAgenteExternoLibre || esAgenteRecepcionTriage)
            ? 'NO_APLICA_NODO'
            : (tieneFichaBunker ? tipoPortalNorm : 'SIN_FICHA_BUNKER'),
        _usage: _ultimoUsageGemini || null,
        situacion_dialogo: String(parsed.situacion_dialogo || agenteFinal).trim(),
        titulo_intencion: aplicarClavijasTextoDeterministaWa(parsed.titulo_intencion || ''),
        asunto_email: String(canalSalida || 'whatsapp').trim().toLowerCase() === 'email'
            ? (String(parsed.asunto_email || '').replace(/^[¿¡]+/, '').trim().slice(0, 90)
                || `Consulta en LAMDA${contextoWebProspecto?.consulta_web?.codigo_consulta ? ` (${contextoWebProspecto.consulta_web.codigo_consulta})` : ''}`)
            : '',
        explicacion_razonamiento: aplicarClavijasTextoDeterministaWa(parsed.explicacion_razonamiento || ''),
        modo_accion_sugerido: String(parsed.modo_accion_sugerido || agenteFinal).trim(),
        codigos_articulos_seleccionados: codsSel,
        codigos_articulos_pdf_sugeridos: codsPdf,
        sugerir_adjuntar_pdf: sugerirPdfFinal,
        sugerir_adjuntar_pdf_cc: sugerirPdfCcFinal,
        sugerir_adjuntar_video_nodos: Boolean(esAgenteNodos && detNodos?.sugerirVideoExplicativoNodos),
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
        triage_detectado: triageDetectadoFinal,
        contexto_temporal_recepcion: esAgenteRecepcionTriage ? ctxTemporalRecepcion : null,
        opciones_respuesta: opcionesBlindadas,
        perfil_cadencia_determinista: (!esAgenteNodos && !esAgenteExternoLibre && !esAgenteRecepcionTriage && !esAgenteProspectoWeb) ? perfilCadenciaEfectivo : null,
        contexto_nodos_detectado: detNodos ? {
            es_frente_nodos: Boolean(detNodos.esFrenteNodos),
            en_seguimiento_nodos: Boolean(detNodos.enSeguimientoNodos),
            etapa_inferida: detNodos.etapaInferida,
            perfil_inferido: detNodos.perfilInferido,
            motivo_deteccion: detNodos.motivoDeteccion,
            pide_lista_precios_en_nodos: Boolean(detNodos.pideListaPreciosEnNodos),
            pide_explicacion_funcionamiento: Boolean(detNodos.pideExplicacionFuncionamiento),
            video_explicativo_ya_enviado: Boolean(detNodos.videoExplicativoYaEnviado),
            sugerir_video_explicativo_nodos: Boolean(detNodos.sugerirVideoExplicativoNodos),
            motivo_sugerencia_video_nodos: detNodos.motivoSugerenciaVideoNodos || '',
            cede_a_mayorista_por_ultimo_entrante: Boolean(detNodos.cedeAMayoristaPorUltimoEntrante)
        } : null
    };

    _cacheRazonamientoHibrido.set(cacheKey, { ts: Date.now(), data: resultadoBlindado });
    return resultadoBlindado;
}

module.exports = {
    VERSION_REGLAS_ASISTENTE_WA,
    CARRILES_AGENTES_WA,
    CIRCUITOS_TRIAGE_VALIDOS,
    AGENTES_NODOS_SET,
    AGENTES_EXTERNOS_LIBRES_SET,
    esAgenteEspecialistaNodos,
    esAgenteExternoNoB2B,
    DATOS_BANCARIOS_LAMDA,
    VERDADES_OPERATIVAS_LAMDA,
    REGLA_NAVAJA_Y_PINGPONG_WA,
    obtenerModoCredencialGemini,
    aplicarThinkingBudgetCeroSiFlash,
    aplicarClavijasTextoDeterministaWa,
    aplicarClavijasVozMartinRecepcionWa,
    calcularContextoTemporalRecepcionWa,
    construirContextoPoliticaProspectoB2B,
    podarRellenoConversacionalWa,
    quitarSaludoRepetidoSiYaHablamosHoy,
    construirPerfilCadenciaDeterminista,
    extraerAperturasSalientesPreviasWa,
    transcribirAudioOggConGemini,
    leerComprobanteImagenConGemini,
    resolverCarrilYAgenteEspecialista,
    construirPromptEspecialistaWa,
    razonarAsistenciaHibridaClienteWa,
    invalidarCacheRazonamientoWa
};
