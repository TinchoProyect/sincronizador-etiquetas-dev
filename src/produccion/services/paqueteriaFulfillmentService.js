const crypto = require('crypto');

/**
 * ============================================================================
 * SERVICIO DE PAQUETERÍA NACIONAL Y FULFILLMENT LAMDA (Strategy / Adapter)
 * ============================================================================
 * Interfaz agnóstica de logística nacional (`cotizarOpcionesEnvio`,
 * `listarPuntosRetiro`, `imponerEnvio`, `obtenerRotulo`, `consultarTracking`,
 * `procesarWebhook`) con adaptadores intercambiables:
 *   - `zipnovaV2Adapter` (agregador multi-carrier Zipnova API v2)
 *   - `correoArgentinoPaqarAdapter` (Paq.ar directo + CSV/Manual)
 *   - `andreaniDirectoAdapter` / `andreaniAdapter` (Andreani directo + CSV/Manual)
 *   - `manualTarifarioAdapter` (tarifario zonal configurado + CSV/Manual)
 */

const CONTENIDO_DECLARADO_DEFAULT = 'Alimentos secos envasados de almacén';

const OPERADORES_META = {
    CORREO_ARGENTINO: {
        codigo: 'CORREO_ARGENTINO',
        nombre: 'Correo Argentino'
    },
    ANDREANI: {
        codigo: 'ANDREANI',
        nombre: 'Andreani'
    },
    OCA: {
        codigo: 'OCA',
        nombre: 'OCA'
    },
    ANDESMAR: {
        codigo: 'ANDESMAR',
        nombre: 'Andesmar'
    },
    URBANO: {
        codigo: 'URBANO',
        nombre: 'Urbano'
    },
    CRUZ_DEL_SUR: {
        codigo: 'CRUZ_DEL_SUR',
        nombre: 'Cruz del Sur'
    },
    VIA_CARGO: {
        codigo: 'VIA_CARGO',
        nombre: 'Vía Cargo'
    },
    LOGISTICA_LOCAL_LAMDA: {
        codigo: 'LOGISTICA_LOCAL_LAMDA',
        nombre: 'Envío a domicilio'
    },
    OTRO: {
        codigo: 'OTRO',
        nombre: 'Transporte / Correo'
    }
};

const ZIPNOVA_CARRIER_ID_MAP = {
    233: 'CORREO_ARGENTINO',
    208: 'OCA',
    3: 'ANDREANI',
    2: 'ANDESMAR',
    203: 'URBANO',
    4: 'CRUZ_DEL_SUR'
};

function normalizarCodigoOperador(raw = '') {
    if (typeof raw === 'number' || /^\d+$/.test(String(raw || '').trim())) {
        const mapped = ZIPNOVA_CARRIER_ID_MAP[Number(raw)];
        if (mapped) return mapped;
    }
    const val = String(raw || '').trim().toUpperCase().replace(/\s+/g, '_');
    if (!val) return 'CORREO_ARGENTINO';
    if (
        val === 'LOGISTICA_LOCAL_LAMDA' ||
        val === 'LOCAL_LAMDA' ||
        val === 'RUTA_LOCAL_LAMDA' ||
        val === 'ENVIO_LOCAL_PROGRAMADO' ||
        val === 'ENVIO_LOCAL'
    ) return 'LOGISTICA_LOCAL_LAMDA';
    if (val === 'CORREO' || val === 'CORREO_ARGENTINO' || val === 'PAQAR' || val.includes('CORREO_ARGENTINO')) return 'CORREO_ARGENTINO';
    if (val === 'ANDREANI' || val.includes('ANDREANI')) return 'ANDREANI';
    if (val === 'OCA' || /(^|[_\s-])OCA($|[_\s-])/.test(val)) return 'OCA';
    if (val === 'ANDESMAR' || val.includes('ANDESMAR')) return 'ANDESMAR';
    if (val === 'URBANO' || val.includes('URBANO')) return 'URBANO';
    if (val === 'CRUZ_DEL_SUR' || val.includes('CRUZ_DEL_SUR')) return 'CRUZ_DEL_SUR';
    if (val === 'VIA_CARGO' || val === 'VIACARGO' || val.includes('VIA_CARGO')) return 'VIA_CARGO';
    if (val === 'OTRO' || val === 'MANUAL') return 'OTRO';
    return 'OTRO';
}

function obtenerNombreOperador(raw = '') {
    const cod = normalizarCodigoOperador(raw);
    return OPERADORES_META[cod]?.nombre || (String(raw || '').trim() || 'Correo Argentino');
}

function limpiarGuiaTracking(raw = '') {
    return String(raw || '')
        .trim()
        .toUpperCase()
        .replace(/[\s\t\r\n]+/g, '');
}

/**
 * Regla operativa obligatoria: declarar siempre alimentos secos envasados de almacén
 * y bloquear términos problemáticos ("polvo", "polvos", "suelto") antes de enviar a APIs.
 */
function sanitizarDescripcionContenidoPostal(raw = '') {
    const txt = String(raw || '').trim();
    if (!txt) return CONTENIDO_DECLARADO_DEFAULT;
    if (/\b(polvo|polvos|suelto|sueltos|granel\s+suelto)\b/i.test(txt)) {
        return CONTENIDO_DECLARADO_DEFAULT;
    }
    return txt.slice(0, 120);
}

/**
 * Regla operativa obligatoria: detectar envíos con destino Misiones
 * para disparar alerta de guía física + anticipo IIBB Misiones (ATM).
 */
function esDestinoMisiones({ provincia_codigo = '', provincia_nombre = '', cp_destino = '' } = {}) {
    const cod = String(provincia_codigo || '').trim().toUpperCase();
    if (cod === 'AR-N' || cod === 'N') return true;
    const nom = String(provincia_nombre || '').trim().toLowerCase();
    if (nom.includes('misiones')) return true;
    const cpDigits = String(cp_destino || '').replace(/\D+/g, '');
    if (cpDigits.length === 4) {
        const cpNum = Number(cpDigits);
        if (cpNum >= 3300 && cpNum <= 3399) return true;
    }
    return false;
}

/**
 * Guarda de seguridad para Laboratorio: evita disparar imposiciones reales
 * (POST /v2/shipments) con cargo al saldo prepago mientras se opera sobre `etiquetas_pruebas`.
 */
function esModoLaboratorioPaqueteria() {
    const esLab = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase() === 'true';
    const dbName = String(process.env.DB_NAME || '').trim();
    const permitirReal = String(process.env.ZIPNOVA_PERMITIR_IMPOSICION_REAL_LAB || '').trim().toLowerCase() === 'true';
    return esLab && dbName === 'etiquetas_pruebas' && !permitirReal;
}

function validarTokenWebhook(proveedor = '', req = {}) {
    const prov = String(proveedor || '').trim().toLowerCase();
    let expected = '';
    if (prov === 'zipnova') {
        expected = String(process.env.ZIPNOVA_WEBHOOK_TOKEN || '').trim();
    } else if (prov === 'andreani') {
        expected = String(process.env.ANDREANI_WEBHOOK_TOKEN || '').trim();
    } else if (prov === 'correo_argentino' || prov === 'paqar') {
        expected = String(process.env.PAQAR_WEBHOOK_TOKEN || '').trim();
    }
    if (!expected) return { ok: false, motivo: 'Token de webhook no configurado en entorno.' };

    const headers = req.headers || {};
    const authHdr = String(headers.authorization || '').trim();
    const bearer = /^Bearer\s+(.+)$/i.test(authHdr) ? authHdr.replace(/^Bearer\s+/i, '').trim() : '';
    const received = String(
        req.query?.token ||
        headers['x-webhook-token'] ||
        headers['x-zipnova-token'] ||
        bearer ||
        ''
    ).trim();

    if (!received) return { ok: false, motivo: 'Token ausente.' };
    const bufExp = Buffer.from(expected, 'utf8');
    const bufRec = Buffer.from(received, 'utf8');
    if (bufExp.length !== bufRec.length) return { ok: false, motivo: 'Token inválido.' };
    const valid = crypto.timingSafeEqual(bufExp, bufRec);
    return valid ? { ok: true } : { ok: false, motivo: 'Token inválido.' };
}

/**
 * Autodetecta el operador postal a partir del formato de la guía escaneada con lector USB.
 */
function detectarOperadorPorFormatoGuia(guiaRaw = '', operadorPreferido = '') {
    const guia = limpiarGuiaTracking(guiaRaw);
    if (!guia) return normalizarCodigoOperador(operadorPreferido || 'CORREO_ARGENTINO');

    if (/^[A-Z]{2}\d{9}AR$/i.test(guia) || /^000\d{15,21}$/.test(guia)) {
        return 'CORREO_ARGENTINO';
    }
    if (/^36\d{13}$/.test(guia)) {
        return 'ANDREANI';
    }
    if (/^VC[-0-9]{6,18}$/i.test(guia)) {
        return 'VIA_CARGO';
    }
    return normalizarCodigoOperador(operadorPreferido || 'CORREO_ARGENTINO');
}

function normalizarOpcionesDesdeTarifarioZonal(zonalRes = {}, ctx = {}) {
    if (!zonalRes || !zonalRes.ok) return [];
    const cfg = ctx.config_paqueteria || {};
    const opsHab = Array.isArray(cfg.operadores_habilitados) && cfg.operadores_habilitados.length
        ? cfg.operadores_habilitados
        : ['CORREO_ARGENTINO'];
    const opPrincipal = normalizarCodigoOperador(cfg.operador_default || opsHab[0] || 'CORREO_ARGENTINO');
    const opNombre = obtenerNombreOperador(opPrincipal);
    const opciones = [];

    if (cfg.permitir_sucursal_correo !== false) {
        const baseSuc = Math.round(Number(zonalRes.costo_sucursal_base || 0));
        const efvoSuc = Math.round(Number(zonalRes.costo_sucursal_efectivo ?? baseSuc));
        opciones.push({
            opcion_id: `MANUAL:${opPrincipal}:SUCURSAL`,
            proveedor_api: 'MANUAL_TARIFARIO',
            carrier_id: opPrincipal,
            carrier_nombre: opNombre,
            carrier_logo: null,
            operador_postal: opPrincipal,
            service_type: 'pickup_point',
            service_type_nombre: 'Retiro en sucursal de correo',
            modalidad_postal: 'SUCURSAL',
            logistic_type: 'carrier_dropoff',
            precio_final_cliente: efvoSuc,
            costo_flete_real_api: baseSuc,
            desglose_montos: {
                price_shipment: baseSuc,
                price_insurance: 0,
                price_neto: baseSuc,
                price_incl_tax: baseSuc
            },
            plazo_min_dias: null,
            plazo_max_dias: null,
            plazo_label: zonalRes.plazo_dias || '3 a 6 días hábiles',
            fecha_estimada: null,
            tags: [],
            pickup_points: []
        });
    }

    if (cfg.permitir_domicilio !== false) {
        const baseDom = Math.round(Number(zonalRes.costo_domicilio_base || 0));
        const efvoDom = Math.round(Number(zonalRes.costo_domicilio_efectivo ?? baseDom));
        opciones.push({
            opcion_id: `MANUAL:${opPrincipal}:DOMICILIO`,
            proveedor_api: 'MANUAL_TARIFARIO',
            carrier_id: opPrincipal,
            carrier_nombre: opNombre,
            carrier_logo: null,
            operador_postal: opPrincipal,
            service_type: 'standard_delivery',
            service_type_nombre: 'Entrega a domicilio',
            modalidad_postal: 'DOMICILIO',
            logistic_type: 'carrier_dropoff',
            precio_final_cliente: efvoDom,
            costo_flete_real_api: baseDom,
            desglose_montos: {
                price_shipment: baseDom,
                price_insurance: 0,
                price_neto: baseDom,
                price_incl_tax: baseDom
            },
            plazo_min_dias: null,
            plazo_max_dias: null,
            plazo_label: zonalRes.plazo_dias || '3 a 6 días hábiles',
            fecha_estimada: null,
            tags: [],
            pickup_points: []
        });
    }

    return opciones;
}

// ============================================================================
// ADAPTER 0: ZIPNOVA API v2 (AGREGADOR MULTI-CARRIER DESACOPLADO)
// ============================================================================
const ZIPNOVA_QUOTE_CACHE = new Map();
const ZIPNOVA_QUOTE_TTL_MS = 5 * 60 * 1000;
const ZIPNOVA_QUOTE_CACHE_MAX = 300;

function limpiarCacheZipnovaSiNecesario() {
    const ahora = Date.now();
    for (const [k, v] of ZIPNOVA_QUOTE_CACHE.entries()) {
        if (!v || ahora > v.expiresAt) ZIPNOVA_QUOTE_CACHE.delete(k);
    }
    while (ZIPNOVA_QUOTE_CACHE.size >= ZIPNOVA_QUOTE_CACHE_MAX) {
        const oldestKey = ZIPNOVA_QUOTE_CACHE.keys().next().value;
        if (!oldestKey) break;
        ZIPNOVA_QUOTE_CACHE.delete(oldestKey);
    }
}

const zipnovaV2Adapter = {
    codigo: 'ZIPNOVA',
    nombre: 'Zipnova API v2',

    _baseUrl() {
        return String(process.env.ZIPNOVA_BASE_URL || 'https://api.zipnova.com.ar/v2').replace(/\/+$/, '');
    },

    estaApiConfigurada() {
        return Boolean(
            String(process.env.ZIPNOVA_API_KEY || '').trim() &&
            String(process.env.ZIPNOVA_API_SECRET || '').trim() &&
            String(process.env.ZIPNOVA_ACCOUNT_ID || '').trim() &&
            String(process.env.ZIPNOVA_ORIGIN_ID || '').trim()
        );
    },

    _headers() {
        const auth = Buffer.from(`${process.env.ZIPNOVA_API_KEY}:${process.env.ZIPNOVA_API_SECRET}`).toString('base64');
        return {
            Authorization: `Basic ${auth}`,
            Accept: 'application/json',
            'Content-Type': 'application/json'
        };
    },

    construirUrlTracking(numeroTracking = '', operadorHint = '') {
        const guia = limpiarGuiaTracking(numeroTracking);
        if (!guia) return '';
        const op = normalizarCodigoOperador(operadorHint || detectarOperadorPorFormatoGuia(guia));
        if (op === 'ANDREANI') {
            return `https://www.andreani.com/#!/informacionEnvio/${encodeURIComponent(guia)}`;
        }
        if (op === 'OCA') {
            return `https://www1.oca.com.ar/OcaEpak/`;
        }
        return `https://www.correoargentino.com.ar/formularios/e-commerce?id=${encodeURIComponent(guia)}`;
    },

    async cotizarOpcionesEnvio(ctx = {}) {
        if (!this.estaApiConfigurada()) {
            return {
                ok: false,
                origen_cotizacion: 'CREDENCIALES_ZIPNOVA_FALTANTES',
                motivo: 'Credenciales ZIPNOVA_API_KEY / ZIPNOVA_API_SECRET / ZIPNOVA_ACCOUNT_ID / ZIPNOVA_ORIGIN_ID no configuradas.',
                opciones: []
            };
        }

        const cp = String(ctx.cp_destino || '').replace(/\D+/g, '').slice(0, 4);
        if (cp.length !== 4) {
            return { ok: false, motivo: 'Código postal inválido (4 dígitos).', opciones: [] };
        }

        const cfg = ctx.config_paqueteria || {};
        const logisticTypesPermitidos = Array.isArray(cfg.logistic_types_permitidos) && cfg.logistic_types_permitidos.length > 0
            ? cfg.logistic_types_permitidos.map(x => String(x || '').trim().toLowerCase()).filter(Boolean)
            : ['carrier_dropoff'];

        const pesoGramos = Math.max(100, Math.round(Number(ctx.peso_gramos || 500)));
        const altoCm = Math.max(1, Math.round(Number(ctx.alto_cm || 10)));
        const anchoCm = Math.max(1, Math.round(Number(ctx.ancho_cm || 20)));
        const largoCm = Math.max(1, Math.round(Number(ctx.largo_cm || 20)));
        const valorDeclarado = Math.max(500, Math.round(Number(ctx.valor_declarado || 1000)));
        const cajaCodigo = String(ctx.caja_perfil_codigo || `${largoCm}x${anchoCm}x${altoCm}`);
        const city = String(ctx.localidad_nombre || ctx.provincia_nombre || 'Argentina').trim();
        const state = String(ctx.provincia_nombre || 'Buenos Aires').trim();

        const cacheKey = `${cp}|${cajaCodigo}|${pesoGramos}|${Math.round(valorDeclarado / 1000)}|${logisticTypesPermitidos.join(',')}`;
        const cached = ZIPNOVA_QUOTE_CACHE.get(cacheKey);
        let data = null;
        let desdeCache = false;

        if (cached && cached.expiresAt > Date.now()) {
            data = cached.data;
            desdeCache = true;
        } else {
            const payload = {
                account_id: Number(process.env.ZIPNOVA_ACCOUNT_ID),
                origin_id: Number(process.env.ZIPNOVA_ORIGIN_ID),
                declared_value: valorDeclarado,
                ...(logisticTypesPermitidos.length === 1 ? { logistic_type: logisticTypesPermitidos[0] } : {}),
                packages: [
                    {
                        weight: pesoGramos,
                        height: altoCm,
                        width: anchoCm,
                        length: largoCm,
                        classification_id: 1
                    }
                ],
                destination: {
                    zipcode: cp,
                    city,
                    state
                }
            };

            const resp = await fetch(`${this._baseUrl()}/shipments/quote`, {
                method: 'POST',
                headers: this._headers(),
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(7500)
            });
            data = await resp.json().catch(() => ({}));
            if (!resp.ok) {
                throw new Error(data.message || `Zipnova quote HTTP ${resp.status}`);
            }
            limpiarCacheZipnovaSiNecesario();
            ZIPNOVA_QUOTE_CACHE.set(cacheKey, {
                expiresAt: Date.now() + ZIPNOVA_QUOTE_TTL_MS,
                data
            });
        }

        const rawList = Array.isArray(data?.all_results) ? data.all_results : [];
        const carriersHabIds = Array.isArray(cfg.carriers_habilitados_ids) && cfg.carriers_habilitados_ids.length > 0
            ? new Set(cfg.carriers_habilitados_ids.map(x => String(x)))
            : null;
        const carriersExclIds = Array.isArray(cfg.carriers_excluidos_ids) && cfg.carriers_excluidos_ids.length > 0
            ? new Set(cfg.carriers_excluidos_ids.map(x => String(x)))
            : null;

        const opciones = [];
        for (const opt of rawList) {
            if (opt.selectable === false) continue;
            const lt = String(opt.logistic_type || '').trim().toLowerCase();
            if (!logisticTypesPermitidos.includes(lt)) continue;

            const svcCode = String(opt.service_type?.code || '').trim().toLowerCase();
            if (svcCode === 'pickup_point' && cfg.permitir_sucursal_correo === false) continue;
            if (svcCode === 'standard_delivery' && cfg.permitir_domicilio === false) continue;
            if (svcCode !== 'pickup_point' && svcCode !== 'standard_delivery') continue;

            const carrierIdStr = String(opt.carrier?.id || '');
            if (carriersHabIds && !carriersHabIds.has(carrierIdStr)) continue;
            if (carriersExclIds && carriersExclIds.has(carrierIdStr)) continue;

            const priceInclTax = Math.round(Number(opt.amounts?.price_incl_tax ?? opt.amounts?.seller_price_incl_tax ?? opt.amounts?.price ?? 0));
            if (!Number.isFinite(priceInclTax) || priceInclTax <= 0) continue;

            const pickupPtsRaw = Array.isArray(opt.pickup_points) ? opt.pickup_points : [];
            const pickupPoints = pickupPtsRaw
                .map(p => ({
                    point_id: String(p.point_id || ''),
                    nombre: String(p.description || '').trim(),
                    direccion: `${String(p.location?.street || '').trim()} ${String(p.location?.street_number || '').trim()}`.trim(),
                    localidad: String(p.location?.city || '').trim(),
                    provincia: String(p.location?.state || '').trim(),
                    cp: String(p.location?.zipcode || cp).trim(),
                    telefono: String(p.phone || '').trim(),
                    horarios: p.open_hours || null,
                    distancia_m: Number.isFinite(Number(p.location?.geolocation?.distance))
                        ? Math.round(Number(p.location.geolocation.distance))
                        : null
                }))
                .filter(p => p.point_id && p.nombre)
                .sort((a, b) => (a.distancia_m ?? 9999999) - (b.distancia_m ?? 9999999));

            if (svcCode === 'pickup_point' && pickupPoints.length === 0) continue;

            const carrierNombre = String(opt.carrier?.name || 'Correo').trim();
            const operadorPostal = normalizarCodigoOperador(opt.carrier?.id || carrierNombre);
            const minD = Number.isFinite(Number(opt.delivery_time?.min)) ? Number(opt.delivery_time.min) : null;
            const maxD = Number.isFinite(Number(opt.delivery_time?.max)) ? Number(opt.delivery_time.max) : null;
            const plazoLabel = (minD !== null && maxD !== null)
                ? `${minD} a ${maxD} días hábiles`
                : '3 a 7 días hábiles';

            opciones.push({
                opcion_id: `ZIPNOVA:${carrierIdStr}:${svcCode}:${lt}`,
                proveedor_api: 'ZIPNOVA',
                carrier_id: carrierIdStr,
                carrier_nombre: carrierNombre,
                carrier_logo: opt.carrier?.logo || null,
                operador_postal: operadorPostal,
                service_type: svcCode,
                service_type_nombre: String(opt.service_type?.name || (svcCode === 'pickup_point' ? 'Entrega en punto de entrega' : 'Entrega a domicilio')),
                modalidad_postal: svcCode === 'pickup_point' ? 'SUCURSAL' : 'DOMICILIO',
                logistic_type: lt,
                precio_final_cliente: priceInclTax,
                costo_flete_real_api: priceInclTax,
                desglose_montos: {
                    price_shipment: Number(opt.amounts?.price_shipment || 0),
                    price_insurance: Number(opt.amounts?.price_insurance || 0),
                    price_neto: Number(opt.amounts?.price || 0),
                    price_incl_tax: priceInclTax
                },
                plazo_min_dias: minD,
                plazo_max_dias: maxD,
                plazo_label: plazoLabel,
                fecha_estimada: opt.delivery_time?.estimated_delivery || null,
                tags: Array.isArray(opt.tags) ? opt.tags : [],
                pickup_points: pickupPoints
            });
        }

        opciones.sort((a, b) => a.precio_final_cliente - b.precio_final_cliente);

        return {
            ok: true,
            origen_cotizacion: desdeCache ? 'API_ZIPNOVA_V2_CACHE' : 'API_ZIPNOVA_V2',
            origin_resolved: data?.origin || null,
            destination_resolved: data?.destination || null,
            opciones
        };
    },

    async listarPuntosRetiro(ctx = {}) {
        if (!this.estaApiConfigurada()) {
            return { ok: false, motivo: 'Credenciales ZIPNOVA no configuradas', puntos: [] };
        }
        const qs = new URLSearchParams();
        if (ctx.lat && ctx.lng) {
            qs.set('lat', String(ctx.lat));
            qs.set('lng', String(ctx.lng));
        } else {
            qs.set('state', String(ctx.provincia_nombre || 'Buenos Aires'));
            qs.set('city', String(ctx.localidad_nombre || 'La Plata'));
        }
        if (ctx.logistic_type) qs.set('logistic_type', String(ctx.logistic_type));
        if (ctx.carrier_id) qs.set('carrier_id', String(ctx.carrier_id));

        const resp = await fetch(`${this._baseUrl()}/locations?${qs.toString()}`, {
            method: 'GET',
            headers: this._headers(),
            signal: AbortSignal.timeout(8000)
        });
        const data = await resp.json().catch(() => []);
        if (!resp.ok) throw new Error(data?.message || `Zipnova locations HTTP ${resp.status}`);
        const puntos = (Array.isArray(data) ? data : []).map(l => ({
            nombre: l.name,
            carrier_id: String(l.carrier?.id || ''),
            carrier_nombre: l.carrier?.name || '',
            logistic_type: l.default_logistic_type || '',
            direccion: `${l.address?.street || ''} ${l.address?.street_number || ''}`.trim(),
            localidad: l.address?.city || '',
            provincia: l.address?.state || '',
            max_weight_g: l.restrictions?.max_package_weight || null,
            open_hours: l.open_hours || []
        }));
        return { ok: true, puntos };
    },

    async imponerEnvio(orden = {}) {
        if (Boolean(orden?.es_simulacion)) {
            const pidNum = Number(orden.pedido_id || Date.now());
            const opNorm = normalizarCodigoOperador(orden.operador_postal || orden.carrier_id_externo || 'CORREO_ARGENTINO');
            return {
                ok: true,
                simulated: true,
                simulated_sandbox: true,
                modo_imposicion: 'SIMULADO_SANDBOX',
                proveedor_api: 'ZIPNOVA',
                id_externo_carrier: `SIM-CARRIER-ZN-${pidNum}`,
                operador_postal: opNorm,
                numero_tracking: `SIMPAQ${String(pidNum).padStart(7, '0')}AR`,
                url_tracking_carrier: null,
                costo_flete_lamda: Number(orden.costo_flete_esperado || orden.costo_envio_cotizado_api || 0),
                estado_envio: 'DESPACHADO_SIMULADO',
                contenido_declarado: sanitizarDescripcionContenidoPostal(orden.contenido_declarado)
            };
        }
        if (!this.estaApiConfigurada()) {
            return {
                ok: false,
                requiere_modo_manual_o_csv: true,
                mensaje: 'Cargá las credenciales ZIPNOVA_* o usá despacho manual/CSV.'
            };
        }

        const contenidoSeguro = sanitizarDescripcionContenidoPostal(orden.contenido_declarado);
        const modPostal = String(orden.modalidad_postal || 'DOMICILIO').toUpperCase();
        const esSucursal = modPostal === 'SUCURSAL';
        const logisticType = String(orden.logistic_type_externo || 'carrier_dropoff').toLowerCase();
        const serviceType = String(orden.service_type_externo || (esSucursal ? 'pickup_point' : 'standard_delivery')).toLowerCase();
        const carrierId = orden.carrier_id_externo ? Number(orden.carrier_id_externo) : undefined;
        const costoEsperado = Math.round(Number(orden.costo_flete_esperado || orden.costo_envio_cotizado_api || 0));

        const body = {
            account_id: Number(process.env.ZIPNOVA_ACCOUNT_ID),
            origin_id: Number(process.env.ZIPNOVA_ORIGIN_ID),
            external_id: String(orden.codigo_pedido || `PED-${orden.pedido_id}`),
            declared_value: Math.max(500, Math.round(Number(orden.valor_declarado || 1000))),
            logistic_type: logisticType,
            service_type: serviceType,
            ...(carrierId ? { carrier_id: carrierId } : {}),
            items: [
                {
                    sku: String(orden.codigo_pedido || 'PACK-ALIMENTOS'),
                    weight: Math.max(100, Math.round(Number(orden.peso_gramos || 500))),
                    height: Math.max(1, Math.round(Number(orden.alto_cm || 10))),
                    width: Math.max(1, Math.round(Number(orden.ancho_cm || 20))),
                    length: Math.max(1, Math.round(Number(orden.largo_cm || 20))),
                    description: contenidoSeguro,
                    classification_id: 1,
                    quantity: 1,
                    price: Math.max(500, Math.round(Number(orden.valor_declarado || 1000)))
                }
            ],
            destination: {
                name: String(orden.destinatario_nombre || '').trim(),
                document: String(orden.destinatario_dni || '').replace(/\D+/g, ''),
                email: String(orden.email_contacto || 'notificaciones@tiendanodo.local').trim(),
                phone: String(orden.telefono || '').trim(),
                zipcode: String(orden.cp_destino || '').replace(/\D+/g, ''),
                city: String(orden.localidad_nombre || '').trim(),
                state: String(orden.provincia_nombre || '').trim(),
                ...(esSucursal
                    ? { point_id: Number(orden.sucursal_codigo) || String(orden.sucursal_codigo || '') }
                    : {
                        street: String(orden.calle || '').trim(),
                        street_number: String(orden.altura || 'S/N').trim(),
                        street_extras: [orden.piso_depto, orden.referencias_domicilio].filter(Boolean).join(' · ').slice(0, 120) || undefined
                    })
            }
        };

        if (esModoLaboratorioPaqueteria()) {
            const pidNum = Number(orden.pedido_id || Date.now());
            const idSim = `LAB-ZN-${pidNum}`;
            const guiaSim = `LABZN${String(pidNum).padStart(7, '0')}AR`;
            const opNorm = normalizarCodigoOperador(orden.operador_postal || carrierId || 'CORREO_ARGENTINO');
            return {
                ok: true,
                modo_imposicion: 'API_SIMULADO_LAB',
                proveedor_api: 'ZIPNOVA',
                id_externo_carrier: idSim,
                operador_postal: opNorm,
                numero_tracking: guiaSim,
                url_tracking_carrier: this.construirUrlTracking(guiaSim, opNorm),
                costo_flete_lamda: costoEsperado,
                estado_envio: 'PENDIENTE_ROTULO',
                contenido_declarado: contenidoSeguro,
                payload_validado: body
            };
        }

        const resp = await fetch(`${this._baseUrl()}/shipments`, {
            method: 'POST',
            headers: this._headers(),
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10000)
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            throw new Error(data.message || JSON.stringify(data.errors || {}) || `Zipnova POST /shipments HTTP ${resp.status}`);
        }

        const idExterno = String(data.id || data.shipment?.id || '');
        const guia = limpiarGuiaTracking(data.tracking_number || data.delivery_id || data.external_tracking_number || '');
        const priceReal = Math.round(Number(
            data.amounts?.price_incl_tax ??
            data.price_incl_tax ??
            costoEsperado
        ));
        const opReal = normalizarCodigoOperador(data.carrier?.id || data.carrier?.name || orden.operador_postal || 'CORREO_ARGENTINO');

        return {
            ok: true,
            modo_imposicion: 'API',
            proveedor_api: 'ZIPNOVA',
            id_externo_carrier: idExterno,
            operador_postal: opReal,
            numero_tracking: guia || idExterno,
            url_tracking_carrier: data.tracking_url || this.construirUrlTracking(guia || idExterno, opReal),
            costo_flete_lamda: priceReal,
            estado_envio: String(data.status || 'PENDIENTE_ROTULO').toUpperCase(),
            contenido_declarado: contenidoSeguro,
            raw: data
        };
    },

    async obtenerRotulo(idExterno = '', formatoPreferido = 'zpl', meta = {}) {
        const sid = String(idExterno || '').trim();
        if (!sid) throw new Error('Falta id_externo_carrier para descargar rótulo.');
        const pref = String(formatoPreferido || 'zpl').trim().toLowerCase() === 'pdf' ? 'pdf' : 'zpl';

        if (sid.startsWith('LAB-ZN-')) {
            if (pref === 'pdf') {
                const pdfStub = '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n';
                return {
                    ok: true,
                    formato: 'PDF',
                    mime: 'application/pdf',
                    pdf_base64: Buffer.from(pdfStub, 'utf8').toString('base64'),
                    simulado_lab: true
                };
            }
            const marca = String(meta.nombre_marca || 'TIENDA NODO').toUpperCase().slice(0, 28);
            const dest = String(meta.destinatario_nombre || 'DESTINATARIO').toUpperCase().slice(0, 32);
            const loc = `${String(meta.localidad_nombre || '')} (${String(meta.cp_destino || '')})`.slice(0, 36);
            const trk = String(meta.numero_tracking || sid);
            const zplSim = [
                '^XA',
                '^PW812^LL1218^CI28',
                `^FO30,30^A0N,38,38^FD${marca} - ROTULO LAB ZIPNOVA^FS`,
                `^FO30,85^A0N,28,28^FDREMITENTE: LA PLATA (CP 1900)^FS`,
                `^FO30,130^GB750,3,3^FS`,
                `^FO30,155^A0N,34,34^FDDEST: ${dest}^FS`,
                `^FO30,205^A0N,30,30^FDLOC: ${loc}^FS`,
                `^FO30,250^A0N,26,26^FDCONTENIDO: ALIMENTOS SECOS ENVASADOS^FS`,
                `^FO50,320^BY3^BCN,130,Y,N,N^FD${trk}^FS`,
                '^XZ'
            ].join('\n');
            return {
                ok: true,
                formato: 'ZPL',
                mime: 'application/x-zpl',
                zpl: zplSim,
                simulado_lab: true
            };
        }

        const intentarFormato = async (fmt) => {
            const url = `${this._baseUrl()}/shipments/${encodeURIComponent(sid)}/documentation?what=label&format=${fmt}`;
            const resp = await fetch(url, {
                method: 'GET',
                headers: {
                    Authorization: this._headers().Authorization,
                    Accept: fmt === 'pdf' ? 'application/pdf, application/json' : 'text/plain, application/json'
                },
                signal: AbortSignal.timeout(9000)
            });
            if (!resp.ok) return { ok: false, status: resp.status };
            const ct = String(resp.headers.get('content-type') || '').toLowerCase();
            if (ct.includes('application/json')) {
                const j = await resp.json().catch(() => ({}));
                if (fmt === 'zpl' && typeof j.body === 'string' && j.body.includes('^XA')) {
                    return { ok: true, formato: 'ZPL', mime: 'application/x-zpl', zpl: j.body };
                }
                if (fmt === 'pdf' && typeof j.body === 'string') {
                    return { ok: true, formato: 'PDF', mime: 'application/pdf', pdf_base64: j.body };
                }
                if (j.url) {
                    const rFile = await fetch(j.url, { signal: AbortSignal.timeout(9000) });
                    if (rFile.ok) {
                        const buf = Buffer.from(await rFile.arrayBuffer());
                        if (fmt === 'zpl' && buf.toString('utf8').includes('^XA')) {
                            return { ok: true, formato: 'ZPL', mime: 'application/x-zpl', zpl: buf.toString('utf8') };
                        }
                        if (fmt === 'pdf') {
                            return { ok: true, formato: 'PDF', mime: 'application/pdf', pdf_base64: buf.toString('base64') };
                        }
                    }
                }
                return { ok: false, status: 422 };
            }
            const buf = Buffer.from(await resp.arrayBuffer());
            if (fmt === 'zpl') {
                const txt = buf.toString('utf8');
                if (txt.includes('^XA') && txt.includes('^XZ')) {
                    return { ok: true, formato: 'ZPL', mime: 'application/x-zpl', zpl: txt };
                }
                return { ok: false, status: 422 };
            }
            return { ok: true, formato: 'PDF', mime: 'application/pdf', pdf_base64: buf.toString('base64') };
        };

        if (pref === 'zpl') {
            const resZpl = await intentarFormato('zpl').catch(() => ({ ok: false }));
            if (resZpl.ok) return resZpl;
        }
        const resPdf = await intentarFormato('pdf');
        if (resPdf.ok) return resPdf;
        throw new Error(`No se pudo obtener rótulo ZPL ni PDF para el envío ${sid} (posiblemente aún en generación).`);
    },

    async consultarTracking(idExterno = '') {
        const sid = String(idExterno || '').trim();
        if (!sid) throw new Error('Falta identificador del envío.');
        if (!this.estaApiConfigurada() || sid.startsWith('LAB-ZN-')) {
            return {
                ok: true,
                modo: sid.startsWith('LAB-ZN-') ? 'API_SIMULADO_LAB' : 'LINK_EXTERNO',
                id_externo_carrier: sid,
                eventos: []
            };
        }
        const resp = await fetch(`${this._baseUrl()}/shipments/${encodeURIComponent(sid)}`, {
            method: 'GET',
            headers: this._headers(),
            signal: AbortSignal.timeout(7000)
        });
        const data = await resp.json().catch(() => ({}));
        return {
            ok: resp.ok,
            modo: 'API_ZIPNOVA_V2',
            id_externo_carrier: sid,
            numero_tracking: limpiarGuiaTracking(data.tracking_number || ''),
            status: data.status || null,
            eventos: data
        };
    },

    procesarWebhook(body = {}) {
        const topic = String(body.topic || body.event || 'status').trim().toLowerCase();
        const data = (body.data && typeof body.data === 'object') ? body.data : body;
        const shipmentId = String(data.shipment_id || data.id || '').trim();
        const externalId = String(data.external_id || data.reference || '').trim().replace(/^#+/, '');
        const statusRaw = String(data.status || data.new_status || '').trim().toLowerCase();
        const subStatus = data.sub_status ? String(data.sub_status).trim().toLowerCase() : null;
        const trackingNumber = limpiarGuiaTracking(data.tracking_number || data.delivery_id || '');
        const updatedAt = String(data.updated_at || body.updated_at || body.timestamp || '').trim();
        const carrierId = data.carrier_id || data.carrier?.id || '';
        const operadorPostal = carrierId ? normalizarCodigoOperador(carrierId) : null;

        const keyMaterial = ['zipnova', topic, shipmentId, externalId, statusRaw, trackingNumber, updatedAt].join('|');
        const eventKey = crypto.createHash('sha256').update(keyMaterial).digest('hex');

        let estadoEnvioLamda = null;
        let hitoTracking = null;
        let documentationReady = false;

        if (statusRaw === 'documentation_ready' || statusRaw === 'ready_to_ship') {
            estadoEnvioLamda = 'DOCUMENTACION_LISTA';
            documentationReady = statusRaw === 'documentation_ready' || Boolean(trackingNumber);
        } else if (['shipped', 'in_transit', 'in_transit_to_crossdock', 'out_for_delivery', 'dispatched'].includes(statusRaw)) {
            estadoEnvioLamda = 'EN_TRANSITO';
            hitoTracking = 4;
        } else if (statusRaw === 'delivered') {
            estadoEnvioLamda = 'ENTREGADO';
            hitoTracking = 6;
        } else if (['cancelled', 'canceled', 'returned', 'failed', 'delivery_failed', 'rejected'].includes(statusRaw)) {
            estadoEnvioLamda = 'INCIDENCIA_CORREO';
        }

        return {
            proveedor_api: 'ZIPNOVA',
            topic,
            action: String(body.action || 'update').trim().toLowerCase(),
            event_key: eventKey,
            shipment_id: shipmentId,
            external_id: externalId,
            status_raw: statusRaw,
            sub_status: subStatus,
            tracking_number: trackingNumber,
            operador_postal: operadorPostal,
            url_tracking_carrier: data.tracking_url || (trackingNumber ? this.construirUrlTracking(trackingNumber, operadorPostal) : null),
            documentation_ready: documentationReady,
            estado_envio_lamda: estadoEnvioLamda,
            hito_tracking: hitoTracking,
            updated_at: updatedAt || new Date().toISOString(),
            raw: body
        };
    }
};

// ============================================================================
// ADAPTER 1: CORREO ARGENTINO (PAQ.AR API + FALLBACK ZONAL / CSV / MANUAL)
// ============================================================================
const correoArgentinoPaqarAdapter = {
    codigo: 'CORREO_ARGENTINO',
    nombre: 'Correo Argentino',

    estaApiConfigurada() {
        return Boolean(
            String(process.env.PAQAR_API_KEY || '').trim() &&
            String(process.env.PAQAR_AGREEMENT || '').trim()
        );
    },

    validarGuia(numeroTracking = '') {
        const guia = limpiarGuiaTracking(numeroTracking);
        if (!guia || guia.length < 5 || guia.length > 44) {
            return {
                ok: false,
                guia,
                error: 'Ingresá un número de seguimiento válido de Correo Argentino (ej. CP987654321AR o código de barras e-Paq).'
            };
        }
        const esFormatoS10 = /^[A-Z]{2}\d{9}AR$/.test(guia);
        const esEpaqNumerico = /^\d{14,26}$/.test(guia);
        const esAlfanumerico = /^[A-Z0-9-]{5,44}$/.test(guia);
        if (!esFormatoS10 && !esEpaqNumerico && !esAlfanumerico) {
            return {
                ok: false,
                guia,
                error: 'La guía de Correo Argentino contiene caracteres inválidos.'
            };
        }
        return {
            ok: true,
            guia,
            formato_detectado: esFormatoS10 ? 'T&T_AR' : (esEpaqNumerico ? 'EPAQ_BARCODE' : 'ALFANUMERICO')
        };
    },

    construirUrlTracking(numeroTracking = '') {
        const guia = limpiarGuiaTracking(numeroTracking);
        if (!guia) return '';
        return `https://www.correoargentino.com.ar/formularios/e-commerce?id=${encodeURIComponent(guia)}`;
    },

    async cotizar(params = {}, fallbackCotizadorZonal = null) {
        if (!this.estaApiConfigurada()) {
            if (typeof fallbackCotizadorZonal === 'function') {
                return {
                    ok: true,
                    origen_cotizacion: 'TARIFARIO_ZONAL_CONFIGURADO',
                    ...(await fallbackCotizadorZonal(params))
                };
            }
            return { ok: false, modo_fallback: 'TARIFARIO_ZONAL_CONFIGURADO', motivo: 'Credenciales PAQAR no configuradas' };
        }

        const baseUrl = String(process.env.PAQAR_BASE_URL || 'https://api.correoargentino.com.ar/paqar/v1').replace(/\/+$/, '');
        try {
            const resp = await fetch(`${baseUrl}/rates`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Apikey ${process.env.PAQAR_API_KEY}`,
                    agreement: String(process.env.PAQAR_AGREEMENT)
                },
                body: JSON.stringify({
                    postalCodeOrigin: String(params.cp_origen || '1900'),
                    postalCodeDestination: String(params.cp_destino || ''),
                    deliveredType: params.modalidad_postal === 'SUCURSAL' ? 'S' : 'D',
                    dimensions: {
                        weight: Math.max(100, Number(params.peso_gramos || 500)),
                        height: Number(params.alto_cm || 12),
                        width: Number(params.ancho_cm || 20),
                        depth: Number(params.largo_cm || 25)
                    }
                }),
                signal: AbortSignal.timeout(5500)
            });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const data = await resp.json();
            return { ok: true, origen_cotizacion: 'API_PAQAR', respuesta: data };
        } catch (err) {
            if (typeof fallbackCotizadorZonal === 'function') {
                return {
                    ok: true,
                    origen_cotizacion: 'TARIFARIO_ZONAL_FALLBACK',
                    advertencia_api: err.message,
                    ...(await fallbackCotizadorZonal(params))
                };
            }
            return { ok: false, modo_fallback: 'TARIFARIO_ZONAL_FALLBACK', error: err.message };
        }
    },

    async cotizarOpcionesEnvio(ctx = {}, fallbackZonalFn = null) {
        if (!this.estaApiConfigurada()) {
            const fb = typeof fallbackZonalFn === 'function' ? await fallbackZonalFn(ctx) : {};
            return {
                ok: true,
                origen_cotizacion: 'TARIFARIO_ZONAL_CONFIGURADO',
                opciones: normalizarOpcionesDesdeTarifarioZonal(fb, ctx),
                zonal: fb
            };
        }
        const r = await this.cotizar(ctx, fallbackZonalFn);
        if (r.origen_cotizacion === 'API_PAQAR' && r.respuesta) {
            const p = Math.round(Number(r.respuesta?.rates?.[0]?.price || r.respuesta?.price || 0));
            const fb = typeof fallbackZonalFn === 'function' ? await fallbackZonalFn(ctx) : {};
            const opts = normalizarOpcionesDesdeTarifarioZonal(fb, ctx);
            if (p > 0 && opts.length > 0) {
                opts[0].precio_final_cliente = p;
                opts[0].costo_flete_real_api = p;
                opts[0].proveedor_api = 'PAQAR_DIRECTO';
            }
            return { ok: true, origen_cotizacion: 'API_PAQAR', opciones: opts, zonal: fb };
        }
        return {
            ok: true,
            origen_cotizacion: r.origen_cotizacion || 'TARIFARIO_ZONAL_FALLBACK',
            advertencia_api: r.advertencia_api || r.error || null,
            opciones: normalizarOpcionesDesdeTarifarioZonal(r, ctx),
            zonal: r
        };
    },

    async crearPreimposicion(orden = {}) {
        if (Boolean(orden?.es_simulacion)) {
            const pidNum = Number(orden.pedido_id || Date.now());
            return {
                ok: true,
                simulated: true,
                simulated_sandbox: true,
                modo_imposicion: 'SIMULADO_SANDBOX',
                proveedor_api: 'PAQAR_DIRECTO',
                id_externo_carrier: `SIM-CARRIER-PAQ-${pidNum}`,
                operador_postal: 'CORREO_ARGENTINO',
                numero_tracking: `SIMPAQ${String(pidNum).padStart(7, '0')}AR`,
                url_tracking_carrier: null,
                costo_flete_lamda: Number(orden.costo_flete_esperado || orden.costo_envio_cotizado_api || 0),
                estado_envio: 'DESPACHADO_SIMULADO'
            };
        }
        if (!this.estaApiConfigurada()) {
            return {
                ok: false,
                requiere_modo_manual_o_csv: true,
                mensaje: 'Conector Paq.ar listo; cargá PAQAR_API_KEY y PAQAR_AGREEMENT o usá Exportar CSV Preimposición.'
            };
        }
        const baseUrl = String(process.env.PAQAR_BASE_URL || 'https://api.correoargentino.com.ar/paqar/v1').replace(/\/+$/, '');
        const resp = await fetch(`${baseUrl}/orders`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Apikey ${process.env.PAQAR_API_KEY}`,
                agreement: String(process.env.PAQAR_AGREEMENT)
            },
            body: JSON.stringify(orden),
            signal: AbortSignal.timeout(8000)
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            throw new Error(data.message || `Error Paq.ar HTTP ${resp.status}`);
        }
        const guia = limpiarGuiaTracking(data.trackingNumber || data.id || '');
        return {
            ok: true,
            modo_imposicion: 'API',
            proveedor_api: 'PAQAR_DIRECTO',
            id_externo_carrier: guia,
            operador_postal: 'CORREO_ARGENTINO',
            numero_tracking: guia,
            url_tracking_carrier: this.construirUrlTracking(guia),
            raw: data
        };
    },

    async imponerEnvio(orden = {}) {
        return this.crearPreimposicion(orden);
    },

    async obtenerRotulo(numeroTracking = '') {
        if (!this.estaApiConfigurada()) {
            return { ok: false, requiere_modo_manual_o_csv: true };
        }
        const baseUrl = String(process.env.PAQAR_BASE_URL || 'https://api.correoargentino.com.ar/paqar/v1').replace(/\/+$/, '');
        const resp = await fetch(`${baseUrl}/labels?trackingNumber=${encodeURIComponent(limpiarGuiaTracking(numeroTracking))}`, {
            headers: {
                Authorization: `Apikey ${process.env.PAQAR_API_KEY}`,
                agreement: String(process.env.PAQAR_AGREEMENT)
            },
            signal: AbortSignal.timeout(8000)
        });
        if (!resp.ok) throw new Error(`Error obteniendo rótulo Paq.ar HTTP ${resp.status}`);
        const data = await resp.json();
        return { ok: true, formato: 'PDF', pdf_base64: data?.label || '', mime: 'application/pdf', rotulo: data };
    },

    async consultarTracking(numeroTracking = '') {
        const guia = limpiarGuiaTracking(numeroTracking);
        if (!this.estaApiConfigurada()) {
            return {
                ok: true,
                modo: 'LINK_EXTERNO',
                numero_tracking: guia,
                url_tracking_carrier: this.construirUrlTracking(guia)
            };
        }
        const baseUrl = String(process.env.PAQAR_BASE_URL || 'https://api.correoargentino.com.ar/paqar/v1').replace(/\/+$/, '');
        const resp = await fetch(`${baseUrl}/tracking?trackingNumber=${encodeURIComponent(guia)}`, {
            headers: {
                Authorization: `Apikey ${process.env.PAQAR_API_KEY}`,
                agreement: String(process.env.PAQAR_AGREEMENT)
            },
            signal: AbortSignal.timeout(6000)
        });
        const data = await resp.json().catch(() => ({}));
        return {
            ok: resp.ok,
            modo: 'API_PAQAR',
            numero_tracking: guia,
            url_tracking_carrier: this.construirUrlTracking(guia),
            eventos: data
        };
    }
};

// ============================================================================
// ADAPTER 2: ANDREANI DIRECTO (API V2 + FALLBACK ZONAL / CSV / MANUAL)
// ============================================================================
const andreaniAdapter = {
    codigo: 'ANDREANI',
    nombre: 'Andreani',

    estaApiConfigurada() {
        return Boolean(
            String(process.env.ANDREANI_USER || '').trim() &&
            String(process.env.ANDREANI_PASSWORD || '').trim() &&
            String(process.env.ANDREANI_CONTRATO || '').trim()
        );
    },

    validarGuia(numeroTracking = '') {
        const guia = limpiarGuiaTracking(numeroTracking);
        if (!guia || guia.length < 5 || guia.length > 40 || !/^[A-Z0-9-]+$/.test(guia)) {
            return {
                ok: false,
                guia,
                error: 'Ingresá un número de envío válido de Andreani (ej. 360001234567890).'
            };
        }
        return {
            ok: true,
            guia,
            formato_detectado: /^\d{15}$/.test(guia) ? 'ANDREANI_15D' : 'ALFANUMERICO'
        };
    },

    construirUrlTracking(numeroTracking = '') {
        const guia = limpiarGuiaTracking(numeroTracking);
        if (!guia) return '';
        return `https://www.andreani.com/#!/informacionEnvio/${encodeURIComponent(guia)}`;
    },

    async _obtenerTokenAndreani() {
        const baseUrl = String(process.env.ANDREANI_BASE_URL || 'https://apis.andreani.com').replace(/\/+$/, '');
        const creds = Buffer.from(`${process.env.ANDREANI_USER}:${process.env.ANDREANI_PASSWORD}`).toString('base64');
        const resp = await fetch(`${baseUrl}/login`, {
            headers: { Authorization: `Basic ${creds}` },
            signal: AbortSignal.timeout(5500)
        });
        if (!resp.ok) throw new Error(`Login Andreani HTTP ${resp.status}`);
        return resp.headers.get('x-authorization-token') || '';
    },

    async cotizar(params = {}, fallbackCotizadorZonal = null) {
        if (!this.estaApiConfigurada()) {
            if (typeof fallbackCotizadorZonal === 'function') {
                return {
                    ok: true,
                    origen_cotizacion: 'TARIFARIO_ZONAL_CONFIGURADO',
                    ...(await fallbackCotizadorZonal(params))
                };
            }
            return { ok: false, modo_fallback: 'TARIFARIO_ZONAL_CONFIGURADO', motivo: 'Credenciales ANDREANI no configuradas' };
        }
        try {
            const baseUrl = String(process.env.ANDREANI_BASE_URL || 'https://apis.andreani.com').replace(/\/+$/, '');
            const qs = new URLSearchParams({
                cpDestino: String(params.cp_destino || ''),
                contrato: String(process.env.ANDREANI_CONTRATO || ''),
                cliente: String(process.env.ANDREANI_CLIENTE || ''),
                'bultos[0][kilos]': String(Math.max(0.2, Number(params.peso_gramos || 500) / 1000)),
                'bultos[0][valorDeclarado]': String(Math.max(0, Number(params.valor_declarado || 0)))
            });
            const resp = await fetch(`${baseUrl}/v1/tarifas?${qs.toString()}`, {
                signal: AbortSignal.timeout(5500)
            });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const data = await resp.json();
            return { ok: true, origen_cotizacion: 'API_ANDREANI', respuesta: data };
        } catch (err) {
            if (typeof fallbackCotizadorZonal === 'function') {
                return {
                    ok: true,
                    origen_cotizacion: 'TARIFARIO_ZONAL_FALLBACK',
                    advertencia_api: err.message,
                    ...(await fallbackCotizadorZonal(params))
                };
            }
            return { ok: false, modo_fallback: 'TARIFARIO_ZONAL_FALLBACK', error: err.message };
        }
    },

    async cotizarOpcionesEnvio(ctx = {}, fallbackZonalFn = null) {
        const r = await this.cotizar(ctx, fallbackZonalFn);
        if (r.origen_cotizacion === 'API_ANDREANI' && r.respuesta) {
            const tarifaTotal = Math.round(Number(r.respuesta?.tarifaConIva?.total || r.respuesta?.tarifaSinIva?.total || 0));
            const fb = typeof fallbackZonalFn === 'function' ? await fallbackZonalFn(ctx) : {};
            const opts = normalizarOpcionesDesdeTarifarioZonal(fb, ctx).map(o => ({
                ...o,
                proveedor_api: 'ANDREANI_DIRECTO',
                carrier_id: 'ANDREANI',
                carrier_nombre: 'Andreani',
                operador_postal: 'ANDREANI',
                ...(tarifaTotal > 0 ? { precio_final_cliente: tarifaTotal, costo_flete_real_api: tarifaTotal } : {})
            }));
            return { ok: true, origen_cotizacion: 'API_ANDREANI', opciones: opts, zonal: fb };
        }
        return {
            ok: true,
            origen_cotizacion: r.origen_cotizacion || 'TARIFARIO_ZONAL_FALLBACK',
            advertencia_api: r.advertencia_api || r.error || null,
            opciones: normalizarOpcionesDesdeTarifarioZonal(r, ctx),
            zonal: r
        };
    },

    async crearEnvio(orden = {}) {
        if (Boolean(orden?.es_simulacion)) {
            const pidNum = Number(orden.pedido_id || Date.now());
            return {
                ok: true,
                simulated: true,
                simulated_sandbox: true,
                modo_imposicion: 'SIMULADO_SANDBOX',
                proveedor_api: 'ANDREANI_DIRECTO',
                id_externo_carrier: `SIM-CARRIER-AND-${pidNum}`,
                operador_postal: 'ANDREANI',
                numero_tracking: `SIMPAQ${String(pidNum).padStart(7, '0')}AR`,
                url_tracking_carrier: null,
                costo_flete_lamda: Number(orden.costo_flete_esperado || orden.costo_envio_cotizado_api || 0),
                estado_envio: 'DESPACHADO_SIMULADO'
            };
        }
        if (!this.estaApiConfigurada()) {
            return {
                ok: false,
                requiere_modo_manual_o_csv: true,
                mensaje: 'Conector Andreani listo; cargá ANDREANI_USER, ANDREANI_PASSWORD y ANDREANI_CONTRATO o usá Exportar CSV Preimposición.'
            };
        }
        const baseUrl = String(process.env.ANDREANI_BASE_URL || 'https://apis.andreani.com').replace(/\/+$/, '');
        const token = await this._obtenerTokenAndreani();
        const resp = await fetch(`${baseUrl}/v2/ordenes-de-envio`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-authorization-token': token
            },
            body: JSON.stringify(orden),
            signal: AbortSignal.timeout(8000)
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.mensaje || `Error Andreani HTTP ${resp.status}`);
        const guia = limpiarGuiaTracking(data?.bultos?.[0]?.numeroDeEnvio || data?.numeroDeEnvio || '');
        return {
            ok: true,
            modo_imposicion: 'API',
            proveedor_api: 'ANDREANI_DIRECTO',
            id_externo_carrier: guia,
            operador_postal: 'ANDREANI',
            numero_tracking: guia,
            url_tracking_carrier: this.construirUrlTracking(guia),
            raw: data
        };
    },

    async imponerEnvio(orden = {}) {
        return this.crearEnvio(orden);
    },

    async obtenerRotuloZpl(numeroTracking = '') {
        if (!this.estaApiConfigurada()) {
            return { ok: false, requiere_modo_manual_o_csv: true };
        }
        const baseUrl = String(process.env.ANDREANI_BASE_URL || 'https://apis.andreani.com').replace(/\/+$/, '');
        const token = await this._obtenerTokenAndreani();
        const guia = limpiarGuiaTracking(numeroTracking);
        const resp = await fetch(`${baseUrl}/v2/ordenes-de-envio/${encodeURIComponent(guia)}/etiquetas?tipo=zpl`, {
            headers: { 'x-authorization-token': token },
            signal: AbortSignal.timeout(8000)
        });
        if (!resp.ok) throw new Error(`Error rótulo ZPL Andreani HTTP ${resp.status}`);
        const zpl = await resp.text();
        return { ok: true, formato: 'ZPL', mime: 'application/x-zpl', zpl };
    },

    async obtenerRotulo(numeroTracking = '') {
        return this.obtenerRotuloZpl(numeroTracking);
    },

    async consultarTracking(numeroTracking = '') {
        const guia = limpiarGuiaTracking(numeroTracking);
        if (!this.estaApiConfigurada()) {
            return {
                ok: true,
                modo: 'LINK_EXTERNO',
                numero_tracking: guia,
                url_tracking_carrier: this.construirUrlTracking(guia)
            };
        }
        const baseUrl = String(process.env.ANDREANI_BASE_URL || 'https://apis.andreani.com').replace(/\/+$/, '');
        const token = await this._obtenerTokenAndreani();
        const resp = await fetch(`${baseUrl}/v1/envios/${encodeURIComponent(guia)}/trazas`, {
            headers: { 'x-authorization-token': token },
            signal: AbortSignal.timeout(6000)
        });
        const data = await resp.json().catch(() => ({}));
        return {
            ok: resp.ok,
            modo: 'API_ANDREANI',
            numero_tracking: guia,
            url_tracking_carrier: this.construirUrlTracking(guia),
            eventos: data
        };
    }
};

const andreaniDirectoAdapter = andreaniAdapter;

// ============================================================================
// ADAPTERS COMPLEMENTARIOS: OCA, VIA CARGO Y TRANSPORTE / TARIFARIO MANUAL
// ============================================================================
const ocaAdapter = {
    codigo: 'OCA',
    nombre: 'OCA',
    estaApiConfigurada() { return false; },
    validarGuia(numeroTracking = '') {
        const guia = limpiarGuiaTracking(numeroTracking);
        if (!guia || guia.length < 5 || guia.length > 44) {
            return { ok: false, guia, error: 'Ingresá un número de guía válido de OCA.' };
        }
        return { ok: true, guia, formato_detectado: 'OCA' };
    },
    construirUrlTracking(numeroTracking = '') {
        const guia = limpiarGuiaTracking(numeroTracking);
        return guia ? 'https://www1.oca.com.ar/OcaEpak/' : '';
    }
};

const viaCargoAdapter = {
    codigo: 'VIA_CARGO',
    nombre: 'Vía Cargo',
    estaApiConfigurada() { return false; },
    validarGuia(numeroTracking = '') {
        const guia = limpiarGuiaTracking(numeroTracking);
        if (!guia || guia.length < 4 || guia.length > 40) {
            return { ok: false, guia, error: 'Ingresá un número de guía válido de Vía Cargo.' };
        }
        return { ok: true, guia, formato_detectado: 'VIA_CARGO' };
    },
    construirUrlTracking(numeroTracking = '') {
        const guia = limpiarGuiaTracking(numeroTracking);
        return guia ? `https://viacargo.com.ar/seguimiento?guia=${encodeURIComponent(guia)}` : '';
    }
};

const otroManualAdapter = {
    codigo: 'OTRO',
    nombre: 'Transporte / Correo',
    estaApiConfigurada() { return false; },
    validarGuia(numeroTracking = '') {
        const guia = limpiarGuiaTracking(numeroTracking);
        if (!guia || guia.length < 3 || guia.length > 50) {
            return { ok: false, guia, error: 'Ingresá el número de guía o comprobante de despacho.' };
        }
        return { ok: true, guia, formato_detectado: 'MANUAL' };
    },
    construirUrlTracking() { return ''; }
};

const manualTarifarioAdapter = {
    codigo: 'MANUAL_TARIFARIO',
    nombre: 'Tarifario Zonal LAMDA',
    estaApiConfigurada() { return true; },
    async cotizarOpcionesEnvio(ctx = {}, fallbackZonalFn = null) {
        const zonal = typeof fallbackZonalFn === 'function' ? await fallbackZonalFn(ctx) : {};
        return {
            ok: Boolean(zonal?.ok),
            origen_cotizacion: 'TARIFARIO_ZONAL_CONFIGURADO',
            opciones: normalizarOpcionesDesdeTarifarioZonal(zonal, ctx),
            zonal
        };
    }
};

const ADAPTERS_POR_OPERADOR = {
    CORREO_ARGENTINO: correoArgentinoPaqarAdapter,
    ANDREANI: andreaniAdapter,
    OCA: ocaAdapter,
    VIA_CARGO: viaCargoAdapter,
    OTRO: otroManualAdapter
};

function obtenerAdapterOperador(operadorRaw = '') {
    const cod = normalizarCodigoOperador(operadorRaw);
    return ADAPTERS_POR_OPERADOR[cod] || otroManualAdapter;
}

function obtenerAdapterProveedorApi(proveedorApiRaw = '') {
    const p = String(proveedorApiRaw || '').trim().toUpperCase();
    if (p === 'ZIPNOVA') return zipnovaV2Adapter;
    if (p === 'ANDREANI_DIRECTO' || p === 'ANDREANI') return andreaniDirectoAdapter;
    if (p === 'PAQAR_DIRECTO' || p === 'CORREO_ARGENTINO') return correoArgentinoPaqarAdapter;
    return manualTarifarioAdapter;
}

// ============================================================================
// ORQUESTADOR AGNÓSTICO (SIN VENDOR LOCK-IN)
// ============================================================================
async function cotizarOpcionesEnvio(ctx = {}, fallbackZonalFn = null) {
    const proveedor = String(ctx.config_paqueteria?.proveedor_api || ctx.proveedor_api || 'MANUAL_TARIFARIO').trim().toUpperCase();
    const adapter = obtenerAdapterProveedorApi(proveedor);

    if (proveedor !== 'MANUAL_TARIFARIO' && adapter.estaApiConfigurada()) {
        try {
            const resApi = await adapter.cotizarOpcionesEnvio(ctx, fallbackZonalFn);
            if (resApi && resApi.ok && Array.isArray(resApi.opciones) && resApi.opciones.length > 0) {
                return resApi;
            }
            const fb = typeof fallbackZonalFn === 'function' ? await fallbackZonalFn(ctx) : {};
            return {
                ok: Boolean(fb?.ok),
                origen_cotizacion: 'TARIFARIO_ZONAL_FALLBACK',
                advertencia_api: resApi?.motivo || 'Sin opciones elegibles devueltas por el proveedor API.',
                opciones: normalizarOpcionesDesdeTarifarioZonal(fb, ctx),
                zonal: fb
            };
        } catch (err) {
            const fb = typeof fallbackZonalFn === 'function' ? await fallbackZonalFn(ctx) : {};
            return {
                ok: Boolean(fb?.ok),
                origen_cotizacion: 'TARIFARIO_ZONAL_FALLBACK',
                advertencia_api: err.message,
                opciones: normalizarOpcionesDesdeTarifarioZonal(fb, ctx),
                zonal: fb
            };
        }
    }

    const zonal = typeof fallbackZonalFn === 'function' ? await fallbackZonalFn(ctx) : {};
    return {
        ok: Boolean(zonal?.ok),
        origen_cotizacion: proveedor === 'MANUAL_TARIFARIO' ? 'TARIFARIO_ZONAL_CONFIGURADO' : 'TARIFARIO_ZONAL_FALLBACK',
        advertencia_api: proveedor !== 'MANUAL_TARIFARIO' ? `Credenciales de ${proveedor} no configuradas.` : null,
        opciones: normalizarOpcionesDesdeTarifarioZonal(zonal, ctx),
        zonal
    };
}

async function listarPuntosRetiro(ctx = {}) {
    const proveedor = String(ctx.proveedor_api || ctx.config_paqueteria?.proveedor_api || 'ZIPNOVA').trim().toUpperCase();
    const adapter = obtenerAdapterProveedorApi(proveedor);
    if (typeof adapter.listarPuntosRetiro === 'function') {
        return adapter.listarPuntosRetiro(ctx);
    }
    return { ok: false, motivo: 'El proveedor seleccionado no soporta listado de puntos.', puntos: [] };
}

async function imponerEnvio(proveedorApiRaw = 'ZIPNOVA', orden = {}) {
    if (Boolean(orden?.es_simulacion)) {
        const pidNum = Number(orden.pedido_id || Date.now());
        const provUp = String(proveedorApiRaw || 'SANDBOX').trim().toUpperCase();
        const opNorm = normalizarCodigoOperador(orden.operador_postal || (provUp.includes('ANDREANI') ? 'ANDREANI' : 'CORREO_ARGENTINO'));
        return {
            ok: true,
            simulated: true,
            simulated_sandbox: true,
            modo_imposicion: 'SIMULADO_SANDBOX',
            proveedor_api: provUp,
            id_externo_carrier: `SIM-CARRIER-${pidNum}`,
            operador_postal: opNorm,
            numero_tracking: `SIMPAQ${String(pidNum).padStart(7, '0')}AR`,
            url_tracking_carrier: null,
            costo_flete_lamda: Number(orden.costo_flete_esperado || orden.costo_envio_cotizado_api || 0),
            estado_envio: 'DESPACHADO_SIMULADO'
        };
    }
    const adapter = obtenerAdapterProveedorApi(proveedorApiRaw);
    if (typeof adapter.imponerEnvio !== 'function') {
        throw new Error(`El proveedor ${proveedorApiRaw} no soporta imposición automática por API.`);
    }
    return adapter.imponerEnvio(orden);
}

async function obtenerRotulo(proveedorApiRaw = 'ZIPNOVA', idExterno = '', formatoPreferido = 'zpl', meta = {}) {
    const adapter = obtenerAdapterProveedorApi(proveedorApiRaw);
    if (typeof adapter.obtenerRotulo !== 'function') {
        throw new Error(`El proveedor ${proveedorApiRaw} no soporta descarga automática de rótulos.`);
    }
    return adapter.obtenerRotulo(idExterno, formatoPreferido, meta);
}

async function consultarTracking(proveedorApiRaw = 'CORREO_ARGENTINO', idExternoOGuia = '') {
    const p = String(proveedorApiRaw || '').trim().toUpperCase();
    if (p === 'ZIPNOVA') return zipnovaV2Adapter.consultarTracking(idExternoOGuia);
    const adapter = obtenerAdapterOperador(p);
    if (typeof adapter.consultarTracking === 'function') {
        return adapter.consultarTracking(idExternoOGuia);
    }
    return {
        ok: true,
        modo: 'LINK_EXTERNO',
        numero_tracking: limpiarGuiaTracking(idExternoOGuia),
        url_tracking_carrier: adapter.construirUrlTracking(idExternoOGuia)
    };
}

function procesarWebhook(proveedorRaw = 'zipnova', payload = {}) {
    const p = String(proveedorRaw || '').trim().toLowerCase();
    if (p === 'zipnova') {
        return zipnovaV2Adapter.procesarWebhook(payload);
    }
    throw new Error(`Webhook no implementado para proveedor: ${proveedorRaw}`);
}

/**
 * Valida la guía ingresada/escaneada y construye automáticamente la URL oficial
 * del operador postal (respetando una URL personalizada si el operador la especificó).
 */
function resolverGuiaYUrlCarrier({ operador_postal = '', numero_tracking = '', url_tracking_carrier = '' } = {}) {
    const guia = limpiarGuiaTracking(numero_tracking);
    const operadorEfectivo = operador_postal
        ? normalizarCodigoOperador(operador_postal)
        : detectarOperadorPorFormatoGuia(guia, 'CORREO_ARGENTINO');
    const adapter = obtenerAdapterOperador(operadorEfectivo);
    const val = adapter.validarGuia ? adapter.validarGuia(guia) : otroManualAdapter.validarGuia(guia);
    if (!val.ok) {
        throw new Error(val.error || 'Número de guía inválido.');
    }

    const urlManual = String(url_tracking_carrier || '').trim();
    const urlFinal = operadorEfectivo === 'LOGISTICA_LOCAL_LAMDA'
        ? ''
        : (/^https?:\/\//i.test(urlManual)
            ? urlManual
            : (adapter.construirUrlTracking ? adapter.construirUrlTracking(val.guia) : ''));

    return {
        operador_postal: operadorEfectivo,
        operador_postal_label: obtenerNombreOperador(operadorEfectivo),
        numero_tracking: val.guia,
        formato_detectado: val.formato_detectado,
        url_tracking_carrier: urlFinal || null,
        api_configurada: Boolean(adapter.estaApiConfigurada && adapter.estaApiConfigurada())
    };
}

function escaparCeldaCsv(valor) {
    const limpio = String(valor ?? '')
        .replace(/[\r\n]+/g, ' ')
        .replace(/;/g, ',')
        .trim();
    if (limpio.includes('"')) {
        return `"${limpio.replace(/"/g, '""')}"`;
    }
    return limpio;
}

/**
 * Genera el archivo CSV de Preimposición Masiva (UTF-8 con BOM + delimitador `;`).
 */
function generarCsvPreimposicionMasiva(ordenes = []) {
    const encabezados = [
        'referencia_orden',
        'marca_remitente',
        'operador_postal',
        'modalidad',
        'destinatario_nombre',
        'destinatario_dni',
        'calle',
        'altura',
        'piso_depto',
        'codigo_postal',
        'localidad',
        'provincia',
        'provincia_codigo',
        'telefono',
        'email',
        'peso_gramos',
        'valor_declarado',
        'sucursal_destino',
        'referencias_domicilio'
    ];

    const filas = [encabezados.join(';')];

    for (const ord of (ordenes || [])) {
        const ep = ord.envio_postal || ord || {};
        const codPed = String(ord.codigo_pedido || ep.codigo_pedido || ord.id || '').trim().replace(/^#+/, '');
        const refOrden = codPed.startsWith('PED-') ? `#${codPed}` : `#PED-${codPed}`;
        const modPostal = String(ep.modalidad_postal || (String(ord.modalidad_entrega || '').includes('SUCURSAL') ? 'SUCURSAL' : 'DOMICILIO')).toUpperCase();
        const telLimpio = String(ord.vecino_telefono || ep.telefono || '').replace(/[^\d+]/g, '');
        const dniLimpio = String(ep.destinatario_dni || ord.destinatario_dni || '').replace(/\D+/g, '');
        const pesoGramos = Math.max(100, Math.round(Number(ep.peso_gramos || ord.peso_gramos || 500)));
        const valorDecl = Math.max(0, Math.round(Number(ep.valor_declarado || ord.subtotal_productos_vecino || ord.total_vecino || 0)));

        const celdas = [
            refOrden,
            ord.nombre_marca || ep.nombre_marca || '',
            normalizarCodigoOperador(ep.operador_postal || 'CORREO_ARGENTINO'),
            modPostal === 'SUCURSAL' ? 'SUCURSAL' : 'DOMICILIO',
            ep.destinatario_nombre || ord.vecino_nombre || '',
            dniLimpio,
            modPostal === 'SUCURSAL' ? '' : (ep.calle || ''),
            modPostal === 'SUCURSAL' ? '' : (ep.altura || 'S/N'),
            modPostal === 'SUCURSAL' ? '' : (ep.piso_depto || ''),
            String(ep.cp_destino || '').replace(/\D+/g, ''),
            ep.localidad_nombre || '',
            ep.provincia_nombre || '',
            ep.provincia_codigo || '',
            telLimpio,
            ep.email_contacto || ord.vecino_email || '',
            pesoGramos,
            valorDecl,
            modPostal === 'SUCURSAL' ? (ep.sucursal_nombre || ep.sucursal_codigo || '') : '',
            ep.referencias_domicilio || ord.entrecalles_referencia || ''
        ].map(escaparCeldaCsv);

        filas.push(celdas.join(';'));
    }

    return '\uFEFF' + filas.join('\r\n') + '\r\n';
}

function obtenerEstadoConectoresPaqueteria() {
    return {
        ZIPNOVA: {
            codigo: 'ZIPNOVA',
            nombre: zipnovaV2Adapter.nombre,
            modo_activo: zipnovaV2Adapter.estaApiConfigurada()
                ? (esModoLaboratorioPaqueteria() ? 'API_COTIZAR_LAB_SIMULADO' : 'API')
                : 'MANUAL_CSV',
            api_configurada: zipnovaV2Adapter.estaApiConfigurada(),
            origin_id: process.env.ZIPNOVA_ORIGIN_ID ? Number(process.env.ZIPNOVA_ORIGIN_ID) : null,
            modo_laboratorio_imposicion_simulada: esModoLaboratorioPaqueteria()
        },
        CORREO_ARGENTINO: {
            codigo: 'CORREO_ARGENTINO',
            nombre: correoArgentinoPaqarAdapter.nombre,
            modo_activo: correoArgentinoPaqarAdapter.estaApiConfigurada() ? 'API' : 'MANUAL_CSV',
            api_configurada: correoArgentinoPaqarAdapter.estaApiConfigurada()
        },
        ANDREANI: {
            codigo: 'ANDREANI',
            nombre: andreaniAdapter.nombre,
            modo_activo: andreaniAdapter.estaApiConfigurada() ? 'API' : 'MANUAL_CSV',
            api_configurada: andreaniAdapter.estaApiConfigurada()
        },
        VIA_CARGO: {
            codigo: 'VIA_CARGO',
            nombre: viaCargoAdapter.nombre,
            modo_activo: 'MANUAL_CSV',
            api_configurada: false
        }
    };
}

module.exports = {
    CONTENIDO_DECLARADO_DEFAULT,
    OPERADORES_META,
    zipnovaV2Adapter,
    correoArgentinoPaqarAdapter,
    andreaniAdapter,
    andreaniDirectoAdapter,
    ocaAdapter,
    viaCargoAdapter,
    manualTarifarioAdapter,
    normalizarCodigoOperador,
    obtenerNombreOperador,
    limpiarGuiaTracking,
    detectarOperadorPorFormatoGuia,
    sanitizarDescripcionContenidoPostal,
    esDestinoMisiones,
    esModoLaboratorioPaqueteria,
    validarTokenWebhook,
    obtenerAdapterOperador,
    obtenerAdapterProveedorApi,
    cotizarOpcionesEnvio,
    listarPuntosRetiro,
    imponerEnvio,
    obtenerRotulo,
    consultarTracking,
    procesarWebhook,
    resolverGuiaYUrlCarrier,
    generarCsvPreimposicionMasiva,
    obtenerEstadoConectoresPaqueteria
};
