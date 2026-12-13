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
     * Calcula la distancia mínima en metros entre un punto y un segmento [pA, pB]
     * usando proyección planar local en metros.
     */
    function distanciaPuntoASegmentoMetros(ptRaw, pARaw, pBRaw) {
        const pt = normalizarPunto(ptRaw);
        const pA = normalizarPunto(pARaw);
        const pB = normalizarPunto(pBRaw);
        if (!pt || !pA || !pB) return null;

        const latMedia = (pA.lat + pB.lat + pt.lat) / 3;
        const metrosPorLng = Math.max(20000, METROS_POR_LAT * Math.cos((latMedia * Math.PI) / 180));

        const ax = 0;
        const ay = 0;
        const bx = (pB.lng - pA.lng) * metrosPorLng;
        const by = (pB.lat - pA.lat) * METROS_POR_LAT;
        const px = (pt.lng - pA.lng) * metrosPorLng;
        const py = (pt.lat - pA.lat) * METROS_POR_LAT;

        const lenCuad = bx * bx + by * by;
        let t = 0;
        if (lenCuad > 1e-6) {
            t = Math.max(0, Math.min(1, ((px - ax) * bx + (py - ay) * by) / lenCuad));
        }
        const projX = ax + t * bx;
        const projY = ay + t * by;
        return Number(Math.hypot(px - projX, py - projY).toFixed(1));
    }

    /**
     * Calcula la distancia mínima exacta en metros entre un punto y una polilínea de waypoints.
     */
    function distanciaPuntoAPolilineaMetros(ptRaw, waypointsRaw = []) {
        const pt = normalizarPunto(ptRaw);
        if (!pt || !Array.isArray(waypointsRaw) || waypointsRaw.length < 2) return null;
        const pts = waypointsRaw.map(normalizarPunto).filter(Boolean);
        if (pts.length < 2) return null;

        let minDist = Infinity;
        let minIdx = 0;
        for (let i = 0; i < pts.length - 1; i++) {
            const d = distanciaPuntoASegmentoMetros(pt, pts[i], pts[i + 1]);
            if (d !== null && d < minDist) {
                minDist = d;
                minIdx = i;
            }
        }
        if (!Number.isFinite(minDist)) return null;
        return {
            distancia_metros: minDist,
            segmento_idx: minIdx
        };
    }

    /**
     * Calcula el BBox de una polilínea expandido por `anchoMetros` (+20m margen) para prefiltro O(1).
     */
    function calcularBboxPolilineaConBuffer(waypointsRaw = [], anchoMetros = 300) {
        const pts = Array.isArray(waypointsRaw) ? waypointsRaw.map(normalizarPunto).filter(Boolean) : [];
        if (pts.length < 2) return null;

        let minLat = Infinity;
        let maxLat = -Infinity;
        let minLng = Infinity;
        let maxLng = -Infinity;
        let sumLat = 0;
        for (const p of pts) {
            if (p.lat < minLat) minLat = p.lat;
            if (p.lat > maxLat) maxLat = p.lat;
            if (p.lng < minLng) minLng = p.lng;
            if (p.lng > maxLng) maxLng = p.lng;
            sumLat += p.lat;
        }
        const latMedia = sumLat / pts.length;
        const metrosPorLng = Math.max(20000, METROS_POR_LAT * Math.cos((latMedia * Math.PI) / 180));
        const radio = Math.max(50, Number(anchoMetros) || 300) + 20;
        const padLat = radio / METROS_POR_LAT;
        const padLng = radio / metrosPorLng;

        return {
            bbox_min_lat: Number((minLat - padLat).toFixed(6)),
            bbox_max_lat: Number((maxLat + padLat).toFixed(6)),
            bbox_min_lng: Number((minLng - padLng).toFixed(6)),
            bbox_max_lng: Number((maxLng + padLng).toFixed(6))
        };
    }

    /**
     * Genera automáticamente una envolvente poligonal suavizada (con remates redondeados y miter acotado)
     * alrededor de una secuencia de waypoints [{lat, lng}, ...] para visualizar corredores y rutas.
     */
    function generarPoligonoBufferDeCamino(puntosCamino, anchoMetros = 500) {
        if (!Array.isArray(puntosCamino) || puntosCamino.length < 2) return [];
        const puntosLimpios = [];
        for (const raw of puntosCamino) {
            const p = normalizarPunto(raw);
            if (!p) continue;
            const prev = puntosLimpios[puntosLimpios.length - 1];
            if (prev && Math.abs(prev.lat - p.lat) < 1e-8 && Math.abs(prev.lng - p.lng) < 1e-8) continue;
            puntosLimpios.push(p);
        }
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
        const nPts = puntosDensos.length;

        const dirSeg = (a, b) => {
            const dx = (b.lng - a.lng) * metrosPorLng;
            const dy = (b.lat - a.lat) * METROS_POR_LAT;
            const len = Math.hypot(dx, dy) || 1;
            return { ux: dx / len, uy: dy / len, nx: -dy / len, ny: dx / len };
        };

        const toLatLng = (base, oxMetros, oyMetros) => ({
            lat: Number((base.lat + oyMetros / METROS_POR_LAT).toFixed(6)),
            lng: Number((base.lng + oxMetros / metrosPorLng).toFixed(6))
        });

        for (let i = 0; i < nPts; i++) {
            let nx = 0;
            let ny = 0;
            let miter = 1;

            if (i === 0) {
                const s0 = dirSeg(puntosDensos[0], puntosDensos[1]);
                nx = s0.nx;
                ny = s0.ny;
            } else if (i === nPts - 1) {
                const sN = dirSeg(puntosDensos[nPts - 2], puntosDensos[nPts - 1]);
                nx = sN.nx;
                ny = sN.ny;
            } else {
                const s1 = dirSeg(puntosDensos[i - 1], puntosDensos[i]);
                const s2 = dirSeg(puntosDensos[i], puntosDensos[i + 1]);
                const sumX = s1.nx + s2.nx;
                const sumY = s1.ny + s2.ny;
                const sLen = Math.hypot(sumX, sumY);
                if (sLen < 0.15) {
                    nx = s2.nx;
                    ny = s2.ny;
                } else {
                    nx = sumX / sLen;
                    ny = sumY / sLen;
                    const dot = nx * s2.nx + ny * s2.ny;
                    miter = Math.min(1.6, 1 / Math.max(0.625, dot));
                }
            }

            ladoIzq.push(toLatLng(puntosDensos[i], nx * radio * miter, ny * radio * miter));
            ladoDer.push(toLatLng(puntosDensos[i], -nx * radio * miter, -ny * radio * miter));
        }

        // Remate semicircular final (ladoIzq[-1] -> frente -> ladoDer[-1])
        const capFin = [];
        const sEnd = dirSeg(puntosDensos[nPts - 2], puntosDensos[nPts - 1]);
        const angEndBase = Math.atan2(sEnd.ny, sEnd.nx);
        for (let k = 1; k <= 3; k++) {
            const a = angEndBase - (k * Math.PI) / 4;
            capFin.push(toLatLng(puntosDensos[nPts - 1], Math.cos(a) * radio, Math.sin(a) * radio));
        }

        // Remate semicircular inicial (ladoDer[0] -> atrás -> ladoIzq[0])
        const capIni = [];
        const sIni = dirSeg(puntosDensos[0], puntosDensos[1]);
        const angIniBase = Math.atan2(-sIni.ny, -sIni.nx);
        for (let k = 1; k <= 3; k++) {
            const a = angIniBase - (k * Math.PI) / 4;
            capIni.push(toLatLng(puntosDensos[0], Math.cos(a) * radio, Math.sin(a) * radio));
        }

        return normalizarPoligono([...ladoIzq, ...capFin, ...ladoDer.reverse(), ...capIni]);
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
        distanciaPuntoASegmentoMetros,
        distanciaPuntoAPolilineaMetros,
        calcularBboxPolilineaConBuffer,
        generarPoligonoBufferDeCamino,
        distanciaMetrosHaversine,
        normalizarCodigoPostal,
        normalizarCodigosPostales
    };
}));
