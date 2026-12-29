/**
 * Helper Canónico Determinista de Identidad del Interlocutor en WhatsApp ($0 IA)
 * Sistema LAMDA — Consola Comercial & CRM WhatsApp
 *
 * Formato UMD: exporta via module.exports en Node.js y window.WhatsappIdentidadHelper en navegador.
 * Evita vocativos falsos o mal recortados del pushname de WhatsApp (ej. "Soy...", "Soy Emprendedora",
 * "Tienda Saludable") y aplica una escalera estricta de identidad:
 *   1. apodo_preferido confirmado por Martín
 *   2. (Si es teléfono compartido) solo autoidentificación reciente en los últimos 4 mensajes
 *   3. Autoidentificación explícita del interlocutor en la conversación ("Lorena es mi nombre", etc.)
 *   4. Vocativo real ya usado por nosotros en el mismo hilo ("Hola Lorena", "Buenas tardes, Lorena")
 *   5. Ficha verificada (bunker_clientes / bunker_prospectos.contacto_nombre / web_consultas_contacto.nombre)
 *   6. Perfil/agenda sanitizado (o vacío "" para saludar neutro sin inventar nombre)
 */

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.WhatsappIdentidadHelper = factory();
    }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
    'use strict';

    const TOKENS_NO_NOMBRE_PERSONA_LISTA = [
        // Presentaciones, verbos, saludos, conectores y muletillas
        'soy', 'somos', 'era', 'es', 'fue', 'estoy', 'estamos', 'hola', 'buen', 'buena', 'buenos', 'buenas',
        'dia', 'dias', 'tarde', 'tardes', 'noche', 'noches', 'che', 'dale', 'ok', 'okay', 'oka', 'okey',
        'genial', 'perfecto', 'impecable', 'barbaro', 'joya', 'listo', 'bueno', 'gracias', 'muchas', 'mil',
        'porfa', 'por', 'favor', 'mi', 'mis', 'tu', 'tus', 'su', 'sus', 'yo', 'el', 'la', 'los', 'las',
        'un', 'una', 'unos', 'unas', 'de', 'del', 'al', 'con', 'sin', 'para', 'sobre', 'desde', 'hasta',
        'como', 'todo', 'toda', 'todos', 'bien', 'aca', 'ahi', 'ahora', 'hoy', 'ayer', 'manana', 'siempre',
        'nunca', 'solo', 'solamente', 'justo', 'recien', 'ya', 'si', 'no', 'te', 'me', 'se', 'le', 'les',
        'nos', 'que', 'quien', 'cual', 'donde', 'cuando', 'porque', 'pero', 'mas', 'muy', 'algo', 'algun',
        'alguna', 'disculpa', 'perdon', 'consulta', 'duda', 'tema', 'pregunta', 'respuesta', 'nombre',
        'apellido', 'apodo', 'llamo', 'habla', 'hablo', 'escribo', 'escribe', 'contacto', 'saludos', 'saludo',
        'abrazo', 'beso', 'estimado', 'estimada', 'querido', 'querida', 'escuchame', 'fijate', 'decime',
        'mira', 'avisame', 'contame', 'pasame', 'mandame', 'espera', 'paso', 'mando', 'dejo', 'adjunto',
        'cualquier', 'cosa', 'cosita', 'hace', 'quedo', 'quedamos', 'vamos', 'queres', 'queria', 'necesitas',
        'tenes', 'podes',
        // Roles, oficios, comercios, ubicaciones y jerga comercial
        'tienda', 'online', 'nodo', 'nodos', 'almacen', 'dietetica', 'distribuidora', 'mayorista', 'minorista',
        'emprendedor', 'emprendedora', 'emprendimiento', 'revendedor', 'revendedora', 'comercio', 'comerciante',
        'local', 'negocio', 'empresa', 'mercado', 'autoservicio', 'minimercado', 'verduleria', 'panaderia',
        'panadero', 'panadera', 'pasteleria', 'pastelero', 'pastelera', 'reposteria', 'repostero', 'repostera',
        'cocinero', 'cocinera', 'nutricionista', 'fiambreria', 'kiosco', 'cafeteria', 'heladeria', 'gastronomia',
        'vinoteca', 'herboristeria', 'forrajeria', 'frutos', 'secos', 'natural', 'naturales', 'saludable',
        'saludables', 'organico', 'organicos', 'integral', 'integrales', 'gluten', 'celiaco', 'celiaca',
        'vegano', 'vegana', 'granola', 'granolas', 'semillas', 'harinas', 'mix', 'mixes', 'barritas',
        'ventas', 'venta', 'compras', 'compra', 'pedidos', 'pedido', 'orden', 'factura', 'saldo', 'pagos',
        'pago', 'transferencia', 'comprobante', 'cobranzas', 'admin', 'administracion', 'mostrador', 'deposito',
        'sucursal', 'recepcion', 'logistica', 'reparto', 'envio', 'entrega', 'flete', 'transporte', 'encargado',
        'encargada', 'empleado', 'empleada', 'dueno', 'duena', 'titular', 'socio', 'socia', 'cliente', 'clienta',
        'proveedor', 'proveedora', 'productor', 'productora', 'operador', 'operadora', 'asesor', 'asesora',
        'vendedor', 'vendedora', 'comprador', 'compradora', 'consumidor', 'final', 'particular', 'interesado',
        'interesada', 'nuevo', 'nueva', 'vecino', 'vecina', 'amigo', 'amiga', 'hermano', 'hermana', 'mama',
        'papa', 'hijo', 'hija', 'esposo', 'esposa', 'marido', 'mujer', 'familia', 'equipo', 'chicos', 'chicas',
        'gente', 'grupo', 'estudio', 'casa', 'don', 'dona', 'san', 'santa', 'villa', 'barrio', 'ciudad', 'zona',
        'centro', 'norte', 'sur', 'este', 'oeste', 'plata', 'platense', 'berisso', 'ensenada', 'caba', 'capital',
        'interior', 'argentina', 'info', 'oficial', 'web', 'portal', 'catalogo', 'lista', 'precios', 'precio',
        'stock', 'srl', 'sa', 'sas', 'sh', 'lamda', 'lamdaser', 'martin', 'whatsapp', 'usuario', 'perfil',
        // Extras frecuentes en saludos/tratamientos
        'maestro', 'campeon', 'crack', 'genio', 'capo', 'rey', 'reina', 'sr', 'sra', 'dr', 'dra', 'lic', 'ing'
    ];

    const TOKENS_NO_NOMBRE_PERSONA_WA = new Set(TOKENS_NO_NOMBRE_PERSONA_LISTA);

    const PREFIJOS_COMERCIO_PERFIL_WA = /^(?:diet[eé]tica|almac[eé]n|tienda|distribuidora|mayorista|mercado|autoservicio|minimercado|fiambrer[ií]a|panader[ií]a|pasteler[ií]a|verduler[ií]a|kiosco|cafeter[ií]a|helader[ií]a|herborister[ií]a|vinoteca|emprendimiento|log[ií]stica|transporte|flete|fletes|expreso|frutos\s+secos|estudio|grupo|familia)\b/i;

    const REGEX_RAZON_SOCIAL_O_COMERCIO = /\b(?:diet[eé]tica|almac[eé]n|tienda|distribuidora|mayorista|mercado|autoservicio|minimercado|fiambrer[ií]a|panader[ií]a|pasteler[ií]a|verduler[ií]a|kiosco|cafeter[ií]a|helader[ií]a|herborister[ií]a|vinoteca|emprendimiento|log[ií]stica|transporte|flete|fletes|expreso|frutos\s+secos|estudio|grupo|familia|s\.?\s*r\.?\s*l\.?|s\.?\s*a\.?s?\.?|s\.?\s*h\.?|naturale[sz]?|saludable[sz]?|forrajer[ií]a|granola)\b/i;

    const TITULOS_CORTOS_WA = new Set(['dr', 'dra', 'lic', 'sr', 'sra', 'ing', 'prof', 'arq', 'cr', 'cra']);

    const ORIGENES_AUTOMATICOS_SALIENTE_WA = new Set([
        'general',
        'lamda_factura',
        'lamda_imagen',
        'lamda_video',
        'lamda_laboratorio_real'
    ]);

    const REGEX_TEXTO_AUTOMATICO_SALIENTE_WA = /(?:AVISO\s+DE\s+ENSOBRADO|Acceso\s+Portal\s+B2B\s+LAMDA|Invitaci[oó]n\s+inicial\s+al\s+Portal|entrega\s+confirmada|Pedido\s*#\d+\s+entregado|comprobante\s+de\s+pago\s+recibido|extracto\s+de\s+cuenta\s+corriente|LAMDA\s+en\s+camino\s+con\s+su\s+pedido)/i;

    const REGEX_SUFIJO_OCUPACIONAL_GENTILICIO = /(?:ista|dor|dora|nte|ero|era|ense)$/i;

    function normalizarTokenNombreWa(raw) {
        return String(raw || '')
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z]/g, '')
            .trim();
    }

    function capitalizarNombreWa(raw) {
        const limpio = String(raw || '').trim();
        if (!limpio) return '';
        return limpio.charAt(0).toUpperCase() + limpio.slice(1).toLowerCase();
    }

    function pareceNombreComercioWa(texto) {
        const s = String(texto || '').trim();
        if (!s) return false;
        return REGEX_RAZON_SOCIAL_O_COMERCIO.test(s);
    }

    function esTokenNombrePersonaValidoWa(rawToken, opciones = {}) {
        const opts = opciones || {};
        const descartados = Array.isArray(opts.descartados) ? opts.descartados : [];
        const nombreComercio = String(opts.nombreComercio || '').trim();
        const permitirCorto2 = Boolean(opts.permitirCorto2);

        const rawStr = String(rawToken || '').trim();
        if (!rawStr) return false;

        // Rechazar truncamientos ("Soy...", "Lor…"), dígitos, @ o símbolos internos
        if (/\.{2,}|…/.test(rawStr)) return false;
        if (/[0-9@]/.test(rawStr)) return false;

        // Limpiar únicamente puntuación externa (comas, puntos sueltos, comillas, signos)
        const sinPuntuacionExterna = rawStr
            .replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '')
            .trim();
        if (!sinPuntuacionExterna) return false;

        // Verificar que solo contenga letras (sin símbolos internos como guiones, barras, emojis)
        if (!/^[A-ZÁÉÍÓÚÜÑa-záéíóúüñ]+$/.test(sinPuntuacionExterna)) return false;

        const norm = normalizarTokenNombreWa(sinPuntuacionExterna);
        const minLen = permitirCorto2 ? 2 : 3;
        if (!norm || norm.length < minLen || norm.length > 18) return false;

        if (TOKENS_NO_NOMBRE_PERSONA_WA.has(norm)) return false;

        if (descartados.length > 0) {
            const setDesc = new Set(descartados.map(normalizarTokenNombreWa).filter(Boolean));
            if (setDesc.has(norm)) return false;
        }

        // Solo excluir tokens del comercio cuando nombreComercio realmente parece empresa/comercio
        // (en prospectos sin ficha el frontend suele copiar el nombre de persona en clienteNombre)
        if (nombreComercio && pareceNombreComercioWa(nombreComercio)) {
            const comercioTokens = nombreComercio
                .split(/[\s,.\-\/|]+/)
                .map(normalizarTokenNombreWa)
                .filter(t => t.length >= 4);
            if (comercioTokens.includes(norm)) return false;
        }

        return true;
    }

    function limpiarDecoracionPerfilWa(texto) {
        return String(texto || '')
            .replace(/\([^)]*\)/g, ' ')
            .replace(/#\d+/g, ' ')
            .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}\u{200D}]/gu, ' ')
            .replace(/^[~\s.*_•:;,|+\\/-]+/, '')
            .replace(/^\d{1,5}[\s.\-_]+(?=\p{L})/u, '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function extraerNombreDeSegmentoPerfilWa(segmento, opciones = {}) {
        let seg = String(segmento || '').trim();
        if (!seg) return '';

        // Si empieza con un prefijo de comercio/empresa, no tomar la palabra siguiente como nombre
        if (PREFIJOS_COMERCIO_PERFIL_WA.test(seg)) return '';

        // Verificar si trae prefijo conversacional tipo "Soy Lorena", "Hola soy Lorena", "Soy...", "Yo soy..."
        const mSoy = seg.match(/^(?:hola\b[\s,!.]*)?(?:yo\s+)?soy\b[\s,:!.-]*(.*)$/i);
        if (mSoy) {
            const resto = String(mSoy[1] || '').trim();
            if (!resto || /^\.{2,}|^…/.test(resto)) return '';
            const primerTokResto = resto.split(/\s+/)[0] || '';
            if (!esTokenNombrePersonaValidoWa(primerTokResto, { ...opciones, permitirCorto2: false })) {
                return '';
            }
            const limpioResto = primerTokResto.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
            return capitalizarNombreWa(limpioResto);
        }

        // Sin prefijo "Soy": evaluar primer token útil ignorando títulos cortos (Dr, Sra, Lic...)
        const tokens = seg.split(/\s+/).filter(Boolean);
        for (let i = 0; i < Math.min(tokens.length, 2); i++) {
            const tk = tokens[i];
            if (/\.{2,}|…/.test(tk)) return '';
            const limpio = tk.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
            const norm = normalizarTokenNombreWa(limpio);
            if (TITULOS_CORTOS_WA.has(norm) && i === 0 && tokens[1]) {
                continue;
            }
            if (esTokenNombrePersonaValidoWa(tk, { ...opciones, permitirCorto2: false })) {
                return capitalizarNombreWa(limpio);
            }
            // No saltar a la segunda palabra si la primera era basura o comercial (ej. "Mi tienda", "La Granola", "Somos...")
            return '';
        }
        return '';
    }

    function extraerNombreSeguroDePerfilWa(textoPerfil, opciones = {}) {
        const crudo = String(textoPerfil || '').trim();
        if (!crudo) return '';

        const limpio = limpiarDecoracionPerfilWa(crudo);
        if (!limpio) return '';

        // Dividir por separadores de agenda ("034 María - Sopresatta", "Tienda Sol / Lorena")
        const segmentos = limpio
            .split(/\s+(?:[-|\/–—])\s+|\s*[|\/]\s*/)
            .map(s => limpiarDecoracionPerfilWa(s))
            .filter(Boolean);

        if (segmentos.length === 0) return '';

        // Intentar primero el segmento principal
        const primero = extraerNombreDeSegmentoPerfilWa(segmentos[0], opciones);
        if (primero) return primero;

        // Si el primer segmento era claramente un comercio y hay un segundo segmento explícito separado por " - " / " / ",
        // revisar si el segundo segmento es exclusivamente el nombre de una persona (ej. "Distribuidora Sol - Lorena")
        if (segmentos.length > 1 && PREFIJOS_COMERCIO_PERFIL_WA.test(segmentos[0])) {
            const seg2 = segmentos[1];
            const palabras2 = seg2.split(/\s+/).filter(Boolean);
            if (palabras2.length <= 2 && !PREFIJOS_COMERCIO_PERFIL_WA.test(seg2)) {
                const segundo = extraerNombreDeSegmentoPerfilWa(seg2, opciones);
                if (segundo) return segundo;
            }
        }

        return '';
    }

    function limpiarTextoMensajeParaIdentidad(raw) {
        return String(raw || '')
            .replace(/^📄\s*\[[^\]]+\]\s*/u, '')
            .replace(/^📎\s*\[[^\]]+\]\s*/u, '')
            .replace(/^🎤\s*Audio:\s*/i, '')
            .replace(/^["'“”«»]+|["'“”«»]+$/g, '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function esMensajeAudioTranscritoWa(m) {
        if (!m) return false;
        const tipo = String(m.tipo_mensaje || '').trim().toLowerCase();
        if (tipo === 'ptt' || tipo === 'audio') return true;
        const cuerpo = String(m.cuerpo || '').trim();
        return /^(?:🎤|🎙️)\s*(?:Audio|Mensaje\s+de\s+audio)/i.test(cuerpo) || /^Audio\s*:/i.test(cuerpo);
    }

    function extraerNombreAutoidentificadoEnHiloWa(mensajes = [], opciones = {}) {
        if (!Array.isArray(mensajes) || mensajes.length === 0) return null;

        for (let i = mensajes.length - 1; i >= 0; i--) {
            const m = mensajes[i];
            if (!m || m.from_me === true) continue;
            if (esMensajeAudioTranscritoWa(m)) continue;
            const txt = limpiarTextoMensajeParaIdentidad(m.cuerpo || '');
            if (!txt || txt.length < 4) continue;

            // Patrón A: "[Nombre] es mi nombre"
            const mA = txt.match(/(?:^|[,.!¡¿\s])([A-ZÁÉÍÓÚÜÑa-záéíóúüñ]{3,18})\s+es\s+mi\s+nombre\b/i);
            if (mA && mA[1] && esTokenNombrePersonaValidoWa(mA[1], { ...opciones, permitirCorto2: false })) {
                return { nombre: capitalizarNombreWa(mA[1]), origen: 'autoidentificacion_chat' };
            }

            // Patrón B: "mi nombre es [Nombre]" / "me llamo [Nombre]"
            const mB = txt.match(/\b(?:mi\s+nombre\s+es|me\s+llamo)\s+([A-ZÁÉÍÓÚÜÑa-záéíóúüñ]{3,18})\b/i);
            if (mB && mB[1] && esTokenNombrePersonaValidoWa(mB[1], { ...opciones, permitirCorto2: false })) {
                return { nombre: capitalizarNombreWa(mB[1]), origen: 'autoidentificacion_chat' };
            }

            // Patrón C: "te habla [Nombre]" / "les habla [Nombre]" / "acá te escribe [Nombre]"
            const mC = txt.match(/\b(?:te\s+habla|les\s+habla|ac[aá]\s+(?:te\s+)?(?:habla|escribe))\s+([A-ZÁÉÍÓÚÜÑa-záéíóúüñ]{3,18})\b/i);
            if (mC && mC[1] && esTokenNombrePersonaValidoWa(mC[1], { ...opciones, permitirCorto2: false })) {
                return { nombre: capitalizarNombreWa(mC[1]), origen: 'autoidentificacion_chat' };
            }

            // Patrón D: "Hola, soy [Nombre]" / "Soy [Nombre]" (con guardia extra anti-ocupación/gentilicio)
            const mD = txt.match(/(?:^|[,.!¡¿\n]\s*)(?:hola[,!.\s]+|buen(?:as|\s+d[ií]a|\s+d[ií]as)(?:\s+tardes|\s+noches)?[,!.\s]+)?(?:yo\s+)?soy\s+([A-ZÁÉÍÓÚÜÑa-záéíóúüñ]{3,18})(?=$|[\s,.!?;:])/i);
            if (mD && mD[1]) {
                const cand = mD[1];
                const idxCand = typeof mD.index === 'number' ? mD.index + mD[0].lastIndexOf(cand) : -1;
                const despues = idxCand >= 0 ? txt.slice(idxCand + cand.length, idxCand + cand.length + 12) : '';
                const empiezaMayus = /^[A-ZÁÉÍÓÚÜÑ]/.test(cand);
                const normCand = normalizarTokenNombreWa(cand);
                const bloqueadoOcupacional = REGEX_SUFIJO_OCUPACIONAL_GENTILICIO.test(normCand) && (
                    !empiezaMayus || /^\s+(?:de|del|en)\b/i.test(despues)
                );
                if (!bloqueadoOcupacional && esTokenNombrePersonaValidoWa(cand, { ...opciones, permitirCorto2: false })) {
                    return { nombre: capitalizarNombreWa(cand), origen: 'autoidentificacion_chat' };
                }
            }
        }

        return null;
    }

    function extraerVocativoUsadoPorNosotrosEnHiloWa(mensajes = [], opciones = {}) {
        if (!Array.isArray(mensajes) || mensajes.length === 0) return null;

        for (let i = mensajes.length - 1; i >= 0; i--) {
            const m = mensajes[i];
            if (!m || m.from_me !== true) continue;
            if (esMensajeAudioTranscritoWa(m)) continue;
            const orig = String(m.origen_envio || '').trim().toLowerCase();
            if (ORIGENES_AUTOMATICOS_SALIENTE_WA.has(orig)) continue;

            const raw = String(m.cuerpo || '').trim();
            if (!raw || REGEX_TEXTO_AUTOMATICO_SALIENTE_WA.test(raw)) continue;

            const limpio = limpiarTextoMensajeParaIdentidad(raw);
            if (!limpio || limpio.length < 4) continue;
            const primeraLinea = limpio.split(/\r?\n/)[0].slice(0, 100).trim();
            if (!primeraLinea) continue;

            let candidato = '';
            const mSaludo = primeraLinea.match(/^(?:hola|buen\s+d[ií]a|buenos\s+d[ií]as|buenas(?:\s+tardes|\s+noches)?|che|dale|ok|bien|gracias|impecable|genial|perfecto|b[aá]rbaro|joya)[,!.\s]+([A-ZÁÉÍÓÚÜÑa-záéíóúüñ]{2,18})(?=[\s,!?.:]|$)/i);
            if (mSaludo && mSaludo[1]) {
                candidato = mSaludo[1];
            } else {
                const mDirecto = primeraLinea.match(/^([A-ZÁÉÍÓÚÜÑa-záéíóúüñ]{2,18})[,!]\s+\S/);
                if (mDirecto && mDirecto[1]) {
                    candidato = mDirecto[1];
                } else {
                    const mPregunta = primeraLinea.match(/^(?:hola|buen\s+d[ií]a|buenas(?:\s+tardes|\s+noches)?)[,!.\s]+c[oó]mo\s+(?:est[aá]s|and[aá]s|va|ven[ií]s)[,\s]+([A-ZÁÉÍÓÚÜÑa-záéíóúüñ]{3,18})(?=[?!.,\s]|$)/i);
                    if (mPregunta && mPregunta[1]) {
                        candidato = mPregunta[1];
                    }
                }
            }

            if (candidato && esTokenNombrePersonaValidoWa(candidato, { ...opciones, permitirCorto2: true })) {
                return { nombre: capitalizarNombreWa(candidato), origen: 'vocativo_saliente_nuestro' };
            }
        }

        return null;
    }

    function validarApodoConfirmadoWa(apodoRaw, opciones = {}) {
        const s = String(apodoRaw || '').trim();
        if (!s) return '';
        if (/\.{2,}|…/.test(s)) return '';
        const primerTok = s.split(/\s+/)[0] || '';
        if (!esTokenNombrePersonaValidoWa(primerTok, { ...opciones, permitirCorto2: true })) {
            return '';
        }
        return s.split(/\s+/).length === 1
            ? capitalizarNombreWa(primerTok)
            : s.replace(/\s+/g, ' ').trim();
    }

    function resolverIdentidadInterlocutorWa({
        apodoPreferido = '',
        apodoOrigen = '',
        rolOperativo = null,
        esTelefonoCompartido = false,
        mensajes = [],
        contactoFichaBunker = '',
        contactoProspecto = '',
        nombreConsultaWeb = '',
        contactoNombre = '',
        pushnameWa = '',
        nombreComercio = '',
        descartados = []
    } = {}) {
        const opts = { descartados, nombreComercio };
        const origenApodoNorm = String(apodoOrigen || '').trim().toLowerCase();
        const esApodoExplicito = ['manual', 'edicion_borrador', 'chat_directo'].includes(origenApodoNorm);

        // Evaluar si la Ficha Búnker verificada trae un nombre de persona válido (ej: "Roxana", "Celeste", "Pato")
        const pushNorm = String(pushnameWa || '').trim().toLowerCase();
        const fichaBunkerTrim = String(contactoFichaBunker || '').trim();
        const fichaBunkerEsDistintaDePush = Boolean(fichaBunkerTrim && fichaBunkerTrim.toLowerCase() !== pushNorm);
        const nombreFichaBunkerValido = fichaBunkerEsDistintaDePush
            ? extraerNombreSeguroDePerfilWa(fichaBunkerTrim, opts)
            : '';

        // 1. Trato / apodo confirmado por Martín (manual / edición borrador / chat directo).
        //    Un apodo inferido por "vocativo_saliente_nuestro" jamás puede pisar un nombre verificado de ficha Búnker.
        const apodoValido = validarApodoConfirmadoWa(apodoPreferido, opts);
        if (apodoValido && (esApodoExplicito || !nombreFichaBunkerValido)) {
            return {
                nombre: apodoValido,
                origen: 'apodo_confirmado',
                confiableParaPersistir: false
            };
        }

        // 2. Teléfono compartido: solo aceptar autoidentificación explícita en texto (no audio) en los últimos 4 mensajes
        const esCompartido = Boolean(esTelefonoCompartido || String(rolOperativo || '').trim().toUpperCase() === 'COMPARTIDO');
        if (esCompartido) {
            const ultimos4 = Array.isArray(mensajes) ? mensajes.slice(-4) : [];
            const autoComp = extraerNombreAutoidentificadoEnHiloWa(ultimos4, opts);
            if (autoComp && autoComp.nombre) {
                return {
                    nombre: autoComp.nombre,
                    origen: autoComp.origen,
                    confiableParaPersistir: false
                };
            }
            return {
                nombre: '',
                origen: 'telefono_compartido_neutro',
                confiableParaPersistir: false
            };
        }

        // 3. Ficha verificada Búnker (máxima autoridad automática sobre transcripciones/vocativos del hilo)
        if (nombreFichaBunkerValido) {
            return {
                nombre: nombreFichaBunkerValido,
                origen: 'ficha_verificada',
                confiableParaPersistir: false
            };
        }

        // 4. Autoidentificación explícita del interlocutor en texto (no audio)
        const autoHilo = extraerNombreAutoidentificadoEnHiloWa(mensajes, opts);
        if (autoHilo && autoHilo.nombre) {
            return {
                nombre: autoHilo.nombre,
                origen: autoHilo.origen,
                confiableParaPersistir: true
            };
        }

        // 5. Vocativo real ya usado por nosotros en texto tipeado (no audio) en el mismo hilo
        const vocNuestro = extraerVocativoUsadoPorNosotrosEnHiloWa(mensajes, opts);
        if (vocNuestro && vocNuestro.nombre) {
            return {
                nombre: vocNuestro.nombre,
                origen: vocNuestro.origen,
                confiableParaPersistir: true
            };
        }

        // 6. Ficha Prospecto / Consulta Web
        const candidatosFicha = [
            String(contactoProspecto || '').trim(),
            String(nombreConsultaWeb || '').trim()
        ];
        for (const cand of candidatosFicha) {
            if (!cand) continue;
            const nom = extraerNombreSeguroDePerfilWa(cand, opts);
            if (nom) {
                return {
                    nombre: nom,
                    origen: 'ficha_verificada',
                    confiableParaPersistir: false
                };
            }
        }

        // 6. Perfil / agenda sanitizado (o neutro "" ante la duda)
        for (const cand of [contactoNombre, pushnameWa]) {
            if (!cand) continue;
            const nom = extraerNombreSeguroDePerfilWa(cand, opts);
            if (nom) {
                return {
                    nombre: nom,
                    origen: 'perfil_sanitizado',
                    confiableParaPersistir: false
                };
            }
        }

        return {
            nombre: '',
            origen: 'neutro_sin_nombre',
            confiableParaPersistir: false
        };
    }

    return {
        TOKENS_NO_NOMBRE_PERSONA_LISTA,
        TOKENS_NO_NOMBRE_PERSONA_WA,
        PREFIJOS_COMERCIO_PERFIL_WA,
        esMensajeAudioTranscritoWa,
        normalizarTokenNombreWa,
        capitalizarNombreWa,
        esTokenNombrePersonaValidoWa,
        extraerNombreSeguroDePerfilWa,
        extraerNombreAutoidentificadoEnHiloWa,
        extraerVocativoUsadoPorNosotrosEnHiloWa,
        validarApodoConfirmadoWa,
        resolverIdentidadInterlocutorWa
    };
}));
