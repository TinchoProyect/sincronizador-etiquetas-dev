'use strict';

/**
 * Verificación determinista ($0 IA) de catálogo y listas reales de LAMDA para prospectos.
 *
 * Permite que el Asistente Híbrido (tanto en Consola WhatsApp como en Bandeja de Consultas Web / Email)
 * sepa con certeza matemática si un producto pedido por un prospecto existe o no en el catálogo activo
 * de la lista sugerida para su rubro (ej. Lista #7 Gastronomicos, Lista #5 Dietetica),
 * y entregue los rubros reales disponibles para armar un pivote comercial honesto y sin alucinaciones.
 *
 * REGLA ESTRICTA: jamás exponer precios ni costos al prospecto desde este módulo.
 */

const STOPWORDS_PRODUCTO = new Set([
    'de', 'del', 'la', 'el', 'los', 'las', 'un', 'una', 'unos', 'unas', 'y', 'o', 'u', 'e',
    'en', 'con', 'sin', 'para', 'por', 'al', 'a', 'mi', 'tu', 'su', 'sus', 'algo', 'tipo',
    'sabor', 'marca', 'calidad', 'cantidad', 'granel', 'mayor', 'mayorista', 'minorista',
    'comercio', 'local', 'negocio', 'tienda', 'restaurante', 'resto', 'bar', 'cafe',
    'cafeteria', 'panaderia', 'pasteleria', 'heladeria', 'dietetica', 'kiosco', 'almacen',
    'gracias', 'hola', 'buen', 'buenas', 'buenos', 'dia', 'tarde', 'noche', 'porfa', 'favor',
    'quiero', 'busco', 'necesito', 'tienen', 'tenes', 'trabajan', 'venden', 'traen', 'stock',
    'precio', 'precios', 'lista', 'listas', 'catalogo', 'info', 'informacion', 'consulta',
    'consultar', 'consulto', 'cotizacion', 'presupuesto', 'comprar', 'compra', 'envio', 'envios',
    'zona', 'plata', 'hornos', 'todos', 'todas', 'todo', 'muy', 'mas', 'bien', 'este', 'esta',
    'estos', 'estas', 'ese', 'esa', 'esos', 'esas', 'que', 'como', 'donde', 'cuando', 'sobre',
    'me', 'te', 'nos', 'se', 'les', 'si', 'no', 'ya', 'aca', 'ahi', 'ahora', 'hoy', 'tambien',
    'armar', 'vender', 'abrir', 'hacer', 'usar', 'poner', 'tener', 'poder', 'pedir', 'pedido',
    'pedidos', 'producto', 'productos', 'articulo', 'articulos', 'mercaderia', 'bulto', 'bultos',
    'caja', 'cajas', 'bolsa', 'bolsas', 'kilo', 'kilos', 'kg', 'kgs', 'gramo', 'gramos', 'gr',
    'gramaje', 'presentacion', 'presentaciones', 'fraccionado', 'fraccionados', 'cerrado',
    'cerrados', 'ustedes', 'son', 'soy', 'somos', 'hay', 'seria', 'necesitaria', 'queria',
    'gustaria', 'podrian', 'pueden', 'podes', 'pasame', 'mandame', 'pasan', 'pasas', 'mandas',
    'ver', 'conocer', 'saber', 'preguntar', 'pregunto'
]);

const EXCEPCIONES_SINGULAR = {
    nueces: 'nuez',
    manies: 'mani',
    manis: 'mani',
    mani: 'mani',
    mixes: 'mix',
    mix: 'mix',
    chips: 'chip',
    chip: 'chip',
    dattiles: 'datil',
    datiles: 'datil',
    pistaches: 'pistacho',
    pistachos: 'pistacho',
    anacardos: 'anacardo',
    arandanos: 'arandano',
    duraznos: 'durazno',
    ciruelas: 'ciruela',
    cereales: 'cereal',
    legumbres: 'legumbre',
    harinas: 'harina',
    semillas: 'semilla',
    almendras: 'almendra',
    avellanas: 'avellana',
    castanas: 'castana',
    pasas: 'pasa',
    frutos: 'fruto',
    frutas: 'fruta',
    secos: 'seco',
    secas: 'seca',
    disecadas: 'disecada',
    disecados: 'disecado',
    deshidratados: 'deshidratado',
    deshidratadas: 'deshidratada',
    barritas: 'barrita',
    granolas: 'granola',
    copos: 'copo',
    avenas: 'avena',
    batatas: 'batata',
    papas: 'papa',
    bananas: 'banana',
    manzanas: 'manzana',
    lentejas: 'lenteja',
    garbanzos: 'garbanzo',
    porotos: 'poroto',
    chias: 'chia',
    linos: 'lino',
    sesamos: 'sesamo',
    girasoles: 'girasol',
    quinoas: 'quinoa',
    tostados: 'tostado',
    tostadas: 'tostada',
    peladas: 'pelada',
    pelados: 'pelado',
    salados: 'salado',
    saladas: 'salada',
    dulces: 'dulce',
    snack: 'snack',
    snacks: 'snack',
    especias: 'especia',
    condimentos: 'condimento',
    integrales: 'integral',
    naturales: 'natural',
    organicos: 'organico',
    organicas: 'organica',
    sin: 'sin'
};

function quitarAcentos(raw) {
    return String(raw || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
}

function normalizarTokenProductoCatalogo(token) {
    const limpio = quitarAcentos(token).replace(/[^a-z0-9]/g, '').trim();
    if (!limpio) return '';
    if (EXCEPCIONES_SINGULAR[limpio]) return EXCEPCIONES_SINGULAR[limpio];
    if (limpio.length >= 5 && limpio.endsWith('ces')) {
        return `${limpio.slice(0, -3)}z`;
    }
    if (limpio.length >= 5 && limpio.endsWith('es') && /(?:r|l|n|d|j|z|x)es$/.test(limpio)) {
        return limpio.slice(0, -2);
    }
    if (limpio.length >= 4 && limpio.endsWith('s') && !limpio.endsWith('ss')) {
        return limpio.slice(0, -1);
    }
    return limpio;
}

function capitalizarRubroVisible(raw) {
    const s = String(raw || '').trim().replace(/\s+/g, ' ');
    if (!s) return '';
    const lower = s.toLowerCase();
    return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function limpiarFraseProductoCandidata(raw) {
    let s = String(raw || '')
        .replace(/^[¿¡"'«»“”\s.,:;-]+|[?!"'«»“”\s.,:;-]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!s) return '';

    // Cortar calificadores comerciales / geográficos / destino del negocio
    s = s.split(/\b(?:en\s+cantidad|a\s+granel|por\s+mayor|mayorista|minorista|para\s+(?:el|la|los|las|mi|tu|un|una|armar|vender|reventa|consumo|restaurante|resto|bar|kiosco|diet[eé]tica|local|negocio|comercio|panader[ií]a|pasteler[ií]a|helader[ií]a|cocina|hotel|catering)|en\s+(?:la\s+plata|los\s+hornos|berisso|ensenada|city\s+bell|gonnet|tolosa|caba|capital|buenos\s+aires|zona)|por\s+(?:bulto|caja|bolsa|kilo|kg)|de\s+(?:buena\s+calidad|primera)|y\s+(?:si\s+|me\s+|queria|necesito|tambien|como|donde|cual|cuanto))\b/i)[0];
    s = s.replace(/[\r\n,;:.!?()[\]{}]+.*$/, '').trim();

    // Quitar prefijos genéricos sobrantes
    s = s.replace(/^(?:comprar|conseguir|pedir|cotizar|unos?|unas?|algo\s+de|un\s+poco\s+de|stock\s+de|precio(?:s)?\s+de|lista\s+de(?:\s+precios\s+de)?|cotizaci[oó]n\s+de|info(?:rmaci[oó]n)?\s+(?:de|sobre))\s+/i, '').trim();
    // Si dice solo "max de frutos secos" (typo muy común de "mix de frutos secos")
    s = s.replace(/^max(\s+de\s+frut)/i, 'mix$1');

    if (!s || s.length < 3) return '';
    // Descartar frases puramente genéricas (no representan un producto específico)
    const norm = quitarAcentos(s).replace(/\s+/g, ' ').trim();
    const frasesGenericas = new Set([
        'lista de precios', 'lista de precio', 'lista mayorista', 'lista', 'listas',
        'precios', 'precio', 'info', 'informacion', 'catalogo', 'productos', 'producto',
        'mercaderia', 'mayorista', 'mayoristas', 'compra', 'compras', 'pedido', 'pedidos',
        'envio', 'envios', 'alta', 'cuenta', 'acceso', 'portal', 'dietetica', 'local',
        'restaurante', 'kiosco', 'almacen', 'comercio', 'negocio', 'frutos', 'todo', 'algo',
        'cotizacion', 'presupuesto', 'una mano', 'ayuda', 'consultar', 'consulta',
        'precios mayoristas', 'lista actualizada', 'una lista', 'comprar'
    ]);
    if (frasesGenericas.has(norm)) return '';

    const tokensSig = norm
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 3 && !STOPWORDS_PRODUCTO.has(t));
    if (tokensSig.length === 0) return '';
    if (tokensSig.length > 5) return '';

    return s.slice(0, 64).trim();
}

function esPreguntaGenericaRubroMayorista(textoOriginal, fraseNorm) {
    const t = quitarAcentos(textoOriginal || '');
    if (fraseNorm === 'frutos secos' && /\b(?:mayoristas?|distribuidores?|proveedores?)\s+de\s+frutos\s+secos\b/.test(t)) {
        return true;
    }
    return false;
}

/**
 * Extrae hasta 3 frases de productos concretos que el prospecto está buscando.
 * 100% determinista ($0 IA).
 */
function extraerProductosBuscadosDeTexto(texto) {
    const crudo = String(texto || '')
        // Limpiar encabezados de sistema agregados por la web
        .replace(/✅\s*\[[^\]]+\]/g, ' ')
        .replace(/\[Consulta\s+web[^\]]+\]/gi, ' ')
        .replace(/Consulta\s+por\s+abastecimiento\s+mayorista\s*\(B2B\)\.?/gi, ' ')
        .replace(/Mensaje\s*:\s*/gi, ' ')
        .replace(/\r/g, '\n');

    const encontrados = [];
    const vistosNorm = new Set();

    const agregarCandidato = (rawCand) => {
        if (encontrados.length >= 3) return;
        const limpio = limpiarFraseProductoCandidata(rawCand);
        if (!limpio) return;
        const norm = quitarAcentos(limpio)
            .split(/[^a-z0-9]+/)
            .filter(Boolean)
            .map(normalizarTokenProductoCatalogo)
            .join(' ')
            .trim();
        if (!norm || vistosNorm.has(norm)) return;
        if (esPreguntaGenericaRubroMayorista(crudo, quitarAcentos(limpio))) return;
        // Evitar frases sin contenido de producto (solo números o códigos)
        if (!/[a-z]{3,}/.test(norm)) return;
        vistosNorm.add(norm);
        encontrados.push(limpio);
    };

    // Patrón 1: verbos / expresiones explícitas de búsqueda o consulta por producto
    const regexIntencion = /(?:estoy\s+buscando(?:\s+comprar)?|andaba\s+buscando|ando\s+buscando|busco(?:\s+comprar)?|buscamos(?:\s+comprar)?|quiero(?:\s+comprar)?|queremos(?:\s+comprar)?|necesito(?:\s+comprar)?|necesitamos(?:\s+comprar)?|trabajan|venden|ten[eé]s|tienen|traen|consegu[ií]s|consiguen|hacen|precio(?:s)?\s+de|cotizaci[oó]n\s+de|consulto\s+por|consulta\s+por|me\s+interesa(?:n)?|tendr[aá]n|tendr[ií]as|hay\s+stock\s+de|tienen\s+stock\s+de)\s+([^\n.!?]{3,90})/gi;

    let m;
    while ((m = regexIntencion.exec(crudo)) !== null) {
        const frag = String(m[1] || '').trim();
        if (!frag) continue;
        // Si enumera con comas (ej. "almendras, nueces y castañas"), separar con cuidado
        const partes = frag.split(/\s*,\s*|\s+\/\s+/);
        for (const p of partes) {
            // También permitir "X y Y" solo si no es "X de Y"
            if (/\s+y\s+/i.test(p) && p.split(/\s+y\s+/i).every((s) => s.trim().split(/\s+/).length <= 3)) {
                for (const sub of p.split(/\s+y\s+/i)) {
                    agregarCandidato(sub);
                }
            } else {
                agregarCandidato(p);
            }
        }
    }

    // Patrón 2: si el mensaje web entero es ultra corto (ej. "Frutos secos", "Nuez mariposa")
    if (encontrados.length === 0) {
        const lineas = crudo.split('\n').map((l) => l.trim()).filter(Boolean);
        for (const l of lineas) {
            const palabras = quitarAcentos(l).split(/[^a-z0-9]+/).filter(Boolean);
            if (palabras.length >= 1 && palabras.length <= 4) {
                agregarCandidato(l);
            }
        }
    }

    return encontrados.slice(0, 3);
}

function extraerValoresTextoPropiedades(propiedadesDinamicas) {
    if (!propiedadesDinamicas || typeof propiedadesDinamicas !== 'object') return '';
    try {
        const vals = [];
        const walk = (v, depth) => {
            if (depth > 2 || v === null || v === undefined) return;
            if (typeof v === 'string' || typeof v === 'number') {
                vals.push(String(v));
            } else if (Array.isArray(v)) {
                v.forEach((x) => walk(x, depth + 1));
            } else if (typeof v === 'object') {
                Object.values(v).forEach((x) => walk(x, depth + 1));
            }
        };
        walk(propiedadesDinamicas, 0);
        return vals.join(' ');
    } catch {
        return '';
    }
}

function tokenizarParaMatching(texto) {
    const rawTokens = quitarAcentos(texto).split(/[^a-z0-9]+/).filter(Boolean);
    const set = new Set();
    for (const tk of rawTokens) {
        const norm = normalizarTokenProductoCatalogo(tk);
        if (norm) set.add(norm);
        if (tk.length >= 3) set.add(tk);
    }
    return { set, raw: quitarAcentos(texto) };
}

function tokensSignificativosDePedido(frase) {
    const partes = quitarAcentos(frase).split(/[^a-z0-9]+/).filter(Boolean);
    const tokens = [];
    const vistos = new Set();
    for (const p of partes) {
        if (p.length < 3) continue;
        if (STOPWORDS_PRODUCTO.has(p)) continue;
        const norm = normalizarTokenProductoCatalogo(p);
        if (!norm || norm.length < 3) continue;
        if (STOPWORDS_PRODUCTO.has(norm)) continue;
        if (!vistos.has(norm)) {
            vistos.add(norm);
            tokens.push(norm);
        }
    }
    return tokens;
}

function formatearListaNaturalEs(items) {
    const arr = (Array.isArray(items) ? items : []).map((x) => String(x || '').trim()).filter(Boolean);
    if (arr.length === 0) return '';
    if (arr.length === 1) return arr[0];
    if (arr.length === 2) return `${arr[0]} y ${arr[1]}`;
    return `${arr.slice(0, -1).join(', ')} y ${arr[arr.length - 1]}`;
}

async function consultarArticulosListaActiva(dbPool, listaId) {
    const sqlBase = `
        SELECT
            la.lista_id,
            COALESCE(NULLIF(TRIM(lp.nombre), ''), 'Lista Mayorista') AS lista_nombre,
            a.articulo_id,
            COALESCE(NULLIF(TRIM(a.descripcion_generada), ''), NULLIF(TRIM(a.descripcion), ''), a.articulo_id) AS descripcion_visible,
            a.descripcion,
            a.rubro,
            a.sub_rubro,
            f.nombre AS familia_nombre,
            a.propiedades_dinamicas
        FROM public.bunker_lista_articulos la
        JOIN public.bunker_articulos a ON a.articulo_id = la.articulo_numero
        LEFT JOIN public.bunker_familias f ON f.id = a.familia_id
        LEFT JOIN public.bunker_listas_precios lp ON lp.id = la.lista_id
        WHERE la.lista_id = ANY($1::int[])
          AND COALESCE(la.disponible, TRUE) = TRUE
          AND COALESCE(la.en_suspenso, FALSE) = FALSE
        ORDER BY a.articulo_id ASC
    `;
    const idInt = parseInt(listaId, 10) || 5;
    let res = await dbPool.query(sqlBase, [[idInt]]);
    let usadaListaId = idInt;
    if (res.rowCount === 0 && ![5, 7].includes(idInt)) {
        res = await dbPool.query(sqlBase, [[5, 7]]);
        usadaListaId = 5;
    } else if (res.rowCount === 0) {
        res = await dbPool.query(sqlBase, [[5, 7]]);
    }
    return { rows: res.rows || [], usadaListaId };
}

/**
 * Cruza de forma 100% determinista los productos mencionados por un prospecto contra
 * los artículos activos de la lista sugerida para su rubro (jamás devuelve precios).
 */
async function verificarCatalogoParaProspecto({
    dbPool,
    listaId = 5,
    consultaWeb = null,
    mensajesRecientes = [],
    textoExtra = ''
} = {}) {
    const listaFallbackId = parseInt(listaId, 10) || 5;
    const vacio = {
        lista_id: listaFallbackId,
        lista_nombre: listaFallbackId === 7 ? 'Gastronomicos' : 'Dietetica',
        total_articulos_activos: 0,
        rubros_principales: [],
        resumen_rubros_disponibles: '',
        productos_consultados: [],
        productos_encontrados: [],
        productos_faltantes: [],
        estado_catalogo: 'CONSULTA_GENERAL_CATALOGO',
        resumen_prompt: '',
        badge_ui: ''
    };

    if (!dbPool || typeof dbPool.query !== 'function') return vacio;

    const fuentes = [];
    if (consultaWeb?.articulo_referencia) fuentes.push(String(consultaWeb.articulo_referencia));
    if (consultaWeb?.mensaje) fuentes.push(String(consultaWeb.mensaje));
    if (Array.isArray(mensajesRecientes)) {
        for (const m of mensajesRecientes.slice(-8)) {
            if (m && m.from_me !== true && m.cuerpo) {
                fuentes.push(String(m.cuerpo));
            }
        }
    }
    if (textoExtra) fuentes.push(String(textoExtra));

    const productosConsultados = [];
    const vistosPedido = new Set();
    for (const f of fuentes) {
        for (const p of extraerProductosBuscadosDeTexto(f)) {
            const k = quitarAcentos(p).replace(/\s+/g, ' ').trim();
            if (!vistosPedido.has(k) && productosConsultados.length < 3) {
                vistosPedido.add(k);
                productosConsultados.push(p);
            }
        }
    }

    let rows = [];
    let usadaListaId = listaFallbackId;
    try {
        const res = await consultarArticulosListaActiva(dbPool, listaFallbackId);
        rows = res.rows;
        usadaListaId = res.usadaListaId;
    } catch (err) {
        console.warn('[CATALOGO-PROSPECTO] No se pudo consultar bunker_lista_articulos:', err.message);
        return vacio;
    }

    if (rows.length === 0) return vacio;

    const listaNombre = String(rows[0].lista_nombre || (usadaListaId === 7 ? 'Gastronomicos' : 'Dietetica')).trim();

    // Deduplicar rubros case-insensitive y pre-tokenizar artículos una sola vez
    const rubrosMap = new Map();
    const artsSetUnico = new Set();
    const indiceArticulos = [];

    for (const r of rows) {
        const keyArt = String(r.articulo_id || '').trim();
        if (!keyArt || artsSetUnico.has(keyArt)) continue;
        artsSetUnico.add(keyArt);

        const rubroRaw = String(r.rubro || '').trim() || String(r.familia_nombre || '').trim();
        if (rubroRaw) {
            const rubroKey = quitarAcentos(rubroRaw).replace(/\s+/g, ' ').trim();
            if (rubroKey && rubroKey !== 'otros' && rubroKey !== 'general') {
                const prev = rubrosMap.get(rubroKey);
                if (prev) {
                    prev.cantidad += 1;
                } else {
                    rubrosMap.set(rubroKey, {
                        key: rubroKey,
                        nombre: capitalizarRubroVisible(rubroRaw),
                        cantidad: 1
                    });
                }
            }
        }

        const bolsaTexto = [
            r.descripcion_visible,
            r.descripcion,
            r.rubro,
            r.sub_rubro,
            r.familia_nombre,
            extraerValoresTextoPropiedades(r.propiedades_dinamicas)
        ].filter(Boolean).join(' ');

        const tokInfo = tokenizarParaMatching(bolsaTexto);
        indiceArticulos.push({
            articulo_id: keyArt,
            descripcion_visible: String(r.descripcion_visible || '').trim(),
            tokens: tokInfo.set
        });
    }

    const rubrosPrincipales = Array.from(rubrosMap.values())
        .sort((a, b) => b.cantidad - a.cantidad || a.nombre.localeCompare(b.nombre, 'es'))
        .slice(0, 7)
        .map(({ nombre, cantidad }) => ({ nombre, cantidad }));

    const resumenRubrosDisponibles = formatearListaNaturalEs(
        rubrosPrincipales.map((x) => x.nombre.toLowerCase())
    );

    const productosEncontrados = [];
    const productosFaltantes = [];

    for (const pedido of productosConsultados) {
        const reqTokens = tokensSignificativosDePedido(pedido);
        if (reqTokens.length === 0) continue;

        const matches = [];
        for (const art of indiceArticulos) {
            const cumpleTodos = reqTokens.every((tk) => art.tokens.has(tk));
            if (cumpleTodos) matches.push(art);
        }

        if (matches.length > 0) {
            productosEncontrados.push({
                pedido,
                total_coincidencias: matches.length,
                ejemplos: matches.slice(0, 3).map((m) => m.descripcion_visible)
            });
        } else {
            productosFaltantes.push(pedido);
        }
    }

    let estadoCatalogo = 'CONSULTA_GENERAL_CATALOGO';
    let pivoteYaEnviado = false;
    if (productosFaltantes.length > 0 && productosEncontrados.length === 0) {
        estadoCatalogo = 'NO_EN_CATALOGO_PIVOTE';
    } else if (productosFaltantes.length > 0 && productosEncontrados.length > 0) {
        estadoCatalogo = 'MIXTO_PARCIAL';
    } else if (productosEncontrados.length > 0) {
        estadoCatalogo = 'EN_CATALOGO_CONFIRMADO';
    }

    // Detectar si Martín ya respondió aclarando el faltante / enviando el pivote comercial
    if (estadoCatalogo === 'NO_EN_CATALOGO_PIVOTE' && Array.isArray(mensajesRecientes) && mensajesRecientes.length > 0) {
        const ultMsg = mensajesRecientes[mensajesRecientes.length - 1];
        const tokensFaltantes = new Set();
        for (const pf of productosFaltantes) {
            for (const tk of tokensSignificativosDePedido(pf)) {
                tokensFaltantes.add(tk);
            }
        }
        const haySalienteAclarandoFaltante = mensajesRecientes.some((m) => {
            if (!m || m.from_me !== true || !m.cuerpo) return false;
            const tokSal = tokenizarParaMatching(m.cuerpo).set;
            const mencionaFaltante = tokensFaltantes.size > 0 && Array.from(tokensFaltantes).some((tk) => tokSal.has(tk));
            const aclaraNoTrabaja = /\b(no\s+trabajo|no\s+tenemos|no\s+tengo|no\s+manejo|no\s+vendemos|no\s+vendo)\b/i.test(String(m.cuerpo));
            return mencionaFaltante && aclaraNoTrabaja;
        });
        if (haySalienteAclarandoFaltante && ultMsg && ultMsg.from_me === true) {
            pivoteYaEnviado = true;
            estadoCatalogo = 'PIVOTE_YA_ENVIADO_SEGUIMIENTO';
        }
    }

    const lineasPrompt = [
        `Catálogo mayorista activo para este perfil (${indiceArticulos.length} artículos activos).`,
        resumenRubrosDisponibles
            ? `Rubros reales disponibles en catálogo: ${resumenRubrosDisponibles}.`
            : ''
    ];
    if (estadoCatalogo === 'PIVOTE_YA_ENVIADO_SEGUIMIENTO') {
        lineasPrompt.push(`PIVOTE YA ENVIADO: Martín ya le aclaró que no trabaja ${productosFaltantes.join(', ')} y ya le mencionó los rubros disponibles. PROHIBIDO volver a saludar, PROHIBIDO repetir que no trabaja ${productosFaltantes.join(', ')} y PROHIBIDO repetir la lista de rubros. Continuá directo al siguiente paso (ej. pasar el link de alta para ver todo el catálogo).`);
    } else if (productosFaltantes.length > 0) {
        lineasPrompt.push(`NO TRABAJAMOS / 0 coincidencias en catálogo: ${productosFaltantes.join(', ')}. PROHIBIDO decir que los tenemos o inventar stock.`);
    }
    if (productosEncontrados.length > 0) {
        const detEnc = productosEncontrados
            .map((e) => `${e.pedido} (${e.total_coincidencias} ref., ej: ${e.ejemplos.slice(0, 2).join(' / ')})`)
            .join(' · ');
        lineasPrompt.push(`SÍ TRABAJAMOS en catálogo (sin mencionar precios): ${detEnc}.`);
    }

    let badgeUi = '';
    if (estadoCatalogo === 'PIVOTE_YA_ENVIADO_SEGUIMIENTO') {
        badgeUi = `✅ Pivote enviado (sin "${productosFaltantes[0]}") · Listo para Link de Alta / seguimiento`;
    } else if (estadoCatalogo === 'NO_EN_CATALOGO_PIVOTE') {
        badgeUi = `⚠️ Sin "${productosFaltantes[0]}" en catálogo · Pivote sugerido (${indiceArticulos.length} art. activos)`;
    } else if (estadoCatalogo === 'MIXTO_PARCIAL') {
        badgeUi = `⚠️ Parcial: sí "${productosEncontrados[0].pedido}" · no "${productosFaltantes[0]}"`;
    } else if (estadoCatalogo === 'EN_CATALOGO_CONFIRMADO') {
        badgeUi = `✅ En catálogo: ${productosEncontrados.map((e) => `"${e.pedido}" (${e.total_coincidencias})`).join(', ')}`;
    } else {
        badgeUi = `📦 Catálogo activo: ${indiceArticulos.length} art. disponibles`;
    }

    return {
        lista_id: usadaListaId,
        lista_nombre: listaNombre,
        total_articulos_activos: indiceArticulos.length,
        rubros_principales: rubrosPrincipales,
        resumen_rubros_disponibles: resumenRubrosDisponibles,
        productos_consultados: productosConsultados,
        productos_encontrados: productosEncontrados,
        productos_faltantes: productosFaltantes,
        estado_catalogo: estadoCatalogo,
        pivote_ya_enviado: pivoteYaEnviado,
        resumen_prompt: lineasPrompt.filter(Boolean).join('\n'),
        badge_ui: badgeUi
    };
}

module.exports = {
    extraerProductosBuscadosDeTexto,
    normalizarTokenProductoCatalogo,
    verificarCatalogoParaProspecto
};
