/**
 * Servicio de Conocimiento, Detección Determinista y Referencias Reales para Captación de Nodos LAMDA
 * Sistema LAMDA — Consola Comercial & CRM WhatsApp
 *
 * Provee:
 *  1. Base de conocimiento real y precisa del Modelo de Nodos (propuesta llave en mano, cero inversión en stock,
 *     espíritu de equipo defensa/goleador, compra sin fricción, esquema híbrido del Panel de Gestor).
 *  2. Consulta cacheada (5 min) de tiendas reales activas en `public.nodos_maestro` usando SIEMPRE el dominio
 *     público oficial `https://tienda.lamdaser.com/tienda/<slug>` (JAMÁS `logistica.lamdaser.com`).
 *  3. Detector determinista del contexto del hilo (mensajes, nombres de adjuntos PDF y reuniones pendientes)
 *     vs. señal mayorista entrante inequívoca (pedidos, cobranza/comprobantes, logística, reclamos).
 *  4. Formateador determinista de Burbuja 2 (`LINK_DEMO_NODO`) por perfil (VECINOS / REDES / LOCALES).
 */

const pool = require('../usuarios/pool');

const DOMINIO_TIENDA_NODOS_OFICIAL = 'https://tienda.lamdaser.com';

const ETAPAS_CAPTACION_NODO = {
    INVITACION_INICIAL: { id: 'INVITACION_INICIAL', label: '👋 Invitación', corto: 'Invitación', prioridad: 3 },
    PROPUESTA_ENVIADA: { id: 'PROPUESTA_ENVIADA', label: '📄 Propuesta enviada', corto: 'Propuesta enviada', prioridad: 2 },
    REUNION_A_COORDINAR: { id: 'REUNION_A_COORDINAR', label: '📅 Reunión a coordinar', corto: 'Reunión a coordinar', prioridad: 1 },
    REUNION_AGENDADA: { id: 'REUNION_AGENDADA', label: '🤝 Reunión agendada', corto: 'Reunión agendada', prioridad: 1 },
    EN_EVALUACION: { id: 'EN_EVALUACION', label: '🧐 En evaluación', corto: 'En evaluación', prioridad: 2 },
    PAUSADO: { id: 'PAUSADO', label: '⏸️ Pausado', corto: 'Pausado', prioridad: 5 },
    ACTIVO_COMO_NODO: { id: 'ACTIVO_COMO_NODO', label: '✅ Nodo activo', corto: 'Nodo activo', prioridad: 6 }
};

const ETAPAS_CAPTACION_VALIDAS = new Set(Object.keys(ETAPAS_CAPTACION_NODO));
const FRENTES_ACTIVOS_VALIDOS = new Set(['AUTO', 'NODOS', 'MAYORISTA']);
const PERFILES_NODO_VALIDOS = new Set(['VECINOS', 'REDES', 'LOCALES']);

const REFERENCIAS_NODOS_FALLBACK = [
    {
        id: 1,
        codigo_nodo: 'NODO-001',
        slug: 'paraiso',
        nombre_marca: 'Paraíso',
        subtitulo_marca: 'Alimentos saludables',
        perfil_operativo: 'VECINOS',
        perfil_label: 'Reparto y retiro barrial',
        barrio_zona: 'La Plata',
        url_tienda: `${DOMINIO_TIENDA_NODOS_OFICIAL}/tienda/paraiso`,
        tiene_video_bienvenida: true
    },
    {
        id: 6,
        codigo_nodo: 'NODO-006',
        slug: 'agape',
        nombre_marca: 'Ágape',
        subtitulo_marca: 'Almacén natural',
        perfil_operativo: 'LOCALES',
        perfil_label: 'Retiro y envíos locales',
        barrio_zona: 'Berisso',
        url_tienda: `${DOMINIO_TIENDA_NODOS_OFICIAL}/tienda/agape`,
        tiene_video_bienvenida: false
    }
];

const PERFIL_LABELS = {
    VECINOS: 'Barrio / Vecinos',
    REDES: 'Redes / Contactos',
    LOCALES: 'Comercios / Locales'
};

let _cacheReferenciasNodos = null;
let _cacheReferenciasNodosTs = 0;
const CACHE_REFERENCIAS_TTL_MS = 5 * 60 * 1000;

function normalizarTextoNodos(texto) {
    return String(texto || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function construirUrlPublicaTiendaNodo(slug) {
    const cleanSlug = String(slug || '').trim().replace(/^\/+|\/+$/g, '');
    if (!cleanSlug) return `${DOMINIO_TIENDA_NODOS_OFICIAL}/tienda/paraiso`;
    return `${DOMINIO_TIENDA_NODOS_OFICIAL}/tienda/${encodeURIComponent(cleanSlug)}`;
}

async function obtenerReferenciasNodosActivos({ forceRefresh = false } = {}) {
    const ahora = Date.now();
    if (!forceRefresh && _cacheReferenciasNodos && (ahora - _cacheReferenciasNodosTs) < CACHE_REFERENCIAS_TTL_MS) {
        return _cacheReferenciasNodos;
    }
    try {
        const res = await pool.query(`
            SELECT id, codigo_nodo, slug, nombre_marca, subtitulo_marca,
                   perfil_operativo, barrio_zona, bunker_cliente_id, cliente_madre_bunker_id,
                   gestor_nombre, gestor_telefono, margen_gestor_default_pct,
                   (config_video_bienvenida IS NOT NULL AND COALESCE((config_video_bienvenida->>'activo')::boolean, false)) AS tiene_video_bienvenida
            FROM public.nodos_maestro
            WHERE activo = true
              AND COALESCE(modo_prueba, false) = false
              AND COALESCE(mostrar_en_web_lamda, true) = true
            ORDER BY id ASC
        `);
        const rows = Array.isArray(res.rows) && res.rows.length > 0
            ? res.rows.map(r => {
                const perfil = String(r.perfil_operativo || 'VECINOS').trim().toUpperCase();
                return {
                    id: Number(r.id),
                    codigo_nodo: r.codigo_nodo || '',
                    slug: String(r.slug || '').trim(),
                    nombre_marca: String(r.nombre_marca || '').trim(),
                    subtitulo_marca: String(r.subtitulo_marca || '').trim(),
                    perfil_operativo: PERFILES_NODO_VALIDOS.has(perfil) ? perfil : 'VECINOS',
                    perfil_label: PERFIL_LABELS[perfil] || 'Barrio / Vecinos',
                    barrio_zona: String(r.barrio_zona || '').trim(),
                    bunker_cliente_id: r.bunker_cliente_id ? Number(r.bunker_cliente_id) : null,
                    cliente_madre_bunker_id: r.cliente_madre_bunker_id ? Number(r.cliente_madre_bunker_id) : null,
                    gestor_nombre: String(r.gestor_nombre || '').trim(),
                    gestor_telefono: String(r.gestor_telefono || '').replace(/\D/g, ''),
                    margen_gestor_default_pct: Number(r.margen_gestor_default_pct || 28),
                    tiene_video_bienvenida: Boolean(r.tiene_video_bienvenida),
                    url_tienda: construirUrlPublicaTiendaNodo(r.slug)
                };
            })
            : REFERENCIAS_NODOS_FALLBACK.slice();

        _cacheReferenciasNodos = rows;
        _cacheReferenciasNodosTs = ahora;
        return rows;
    } catch (_) {
        return REFERENCIAS_NODOS_FALLBACK.slice();
    }
}

async function buscarNodoExistenteDeContacto({ bunkerClienteId = null, telefonoNormalizado = '' } = {}) {
    const bId = Number(bunkerClienteId || 0);
    const telDig = String(telefonoNormalizado || '').replace(/\D/g, '');
    const cola8 = telDig.length >= 8 ? telDig.slice(-8) : '';

    // Consulta propia incluyendo tiendas en modo_prueba = true para reconocer al gestor/dueño interno,
    // sin exponerlas jamás en obtenerReferenciasNodosActivos().
    let rows = [];
    try {
        const res = await pool.query(`
            SELECT id, codigo_nodo, slug, nombre_marca, subtitulo_marca,
                   perfil_operativo, barrio_zona, bunker_cliente_id, cliente_madre_bunker_id,
                   gestor_nombre, gestor_telefono, COALESCE(modo_prueba, false) AS modo_prueba
            FROM public.nodos_maestro
            WHERE activo = true
            ORDER BY id ASC
        `);
        rows = (res.rows || []).map(r => ({
            id: Number(r.id),
            codigo_nodo: r.codigo_nodo || '',
            slug: String(r.slug || '').trim(),
            nombre_marca: String(r.nombre_marca || '').trim(),
            subtitulo_marca: String(r.subtitulo_marca || '').trim(),
            perfil_operativo: String(r.perfil_operativo || 'VECINOS').trim().toUpperCase(),
            barrio_zona: String(r.barrio_zona || '').trim(),
            bunker_cliente_id: r.bunker_cliente_id ? Number(r.bunker_cliente_id) : null,
            cliente_madre_bunker_id: r.cliente_madre_bunker_id ? Number(r.cliente_madre_bunker_id) : null,
            gestor_nombre: String(r.gestor_nombre || '').trim(),
            gestor_telefono: String(r.gestor_telefono || '').replace(/\D/g, ''),
            modo_prueba: Boolean(r.modo_prueba),
            url_tienda: construirUrlPublicaTiendaNodo(r.slug)
        }));
    } catch (_) {
        rows = await obtenerReferenciasNodosActivos();
    }

    return rows.find(n => {
        if (bId > 0 && (Number(n.bunker_cliente_id) === bId || Number(n.cliente_madre_bunker_id) === bId)) {
            return true;
        }
        if (cola8 && n.gestor_telefono && n.gestor_telefono.slice(-8) === cola8) {
            return true;
        }
        return false;
    }) || null;
}

/**
 * Formateador determinista de Burbuja 2 para compartir una tienda ejemplo activa y pública.
 * Usa SIEMPRE https://tienda.lamdaser.com/tienda/<slug> (solo tiendas con modo_prueba = false)
 * y lenguaje natural sin jerga interna ("Nodo").
 */
function formatearBurbuja2DemoNodo({ perfil = 'VECINOS', slug = '', nodosReferencia = null } = {}) {
    const lista = Array.isArray(nodosReferencia) && nodosReferencia.length > 0
        ? nodosReferencia
        : REFERENCIAS_NODOS_FALLBACK;

    const slugNorm = String(slug || '').trim().toLowerCase();
    const perfilNorm = String(perfil || '').trim().toUpperCase();

    let elegido = null;
    if (slugNorm) {
        elegido = lista.find(n => String(n.slug || '').toLowerCase() === slugNorm) || null;
    }
    if (!elegido && PERFILES_NODO_VALIDOS.has(perfilNorm)) {
        elegido = lista.find(n => String(n.perfil_operativo || '').toUpperCase() === perfilNorm) || null;
    }
    if (!elegido) {
        elegido = lista[0] || REFERENCIAS_NODOS_FALLBACK[0];
    }

    const url = construirUrlPublicaTiendaNodo(elegido.slug);
    const nombre = elegido.nombre_marca || elegido.slug;

    return [
        `Te dejo un ejemplo real de una tienda online funcionando con nuestro respaldo (*${nombre}*):`,
        url,
        `Podés recorrerla desde el celular para ver cómo compran los clientes (los precios que ves ahí ya incluyen el margen minorista que definió esa marca).`
    ].join('\n');
}

/**
 * Bloque de conocimiento real del modelo de Tienda Online Propia de LAMDA (sin jerga interna "Nodo")
 * alineado a https://lamdaser.com/emprender.
 */
function construirBloqueConocimientoModeloNodos(nodosReferencia = null) {
    const lista = Array.isArray(nodosReferencia) && nodosReferencia.length > 0
        ? nodosReferencia
        : REFERENCIAS_NODOS_FALLBACK;
    const ejemplosTxt = lista
        .slice(0, 4)
        .map(n => `  * ${n.nombre_marca}${n.barrio_zona ? ` (${n.barrio_zona})` : ''}: ${construirUrlPublicaTiendaNodo(n.slug)}`)
        .join('\n');

    return [
        'CONOCIMIENTO REAL — TIENDA ONLINE PROPIA CON RESPALDO LAMDA (https://lamdaser.com/emprender):',
        '1. LENGUAJE OBLIGATORIO HACIA AFUERA: Hablá siempre de "tu propia tienda online con tu marca" y "nuestro respaldo operativo". PROHIBIDO usar jerga interna como "Nodo", "Nodos", "Proyecto de Nodos", "tienda de Nodo" o "Panel de Gestor".',
        '2. QUÉ DECIDE Y GOBIERNA EL EMPRENDEDOR / COMERCIO: Su marca, logo y estilo; sus márgenes de ganancia sobre el costo base; si ofrece retiro en su domicilio/local, reparto a domicilio o ambos; y sus propios días y horarios de entrega.',
        '3. QUÉ ABSORBE LAMDA DESDE ATRÁS: Plataforma web lista ($0 costo de alta y $0 abono mensual fijo), $0 inversión inicial en stock, pedidos ya fraccionados y separados por cliente, entrega semanal ordenada para retiro o reparto, cobros online ordenados y liquidaciones claras de su ganancia.',
        '4. COMPRA SIMPLE PARA SUS CLIENTES: El comprador entra desde el celular, arma el carrito y confirma con sus datos y modalidad de entrega, sin contraseñas ni registros largos.',
        '5. PÁGINA CON EJEMPLOS Y SIMULADOR: https://lamdaser.com/emprender (tiene vistas reales y un simulador interactivo de ganancia).',
        '6. PRÓXIMO PASO SIMPLE: Si le interesa probar cómo se ve y funciona por dentro antes de lanzar, podemos habilitarle una *Tienda en Modo Prueba* para que entre desde el celular y pruebe configurar precios y horarios (aunque todavía no tenga el nombre definitivo).',
        '7. ÚNICAS TIENDAS PÚBLICAS ACTIVAS HOY PARA MOSTRAR COMO REFERENCIA (SIEMPRE https://tienda.lamdaser.com/tienda/<slug>, JAMÁS logistica.lamdaser.com ni tiendas en prueba):',
        ejemplosTxt,
        '8. REGLA DURA DE COSTOS Y CERO LISTAS DE PRECIOS SUELTAS: En el modelo de Tienda Online propia NO existen ni se envían listas de precios ni planillas de costos sueltas para comparar. Quien emprende no compra stock por adelantado ni administra listas de costos: los costos vivos ya vienen integrados en su panel digital y ahí solo elige su % de ganancia (y antes de lanzar puede proyectar su ganancia en https://lamdaser.com/emprender#simulador-ganancias y en la propuesta enviada). PROHIBIDO pedir disculpas ("mala mía", "tenés razón", "se me pasó") o prometer adjuntar listas/catálogos de costos base.'
    ].join('\n');
}

/**
 * Señal rápida de texto/adjunto para auto-clasificación en crmWhatsappDbService
 * (contactos externos sin ficha Búnker -> PROSPECTO_NODO).
 */
function esTextoSenalNodosParaCategoria(cuerpo = '', mediaFilename = '') {
    const fn = normalizarTextoNodos(mediaFilename);
    if (/(proyecto.*nodo|propuesta.*nodo|nodo.*lamda|nodos.*comercial)/i.test(fn)) {
        return true;
    }
    const c = normalizarTextoNodos(cuerpo);
    if (!c) return false;
    if (/tienda\.lamdaser\.com\/tienda\//i.test(c)) return true;
    if (/\b(proyecto\s+(de\s+)?nodos?|nodos?\s+(de\s+venta|comercial(es)?|barrial(es)?|vecinal(es)?|lamda)|propuesta\s+(ejecutiva\s+)?.*nodos?|modelo\s+de\s+nodos?|sistema\s+de\s+nodos?|esquema\s+de\s+nodos?|red\s+de\s+nodos?|panel\s+(de|del)\s+gestor|kit\s+de\s+difusion|sumar(me|se|te)?\s+(como\s+|a\s+)?(un\s+)?nodo\b|ser\s+(un\s+)?nodo\b|armar\s+(tu|un|mi)\s+nodo\b|por\s+(el\s+tema\s+de\s+|lo\s+de\s+)?(los\s+)?nodos?\b|tienda\s+marca\s+blanca|abrir\s+mi\s+(propia\s+)?tienda|mi\s+propia\s+tienda|plataforma\s+(de\s+)?tienda\s+online|lamdaser\.com\/emprender|lamdaser\s+com\s+emprender|tienda\s+online\s+de\s+alimentos\s+saludables)\b/i.test(c)) {
        return true;
    }
    return false;
}

/**
 * Detecta si en la ráfaga entrante más reciente (mensajes del cliente posteriores al último de Martín)
 * hay una operación mayorista inequívoca (comprobante de pago, reclamo de mercadería/factura,
 * consulta de entrega/camión o pedido explícito de kilos/precios).
 * Evita falsos positivos cuando un prospecto pregunta sobre el modelo de Nodos (costos base, márgenes, bolsas, web).
 */
function detectarSenalMayoristaEntranteReciente({ mensajesRecientes = [], comprobanteLeido = null } = {}) {
    if (comprobanteLeido && comprobanteLeido.es_comprobante_pago) {
        return {
            esMayorista: true,
            agenteSugerido: 'COBRANZA_COMPROBANTES',
            motivo: 'Comprobante de pago leído por visión'
        };
    }

    const arr = Array.isArray(mensajesRecientes) ? mensajesRecientes : [];
    if (arr.length === 0) {
        return { esMayorista: false, agenteSugerido: null, motivo: '' };
    }

    // Tomar únicamente la última ráfaga entrante del interlocutor (después del último mensaje de Martín)
    const rafagaEntrante = [];
    for (let i = arr.length - 1; i >= 0; i--) {
        const m = arr[i];
        if (!m) continue;
        if (m.from_me) break;
        rafagaEntrante.unshift(m);
        if (rafagaEntrante.length >= 4) break;
    }
    if (rafagaEntrante.length === 0) {
        return { esMayorista: false, agenteSugerido: null, motivo: '' };
    }

    const txtRafaga = normalizarTextoNodos(
        rafagaEntrante.map(m => `${m.cuerpo || ''} ${m.media_filename || ''}`).join(' ')
    );
    if (!txtRafaga) {
        return { esMayorista: false, agenteSugerido: null, motivo: '' };
    }

    const hablaExplicitamenteDeNodosEnRafaga = /\b(nodo|nodos|tienda\s+online|tienda\s+propia|mi\s+marca|etiqueta\s+termica|margen|costo\s+base|panel\s+de\s+gestor|sin\s+clave|sin\s+contrasena|diseno\s+web|proyecto\s+nodos|reunion|juntarnos)\b/i.test(txtRafaga);

    // 1. Reclamo concreto de mercadería o factura
    if (/\b(vino\s+(roto|mal|fe[oa]|vencid)|hongos?|bichos?|me\s+falt[oó]\b|faltaron\s+\d|nota\s+de\s+credito|diferencia\s+en\s+la\s+factura|me\s+cobraron\s+de\s+mas|devolucion\s+de\s+mercaderia)\b/i.test(txtRafaga)) {
        return {
            esMayorista: true,
            agenteSugerido: 'RECLAMO_DEVOLUCION',
            motivo: 'Reclamo concreto de mercadería o facturación en último mensaje'
        };
    }

    // 2. Comprobante / aviso de pago / consulta de deuda propia (no preguntas genéricas sobre cómo cobra un nodo)
    const esConsultaCobroNodo = hablaExplicitamenteDeNodosEnRafaga && /\b(como\s+cobra|como\s+son\s+los\s+cobros|como\s+me\s+pagan|liquidacion\s+del\s+nodo)\b/i.test(txtRafaga);
    if (!esConsultaCobroNodo && /\b(te\s+transferi|ya\s+transferi|te\s+pase\s+el\s+pago|ya\s+pague|adjunto\s+comprobante|te\s+mando\s+(el\s+)?comprobante|comprobante\s+de\s+(pago|transferencia)|pasame\s+(el\s+)?(cbu|alias)|cuanto\s+(te\s+)?debo|mi\s+saldo|resumen\s+de\s+cuenta|cuenta\s+corriente|transferencia\s+realizada)\b/i.test(txtRafaga)) {
        return {
            esMayorista: true,
            agenteSugerido: 'COBRANZA_COMPROBANTES',
            motivo: 'Aviso de pago, comprobante o consulta de saldo en último mensaje'
        };
    }

    // 3. Logística / seguimiento de pedido mayorista en curso
    if (/\b(cuando\s+llega\s+(el\s+pedido|el\s+camion|mi\s+pedido|la\s+mercaderia)|a\s+que\s+hora\s+pasa\s+el\s+(camion|chofer|reparto)|salio\s+(el|mi)\s+pedido|estado\s+de\s+(mi|el)\s+pedido|pasan\s+hoy\s+con\s+el\s+pedido|hoja\s+de\s+ruta)\b/i.test(txtRafaga)) {
        return {
            esMayorista: true,
            agenteSugerido: 'LOGISTICA_ENTREGAS',
            motivo: 'Consulta de entrega/reparto mayorista en último mensaje'
        };
    }

    // 4. Pedido explícito de mercadería o cotización mayorista de productos
    const tieneCantidadYProducto = /\b\d+(?:[.,]\d+)?\s*(kg|kilos?|k\b|bolsas?|cajas?|bultos?|packs?|unidades?)\s+(de\s+)?[a-z]{3,}/i.test(txtRafaga);
    const tienePedidoExplicito = /\b(te\s+paso\s+(el\s+|un\s+)?pedido|anotame\s+(este\s+|un\s+)?pedido|mandame\s+\d|necesito\s+pedir|quiero\s+hacer\s+(un\s+)?pedido|pasame\s+(la\s+)?lista\s+de\s+precios|cuanto\s+(esta|sale)\s+el\s+(kg|kilo|bulto)\s+de|necesito\s+\d+\s*(kg|kilos?|bolsas?|cajas?|bultos?))\b/i.test(txtRafaga);

    if (tieneCantidadYProducto || (tienePedidoExplicito && !hablaExplicitamenteDeNodosEnRafaga)) {
        return {
            esMayorista: true,
            agenteSugerido: 'VENTAS_COTIZADOR',
            motivo: 'Pedido o cotización mayorista explícita en último mensaje'
        };
    }

    return { esMayorista: false, agenteSugerido: null, motivo: '' };
}

/**
 * Detecta en la última ráfaga entrante del interlocutor si está pidiendo o reclamando
 * una lista de precios / planilla de costos suelta dentro del carril Tienda Online / Nodos.
 */
function detectarPedidoListaPreciosEnNodosWa(mensajesRecientes = []) {
    const arr = Array.isArray(mensajesRecientes) ? mensajesRecientes : [];
    if (arr.length === 0) return false;

    const rafagaEntrante = [];
    for (let i = arr.length - 1; i >= 0; i--) {
        const m = arr[i];
        if (!m) continue;
        if (m.from_me) break;
        rafagaEntrante.unshift(m);
        if (rafagaEntrante.length >= 4) break;
    }
    if (rafagaEntrante.length === 0) return false;

    const txtRafaga = normalizarTextoNodos(
        rafagaEntrante.map(m => `${m.cuerpo || ''} ${m.media_filename || ''}`).join(' ')
    );
    if (!txtRafaga) return false;

    return /\b(no\s+me\s+(?:pasaste|mandaste|enviaste|adjuntaste|dejaste)\s+(?:la\s+)?lista|(?:falt[oó]|falta)\s+(?:la\s+)?lista|lista\s+de\s+precios|listado\s+de\s+precios|lista\s+mayorista|precios\s+que\s+manej(?:as|an|a)|planilla\s+de\s+(?:precios|costos)|lista\s+de\s+costos|catalogo\s+(?:con|de)\s+precios|(?:pasame|mandame|enviame|ver|tener)\s+(?:la\s+)?lista(?:\s+completa)?|(?:para\s+)?comparar\s+precios)\b/i.test(txtRafaga);
}

/**
 * Detecta en el historial si ya se envió antes un video explicativo de Tienda Online (memoria anti-repetición).
 */
function yaSeEnvioVideoExplicativoNodosEnHilo(mensajes = []) {
    const arr = Array.isArray(mensajes) ? mensajes : [];
    for (const m of arr) {
        if (!m || !m.from_me) continue;
        const orig = String(m.origen_envio || '').trim().toLowerCase();
        const tipo = String(m.tipo_mensaje || '').trim().toLowerCase();
        const fn = String(m.media_filename || '');
        const body = String(m.cuerpo || '');
        if (orig === 'lamda_video' || tipo === 'video') return true;
        if (/(tienda_online_lamda|emprender[-_]explicativo|lamda_tienda_online_propia_explicativo)/i.test(`${fn} ${body}`)) {
            return true;
        }
    }
    return false;
}

/**
 * Detecta en la última ráfaga entrante del interlocutor si consulta cómo funciona el modelo de Tienda Online.
 */
function detectarConsultaFuncionamientoModeloNodosWa(mensajesRecientes = []) {
    const arr = Array.isArray(mensajesRecientes) ? mensajesRecientes : [];
    if (arr.length === 0) return false;

    const rafagaEntrante = [];
    for (let i = arr.length - 1; i >= 0; i--) {
        const m = arr[i];
        if (!m) continue;
        if (m.from_me) break;
        rafagaEntrante.unshift(m);
        if (rafagaEntrante.length >= 4) break;
    }
    if (rafagaEntrante.length === 0) return false;

    const txtRafaga = normalizarTextoNodos(
        rafagaEntrante.map(m => `${m.cuerpo || ''} ${m.media_filename || ''}`).join(' ')
    );
    if (!txtRafaga) return false;

    return /\b(como\s+funciona|como\s+trabajan|como\s+es\s+(?:el\s+sistema|el\s+modelo|la\s+modalidad|la\s+operatoria|esto|eso|lo\s+de\s+la\s+tienda|la\s+tienda|la\s+propuesta)|de\s+que\s+se\s+trata|me\s+contas\s+como|contame\s+como|explicame|estoy\s+(?:un\s+poco\s+|medio\s+)?perdid[oa]|no\s+termino\s+de\s+entender|no\s+entiendo\s+bien|quiero\s+saber\s+como\s+(?:es|funciona|trabajan)|quiero\s+conocer\s+mas)\b/i.test(txtRafaga);
}

/**
 * Detector determinista del contexto de Captación de Nodos y reuniones pendientes en un hilo.
 */
function detectarContextoHiloNodosWa({
    mensajesRecientes = [],
    categoriaContacto = '',
    frenteActivo = 'AUTO',
    nodoCaptacionJson = null,
    comprobanteLeido = null,
    clienteNombre = '',
    contactoNombre = '',
    bunkerClienteId = null,
    subgrupoWeb = '',
    videoExplicativoYaEnviadoDb = false
} = {}) {
    const arr = Array.isArray(mensajesRecientes) ? mensajesRecientes : [];
    const ventana = arr.slice(-14);
    const catNorm = String(categoriaContacto || '').trim().toUpperCase();
    const frenteNorm = String(frenteActivo || 'AUTO').trim().toUpperCase();
    const subgrupoWebNorm = String(subgrupoWeb || '').trim().toUpperCase();
    const nodoJson = (nodoCaptacionJson && typeof nodoCaptacionJson === 'object') ? nodoCaptacionJson : {};

    const evidencias = [];
    let senalFuerteNodos = false;
    let senalPropuestaPdf = false;
    let senalProyectoNuevo = false;
    let senalReunionPendiente = false;
    let senalReunionAgendada = false;
    let pideVerEjemplo = false;
    let perfilInferido = String(nodoJson.perfil_sugerido || '').trim().toUpperCase();
    if (!PERFILES_NODO_VALIDOS.has(perfilInferido)) perfilInferido = '';

    for (let i = 0; i < ventana.length; i++) {
        const m = ventana[i];
        if (!m) continue;
        const cuerpoNorm = normalizarTextoNodos(m.cuerpo || '');
        const fnNorm = normalizarTextoNodos(m.media_filename || '');
        const comb = `${cuerpoNorm} ${fnNorm}`.trim();
        if (!comb) continue;

        const esReciente6 = i >= Math.max(0, ventana.length - 6);

        if (/(proyecto.*nodo|propuesta.*nodo|nodo.*lamda)/i.test(fnNorm)) {
            senalFuerteNodos = true;
            senalPropuestaPdf = true;
            evidencias.push(`Adjunto: ${m.media_filename}`);
        }
        if (esTextoSenalNodosParaCategoria(cuerpoNorm, fnNorm)) {
            senalFuerteNodos = true;
            evidencias.push('Mención explícita a tienda propia / emprendimiento');
        }
        if (/\b(proyecto\s+nuevo)\b/i.test(cuerpoNorm) && /\b(tienda|emprendimiento|marca\s+propia|web|catalogo|reparto)\b/i.test(cuerpoNorm)) {
            senalProyectoNuevo = true;
            evidencias.push('Invitación a conversar sobre tienda online propia');
        }
        if (esReciente6 && /\b(reunion\s+.*(nodo|tienda)|coordinar\s+(una\s+)?reunion\s+.*(nodo|tienda)|ver\s+como\s+funciona\s+en\s+vivo\s+.*tienda)\b/i.test(cuerpoNorm)) {
            senalReunionPendiente = true;
            evidencias.push('Coordinación de reunión pendiente sobre tienda propia');
        }
        if (esReciente6 && /\b(nos\s+vemos\s+el\s+(lunes|martes|miercoles|jueves|viernes|sabado)|quedamos\s+el\s+(lunes|martes|miercoles|jueves|viernes|sabado)|agendado\s+para\s+el)\b/i.test(cuerpoNorm)) {
            senalReunionAgendada = true;
        }
        if (esReciente6 && !m.from_me && /\b(como\s+funciona|como\s+es\s+la\s+(web|tienda|pagina)|tenes\s+(algun\s+)?(link|ejemplo|demo)|link\s+de\s+ejemplo|puedo\s+ver\s+(una|como\s+queda|el\s+catalogo|la\s+tienda)|para\s+ver\s+como\s+queda|chusmear\s+(una|alguna|como\s+queda)|mostrame|pasame\s+(el\s+)?link\s+de\s+(una\s+)?tienda)\b/i.test(cuerpoNorm)) {
            pideVerEjemplo = true;
        }

        // Inferir perfil de tienda si no estaba definido (sin nombres propios de clientes)
        if (!perfilInferido) {
            if (/\b(local|mostrador|comercio|almacen|dietetica|feria|negocio|vinoteca|bebidas)\b/i.test(comb)) {
                perfilInferido = 'LOCALES';
            } else if (/\b(instagram|redes|seguidores|tiktok|envios?\s+por\s+correo|encomienda|influencer)\b/i.test(comb)) {
                perfilInferido = 'REDES';
            } else if (/\b(barrio|vecinos|country|barrio\s+cerrado|grupo\s+de\s+vecinos|edificio)\b/i.test(comb)) {
                perfilInferido = 'VECINOS';
            }
        }
    }

    if (!perfilInferido) {
        const nomComb = normalizarTextoNodos(`${clienteNombre} ${contactoNombre}`);
        if (/\b(local|dietetica|almacen|mercado|tienda|vinoteca|panaderia|verduleria)\b/i.test(nomComb)) {
            perfilInferido = 'LOCALES';
        }
    }

    const senalMayoristaEntrante = detectarSenalMayoristaEntranteReciente({
        mensajesRecientes: ventana,
        comprobanteLeido
    });

    const marcadoExplicitoNodos = (
        frenteNorm === 'NODOS'
        || catNorm === 'PROSPECTO_NODO'
        || subgrupoWebNorm === 'EMPRENDER_NODO'
        || Boolean(nodoJson.activo)
    );
    const bloqueadoManualMayorista = frenteNorm === 'MAYORISTA';

    // Detección automática limpia: exige señal explícita de tienda propia/emprender (cero falsos positivos por "juntarnos" suelto)
    const detectadoAutoPorHilo = !bloqueadoManualMayorista && (
        senalFuerteNodos
        || senalProyectoNuevo
    );

    const enSeguimientoNodos = Boolean(
        !bloqueadoManualMayorista && (marcadoExplicitoNodos || detectadoAutoPorHilo)
    );

    const ultimoMsg = ventana.length > 0 ? ventana[ventana.length - 1] : null;
    const ultimoEsEntrante = Boolean(ultimoMsg && !ultimoMsg.from_me);
    const cedeAMayoristaPorUltimoEntrante = Boolean(
        ultimoEsEntrante
        && senalMayoristaEntrante.esMayorista
        && Boolean(bunkerClienteId)
    );

    const esFrenteNodos = Boolean(
        enSeguimientoNodos && !cedeAMayoristaPorUltimoEntrante
    );

    const pideListaPreciosEnNodos = Boolean(
        esFrenteNodos && detectarPedidoListaPreciosEnNodosWa(ventana)
    );

    const videoExplicativoYaEnviado = Boolean(
        videoExplicativoYaEnviadoDb || yaSeEnvioVideoExplicativoNodosEnHilo(arr)
    );
    const pideExplicacionFuncionamiento = Boolean(
        esFrenteNodos && detectarConsultaFuncionamientoModeloNodosWa(ventana)
    );

    let etapaInferida = String(nodoJson.etapa || '').trim().toUpperCase();
    if (!ETAPAS_CAPTACION_VALIDAS.has(etapaInferida)) {
        if (senalReunionAgendada) {
            etapaInferida = 'REUNION_AGENDADA';
        } else if (senalReunionPendiente) {
            etapaInferida = 'REUNION_A_COORDINAR';
        } else if (senalPropuestaPdf) {
            etapaInferida = 'PROPUESTA_ENVIADA';
        } else if (pideVerEjemplo) {
            etapaInferida = 'EN_EVALUACION';
        } else {
            etapaInferida = 'INVITACION_INICIAL';
        }
    }

    const cantSalientesHilo = arr.filter(m => m && m.from_me).length;
    const esPrimerContactoTiendaOnline = Boolean(
        esFrenteNodos && !senalPropuestaPdf && etapaInferida === 'INVITACION_INICIAL' && cantSalientesHilo <= 1
    );
    const sugerirVideoExplicativoNodos = Boolean(
        esFrenteNodos && !videoExplicativoYaEnviado && (
            pideListaPreciosEnNodos
            || pideExplicacionFuncionamiento
            || esPrimerContactoTiendaOnline
        )
    );
    let motivoSugerenciaVideoNodos = '';
    if (sugerirVideoExplicativoNodos) {
        if (pideListaPreciosEnNodos) {
            motivoSugerenciaVideoNodos = 'Pidió lista de precios: el video (44 s) aclara sin fricción que no compra stock ni maneja listas';
        } else if (pideExplicacionFuncionamiento) {
            motivoSugerenciaVideoNodos = 'Consultó cómo funciona: el video (44 s) muestra tienda y panel en el celular';
        } else if (esPrimerContactoTiendaOnline) {
            motivoSugerenciaVideoNodos = 'Primer contacto Tienda Online: ideal acompañar con el video explicativo (44 s)';
        }
    }

    let motivoDeteccion = '';
    if (frenteNorm === 'NODOS') {
        motivoDeteccion = 'Modo Tienda Propia activado manualmente';
    } else if (subgrupoWebNorm === 'EMPRENDER_NODO') {
        motivoDeteccion = 'Subgrupo Bandeja Web: Emprendedor / Tienda Propia';
    } else if (catNorm === 'PROSPECTO_NODO') {
        motivoDeteccion = 'Contacto clasificado para Tienda Propia';
    } else if (evidencias.length > 0) {
        motivoDeteccion = Array.from(new Set(evidencias)).slice(0, 2).join(' · ');
    } else if (nodoJson.activo) {
        motivoDeteccion = `Seguimiento activo (${ETAPAS_CAPTACION_NODO[etapaInferida]?.corto || etapaInferida})`;
    }

    return {
        esFrenteNodos,
        enSeguimientoNodos,
        detectadoAutoPorHilo,
        cedeAMayoristaPorUltimoEntrante,
        motivoDeteccion,
        etapaInferida,
        etapaMeta: ETAPAS_CAPTACION_NODO[etapaInferida] || ETAPAS_CAPTACION_NODO.INVITACION_INICIAL,
        perfilInferido: perfilInferido || (bunkerClienteId ? 'LOCALES' : 'VECINOS'),
        pideVerEjemplo,
        pideListaPreciosEnNodos,
        pideExplicacionFuncionamiento,
        esPrimerContactoTiendaOnline,
        videoExplicativoYaEnviado,
        sugerirVideoExplicativoNodos,
        motivoSugerenciaVideoNodos,
        senalPropuestaPdf,
        senalReunionPendiente,
        senalMayoristaEntrante,
        evidencias: Array.from(new Set(evidencias))
    };
}

module.exports = {
    DOMINIO_TIENDA_NODOS_OFICIAL,
    ETAPAS_CAPTACION_NODO,
    ETAPAS_CAPTACION_VALIDAS,
    FRENTES_ACTIVOS_VALIDOS,
    PERFILES_NODO_VALIDOS,
    REFERENCIAS_NODOS_FALLBACK,
    normalizarTextoNodos,
    construirUrlPublicaTiendaNodo,
    obtenerReferenciasNodosActivos,
    buscarNodoExistenteDeContacto,
    formatearBurbuja2DemoNodo,
    construirBloqueConocimientoModeloNodos,
    esTextoSenalNodosParaCategoria,
    detectarSenalMayoristaEntranteReciente,
    detectarPedidoListaPreciosEnNodosWa,
    yaSeEnvioVideoExplicativoNodosEnHilo,
    detectarConsultaFuncionamientoModeloNodosWa,
    detectarContextoHiloNodosWa
};
