(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.GeoPoligonoHelper = factory();
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    /**
     * Helper Geométrico Isomórfico (Node.js + Navegador) para Rutas Maestras LAMDA.
     * 100% desacoplado de Contacto Calle (`ProspectosMobileController.js`).
     */

    const METROS_POR_LAT = 111320;
    const RADIO_TIERRA_METROS = 6371000;

    function normalizarPunto(punto) {
        if (!punto) return null;
        let lat;
        let lng;
        if (Array.isArray(punto) && punto.length >= 2) {
            lat = Number(punto[0]);
            lng = Number(punto[1]);
        } else if (typeof punto === 'object') {
            lat = Number(punto.lat ?? punto.latitud);
            lng = Number(punto.lng ?? punto.lon ?? punto.longitud);
        } else {
            return null;
        }
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
        return {
            lat: Number(lat.toFixed(6)),
            lng: Number(lng.toFixed(6))
        };
    }

    function normalizarPoligono(raw) {
        let arr = raw;
        if (typeof raw === 'string') {
            try {
                arr = JSON.parse(raw);
            } catch (_) {
                return [];
            }
        }
        if (!Array.isArray(arr)) return [];

        const limpio = [];
        for (const item of arr) {
            const p = normalizarPunto(item);
            if (!p) continue;
            const prev = limpio[limpio.length - 1];
            if (prev && Math.abs(prev.lat - p.lat) < 1e-8 && Math.abs(prev.lng - p.lng) < 1e-8) {
                continue;
            }
            limpio.push(p);
        }

        if (limpio.length >= 2) {
            const primero = limpio[0];
            const ultimo = limpio[limpio.length - 1];
            if (Math.abs(primero.lat - ultimo.lat) < 1e-8 && Math.abs(primero.lng - ultimo.lng) < 1e-8) {
                limpio.pop();
            }
        }

        return limpio.length >= 3 ? limpio : [];
    }

    function calcularBboxYCentroide(rawPoligono) {
        const poligono = normalizarPoligono(rawPoligono);
        if (poligono.length < 3) {
            return {
                bbox_min_lat: null,
                bbox_max_lat: null,
                bbox_min_lng: null,
                bbox_max_lng: null,
                centroide_lat: null,
                centroide_lng: null
            };
        }

        let minLat = Infinity;
        let maxLat = -Infinity;
        let minLng = Infinity;
        let maxLng = -Infinity;
        let sumLat = 0;
        let sumLng = 0;

        for (const p of poligono) {
            if (p.lat < minLat) minLat = p.lat;
            if (p.lat > maxLat) maxLat = p.lat;
            if (p.lng < minLng) minLng = p.lng;
            if (p.lng > maxLng) maxLng = p.lng;
            sumLat += p.lat;
            sumLng += p.lng;
        }

        // Centroide geométrico (fórmula Shoelace en plano lat/lng) con fallback a promedio
        let areaDoble = 0;
        let cx = 0;
        let cy = 0;
        for (let i = 0; i < poligono.length; i++) {
            const p1 = poligono[i];
            const p2 = poligono[(i + 1) % poligono.length];
            const cross = (p1.lng * p2.lat) - (p2.lng * p1.lat);
            areaDoble += cross;
            cx += (p1.lng + p2.lng) * cross;
            cy += (p1.lat + p2.lat) * cross;
        }

        let centroideLat;
        let centroideLng;
        if (Math.abs(areaDoble) > 1e-12) {
            centroideLng = cx / (3 * areaDoble);
            centroideLat = cy / (3 * areaDoble);
        } else {
            centroideLat = sumLat / poligono.length;
            centroideLng = sumLng / poligono.length;
        }

        return {
            bbox_min_lat: Number(minLat.toFixed(6)),
            bbox_max_lat: Number(maxLat.toFixed(6)),
            bbox_min_lng: Number(minLng.toFixed(6)),
            bbox_max_lng: Number(maxLng.toFixed(6)),
            centroide_lat: Number(centroideLat.toFixed(6)),
            centroide_lng: Number(centroideLng.toFixed(6))
        };
    }

    function estaPuntoEnBbox(lat, lng, bbox, tolerancia = 1e-7) {
        if (!bbox) return true;
        const minLat = Number(bbox.bbox_min_lat ?? bbox.minLat);
        const maxLat = Number(bbox.bbox_max_lat ?? bbox.maxLat);
        const minLng = Number(bbox.bbox_min_lng ?? bbox.minLng);
        const maxLng = Number(bbox.bbox_max_lng ?? bbox.maxLng);
        if (![minLat, maxLat, minLng, maxLng].every(Number.isFinite)) return true;
        return lat >= (minLat - tolerancia) &&
            lat <= (maxLat + tolerancia) &&
            lng >= (minLng - tolerancia) &&
            lng <= (maxLng + tolerancia);
    }

    function estaPuntoEnSegmento(lat, lng, pA, pB, tolerancia = 1e-7) {
        const minLat = Math.min(pA.lat, pB.lat) - tolerancia;
        const maxLat = Math.max(pA.lat, pB.lat) + tolerancia;
        const minLng = Math.min(pA.lng, pB.lng) - tolerancia;
        const maxLng = Math.max(pA.lng, pB.lng) + tolerancia;
        if (lat < minLat || lat > maxLat || lng < minLng || lng > maxLng) {
            return false;
        }

        const dx = pB.lng - pA.lng;
        const dy = pB.lat - pA.lat;
        const lenCuad = dx * dx + dy * dy;
        if (lenCuad <= 1e-18) {
            return Math.hypot(lng - pA.lng, lat - pA.lat) <= tolerancia;
        }

        const areaCruz = Math.abs((lng - pA.lng) * dy - (lat - pA.lat) * dx);
        const distPerp = areaCruz / Math.sqrt(lenCuad);
        return distPerp <= tolerancia;
    }

    /**
     * Evalúa si un punto (lat, lng) cae dentro de un polígono [{lat, lng}, ...].
     * Incluye prefiltro BBox (si se provee) y detección exacta de borde/vértice.
     */
    function estaPuntoDentroDePoligono(latRaw, lngRaw, rawPoligono, opciones = {}) {
        const y = Number(latRaw);
        const x = Number(lngRaw);
        if (!Number.isFinite(y) || !Number.isFinite(x)) return false;
        if (y < -90 || y > 90 || x < -180 || x > 180) return false;

        if (opciones.bbox && !estaPuntoEnBbox(y, x, opciones.bbox)) {
            return false;
        }

        const poligono = normalizarPoligono(rawPoligono);
        if (poligono.length < 3) return false;

        const incluirBorde = opciones.incluirBorde !== false;
        const toleranciaBorde = Number.isFinite(Number(opciones.toleranciaBorde))
            ? Number(opciones.toleranciaBorde)
            : 1e-7;

        let adentro = false;
        for (let i = 0, j = poligono.length - 1; i < poligono.length; j = i++) {
            const pI = poligono[i];
            const pJ = poligono[j];
            if (incluirBorde && estaPuntoEnSegmento(y, x, pJ, pI, toleranciaBorde)) {
                return true;
            }
            const intersecta = ((pI.lat > y) !== (pJ.lat > y)) &&
                (x < (pJ.lng - pI.lng) * (y - pI.lat) / ((pJ.lat - pI.lat) || 1e-12) + pI.lng);
            if (intersecta) adentro = !adentro;
        }
        return adentro;
    }

    /**
     * Genera automáticamente una envolvente poligonal alrededor de una secuencia de waypoints
     * [{lat, lng}, ...] para usarla como corredor inicial editable en el editor PC.
     */
    function generarPoligonoBufferDeCamino(puntosCamino, anchoMetros = 500) {
        if (!Array.isArray(puntosCamino) || puntosCamino.length < 2) return [];
        const puntosLimpios = puntosCamino.map(normalizarPunto).filter(Boolean);
        if (puntosLimpios.length < 2) return [];

        const latMedia = puntosLimpios.reduce((acc, p) => acc + p.lat, 0) / puntosLimpios.length;
        const metrosPorLng = Math.max(20000, METROS_POR_LAT * Math.cos((latMedia * Math.PI) / 180));
        const radio = Math.max(50, Number(anchoMetros) || 500);

        const puntosDensos = [];
        for (let i = 0; i < puntosLimpios.length - 1; i++) {
            const pA = puntosLimpios[i];
            const pB = puntosLimpios[i + 1];
            puntosDensos.push(pA);

            const dx = (pB.lng - pA.lng) * metrosPorLng;
            const dy = (pB.lat - pA.lat) * METROS_POR_LAT;
            const dist = Math.hypot(dx, dy);
            const pasos = Math.min(8, Math.max(1, Math.floor(dist / 650)));
            for (let s = 1; s < pasos; s++) {
                const t = s / pasos;
                puntosDensos.push({
                    lat: pA.lat + (pB.lat - pA.lat) * t,
                    lng: pA.lng + (pB.lng - pA.lng) * t
                });
            }
        }
        puntosDensos.push(puntosLimpios[puntosLimpios.length - 1]);

        const ladoIzq = [];
        const ladoDer = [];

        for (let i = 0; i < puntosDensos.length; i++) {
            let nx = 0;
            let ny = 0;

            if (i > 0) {
                const dx1 = (puntosDensos[i].lng - puntosDensos[i - 1].lng) * metrosPorLng;
                const dy1 = (puntosDensos[i].lat - puntosDensos[i - 1].lat) * METROS_POR_LAT;
                const len1 = Math.hypot(dx1, dy1) || 1;
                nx += -dy1 / len1;
                ny += dx1 / len1;
            }
            if (i < puntosDensos.length - 1) {
                const dx2 = (puntosDensos[i + 1].lng - puntosDensos[i].lng) * metrosPorLng;
                const dy2 = (puntosDensos[i + 1].lat - puntosDensos[i].lat) * METROS_POR_LAT;
                const len2 = Math.hypot(dx2, dy2) || 1;
                nx += -dy2 / len2;
                ny += dx2 / len2;
            }

            const nLen = Math.hypot(nx, ny) || 1;
            nx = (nx / nLen) * radio;
            ny = (ny / nLen) * radio;

            let extX = 0;
            let extY = 0;
            if (i === 0) {
                const dx0 = (puntosDensos[1].lng - puntosDensos[0].lng) * metrosPorLng;
                const dy0 = (puntosDensos[1].lat - puntosDensos[0].lat) * METROS_POR_LAT;
                const l0 = Math.hypot(dx0, dy0) || 1;
                extX = -(dx0 / l0) * (radio * 0.45);
                extY = -(dy0 / l0) * (radio * 0.45);
            } else if (i === puntosDensos.length - 1) {
                const dxN = (puntosDensos[i].lng - puntosDensos[i - 1].lng) * metrosPorLng;
                const dyN = (puntosDensos[i].lat - puntosDensos[i - 1].lat) * METROS_POR_LAT;
                const lN = Math.hypot(dxN, dyN) || 1;
                extX = (dxN / lN) * (radio * 0.45);
                extY = (dyN / lN) * (radio * 0.45);
            }

            ladoIzq.push({
                lat: Number((puntosDensos[i].lat + (ny + extY) / METROS_POR_LAT).toFixed(6)),
                lng: Number((puntosDensos[i].lng + (nx + extX) / metrosPorLng).toFixed(6))
            });
            ladoDer.push({
                lat: Number((puntosDensos[i].lat + (-ny + extY) / METROS_POR_LAT).toFixed(6)),
                lng: Number((puntosDensos[i].lng + (-nx + extX) / metrosPorLng).toFixed(6))
            });
        }

        return normalizarPoligono([...ladoIzq, ...ladoDer.reverse()]);
    }

    function distanciaMetrosHaversine(pARaw, pBRaw) {
        const pA = normalizarPunto(pARaw);
        const pB = normalizarPunto(pBRaw);
        if (!pA || !pB) return null;

        const rad = Math.PI / 180;
        const dLat = (pB.lat - pA.lat) * rad;
        const dLng = (pB.lng - pA.lng) * rad;
        const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(pA.lat * rad) * Math.cos(pB.lat * rad) * (Math.sin(dLng / 2) ** 2);
        return Math.round(2 * RADIO_TIERRA_METROS * Math.asin(Math.min(1, Math.sqrt(a))));
    }

    function normalizarCodigoPostal(cp) {
        const str = String(cp || '').trim().toUpperCase();
        if (!str) return '';
        const match4 = str.match(/\d{4}/);
        if (match4) return match4[0];
        return str.replace(/[^A-Z0-9]/g, '');
    }

    function normalizarCodigosPostales(raw) {
        let lista = raw;
        if (typeof raw === 'string') {
            const trimmed = raw.trim();
            if (trimmed.startsWith('[')) {
                try {
                    lista = JSON.parse(trimmed);
                } catch (_) {
                    lista = trimmed.split(/[\s,;]+/);
                }
            } else {
                lista = trimmed.split(/[\s,;]+/);
            }
        }
        if (!Array.isArray(lista)) return [];
        const vistos = new Set();
        const salida = [];
        for (const item of lista) {
            const norm = normalizarCodigoPostal(item);
            if (norm && !vistos.has(norm)) {
                vistos.add(norm);
                salida.push(norm);
            }
        }
        return salida;
    }

    return {
        normalizarPunto,
        normalizarPoligono,
        calcularBboxYCentroide,
        estaPuntoEnBbox,
        estaPuntoEnSegmento,
        estaPuntoDentroDePoligono,
        generarPoligonoBufferDeCamino,
        distanciaMetrosHaversine,
        normalizarCodigoPostal,
        normalizarCodigosPostales
    };
}));
