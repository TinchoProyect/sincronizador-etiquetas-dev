(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.NodosRetiroMapaHelper = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    /**
     * Normaliza y valida un enlace personalizado oficial de Google Maps (solo HTTPS).
     * Evita inyección de esquemas peligrosos o dominios ajenos.
     */
    function normalizarGoogleMapsUrlPersonalizada(raw = '') {
        const s = String(raw || '').trim();
        if (!s) return '';
        try {
            const u = new URL(s);
            if (u.protocol !== 'https:') return '';
            const host = u.hostname.toLowerCase();
            const path = u.pathname || '/';
            const esGoogleMaps =
                ((host === 'google.com' || host === 'www.google.com' || host === 'www.google.com.ar' || host === 'google.com.ar') && /^\/maps(\/|$|\?)/i.test(path)) ||
                host === 'maps.google.com' ||
                host === 'maps.google.com.ar' ||
                host === 'maps.app.goo.gl' ||
                (host === 'goo.gl' && /^\/maps(\/|$)/i.test(path));
            if (!esGoogleMaps) return '';
            return u.toString();
        } catch (_) {
            return '';
        }
    }

    function _parseCoordValida(latRaw, lngRaw) {
        if (latRaw === null || latRaw === undefined || latRaw === '' || lngRaw === null || lngRaw === undefined || lngRaw === '') {
            return null;
        }
        const lat = Number(latRaw);
        const lng = Number(lngRaw);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
        if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) return null;
        return {
            lat: Number(lat.toFixed(8)),
            lng: Number(lng.toFixed(8))
        };
    }

    /**
     * Resuelve las coordenadas GPS del punto de retiro de un nodo.
     */
    function resolverCoordenadasRetiroNodo(nodo = {}) {
        const n = (nodo && typeof nodo === 'object') ? nodo : {};
        const cfg = (n.config_retiro_local && typeof n.config_retiro_local === 'object') ? n.config_retiro_local : {};
        return (
            _parseCoordValida(n.retiro_lat, n.retiro_lng) ||
            _parseCoordValida(cfg.latitud, cfg.longitud) ||
            _parseCoordValida(n.latitud, n.longitud) ||
            _parseCoordValida(n.zona_centro_lat, n.zona_centro_lng) ||
            null
        );
    }

    function _resolverDireccionTextoRetiro(nodo = {}) {
        const n = (nodo && typeof nodo === 'object') ? nodo : {};
        const cfg = (n.config_retiro_local && typeof n.config_retiro_local === 'object') ? n.config_retiro_local : {};
        return String(
            cfg.direccion_completa ||
            n.direccion_retiro ||
            cfg.direccion_corta ||
            ''
        ).trim();
    }

    /**
     * Construye el deep-link universal de navegación GPS ("Cómo llegar") para el punto de retiro.
     * Prioridad 1: `config_retiro_local.google_maps_url` (validada)
     * Prioridad 2: Coordenadas exactas (`destination=LAT,LNG`)
     * Prioridad 3: Dirección textual de retiro
     */
    function construirUrlComoLlegarRetiro(nodo = {}) {
        const n = (nodo && typeof nodo === 'object') ? nodo : {};
        if (n.permitir_retiro_nodo === false) return '';
        const cfg = (n.config_retiro_local && typeof n.config_retiro_local === 'object') ? n.config_retiro_local : {};
        if (cfg.mostrar_mapa_link === false) return '';

        const customUrl = normalizarGoogleMapsUrlPersonalizada(cfg.google_maps_url || '');
        if (customUrl) return customUrl;

        const coords = resolverCoordenadasRetiroNodo(n);
        if (coords) {
            return `https://www.google.com/maps/dir/?api=1&destination=${coords.lat},${coords.lng}`;
        }

        const dir = _resolverDireccionTextoRetiro(n);
        if (dir) {
            return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dir)}`;
        }
        return '';
    }

    /**
     * Construye enlace de visualización del pin del punto de retiro en Google Maps.
     */
    function construirUrlVerMapaRetiro(nodo = {}) {
        const n = (nodo && typeof nodo === 'object') ? nodo : {};
        if (n.permitir_retiro_nodo === false) return '';
        const cfg = (n.config_retiro_local && typeof n.config_retiro_local === 'object') ? n.config_retiro_local : {};
        if (cfg.mostrar_mapa_link === false) return '';

        const customUrl = normalizarGoogleMapsUrlPersonalizada(cfg.google_maps_url || '');
        if (customUrl) return customUrl;

        const coords = resolverCoordenadasRetiroNodo(n);
        if (coords) {
            return `https://www.google.com/maps/search/?api=1&query=${coords.lat},${coords.lng}`;
        }

        const dir = _resolverDireccionTextoRetiro(n);
        if (dir) {
            return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(dir)}`;
        }
        return '';
    }

    /**
     * Construye líneas limpias de retiro en local (punto, horarios y enlace GPS) para mensajes de WhatsApp.
     */
    function construirLineasWhatsappRetiroLocal(nodo = {}) {
        const n = (nodo && typeof nodo === 'object') ? nodo : {};
        if (n.permitir_retiro_nodo === false) return [];
        const cfg = (n.config_retiro_local && typeof n.config_retiro_local === 'object') ? n.config_retiro_local : {};
        const nombrePunto = String(cfg.nombre_punto || n.nombre_marca || 'Punto de retiro').trim();
        const dir = _resolverDireccionTextoRetiro(n) || String(n.barrio_zona || '').trim();
        const horario = String(cfg.horario_resumen || [cfg.dias_atencion, cfg.horario_atencion].filter(Boolean).join(' · ') || '').trim();
        const urlMaps = construirUrlComoLlegarRetiro(n);

        const lineas = [];
        if (nombrePunto || dir) {
            lineas.push(`🏪 Retiro en: *${nombrePunto}*${dir ? ` (${dir})` : ''}`);
        }
        if (horario) {
            lineas.push(`🕒 Horarios: ${horario}`);
        }
        if (urlMaps) {
            lineas.push(`📍 Cómo llegar: ${urlMaps}`);
        }
        return lineas;
    }

    return {
        normalizarGoogleMapsUrlPersonalizada,
        resolverCoordenadasRetiroNodo,
        construirUrlComoLlegarRetiro,
        construirUrlVerMapaRetiro,
        construirLineasWhatsappRetiroLocal
    };
}));
