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
     * Contrato Declarativo y Evaluador Geométrico Isomórfico `CoberturaBarrial v1`.
     * Compartido bit-a-bit entre Backend Node.js (`:3002`), `/tienda`, `/gestor` y `/centro-nodos`.
     */
    const VERSION = 1;
    const MIN_VERTICES = 3;
    const MAX_VERTICES = 60;
    const MIN_RADIO_M = 150;
    const MAX_RADIO_M = 50000;
    const METROS_POR_LAT = 111320;

    function clampRadioMetros(raw, fallback = 1200) {
        if (raw === null || raw === undefined || raw === '') return fallback;
        const n = Math.round(Number(raw));
        if (!Number.isFinite(n) || n <= 0) return fallback;
        return Math.max(MIN_RADIO_M, Math.min(MAX_RADIO_M, n));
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
        const recortadoPoligono = Array.isArray(rawPoligono) ? rawPoligono.slice(0, MAX_VERTICES) : [];
        const poligono = GeoHelper.normalizarPoligono(recortadoPoligono);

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
        const zonaExtendida = normalizarZonaGeografica(src.zona_extendida || {}, {
            esExtendida: true,
            barrioNombre,
            centroFallback: zonaBase.centro || centroNodo
        });

        const activo = Boolean(src.activo);
        const coberturaEfectivaActiva = Boolean(activo && zonaBase.geometria_valida);

        return {
            version: VERSION,
            activo,
            cobertura_efectiva_activa: coberturaEfectivaActiva,
            zona_base: zonaBase,
            zona_extendida: zonaExtendida,
            mensaje_fuera_zona: String(src.mensaje_fuera_zona || '').trim().slice(0, 240),
            bloquear_edicion_gestor: Boolean(src.bloquear_edicion_gestor),
            updated_at: src.updated_at || null
        };
    }

    function validarConfigEnvioBarrialParaGuardar(raw = {}, nodoFallback = {}) {
        const cfg = normalizarConfigEnvioBarrial(raw, nodoFallback);
        if (cfg.activo && !cfg.zona_base.geometria_valida) {
            return {
                ok: false,
                error: cfg.zona_base.tipo === 'POLIGONO'
                    ? 'Marcá al menos 3 vértices en el mapa para definir el área de reparto barrial.'
                    : 'Configurá un centro y radio válido (mínimo 150 metros) para la zona de reparto.',
                config: cfg
            };
        }
        if (cfg.zona_extendida.activa) {
            if (!cfg.activo) {
                return {
                    ok: false,
                    error: 'Para usar un 2° anillo de alrededores primero activá el límite geográfico de la Zona Base.',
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

        if (!cfg.activo || !cfg.zona_base.geometria_valida) {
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

        if (estaPuntoEnZona(punto.lat, punto.lng, cfg.zona_base)) {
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

        return {
            restringido: true,
            permitido: false,
            estado: 'FUERA_DE_ZONA',
            zona_codigo: 'FUERA',
            zona_nombre: cfg.zona_base.nombre,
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
        if (!cfg.activo || !cfg.zona_base.geometria_valida) {
            return {
                activa: false,
                resumen_corto: 'Sin límite geográfico (entrega barrial abierta)',
                detalle_base: 'Aplica a cualquier dirección con pin GPS válido',
                detalle_extendida: ''
            };
        }
        const descBase = cfg.zona_base.tipo === 'POLIGONO'
            ? `Polígono (${cfg.zona_base.poligono.length} vértices)`
            : `Radio (${formatearDistanciaHumana(cfg.zona_base.radio_metros)})`;
        let descExt = '';
        if (cfg.zona_extendida.activa && cfg.zona_extendida.geometria_valida) {
            const geomExt = cfg.zona_extendida.tipo === 'POLIGONO'
                ? `Polígono (${cfg.zona_extendida.poligono.length} v.)`
                : `Radio (${formatearDistanciaHumana(cfg.zona_extendida.radio_metros)})`;
            const bonifTxt = cfg.zona_extendida.bonificado_desde_monto
                ? ` · gratis desde $${Math.round(cfg.zona_extendida.bonificado_desde_monto).toLocaleString('es-AR')}`
                : '';
            descExt = `${cfg.zona_extendida.nombre}: ${geomExt} · +$${Math.round(cfg.zona_extendida.cargo).toLocaleString('es-AR')}${bonifTxt}`;
        }
        return {
            activa: true,
            resumen_corto: `${cfg.zona_base.nombre} · ${descBase}${descExt ? ' + 2° anillo' : ''}`,
            detalle_base: `${cfg.zona_base.nombre}: ${descBase}`,
            detalle_extendida: descExt
        };
    }

    return {
        VERSION,
        MIN_VERTICES,
        MAX_VERTICES,
        MIN_RADIO_M,
        MAX_RADIO_M,
        clampRadioMetros,
        crearPoligonoMoldeCircular,
        normalizarZonaGeografica,
        normalizarConfigEnvioBarrial,
        validarConfigEnvioBarrialParaGuardar,
        estaPuntoEnZona,
        evaluarCoberturaBarrial,
        formatearDistanciaHumana,
        resumirConfigCoberturaBarrial
    };
}));
