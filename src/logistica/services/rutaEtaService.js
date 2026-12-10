'use strict';

const { pool } = require('../config/database');

const QUARTER_MS = 15 * 60 * 1000;
const FALLBACK_BASE = {
    lat: -34.918594,
    lng: -57.9717865,
    nombre: 'Depósito'
};
const FACTOR_VIAL_URBANO = 1.32;
const VELOCIDAD_URBANA_KMH = 23;
const GOOGLE_DIRECTIONS_TIMEOUT_MS = 2500;
const MAX_GOOGLE_WAYPOINTS_POR_LLAMADA = 23;

function esCoordenadaValida(lat, lng) {
    const la = Number(lat);
    const ln = Number(lng);
    return (
        lat !== null &&
        lat !== undefined &&
        lat !== '' &&
        lng !== null &&
        lng !== undefined &&
        lng !== '' &&
        Number.isFinite(la) &&
        Number.isFinite(ln) &&
        la !== 0 &&
        ln !== 0 &&
        Math.abs(la) <= 90 &&
        Math.abs(ln) <= 180
    );
}

/**
 * Distancia geodésica en kilómetros entre dos coordenadas (Haversine).
 */
function calcularDistanciaKmHaversine(lat1, lng1, lat2, lng2) {
    if (!esCoordenadaValida(lat1, lng1) || !esCoordenadaValida(lat2, lng2)) {
        return 0;
    }
    const R = 6371;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(Number(lat2) - Number(lat1));
    const dLng = toRad(Number(lng2) - Number(lng1));
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(Number(lat1))) *
            Math.cos(toRad(Number(lat2))) *
            Math.sin(dLng / 2) *
            Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

function calcularTramoLocalFallback(lat1, lng1, lat2, lng2) {
    const distLineal = calcularDistanciaKmHaversine(lat1, lng1, lat2, lng2);
    const distanciaKm = Number((distLineal * FACTOR_VIAL_URBANO).toFixed(2));
    const minutos = distanciaKm < 0.08 ? 0 : Math.max(3, Math.round((distanciaKm / VELOCIDAD_URBANA_KMH) * 60));
    return { distanciaKm, minutos };
}

function formatearHoraBa(dateInput) {
    const dt = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (Number.isNaN(dt.getTime())) return '';
    try {
        const fmt = new Intl.DateTimeFormat('en-GB', {
            timeZone: 'America/Argentina/Buenos_Aires',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        });
        const txt = fmt.format(dt);
        return txt === '24:00' ? '00:00' : txt;
    } catch (_) {
        // Fallback UTC-3 fijo (Argentina no usa DST)
        const ba = new Date(dt.getTime() - 3 * 60 * 60 * 1000);
        const hh = String(ba.getUTCHours()).padStart(2, '0');
        const mm = String(ba.getUTCMinutes()).padStart(2, '0');
        return `${hh}:${mm}`;
    }
}

function obtenerMinutosDelDiaBa(dateInput) {
    const hhmm = formatearHoraBa(dateInput);
    const m = hhmm.match(/^(\d{2}):(\d{2})$/);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
}

function parsearHoraAMinutos(raw) {
    if (!raw) return null;
    const s = String(raw).trim();
    const m = s.match(/^([01]?\d|2[0-3]):([0-5]\d)/);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
}

function extraerRangoFranjaMinutos(parada = {}) {
    let desdeMin = parsearHoraAMinutos(parada.franja_desde_cliente);
    let hastaMin = parsearHoraAMinutos(parada.franja_hasta_cliente);
    const labelOrig = String(parada.franja_horaria_cliente || parada.dom_franja_preferida || '').trim();

    if (desdeMin === null || hastaMin === null) {
        const cod = String(parada.franja_codigo_cliente || '').trim().toUpperCase();
        if (cod === 'MANANA') {
            desdeMin = 8 * 60;
            hastaMin = 13 * 60;
        } else if (cod === 'TARDE') {
            desdeMin = 13 * 60;
            hastaMin = 18 * 60;
        } else if (cod === 'TODO_EL_DIA') {
            desdeMin = 8 * 60;
            hastaMin = 20 * 60;
        } else if (labelOrig) {
            const mFull = labelOrig.match(/(\d{1,2})(?::(\d{2}))?\s*(?:a|–|-|hasta)\s*(\d{1,2})(?::(\d{2}))?/i);
            if (mFull) {
                desdeMin = Number(mFull[1]) * 60 + Number(mFull[2] || 0);
                hastaMin = Number(mFull[3]) * 60 + Number(mFull[4] || 0);
            }
        }
    }

    if (desdeMin === null || hastaMin === null || desdeMin >= hastaMin) {
        return null;
    }

    const fmtMin = (total) => `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
    const label = labelOrig || `${fmtMin(desdeMin)} a ${fmtMin(hastaMin)} hs`;
    return { desdeMin, hastaMin, label };
}

/**
 * Construye una ventana horaria progresiva redondeada a cuartos de hora.
 * Cono de incertidumbre: parada 1 (±25 min -> ~60 min), creciendo +5 min por parada hasta ±45 min (~90 min).
 */
function construirVentanaProgresiva(etaDate, ordenIndex1Based = 1, horaBase = new Date()) {
    const etaMs = (etaDate instanceof Date ? etaDate : new Date(etaDate)).getTime();
    const baseMs = (horaBase instanceof Date ? horaBase : new Date(horaBase)).getTime();
    const idx = Math.max(1, parseInt(ordenIndex1Based, 10) || 1);

    const semiMin = Math.min(45, 25 + 5 * (idx - 1));
    const semiMs = semiMin * 60 * 1000;

    const minFloorBaseMs = Math.floor(baseMs / QUARTER_MS) * QUARTER_MS;
    let desdeMs = Math.floor((etaMs - semiMs) / QUARTER_MS) * QUARTER_MS;
    if (desdeMs < minFloorBaseMs) {
        desdeMs = minFloorBaseMs;
    }

    let hastaMs = Math.ceil((etaMs + semiMs) / QUARTER_MS) * QUARTER_MS;
    const amplitudMinimaMs = 60 * 60 * 1000;
    if (hastaMs - desdeMs < amplitudMinimaMs) {
        hastaMs = desdeMs + amplitudMinimaMs;
    }

    const desdeDate = new Date(desdeMs);
    const hastaDate = new Date(hastaMs);
    const desdeHora = formatearHoraBa(desdeDate);
    const hastaHora = formatearHoraBa(hastaDate);

    return {
        desde_iso: desdeDate.toISOString(),
        hasta_iso: hastaDate.toISOString(),
        desde_hora: desdeHora,
        hasta_hora: hastaHora,
        ventana_label: `${desdeHora} a ${hastaHora} hs`,
        ventana_corta: `${desdeHora} – ${hastaHora} hs`,
        amplitud_min: Math.round((hastaMs - desdeMs) / 60000)
    };
}

/**
 * Evalúa si la llegada estimada o la ventana proyectada cruzan fuera de la franja solicitada por el comprador del Nodo.
 */
function evaluarCruceFranjaNodo(etaDate, ventanaDesde, ventanaHasta, parada = {}) {
    if (String(parada?.tipo_parada || '') !== 'ENTREGA_NODO_LOCAL') {
        return {
            fuera_de_franja_cliente: false,
            franja_cliente_label: null,
            alerta_franja_texto: null
        };
    }

    const rango = extraerRangoFranjaMinutos(parada);
    if (!rango) {
        return {
            fuera_de_franja_cliente: false,
            franja_cliente_label: null,
            alerta_franja_texto: null
        };
    }

    const etaMin = obtenerMinutosDelDiaBa(etaDate);
    const hastaMin = obtenerMinutosDelDiaBa(ventanaHasta);
    const fueraEta = etaMin !== null && (etaMin < rango.desdeMin || etaMin > rango.hastaMin);
    const desbordeVentana = hastaMin !== null && hastaMin > (rango.hastaMin + 15);
    const fuera = Boolean(fueraEta || desbordeVentana);

    return {
        fuera_de_franja_cliente: fuera,
        franja_cliente_label: rango.label,
        alerta_franja_texto: fuera
            ? `Estimado (${formatearHoraBa(ventanaDesde)}–${formatearHoraBa(ventanaHasta)} hs) fuera de la franja pedida (${rango.label})`
            : null
    };
}

function calcularMinutosServicioParada(parada = {}) {
    const tipo = String(parada.tipo_parada || 'ENTREGA').toUpperCase();
    const cantItems = Number(parada.cantidad_items ?? parada.total_items ?? 0) || 0;
    const tienePedidos = Array.isArray(parada.pedidos) && parada.pedidos.length > 0;
    const tieneRetiros = Array.isArray(parada.retiros) && parada.retiros.length > 0;
    const tieneSobres = Array.isArray(parada.sobres) && parada.sobres.length > 0;

    let base = 10;
    if (tipo === 'ENTREGA_NODO_LOCAL') {
        base = 5;
    } else if (tipo === 'SOLO_SOBRE') {
        base = 5;
    } else if (tipo === 'SOLO_RETIRO') {
        base = 8;
    } else if (tipo === 'VISITA_COMERCIAL') {
        base = 12;
    } else if (cantItems > 0) {
        if (cantItems <= 3) base = 8;
        else if (cantItems <= 10) base = 12;
        else base = 16;
    }

    const esCombinada =
        tipo === 'ENTREGA_Y_RETIRO' ||
        (tienePedidos && (tieneSobres || tieneRetiros));
    if (esCombinada) {
        base += 3;
    }
    return base;
}

async function resolverOrigenRuta(opciones = {}) {
    if (esCoordenadaValida(opciones.origen_lat, opciones.origen_lng)) {
        return {
            lat: Number(opciones.origen_lat),
            lng: Number(opciones.origen_lng),
            nombre: 'Ubicación actual del chofer',
            origen_tipo: 'GPS_CHOFER'
        };
    }

    try {
        const res = await pool.query(`
            SELECT nombre, alias, latitud, longitud
            FROM public.puntos_base
            WHERE activo = true
              AND latitud IS NOT NULL
              AND longitud IS NOT NULL
              AND latitud <> 0
              AND longitud <> 0
            ORDER BY (LOWER(COALESCE(nombre, '')) LIKE '%dep%') DESC, id ASC
            LIMIT 1
        `);
        if (res.rows.length > 0 && esCoordenadaValida(res.rows[0].latitud, res.rows[0].longitud)) {
            return {
                lat: Number(res.rows[0].latitud),
                lng: Number(res.rows[0].longitud),
                nombre: res.rows[0].nombre || res.rows[0].alias || FALLBACK_BASE.nombre,
                origen_tipo: 'PUNTO_BASE'
            };
        }
    } catch (err) {
        console.warn('[RUTA-ETA] ⚠️ No se pudo consultar puntos_base, usando Depósito por defecto:', err.message);
    }

    return {
        ...FALLBACK_BASE,
        origen_tipo: 'PUNTO_BASE_DEFAULT'
    };
}

/**
 * Consulta legs consecutivos usando Google Directions API con tráfico real.
 * Devuelve array de `{ minutos, distanciaKm }` con misma longitud que `tramosGeo`, o lanza error para disparar fallback.
 */
async function consultarLegsGoogleDirections(tramosGeo, apiKey) {
    if (!apiKey || !Array.isArray(tramosGeo) || tramosGeo.length === 0) {
        throw new Error('sin_tramos_o_api_key');
    }

    const resultados = [];
    // Cada tramo i conecta tramosGeo[i].from -> tramosGeo[i].to.
    // Agrupamos secuencias contiguas donde tramosGeo[k].from == tramosGeo[k-1].to en bloques de hasta 24 legs.
    let idx = 0;
    while (idx < tramosGeo.length) {
        const puntos = [tramosGeo[idx].from, tramosGeo[idx].to];
        let countLegs = 1;
        while (
            idx + countLegs < tramosGeo.length &&
            countLegs < MAX_GOOGLE_WAYPOINTS_POR_LLAMADA + 1 &&
            tramosGeo[idx + countLegs].from.lat === tramosGeo[idx + countLegs - 1].to.lat &&
            tramosGeo[idx + countLegs].from.lng === tramosGeo[idx + countLegs - 1].to.lng
        ) {
            puntos.push(tramosGeo[idx + countLegs].to);
            countLegs += 1;
        }

        const originStr = `${puntos[0].lat},${puntos[0].lng}`;
        const destStr = `${puntos[puntos.length - 1].lat},${puntos[puntos.length - 1].lng}`;
        const wpArr = puntos.slice(1, -1).map(p => `${p.lat},${p.lng}`);

        const params = new URLSearchParams({
            origin: originStr,
            destination: destStr,
            mode: 'driving',
            departure_time: 'now',
            traffic_model: 'best_guess',
            language: 'es',
            key: apiKey
        });
        if (wpArr.length > 0) {
            params.set('waypoints', wpArr.join('|'));
        }

        const url = `https://maps.googleapis.com/maps/api/directions/json?${params.toString()}`;
        const resp = await fetch(url, {
            method: 'GET',
            signal: AbortSignal.timeout(GOOGLE_DIRECTIONS_TIMEOUT_MS)
        });
        if (!resp.ok) {
            throw new Error(`google_http_${resp.status}`);
        }
        const json = await resp.json();
        if (json.status !== 'OK' || !Array.isArray(json.routes) || json.routes.length === 0) {
            throw new Error(`google_status_${json.status || 'UNKNOWN'}`);
        }

        const legs = json.routes[0].legs || [];
        if (legs.length !== countLegs) {
            throw new Error(`google_legs_mismatch_${legs.length}_vs_${countLegs}`);
        }

        for (const leg of legs) {
            const seg = leg.duration_in_traffic?.value ?? leg.duration?.value ?? 0;
            const metros = leg.distance?.value ?? 0;
            const distanciaKm = Number((metros / 1000).toFixed(2));
            const minutos = metros < 80 ? 0 : Math.max(2, Math.round(seg / 60));
            resultados.push({ distanciaKm, minutos });
        }

        idx += countLegs;
    }

    return resultados;
}

/**
 * Calcula ventanas horarias estimadas para cada parada en orden.
 * Nunca lanza excepción por falla de Google API o coordenadas faltantes: cae al fallback local automáticamente.
 */
async function calcularVentanasRuta(paradasOrdenadas = [], opciones = {}) {
    const lista = Array.isArray(paradasOrdenadas) ? paradasOrdenadas : [];
    const rawMargen = Number(opciones.margen_salida_min ?? 0);
    const margenSalidaMin = Number.isFinite(rawMargen) ? Math.max(0, Math.min(180, Math.round(rawMargen))) : 0;
    const horaBase = opciones.hora_base ? new Date(opciones.hora_base) : new Date();
    const horaBaseValida = Number.isNaN(horaBase.getTime()) ? new Date() : horaBase;
    const salidaEfectivaMs = horaBaseValida.getTime() + (5 + margenSalidaMin) * 60 * 1000;

    const origen = await resolverOrigenRuta(opciones);

    if (lista.length === 0) {
        return {
            paradasConEta: [],
            resumen_eta: {
                fuente_calculo: 'LOCAL_FALLBACK',
                fallback_motivo: 'sin_paradas',
                origen_usado: origen,
                margen_salida_min: margenSalidaMin,
                distancia_total_km: 0,
                tiempo_estimado_min: 0,
                alertas_franja_count: 0,
                sin_coordenadas_count: 0
            }
        };
    }

    // Preparar los tramos entre paradas con coordenadas válidas
    const tramosGeo = [];
    const idxTramoPorParada = new Array(lista.length).fill(-1);
    let prevCoord = { lat: origen.lat, lng: origen.lng };

    for (let i = 0; i < lista.length; i++) {
        const p = lista[i];
        const lat = p.latitud ?? p.domicilio_latitud ?? p.domicilio?.latitud ?? null;
        const lng = p.longitud ?? p.domicilio_longitud ?? p.domicilio?.longitud ?? null;
        if (esCoordenadaValida(lat, lng)) {
            const coordActual = { lat: Number(lat), lng: Number(lng) };
            idxTramoPorParada[i] = tramosGeo.length;
            tramosGeo.push({ from: prevCoord, to: coordActual });
            prevCoord = coordActual;
        }
    }

    let fuenteCalculo = 'LOCAL_FALLBACK';
    let fallbackMotivo = null;
    let legsGeo = null;

    const apiKey = String(process.env.GOOGLE_MAPS_API_KEY || '').trim();
    const forzarFallbackLocal = Boolean(opciones.forzarFallbackLocal);

    if (forzarFallbackLocal) {
        fallbackMotivo = 'forzado_local';
    } else if (!apiKey) {
        fallbackMotivo = 'sin_google_api_key';
    } else if (tramosGeo.length === 0) {
        fallbackMotivo = 'sin_coordenadas_validas';
    } else {
        try {
            legsGeo = await consultarLegsGoogleDirections(tramosGeo, apiKey);
            fuenteCalculo = 'GOOGLE_DIRECTIONS';
        } catch (errGoogle) {
            fallbackMotivo = errGoogle.message || 'error_google_directions';
            console.warn(`[RUTA-ETA] ⚠️ Fallback a cálculo local (${fallbackMotivo}).`);
        }
    }

    if (!legsGeo) {
        legsGeo = tramosGeo.map(t => calcularTramoLocalFallback(t.from.lat, t.from.lng, t.to.lat, t.to.lng));
    }

    let cursorMs = salidaEfectivaMs;
    let distanciaTotalKm = 0;
    let sinCoordsCount = 0;
    let alertasFranjaCount = 0;
    const paradasConEta = [];

    for (let i = 0; i < lista.length; i++) {
        const p = lista[i];
        const tramoIdx = idxTramoPorParada[i];
        const sinCoords = tramoIdx === -1;
        let tramoMin = 15;
        let tramoKm = 4.5;

        if (sinCoords) {
            sinCoordsCount += 1;
        } else {
            tramoMin = legsGeo[tramoIdx]?.minutos ?? 10;
            tramoKm = legsGeo[tramoIdx]?.distanciaKm ?? 2.5;
        }

        cursorMs += tramoMin * 60 * 1000;
        distanciaTotalKm += tramoKm;

        const etaDate = new Date(cursorMs);
        const ventana = construirVentanaProgresiva(etaDate, i + 1, horaBaseValida);
        const cruceFranja = evaluarCruceFranjaNodo(etaDate, ventana.desde_iso, ventana.hasta_iso, p);
        if (cruceFranja.fuera_de_franja_cliente) {
            alertasFranjaCount += 1;
        }

        const servicioMin = calcularMinutosServicioParada(p);
        cursorMs += servicioMin * 60 * 1000;

        paradasConEta.push({
            ...p,
            orden_secuencia: i + 1,
            sin_coordenadas: sinCoords,
            tramo_viaje_min: tramoMin,
            tramo_distancia_km: Number(tramoKm.toFixed(2)),
            servicio_estimado_min: servicioMin,
            eta_puntual_iso: etaDate.toISOString(),
            eta_puntual_hora: formatearHoraBa(etaDate),
            ventana_desde_iso: ventana.desde_iso,
            ventana_hasta_iso: ventana.hasta_iso,
            ventana_label: ventana.ventana_label,
            ventana_corta: ventana.ventana_corta,
            ventana_amplitud_min: ventana.amplitud_min,
            fuera_de_franja_cliente: cruceFranja.fuera_de_franja_cliente,
            franja_cliente_label: cruceFranja.franja_cliente_label,
            alerta_franja_texto: cruceFranja.alerta_franja_texto
        });
    }

    const tiempoTotalMin = Math.max(0, Math.round((cursorMs - horaBaseValida.getTime()) / 60000));

    return {
        paradasConEta,
        resumen_eta: {
            fuente_calculo: fuenteCalculo,
            fallback_motivo: fallbackMotivo,
            origen_usado: origen,
            margen_salida_min: margenSalidaMin,
            hora_salida_estimada_iso: new Date(salidaEfectivaMs).toISOString(),
            hora_salida_estimada_hora: formatearHoraBa(new Date(salidaEfectivaMs)),
            distancia_total_km: Number(distanciaTotalKm.toFixed(2)),
            tiempo_estimado_min: tiempoTotalMin,
            alertas_franja_count: alertasFranjaCount,
            sin_coordenadas_count: sinCoordsCount
        }
    };
}

module.exports = {
    esCoordenadaValida,
    calcularDistanciaKmHaversine,
    construirVentanaProgresiva,
    evaluarCruceFranjaNodo,
    calcularMinutosServicioParada,
    calcularVentanasRuta,
    formatearHoraBa
};
