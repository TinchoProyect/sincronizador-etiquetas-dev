/**
 * Servicio Compartido de Base de Datos y Cruce Inteligente para WhatsApp CRM Horizontal
 * Sistema LAMDA
 * 
 * Conecta el motor bidireccional de WhatsApp (puerto 3004) con la Pizarra y Consola CRM (puerto 3000).
 */

const pool = require('../usuarios/pool');
const nodosCaptacionCrm = require('./nodosCaptacionCrmService');
const whatsappIdentidadHelper = require('../shared/whatsappIdentidadHelper');

let tablasVerificadas = false;
let asegurarTablasPromise = null;
let cacheClientesBunker = null;
let cacheClientesTs = 0;
let cacheProveedores = null;
let cacheProveedoresTs = 0;
let cacheAislados = null;
let cacheAisladosTs = 0;
const CACHE_TTL_MS = 20000; // 20 segundos de caché para cruce ultrarrápido en ráfagas de mensajes

const TIPOS_MENSAJE_PROTOCOLO_IGNORADOS = new Set([
    'e2e_notification',
    'notification_template',
    'call_log',
    'revoked',
    'rich_response',
    'gp2',
    'protocol',
    'biz_content_placeholder',
    'ciphertext',
    'notification',
    'broadcast_notification',
    'group_notification',
    'unknown',
    'oversized',
    'hsm'
]);

const CATEGORIAS_CONTACTO_VALIDAS = new Set([
    'NUEVO_SIN_CLASIFICAR',
    'CLIENTE_BUNKER',
    'PROSPECTO',
    'PROSPECTO_NODO',
    'PROVEEDOR',
    'CONSULTA_MINORISTA',
    'PERSONAL',
    'IGNORADO_BOT'
]);

const CATEGORIAS_COMERCIALES_POSTERGABLES = new Set([
    'NUEVO_SIN_CLASIFICAR',
    'CLIENTE_BUNKER',
    'PROSPECTO',
    'PROSPECTO_NODO'
]);

const CATEGORIAS_ATENCION_ACTIVA_WA = new Set([
    'NUEVO_SIN_CLASIFICAR',
    'CLIENTE_BUNKER',
    'PROSPECTO',
    'PROSPECTO_NODO'
]);

const GESTOS_REACCION_NATIVA_LAMDA = ['👍🏼', '✅', '👌🏼', '🙋🏽‍♂️', '🙏🏼'];

function esChatComercialActivoParaPostergar(categoriaContacto, modoPrivacidad = 'ACTIVO') {
    const cat = String(categoriaContacto || '').trim().toUpperCase();
    const priv = String(modoPrivacidad || 'ACTIVO').trim().toUpperCase();
    return CATEGORIAS_COMERCIALES_POSTERGABLES.has(cat) && priv === 'ACTIVO';
}

/**
 * Determina si un evento/mensaje de WhatsApp es ruido técnico de protocolo (no conversacional)
 * que jamás debe guardarse como burbuja ni disparar alertas de "No leído".
 */
function esTipoMensajeProtocoloIgnorado(tipoMensaje, cuerpo = '') {
    const tipo = String(tipoMensaje || '').trim().toLowerCase();
    if (tipo && TIPOS_MENSAJE_PROTOCOLO_IGNORADOS.has(tipo)) {
        return true;
    }
    const txt = String(cuerpo || '').trim();
    if (/^💬\s*\[(e2e_notification|notification_template|call_log|revoked|rich_response|gp2|protocol|biz_content_placeholder|ciphertext|notification|broadcast_notification|group_notification|unknown)\]/i.test(txt)) {
        return true;
    }
    return false;
}

function normalizarTextoSimple(texto) {
    return String(texto || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9@\s]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function extraerTokensNombrePersona(texto) {
    const stopwords = new Set([
        'srl', 'soc', 'del', 'las', 'los', 'con', 'sin', 'por', 'para', 'contacto', 'lomas',
        'hermano', 'hermana', 'titular', 'cliente', 'tel', 'telefono', 'whatsapp', 'casa',
        'local', 'sucursal', 'dietetica', 'almacen', 'verduleria', 'mercado', 'sin', 'gluten',
        'calle', 'av', 'nro', 'num', 'la', 'el', 'de', 'y'
    ]);
    return normalizarTextoSimple(texto)
        .split(' ')
        .filter(w => w.length >= 3 && !/^\d+$/.test(w) && !stopwords.has(w));
}

function invalidarCacheCategoriasCrm() {
    cacheAislados = null;
    cacheAisladosTs = 0;
    cacheProveedores = null;
    cacheProveedoresTs = 0;
}

function esContactoBotOSpam(telefono, pushname, contactoNombre) {
    const tel = String(telefono || '').replace(/\D/g, '');
    if (!tel || tel === '0' || tel.length < 8) return true;
    const rawNames = [pushname, contactoNombre].map(s => String(s || '').trim()).filter(Boolean);
    for (const rn of rawNames) {
        if (rn.startsWith('@')) return true;
        const norm = normalizarTextoSimple(rn);
        if (/^(whatsapp|meta\s*ai|andreani|correo\s*argentino|oca\b|mercado\s*(libre|pago)|promociones\b|movistar\b|personal\s*flow|claro\b|claroargentina|tuenti\b|banco\s+|galicia\b|santander\b|bbva\b|macro\b|naranja\s*x|uala\b|brubank\b|pedidosya\b|rappi\b|uber\b|cabify\b|afip\b|arca\b|arba\b|edelap\b|camuzzi\b|absa\b)/i.test(norm)) {
            return true;
        }
    }
    return false;
}

function esContactoProveedorPorNombre(pushname, contactoNombre) {
    const comb = normalizarTextoSimple(`${pushname || ''} ${contactoNombre || ''}`);
    if (!comb) return false;
    return /\b(logistica|transporte|flete|fletes|expreso|mayorista|distribuidora|proveedor|kennilar|dicomere|villares|rtc|molino|frigorifico|importadora)\b/i.test(comb);
}

function esMensajeConsultaWebLamda(cuerpo = '') {
    const c = normalizarTextoSimple(cuerpo || '');
    if (!c) return false;
    return /(vi su pagina web|establecer contacto comercial|les escribo desde su pagina oficial|desde su pagina oficial|consulta desde el portal b2b|consulta web lamdaser|desde lamdaser com|vi en lamdaser com|te escribo desde lamdaser|lamdaser com comprar|lamdaser com emprender|lamdaser com productores|abrir mi propia tienda online|tienda online de alimentos saludables|abastecimiento mayorista|compra minorista|consumo personal|rondas de compra conjunta|pool de compras|pool mayorista|productor proveedor|productor\s*\/\s*proveedor|modelo de nodos|tienda marca blanca|solicite el alta mayorista en portal lamdaser|habilitar mi celular en portal lamdaser|alta comercial en portal lamdaser)/i.test(c);
}

function esTextoSoloTelefono(txt) {
    const s = String(txt || '').trim();
    if (!s) return true;
    return !/[a-záéíóúñ]/i.test(s);
}

function elegirMejorNombreContactoWa(...candidatos) {
    let primerNoVacio = '';
    for (const cand of candidatos) {
        const clean = String(cand || '').trim();
        if (!clean) continue;
        if (!primerNoVacio) primerNoVacio = clean;
        if (!esTextoSoloTelefono(clean)) return clean;
    }
    return primerNoVacio || null;
}

function esMensajeOfertaDeProveedorEntrante(cuerpoNorm = '') {
    const c = String(cuerpoNorm || '').trim();
    if (!c) return false;
    return /\b(somos\s+(?:productores?|importadores?|distribuidores?|fabricantes?|proveedores?|acopiadores?)|te\s+(?:ofrezco|ofrecemos|comparto\s+(?:nuestra|mi)|paso\s+(?:nuestra|mi)\s+(?:lista|catalogo)|acercamos)|les\s+(?:ofrecemos|pasamos|compartimos|acercamos)\s+(?:nuestra\s+)?(?:lista|catalogo|propuesta)|vendemos\s+por\s+mayor|abastecemos\s+a)\b/i.test(c);
}

function esConsultaComercialEntranteTexto(cuerpo = '') {
    const raw = String(cuerpo || '').replace(/^🎤\s*Audio:\s*/i, '').replace(/^["'“”]+|["'“”]+$/g, '').trim();
    const c = normalizarTextoSimple(raw);
    if (!c || c.length < 4) return false;
    if (esMensajeConsultaWebLamda(raw)) return true;
    if (esMensajeOfertaDeProveedorEntrante(c)) return false;

    // 1. Producto del rubro LAMDA + intención concreta de compra/precio/stock/mayorista/mostrador
    // Nota: "pasas" exige contexto sustantivo ("pasas de uva", "de pasas", "y pasas") para no confundirse con el verbo "me pasás / qué pasa".
    const mencionaProductoLamda = /\b(frutos?(?:\s+secos?)?|frutas?\s+(?:secas?|disecadas?|abrillantadas?|escurridas?|glaseadas?)|almendras?|nueces|nuez|castanas?|caju|pistachos?|avellanas?|mani|pasas?\s+de\s+uva|(?:de|y|con|sin)\s+pasas|ciruelas?|datiles?|higos?|damascos?|arandanos?|granolas?|mix(?:es)?|semillas?|chia|sesamo|girasol|lino|amapola|quinoa|avena|harinas?(?:\s+de\s+\w+|\s+integrales?|\s+integral)?|legumbres?|garbanzos?|lentejas?|porotos?|especias?|condimentos?|cacao|coco\s+rallado|aceite\s+de\s+coco|azucar\s+mascabo|barritas?(?:\s+de\s+cereal)?)\b/i.test(c);
    const mencionaIntencionCompra = /\b(precios?|valores|lista|catalogo|cotizacion|cuanto\s+(?:esta|estan|sale|salen|cuesta|cuestan|vale|valen)|a\s+cuanto|stock|tenes|tendrias?|tienen|trabajan|venden|vendes|comprar|encargar|pedir|por\s+mayor|mayoristas?|minoristas?|distribuidor(?:a|es)?|son\s+mayoristas?|venden\s+por\s+mayor|trabajan\s+por\s+mayor|hacen\s+(?:venta|envios?)\s+mayoristas?|bolsas?(?:\s+de)?|bultos?|kilos?|kg|local|mostrador)\b/i.test(c);
    if (mencionaProductoLamda && mencionaIntencionCompra) {
        return true;
    }

    // 2. Mención explícita de LAMDA + consulta comercial
    if (/\b(lamda|lamdaser)\b/i.test(c) && /\b(precios?|lista|catalogo|cotizacion|mayoristas?|minoristas?|por\s+mayor|comprar|pedido|stock|bultos?|bolsas?)\b/i.test(c)) {
        return true;
    }

    // 3. Rubro comprador explícito (dietética, almacén, comercio, gastronomía, emprendimiento) + pedido de lista/precios/abastecimiento
    const mencionaComercioComprador = /\b(?:tengo|tenemos|abrimos|estoy\s+armando|para\s+(?:mi|nuestro|una?))\s+(?:una?\s+)?(?:dietetica|almacen(?:\s+natural)?|comercio|local|emprendimiento|panaderia|pasteleria|heladeria|cafeteria|gastronomia|fiambreria|autoservicio|verduleria)\b/i.test(c);
    if (mencionaComercioComprador && /\b(precios?|lista|catalogo|valores|cotizacion|mayoristas?|por\s+mayor|comprar|abastec\w*|bultos?|bolsas?)\b/i.test(c)) {
        return true;
    }

    // 4. Consulta inequívoca de compra mayorista / presentaciones típicas LAMDA (2kg, 5kg, bulto cerrado)
    if (/\b(son\s+mayoristas?|venden\s+por\s+mayor|trabajan\s+por\s+mayor|hacen\s+(?:venta|envios?)\s+mayoristas?|lista\s+de\s+precios\s+(?:mayoristas?|por\s+mayor)|catalogo\s+mayorista|comprar?\s+por\s+mayor|precios?\s+(?:mayoristas?|por\s+mayor)|compra\s+minima\s+(?:mayorista|por\s+mayor)|bolsas?\s+de\s+(?:2|5|10)\s*(?:kg|kilos?)|bultos?\s+cerrados?)\b/i.test(c)) {
        return true;
    }

    return false;
}

const ORIGENES_AUTOMATICOS_SISTEMA_WA = new Set([
    'general',
    'lamda_factura',
    'lamda_documento',
    'lamda_imagen',
    'lamda_video',
    'lamda_seguimiento',
    'lamda_laboratorio_real'
]);

function esMensajePromesaRetomarLuego(cuerpo = '', origenEnvio = '') {
    const orig = String(origenEnvio || '').trim().toLowerCase();
    if (orig === 'lamda_posponer_ocupado') return true;
    if (ORIGENES_AUTOMATICOS_SISTEMA_WA.has(orig)) return false;

    const raw = String(cuerpo || '')
        .replace(/^🎤\s*Audio:\s*/i, '')
        .replace(/^["'“”]+|["'“”]+$/g, '')
        .trim();
    if (!raw || raw === '🎤 Mensaje de audio') return false;
    if (/^(?:📄|📷|📎|🎬)\s*\[/u.test(raw)) return false;

    const c = normalizarTextoSimple(raw);
    if (!c) return false;

    // 1. Expresiones explícitas de estar ocupado / en reparto / en producción / manejando
    const diceOcupado = /\b(estoy|ando|estamos|me\s+agarraste|justo\s+estoy)\s+(?:ahora\s+)?(?:en\s+)?(?:pleno\s+|medio\s+del?\s+)?(reparto|repartiendo|la\s+calle|manejando|produccion|produciendo|armando\s+pedidos|el\s+deposito|ocupad[oa]s?|con\s+entregas|en\s+reunion)\b/i.test(c);
    const prometeDespues = /\b(mas\s+tarde|despues|luego|en\s+un\s+rat(?:o|ito)|cuando\s+(?:termine|llegue|frene|pueda|vuelva|corte|me\s+desocupe)|ni\s+bien\s+(?:termine|llegue|me\s+desocupe|frene|pueda)|manana(?:\s+temprano|\s+a\s+primera\s+hora|\s+a\s+la\s+manana)?)\b/i.test(c)
        && /\b(te\s+(?:escribo|paso|respondo|contesto|mando|hablo|aviso|llamo|cotizo|confirmo)|me\s+ocupo|lo\s+veo|lo\s+vemos|lo\s+reviso|hablamos|nos\s+hablamos)\b/i.test(c);

    if (prometeDespues) return true;
    if (diceOcupado && /\b(mas\s+tarde|despues|luego|en\s+un\s+rat(?:o|ito)|manana|te\s+(?:escribo|paso|hablo|aviso|mando)|me\s+ocupo|lo\s+veo)\b/i.test(c)) {
        return true;
    }
    return false;
}

const TOKENS_CORTESIA_BREVE_PERMITIDOS = new Set([
    'a', 'vos', 'gracias', 'muchas', 'mil', 'muchisimas', 'de', 'nada',
    'no', 'hay', 'que', 'problema', 'dale', 'genial', 'buenisimo', 'perfecto',
    'barbaro', 'joya', 'listo', 'ok', 'oka', 'okey', 'abrazo', 'abrazote',
    'grande', 'un', 'beso', 'saludos', 'nos', 'hablamos', 'hasta', 'luego',
    'buena', 'jornada', 'todo', 'bien'
]);

const TOKENS_NUCLEO_CORTESIA_BREVE = new Set([
    'vos', 'gracias', 'nada', 'dale', 'genial', 'buenisimo', 'perfecto',
    'barbaro', 'joya', 'listo', 'ok', 'oka', 'okey', 'abrazo', 'abrazote',
    'beso', 'saludos'
]);

function esCierreCortesiaBreve(cuerpo = '', mediaFilename = '') {
    if (mediaFilename) return false;
    const raw = String(cuerpo || '').trim();
    if (!raw || raw.length > 42) return false;
    if (/https?:\/\/|\$|\d{2,}/i.test(raw)) return false;
    if (/^(?:📄|📷|📎|🎬|🎤)/u.test(raw)) return false;

    const c = normalizarTextoSimple(raw);
    if (!c) {
        // Solo emojis cortos (ej: "👍", "🙌", "🙋🏽‍♂️")
        return raw.length <= 14;
    }
    const tokens = c.split(' ').filter(Boolean);
    if (tokens.length === 0 || tokens.length > 6) return false;
    const todosCortesia = tokens.every((t) => TOKENS_CORTESIA_BREVE_PERMITIDOS.has(t));
    if (!todosCortesia) return false;
    return tokens.some((t) => TOKENS_NUCLEO_CORTESIA_BREVE.has(t));
}

function esContactoProspectoPorTexto(pushname, contactoNombre, cuerpo = '', mediaFilename = '') {
    const fn = normalizarTextoSimple(mediaFilename || '');
    if (/(cotizacion|lista.*precio|presupuesto|prospecto|catalogo)/i.test(fn)) return true;

    if (esMensajeConsultaWebLamda(cuerpo) || esConsultaComercialEntranteTexto(cuerpo)) return true;

    const c = normalizarTextoSimple(cuerpo || '');
    if (/(cotizacion_consulta_de_precios|prospecto|lista de precios lamda|portal b2b|invitacion.*portal)/i.test(c)) return true;

    const rawNom = String(pushname || contactoNombre || '').trim();
    // Código legacy numérico al inicio del nombre agendado (ej: "670 Abril")
    if (/^\d{2,4}\s+[a-záéíóúñ]/i.test(rawNom)) return true;

    const nomNorm = normalizarTextoSimple(rawNom);
    if (/\b(dietetica|almacen|verduleria|sin gluten|fiambreria|panaderia|kiosco|autoservicio|minimercado|granola|frutos secos|naturales|don emilio|pivara|sizglu)\b/i.test(nomNorm)) {
        return true;
    }
    return false;
}

async function obtenerDirectorioProveedores(forceRefresh = false) {
    const ahora = Date.now();
    if (!forceRefresh && cacheProveedores && (ahora - cacheProveedoresTs) < 60000) {
        return cacheProveedores;
    }
    try {
        const res = await pool.query(`SELECT id, nombre, contacto, telefono FROM public.proveedores`);
        const lista = res.rows.map(r => {
            const infoTel = analizarTelefono(r.telefono);
            return {
                id: r.id,
                nombreNorm: normalizarTextoSimple(r.nombre),
                contactoNorm: normalizarTextoSimple(r.contacto),
                cola10: infoTel.cola10,
                cola8: infoTel.cola8
            };
        });
        cacheProveedores = lista;
        cacheProveedoresTs = ahora;
        return lista;
    } catch (_) {
        cacheProveedores = [];
        cacheProveedoresTs = ahora;
        return [];
    }
}

async function esContactoProveedorRegistradoOPorNombre(telefono, pushname, contactoNombre) {
    if (esContactoProveedorPorNombre(pushname, contactoNombre)) {
        return true;
    }
    const proveedores = await obtenerDirectorioProveedores(false);
    const infoTel = analizarTelefono(telefono);
    return proveedores.some(p =>
        (p.cola10 && infoTel.cola10 && p.cola10.length === 10 && p.cola10 === infoTel.cola10) ||
        (p.cola8 && infoTel.cola8 && p.cola8.length >= 8 && p.cola8 === infoTel.cola8)
    );
}

const REGEX_EVIDENCIA_COMERCIAL_BUNKER_WA = /(presupuesto\s*n[º°]?|factura\s+[abc]\b|factura\s+\d{4}\s+\d+|factura\s+emitida\s+por\s+lamda|recibo\s+de\s+pago|rec\s*pago\s*\d+|entrega\s+confirmada|pedido\s*\d+\s+(?:ha\s+sido\s+)?entregado|(?:pedido\s+)?lamda\s+(?:esta\s+)?en\s+camino|cuenta\s*corriente\s*cb|\bnodo\b|bolsa\s+de\s+(?:\w+\s+){0,4}\d+\s*kilos?)/i;

const REGEX_HILO_PERSONAL_SOCIAL_DURO_WA = /\b(te\s+quiero|mamuuu|mamus|matilda\s+te\s+ama|zorritis|amigazo\s+querido|hola\s+tio+|graciass?\s+tio+|feliz\s+cumple|cenita\s+en\s+casa|carta\s+abierta|paquete\s+\d+\s*-|experiencia\s+coral|lisandro\s+aristimuno|concurso\s+de\s+musica|presentacion\s+del\s+ano\s+del\s+trio|cata\s+de\s+vinos|sushi\s+libre|copa\s+tenis\s+time|equipo\s+de\s+apoyo\s+de\s+pendulo|cliente:\s*serrano\s+martin\s+ignacio|net[\s-]*alliance|transportista\s+de\s+mercado\s+libre|no\s+te\s+escuche\s+cantar|horarios\s+cruzados|pablo\s+javier\s+serrano|hablar\s+en\s+caliente)\b/i;

function esHiloGenuinamentePersonalOSocial(textoConcat = '', pushname = '', contactoNombre = '') {
    const comb = normalizarTextoSimple(`${pushname || ''} ${contactoNombre || ''} ${textoConcat || ''}`);
    if (!comb) return false;
    return REGEX_HILO_PERSONAL_SOCIAL_DURO_WA.test(comb);
}

async function obtenerContextoAisladosPersonales(forceRefresh = false) {
    const ahora = Date.now();
    if (!forceRefresh && cacheAislados && (ahora - cacheAisladosTs) < 15000) {
        return cacheAislados;
    }
    try {
        // Solo considerar aislado un bunker_cliente_id si fue marcado MANUALMENTE como PERSONAL,
        // o si está en PERSONAL/OCULTO SIN evidencia transaccional comercial LAMDA (o CON marcadores personales/familiares).
        const res = await pool.query(`
            SELECT c.chat_id, c.bunker_cliente_id, c.cliente_nombre, c.contacto_nombre, c.pushname_wa,
                   c.categoria_manual, c.modo_privacidad, c.categoria_contacto,
                   EXISTS (
                       SELECT 1 FROM public.crm_whatsapp_mensajes m
                       WHERE (
                           m.chat_id = c.chat_id
                           OR (
                               c.bunker_cliente_id IS NOT NULL
                               AND m.chat_id IN (
                                   SELECT c2.chat_id
                                   FROM public.crm_whatsapp_chats c2
                                   WHERE c2.bunker_cliente_id = c.bunker_cliente_id
                               )
                           )
                       )
                         AND m.cuerpo ~* '(presupuesto\\s*n[º°]?|factura\\s+[abc]\\b|factura-\\d{4}-\\d+|factura\\s+emitida\\s+por\\s+lamda|recibo\\s+de\\s+pago|rec-pago-|entrega\\s+confirmada|pedido\\s*#?\\d+\\s+(ha\\s+sido\\s+)?entregado|lamda\\s+(est[aá]\\s+)?en\\s+camino|cuenta_corriente_cb-|\\bnodo\\b|bolsa\\s+de\\s+\\w+)'
                   ) AS tiene_evidencia_comercial,
                   EXISTS (
                       SELECT 1 FROM public.crm_whatsapp_mensajes m
                       WHERE m.chat_id = c.chat_id
                         AND m.cuerpo ~* '(te\\s+quiero|mamuuu|matilda\\s+te\\s+ama|zorritis|amigazo\\s+querido|hola\\s+tio+|feliz\\s+cumple)'
                   ) AS tiene_marcador_personal
            FROM public.crm_whatsapp_chats c
            WHERE (c.bunker_cliente_id IS NOT NULL AND (c.modo_privacidad = 'OCULTO' OR c.categoria_contacto = 'PERSONAL'))
               OR (c.categoria_manual = true AND c.categoria_contacto = 'PERSONAL')
        `);
        const bunkerIdsAislados = new Set();
        const chatIdsAislados = new Set();
        const gruposTokensPersona = [];
        for (const r of res.rows) {
            const esAisladoReal = Boolean(r.categoria_manual && r.categoria_contacto === 'PERSONAL')
                || Boolean(r.tiene_marcador_personal)
                || (r.bunker_cliente_id && !r.tiene_evidencia_comercial);
            if (!esAisladoReal) continue;

            if (r.chat_id) chatIdsAislados.add(String(r.chat_id));
            if (r.bunker_cliente_id) bunkerIdsAislados.add(Number(r.bunker_cliente_id));
            // Construir conjuntos de tokens de nombre (ej. "edit agustina nunez" -> ['edit','agustina','nunez'])
            const tokens = Array.from(new Set([
                ...extraerTokensNombrePersona(r.cliente_nombre),
                ...extraerTokensNombrePersona(r.pushname_wa),
                ...extraerTokensNombrePersona(r.contacto_nombre)
            ]));
            if (tokens.length >= 2) {
                gruposTokensPersona.push(new Set(tokens));
            }
        }
        cacheAislados = { bunkerIdsAislados, chatIdsAislados, gruposTokensPersona };
        cacheAisladosTs = ahora;
        return cacheAislados;
    } catch (_) {
        return { bunkerIdsAislados: new Set(), chatIdsAislados: new Set(), gruposTokensPersona: [] };
    }
}

function coincidePersonaAisladaPorNombre(gruposTokensPersona, ...textos) {
    if (!gruposTokensPersona || gruposTokensPersona.length === 0) return false;
    const tokensCandidato = Array.from(new Set(textos.flatMap(t => extraerTokensNombrePersona(t))));
    if (tokensCandidato.length < 2) return false;
    for (const grupoSet of gruposTokensPersona) {
        let matches = 0;
        for (const tk of tokensCandidato) {
            if (grupoSet.has(tk)) matches++;
        }
        if (matches >= 2) return true;
    }
    return false;
}

async function determinarCategoriaContactoAutomatica({
    telefono,
    pushname,
    contactoNombre,
    bunkerClienteId = null,
    esClienteBunker = false,
    modoPrivacidad = 'ACTIVO',
    cuerpo = '',
    mediaFilename = '',
    tienePdfComercial = false,
    fromMe = false,
    tieneEntrantes = undefined
}) {
    const aislados = await obtenerContextoAisladosPersonales(false);
    const huboEntrante = tieneEntrantes !== undefined ? Boolean(tieneEntrantes) : !Boolean(fromMe);

    // 1. Cliente Búnker: es CLIENTE_BUNKER salvo que su ficha esté aislada manualmente/genuinamente como OCULTO/PERSONAL
    if (bunkerClienteId || esClienteBunker) {
        if (modoPrivacidad === 'OCULTO' && bunkerClienteId && aislados.bunkerIdsAislados.has(Number(bunkerClienteId))) {
            return 'PERSONAL';
        }
        if (bunkerClienteId && aislados.bunkerIdsAislados.has(Number(bunkerClienteId))) {
            return 'PERSONAL';
        }
        return 'CLIENTE_BUNKER';
    }

    // 2. Bots / Spam / Operadoras / Couriers automáticos
    if (esContactoBotOSpam(telefono, pushname, contactoNombre)) {
        return 'IGNORADO_BOT';
    }

    // 3. Propagación por nombre a 2dos teléfonos de personas marcadas genuinamente como OCULTO / PERSONAL
    if (coincidePersonaAisladaPorNombre(aislados.gruposTokensPersona, pushname, contactoNombre)) {
        return 'PERSONAL';
    }

    // 4. Proveedores registrados en public.proveedores (o por nombre comercial inequívoco)
    if (!esMensajeConsultaWebLamda(cuerpo) && await esContactoProveedorRegistradoOPorNombre(telefono, pushname, contactoNombre)) {
        return 'PROVEEDOR';
    }

    // 5. Señal explícita de Captación de Nodos (contacto externo sin ficha Búnker) -> PROSPECTO_NODO activo
    if (nodosCaptacionCrm.esTextoSenalNodosParaCategoria(cuerpo, mediaFilename)) {
        return 'PROSPECTO_NODO';
    }

    // 6. Consulta entrante verificada desde lamdaser.com -> PROSPECTO activo
    if (esMensajeConsultaWebLamda(cuerpo)) {
        return 'PROSPECTO';
    }

    // 7. Envío saliente nuestro de PDF/cotización comercial -> PROSPECTO activo
    if (tienePdfComercial) {
        return 'PROSPECTO';
    }

    // 8. REGLA DE ORO (Cero Contactos Entrantes Invisibles):
    //    Todo contacto desconocido con mensaje entrante (!fromMe / tieneEntrantes) nace VISIBLE
    //    en NUEVO_SIN_CLASIFICAR (ACTIVO) para que Martín y el asistente de recepción lo encaucen.
    if (huboEntrante) {
        return 'NUEVO_SIN_CLASIFICAR';
    }

    // 9. Único caso que nace como PERSONAL: chat iniciado exclusivamente por Martín sin señal comercial ni proveedor
    if (esContactoProspectoPorTexto(pushname, contactoNombre, cuerpo, mediaFilename)) {
        return 'PROSPECTO';
    }

    return 'PERSONAL';
}

/**
 * Extrae únicamente dígitos y calcula colas de comparación (8 y 10 dígitos)
 * para tolerar cualquier formato argentino (0, 15, +54, 549, guiones, espacios).
 * Blindaje @lid: si el JID es @lid y no corresponde a un teléfono argentino real,
 * NO antepone '549' ni genera cola8/cola10 falsas para evitar cruces erróneos.
 */
function analizarTelefono(raw) {
    if (!raw) return { limpio: '', cola10: '', cola8: '', cola7: '', esLid: false };
    const rawStr = String(raw).trim();
    const esLidJid = rawStr.toLowerCase().endsWith('@lid');
    // Quitar sufijo @c.us, @s.whatsapp.net o @lid si viene un JID
    const sinDominio = rawStr.split('@')[0];
    let limpio = sinDominio.replace(/[^0-9]/g, '').trim();

    if (!limpio) return { limpio: '', cola10: '', cola8: '', cola7: '', esLid: esLidJid };

    if (esLidJid && !(/^549[1-9]\d{9}$/.test(limpio) || /^54[1-9]\d{9}$/.test(limpio))) {
        return { limpio, cola10: '', cola8: '', cola7: '', esLid: true };
    }

    // Normalizar prefijos argentinos comunes para obtener número nacional
    let nacional = limpio;
    if (nacional.startsWith('549') && nacional.length >= 12) {
        nacional = nacional.substring(3);
    } else if (nacional.startsWith('54') && nacional.length >= 11) {
        nacional = nacional.substring(2);
    }
    if (nacional.startsWith('0')) {
        nacional = nacional.substring(1);
    }

    const cola10 = nacional.length >= 10 ? nacional.slice(-10) : nacional;
    const cola8 = nacional.length >= 8 ? nacional.slice(-8) : nacional;
    const cola7 = nacional.length >= 7 ? nacional.slice(-7) : nacional;

    // Formato canónico 549...
    let canonico = limpio;
    if (cola10.length === 10 && !limpio.startsWith('54')) {
        canonico = '549' + cola10;
    }

    return { limpio: canonico, cola10, cola8, cola7, esLid: false };
}

/**
 * Asegura la existencia de las tablas de WhatsApp CRM Bidireccional en PostgreSQL
 */
async function asegurarTablasCrmWhatsapp() {
    if (tablasVerificadas) return;
    if (asegurarTablasPromise) return asegurarTablasPromise;
    asegurarTablasPromise = (async () => {
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS public.crm_whatsapp_chats (
                id SERIAL PRIMARY KEY,
                chat_id VARCHAR(120) UNIQUE NOT NULL,
                telefono_normalizado VARCHAR(40) NOT NULL,
                ultimos_digitos VARCHAR(15),
                bunker_cliente_id INTEGER REFERENCES public.bunker_clientes(id) ON DELETE SET NULL,
                cliente_nombre VARCHAR(255),
                codigo_bunker_cliente VARCHAR(60),
                contacto_nombre VARCHAR(255),
                contacto_cargo VARCHAR(120),
                pushname_wa VARCHAR(255),
                es_cliente_bunker BOOLEAN DEFAULT false,
                vinculacion_manual BOOLEAN DEFAULT false,
                modo_privacidad VARCHAR(40) DEFAULT 'ACTIVO',
                silenciado_hasta TIMESTAMP NULL,
                etiqueta_crm VARCHAR(60) NULL,
                nota_rapida TEXT NULL,
                esperando_respuesta BOOLEAN DEFAULT false,
                no_leidos INTEGER DEFAULT 0,
                ultimo_mensaje_texto TEXT,
                ultimo_mensaje_from_me BOOLEAN DEFAULT false,
                ultimo_mensaje_ack INTEGER DEFAULT 0,
                ultimo_mensaje_at TIMESTAMP DEFAULT NOW(),
                created_at TIMESTAMP DEFAULT NOW(),
                updated_at TIMESTAMP DEFAULT NOW()
            );

            CREATE INDEX IF NOT EXISTS idx_crm_wa_chats_bunker_id ON public.crm_whatsapp_chats(bunker_cliente_id);
            CREATE INDEX IF NOT EXISTS idx_crm_wa_chats_esperando ON public.crm_whatsapp_chats(esperando_respuesta, modo_privacidad);
            CREATE INDEX IF NOT EXISTS idx_crm_wa_chats_ultimo_at ON public.crm_whatsapp_chats(ultimo_mensaje_at DESC);

            CREATE TABLE IF NOT EXISTS public.crm_whatsapp_mensajes (
                id SERIAL PRIMARY KEY,
                msg_id VARCHAR(180) UNIQUE NOT NULL,
                chat_id VARCHAR(120) NOT NULL,
                bunker_cliente_id INTEGER NULL,
                from_me BOOLEAN NOT NULL DEFAULT false,
                cuerpo TEXT,
                tipo_mensaje VARCHAR(40) DEFAULT 'chat',
                media_filename VARCHAR(255) NULL,
                media_mimetype VARCHAR(100) NULL,
                ack INTEGER DEFAULT 1,
                origen_envio VARCHAR(50) DEFAULT 'whatsapp',
                fecha_mensaje TIMESTAMP NOT NULL DEFAULT NOW(),
                created_at TIMESTAMP DEFAULT NOW()
            );

            CREATE INDEX IF NOT EXISTS idx_crm_wa_msg_chat_fecha ON public.crm_whatsapp_mensajes(chat_id, fecha_mensaje DESC);
        `);
        await pool.query(`
            ALTER TABLE public.crm_whatsapp_chats
            ADD COLUMN IF NOT EXISTS categoria_contacto VARCHAR(24) NOT NULL DEFAULT 'SIN_CLASIFICAR';

            ALTER TABLE public.crm_whatsapp_chats
            ADD COLUMN IF NOT EXISTS categoria_manual BOOLEAN NOT NULL DEFAULT false;

            CREATE INDEX IF NOT EXISTS idx_crm_wa_chats_categoria
            ON public.crm_whatsapp_chats(categoria_contacto, esperando_respuesta);

            ALTER TABLE public.crm_whatsapp_chats
            ADD COLUMN IF NOT EXISTS rol_operativo VARCHAR(32) NULL;

            ALTER TABLE public.crm_whatsapp_chats
            ADD COLUMN IF NOT EXISTS rol_manual BOOLEAN NOT NULL DEFAULT false;

            ALTER TABLE public.crm_whatsapp_chats
            ADD COLUMN IF NOT EXISTS apodo_preferido VARCHAR(60) NULL;

            ALTER TABLE public.crm_whatsapp_chats
            ADD COLUMN IF NOT EXISTS memoria_trato_json JSONB NOT NULL DEFAULT '{}'::jsonb;

            CREATE INDEX IF NOT EXISTS idx_crm_wa_chats_rol_operativo
            ON public.crm_whatsapp_chats(rol_operativo);

            ALTER TABLE public.crm_whatsapp_chats
            ADD COLUMN IF NOT EXISTS frente_activo VARCHAR(30) NOT NULL DEFAULT 'AUTO';

            ALTER TABLE public.crm_whatsapp_chats
            ADD COLUMN IF NOT EXISTS nodo_captacion_json JSONB NOT NULL DEFAULT '{}'::jsonb;

            ALTER TABLE public.crm_whatsapp_chats
            ADD COLUMN IF NOT EXISTS atendido_hasta_at TIMESTAMPTZ NULL;

            ALTER TABLE public.crm_whatsapp_chats
            ADD COLUMN IF NOT EXISTS marcado_pendiente_manual BOOLEAN NOT NULL DEFAULT false;

            ALTER TABLE public.crm_whatsapp_chats
            ADD COLUMN IF NOT EXISTS postergado_motivo VARCHAR(40) NULL;

            ALTER TABLE public.crm_whatsapp_chats
            ADD COLUMN IF NOT EXISTS postergado_at TIMESTAMPTZ NULL;

            ALTER TABLE public.crm_whatsapp_chats
            ADD COLUMN IF NOT EXISTS triage_recepcion_json JSONB NOT NULL DEFAULT '{}'::jsonb;

            CREATE INDEX IF NOT EXISTS idx_crm_wa_chats_frente_activo
            ON public.crm_whatsapp_chats(frente_activo, categoria_contacto);

            ALTER TABLE public.crm_whatsapp_mensajes
            ADD COLUMN IF NOT EXISTS reacciones_json JSONB NOT NULL DEFAULT '{}'::jsonb;
        `);
        await pool.query(`
            ALTER TABLE public.factura_cuenta_corriente_movimientos
            ADD COLUMN IF NOT EXISTS origen_tipo VARCHAR(100) GENERATED ALWAYS AS (tipo_comprobante) STORED;
        `).catch(() => {});
        tablasVerificadas = true;
        console.log('✅ [CRM-WHATSAPP-DB] Tablas crm_whatsapp_chats y crm_whatsapp_mensajes verificadas.');
        await sembrarDirectorioClientesEnChats();
        await deduplicarAdjuntosSalientesDuplicados().catch(errDup => {
            console.warn('⚠️ [CRM-WHATSAPP-DB] Error en deduplicación inicial de adjuntos:', errDup.message);
        });
        await limpiarMensajesProtocoloHistoricos().catch(errProto => {
            console.warn('⚠️ [CRM-WHATSAPP-DB] Error limpiando mensajes de protocolo:', errProto.message);
        });
        await rescatarOportunidadesComercialesSepultadasIdempotente().catch(errResc => {
            console.warn('⚠️ [CRM-WHATSAPP-DB] Error rescatando oportunidades comerciales sepultadas:', errResc.message);
        });
        await clasificarChatsExistentesIdempotente().catch(errCat => {
            console.warn('⚠️ [CRM-WHATSAPP-DB] Error clasificando categorías iniciales de chats:', errCat.message);
        });
        await clasificarRolesOperativosExistentesIdempotente().catch(errRol => {
            console.warn('⚠️ [CRM-WHATSAPP-DB] Error clasificando roles operativos iniciales:', errRol.message);
        });
        await clasificarFrenteNodosExistentesIdempotente().catch(errNodos => {
            console.warn('⚠️ [CRM-WHATSAPP-DB] Error clasificando hilos de Captación de Nodos iniciales:', errNodos.message);
        });
        await resguardarPrimerosContactosSinGestionIdempotente().catch(errResg => {
            console.warn('⚠️ [CRM-WHATSAPP-DB] Error resguardando primeros contactos sin gestión:', errResg.message);
        });
        await pool.query(`
            UPDATE public.crm_whatsapp_chats
            SET categoria_contacto = 'CLIENTE_BUNKER',
                updated_at = NOW()
            WHERE categoria_contacto = 'CLIENTE_B2B'
              AND bunker_cliente_id IS NOT NULL
        `).catch(() => {});
        await pool.query(`
            WITH curados AS (
                UPDATE public.crm_whatsapp_chats
                SET apodo_preferido = NULL,
                    memoria_trato_json = COALESCE(memoria_trato_json, '{}'::jsonb) - 'apodo' - 'apodo_origen',
                    updated_at = NOW()
                WHERE bunker_cliente_id IS NOT NULL
                  AND apodo_preferido IS NOT NULL
                  AND COALESCE(memoria_trato_json->>'apodo_origen', '') = 'vocativo_saliente_nuestro'
                  AND NULLIF(TRIM(COALESCE(contacto_nombre, '')), '') IS NOT NULL
                  AND LOWER(TRIM(apodo_preferido)) <> LOWER(SPLIT_PART(TRIM(contacto_nombre), ' ', 1))
                RETURNING bunker_cliente_id
            )
            UPDATE public.crm_cliente_sintesis_memoria
            SET razonamiento_ia_json = NULL,
                ultimo_msg_id_razonado = 0
            WHERE cliente_bunker_id IN (SELECT DISTINCT bunker_cliente_id FROM curados)
        `).catch(() => {});
        // Auto-heal idempotente 1: recuperar nombre real de consultas web verificadas en chats guardados solo con dígitos
        await pool.query(`
            WITH web_nom AS (
                SELECT DISTINCT ON (RIGHT(REGEXP_REPLACE(COALESCE(telefono_canonico, ''), '[^0-9]', '', 'g'), 10))
                    RIGHT(REGEXP_REPLACE(COALESCE(telefono_canonico, ''), '[^0-9]', '', 'g'), 10) AS tel10,
                    TRIM(nombre) AS nombre_web
                FROM public.web_consultas_contacto
                WHERE canal_preferido = 'whatsapp'
                  AND estado_verificacion = 'VERIFICADO'
                  AND NULLIF(TRIM(COALESCE(nombre, '')), '') IS NOT NULL
                  AND LENGTH(REGEXP_REPLACE(COALESCE(telefono_canonico, ''), '[^0-9]', '', 'g')) >= 10
                ORDER BY RIGHT(REGEXP_REPLACE(COALESCE(telefono_canonico, ''), '[^0-9]', '', 'g'), 10),
                         created_at DESC
            )
            UPDATE public.crm_whatsapp_chats c
            SET contacto_nombre = wn.nombre_web,
                pushname_wa = CASE WHEN NULLIF(TRIM(COALESCE(c.pushname_wa, '')), '') IS NULL THEN wn.nombre_web ELSE c.pushname_wa END,
                updated_at = NOW()
            FROM web_nom wn
            WHERE c.bunker_cliente_id IS NULL
              AND LENGTH(REGEXP_REPLACE(COALESCE(c.telefono_normalizado, ''), '[^0-9]', '', 'g')) >= 10
              AND RIGHT(REGEXP_REPLACE(COALESCE(c.telefono_normalizado, ''), '[^0-9]', '', 'g'), 10) = wn.tel10
              AND (
                  c.contacto_nombre IS NULL
                  OR TRIM(c.contacto_nombre) = ''
                  OR TRIM(c.contacto_nombre) ~ '^[0-9+\\s()-]+$'
              )
        `).catch(() => {});
        // Auto-heal idempotente 2: cerrar consultas web pendientes cuando ya hubo respuesta humana saliente posterior en WhatsApp
        await pool.query(`
            UPDATE public.web_consultas_contacto w
            SET estado_gestion = CASE WHEN COALESCE(w.estado_gestion, 'PENDIENTE') IN ('PENDIENTE', 'EN_PROCESO') THEN 'ATENDIDO' ELSE w.estado_gestion END,
                atendido_at = COALESCE(w.atendido_at, NOW()),
                atendido_por = COALESCE(NULLIF(TRIM(w.atendido_por), ''), 'Consola WhatsApp'),
                ultima_respuesta_at = COALESCE(w.ultima_respuesta_at, sub.ultima_resp_at),
                ultima_respuesta_canal = COALESCE(NULLIF(TRIM(w.ultima_respuesta_canal), ''), 'whatsapp'),
                leido = TRUE,
                despejado_pizarra = TRUE
            FROM (
                SELECT w2.id AS web_id,
                       MAX(m.fecha_mensaje) AS ultima_resp_at
                FROM public.web_consultas_contacto w2
                JOIN public.crm_whatsapp_chats c
                  ON LENGTH(REGEXP_REPLACE(COALESCE(w2.telefono_canonico, ''), '[^0-9]', '', 'g')) >= 10
                 AND LENGTH(REGEXP_REPLACE(COALESCE(c.telefono_normalizado, ''), '[^0-9]', '', 'g')) >= 10
                 AND RIGHT(REGEXP_REPLACE(COALESCE(c.telefono_normalizado, ''), '[^0-9]', '', 'g'), 10)
                     = RIGHT(REGEXP_REPLACE(COALESCE(w2.telefono_canonico, ''), '[^0-9]', '', 'g'), 10)
                JOIN public.crm_whatsapp_mensajes m
                  ON m.chat_id = c.chat_id
                 AND m.from_me = TRUE
                 AND m.fecha_mensaje > w2.created_at
                 AND COALESCE(m.origen_envio, 'whatsapp') NOT IN ('general', 'lamda_factura', 'lamda_imagen', 'lamda_video', 'lamda_laboratorio_real')
                WHERE w2.canal_preferido = 'whatsapp'
                  AND w2.estado_verificacion = 'VERIFICADO'
                  AND (
                      COALESCE(w2.estado_gestion, 'PENDIENTE') IN ('PENDIENTE', 'EN_PROCESO')
                      OR COALESCE(w2.despejado_pizarra, FALSE) = FALSE
                  )
                GROUP BY w2.id
            ) sub
            WHERE w.id = sub.web_id
        `).catch(() => {});
    } catch (error) {
        console.error('❌ [CRM-WHATSAPP-DB] Error verificando tablas:', error.message);
    } finally {
        asegurarTablasPromise = null;
    }
    })();
    return asegurarTablasPromise;
}

/**
 * Carga y parsea el directorio de clientes de Búnker + Lomasoft para cruce de números
 */
async function obtenerDirectorioClientes(forceRefresh = false) {
    const ahora = Date.now();
    if (!forceRefresh && cacheClientesBunker && (ahora - cacheClientesTs) < CACHE_TTL_MS) {
        return cacheClientesBunker;
    }

    const query = `
        SELECT 
            bc.id as bunker_cliente_id,
            bc.cliente_nombre,
            bc.razon_social,
            bc.codigo_bunker_cliente,
            bc.whatsapp_facturas,
            bc.lomas_soft_id,
            c.telefono as lomas_telefono,
            c.celular as lomas_celular
        FROM public.bunker_clientes bc
        LEFT JOIN public.clientes c 
            ON (CASE WHEN bc.lomas_soft_id ~ '^\\d+$' THEN bc.lomas_soft_id::integer ELSE NULL END) = c.cliente_id
        ORDER BY bc.id ASC
    `;
    const res = await pool.query(query);
    const directorio = [];

    for (const row of res.rows) {
        const contactos = [];
        if (row.whatsapp_facturas) {
            try {
                const parsed = typeof row.whatsapp_facturas === 'string'
                    ? JSON.parse(row.whatsapp_facturas)
                    : row.whatsapp_facturas;
                if (Array.isArray(parsed)) {
                    parsed.forEach(ct => {
                        if (ct && ct.numero) {
                            const infoTel = analizarTelefono(ct.numero);
                            if (infoTel.cola7.length >= 7) {
                                contactos.push({
                                    nombre: ct.nombre || 'Contacto',
                                    cargo: ct.cargo || '',
                                    rol_operativo: ROLES_OPERATIVOS_VALIDOS.has(String(ct.rol_operativo || '').toUpperCase())
                                        ? String(ct.rol_operativo).toUpperCase()
                                        : null,
                                    flagsBunker: {
                                        default_factura: ct.default_factura,
                                        default_resumen: ct.default_resumen,
                                        default_presupuesto: ct.default_presupuesto,
                                        default_difusion: ct.default_difusion
                                    },
                                    numeroOriginal: ct.numero,
                                    esExplicito: true,
                                    ...infoTel
                                });
                            }
                        }
                    });
                } else if (typeof row.whatsapp_facturas === 'string') {
                    row.whatsapp_facturas.split(',').forEach(part => {
                        const infoTel = analizarTelefono(part);
                        if (infoTel.cola7.length >= 7) {
                            contactos.push({
                                nombre: row.cliente_nombre || 'Cliente',
                                cargo: '',
                                numeroOriginal: part.trim(),
                                esExplicito: true,
                                ...infoTel
                            });
                        }
                    });
                }
            } catch (e) {
                String(row.whatsapp_facturas).split(',').forEach(part => {
                    const infoTel = analizarTelefono(part);
                    if (infoTel.cola7.length >= 7) {
                        contactos.push({
                            nombre: row.cliente_nombre || 'Cliente',
                            cargo: '',
                            numeroOriginal: part.trim(),
                            esExplicito: true,
                            ...infoTel
                        });
                    }
                });
            }
        }

        // También incluir celular y teléfono de Lomasoft como fallback (evitando duplicar el mismo número)
        [row.lomas_celular, row.lomas_telefono].forEach(telLomas => {
            if (telLomas) {
                const infoTel = analizarTelefono(telLomas);
                if (infoTel.cola7.length >= 7) {
                    const yaExiste = contactos.some(ex => (ex.cola10 && infoTel.cola10 && ex.cola10 === infoTel.cola10) || (ex.cola8 && infoTel.cola8 && ex.cola8 === infoTel.cola8));
                    if (!yaExiste) {
                        contactos.push({
                            nombre: row.cliente_nombre || 'Titular',
                            cargo: 'Teléfono Ficha',
                            numeroOriginal: telLomas,
                            esExplicito: false,
                            ...infoTel
                        });
                    }
                }
            }
        });

        directorio.push({
            bunker_cliente_id: row.bunker_cliente_id,
            cliente_nombre: row.cliente_nombre || row.razon_social || `Cliente #${row.bunker_cliente_id}`,
            razon_social: row.razon_social || '',
            codigo_bunker_cliente: row.codigo_bunker_cliente || '',
            lomas_soft_id: row.lomas_soft_id,
            contactos
        });
    }

    cacheClientesBunker = directorio;
    cacheClientesTs = ahora;
    return directorio;
}

/**
 * Cruza un número de teléfono entrante/saliente contra bunker_clientes
 */
async function resolverClienteBunkerPorTelefono(telefonoRaw, forceRefresh = false) {
    const info = analizarTelefono(telefonoRaw);
    if (!info.cola7 || info.cola7.length < 7) {
        return { es_cliente_bunker: false, ...info };
    }

    const directorio = await obtenerDirectorioClientes(forceRefresh);

    // Pasada 1: Coincidencia exacta de últimos 10 dígitos (código de área + número)
    if (info.cola10.length === 10) {
        for (const cli of directorio) {
            for (const ct of cli.contactos) {
                if (ct.cola10 && ct.cola10 === info.cola10) {
                    return {
                        es_cliente_bunker: true,
                        bunker_cliente_id: cli.bunker_cliente_id,
                        cliente_nombre: cli.cliente_nombre,
                        codigo_bunker_cliente: cli.codigo_bunker_cliente,
                        contacto_nombre: ct.nombre,
                        contacto_cargo: ct.cargo,
                        ...info
                    };
                }
            }
        }
    }

    // Pasada 2: Coincidencia por últimos 8 dígitos (tolera diferencias de prefijo 15 o código de área)
    if (info.cola8.length >= 8) {
        for (const cli of directorio) {
            for (const ct of cli.contactos) {
                if (ct.cola8 && ct.cola8 === info.cola8) {
                    return {
                        es_cliente_bunker: true,
                        bunker_cliente_id: cli.bunker_cliente_id,
                        cliente_nombre: cli.cliente_nombre,
                        codigo_bunker_cliente: cli.codigo_bunker_cliente,
                        contacto_nombre: ct.nombre,
                        contacto_cargo: ct.cargo,
                        ...info
                    };
                }
            }
        }
    }

    return {
        es_cliente_bunker: false,
        bunker_cliente_id: null,
        cliente_nombre: null,
        codigo_bunker_cliente: null,
        contacto_nombre: null,
        contacto_cargo: null,
        ...info
    };
}

function limpiarPrefijoAdjuntoCuerpo(texto) {
    return String(texto || '')
        .replace(/^(?:📄|📷|📎)\s*\[[^\]]+\]\s*/u, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function tienePrefijoAdjuntoCuerpo(texto) {
    return /^(?:📄|📷|📎)\s*\[[^\]]+\]/u.test(String(texto || '').trim());
}

/**
 * Registra un mensaje entrante o saliente en la base de datos y actualiza el estado del chat.
 * Si fromMe = true (enviado desde celular o desde LAMDA), apaga automáticamente la alerta (esperando_respuesta = false).
 */
async function registrarMensajeWhatsapp({
    msgId,
    chatId,
    telefono,
    rawLidChatId = null,
    fromMe = false,
    cuerpo = '',
    tipoMensaje = 'chat',
    mediaFilename = null,
    mediaMimetype = null,
    ack = 1,
    pushnameWa = null,
    origenEnvio = 'whatsapp',
    timestampMs = null,
    unreadCountWa = null
}) {
    await asegurarTablasCrmWhatsapp();

    if (!chatId) return null;
    // Ignorar grupos, estados e hilos de difusión para mantener la higiene del CRM
    if (chatId.endsWith('@g.us') || chatId.includes('broadcast') || chatId.endsWith('@newsletter')) {
        return null;
    }
    // Filtro estricto de eventos de protocolo WhatsApp (jamás persistir ni activar alertas falsas)
    if (esTipoMensajeProtocoloIgnorado(tipoMensaje, cuerpo)) {
        return null;
    }

    const infoTel = await resolverClienteBunkerPorTelefono(telefono || chatId);
    if (!infoTel.limpio) return null;
    if (String(chatId).endsWith('@lid') && infoTel.limpio && /^549[1-9]\d{9}$/.test(infoTel.limpio)) {
        chatId = `${infoTel.limpio}@c.us`;
    }

    const fechaMsg = timestampMs ? new Date(timestampMs) : new Date();
    const cuerpoLimpio = (cuerpo && !String(cuerpo).trim().startsWith('/9j/'))
        ? String(cuerpo).trim()
        : '';
    const textoResumen = (cuerpoLimpio.length > 0)
        ? cuerpoLimpio
        : (mediaFilename ? `📎 ${mediaFilename}` : (tipoMensaje === 'ptt' || tipoMensaje === 'audio' ? '🎤 Mensaje de audio' : (tipoMensaje === 'image' ? '📷 Imagen' : (tipoMensaje === 'document' ? '📄 Documento' : (tipoMensaje === 'video' ? '🎥 Video' : (tipoMensaje === 'sticker' ? '🏷️ Sticker' : `💬 [${tipoMensaje}]`))))));

    const rawId = msgId ? String(msgId).split('_').pop() : null;
    const idUnicoMsg = rawId || `lamda-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
    const cuerpoNormalizadoSinPrefijo = limpiarPrefijoAdjuntoCuerpo(textoResumen);

    try {
        // 1. Verificar si ya existe el mensaje en ESTE chat (por msg_id, por texto exacto, por texto normalizado sin prefijo 📄/📷 [archivo], o por media_filename en ventana de 35s)
        const msgExistente = await pool.query(`
            SELECT id, msg_id, ack, cuerpo, media_filename, media_mimetype
            FROM public.crm_whatsapp_mensajes
            WHERE (msg_id = $1 AND chat_id = $2)
               OR (
                   chat_id = $2
                   AND from_me = $3
                   AND ABS(EXTRACT(EPOCH FROM (fecha_mensaje - $5::timestamp))) <= 35
                   AND (
                       (TRIM(COALESCE(cuerpo, '')) = TRIM($4) AND TRIM($4) <> '')
                       OR (
                           $6 <> ''
                           AND REGEXP_REPLACE(
                                   REGEXP_REPLACE(TRIM(COALESCE(cuerpo, '')), '^(📄|📷|📎)\\s*\\[[^\\]]+\\]\\s*', ''),
                                   '\\s+', ' ', 'g'
                               ) = $6
                       )
                       OR (
                           $7::text IS NOT NULL AND $7::text <> ''
                           AND media_filename IS NOT NULL
                           AND LOWER(TRIM(media_filename)) = LOWER(TRIM($7::text))
                       )
                   )
               )
            ORDER BY (msg_id = $1) DESC, id ASC
            LIMIT 1
        `, [idUnicoMsg, chatId, Boolean(fromMe), textoResumen, fechaMsg, cuerpoNormalizadoSinPrefijo, mediaFilename || null]);
        const esMensajeNuevo = msgExistente.rows.length === 0;

        // Preservar transcripciones de audio y también prefijo visible de adjunto ("📄 [archivo.pdf] ...")
        let textoResumenEfectivo = textoResumen;
        const cuerpoPrevioMsg = msgExistente.rows[0]?.cuerpo ? String(msgExistente.rows[0].cuerpo).trim() : '';
        if ((cuerpoPrevioMsg.startsWith('🎤 Audio:') || (cuerpoPrevioMsg.startsWith('🎤') && cuerpoPrevioMsg !== '🎤 Mensaje de audio')) && (textoResumenEfectivo === '🎤 Mensaje de audio' || !cuerpoLimpio)) {
            textoResumenEfectivo = cuerpoPrevioMsg;
        } else if (tienePrefijoAdjuntoCuerpo(cuerpoPrevioMsg) && !tienePrefijoAdjuntoCuerpo(textoResumenEfectivo)) {
            textoResumenEfectivo = cuerpoPrevioMsg;
        }

        // 2. Consultar chat actual si existe (y reconciliar @lid -> @c.us si ya ingresó antes como @lid)
        if (String(chatId).endsWith('@c.us')) {
            try {
                let lidCandidatoRow = null;
                if (rawLidChatId && String(rawLidChatId).endsWith('@lid') && rawLidChatId !== chatId) {
                    const lr = await pool.query(
                        `SELECT * FROM public.crm_whatsapp_chats WHERE chat_id = $1 LIMIT 1`,
                        [String(rawLidChatId)]
                    );
                    lidCandidatoRow = lr.rows[0] || null;
                }
                if (!lidCandidatoRow && idUnicoMsg && !String(idUnicoMsg).startsWith('lamda-')) {
                    const mr = await pool.query(`
                        SELECT c.*
                        FROM public.crm_whatsapp_mensajes m
                        JOIN public.crm_whatsapp_chats c ON c.chat_id = m.chat_id
                        WHERE m.msg_id = $1
                          AND c.chat_id LIKE '%@lid'
                          AND c.bunker_cliente_id IS NULL
                        LIMIT 1
                    `, [idUnicoMsg]);
                    lidCandidatoRow = mr.rows[0] || null;
                }
                if (!lidCandidatoRow && pushnameWa && !esTextoSoloTelefono(pushnameWa)) {
                    const pnClean = String(pushnameWa).trim();
                    const pr = await pool.query(`
                        SELECT *
                        FROM public.crm_whatsapp_chats
                        WHERE chat_id LIKE '%@lid'
                          AND bunker_cliente_id IS NULL
                          AND LOWER(TRIM(COALESCE(pushname_wa, ''))) = LOWER($1)
                          AND updated_at >= NOW() - INTERVAL '7 days'
                        ORDER BY updated_at DESC
                        LIMIT 1
                    `, [pnClean]);
                    if (pr.rowCount === 1) {
                        lidCandidatoRow = pr.rows[0];
                    }
                }

                if (lidCandidatoRow && lidCandidatoRow.chat_id !== chatId) {
                    const existeCus = await pool.query(
                        'SELECT id, nota_rapida, apodo_preferido, categoria_manual, triage_recepcion_json FROM public.crm_whatsapp_chats WHERE chat_id = $1 LIMIT 1',
                        [chatId]
                    );
                    // Mover los mensajes del hilo @lid hacia el @c.us real sin duplicar
                    await pool.query(`
                        UPDATE public.crm_whatsapp_mensajes
                        SET chat_id = $2
                        WHERE chat_id = $1
                    `, [lidCandidatoRow.chat_id, chatId]);

                    if (existeCus.rowCount === 0) {
                        await pool.query(`
                            UPDATE public.crm_whatsapp_chats
                            SET chat_id = $2,
                                telefono_normalizado = $3,
                                ultimos_digitos = $4,
                                updated_at = NOW()
                            WHERE id = $1
                        `, [lidCandidatoRow.id, chatId, infoTel.limpio, infoTel.cola8]);
                    } else {
                        const dest = existeCus.rows[0];
                        const mergedTriage = {
                            ...(lidCandidatoRow.triage_recepcion_json && typeof lidCandidatoRow.triage_recepcion_json === 'object' ? lidCandidatoRow.triage_recepcion_json : {}),
                            ...(dest.triage_recepcion_json && typeof dest.triage_recepcion_json === 'object' ? dest.triage_recepcion_json : {})
                        };
                        await pool.query(`
                            UPDATE public.crm_whatsapp_chats
                            SET nota_rapida = COALESCE(NULLIF(nota_rapida, ''), $2),
                                apodo_preferido = COALESCE(NULLIF(apodo_preferido, ''), $3),
                                categoria_contacto = CASE WHEN categoria_manual THEN categoria_contacto ELSE COALESCE($4, categoria_contacto) END,
                                categoria_manual = categoria_manual OR $5::boolean,
                                triage_recepcion_json = $6::jsonb,
                                updated_at = NOW()
                            WHERE id = $1
                        `, [
                            dest.id,
                            lidCandidatoRow.nota_rapida || null,
                            lidCandidatoRow.apodo_preferido || null,
                            lidCandidatoRow.categoria_manual ? lidCandidatoRow.categoria_contacto : null,
                            Boolean(lidCandidatoRow.categoria_manual),
                            JSON.stringify(mergedTriage)
                        ]);
                        await pool.query('DELETE FROM public.crm_whatsapp_chats WHERE id = $1', [lidCandidatoRow.id]);
                    }
                    console.log(`🔗 [CRM-WHATSAPP-DB] Reconciliado chat ${lidCandidatoRow.chat_id} -> ${chatId}`);
                }
            } catch (eRecLid) {
                console.warn('⚠️ [CRM-WHATSAPP-DB] Aviso reconciliando @lid -> @c.us:', eRecLid.message);
            }
        }

        const chatRes = await pool.query(
            'SELECT * FROM public.crm_whatsapp_chats WHERE chat_id = $1 LIMIT 1',
            [chatId]
        );

        let bunkerIdFinal = infoTel.bunker_cliente_id;
        let clienteNombreFinal = infoTel.cliente_nombre;
        let codigoBunkerFinal = infoTel.codigo_bunker_cliente;
        let pushnameRealLimpio = !esTextoSoloTelefono(pushnameWa) ? String(pushnameWa).trim() : null;
        let contactoNombreFinal = elegirMejorNombreContactoWa(infoTel.contacto_nombre, pushnameRealLimpio, pushnameWa, infoTel.limpio);
        let contactoCargoFinal = infoTel.contacto_cargo || '';
        let esClienteFinal = infoTel.es_cliente_bunker === true;
        let categoriaEfectivaRetorno = esClienteFinal ? 'CLIENTE_BUNKER' : 'SIN_CLASIFICAR';
        let modoPrivEfectivoRetorno = esClienteFinal ? 'ACTIVO' : 'OCULTO';

        // Determinar estado de "No Leído" real según WhatsApp Web si viene informado (unreadCount > 0 o -1 cuando se marca manual no leído)
        const tieneUnreadExplicito = (unreadCountWa !== null && unreadCountWa !== undefined);
        const esMarcadoNoLeidoManualWa = tieneUnreadExplicito && Number(unreadCountWa) === -1;
        const esNoLeidoExplicito = tieneUnreadExplicito ? (unreadCountWa > 0 || unreadCountWa === -1) : null;
        const cantNoLeidosExplicito = tieneUnreadExplicito
            ? (unreadCountWa === -1 ? -1 : (unreadCountWa > 0 ? unreadCountWa : 0))
            : null;
        const esPromesaSaliente = Boolean(fromMe) && esMensajePromesaRetomarLuego(textoResumenEfectivo, origenEnvio);

        if (chatRes.rows.length > 0) {
            const chatActual = chatRes.rows[0];
            if (chatActual.vinculacion_manual) {
                bunkerIdFinal = chatActual.bunker_cliente_id;
                clienteNombreFinal = chatActual.cliente_nombre;
                codigoBunkerFinal = chatActual.codigo_bunker_cliente;
                contactoNombreFinal = elegirMejorNombreContactoWa(chatActual.contacto_nombre, contactoNombreFinal);
                contactoCargoFinal = chatActual.contacto_cargo || contactoCargoFinal;
                esClienteFinal = Boolean(chatActual.bunker_cliente_id || chatActual.es_cliente_bunker);
            } else if (!bunkerIdFinal && chatActual.bunker_cliente_id) {
                bunkerIdFinal = chatActual.bunker_cliente_id;
                clienteNombreFinal = chatActual.cliente_nombre;
                codigoBunkerFinal = chatActual.codigo_bunker_cliente;
                esClienteFinal = true;
                contactoNombreFinal = elegirMejorNombreContactoWa(chatActual.contacto_nombre, contactoNombreFinal);
            } else {
                // Conservar u optimizar el nombre real si antes solo figuraba el teléfono (+54 9 ...)
                contactoNombreFinal = elegirMejorNombreContactoWa(
                    infoTel.contacto_nombre,
                    pushnameRealLimpio,
                    chatActual.contacto_nombre,
                    chatActual.pushname_wa,
                    contactoNombreFinal
                );
            }
            const pushnameGuardar = elegirMejorNombreContactoWa(pushnameRealLimpio, chatActual.pushname_wa, pushnameWa);

            // Actualizar chat existente solo si el mensaje es más reciente o igual al último registrado, o si viene unread explícito
            const ultimoAtActual = chatActual.ultimo_mensaje_at ? new Date(chatActual.ultimo_mensaje_at).getTime() : 0;
            const esMasReciente = fechaMsg.getTime() >= (ultimoAtActual - 5000);

            // Resolver categoría automática solo si el operador no fijó una categoría manual
            // Regla estricta de estanqueidad y Cero Contactos Entrantes Invisibles:
            // - Si Martín marcó manualmente PERSONAL/OCULTO, jamás se saca de ahí.
            // - Si entra un mensaje (!fromMe) de un contacto no vinculado que estaba en SIN_CLASIFICAR,
            //   o en PERSONAL automático con señal comercial/oferta o sin historial previo real,
            //   promoverlo a NUEVO_SIN_CLASIFICAR (ACTIVO) para que siempre quede visible.
            let nuevaCategoria = chatActual.categoria_contacto || 'SIN_CLASIFICAR';
            let nuevoModoPriv = chatActual.modo_privacidad || 'ACTIVO';
            const esSenalNodosMsg = nodosCaptacionCrm.esTextoSenalNodosParaCategoria(textoResumenEfectivo, mediaFilename);
            const esConsultaWebMsg = esMensajeConsultaWebLamda(textoResumenEfectivo);
            const esConsultaComercialEntrante = !fromMe && esConsultaComercialEntranteTexto(textoResumenEfectivo);
            const esOfertaProvEntrante = !fromMe && esMensajeOfertaDeProveedorEntrante(normalizarTextoSimple(textoResumenEfectivo));
            const esPdfComercialEnvio = Boolean(fromMe) && esContactoProspectoPorTexto('', '', textoResumenEfectivo, mediaFilename);
            const chatSinHistorialPrevioReal = !chatActual.ultimo_mensaje_at || chatActual.ultimo_mensaje_texto === 'Cliente Búnker vinculado';

            if (!chatActual.categoria_manual && nuevoModoPriv !== 'SILENCIADO_PIZARRA' && nuevaCategoria !== 'PROVEEDOR') {
                const aislados = await obtenerContextoAisladosPersonales(false);
                const esAisladoPersonal = coincidePersonaAisladaPorNombre(aislados.gruposTokensPersona, pushnameGuardar, contactoNombreFinal);
                const esProveedorDetectado = !bunkerIdFinal && await esContactoProveedorRegistradoOPorNombre(infoTel.limpio, pushnameGuardar, contactoNombreFinal);

                if (esProveedorDetectado && !esConsultaWebMsg && ['SIN_CLASIFICAR', 'PERSONAL', 'NUEVO_SIN_CLASIFICAR'].includes(nuevaCategoria)) {
                    nuevaCategoria = 'PROVEEDOR';
                    nuevoModoPriv = 'SILENCIADO_PIZARRA';
                } else if (!bunkerIdFinal && esSenalNodosMsg && !esAisladoPersonal && !esProveedorDetectado && ['SIN_CLASIFICAR', 'PERSONAL', 'PROSPECTO', 'NUEVO_SIN_CLASIFICAR'].includes(nuevaCategoria)) {
                    nuevaCategoria = 'PROSPECTO_NODO';
                    nuevoModoPriv = 'ACTIVO';
                } else if (!bunkerIdFinal && esConsultaWebMsg && !esAisladoPersonal && !esProveedorDetectado && ['SIN_CLASIFICAR', 'PERSONAL', 'NUEVO_SIN_CLASIFICAR'].includes(nuevaCategoria)) {
                    nuevaCategoria = 'PROSPECTO';
                    nuevoModoPriv = 'ACTIVO';
                } else if (!bunkerIdFinal && !fromMe && !esAisladoPersonal && !esProveedorDetectado && (
                    nuevaCategoria === 'SIN_CLASIFICAR'
                    || (nuevaCategoria === 'PERSONAL' && (esConsultaComercialEntrante || esOfertaProvEntrante || chatSinHistorialPrevioReal))
                )) {
                    nuevaCategoria = 'NUEVO_SIN_CLASIFICAR';
                    nuevoModoPriv = 'ACTIVO';
                } else if (nuevaCategoria === 'SIN_CLASIFICAR' || (bunkerIdFinal && nuevaCategoria !== 'CLIENTE_BUNKER' && nuevaCategoria !== 'PERSONAL') || (esPdfComercialEnvio && nuevaCategoria === 'PERSONAL' && !bunkerIdFinal && !esAisladoPersonal && !esProveedorDetectado)) {
                    nuevaCategoria = await determinarCategoriaContactoAutomatica({
                        telefono: infoTel.limpio,
                        pushname: pushnameGuardar,
                        contactoNombre: contactoNombreFinal || chatActual.contacto_nombre,
                        bunkerClienteId: bunkerIdFinal,
                        esClienteBunker: esClienteFinal,
                        modoPrivacidad: (esPdfComercialEnvio && nuevaCategoria === 'PERSONAL') ? 'ACTIVO' : nuevoModoPriv,
                        cuerpo: textoResumenEfectivo,
                        mediaFilename,
                        tienePdfComercial: esPdfComercialEnvio,
                        fromMe: Boolean(fromMe),
                        tieneEntrantes: !Boolean(fromMe)
                    });
                }
                if (nuevaCategoria === 'IGNORADO_BOT') {
                    nuevoModoPriv = 'OCULTO';
                } else if (nuevaCategoria === 'PROVEEDOR' && nuevoModoPriv === 'ACTIVO') {
                    nuevoModoPriv = 'SILENCIADO_PIZARRA';
                } else if (
                    (nuevaCategoria === 'NUEVO_SIN_CLASIFICAR' && nuevoModoPriv === 'OCULTO')
                    || (nuevaCategoria === 'PROSPECTO' && (esPdfComercialEnvio || esConsultaWebMsg || esConsultaComercialEntrante) && nuevoModoPriv === 'OCULTO')
                    || (nuevaCategoria === 'PROSPECTO_NODO' && nuevoModoPriv === 'OCULTO')
                ) {
                    nuevoModoPriv = 'ACTIVO';
                }
            }
            categoriaEfectivaRetorno = nuevaCategoria;
            modoPrivEfectivoRetorno = nuevoModoPriv;

            // Actualizar metadatos de frente Nodos si entra/sale señal explícita de Nodos (sin pisar si fue bloqueado en MAYORISTA)
            let nuevoNodoJson = (chatActual.nodo_captacion_json && typeof chatActual.nodo_captacion_json === 'object')
                ? { ...chatActual.nodo_captacion_json }
                : {};
            let cambioNodoJson = false;
            if (esSenalNodosMsg && String(chatActual.frente_activo || 'AUTO').toUpperCase() !== 'MAYORISTA') {
                const esPdfNodo = /(proyecto.*nodo|propuesta.*nodo|nodo.*lamda)/i.test(String(mediaFilename || ''));
                if (!nuevoNodoJson.activo) {
                    nuevoNodoJson.activo = true;
                    nuevoNodoJson.origen = nuevoNodoJson.origen || 'auto_hilo';
                    nuevoNodoJson.etapa = nuevoNodoJson.etapa || (esPdfNodo ? 'PROPUESTA_ENVIADA' : 'INVITACION_INICIAL');
                    nuevoNodoJson.actualizado_en = new Date().toISOString();
                    cambioNodoJson = true;
                } else if (esPdfNodo && (!nuevoNodoJson.etapa || nuevoNodoJson.etapa === 'INVITACION_INICIAL')) {
                    nuevoNodoJson.etapa = 'PROPUESTA_ENVIADA';
                    nuevoNodoJson.actualizado_en = new Date().toISOString();
                    cambioNodoJson = true;
                }
            }

            const mejoroNombreContacto = Boolean(
                (contactoNombreFinal && contactoNombreFinal !== chatActual.contacto_nombre)
                || (pushnameGuardar && pushnameGuardar !== chatActual.pushname_wa)
            );

            if (esMasReciente || tieneUnreadExplicito || nuevaCategoria !== chatActual.categoria_contacto || cambioNodoJson || mejoroNombreContacto) {
                const atendidoHastaMs = chatActual.atendido_hasta_at ? new Date(chatActual.atendido_hasta_at).getTime() : 0;
                const marcadoPendManual = Boolean(chatActual.marcado_pendiente_manual);
                const msgPosteriorAAtendido = !atendidoHastaMs || fechaMsg.getTime() > (atendidoHastaMs + 1000);
                const ultimoEsSalienteSinEntrante = Boolean(chatActual.ultimo_mensaje_from_me) && !esMasReciente && Boolean(fromMe);

                let nuevoEsperando;
                let nuevoNoLeidos;
                let nuevoAtendidoHasta = chatActual.atendido_hasta_at || null;
                let nuevoMarcadoPendManual = marcadoPendManual;
                let nuevoPostergadoMotivo = chatActual.postergado_motivo || null;
                let nuevoPostergadoAt = chatActual.postergado_at || null;
                const esComercialPostergable = esChatComercialActivoParaPostergar(nuevaCategoria, nuevoModoPriv);

                if (esMarcadoNoLeidoManualWa) {
                    // Gesto "Marcar como no leído" en el celular:
                    // - Refleja punto no leído en Consola, pero SOLO agenda en Bandeja de Hoy si el chat ya es comercial activo.
                    nuevoEsperando = true;
                    nuevoNoLeidos = -1;
                    if (esComercialPostergable) {
                        nuevoMarcadoPendManual = true;
                        nuevoAtendidoHasta = null;
                        nuevoPostergadoMotivo = nuevoPostergadoMotivo || 'MARCADO_NO_LEIDO_WA';
                        nuevoPostergadoAt = nuevoPostergadoAt || fechaMsg;
                    }
                } else if (fromMe) {
                    if (esMasReciente) {
                        if (esPromesaSaliente && esComercialPostergable) {
                            // "Estoy en reparto / ocupado, más tarde te escribo" en chat comercial -> mantener pendiente visible para retomar
                            nuevoEsperando = true;
                            nuevoNoLeidos = Math.max(1, parseInt(chatActual.no_leidos || 0, 10) || 1);
                            nuevoMarcadoPendManual = true;
                            nuevoAtendidoHasta = null;
                            nuevoPostergadoMotivo = String(origenEnvio || '').toLowerCase() === 'lamda_posponer_ocupado'
                                ? 'BOTON_OCUPADO'
                                : 'PROMESA_RETOMAR';
                            nuevoPostergadoAt = fechaMsg;
                        } else if (esComercialPostergable && marcadoPendManual && nuevoPostergadoMotivo && esCierreCortesiaBreve(textoResumenEfectivo, mediaFilename)) {
                            // Cierre breve de cortesía ("A vos!", "Gracias!", "👍") tras haber postergado: NO apagar el pendiente
                            nuevoEsperando = true;
                            nuevoNoLeidos = parseInt(chatActual.no_leidos || 0, 10) || 1;
                            nuevoMarcadoPendManual = true;
                        } else {
                            // Respuesta sustantiva real (o mensaje saliente en chat Personal/Proveedor): apaga el pendiente y limpia postergación
                            nuevoEsperando = false;
                            nuevoNoLeidos = 0;
                            nuevoMarcadoPendManual = false;
                            nuevoPostergadoMotivo = null;
                            nuevoPostergadoAt = null;
                            if (!atendidoHastaMs || fechaMsg.getTime() > atendidoHastaMs) {
                                nuevoAtendidoHasta = fechaMsg;
                            }
                        }
                    } else if (tieneUnreadExplicito) {
                        // Nunca encender alerta si el último real del hilo ya es saliente (salvo pendiente manual explícito)
                        if (marcadoPendManual) {
                            nuevoEsperando = true;
                            nuevoNoLeidos = parseInt(chatActual.no_leidos || 0, 10) || 1;
                        } else if (ultimoEsSalienteSinEntrante || (!msgPosteriorAAtendido && atendidoHastaMs > 0)) {
                            nuevoEsperando = false;
                            nuevoNoLeidos = 0;
                        } else {
                            nuevoEsperando = esNoLeidoExplicito;
                            nuevoNoLeidos = cantNoLeidosExplicito;
                        }
                    } else {
                        nuevoEsperando = Boolean(chatActual.esperando_respuesta);
                        nuevoNoLeidos = parseInt(chatActual.no_leidos || 0, 10);
                    }
                } else {
                    if (tieneUnreadExplicito) {
                        if (marcadoPendManual) {
                            nuevoEsperando = true;
                            nuevoNoLeidos = Math.max(1, Number(cantNoLeidosExplicito || chatActual.no_leidos || 1));
                        } else if (atendidoHastaMs > 0 && !msgPosteriorAAtendido) {
                            // Ya atendido en LAMDA hasta este timestamp: no rebotar por unread residual de WhatsApp Web
                            nuevoEsperando = false;
                            nuevoNoLeidos = 0;
                        } else {
                            let resguardarPorPrimerContacto = false;
                            if (
                                !esNoLeidoExplicito
                                && msgPosteriorAAtendido
                                && ['NUEVO_SIN_CLASIFICAR', 'PROSPECTO', 'PROSPECTO_NODO'].includes(String(nuevaCategoria || '').toUpperCase())
                                && nuevoModoPriv === 'ACTIVO'
                            ) {
                                const salRes = await pool.query(
                                    `SELECT 1 FROM public.crm_whatsapp_mensajes WHERE chat_id = $1 AND from_me = true LIMIT 1`,
                                    [chatId]
                                );
                                const antigMs = Date.now() - fechaMsg.getTime();
                                const esPrimerContactoVirgen = salRes.rowCount === 0 && antigMs <= (14 * 24 * 3600 * 1000);
                                const esPreguntaReciente72h = antigMs <= (72 * 3600 * 1000) && String(textoResumenEfectivo || '').includes('?');
                                if (esPrimerContactoVirgen || esPreguntaReciente72h) {
                                    resguardarPorPrimerContacto = true;
                                }
                            }
                            if (resguardarPorPrimerContacto) {
                                nuevoEsperando = true;
                                nuevoNoLeidos = 0;
                            } else {
                                nuevoEsperando = esNoLeidoExplicito;
                                nuevoNoLeidos = cantNoLeidosExplicito;
                                if (nuevoEsperando && msgPosteriorAAtendido && !nuevoPostergadoMotivo) {
                                    nuevoMarcadoPendManual = false;
                                }
                            }
                        }
                    } else if (esMensajeNuevo) {
                        if (atendidoHastaMs > 0 && !msgPosteriorAAtendido && !marcadoPendManual) {
                            nuevoEsperando = false;
                            nuevoNoLeidos = 0;
                        } else {
                            nuevoEsperando = true;
                            nuevoNoLeidos = Math.max(0, parseInt(chatActual.no_leidos || 0, 10)) + 1;
                            if (msgPosteriorAAtendido && !nuevoPostergadoMotivo) {
                                nuevoMarcadoPendManual = false;
                            }
                        }
                    } else {
                        nuevoEsperando = Boolean(chatActual.esperando_respuesta);
                        nuevoNoLeidos = parseInt(chatActual.no_leidos || 0, 10);
                    }
                }

                if (nuevaCategoria === 'IGNORADO_BOT') {
                    nuevoEsperando = false;
                    nuevoNoLeidos = 0;
                    nuevoMarcadoPendManual = false;
                    nuevoPostergadoMotivo = null;
                    nuevoPostergadoAt = null;
                }

                await pool.query(`
                    UPDATE public.crm_whatsapp_chats
                    SET bunker_cliente_id = COALESCE($2, bunker_cliente_id),
                        cliente_nombre = COALESCE($3, cliente_nombre),
                        codigo_bunker_cliente = COALESCE($4, codigo_bunker_cliente),
                        contacto_nombre = COALESCE($5, contacto_nombre),
                        contacto_cargo = COALESCE(NULLIF($6, ''), contacto_cargo),
                        pushname_wa = COALESCE($7, pushname_wa),
                        es_cliente_bunker = $8,
                        esperando_respuesta = $9,
                        no_leidos = $10,
                        ultimo_mensaje_texto = CASE
                            WHEN $15::boolean THEN
                                CASE
                                    WHEN (ultimo_mensaje_texto LIKE '🎤 Audio:%' OR (ultimo_mensaje_texto LIKE '🎤%' AND ultimo_mensaje_texto <> '🎤 Mensaje de audio')) AND $11 = '🎤 Mensaje de audio' THEN ultimo_mensaje_texto
                                    ELSE $11
                                END
                            ELSE ultimo_mensaje_texto
                        END,
                        ultimo_mensaje_from_me = CASE WHEN $15::boolean THEN $12 ELSE ultimo_mensaje_from_me END,
                        ultimo_mensaje_ack = CASE WHEN $15::boolean THEN $13 ELSE ultimo_mensaje_ack END,
                        ultimo_mensaje_at = CASE WHEN $15::boolean THEN $14 ELSE ultimo_mensaje_at END,
                        categoria_contacto = $16,
                        modo_privacidad = $17,
                        nodo_captacion_json = $18::jsonb,
                        atendido_hasta_at = $19,
                        marcado_pendiente_manual = $20,
                        postergado_motivo = $21,
                        postergado_at = $22,
                        updated_at = NOW()
                    WHERE chat_id = $1
                `, [
                    chatId,
                    bunkerIdFinal,
                    clienteNombreFinal,
                    codigoBunkerFinal,
                    contactoNombreFinal,
                    contactoCargoFinal,
                    pushnameGuardar,
                    esClienteFinal,
                    nuevoEsperando,
                    nuevoNoLeidos,
                    textoResumenEfectivo,
                    fromMe,
                    ack || 1,
                    fechaMsg,
                    esMasReciente,
                    nuevaCategoria,
                    nuevoModoPriv,
                    JSON.stringify(nuevoNodoJson),
                    nuevoAtendidoHasta,
                    nuevoMarcadoPendManual,
                    nuevoPostergadoMotivo,
                    nuevoPostergadoAt
                ]);
            }
        } else {
            // Crear el chat por primera vez con categoría automática (Negocio / Nodos vs Personal / Proveedor / Bot)
            const esSenalNodosMsg = nodosCaptacionCrm.esTextoSenalNodosParaCategoria(textoResumenEfectivo, mediaFilename);
            const esPdfComercialEnvio = Boolean(fromMe) && esContactoProspectoPorTexto('', '', textoResumenEfectivo, mediaFilename);
            const categoriaInicial = await determinarCategoriaContactoAutomatica({
                telefono: infoTel.limpio,
                pushname: pushnameRealLimpio || pushnameWa,
                contactoNombre: contactoNombreFinal,
                bunkerClienteId: bunkerIdFinal,
                esClienteBunker: esClienteFinal,
                modoPrivacidad: 'ACTIVO',
                cuerpo: textoResumenEfectivo,
                mediaFilename,
                tienePdfComercial: esPdfComercialEnvio,
                fromMe: Boolean(fromMe),
                tieneEntrantes: !Boolean(fromMe)
            });
            categoriaEfectivaRetorno = categoriaInicial;
            const modoPrivInicial = (categoriaInicial === 'IGNORADO_BOT' || categoriaInicial === 'PERSONAL')
                ? 'OCULTO'
                : (categoriaInicial === 'PROVEEDOR' ? 'SILENCIADO_PIZARRA' : 'ACTIVO');
            modoPrivEfectivoRetorno = modoPrivInicial;
            const esComercialPostergableIni = esChatComercialActivoParaPostergar(categoriaInicial, modoPrivInicial);
            const marcadoManualInicial = esComercialPostergableIni && (esMarcadoNoLeidoManualWa || esPromesaSaliente);
            const postergadoMotivoInicial = marcadoManualInicial
                ? (esMarcadoNoLeidoManualWa
                    ? 'MARCADO_NO_LEIDO_WA'
                    : (String(origenEnvio || '').toLowerCase() === 'lamda_posponer_ocupado' ? 'BOTON_OCUPADO' : 'PROMESA_RETOMAR'))
                : null;
            const postergadoAtInicial = marcadoManualInicial ? fechaMsg : null;
            const esperandoInicial = categoriaInicial === 'IGNORADO_BOT'
                ? false
                : (marcadoManualInicial ? true : (tieneUnreadExplicito ? esNoLeidoExplicito : (fromMe ? false : true)));
            const noLeidosInicial = categoriaInicial === 'IGNORADO_BOT'
                ? 0
                : (esMarcadoNoLeidoManualWa ? -1 : (marcadoManualInicial && esPromesaSaliente ? 1 : (tieneUnreadExplicito ? cantNoLeidosExplicito : (fromMe ? 0 : 1))));
            const nodoJsonInicial = (categoriaInicial === 'PROSPECTO_NODO' || esSenalNodosMsg)
                ? {
                    activo: true,
                    etapa: /(proyecto.*nodo|propuesta.*nodo|nodo.*lamda)/i.test(String(mediaFilename || '')) ? 'PROPUESTA_ENVIADA' : 'INVITACION_INICIAL',
                    origen: 'auto_hilo',
                    actualizado_en: new Date().toISOString()
                }
                : {};

            await pool.query(`
                INSERT INTO public.crm_whatsapp_chats (
                    chat_id, telefono_normalizado, ultimos_digitos,
                    bunker_cliente_id, cliente_nombre, codigo_bunker_cliente,
                    contacto_nombre, contacto_cargo, pushname_wa,
                    es_cliente_bunker, modo_privacidad, categoria_contacto,
                    nodo_captacion_json,
                    esperando_respuesta, no_leidos,
                    marcado_pendiente_manual, postergado_motivo, postergado_at,
                    ultimo_mensaje_texto, ultimo_mensaje_from_me, ultimo_mensaje_ack, ultimo_mensaje_at
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15, $16, $17, $18, $19, $20, $21, $22)
            `, [
                chatId,
                infoTel.limpio,
                infoTel.cola8,
                bunkerIdFinal,
                clienteNombreFinal,
                codigoBunkerFinal,
                contactoNombreFinal,
                contactoCargoFinal,
                pushnameRealLimpio || pushnameWa,
                esClienteFinal,
                modoPrivInicial,
                categoriaInicial,
                JSON.stringify(nodoJsonInicial),
                esperandoInicial,
                noLeidosInicial,
                marcadoManualInicial,
                postergadoMotivoInicial,
                postergadoAtInicial,
                textoResumenEfectivo,
                fromMe,
                ack || 1,
                fechaMsg
            ]);
        }

        // 2b. Si el mensaje es entrante y contiene autoidentificación explícita (ej. "Lorena es mi nombre"),
        //     persistir en apodo_preferido si no existe trato manual fijado ni línea compartida.
        if (!fromMe && textoResumenEfectivo) {
            const chatActualAuto = chatRes.rows[0] || null;
            const memActualAuto = (chatActualAuto?.memoria_trato_json && typeof chatActualAuto.memoria_trato_json === 'object')
                ? { ...chatActualAuto.memoria_trato_json }
                : {};
            const apodoActualAuto = String(chatActualAuto?.apodo_preferido || '').trim();
            const apodoActualValido = whatsappIdentidadHelper.validarApodoConfirmadoWa(apodoActualAuto, {
                descartados: memActualAuto.descartados || [],
                nombreComercio: esClienteFinal ? (clienteNombreFinal || '') : ''
            });
            const esCompartidoAuto = String(chatActualAuto?.rol_operativo || '').trim().toUpperCase() === 'COMPARTIDO';
            const esManualAuto = memActualAuto.apodo_origen === 'manual';

            if (!esCompartidoAuto && !esManualAuto && !apodoActualValido) {
                const detAuto = whatsappIdentidadHelper.extraerNombreAutoidentificadoEnHiloWa(
                    [{ from_me: false, cuerpo: textoResumenEfectivo }],
                    {
                        descartados: Array.isArray(memActualAuto.descartados) ? memActualAuto.descartados : [],
                        nombreComercio: esClienteFinal ? (clienteNombreFinal || '') : ''
                    }
                );
                if (detAuto && detAuto.nombre) {
                    const nuevaMemoriaAuto = {
                        ...memActualAuto,
                        apodo: detAuto.nombre,
                        apodo_origen: 'autoidentificacion_chat',
                        detectado_en: new Date().toISOString()
                    };
                    await pool.query(`
                        UPDATE public.crm_whatsapp_chats
                        SET apodo_preferido = $2,
                            memoria_trato_json = $3::jsonb,
                            updated_at = NOW()
                        WHERE chat_id = $1
                    `, [chatId, detAuto.nombre, JSON.stringify(nuevaMemoriaAuto)]).catch(() => {});
                }
            }
        }

        // 3. Insertar o actualizar el mensaje en el historial (sin duplicar burbujas, reconciliando msg_id lamda-* -> 3EB0... real y preservando adjunto/transcripción)
        if (!esMensajeNuevo && msgExistente.rows[0]) {
            const filaExist = msgExistente.rows[0];
            const prevEsTemporal = String(filaExist.msg_id || '').startsWith('lamda-');
            const nuevoEsReal = idUnicoMsg && !String(idUnicoMsg).startsWith('lamda-');
            let msgIdReconciliado = filaExist.msg_id;
            if (prevEsTemporal && nuevoEsReal && idUnicoMsg !== filaExist.msg_id) {
                const colision = await pool.query(
                    'SELECT id FROM public.crm_whatsapp_mensajes WHERE msg_id = $1 AND id <> $2 LIMIT 1',
                    [idUnicoMsg, filaExist.id]
                );
                if (colision.rows.length === 0) {
                    msgIdReconciliado = idUnicoMsg;
                }
            }

            await pool.query(`
                UPDATE public.crm_whatsapp_mensajes
                SET msg_id = $2,
                    ack = GREATEST(ack, $3),
                    media_filename = COALESCE(media_filename, $5),
                    media_mimetype = COALESCE(media_mimetype, $6),
                    cuerpo = CASE
                        WHEN (cuerpo LIKE '🎤 Audio:%' OR (cuerpo LIKE '🎤%' AND cuerpo <> '🎤 Mensaje de audio')) AND ($4 = '🎤 Mensaje de audio' OR $4 = '') THEN cuerpo
                        ELSE COALESCE(NULLIF($4, ''), cuerpo)
                    END
                WHERE id = $1
            `, [filaExist.id, msgIdReconciliado, ack || 1, textoResumenEfectivo, mediaFilename || null, mediaMimetype || null]);
        } else {
            await pool.query(`
                INSERT INTO public.crm_whatsapp_mensajes (
                    msg_id, chat_id, bunker_cliente_id, from_me,
                    cuerpo, tipo_mensaje, media_filename, media_mimetype,
                    ack, origen_envio, fecha_mensaje
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                ON CONFLICT (msg_id) DO UPDATE
                SET ack = GREATEST(public.crm_whatsapp_mensajes.ack, EXCLUDED.ack),
                    media_filename = COALESCE(public.crm_whatsapp_mensajes.media_filename, EXCLUDED.media_filename),
                    media_mimetype = COALESCE(public.crm_whatsapp_mensajes.media_mimetype, EXCLUDED.media_mimetype),
                    cuerpo = CASE
                        WHEN (public.crm_whatsapp_mensajes.cuerpo LIKE '🎤 Audio:%' OR (public.crm_whatsapp_mensajes.cuerpo LIKE '🎤%' AND public.crm_whatsapp_mensajes.cuerpo <> '🎤 Mensaje de audio'))
                             AND (EXCLUDED.cuerpo = '🎤 Mensaje de audio' OR EXCLUDED.cuerpo = '')
                        THEN public.crm_whatsapp_mensajes.cuerpo
                        WHEN public.crm_whatsapp_mensajes.cuerpo ~ '^(📄|📷|📎)\s*\[[^\]]+\]'
                             AND NOT (COALESCE(EXCLUDED.cuerpo, '') ~ '^(📄|📷|📎)\s*\[[^\]]+\]')
                        THEN public.crm_whatsapp_mensajes.cuerpo
                        ELSE COALESCE(NULLIF(EXCLUDED.cuerpo, ''), public.crm_whatsapp_mensajes.cuerpo)
                    END
            `, [
                idUnicoMsg,
                chatId,
                bunkerIdFinal,
                fromMe,
                textoResumenEfectivo,
                tipoMensaje || 'chat',
                mediaFilename,
                mediaMimetype,
                ack || 1,
                origenEnvio || 'whatsapp',
                fechaMsg
            ]);
        }

        // Cierre bidireccional automático: al responder manualmente desde WhatsApp, cerrar consultas web pendientes del mismo teléfono
        const origenesNoHumanosCierreWeb = new Set([
            'general',
            'lamda_factura',
            'lamda_imagen',
            'lamda_video',
            'lamda_laboratorio_real',
            'bandeja_consultas_web'
        ]);
        const telCierreClean = String(infoTel.limpio || '').replace(/\D/g, '');
        if (
            fromMe === true
            && telCierreClean.length >= 10
            && !origenesNoHumanosCierreWeb.has(String(origenEnvio || 'whatsapp').trim().toLowerCase())
        ) {
            const tel10Cierre = telCierreClean.slice(-10);
            await pool.query(`
                UPDATE public.web_consultas_contacto
                SET estado_gestion = CASE WHEN COALESCE(estado_gestion, 'PENDIENTE') IN ('PENDIENTE', 'EN_PROCESO') THEN 'ATENDIDO' ELSE estado_gestion END,
                    atendido_at = COALESCE(atendido_at, NOW()),
                    atendido_por = COALESCE(NULLIF(TRIM(atendido_por), ''), 'Consola WhatsApp'),
                    ultima_respuesta_at = NOW(),
                    ultima_respuesta_canal = 'whatsapp',
                    leido = TRUE,
                    despejado_pizarra = TRUE
                WHERE LENGTH(REGEXP_REPLACE(COALESCE(telefono_canonico, ''), '[^0-9]', '', 'g')) >= 10
                  AND RIGHT(REGEXP_REPLACE(COALESCE(telefono_canonico, ''), '[^0-9]', '', 'g'), 10) = $1
                  AND (
                      COALESCE(estado_gestion, 'PENDIENTE') IN ('PENDIENTE', 'EN_PROCESO')
                      OR COALESCE(despejado_pizarra, FALSE) = FALSE
                  )
            `, [tel10Cierre]).catch(() => {});
        }

        return {
            chatId,
            bunker_cliente_id: bunkerIdFinal,
            cliente_nombre: clienteNombreFinal,
            es_cliente_bunker: esClienteFinal,
            categoria_contacto: categoriaEfectivaRetorno,
            modo_privacidad: modoPrivEfectivoRetorno,
            fromMe,
            es_mensaje_nuevo: esMensajeNuevo,
            ya_transcrito: textoResumenEfectivo.startsWith('🎤 Audio:') || (textoResumenEfectivo.startsWith('🎤') && textoResumenEfectivo !== '🎤 Mensaje de audio')
        };
    } catch (err) {
        console.error('❌ [CRM-WHATSAPP-DB] Error registrando mensaje:', err.message);
        return null;
    }
}

/**
 * Verifica si un mensaje de audio ya cuenta con transcripción guardada en base de datos
 */
async function verificarAudioYaTranscrito(msgId) {
    if (!msgId) return false;
    const rawId = String(msgId).split('_').pop();
    try {
        const { rows } = await pool.query(
            `SELECT 1 FROM public.crm_whatsapp_mensajes
             WHERE (msg_id = $1 OR msg_id = $2)
               AND (cuerpo LIKE '🎤 Audio:%' OR (cuerpo LIKE '🎤%' AND cuerpo <> '🎤 Mensaje de audio'))
             LIMIT 1`,
            [rawId, String(msgId)]
        );
        return rows.length > 0;
    } catch (_) {
        return false;
    }
}

/**
 * Actualiza el cuerpo de un mensaje de audio con su transcripción e impacta en la cabecera del chat
 */
async function actualizarTranscripcionAudioMensaje({ msgId, chatId, cuerpoFormateado }) {
    if (!msgId || !cuerpoFormateado) return null;
    await asegurarTablasCrmWhatsapp();
    const rawId = String(msgId).split('_').pop();
    try {
        const { rows: updated } = await pool.query(`
            UPDATE public.crm_whatsapp_mensajes
            SET cuerpo = $2
            WHERE msg_id = $1 OR msg_id = $3
            RETURNING id, msg_id, chat_id, bunker_cliente_id, from_me, origen_envio, cuerpo, fecha_mensaje
        `, [rawId, cuerpoFormateado, String(msgId)]);

        const targetChatId = chatId || updated[0]?.chat_id;
        if (targetChatId) {
            await pool.query(`
                UPDATE public.crm_whatsapp_chats c
                SET ultimo_mensaje_texto = $2,
                    updated_at = NOW()
                WHERE c.chat_id = $1
                  AND (
                      c.ultimo_mensaje_texto = '🎤 Mensaje de audio'
                      OR c.ultimo_mensaje_texto LIKE '🎤 Audio:%'
                      OR NOT EXISTS (
                          SELECT 1 FROM public.crm_whatsapp_mensajes m
                          WHERE m.chat_id = c.chat_id
                            AND m.fecha_mensaje > COALESCE($3::timestamptz, NOW() - INTERVAL '1 day')
                      )
                  )
            `, [targetChatId, cuerpoFormateado, updated[0]?.fecha_mensaje || null]);

            // Si era un audio SALIENTE nuestro con promesa de retomar ("estoy en reparto, más tarde te escribo")
            // y después de ese audio no hubo ninguna respuesta sustantiva (solo cortesía breve tipo "A vos!"),
            // activar automáticamente el pin de postergación en Bandeja de Hoy.
            const msgRow = updated[0];
            if (msgRow && msgRow.from_me === true && esMensajePromesaRetomarLuego(cuerpoFormateado, msgRow.origen_envio)) {
                const postSalientes = await pool.query(`
                    SELECT cuerpo, media_filename
                    FROM public.crm_whatsapp_mensajes
                    WHERE chat_id = $1
                      AND from_me = true
                      AND fecha_mensaje > $2
                      AND id <> $3
                `, [targetChatId, msgRow.fecha_mensaje, msgRow.id]);

                const huboRespuestaSustantivaPosterior = postSalientes.rows.some(
                    (r) => !esCierreCortesiaBreve(r.cuerpo, r.media_filename) && !esMensajePromesaRetomarLuego(r.cuerpo)
                );

                if (!huboRespuestaSustantivaPosterior) {
                    // Estanqueidad estricta: solo postergar en Bandeja de Hoy si el chat ya es comercial activo
                    // (jamás promover chats PERSONAL/OCULTO ni PROVEEDOR por un audio saliente).
                    await pool.query(`
                        UPDATE public.crm_whatsapp_chats
                        SET esperando_respuesta = true,
                            no_leidos = GREATEST(COALESCE(no_leidos, 0), 1),
                            marcado_pendiente_manual = true,
                            atendido_hasta_at = NULL,
                            postergado_motivo = 'PROMESA_RETOMAR',
                            postergado_at = COALESCE($2::timestamptz, NOW()),
                            updated_at = NOW()
                        WHERE chat_id = $1
                          AND categoria_contacto IN ('CLIENTE_BUNKER', 'PROSPECTO', 'PROSPECTO_NODO')
                          AND modo_privacidad = 'ACTIVO'
                    `, [targetChatId, msgRow.fecha_mensaje || null]);
                }
            } else if (msgRow && msgRow.from_me === false && esConsultaComercialEntranteTexto(cuerpoFormateado)) {
                // Si se transcribió manualmente un audio ENTRANTE con consulta comercial inequívoca LAMDA,
                // promover a PROSPECTO solo si no es contacto personal aislado, silenciado ni proveedor.
                const chAudioRes = await pool.query(
                    `SELECT id, bunker_cliente_id, categoria_contacto, categoria_manual, modo_privacidad, telefono_normalizado, pushname_wa, contacto_nombre
                     FROM public.crm_whatsapp_chats
                     WHERE chat_id = $1
                     LIMIT 1`,
                    [targetChatId]
                );
                const chAudio = chAudioRes.rows[0] || null;
                if (
                    chAudio
                    && !chAudio.bunker_cliente_id
                    && !chAudio.categoria_manual
                    && ['PERSONAL', 'SIN_CLASIFICAR'].includes(String(chAudio.categoria_contacto || '').toUpperCase())
                    && String(chAudio.modo_privacidad || '').toUpperCase() !== 'SILENCIADO_PIZARRA'
                ) {
                    const aislados = await obtenerContextoAisladosPersonales(false);
                    const esAislado = coincidePersonaAisladaPorNombre(aislados.gruposTokensPersona, chAudio.pushname_wa, chAudio.contacto_nombre);
                    const esProv = await esContactoProveedorRegistradoOPorNombre(chAudio.telefono_normalizado, chAudio.pushname_wa, chAudio.contacto_nombre);
                    if (!esAislado && !esProv) {
                        await pool.query(`
                            UPDATE public.crm_whatsapp_chats
                            SET categoria_contacto = 'PROSPECTO',
                                modo_privacidad = 'ACTIVO',
                                updated_at = NOW()
                            WHERE id = $1
                        `, [chAudio.id]);
                    }
                }
            }
        }

        const cliId = updated[0]?.bunker_cliente_id;
        if (cliId) {
            await pool.query(`
                UPDATE public.crm_cliente_sintesis_memoria
                SET razonamiento_ia_json = NULL,
                    ultimo_msg_id_razonado = 0,
                    ultima_actualizacion_en = NOW()
                WHERE cliente_bunker_id = $1
            `, [cliId]).catch(() => {});
        }
        return updated[0] || null;
    } catch (err) {
        console.warn('⚠️ [CRM-WHATSAPP-DB] Error actualizando transcripción de audio:', err.message);
        return null;
    }
}

/**
 * Persiste una reacción nativa de WhatsApp (propia o del cliente) en `crm_whatsapp_mensajes.reacciones_json`
 * y aplica la regla de Cierre Inteligente de Pendiente:
 * - Si nosotros reaccionamos con un emoji no vacío sobre el último bloque entrante del cliente,
 *   apaga `esperando_respuesta` automáticamente en chats normales.
 * - Si el chat tiene una promesa activa (`marcado_pendiente_manual = true` y `postergado_motivo IS NOT NULL`),
 *   preserva intacto el recordatorio pendiente (`resguardado_por_postergado = true`).
 */
async function registrarReaccionMensajeWhatsapp({
    msgId,
    chatId = null,
    emoji = '',
    fromMe = true,
    aplicarCierrePendiente = true
} = {}) {
    await asegurarTablasCrmWhatsapp();
    const fullId = String(msgId || '').trim();
    const rawId = fullId.split('_').pop().trim();
    if (!rawId) {
        return { ok: false, error: 'msgId inválido' };
    }

    const emojiLimpio = String(emoji || '').trim();
    if (emojiLimpio.length > 16) {
        return { ok: false, error: 'Reacción inválida' };
    }

    let msgRow = null;
    if (chatId) {
        const resExact = await pool.query(`
            SELECT id, msg_id, chat_id, from_me, fecha_mensaje, COALESCE(reacciones_json, '{}'::jsonb) AS reacciones_json
            FROM public.crm_whatsapp_mensajes
            WHERE (msg_id = $1 OR msg_id = $2)
              AND chat_id = $3
            ORDER BY id DESC
            LIMIT 1
        `, [rawId, fullId, String(chatId).trim()]);
        msgRow = resExact.rows[0] || null;
    }

    if (!msgRow) {
        const resFallback = await pool.query(`
            SELECT id, msg_id, chat_id, from_me, fecha_mensaje, COALESCE(reacciones_json, '{}'::jsonb) AS reacciones_json
            FROM public.crm_whatsapp_mensajes
            WHERE msg_id = $1 OR msg_id = $2
            ORDER BY id DESC
            LIMIT 1
        `, [rawId, fullId]);
        msgRow = resFallback.rows[0] || null;
    }

    if (!msgRow) {
        return { ok: false, not_found: true, msg_id: rawId };
    }

    const prevJson = (msgRow.reacciones_json && typeof msgRow.reacciones_json === 'object' && !Array.isArray(msgRow.reacciones_json))
        ? { ...msgRow.reacciones_json }
        : {};
    const campo = fromMe ? 'propia' : 'cliente';
    const campoAt = fromMe ? 'propia_at' : 'cliente_at';
    if (!emojiLimpio) {
        delete prevJson[campo];
        delete prevJson[campoAt];
    } else {
        prevJson[campo] = emojiLimpio;
        prevJson[campoAt] = new Date().toISOString();
    }

    await pool.query(`
        UPDATE public.crm_whatsapp_mensajes
        SET reacciones_json = $2::jsonb
        WHERE id = $1
    `, [msgRow.id, JSON.stringify(prevJson)]);

    let pendienteCerrado = false;
    let resguardadoPorPostergado = false;

    if (Boolean(fromMe) && emojiLimpio !== '' && Boolean(aplicarCierrePendiente) && msgRow.from_me === false) {
        // Verificar si existe un bloque entrante más nuevo sin atender (> 2 minutos después)
        const masNuevoRes = await pool.query(`
            SELECT 1
            FROM public.crm_whatsapp_mensajes
            WHERE chat_id = $1
              AND from_me = false
              AND fecha_mensaje > ($2::timestamp + INTERVAL '2 minutes')
            LIMIT 1
        `, [msgRow.chat_id, msgRow.fecha_mensaje]);

        if (masNuevoRes.rows.length === 0) {
            const chatRes = await pool.query(`
                SELECT id, esperando_respuesta, no_leidos, marcado_pendiente_manual, postergado_motivo, ultimo_mensaje_at
                FROM public.crm_whatsapp_chats
                WHERE chat_id = $1
                LIMIT 1
            `, [msgRow.chat_id]);
            const chatRow = chatRes.rows[0] || null;
            if (chatRow) {
                if (Boolean(chatRow.marcado_pendiente_manual) && Boolean(chatRow.postergado_motivo)) {
                    resguardadoPorPostergado = true;
                } else if (chatRow.esperando_respuesta === true || Number(chatRow.no_leidos || 0) !== 0) {
                    await pool.query(`
                        UPDATE public.crm_whatsapp_chats
                        SET esperando_respuesta = false,
                            no_leidos = 0,
                            marcado_pendiente_manual = false,
                            atendido_hasta_at = GREATEST(NOW(), COALESCE(ultimo_mensaje_at, NOW())),
                            updated_at = NOW()
                        WHERE id = $1
                    `, [chatRow.id]);
                    pendienteCerrado = true;
                }
            }
        }
    }

    return {
        ok: true,
        msg_id: msgRow.msg_id,
        chat_id: msgRow.chat_id,
        from_me_mensaje: Boolean(msgRow.from_me),
        reacciones_json: prevJson,
        pendiente_cerrado: pendienteCerrado,
        resguardado_por_postergado: resguardadoPorPostergado
    };
}

/**
 * Actualiza el estado de lectura/entrega (ACK) cuando WhatsApp notifica cambio de tilde
 * ack: 1 = enviado (✓), 2 = recibido en dispositivo (✓✓), 3 = leído azul (✓✓), 4 = reproducido
 */
async function actualizarAckMensaje(msgId, chatId, nuevoAck) {
    if (!msgId || typeof nuevoAck !== 'number') return;
    await asegurarTablasCrmWhatsapp();
    const rawId = String(msgId).split('_').pop();
    try {
        await pool.query(`
            UPDATE public.crm_whatsapp_mensajes
            SET ack = GREATEST(ack, $2)
            WHERE msg_id = $1 OR msg_id = $3
        `, [rawId, nuevoAck, String(msgId)]);

        if (chatId) {
            await pool.query(`
                UPDATE public.crm_whatsapp_chats
                SET ultimo_mensaje_ack = GREATEST(ultimo_mensaje_ack, $2),
                    updated_at = NOW()
                WHERE chat_id = $1 AND ultimo_mensaje_from_me = true
            `, [chatId, nuevoAck]);
        }
    } catch (err) {
        console.warn('⚠️ [CRM-WHATSAPP-DB] Error actualizando ACK:', err.message);
    }
}

/**
 * Rutina idempotente de saneamiento: fusiona pares duplicados donde un envío saliente de LAMDA
 * quedó con `msg_id LIKE 'lamda-%'` y segundos después ingresó su eco real (`3EB0...`) desde WhatsApp Web.
 * Conserva la fila con el `msg_id` real y su `ack`, enriquecida con el prefijo del adjunto (`📄 [archivo.pdf]`),
 * y elimina únicamente la fila temporal redundante. Nunca toca mensajes únicos.
 */
async function deduplicarAdjuntosSalientesDuplicados() {
    const pares = await pool.query(`
        SELECT DISTINCT ON (a.id)
            a.id AS temp_id,
            a.cuerpo AS temp_cuerpo,
            a.media_filename AS temp_filename,
            a.media_mimetype AS temp_mimetype,
            a.ack AS temp_ack,
            b.id AS real_id,
            b.cuerpo AS real_cuerpo,
            b.ack AS real_ack
        FROM public.crm_whatsapp_mensajes a
        JOIN public.crm_whatsapp_mensajes b
          ON b.chat_id = a.chat_id
         AND b.from_me = TRUE
         AND b.id <> a.id
         AND b.msg_id NOT LIKE 'lamda-%'
         AND ABS(EXTRACT(EPOCH FROM (a.fecha_mensaje - b.fecha_mensaje))) <= 35
         AND (
             (
                 a.media_filename IS NOT NULL AND a.media_filename <> ''
                 AND b.media_filename IS NOT NULL
                 AND LOWER(TRIM(a.media_filename)) = LOWER(TRIM(b.media_filename))
             )
             OR (
                 REGEXP_REPLACE(
                     REGEXP_REPLACE(TRIM(COALESCE(a.cuerpo, '')), '^(📄|📷|📎)\\s*\\[[^\\]]+\\]\\s*', ''),
                     '\\s+', ' ', 'g'
                 ) = REGEXP_REPLACE(
                     REGEXP_REPLACE(TRIM(COALESCE(b.cuerpo, '')), '^(📄|📷|📎)\\s*\\[[^\\]]+\\]\\s*', ''),
                     '\\s+', ' ', 'g'
                 )
                 AND TRIM(COALESCE(b.cuerpo, '')) <> ''
             )
         )
        WHERE a.from_me = TRUE
          AND a.msg_id LIKE 'lamda-%'
        ORDER BY a.id ASC, ABS(EXTRACT(EPOCH FROM (a.fecha_mensaje - b.fecha_mensaje))) ASC
    `);

    if (pares.rows.length === 0) return 0;

    let fusionados = 0;
    for (const p of pares.rows) {
        const cuerpoFinal = (tienePrefijoAdjuntoCuerpo(p.temp_cuerpo) && !tienePrefijoAdjuntoCuerpo(p.real_cuerpo))
            ? p.temp_cuerpo
            : (p.real_cuerpo || p.temp_cuerpo);

        await pool.query(`
            UPDATE public.crm_whatsapp_mensajes
            SET cuerpo = $2,
                media_filename = COALESCE(media_filename, $3),
                media_mimetype = COALESCE(media_mimetype, $4),
                ack = GREATEST(ack, $5)
            WHERE id = $1
        `, [p.real_id, cuerpoFinal, p.temp_filename || null, p.temp_mimetype || null, p.temp_ack || 1]);

        await pool.query('DELETE FROM public.crm_whatsapp_mensajes WHERE id = $1', [p.temp_id]);
        fusionados++;
    }

    if (fusionados > 0) {
        console.log(`🧹 [CRM-WHATSAPP-DB] Fusionados ${fusionados} pares de mensajes/adjuntos salientes duplicados (lamda-* -> msg_id real).`);
    }
    return fusionados;
}

/**
 * Rutina idempotente de saneamiento: elimina eventos técnicos de protocolo WhatsApp
 * (call_log, notification_template, e2e_notification, revoked, rich_response, etc.)
 * y recalcula ultimo_mensaje_* y esperando_respuesta de los chats afectados.
 */
async function limpiarMensajesProtocoloHistoricos() {
    const tiposArr = Array.from(TIPOS_MENSAJE_PROTOCOLO_IGNORADOS);
    const delRes = await pool.query(`
        DELETE FROM public.crm_whatsapp_mensajes
        WHERE LOWER(COALESCE(tipo_mensaje, '')) = ANY($1::text[])
           OR TRIM(COALESCE(cuerpo, '')) ~* '^💬\\s*\\[(e2e_notification|notification_template|call_log|revoked|rich_response|gp2|protocol|biz_content_placeholder|ciphertext|notification|broadcast_notification|group_notification|unknown)\\]'
        RETURNING chat_id
    `, [tiposArr]);

    const chatsAfectados = new Set(delRes.rows.map(r => r.chat_id));

    // Detectar también chats cuyo ultimo_mensaje_texto todavía exhibe una etiqueta de protocolo
    const chatsTextoProto = await pool.query(`
        SELECT chat_id
        FROM public.crm_whatsapp_chats
        WHERE TRIM(COALESCE(ultimo_mensaje_texto, '')) ~* '^💬\\s*\\[(e2e_notification|notification_template|call_log|revoked|rich_response|gp2|protocol|biz_content_placeholder|ciphertext|notification|broadcast_notification|group_notification|unknown)\\]'
    `);
    chatsTextoProto.rows.forEach(r => chatsAfectados.add(r.chat_id));

    let chatsRecalculados = 0;
    for (const cid of chatsAfectados) {
        const ultRes = await pool.query(`
            SELECT cuerpo, from_me, ack, fecha_mensaje
            FROM public.crm_whatsapp_mensajes
            WHERE chat_id = $1
            ORDER BY fecha_mensaje DESC, id DESC
            LIMIT 1
        `, [cid]);

        if (ultRes.rows.length > 0) {
            const ult = ultRes.rows[0];
            await pool.query(`
                UPDATE public.crm_whatsapp_chats
                SET ultimo_mensaje_texto = $2,
                    ultimo_mensaje_from_me = $3,
                    ultimo_mensaje_ack = $4,
                    ultimo_mensaje_at = $5,
                    esperando_respuesta = CASE WHEN $3 = true THEN false ELSE esperando_respuesta END,
                    no_leidos = CASE WHEN $3 = true THEN 0 ELSE no_leidos END,
                    updated_at = NOW()
                WHERE chat_id = $1
            `, [cid, ult.cuerpo, Boolean(ult.from_me), ult.ack || 1, ult.fecha_mensaje]);
        } else {
            await pool.query(`
                UPDATE public.crm_whatsapp_chats
                SET ultimo_mensaje_texto = NULL,
                    ultimo_mensaje_from_me = false,
                    ultimo_mensaje_ack = 0,
                    ultimo_mensaje_at = NULL,
                    esperando_respuesta = false,
                    no_leidos = 0,
                    updated_at = NOW()
                WHERE chat_id = $1
            `, [cid]);
        }
        chatsRecalculados++;
    }

    if (delRes.rowCount > 0 || chatsRecalculados > 0) {
        console.log(`🧹 [CRM-WHATSAPP-DB] Limpieza de protocolo WA: ${delRes.rowCount} eventos eliminados, ${chatsRecalculados} chats recalculados.`);
    }
    return { eliminados: delRes.rowCount, chatsRecalculados };
}

/**
 * Propaga el aislamiento PERSONAL / OCULTO a todos los teléfonos del mismo cliente Búnker
 * y también a posibles segundos números no vinculados que compartan nombre y apellido (>=2 tokens).
 */
async function propagarCategoriaPersonalEnCliente({ bunkerClienteId = null, clienteNombre = '', contactoNombre = '', pushnameWa = '' } = {}) {
    let propagados = 0;
    if (bunkerClienteId) {
        const resB = await pool.query(`
            UPDATE public.crm_whatsapp_chats
            SET categoria_contacto = 'PERSONAL',
                modo_privacidad = 'OCULTO',
                esperando_respuesta = false,
                no_leidos = 0,
                updated_at = NOW()
            WHERE bunker_cliente_id = $1
              AND (categoria_contacto <> 'PERSONAL' OR modo_privacidad <> 'OCULTO' OR esperando_respuesta = true)
        `, [Number(bunkerClienteId)]);
        propagados += resB.rowCount;
    }

    const tokensBase = Array.from(new Set([
        ...extraerTokensNombrePersona(clienteNombre),
        ...extraerTokensNombrePersona(contactoNombre),
        ...extraerTokensNombrePersona(pushnameWa)
    ]));
    if (tokensBase.length >= 2) {
        const baseSet = new Set(tokensBase);
        const sinVinc = await pool.query(`
            SELECT id, contacto_nombre, pushname_wa
            FROM public.crm_whatsapp_chats
            WHERE bunker_cliente_id IS NULL
              AND categoria_manual = false
              AND (categoria_contacto <> 'PERSONAL' OR modo_privacidad <> 'OCULTO' OR esperando_respuesta = true)
        `);
        for (const r of sinVinc.rows) {
            if (coincidePersonaAisladaPorNombre([baseSet], r.pushname_wa, r.contacto_nombre)) {
                await pool.query(`
                    UPDATE public.crm_whatsapp_chats
                    SET categoria_contacto = 'PERSONAL',
                        modo_privacidad = 'OCULTO',
                        esperando_respuesta = false,
                        no_leidos = 0,
                        updated_at = NOW()
                    WHERE id = $1
                `, [r.id]);
                propagados++;
            }
        }
    }
    invalidarCacheCategoriasCrm();
    return propagados;
}

/**
 * Rescate quirúrgico e idempotente de contactos comerciales reales sepultados en PERSONAL / OCULTO
 * por el comportamiento anterior (sin ensuciar jamás chats personales o familiares genuinos).
 * Reglas:
 *  - R1: Clientes Búnker con evidencia transaccional comercial -> CLIENTE_BUNKER / ACTIVO
 *  - R2: Proveedores / transporte / ofertas de marca -> PROVEEDOR / SILENCIADO_PIZARRA
 *  - R3: Captación de Nodos iniciada por Martín -> PROSPECTO_NODO / ACTIVO
 *  - R4: Consultas comerciales / desconocidos entrantes recientes -> NUEVO_SIN_CLASIFICAR (sin responder), PROSPECTO (respondido) o CONSULTA_MINORISTA
 */
async function rescatarOportunidadesComercialesSepultadasIdempotente() {
    const resPersonal = await pool.query(`
        SELECT c.id, c.chat_id, c.telefono_normalizado, c.bunker_cliente_id, c.es_cliente_bunker,
               c.cliente_nombre, c.contacto_nombre, c.pushname_wa, c.modo_privacidad,
               c.categoria_contacto, c.categoria_manual, c.esperando_respuesta, c.no_leidos,
               c.ultimo_mensaje_texto, c.ultimo_mensaje_from_me, c.ultimo_mensaje_at,
               c.triage_recepcion_json
        FROM public.crm_whatsapp_chats c
        WHERE c.categoria_contacto = 'PERSONAL'
          AND COALESCE(c.categoria_manual, false) = false
    `);
    if (resPersonal.rows.length === 0) {
        return { revisados: 0, rescatados: 0, detalle: [] };
    }

    const regexProveedoresHistoricos = /\b(villares|bavosi|kennilar|martilan|pedidos\s+fada|\bfada\b|quercus|gustavo\s+bolsas|aviso\s+de\s+recepcion\s+conforme\s+lamda|expediente\s+dev\s*\d*|cheques\s+debidamente\s+endosados|sumando\s+distribuidores\s+para\s+llevar\s+la\s+marca|les\s+envio\s+la\s+lista\s+de\s+esta\s+semana|actualizamos\s+lista\s+de\s+precios|adjunto\s+lista\s+de\s+precios\s+actualizada)\b/i;
    const regexNodosHistoricos = /\b(tienda\s+online\s+de\s+nutricion\s+saludable|distribuidora\s+y\s+elaboradora\s+de\s+frutos\s+secos.*tus\s+clases)\b/i;
    const regexConsultaComercialAmpliada = /\b(soy\s+martin\s+de\s+lamda|aceite\s+de\s+coco|cotizacion_consumidor_final|avellanas\s+tenes|por\s+10\s*kg|bolsa\s+de\s+mani|nueces)\b/i;
    const ahoraMs = Date.now();
    const MS_7_DIAS = 7 * 24 * 3600 * 1000;
    const MS_14_DIAS = 14 * 24 * 3600 * 1000;

    let rescatados = 0;
    const detalle = [];
    const resumen = { CLIENTE_BUNKER: 0, PROVEEDOR: 0, PROSPECTO_NODO: 0, NUEVO_SIN_CLASIFICAR: 0, PROSPECTO: 0, CONSULTA_MINORISTA: 0 };

    for (const ch of resPersonal.rows) {
        const mRes = await pool.query(`
            SELECT from_me, cuerpo, media_filename, fecha_mensaje
            FROM public.crm_whatsapp_mensajes
            WHERE chat_id = $1
            ORDER BY fecha_mensaje DESC, id DESC
            LIMIT 12
        `, [ch.chat_id]);

        const msgs = mRes.rows.reverse();
        const textoTodos = msgs.map(m => `${m.cuerpo || ''} ${m.media_filename || ''}`).join('\n');
        const textoEntrantes = msgs.filter(m => !m.from_me).map(m => `${m.cuerpo || ''} ${m.media_filename || ''}`).join('\n');
        const textoSalientes = msgs.filter(m => m.from_me).map(m => `${m.cuerpo || ''} ${m.media_filename || ''}`).join('\n');
        const normTodos = normalizarTextoSimple(textoTodos);
        const normEntrantes = normalizarTextoSimple(textoEntrantes);
        const normMeta = normalizarTextoSimple(`${ch.pushname_wa || ''} ${ch.contacto_nombre || ''} ${ch.cliente_nombre || ''}`);
        const combFullNorm = `${normMeta} ${normTodos}`;

        // Filtro duro de preservación personal/familiar/social/servicios personales
        if (esHiloGenuinamentePersonalOSocial(textoTodos, ch.pushname_wa, ch.contacto_nombre)) {
            continue;
        }
        // Si es contacto bot/spam obvio no rescatarlo como comercial
        if (!ch.bunker_cliente_id && esContactoBotOSpam(ch.telefono_normalizado || ch.chat_id, ch.pushname_wa, ch.contacto_nombre)) {
            continue;
        }

        const ultAtMs = ch.ultimo_mensaje_at ? new Date(ch.ultimo_mensaje_at).getTime() : 0;
        const antiguedadMs = ultAtMs > 0 ? (ahoraMs - ultAtMs) : Infinity;
        const tieneEntrantes = msgs.some(m => !m.from_me);
        const tieneSalientes = msgs.some(m => m.from_me);
        const ultEsEntrante = msgs.length > 0 ? !msgs[msgs.length - 1].from_me : (ch.ultimo_mensaje_from_me === false);

        let catDestino = null;
        let modoDestino = null;
        let espDestino = Boolean(ch.esperando_respuesta);
        let motivoRescate = '';

        // R1: Clientes Búnker comerciales arrastrados por error
        if (ch.bunker_cliente_id) {
            const tieneEvidenciaComercial = REGEX_EVIDENCIA_COMERCIAL_BUNKER_WA.test(combFullNorm)
                || msgs.some(m => !m.from_me && esConsultaComercialEntranteTexto(m.cuerpo || ''));
            if (tieneEvidenciaComercial) {
                catDestino = 'CLIENTE_BUNKER';
                modoDestino = 'ACTIVO';
                motivoRescate = 'R1_CLIENTE_BUNKER_COMERCIAL';
                if (ultEsEntrante && antiguedadMs <= MS_14_DIAS) espDestino = true;
            }
        }

        // R2: Proveedores / Transporte / Ofertas de marca
        if (!catDestino && !ch.bunker_cliente_id) {
            const matchProvNombre = await esContactoProveedorRegistradoOPorNombre(ch.telefono_normalizado || ch.chat_id, ch.pushname_wa, ch.contacto_nombre);
            const matchProvTexto = regexProveedoresHistoricos.test(combFullNorm)
                || msgs.some(m => !m.from_me && esMensajeOfertaDeProveedorEntrante(normalizarTextoSimple(m.cuerpo || '')));
            if (matchProvNombre || matchProvTexto) {
                catDestino = 'PROVEEDOR';
                modoDestino = 'SILENCIADO_PIZARRA';
                motivoRescate = matchProvNombre ? 'R2_PROVEEDOR_REGISTRADO_O_NOMBRE' : 'R2_PROVEEDOR_SENAL_HILO';
                if (ultEsEntrante && antiguedadMs <= MS_14_DIAS) espDestino = true;
            }
        }

        // R3: Captación de Nodos iniciada por Martín
        if (!catDestino && !ch.bunker_cliente_id) {
            const detNodos = nodosCaptacionCrm.detectarContextoHiloNodosWa({
                mensajesRecientes: msgs,
                categoriaContacto: 'PERSONAL',
                frenteActivo: 'AUTO',
                nodoCaptacionJson: {},
                clienteNombre: ch.cliente_nombre || '',
                contactoNombre: ch.contacto_nombre || ch.pushname_wa || '',
                bunkerClienteId: null
            });
            if (detNodos?.detectadoAutoPorHilo || regexNodosHistoricos.test(normTodos)) {
                catDestino = 'PROSPECTO_NODO';
                modoDestino = 'ACTIVO';
                motivoRescate = 'R3_NODOS_CAPTACION';
            }
        }

        // R4: Consultas comerciales / minoristas / desconocidos entrantes recientes
        if (!catDestino && !ch.bunker_cliente_id) {
            if (/cotizacion_consumidor_final/i.test(textoTodos)) {
                catDestino = 'CONSULTA_MINORISTA';
                modoDestino = 'SILENCIADO_PIZARRA';
                espDestino = false;
                motivoRescate = 'R4_COTIZACION_MINORISTA';
            } else {
                const tieneSenalComercial = msgs.some(m =>
                    esMensajeConsultaWebLamda(m.cuerpo || '')
                    || (!m.from_me && esConsultaComercialEntranteTexto(m.cuerpo || ''))
                ) || regexConsultaComercialAmpliada.test(normTodos)
                  || (/\b(martin|lamda)\b/i.test(normSalientesSoloTexto(textoSalientes)) && /\b(frutos\s+secos|mayorista|lista|precios?|cotiz)/i.test(normEntrantes));

                const esNumeroDesconocidoReciente = tieneEntrantes
                    && ultEsEntrante
                    && antiguedadMs <= MS_7_DIAS
                    && esTextoSoloTelefono(ch.pushname_wa || ch.contacto_nombre || '');

                if (tieneSenalComercial) {
                    const sinRespuestaReciente = !tieneSalientes || (ultEsEntrante && antiguedadMs <= MS_14_DIAS);
                    if (sinRespuestaReciente) {
                        catDestino = 'NUEVO_SIN_CLASIFICAR';
                        modoDestino = 'ACTIVO';
                        espDestino = true;
                        motivoRescate = 'R4_CONSULTA_COMERCIAL_PENDIENTE';
                    } else {
                        catDestino = 'PROSPECTO';
                        modoDestino = 'ACTIVO';
                        espDestino = false;
                        motivoRescate = 'R4_CONSULTA_COMERCIAL_RESPONDIDA';
                    }
                } else if (esNumeroDesconocidoReciente) {
                    catDestino = 'NUEVO_SIN_CLASIFICAR';
                    modoDestino = 'ACTIVO';
                    espDestino = true;
                    motivoRescate = 'R4_DESCONOCIDO_ENTRANTE_7D';
                }
            }
        }

        if (catDestino) {
            const triagePrev = (ch.triage_recepcion_json && typeof ch.triage_recepcion_json === 'object')
                ? ch.triage_recepcion_json
                : {};
            const triageUpd = {
                ...triagePrev,
                rescatado_auto: true,
                rescatado_motivo: motivoRescate,
                rescatado_en: new Date().toISOString()
            };
            await pool.query(`
                UPDATE public.crm_whatsapp_chats
                SET categoria_contacto = $2,
                    modo_privacidad = $3,
                    esperando_respuesta = $4,
                    no_leidos = CASE WHEN $4::boolean THEN GREATEST(COALESCE(no_leidos, 0), 1) ELSE no_leidos END,
                    triage_recepcion_json = $5::jsonb,
                    updated_at = NOW()
                WHERE id = $1
            `, [ch.id, catDestino, modoDestino, espDestino, JSON.stringify(triageUpd)]);

            rescatados++;
            resumen[catDestino] = (resumen[catDestino] || 0) + 1;
            detalle.push({
                id: ch.id,
                nombre: ch.cliente_nombre || ch.contacto_nombre || ch.pushname_wa || ch.telefono_normalizado,
                categoria: catDestino,
                motivo: motivoRescate,
                esperando_respuesta: espDestino
            });
        }
    }

    if (rescatados > 0) {
        invalidarCacheCategoriasCrm();
        console.log(`🚑 [CRM-WHATSAPP-DB] Rescate quirúrgico completado (${rescatados} chats rescatados de PERSONAL):`, JSON.stringify(resumen));
    }
    return { revisados: resPersonal.rows.length, rescatados, resumen, detalle };
}

function normSalientesSoloTexto(textoSalientes) {
    return normalizarTextoSimple(textoSalientes || '');
}

/**
 * Clasificación idempotente inicial y de respaldo para todos los chats en crm_whatsapp_chats
 * que aún no tienen categoría manual (categoria_manual = false).
 * Preserva siempre NUEVO_SIN_CLASIFICAR, CONSULTA_MINORISTA, PROSPECTO_NODO y PROVEEDOR.
 */
async function clasificarChatsExistentesIdempotente() {
    invalidarCacheCategoriasCrm();
    await obtenerDirectorioProveedores(true);
    await obtenerContextoAisladosPersonales(true);

    // 1. Propagar primero aislamiento únicamente de fichas marcadas manualmente o genuinamente personales (sin evidencia comercial en el cliente o con marcadores personales)
    const ocultosRes = await pool.query(`
        SELECT DISTINCT c.bunker_cliente_id, c.cliente_nombre, c.contacto_nombre, c.pushname_wa,
               c.categoria_manual,
               EXISTS (
                   SELECT 1 FROM public.crm_whatsapp_mensajes m
                   WHERE (
                       m.chat_id = c.chat_id
                       OR (
                           c.bunker_cliente_id IS NOT NULL
                           AND m.chat_id IN (
                               SELECT c2.chat_id
                               FROM public.crm_whatsapp_chats c2
                               WHERE c2.bunker_cliente_id = c.bunker_cliente_id
                           )
                       )
                   )
                     AND m.cuerpo ~* '(presupuesto\\s*n[º°]?|factura\\s+[abc]\\b|factura-\\d{4}-\\d+|factura\\s+emitida\\s+por\\s+lamda|recibo\\s+de\\s+pago|rec-pago-|entrega\\s+confirmada|pedido\\s*#?\\d+\\s+(ha\\s+sido\\s+)?entregado|lamda\\s+(est[aá]\\s+)?en\\s+camino|cuenta_corriente_cb-|\\bnodo\\b|bolsa\\s+de\\s+\\w+)'
               ) AS tiene_evidencia_comercial,
               EXISTS (
                   SELECT 1 FROM public.crm_whatsapp_mensajes m
                   WHERE m.chat_id = c.chat_id
                     AND m.cuerpo ~* '(te\\s+quiero|mamuuu|matilda\\s+te\\s+ama|zorritis|amigazo\\s+querido|hola\\s+tio+|feliz\\s+cumple)'
               ) AS tiene_marcador_personal
        FROM public.crm_whatsapp_chats c
        WHERE (c.bunker_cliente_id IS NOT NULL AND (c.modo_privacidad = 'OCULTO' OR c.categoria_contacto = 'PERSONAL'))
           OR (c.categoria_manual = true AND c.categoria_contacto = 'PERSONAL')
    `);
    for (const oc of ocultosRes.rows) {
        if (oc.bunker_cliente_id && !oc.categoria_manual && oc.tiene_evidencia_comercial && !oc.tiene_marcador_personal) {
            continue;
        }
        await propagarCategoriaPersonalEnCliente({
            bunkerClienteId: oc.bunker_cliente_id,
            clienteNombre: oc.cliente_nombre,
            contactoNombre: oc.contacto_nombre,
            pushnameWa: oc.pushname_wa
        });
    }

    // 2. Identificar chats sin bunker_cliente_id a los que LAMDA ya envió PDFs/cotizaciones comerciales
    const pdfComRes = await pool.query(`
        SELECT DISTINCT chat_id
        FROM public.crm_whatsapp_mensajes
        WHERE from_me = true
          AND (
              LOWER(COALESCE(media_filename, '')) ~ '(cotizacion|lista|presupuesto|prospecto|catalogo)'
              OR LOWER(COALESCE(cuerpo, '')) ~ '(cotizacion_consulta_de_precios|prospecto|lista de precios lamda|portal b2b)'
          )
    `);
    const chatsConPdfComercial = new Set(pdfComRes.rows.map(r => r.chat_id));

    // 2b. Identificar chats con mensajes entrantes provenientes de lamdaser.com (plantillas nuevas y viejas)
    const webLeadRes = await pool.query(`
        SELECT DISTINCT chat_id, cuerpo
        FROM public.crm_whatsapp_mensajes
        WHERE from_me = false
          AND LOWER(COALESCE(cuerpo, '')) ~ '(vi su p.gina web|establecer contacto comercial|p.gina oficial|lamdaser\\.com|abastecimiento mayorista|compra minorista|consumo personal|pool de compras|compra conjunta|marca blanca|modelo de nodos)'
    `);
    const chatsConConsultaWeb = new Map();
    for (const r of webLeadRes.rows) {
        if (!chatsConConsultaWeb.has(r.chat_id)) {
            chatsConConsultaWeb.set(r.chat_id, r.cuerpo || '');
        }
    }

    // 2c. Identificar chats que tienen al menos un mensaje entrante real (para no degradarlos a PERSONAL)
    const entrantesRes = await pool.query(`
        SELECT DISTINCT chat_id
        FROM public.crm_whatsapp_mensajes
        WHERE from_me = false
    `);
    const chatsConEntrantes = new Set(entrantesRes.rows.map(r => r.chat_id));

    // 3. Evaluar chats no manuales (o SIN_CLASIFICAR), preservando siempre PROSPECTO_NODO, NUEVO_SIN_CLASIFICAR, CONSULTA_MINORISTA, PROVEEDOR
    //    y chats PERSONAL previos (el rescate selectivo de PERSONAL lo hace rescatarOportunidadesComercialesSepultadasIdempotente).
    const chatsRes = await pool.query(`
        SELECT id, chat_id, telefono_normalizado, bunker_cliente_id, es_cliente_bunker,
               cliente_nombre, contacto_nombre, pushname_wa, modo_privacidad,
               categoria_contacto, categoria_manual, ultimo_mensaje_texto, ultimo_mensaje_from_me,
               esperando_respuesta, frente_activo, nodo_captacion_json
        FROM public.crm_whatsapp_chats
        WHERE (categoria_manual = false OR categoria_contacto = 'SIN_CLASIFICAR')
          AND categoria_contacto NOT IN ('PROSPECTO_NODO', 'NUEVO_SIN_CLASIFICAR', 'CONSULTA_MINORISTA', 'PROVEEDOR')
          AND COALESCE(frente_activo, 'AUTO') <> 'NODOS'
          AND NOT (bunker_cliente_id IS NULL AND COALESCE((nodo_captacion_json->>'activo')::boolean, false) = true)
    `);

    let actualizados = 0;
    const resumen = { CLIENTE_BUNKER: 0, PROSPECTO: 0, PROSPECTO_NODO: 0, NUEVO_SIN_CLASIFICAR: 0, PROVEEDOR: 0, CONSULTA_MINORISTA: 0, PERSONAL: 0, IGNORADO_BOT: 0 };

    for (const ch of chatsRes.rows) {
        const esPersonalPrevio = ch.categoria_contacto === 'PERSONAL';
        const esProspectoYaRespondido = ch.categoria_contacto === 'PROSPECTO' && Boolean(ch.ultimo_mensaje_from_me);
        const textoConsultaWeb = chatsConConsultaWeb.get(ch.chat_id) || '';
        const cuerpoEval = ch.ultimo_mensaje_texto || textoConsultaWeb || '';
        const veniaOcultoWeb = Boolean(textoConsultaWeb || esMensajeConsultaWebLamda(ch.ultimo_mensaje_texto || ''))
            && !ch.bunker_cliente_id
            && (ch.categoria_contacto === 'PERSONAL' || ch.modo_privacidad === 'OCULTO');
        if (esPersonalPrevio && !veniaOcultoWeb) {
            continue;
        }
        const catNueva = await determinarCategoriaContactoAutomatica({
            telefono: ch.telefono_normalizado || ch.chat_id,
            pushname: ch.pushname_wa,
            contactoNombre: ch.contacto_nombre,
            bunkerClienteId: ch.bunker_cliente_id,
            esClienteBunker: Boolean(ch.es_cliente_bunker),
            modoPrivacidad: ch.modo_privacidad || 'ACTIVO',
            cuerpo: textoConsultaWeb && !esMensajeConsultaWebLamda(cuerpoEval) && !nodosCaptacionCrm.esTextoSenalNodosParaCategoria(cuerpoEval)
                ? `${cuerpoEval}\n${textoConsultaWeb}`
                : cuerpoEval,
            mediaFilename: '',
            tienePdfComercial: chatsConPdfComercial.has(ch.chat_id),
            fromMe: Boolean(ch.ultimo_mensaje_from_me),
            tieneEntrantes: (esPersonalPrevio || esProspectoYaRespondido) ? false : chatsConEntrantes.has(ch.chat_id)
        });
        if (ch.categoria_contacto === 'PROSPECTO' && (catNueva === 'NUEVO_SIN_CLASIFICAR' || catNueva === 'PERSONAL')) {
            // Preservar prospectos ya clasificados sin degradarlos a NUEVO_SIN_CLASIFICAR/PERSONAL ni reactivar alertas viejas
            continue;
        }
        resumen[catNueva] = (resumen[catNueva] || 0) + 1;

        let nuevoModo = ch.modo_privacidad || 'ACTIVO';
        let nuevoEsp = Boolean(ch.esperando_respuesta);
        let limpiarNoLeidos = false;

        if (catNueva === 'IGNORADO_BOT') {
            nuevoModo = 'OCULTO';
            nuevoEsp = false;
            limpiarNoLeidos = true;
        } else if (catNueva === 'PROSPECTO_NODO' || catNueva === 'NUEVO_SIN_CLASIFICAR') {
            nuevoModo = 'ACTIVO';
            if ((veniaOcultoWeb || catNueva === 'NUEVO_SIN_CLASIFICAR') && !ch.ultimo_mensaje_from_me) {
                nuevoEsp = true;
            }
        } else if (catNueva === 'PROSPECTO' && veniaOcultoWeb) {
            nuevoModo = 'ACTIVO';
            if (!ch.ultimo_mensaje_from_me) {
                nuevoEsp = true;
            }
        } else if (catNueva === 'PERSONAL' && !esProspectoYaRespondido) {
            nuevoModo = 'OCULTO';
            if (!ch.bunker_cliente_id) {
                nuevoEsp = false;
                limpiarNoLeidos = true;
            }
        } else if (catNueva === 'PERSONAL' && esProspectoYaRespondido) {
            // Preservar prospectos respondidos previamente (ej. Adriana Abel / Nutryfrut)
            continue;
        } else if (catNueva === 'PROVEEDOR' && nuevoModo === 'ACTIVO') {
            nuevoModo = 'SILENCIADO_PIZARRA';
        }

        if (catNueva !== ch.categoria_contacto || nuevoModo !== ch.modo_privacidad || nuevoEsp !== Boolean(ch.esperando_respuesta)) {
            await pool.query(`
                UPDATE public.crm_whatsapp_chats
                SET categoria_contacto = $2,
                    modo_privacidad = $3,
                    esperando_respuesta = $4,
                    no_leidos = CASE WHEN $5::boolean THEN 0 ELSE no_leidos END,
                    updated_at = NOW()
                WHERE id = $1
            `, [ch.id, catNueva, nuevoModo, nuevoEsp, limpiarNoLeidos]);
            actualizados++;
        }
    }

    if (actualizados > 0) {
        console.log(`🏷️ [CRM-WHATSAPP-DB] Clasificación automática de chats actualizada (${actualizados} cambios):`, JSON.stringify(resumen));
    }
    return { actualizados, resumen };
}

/**
 * Re-ejecuta el cruce de todos los chats no vinculados manualmente contra bunker_clientes
 */
async function rematchearChatsConBunker() {
    await asegurarTablasCrmWhatsapp();
    await obtenerDirectorioClientes(true);
    const aislados = await obtenerContextoAisladosPersonales(true);
    const chatsRes = await pool.query(`
        SELECT chat_id, telefono_normalizado, vinculacion_manual, categoria_manual,
               bunker_cliente_id, cliente_nombre, codigo_bunker_cliente,
               categoria_contacto, modo_privacidad
        FROM public.crm_whatsapp_chats
        WHERE vinculacion_manual = false
    `);

    let vinculados = 0;
    for (const ch of chatsRes.rows) {
        const match = await resolverClienteBunkerPorTelefono(ch.telefono_normalizado || ch.chat_id, false);
        if (match.es_cliente_bunker && match.bunker_cliente_id) {
            const yaVinculado = Boolean(ch.bunker_cliente_id);
            const bunkerIdGuardar = yaVinculado ? ch.bunker_cliente_id : match.bunker_cliente_id;
            const clienteNombreGuardar = yaVinculado ? ch.cliente_nombre : match.cliente_nombre;
            const codigoBunkerGuardar = yaVinculado ? ch.codigo_bunker_cliente : match.codigo_bunker_cliente;
            const estaAislado = Boolean(
                ch.categoria_contacto === 'PERSONAL'
                || aislados.chatIdsAislados?.has(ch.chat_id)
                || aislados.bunkerIdsAislados.has(Number(match.bunker_cliente_id))
                || (ch.bunker_cliente_id && aislados.bunkerIdsAislados.has(Number(ch.bunker_cliente_id)))
            );
            await pool.query(`
                UPDATE public.crm_whatsapp_chats
                SET bunker_cliente_id = $2,
                    cliente_nombre = $3,
                    codigo_bunker_cliente = $4,
                    contacto_nombre = COALESCE(NULLIF($5, ''), contacto_nombre),
                    contacto_cargo = COALESCE(NULLIF($6, ''), contacto_cargo),
                    es_cliente_bunker = true,
                    categoria_contacto = CASE
                        WHEN COALESCE(categoria_manual, false) = false AND $7::boolean = false
                        THEN 'CLIENTE_BUNKER'
                        ELSE categoria_contacto
                    END,
                    modo_privacidad = CASE
                        WHEN COALESCE(categoria_manual, false) = false AND $7::boolean = false AND modo_privacidad = 'OCULTO'
                        THEN 'ACTIVO'
                        ELSE modo_privacidad
                    END,
                    updated_at = NOW()
                WHERE chat_id = $1
            `, [
                ch.chat_id,
                bunkerIdGuardar,
                clienteNombreGuardar,
                codigoBunkerGuardar,
                match.contacto_nombre,
                match.contacto_cargo,
                estaAislado
            ]);
            vinculados++;
        }
    }
    return { totalRevisados: chatsRes.rows.length, vinculados };
}

/**
 * Siembra inicialmente las fichas de chat para los clientes de Búnker con teléfono configurado
 * e importa el historial de seguimientos ya enviados desde LAMDA para que la consola tenga datos desde el minuto cero.
 */
async function sembrarDirectorioClientesEnChats() {
    try {
        const directorio = await obtenerDirectorioClientes(true);
        for (const cli of directorio) {
            if (!cli.contactos || cli.contactos.length === 0) continue;
            // Sembrar todos los contactos explícitos de WhatsApp del cliente (o el primero de respaldo si no tiene explícitos)
            const explicitos = cli.contactos.filter(c => c.esExplicito);
            const listaASembrar = explicitos.length > 0 ? explicitos : [cli.contactos[0]];
            const vistosClave = new Set();

            for (const ct of listaASembrar) {
                if (!ct || !ct.limpio || ct.limpio.length < 10) continue;
                const claveTel = ct.cola10 || ct.limpio;
                if (vistosClave.has(claveTel)) continue;
                vistosClave.add(claveTel);

                const chatId = `${ct.limpio}@c.us`;
                const rolInferidoSiembra = inferirRolOperativoDeterminista({
                    rolExplicito: ct.rol_operativo || null,
                    cargo: ct.cargo || '',
                    nombre: ct.nombre || '',
                    clienteNombre: cli.cliente_nombre || '',
                    flagsBunker: ct.flagsBunker || null
                });

                await pool.query(`
                    INSERT INTO public.crm_whatsapp_chats (
                        chat_id, telefono_normalizado, ultimos_digitos,
                        bunker_cliente_id, cliente_nombre, codigo_bunker_cliente,
                        contacto_nombre, contacto_cargo, rol_operativo, es_cliente_bunker,
                        modo_privacidad, esperando_respuesta, no_leidos,
                        ultimo_mensaje_texto, ultimo_mensaje_from_me, ultimo_mensaje_ack, ultimo_mensaje_at
                    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true, 'ACTIVO', false, 0, 'Cliente Búnker vinculado', true, 2, NULL)
                    ON CONFLICT (chat_id) DO UPDATE SET
                        bunker_cliente_id = EXCLUDED.bunker_cliente_id,
                        cliente_nombre = EXCLUDED.cliente_nombre,
                        codigo_bunker_cliente = EXCLUDED.codigo_bunker_cliente,
                        contacto_nombre = COALESCE(NULLIF(EXCLUDED.contacto_nombre, ''), public.crm_whatsapp_chats.contacto_nombre),
                        contacto_cargo = COALESCE(NULLIF(EXCLUDED.contacto_cargo, ''), public.crm_whatsapp_chats.contacto_cargo),
                        rol_operativo = CASE
                            WHEN public.crm_whatsapp_chats.rol_manual THEN public.crm_whatsapp_chats.rol_operativo
                            ELSE COALESCE(NULLIF(EXCLUDED.rol_operativo, ''), public.crm_whatsapp_chats.rol_operativo)
                        END,
                        es_cliente_bunker = true
                `, [
                    chatId,
                    ct.limpio,
                    ct.cola8,
                    cli.bunker_cliente_id,
                    cli.cliente_nombre,
                    cli.codigo_bunker_cliente,
                    ct.nombre || cli.cliente_nombre,
                    ct.cargo || '',
                    rolInferidoSiembra
                ]);
            }
        }

        // Reparar filas sembradas con texto placeholder: si tienen mensajes reales, usar su fecha/texto real; si no tienen mensajes, dejar ultimo_mensaje_at en NULL
        await pool.query(`
            UPDATE public.crm_whatsapp_chats c
            SET ultimo_mensaje_texto = sub.cuerpo,
                ultimo_mensaje_from_me = sub.from_me,
                ultimo_mensaje_at = sub.fecha_mensaje
            FROM (
                SELECT DISTINCT ON (chat_id) chat_id, cuerpo, from_me, fecha_mensaje
                FROM public.crm_whatsapp_mensajes
                ORDER BY chat_id, fecha_mensaje DESC, id DESC
            ) sub
            WHERE c.chat_id = sub.chat_id
              AND (c.ultimo_mensaje_texto = 'Cliente Búnker vinculado' OR c.ultimo_mensaje_at IS NULL)
        `).catch(() => {});

        await pool.query(`
            UPDATE public.crm_whatsapp_chats c
            SET ultimo_mensaje_at = NULL
            WHERE c.ultimo_mensaje_texto = 'Cliente Búnker vinculado'
              AND NOT EXISTS (SELECT 1 FROM public.crm_whatsapp_mensajes m WHERE m.chat_id = c.chat_id)
        `).catch(() => {});

        // Importar seguimientos previamente enviados desde LAMDA si existen
        try {
            const segRes = await pool.query(`
                SELECT id, bunker_cliente_id, cliente_nombre, contacto_nombre, telefono_destino, mensajes, enviado_at, created_at
                FROM public.crm_seguimientos_whatsapp
                WHERE estado = 'ENVIADO'
                ORDER BY COALESCE(enviado_at, created_at) ASC
                LIMIT 100
            `);
            for (const s of segRes.rows) {
                const infoTel = analizarTelefono(s.telefono_destino);
                if (!infoTel.limpio) continue;
                const chatId = `${infoTel.limpio}@c.us`;
                let msgs = s.mensajes;
                if (typeof msgs === 'string') {
                    try { msgs = JSON.parse(msgs); } catch (e) { msgs = [msgs]; }
                }
                if (!Array.isArray(msgs)) msgs = [msgs];
                const ts = s.enviado_at ? new Date(s.enviado_at).getTime() : (s.created_at ? new Date(s.created_at).getTime() : Date.now());

                for (let i = 0; i < msgs.length; i++) {
                    await registrarMensajeWhatsapp({
                        msgId: `lamda-seg-${s.id}-${i}`,
                        chatId,
                        telefono: infoTel.limpio,
                        fromMe: true,
                        cuerpo: String(msgs[i]),
                        tipoMensaje: 'chat',
                        ack: 2,
                        origenEnvio: 'lamda_seguimiento',
                        timestampMs: ts + i * 1000
                    });
                }
            }
        } catch (eSeg) {
            // Si aún no existe la tabla de seguimientos, ignorar silenciosamente
        }
    } catch (err) {
        console.warn('⚠️ [CRM-WHATSAPP-DB] Aviso en siembra inicial de chats:', err.message);
    }
}

/**
 * Sincroniza exactamente el estado de "No Leídos / Sin Ver" (unreadCount != 0) desde WhatsApp Web.
 * - Los chats que en WhatsApp ya están vistos (unreadCount === 0) pasan a esperando_respuesta = false y no_leidos = 0.
 * - Los chats que en WhatsApp están sin ver (unreadCount > 0) o marcados manualmente como no leídos (unreadCount === -1)
 *   quedan con esperando_respuesta = true.
 */
async function sincronizarEstadoNoLeidosDesdeWa(listaNoLeidosWa = []) {
    await asegurarTablasCrmWhatsapp();
    try {
        // Limpiar cualquier miniatura base64 (/9j/...) que haya ingresado como texto
        await pool.query(`
            UPDATE public.crm_whatsapp_chats
            SET ultimo_mensaje_texto = '📷 Imagen / Multimedia'
            WHERE ultimo_mensaje_texto LIKE '/9j/%'
        `);
        await pool.query(`
            UPDATE public.crm_whatsapp_mensajes
            SET cuerpo = CASE 
                WHEN tipo_mensaje = 'image' THEN '📷 Imagen'
                WHEN tipo_mensaje = 'document' THEN COALESCE('📎 ' || media_filename, '📄 Documento')
                WHEN tipo_mensaje IN ('ptt', 'audio') THEN '🎤 Mensaje de audio'
                ELSE '📎 Multimedia'
            END
            WHERE cuerpo LIKE '/9j/%'
        `);

        const chatIdsNoLeidos = [];

        for (const item of listaNoLeidosWa) {
            if (!item || !item.chatId) continue;

            const rawMensajes = Array.isArray(item.mensajes) ? item.mensajes : [];
            const mensajesReales = rawMensajes.filter(m => !esTipoMensajeProtocoloIgnorado(m?.tipoMensaje, m?.cuerpo));

            // Si WhatsApp reportó unreadCount pero todos los mensajes del lote son ruido de protocolo, no activar alerta falsa
            if (rawMensajes.length > 0 && mensajesReales.length === 0) {
                continue;
            }
            if (rawMensajes.length === 0 && esTipoMensajeProtocoloIgnorado('', item.ultimoTexto)) {
                continue;
            }

            const chatActualRes = await pool.query(
                `SELECT id, esperando_respuesta, atendido_hasta_at, marcado_pendiente_manual,
                        ultimo_mensaje_from_me, ultimo_mensaje_at
                 FROM public.crm_whatsapp_chats
                 WHERE chat_id = $1
                 LIMIT 1`,
                [item.chatId]
            );
            const chatActual = chatActualRes.rows[0] || null;
            const atendidoHastaMs = chatActual?.atendido_hasta_at ? new Date(chatActual.atendido_hasta_at).getTime() : 0;
            const marcadoPendManual = Boolean(chatActual?.marcado_pendiente_manual);

            const ordenados = [...mensajesReales].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
            const ultimoReal = ordenados.length > 0 ? ordenados[ordenados.length - 1] : null;
            const ultimoEntrante = [...ordenados].reverse().find(m => !m.fromMe) || null;

            const ultimoEsSalienteYaRespondido = Boolean(
                ultimoReal
                    ? ultimoReal.fromMe === true
                    : (chatActual && chatActual.ultimo_mensaje_from_me === true)
            ) && item.unreadCount !== -1 && !marcadoPendManual;

            const refTsMs = ultimoEntrante?.timestamp
                ? (ultimoEntrante.timestamp * 1000)
                : (item.timestampChat
                    ? (item.timestampChat * 1000)
                    : (chatActual?.ultimo_mensaje_at ? new Date(chatActual.ultimo_mensaje_at).getTime() : 0));

            const suprimidoPorAtendido = Boolean(
                item.unreadCount !== -1
                && atendidoHastaMs > 0
                && !marcadoPendManual
                && (refTsMs === 0 || refTsMs <= (atendidoHastaMs + 1000))
            );

            if (!ultimoEsSalienteYaRespondido && !suprimidoPorAtendido) {
                chatIdsNoLeidos.push(item.chatId);
            }

            const unreadEfectivoSync = (ultimoEsSalienteYaRespondido || suprimidoPorAtendido)
                ? 0
                : item.unreadCount;

            if (ordenados.length > 0) {
                for (let i = 0; i < ordenados.length; i++) {
                    const m = ordenados[i];
                    const esUltimo = (i === ordenados.length - 1);
                    await registrarMensajeWhatsapp({
                        msgId: m.msgId,
                        chatId: item.chatId,
                        telefono: item.chatId,
                        rawLidChatId: item.rawLidChatId || null,
                        fromMe: Boolean(m.fromMe),
                        cuerpo: m.cuerpo || '',
                        tipoMensaje: m.tipoMensaje || 'chat',
                        mediaFilename: m.mediaFilename || null,
                        mediaMimetype: m.mediaMimetype || null,
                        ack: typeof m.ack === 'number' ? m.ack : 2,
                        pushnameWa: item.pushnameWa,
                        origenEnvio: 'sincronizacion',
                        timestampMs: m.timestamp ? m.timestamp * 1000 : Date.now(),
                        unreadCountWa: esUltimo ? unreadEfectivoSync : undefined
                    });
                }
            } else if (!ultimoEsSalienteYaRespondido && !suprimidoPorAtendido) {
                const cant = item.unreadCount === -1 ? -1 : (item.unreadCount > 0 ? item.unreadCount : 1);
                const upd = await pool.query(`
                    UPDATE public.crm_whatsapp_chats
                    SET esperando_respuesta = CASE WHEN categoria_contacto = 'IGNORADO_BOT' THEN false ELSE true END,
                        no_leidos = CASE WHEN categoria_contacto = 'IGNORADO_BOT' THEN 0 ELSE $2 END,
                        marcado_pendiente_manual = CASE
                            WHEN $2 = -1 AND categoria_contacto IN ('CLIENTE_BUNKER', 'PROSPECTO', 'PROSPECTO_NODO') AND modo_privacidad = 'ACTIVO'
                            THEN true
                            ELSE marcado_pendiente_manual
                        END,
                        atendido_hasta_at = CASE
                            WHEN $2 = -1 AND categoria_contacto IN ('CLIENTE_BUNKER', 'PROSPECTO', 'PROSPECTO_NODO') AND modo_privacidad = 'ACTIVO'
                            THEN NULL
                            ELSE atendido_hasta_at
                        END,
                        postergado_motivo = CASE
                            WHEN $2 = -1 AND categoria_contacto IN ('CLIENTE_BUNKER', 'PROSPECTO', 'PROSPECTO_NODO') AND modo_privacidad = 'ACTIVO'
                            THEN COALESCE(postergado_motivo, 'MARCADO_NO_LEIDO_WA')
                            ELSE postergado_motivo
                        END,
                        postergado_at = CASE
                            WHEN $2 = -1 AND categoria_contacto IN ('CLIENTE_BUNKER', 'PROSPECTO', 'PROSPECTO_NODO') AND modo_privacidad = 'ACTIVO'
                            THEN COALESCE(postergado_at, NOW())
                            ELSE postergado_at
                        END,
                        updated_at = NOW()
                    WHERE chat_id = $1
                `, [item.chatId, cant]);

                if (upd.rowCount === 0) {
                    await registrarMensajeWhatsapp({
                        msgId: `wa-unread-${item.chatId}`,
                        chatId: item.chatId,
                        telefono: item.chatId,
                        rawLidChatId: item.rawLidChatId || null,
                        fromMe: false,
                        cuerpo: item.ultimoTexto || '📌 Marcado como no leído en WhatsApp',
                        tipoMensaje: 'chat',
                        ack: 2,
                        pushnameWa: item.pushnameWa,
                        origenEnvio: 'sincronizacion',
                        timestampMs: item.timestampChat ? item.timestampChat * 1000 : Date.now(),
                        unreadCountWa: item.unreadCount
                    });
                }
            }
        }

        // Apagar todos los que en WhatsApp ya fueron vistos (unreadCount === 0),
        // salvo marcados manualmente o primeros contactos / consultas abiertas sin gestión nuestra
        const SQL_EXENTO_CIERRE_POR_LEIDO = `
            (
                categoria_contacto IN ('NUEVO_SIN_CLASIFICAR', 'PROSPECTO', 'PROSPECTO_NODO')
                AND modo_privacidad = 'ACTIVO'
                AND (silenciado_hasta IS NULL OR silenciado_hasta <= NOW())
                AND COALESCE(ultimo_mensaje_from_me, false) = false
                AND (atendido_hasta_at IS NULL OR ultimo_mensaje_at > (atendido_hasta_at + INTERVAL '1 second'))
                AND (
                    (
                        ultimo_mensaje_at >= NOW() - INTERVAL '14 days'
                        AND NOT EXISTS (
                            SELECT 1 FROM public.crm_whatsapp_mensajes m
                            WHERE m.chat_id = public.crm_whatsapp_chats.chat_id
                              AND m.from_me = true
                        )
                    )
                    OR (
                        ultimo_mensaje_at >= NOW() - INTERVAL '72 hours'
                        AND COALESCE(ultimo_mensaje_texto, '') ~ '\\?'
                    )
                )
            )
        `;
        if (chatIdsNoLeidos.length > 0) {
            await pool.query(`
                UPDATE public.crm_whatsapp_chats
                SET esperando_respuesta = CASE WHEN ${SQL_EXENTO_CIERRE_POR_LEIDO} THEN true ELSE false END,
                    no_leidos = 0,
                    updated_at = NOW()
                WHERE (esperando_respuesta = true OR no_leidos <> 0)
                  AND COALESCE(marcado_pendiente_manual, false) = false
                  AND NOT (chat_id = ANY($1::text[]))
            `, [chatIdsNoLeidos]);
        } else {
            await pool.query(`
                UPDATE public.crm_whatsapp_chats
                SET esperando_respuesta = CASE WHEN ${SQL_EXENTO_CIERRE_POR_LEIDO} THEN true ELSE false END,
                    no_leidos = 0,
                    updated_at = NOW()
                WHERE (esperando_respuesta = true OR no_leidos <> 0)
                  AND COALESCE(marcado_pendiente_manual, false) = false
            `);
        }

        await resguardarPrimerosContactosSinGestionIdempotente().catch(errResg => {
            console.warn('⚠️ [CRM-WHATSAPP-DB] Aviso resguardando primeros contactos tras sync:', errResg.message);
        });

        return { success: true, totalNoLeidosWa: chatIdsNoLeidos.length };
    } catch (err) {
        console.error('❌ [CRM-WHATSAPP-DB] Error en sincronizarEstadoNoLeidosDesdeWa:', err.message);
        return { success: false, error: err.message };
    }
}

/**
 * Resguarda de forma determinista e idempotente los primeros contactos comerciales
 * y consultas explícitas abiertas (ej. #85048 2213034408 leído en el celular pero
 * aún SIN ninguna respuesta saliente de Martín).
 *  - Condición A (primer contacto virgen <= 14 días): cero mensajes salientes (from_me = true).
 *  - Condición B (consulta abierta reciente <= 72 h): último mensaje entrante contiene '?'.
 */
async function resguardarPrimerosContactosSinGestionIdempotente() {
    const upd = await pool.query(`
        UPDATE public.crm_whatsapp_chats c
        SET esperando_respuesta = true,
            updated_at = NOW()
        WHERE c.categoria_contacto IN ('NUEVO_SIN_CLASIFICAR', 'PROSPECTO', 'PROSPECTO_NODO')
          AND c.modo_privacidad = 'ACTIVO'
          AND (c.silenciado_hasta IS NULL OR c.silenciado_hasta <= NOW())
          AND COALESCE(c.ultimo_mensaje_from_me, false) = false
          AND c.esperando_respuesta = false
          AND (c.atendido_hasta_at IS NULL OR c.ultimo_mensaje_at > (c.atendido_hasta_at + INTERVAL '1 second'))
          AND (
              (
                  c.ultimo_mensaje_at >= NOW() - INTERVAL '14 days'
                  AND NOT EXISTS (
                      SELECT 1 FROM public.crm_whatsapp_mensajes m
                      WHERE m.chat_id = c.chat_id
                        AND m.from_me = true
                  )
              )
              OR (
                  c.ultimo_mensaje_at >= NOW() - INTERVAL '72 hours'
                  AND COALESCE(c.ultimo_mensaje_texto, '') ~ '\\?'
              )
          )
        RETURNING c.id, c.chat_id, c.categoria_contacto
    `);
    if (upd.rowCount > 0) {
        console.log(`📌 [CRM-WHATSAPP-DB] Resguardados ${upd.rowCount} primer(os) contacto(s)/consulta(s) sin gestión en esperando_respuesta=true.`);
    }
    return { resguardados: upd.rowCount, chats: upd.rows };
}

/**
 * Taxonomía cerrada de Roles Operativos por contacto / línea WhatsApp (Fase 3.5)
 */
const ROLES_OPERATIVOS_VALIDOS = new Set([
    'DUENO_TITULAR',
    'COMPRAS_PEDIDOS',
    'PAGOS_ADMIN',
    'RECEPCION_LOCAL',
    'COMPARTIDO'
]);

function normalizarTextoRol(str) {
    return String(str || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Infiere de forma 100% determinista ($0 IA) el rol operativo inicial de un contacto
 * a partir de su cargo, nombre vs. razón social y flags en bunker_clientes.whatsapp_facturas.
 * Devuelve null cuando el cargo es ambiguo ("Contacto Lomas", "Teléfono Ficha" o vacío).
 */
function inferirRolOperativoDeterminista({ rolExplicito = null, cargo = '', nombre = '', clienteNombre = '', flagsBunker = null } = {}) {
    const expNorm = String(rolExplicito || '').trim().toUpperCase();
    if (ROLES_OPERATIVOS_VALIDOS.has(expNorm)) return expNorm;

    const cargoNorm = normalizarTextoRol(cargo);
    const nomNorm = normalizarTextoRol(nombre);
    const cliNorm = normalizarTextoRol(clienteNombre);

    if (cargoNorm) {
        if (/(duen[oa]|titular|soci[oa]|propietari|director|gerente)/.test(cargoNorm)) {
            return 'DUENO_TITULAR';
        }
        if (/(pago|pagos|admin|administracion|contad|tesorer|cobranz|factur)/.test(cargoNorm)) {
            return 'PAGOS_ADMIN';
        }
        if (/(compra|compras|pedido|pedidos|encargad)/.test(cargoNorm)) {
            return 'COMPRAS_PEDIDOS';
        }
        if (/(recepci|emplead|deposito|mostrador|vendedor|caja|logistica|sucursal)/.test(cargoNorm)) {
            return 'RECEPCION_LOCAL';
        }
        if (/(empresa|negocio|institucional|compartid|general|oficina|central|local)/.test(cargoNorm)) {
            return 'COMPARTIDO';
        }
    }

    if (nomNorm && cliNorm && nomNorm.length >= 3 && (nomNorm === cliNorm || /^(empresa|negocio|local|mostrador|administracion|compras)$/.test(nomNorm))) {
        if (nomNorm === 'administracion') return 'PAGOS_ADMIN';
        if (nomNorm === 'compras') return 'COMPRAS_PEDIDOS';
        return 'COMPARTIDO';
    }

    if (flagsBunker && flagsBunker.default_resumen === true && flagsBunker.default_presupuesto === false && flagsBunker.default_difusion === false) {
        return 'PAGOS_ADMIN';
    }

    return null;
}

/**
 * Clasifica de forma idempotente el rol_operativo inicial en todos los chats comerciales sin rol fijado manualmente.
 */
async function clasificarRolesOperativosExistentesIdempotente() {
    const { rows } = await pool.query(`
        SELECT id, bunker_cliente_id, telefono_normalizado, contacto_nombre, contacto_cargo, cliente_nombre, rol_operativo, rol_manual
        FROM public.crm_whatsapp_chats
        WHERE rol_operativo IS NULL
          AND COALESCE(rol_manual, false) = false
          AND categoria_contacto IN ('CLIENTE_BUNKER', 'PROSPECTO')
    `);
    if (rows.length === 0) return { revisados: 0, actualizados: 0 };

    // Indexar contactos estructurados de bunker_clientes.whatsapp_facturas por bunker_cliente_id
    const dir = await obtenerDirectorioClientes(false).catch(() => []);
    const mapaDir = new Map(dir.map(d => [Number(d.bunker_cliente_id), d]));

    let actualizados = 0;
    for (const ch of rows) {
        const cliDir = ch.bunker_cliente_id ? mapaDir.get(Number(ch.bunker_cliente_id)) : null;
        const infoTel = analizarTelefono(ch.telefono_normalizado);
        const matchCt = cliDir?.contactos?.find(ct =>
            (ct.cola10 && infoTel.cola10 && ct.cola10 === infoTel.cola10) ||
            (ct.cola8 && infoTel.cola8 && ct.cola8 === infoTel.cola8)
        ) || null;

        const rolInf = inferirRolOperativoDeterminista({
            rolExplicito: matchCt?.rol_operativo || null,
            cargo: ch.contacto_cargo || matchCt?.cargo || '',
            nombre: ch.contacto_nombre || matchCt?.nombre || '',
            clienteNombre: ch.cliente_nombre || cliDir?.cliente_nombre || '',
            flagsBunker: matchCt?.flagsBunker || null
        });

        if (rolInf) {
            await pool.query(
                `UPDATE public.crm_whatsapp_chats SET rol_operativo = $2 WHERE id = $1 AND rol_operativo IS NULL AND COALESCE(rol_manual, false) = false`,
                [ch.id, rolInf]
            );
            actualizados++;
        }
    }
    if (actualizados > 0) {
        console.log(`🏷️ [CRM-WHATSAPP-DB] Roles operativos iniciales inferidos: ${actualizados}/${rows.length} chats.`);
    }
    return { revisados: rows.length, actualizados };
}

/**
 * Sincroniza rol_operativo de vuelta hacia el objeto de contacto coincidente (últimos 10 dígitos)
 * dentro de public.bunker_clientes.whatsapp_facturas SIN pisar cargo ni flags existentes.
 */
async function sincronizarRolOperativoEnBunkerWhatsapp(bunkerClienteId, telefonoNormalizado, nuevoRolOperativo) {
    const cliId = parseInt(bunkerClienteId, 10);
    if (!cliId || !telefonoNormalizado) return { sincronizado: false };

    const rolValido = nuevoRolOperativo && ROLES_OPERATIVOS_VALIDOS.has(String(nuevoRolOperativo).toUpperCase())
        ? String(nuevoRolOperativo).toUpperCase()
        : null;

    try {
        const res = await pool.query(
            `SELECT id, whatsapp_facturas FROM public.bunker_clientes WHERE id = $1 LIMIT 1`,
            [cliId]
        );
        if (res.rows.length === 0 || !res.rows[0].whatsapp_facturas) {
            return { sincronizado: false };
        }
        const raw = res.rows[0].whatsapp_facturas;
        let parsed;
        try {
            parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        } catch (_) {
            return { sincronizado: false };
        }
        if (!Array.isArray(parsed) || parsed.length === 0) {
            return { sincronizado: false };
        }

        const targetInfo = analizarTelefono(telefonoNormalizado);
        let modificado = false;
        const actualizado = parsed.map(ct => {
            if (!ct || !ct.numero) return ct;
            const ctInfo = analizarTelefono(ct.numero);
            const coincide = (targetInfo.cola10 && ctInfo.cola10 && targetInfo.cola10 === ctInfo.cola10)
                || (targetInfo.cola8 && ctInfo.cola8 && targetInfo.cola8 === ctInfo.cola8);
            if (!coincide) return ct;
            modificado = true;
            const copia = { ...ct };
            if (rolValido) {
                copia.rol_operativo = rolValido;
            } else {
                delete copia.rol_operativo;
            }
            return copia;
        });

        if (!modificado) return { sincronizado: false };

        await pool.query(
            `UPDATE public.bunker_clientes SET whatsapp_facturas = $2 WHERE id = $1`,
            [cliId, JSON.stringify(actualizado)]
        );
        cacheClientesBunker = null;
        cacheClientesTs = 0;
        return { sincronizado: true, rol_operativo: rolValido };
    } catch (err) {
        console.warn('⚠️ [CRM-WHATSAPP-DB] Error sincronizando rol_operativo en bunker_clientes:', err.message);
        return { sincronizado: false, error: err.message };
    }
}

/**
 * Backfill idempotente de hilos existentes que ya hablan de Captación de Nodos
 * (o coordinación explícita de reuniones) para poblar la solapa 🌐 Nodos sin pisar
 * configuraciones manuales ni chats marcados como MAYORISTA.
 */
async function clasificarFrenteNodosExistentesIdempotente() {
    const resChats = await pool.query(`
        SELECT id, chat_id, bunker_cliente_id, cliente_nombre, contacto_nombre, pushname_wa,
               categoria_contacto, categoria_manual, modo_privacidad, frente_activo, nodo_captacion_json
        FROM public.crm_whatsapp_chats
        WHERE categoria_contacto <> 'IGNORADO_BOT'
          AND COALESCE(frente_activo, 'AUTO') = 'AUTO'
          AND COALESCE((nodo_captacion_json->>'activo')::boolean, false) = false
          AND ultimo_mensaje_at IS NOT NULL
        ORDER BY ultimo_mensaje_at DESC NULLS LAST
        LIMIT 250
    `);

    let actualizados = 0;
    for (const ch of resChats.rows) {
        const mRes = await pool.query(`
            SELECT id, from_me, cuerpo, tipo_mensaje, media_filename, fecha_mensaje
            FROM public.crm_whatsapp_mensajes
            WHERE chat_id = $1
            ORDER BY fecha_mensaje DESC, id DESC
            LIMIT 14
        `, [ch.chat_id]);
        if (mRes.rows.length === 0) continue;

        const msgs = mRes.rows.reverse();
        const det = nodosCaptacionCrm.detectarContextoHiloNodosWa({
            mensajesRecientes: msgs,
            categoriaContacto: ch.categoria_contacto,
            frenteActivo: ch.frente_activo,
            nodoCaptacionJson: ch.nodo_captacion_json,
            clienteNombre: ch.cliente_nombre || '',
            contactoNombre: ch.contacto_nombre || ch.pushname_wa || '',
            bunkerClienteId: ch.bunker_cliente_id
        });
        if (!det.detectadoAutoPorHilo) continue;

        const nuevoJson = {
            ...(ch.nodo_captacion_json && typeof ch.nodo_captacion_json === 'object' ? ch.nodo_captacion_json : {}),
            activo: true,
            etapa: det.etapaInferida || 'INVITACION_INICIAL',
            perfil_sugerido: det.perfilInferido || '',
            origen: 'auto_hilo',
            motivo_deteccion: det.motivoDeteccion || '',
            actualizado_en: new Date().toISOString()
        };

        const promoverExterno = !ch.bunker_cliente_id
            && !ch.categoria_manual
            && ['PERSONAL', 'SIN_CLASIFICAR', 'PROSPECTO'].includes(String(ch.categoria_contacto || '').toUpperCase());

        if (promoverExterno) {
            await pool.query(`
                UPDATE public.crm_whatsapp_chats
                SET nodo_captacion_json = $2::jsonb,
                    categoria_contacto = 'PROSPECTO_NODO',
                    modo_privacidad = 'ACTIVO',
                    updated_at = NOW()
                WHERE id = $1
            `, [ch.id, JSON.stringify(nuevoJson)]);
        } else {
            await pool.query(`
                UPDATE public.crm_whatsapp_chats
                SET nodo_captacion_json = $2::jsonb,
                    updated_at = NOW()
                WHERE id = $1
            `, [ch.id, JSON.stringify(nuevoJson)]);
        }
        actualizados++;
    }

    if (actualizados > 0) {
        console.log(`🌐 [CRM-WHATSAPP-DB] Hilos de Captación de Nodos detectados automáticamente: ${actualizados}/${resChats.rows.length}.`);
    }
    return { revisados: resChats.rows.length, actualizados };
}

module.exports = {
    TIPOS_MENSAJE_PROTOCOLO_IGNORADOS,
    CATEGORIAS_CONTACTO_VALIDAS,
    CATEGORIAS_COMERCIALES_POSTERGABLES,
    CATEGORIAS_ATENCION_ACTIVA_WA,
    GESTOS_REACCION_NATIVA_LAMDA,
    ROLES_OPERATIVOS_VALIDOS,
    esChatComercialActivoParaPostergar,
    esHiloGenuinamentePersonalOSocial,
    esTipoMensajeProtocoloIgnorado,
    esTextoSoloTelefono,
    elegirMejorNombreContactoWa,
    esMensajeConsultaWebLamda,
    esMensajeOfertaDeProveedorEntrante,
    esConsultaComercialEntranteTexto,
    esMensajePromesaRetomarLuego,
    esCierreCortesiaBreve,
    esContactoProspectoPorTexto,
    invalidarCacheCategoriasCrm,
    analizarTelefono,
    asegurarTablasCrmWhatsapp,
    obtenerDirectorioClientes,
    resolverClienteBunkerPorTelefono,
    determinarCategoriaContactoAutomatica,
    inferirRolOperativoDeterminista,
    clasificarRolesOperativosExistentesIdempotente,
    clasificarFrenteNodosExistentesIdempotente,
    sincronizarRolOperativoEnBunkerWhatsapp,
    registrarMensajeWhatsapp,
    verificarAudioYaTranscrito,
    actualizarTranscripcionAudioMensaje,
    actualizarAckMensaje,
    registrarReaccionMensajeWhatsapp,
    deduplicarAdjuntosSalientesDuplicados,
    limpiarMensajesProtocoloHistoricos,
    propagarCategoriaPersonalEnCliente,
    rescatarOportunidadesComercialesSepultadasIdempotente,
    clasificarChatsExistentesIdempotente,
    rematchearChatsConBunker,
    sembrarDirectorioClientesEnChats,
    sincronizarEstadoNoLeidosDesdeWa,
    resguardarPrimerosContactosSinGestionIdempotente
};
