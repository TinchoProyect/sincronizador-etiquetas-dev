(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        const GeoPoligonoHelper = require('./geoPoligonoHelper');
        module.exports = factory(GeoPoligonoHelper);
    } else {
        root.CoberturaBarrialHelper = factory(root.GeoPoligonoHelper);
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (GeoHelper) {
    'use strict';

    /**
     * Contrato Declarativo y Evaluador Geométrico Isomórfico `CoberturaBarrial v2`.
     * Soporta Zona Base (Polígono/Radio), Corredores / Rutas de paso (hasta 3 polilíneas con buffer),
     * y 2° Anillo opcional con cargo/bonificación.
     * Compartido bit-a-bit entre Backend Node.js (`:3002`), `/tienda`, `/gestor` y `/centro-nodos`.
     */
    const VERSION = 2;
    const MIN_VERTICES = 3;
    const MAX_VERTICES = 60;
    const MIN_RADIO_M = 150;
    const MAX_RADIO_M = 50000;
    const MAX_CORREDORES = 3;
    const MIN_WAYPOINTS_CORREDOR = 2;
    const MAX_WAYPOINTS_CORREDOR = 40;
    const MIN_ANCHO_CORREDOR_M = 100;
    const MAX_ANCHO_CORREDOR_M = 2500;
    const DEFAULT_ANCHO_CORREDOR_M = 300;
    const DEFAULT_RADIO_COORDINACION_FUERA_ZONA_METROS = 25000;
    const METROS_POR_LAT = 111320;

    function clampRadioCoordinacionMetros(raw, fallback = DEFAULT_RADIO_COORDINACION_FUERA_ZONA_METROS) {
        if (raw === null || raw === undefined || raw === '') return fallback;
        const n = Math.round(Number(raw));
        if (!Number.isFinite(n) || n <= 0) return fallback;
        return Math.max(1000, Math.min(100000, n));
    }

    function clampRadioMetros(raw, fallback = 1200) {
        if (raw === null || raw === undefined || raw === '') return fallback;
        const n = Math.round(Number(raw));
        if (!Number.isFinite(n) || n <= 0) return fallback;
        return Math.max(MIN_RADIO_M, Math.min(MAX_RADIO_M, n));
    }

    function clampAnchoCorredorMetros(raw, fallback = DEFAULT_ANCHO_CORREDOR_M) {
        if (raw === null || raw === undefined || raw === '') return fallback;
        const n = Math.round(Number(raw));
        if (!Number.isFinite(n) || n <= 0) return fallback;
        return Math.max(MIN_ANCHO_CORREDOR_M, Math.min(MAX_ANCHO_CORREDOR_M, n));
    }

    function normalizarWaypointsCorredor(raw) {
        let arr = raw;
        if (typeof raw === 'string') {
            try { arr = JSON.parse(raw); } catch (_) { arr = []; }
        }
        if (!Array.isArray(arr)) return [];
        const salida = [];
        for (const item of arr) {
            if (salida.length >= MAX_WAYPOINTS_CORREDOR) break;
            const p = GeoHelper.normalizarPunto(item);
            if (!p) continue;
            const prev = salida[salida.length - 1];
            if (prev && Math.abs(prev.lat - p.lat) < 1e-8 && Math.abs(prev.lng - p.lng) < 1e-8) {
                continue;
            }
            salida.push(p);
        }
        return salida;
    }

    function normalizarPoligonoEditable(raw) {
        let arr = raw;
        if (typeof raw === 'string') {
            try { arr = JSON.parse(raw); } catch (_) { arr = []; }
        }
        if (!Array.isArray(arr)) return [];
        const salida = [];
        for (const item of arr) {
            if (salida.length >= MAX_VERTICES) break;
            const p = GeoHelper.normalizarPunto(item);
            if (!p) continue;
            const prev = salida[salida.length - 1];
            if (prev && Math.abs(prev.lat - p.lat) < 1e-8 && Math.abs(prev.lng - p.lng) < 1e-8) {
                continue;
            }
            salida.push(p);
        }
        if (salida.length >= 3) {
            const primero = salida[0];
            const ultimo = salida[salida.length - 1];
            if (Math.abs(primero.lat - ultimo.lat) < 1e-8 && Math.abs(primero.lng - ultimo.lng) < 1e-8) {
                salida.pop();
            }
        }
        return salida;
    }

    function obtenerCentroFallbackNodo(nodoFallback = {}) {
        const pt = GeoHelper.normalizarPunto({
            lat: nodoFallback?.latitud ?? nodoFallback?.zona_centro_lat ?? nodoFallback?.lat,
            lng: nodoFallback?.longitud ?? nodoFallback?.zona_centro_lng ?? nodoFallback?.lng
        });
        return pt || { lat: -35.002103, lng: -58.005906 };
    }

    function crearPoligonoMoldeCircular(centroLat, centroLng, radioMetros = 1000, lados = 8) {
        const centro = GeoHelper.normalizarPunto({ lat: centroLat, lng: centroLng }) || { lat: -35.002103, lng: -58.005906 };
        const radio = clampRadioMetros(radioMetros, 1000);
        const nLados = Math.max(3, Math.min(MAX_VERTICES, Math.round(Number(lados) || 8)));
        const metrosPorLng = Math.max(20000, METROS_POR_LAT * Math.cos((centro.lat * Math.PI) / 180));
        const pts = [];
        for (let i = 0; i < nLados; i++) {
            const ang = (2 * Math.PI * i) / nLados - Math.PI / 8;
            const lat = centro.lat + (radio * Math.sin(ang)) / METROS_POR_LAT;
            const lng = centro.lng + (radio * Math.cos(ang)) / metrosPorLng;
            const pNorm = GeoHelper.normalizarPunto({ lat, lng });
            if (pNorm) pts.push(pNorm);
        }
        return GeoHelper.normalizarPoligono(pts);
    }

    function normalizarZonaGeografica(rawZona = {}, opciones = {}) {
        const src = (rawZona && typeof rawZona === 'object' && !Array.isArray(rawZona)) ? rawZona : {};
        const esExtendida = Boolean(opciones.esExtendida);
        const colorDefault = esExtendida ? '#f59e0b' : '#16a34a';
        const nombreDefault = esExtendida
            ? 'Alrededores'
            : (String(opciones.barrioNombre || '').trim() || 'Zona barrial');

        const tipoRaw = String(src.tipo || (esExtendida ? 'RADIO' : 'POLIGONO')).trim().toUpperCase();
        const tipo = tipoRaw === 'RADIO' ? 'RADIO' : 'POLIGONO';

        let rawPoligono = src.poligono;
        if (typeof rawPoligono === 'string') {
            try { rawPoligono = JSON.parse(rawPoligono); } catch (_) { rawPoligono = []; }
        }
        const poligono = normalizarPoligonoEditable(rawPoligono);

        const bboxCalc = poligono.length >= MIN_VERTICES
            ? GeoHelper.calcularBboxYCentroide(poligono)
            : null;
        const bbox = bboxCalc && bboxCalc.bbox_min_lat !== null
            ? {
                bbox_min_lat: bboxCalc.bbox_min_lat,
                bbox_max_lat: bboxCalc.bbox_max_lat,
                bbox_min_lng: bboxCalc.bbox_min_lng,
                bbox_max_lng: bboxCalc.bbox_max_lng
            }
            : null;

        const centroExplicit = GeoHelper.normalizarPunto(src.centro || (src.centro_lat !== undefined ? { lat: src.centro_lat, lng: src.centro_lng } : null));
        const centroidePoly = (bboxCalc && bboxCalc.centroide_lat !== null)
            ? GeoHelper.normalizarPunto({ lat: bboxCalc.centroide_lat, lng: bboxCalc.centroide_lng })
            : null;
        const centroFallback = GeoHelper.normalizarPunto(opciones.centroFallback) || null;
        const centro = centroExplicit || centroidePoly || centroFallback;

        const radioDefault = esExtendida ? 3500 : 1200;
        const radioMetros = clampRadioMetros(src.radio_metros, radioDefault);

        const colorRaw = String(src.color || '').trim();
        const color = /^#[0-9a-f]{6}$/i.test(colorRaw) ? colorRaw : colorDefault;

        const geometriaValida = tipo === 'POLIGONO'
            ? poligono.length >= MIN_VERTICES
            : Boolean(centro && Number.isFinite(radioMetros) && radioMetros >= MIN_RADIO_M && radioMetros <= MAX_RADIO_M);

        const baseObj = {
            nombre: String(src.nombre || '').trim().slice(0, 80) || nombreDefault,
            tipo,
            poligono,
            bbox,
            centro,
            radio_metros: radioMetros,
            color,
            geometria_valida: geometriaValida
        };

        if (esExtendida) {
            const cargoRaw = Number(src.cargo ?? 0);
            const cargo = (Number.isFinite(cargoRaw) && cargoRaw >= 0) ? Number(cargoRaw.toFixed(2)) : 0;
            const bonifRaw = src.bonificado_desde_monto;
            const bonifNum = (bonifRaw === null || bonifRaw === undefined || bonifRaw === '') ? null : Number(bonifRaw);
            const bonificadoDesdeMonto = (bonifNum !== null && Number.isFinite(bonifNum) && bonifNum > 0)
                ? Number(bonifNum.toFixed(2))
                : null;
            return {
                activa: Boolean(src.activa),
                ...baseObj,
                cargo,
                bonificado_desde_monto: bonificadoDesdeMonto
            };
        }

        return baseObj;
    }

    function normalizarCorredorRuta(rawCor = {}, idx = 0) {
        const src = (rawCor && typeof rawCor === 'object' && !Array.isArray(rawCor)) ? rawCor : {};
        const rawId = String(src.id || `cor_${idx + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
        const id = rawId || `cor_${idx + 1}`;
        const activa = src.activa !== false;
        const nombre = String(src.nombre || '').trim().slice(0, 80) || `Ruta de paso ${idx + 1}`;
        const waypoints = normalizarWaypointsCorredor(src.waypoints);
        const anchoMetros = clampAnchoCorredorMetros(src.ancho_metros, DEFAULT_ANCHO_CORREDOR_M);
        const bbox = waypoints.length >= MIN_WAYPOINTS_CORREDOR
            ? GeoHelper.calcularBboxPolilineaConBuffer(waypoints, anchoMetros)
            : null;
        const tarifaModo = String(src.tarifa_modo || 'BASE').trim().toUpperCase() === 'CARGO_PROPIO'
            ? 'CARGO_PROPIO'
            : 'BASE';
        const cargoRaw = Number(src.cargo ?? 0);
        const cargo = tarifaModo === 'CARGO_PROPIO' && Number.isFinite(cargoRaw) && cargoRaw >= 0
            ? Number(cargoRaw.toFixed(2))
            : 0;
        const bonifRaw = src.bonificado_desde_monto;
        const bonifNum = (bonifRaw === null || bonifRaw === undefined || bonifRaw === '') ? null : Number(bonifRaw);
        const bonificadoDesdeMonto = (tarifaModo === 'CARGO_PROPIO' && bonifNum !== null && Number.isFinite(bonifNum) && bonifNum > 0)
            ? Number(bonifNum.toFixed(2))
            : null;
        const colorRaw = String(src.color || '').trim();
        const color = /^#[0-9a-f]{6}$/i.test(colorRaw) ? colorRaw : '#0284c7';
        const geometriaValida = waypoints.length >= MIN_WAYPOINTS_CORREDOR;

        return {
            id,
            activa,
            nombre,
            waypoints,
            ancho_metros: anchoMetros,
            bbox,
            tarifa_modo: tarifaModo,
            cargo,
            bonificado_desde_monto: bonificadoDesdeMonto,
            color,
            geometria_valida: geometriaValida
        };
    }

    function normalizarConfigEnvioBarrial(raw = {}, nodoFallback = {}) {
        let src = raw;
        if (typeof raw === 'string') {
            try { src = JSON.parse(raw); } catch (_) { src = {}; }
        }
        src = (src && typeof src === 'object' && !Array.isArray(src)) ? src : {};

        const centroNodo = obtenerCentroFallbackNodo(nodoFallback);
        const barrioNombre = String(nodoFallback?.barrio_zona || '').trim();

        const zonaBase = normalizarZonaGeografica(src.zona_base || {}, {
            esExtendida: false,
            barrioNombre,
            centroFallback: centroNodo
        });
        let rawCorredores = src.corredores_ruta;
        if (typeof rawCorredores === 'string') {
            try { rawCorredores = JSON.parse(rawCorredores); } catch (_) { rawCorredores = []; }
        }
        const corredoresRuta = Array.isArray(rawCorredores)
            ? rawCorredores.slice(0, MAX_CORREDORES).map((c, idx) => normalizarCorredorRuta(c, idx))
            : [];
        const zonaExtendida = normalizarZonaGeografica(src.zona_extendida || {}, {
            esExtendida: true,
            barrioNombre,
            centroFallback: zonaBase.centro || centroNodo
        });

        const activo = Boolean(src.activo);
        const tieneCorredorActivoValido = corredoresRuta.some(c => c.activa && c.geometria_valida);
        const coberturaEfectivaActiva = Boolean(activo && (zonaBase.geometria_valida || tieneCorredorActivoValido));

        return {
            version: VERSION,
            activo,
            cobertura_efectiva_activa: coberturaEfectivaActiva,
            zona_base: zonaBase,
            corredores_ruta: corredoresRuta,
            zona_extendida: zonaExtendida,
            coordinacion_fuera_zona: {
                activo: Boolean(src.coordinacion_fuera_zona?.activo),
                radio_max_metros: clampRadioCoordinacionMetros(
                    src.coordinacion_fuera_zona?.radio_max_metros,
                    DEFAULT_RADIO_COORDINACION_FUERA_ZONA_METROS
                )
            },
            mensaje_fuera_zona: String(src.mensaje_fuera_zona || '').trim().slice(0, 240),
            bloquear_edicion_gestor: Boolean(src.bloquear_edicion_gestor),
            updated_at: src.updated_at || null
        };
    }

    function validarConfigEnvioBarrialParaGuardar(raw = {}, nodoFallback = {}) {
        const cfg = normalizarConfigEnvioBarrial(raw, nodoFallback);
        const tieneCorredorValido = cfg.corredores_ruta.some(c => c.activa && c.geometria_valida);
        if (cfg.activo && !cfg.zona_base.geometria_valida && !tieneCorredorValido) {
            return {
                ok: false,
                error: cfg.zona_base.tipo === 'POLIGONO'
                    ? 'Marcá al menos 3 vértices en Zona Base (o una Ruta de paso válida) para activar el límite geográfico.'
                    : 'Configurá un centro y radio válido (mínimo 150 metros) para la zona de reparto.',
                config: cfg
            };
        }
        if (cfg.activo && !cfg.zona_base.geometria_valida && cfg.zona_base.tipo === 'POLIGONO' && cfg.zona_base.poligono.length > 0 && cfg.zona_base.poligono.length < MIN_VERTICES) {
            return {
                ok: false,
                error: 'La Zona Base en modo Polígono requiere al menos 3 vértices (o limpiala si querés usar solo Rutas de paso).',
                config: cfg
            };
        }
        for (let i = 0; i < cfg.corredores_ruta.length; i++) {
            const cor = cfg.corredores_ruta[i];
            if (cor.activa && !cor.geometria_valida) {
                return {
                    ok: false,
                    error: `La ruta de paso "${cor.nombre}" necesita al menos 2 puntos sobre el mapa (o desactivala/eliminala).`,
                    config: cfg
                };
            }
            if (cor.tarifa_modo === 'CARGO_PROPIO' && (!Number.isFinite(cor.cargo) || cor.cargo < 0)) {
                return {
                    ok: false,
                    error: `El cargo adicional de la ruta "${cor.nombre}" debe ser mayor o igual a $0.`,
                    config: cfg
                };
            }
        }
        if (cfg.zona_extendida.activa) {
            if (!cfg.activo) {
                return {
                    ok: false,
                    error: 'Para usar un 2° anillo de alrededores primero activá el límite geográfico.',
                    config: cfg
                };
            }
            if (!cfg.zona_extendida.geometria_valida) {
                return {
                    ok: false,
                    error: cfg.zona_extendida.tipo === 'POLIGONO'
                        ? 'El 2° anillo en modo Polígono requiere al menos 3 vértices.'
                        : 'El 2° anillo en modo Radio requiere un centro y radio válido (mínimo 150 m).',
                    config: cfg
                };
            }
            if (!Number.isFinite(cfg.zona_extendida.cargo) || cfg.zona_extendida.cargo < 0) {
                return {
                    ok: false,
                    error: 'El cargo del 2° anillo debe ser mayor o igual a $0.',
                    config: cfg
                };
            }
        }
        return {
            ok: true,
            error: null,
            config: {
                ...cfg,
                updated_at: new Date().toISOString()
            }
        };
    }

    function estaPuntoEnZona(lat, lng, zona) {
        if (!zona || !zona.geometria_valida) return false;
        const pt = GeoHelper.normalizarPunto({ lat, lng });
        if (!pt) return false;
        if (zona.tipo === 'POLIGONO') {
            return GeoHelper.estaPuntoDentroDePoligono(pt.lat, pt.lng, zona.poligono, {
                bbox: zona.bbox || undefined,
                incluirBorde: true
            });
        }
        if (!zona.centro || !Number.isFinite(Number(zona.radio_metros))) return false;
        const dist = GeoHelper.distanciaMetrosHaversine(pt, zona.centro);
        return dist !== null && dist <= Number(zona.radio_metros);
    }

    function estaPuntoEnCorredorRuta(lat, lng, corredor) {
        if (!corredor || !corredor.activa || !corredor.geometria_valida) {
            return { dentro: false, distancia_metros: null };
        }
        const pt = GeoHelper.normalizarPunto({ lat, lng });
        if (!pt) return { dentro: false, distancia_metros: null };
        if (corredor.bbox && !GeoHelper.estaPuntoEnBbox(pt.lat, pt.lng, corredor.bbox)) {
            return { dentro: false, distancia_metros: null };
        }
        const distRes = GeoHelper.distanciaPuntoAPolilineaMetros(pt, corredor.waypoints);
        if (!distRes || !Number.isFinite(distRes.distancia_metros)) {
            return { dentro: false, distancia_metros: null };
        }
        return {
            dentro: distRes.distancia_metros <= Number(corredor.ancho_metros || DEFAULT_ANCHO_CORREDOR_M),
            distancia_metros: distRes.distancia_metros
        };
    }

    function evaluarCoberturaBarrial(latRaw, lngRaw, rawConfig = {}, opciones = {}) {
        const nodoFallback = {
            latitud: opciones.nodoLat,
            longitud: opciones.nodoLng,
            barrio_zona: opciones.barrioNombre
        };
        const cfg = normalizarConfigEnvioBarrial(rawConfig, nodoFallback);
        const cargoBase = Math.max(0, Number(opciones.cargoBase || 0));
        const subtotal = Math.max(0, Number(opciones.subtotalProductos || 0));
        const punto = GeoHelper.normalizarPunto({ lat: latRaw, lng: lngRaw });
        const centroRef = cfg.zona_base.centro || obtenerCentroFallbackNodo(nodoFallback);
        const distCentro = (punto && centroRef)
            ? GeoHelper.distanciaMetrosHaversine(punto, centroRef)
            : null;

        if (!cfg.activo || !cfg.cobertura_efectiva_activa) {
            return {
                restringido: false,
                permitido: true,
                estado: 'SIN_RESTRICCION',
                zona_codigo: 'BASE',
                zona_nombre: cfg.zona_base.nombre || String(opciones.barrioNombre || '').trim() || 'Tu barrio',
                cargo_efectivo: cargoBase,
                bonificado: cargoBase === 0,
                bonificado_desde_monto: null,
                faltante_bonificacion: 0,
                distancia_centro_metros: distCentro,
                mensaje_personalizado: ''
            };
        }

        if (!punto) {
            return {
                restringido: true,
                permitido: false,
                estado: 'SIN_COORDENADAS',
                zona_codigo: 'SIN_PIN',
                zona_nombre: cfg.zona_base.nombre,
                cargo_efectivo: null,
                bonificado: false,
                bonificado_desde_monto: null,
                faltante_bonificacion: 0,
                distancia_centro_metros: null,
                mensaje_personalizado: ''
            };
        }

        if (cfg.zona_base.geometria_valida && estaPuntoEnZona(punto.lat, punto.lng, cfg.zona_base)) {
            return {
                restringido: true,
                permitido: true,
                estado: 'EN_ZONA_BASE',
                zona_codigo: 'BASE',
                zona_nombre: cfg.zona_base.nombre,
                cargo_efectivo: cargoBase,
                bonificado: cargoBase === 0,
                bonificado_desde_monto: null,
                faltante_bonificacion: 0,
                distancia_centro_metros: distCentro,
                mensaje_personalizado: ''
            };
        }

        // 2. Prioridad de corredores / rutas de paso (siempre a favor del comprador)
        let mejorCorredor = null;
        for (const cor of (cfg.corredores_ruta || [])) {
            const evalCor = estaPuntoEnCorredorRuta(punto.lat, punto.lng, cor);
            if (!evalCor.dentro) continue;
            let cargoCor = cargoBase;
            let cargoCorBase = cargoBase;
            let bonifCor = cargoBase === 0;
            let umbralCor = null;
            let faltanteCor = 0;
            if (cor.tarifa_modo === 'CARGO_PROPIO') {
                umbralCor = cor.bonificado_desde_monto;
                cargoCorBase = Math.max(0, Number(cor.cargo || 0));
                bonifCor = Boolean(umbralCor && subtotal >= umbralCor);
                cargoCor = bonifCor ? 0 : cargoCorBase;
                faltanteCor = (umbralCor && !bonifCor)
                    ? Math.max(0, Number((umbralCor - subtotal).toFixed(2)))
                    : 0;
            }
            const cand = {
                corredor_id: cor.id,
                zona_nombre: cor.nombre,
                tarifa_modo: cor.tarifa_modo,
                cargo_efectivo: cargoCor,
                cargo_corredor_base: cargoCorBase,
                bonificado: bonifCor,
                bonificado_desde_monto: umbralCor,
                faltante_bonificacion: faltanteCor,
                distancia_corredor_metros: evalCor.distancia_metros
            };
            if (
                !mejorCorredor ||
                cand.cargo_efectivo < mejorCorredor.cargo_efectivo ||
                (cand.cargo_efectivo === mejorCorredor.cargo_efectivo && cand.distancia_corredor_metros < mejorCorredor.distancia_corredor_metros)
            ) {
                mejorCorredor = cand;
            }
        }
        if (mejorCorredor) {
            return {
                restringido: true,
                permitido: true,
                estado: 'EN_CORREDOR_RUTA',
                zona_codigo: 'CORREDOR',
                ...mejorCorredor,
                distancia_centro_metros: distCentro,
                mensaje_personalizado: ''
            };
        }

        if (cfg.zona_extendida.activa && cfg.zona_extendida.geometria_valida && estaPuntoEnZona(punto.lat, punto.lng, cfg.zona_extendida)) {
            const umbral = cfg.zona_extendida.bonificado_desde_monto;
            const cargoExtBase = Math.max(0, Number(cfg.zona_extendida.cargo || 0));
            const bonificado = Boolean(umbral && subtotal >= umbral);
            const cargoEfectivo = bonificado ? 0 : cargoExtBase;
            const faltante = (umbral && !bonificado)
                ? Math.max(0, Number((umbral - subtotal).toFixed(2)))
                : 0;
            return {
                restringido: true,
                permitido: true,
                estado: 'EN_ZONA_EXTENDIDA',
                zona_codigo: 'EXTENDIDA',
                zona_nombre: cfg.zona_extendida.nombre,
                cargo_efectivo: cargoEfectivo,
                cargo_extendido_base: cargoExtBase,
                bonificado,
                bonificado_desde_monto: umbral,
                faltante_bonificacion: faltante,
                distancia_centro_metros: distCentro,
                mensaje_personalizado: ''
            };
        }

        if (cfg.coordinacion_fuera_zona?.activo) {
            const radioMaxCoord = clampRadioCoordinacionMetros(
                cfg.coordinacion_fuera_zona.radio_max_metros,
                DEFAULT_RADIO_COORDINACION_FUERA_ZONA_METROS
            );
            if (distCentro === null || distCentro <= radioMaxCoord) {
                return {
                    restringido: true,
                    permitido: true,
                    requiere_aprobacion_envio: true,
                    estado: 'COORDINAR_FUERA_ZONA',
                    zona_codigo: 'COORDINAR',
                    zona_nombre: 'Fuera de zona habitual (a coordinar)',
                    cargo_efectivo: 0,
                    bonificado: false,
                    bonificado_desde_monto: null,
                    faltante_bonificacion: 0,
                    distancia_centro_metros: distCentro,
                    radio_coordinacion_metros: radioMaxCoord,
                    mensaje_personalizado: cfg.mensaje_fuera_zona || ''
                };
            }
        }

        return {
            restringido: true,
            permitido: false,
            requiere_aprobacion_envio: false,
            estado: 'FUERA_DE_ZONA',
            zona_codigo: 'FUERA',
            zona_nombre: cfg.zona_base.geometria_valida ? cfg.zona_base.nombre : (cfg.corredores_ruta[0]?.nombre || 'la zona de reparto'),
            cargo_efectivo: null,
            bonificado: false,
            bonificado_desde_monto: null,
            faltante_bonificacion: 0,
            distancia_centro_metros: distCentro,
            mensaje_personalizado: cfg.mensaje_fuera_zona || ''
        };
    }

    function formatearDistanciaHumana(metros) {
        const m = Number(metros);
        if (!Number.isFinite(m) || m < 0) return '';
        if (m < 1000) return `${Math.round(m)} m`;
        return `${(m / 1000).toFixed(1).replace('.', ',')} km`;
    }

    function resumirConfigCoberturaBarrial(rawConfig = {}, nodoFallback = {}) {
        const cfg = normalizarConfigEnvioBarrial(rawConfig, nodoFallback);
        const corTodos = cfg.corredores_ruta || [];
        const corActivos = corTodos.filter(c => c.activa && c.geometria_valida);
        const corConGeometria = corTodos.filter(c => c.geometria_valida);
        const tieneGeomBase = Boolean(cfg.zona_base && cfg.zona_base.geometria_valida);
        const tieneGeomCorredor = corConGeometria.length > 0;
        const tieneGeomExtendida = Boolean(cfg.zona_extendida && cfg.zona_extendida.activa && cfg.zona_extendida.geometria_valida);
        const tieneGeometriaGuardada = Boolean(tieneGeomBase || tieneGeomCorredor || tieneGeomExtendida);

        const descBase = !tieneGeomBase
            ? 'Sin zona base'
            : (cfg.zona_base.tipo === 'POLIGONO'
                ? `Polígono (${cfg.zona_base.poligono.length} vértices)`
                : `Radio (${formatearDistanciaHumana(cfg.zona_base.radio_metros)})`);

        const descCorredoresLista = (cfg.activo && cfg.cobertura_efectiva_activa) ? corActivos : corConGeometria;
        const descCorredores = descCorredoresLista.length > 0
            ? descCorredoresLista.map(c => `${c.nombre} (±${formatearDistanciaHumana(c.ancho_metros)}${c.tarifa_modo === 'CARGO_PROPIO' ? `, +$${Math.round(c.cargo).toLocaleString('es-AR')}` : ''})`).join(' · ')
            : '';

        let descExt = '';
        const mostrarExt = tieneGeomExtendida && (cfg.zona_extendida.activa || (!cfg.activo && !tieneGeomBase && !tieneGeomCorredor));
        if (mostrarExt) {
            const geomExt = cfg.zona_extendida.tipo === 'POLIGONO'
                ? `Polígono (${cfg.zona_extendida.poligono.length} v.)`
                : `Radio (${formatearDistanciaHumana(cfg.zona_extendida.radio_metros)})`;
            const bonifTxt = cfg.zona_extendida.bonificado_desde_monto
                ? ` · gratis desde $${Math.round(cfg.zona_extendida.bonificado_desde_monto).toLocaleString('es-AR')}`
                : '';
            descExt = `${cfg.zona_extendida.nombre}: ${geomExt} · +$${Math.round(cfg.zona_extendida.cargo).toLocaleString('es-AR')}${bonifTxt}`;
        }

        if (!cfg.activo || !cfg.cobertura_efectiva_activa) {
            if (tieneGeometriaGuardada) {
                const partesPausa = [];
                if (tieneGeomBase) partesPausa.push(`${cfg.zona_base.nombre} · ${descBase}`);
                if (corConGeometria.length > 0) partesPausa.push(`${corConGeometria.length} ruta${corConGeometria.length > 1 ? 's' : ''} de paso`);
                if (tieneGeomExtendida && cfg.zona_extendida.activa) partesPausa.push('2° anillo');
                return {
                    activa: false,
                    tiene_geometria_guardada: true,
                    pausada_con_geometria: true,
                    estado_visual: 'PAUSADA',
                    corredores_activos_count: corConGeometria.length,
                    resumen_corto: `${partesPausa.join(' + ')} — límite desactivado`,
                    detalle_base: `${cfg.zona_base.nombre}: ${descBase}`,
                    detalle_corredores: descCorredores,
                    detalle_extendida: descExt
                };
            }
            return {
                activa: false,
                tiene_geometria_guardada: false,
                pausada_con_geometria: false,
                estado_visual: 'SIN_CONFIGURAR',
                corredores_activos_count: 0,
                resumen_corto: 'Sin límite geográfico (entrega barrial abierta)',
                detalle_base: 'Aplica a cualquier dirección con pin GPS válido',
                detalle_corredores: '',
                detalle_extendida: ''
            };
        }

        const partes = [];
        if (tieneGeomBase) partes.push(`${cfg.zona_base.nombre} · ${descBase}`);
        if (corActivos.length > 0) partes.push(`${corActivos.length} ruta${corActivos.length > 1 ? 's' : ''} de paso`);
        if (descExt) partes.push('2° anillo');
        if (cfg.coordinacion_fuera_zona?.activo) {
            partes.push(`coord. fuera de zona hasta ${formatearDistanciaHumana(cfg.coordinacion_fuera_zona.radio_max_metros)}`);
        }
        return {
            activa: true,
            tiene_geometria_guardada: true,
            pausada_con_geometria: false,
            estado_visual: 'ACTIVA',
            corredores_activos_count: corActivos.length,
            resumen_corto: partes.join(' + '),
            detalle_base: `${cfg.zona_base.nombre}: ${descBase}`,
            detalle_corredores: descCorredores,
            detalle_extendida: descExt
        };
    }

    return {
        VERSION,
        MIN_VERTICES,
        MAX_VERTICES,
        MIN_RADIO_M,
        MAX_RADIO_M,
        MAX_CORREDORES,
        MIN_WAYPOINTS_CORREDOR,
        MAX_WAYPOINTS_CORREDOR,
        MIN_ANCHO_CORREDOR_M,
        MAX_ANCHO_CORREDOR_M,
        DEFAULT_ANCHO_CORREDOR_M,
        DEFAULT_RADIO_COORDINACION_FUERA_ZONA_METROS,
        clampRadioMetros,
        clampRadioCoordinacionMetros,
        clampAnchoCorredorMetros,
        crearPoligonoMoldeCircular,
        normalizarZonaGeografica,
        normalizarCorredorRuta,
        normalizarConfigEnvioBarrial,
        validarConfigEnvioBarrialParaGuardar,
        estaPuntoEnZona,
        estaPuntoEnCorredorRuta,
        evaluarCoberturaBarrial,
        formatearDistanciaHumana,
        resumirConfigCoberturaBarrial
    };
}));
