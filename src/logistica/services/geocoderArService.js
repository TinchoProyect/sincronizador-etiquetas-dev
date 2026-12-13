'use strict';

/**
 * Servicio de Geocodificación Argentina (GeoRef AR Oficial + OpenStreetMap Nominatim)
 * - Cero dependencia de API Keys pagas en el frontend público.
 * - Normalización optimizada para calles numeradas y diagonales de La Plata / GBA / Interior.
 */

const GEO_CACHE_MAX_ENTRIES = 400;
const GEO_CACHE_TTL_MS = 15 * 60 * 1000;
const _geoCacheBusquedaAr = new Map();
const _geoCacheInversaAr = new Map();
let _ultimoHitNominatimMs = 0;
let _georefCooldownUntilMs = 0;

function georefDisponible() {
    return Date.now() >= _georefCooldownUntilMs;
}

function registrarFalloGeorefTemporal() {
    _georefCooldownUntilMs = Date.now() + 3 * 60 * 1000;
}

function setGeoCacheLimitado(cacheMap, clave, valor) {
    if (cacheMap.size >= GEO_CACHE_MAX_ENTRIES) {
        const firstKey = cacheMap.keys().next().value;
        if (firstKey !== undefined) cacheMap.delete(firstKey);
    }
    cacheMap.set(clave, { ts: Date.now(), data: valor });
}

function getGeoCacheVigente(cacheMap, clave) {
    const entry = cacheMap.get(clave);
    if (!entry) return null;
    if ((Date.now() - entry.ts) > GEO_CACHE_TTL_MS) {
        cacheMap.delete(clave);
        return null;
    }
    return entry.data;
}

function normalizarTokenTextoGeo(txt = '') {
    return String(txt || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function normalizarClausulaGranLaPlataYEntreCalles(rawQuery = '') {
    let q = String(rawQuery || '').replace(/\s+/g, ' ').trim();
    if (!q) return '';

    // Normalizar "Gran La Plata" -> "La Plata" antes de consultar proveedores externos
    q = q.replace(/\bgran\s+la\s+plata\b/gi, 'La Plata');

    // Capturar posible esquina de respaldo si no hubiera altura (ej: "Calle 39 entre 8 y 9")
    let esquinaRespaldo = '';
    const matchEntre = q.match(/\b(?:entre|e\/)\s+(?:calles?\s+)?([a-z0-9°º.\s]{1,24}?)\s+y\s+([a-z0-9°º.\s]{1,24}?)(?=,|$)/i);
    if (matchEntre && matchEntre[1]) {
        const c1 = String(matchEntre[1] || '').replace(/\b(?:n[°ºo]|nro\.?)\s*/gi, '').trim();
        if (c1) esquinaRespaldo = /^\d{1,3}$/.test(c1) ? `Calle ${c1}` : c1;
    }

    // Remover cláusulas de "entre calles" para no confundir a GeoRef / Nominatim
    let sinEntre = q
        .replace(/\(\s*(?:e\/|entre)\s*[^)]+\)/gi, ' ')
        .replace(/\be\/\s*[^,]+(?=,|$)/gi, ' ')
        .replace(/\bentre\s+(?:calles?\s+)?[^,]+(?=,|$)/gi, ' ')
        .replace(/\s+,/g, ',')
        .replace(/,\s*,+/g, ',')
        .replace(/\s+/g, ' ')
        .trim();

    const partesSinEntre = sinEntre.split(',').map(p => p.trim()).filter(Boolean);
    const principalSinEntre = partesSinEntre[0] || '';
    const tieneAlturaPrincipal = /\b\d{1,5}\b/.test(
        principalSinEntre.replace(/^(?:calle|diagonal|diag\.?|avenida|av\.?|boulevard|bv\.?|pasaje|pje\.?)\s+\d{1,3}(?:\s+bis)?\b/i, '')
    );
    if (!tieneAlturaPrincipal && esquinaRespaldo && principalSinEntre && !/\by\b/i.test(principalSinEntre)) {
        partesSinEntre[0] = `${principalSinEntre} y ${esquinaRespaldo}`;
        sinEntre = partesSinEntre.join(', ');
    }
    return sinEntre;
}

function normalizarQueryGeocoderAr(rawQuery = '') {
    let q = normalizarClausulaGranLaPlataYEntreCalles(rawQuery);
    if (!q) return '';

    // La Plata / diagonales / esquinas / abreviaturas habituales (preservando "Calle <N>" para Nominatim/Photon)
    q = q
        .replace(/\b(?:diag|dg)\.?\s*/gi, 'Diagonal ')
        .replace(/\bav\.?\s+/gi, 'Avenida ')
        .replace(/\bbv\.?\s+/gi, 'Boulevard ')
        .replace(/\bpje\.?\s+/gi, 'Pasaje ')
        .replace(/\b(?:esq\.?|esquina)\b/gi, ' y ')
        .replace(/\b(?:n[°ºo]|nro\.?)\s*(\d+)/gi, '$1')
        .replace(/\s+,/g, ',')
        .replace(/,\s*/g, ', ')
        .replace(/\s+/g, ' ')
        .trim();
    return q;
}

function construirPartePrincipalGeoref(partePrincipal = '') {
    return String(partePrincipal || '')
        .replace(/\bcalle\s+(\d)/gi, '$1')
        .replace(/\s+/g, ' ')
        .trim();
}

function construirQueryConCalleParaOsm(qNorm = '') {
    const partes = String(qNorm || '').split(',').map(p => p.trim()).filter(Boolean);
    if (partes.length === 0) return '';
    let pp = partes[0];
    // Si empieza con un número de calle de La Plata + altura o intersección sin prefijo de vía, anteponer "Calle "
    if (/^\d{1,3}(?:\s+bis)?(?:\s+\d{1,5}|\s+y\s+)/i.test(pp)) {
        pp = `Calle ${pp}`;
    }
    pp = pp.replace(/\by\s+(\d{1,3}(?:\s+bis)?)\b/i, 'y Calle $1');
    partes[0] = pp;
    return partes.join(', ');
}

function distanciaMetrosGeo(lat1, lng1, lat2, lng2) {
    const toRad = (v) => (Number(v) * Math.PI) / 180;
    const R = 6371000;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function esContextoGranLaPlataGeo(qNorm = '', partidoHint = '') {
    const txt = `${qNorm} ${partidoHint || ''}`;
    return /\b(la\s+plata|berisso|ensenada|city\s+bell|gonnet|villa\s+elisa|tolosa|los\s+hornos|hornos|ringuelet|olmos|hern[aá]ndez|gorina|sicardi|arana|etcheverry)\b/i.test(txt);
}

async function fetchJsonConTimeout(url, opciones = {}, timeoutMs = 4800) {
    const resp = await fetch(url, {
        ...opciones,
        signal: AbortSignal.timeout(timeoutMs)
    });
    if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
    }
    return resp.json();
}

async function consultarNominatim(queryStr, opts = {}) {
    const ahora = Date.now();
    const espera = _ultimoHitNominatimMs ? Math.max(0, 1050 - (ahora - _ultimoHitNominatimMs)) : 0;
    if (espera > 0 && espera <= 1100) {
        await new Promise(r => setTimeout(r, espera));
    }
    _ultimoHitNominatimMs = Date.now();

    const urlNom = new URL('https://nominatim.openstreetmap.org/search');
    urlNom.searchParams.set('format', 'jsonv2');
    urlNom.searchParams.set('countrycodes', 'ar');
    urlNom.searchParams.set('limit', '8');
    urlNom.searchParams.set('addressdetails', '1');
    if (opts.viewboxLaPlata) {
        urlNom.searchParams.set('viewbox', '-58.20,-34.78,-57.78,-35.12');
        if (opts.bounded) {
            urlNom.searchParams.set('bounded', '1');
        }
    }
    urlNom.searchParams.set('q', queryStr);

    return fetchJsonConTimeout(urlNom.toString(), {
        headers: {
            'User-Agent': 'LAMDA-Domicilios/1.0 (logistica@lamdaser.com)',
            'Accept-Language': 'es-AR,es;q=0.9'
        }
    }, 4800);
}

async function consultarPhoton(queryStr, opts = {}) {
    const urlPh = new URL('https://photon.komoot.io/api/');
    urlPh.searchParams.set('q', queryStr);
    urlPh.searchParams.set('limit', '6');
    if (opts.sesgoLaPlata) {
        urlPh.searchParams.set('lat', '-34.9214');
        urlPh.searchParams.set('lon', '-57.9545');
    }
    return fetchJsonConTimeout(urlPh.toString(), {
        headers: {
            'User-Agent': 'LAMDA-Domicilios/1.0 (logistica@lamdaser.com)',
            'Accept-Language': 'es-AR,es;q=0.9'
        }
    }, 4200);
}

async function geocodificarDireccionArgentina(query, opciones = {}) {
    const qOrig = String(query || '').trim();
    if (qOrig.length < 3) {
        return { resultados: [], query_normalizada: qOrig, fuente_principal: 'vacio' };
    }

    const qNorm = normalizarQueryGeocoderAr(qOrig);
    const cacheKey = `${normalizarTokenTextoGeo(qNorm)}|${String(opciones.partido_hint || '').toLowerCase()}`;
    const cached = getGeoCacheVigente(_geoCacheBusquedaAr, cacheKey);
    if (cached) {
        return cached;
    }

    const partes = qNorm.split(',').map(p => p.trim()).filter(Boolean);
    const partePrincipal = partes[0] || qNorm;
    const partePrincipalGeoref = construirPartePrincipalGeoref(partePrincipal);
    const partesResto = partes.slice(1);
    const partePrincipalNorm = normalizarTokenTextoGeo(partePrincipalGeoref);
    const esEsquinaNumerada = /^\d{1,3}(?:\s+bis)?\s+y\s+\d{1,3}(?:\s+bis)?$/i.test(partePrincipalNorm);
    const esCalleNumeradaConAltura = /^(?:diagonal\s+|avenida\s+|boulevard\s+)?\d{1,3}(?:\s+bis)?\s+\d{2,5}$/i.test(partePrincipalNorm);
    const tieneAltura = /\b\d{1,5}\b/.test(partePrincipalGeoref) && !/^(diagonal\s+)?\d{1,3}$/i.test(partePrincipalGeoref) && !esEsquinaNumerada;
    const alturaMatch = partePrincipalGeoref.match(/\b(\d{2,5})$/);
    const alturaBuscada = tieneAltura && alturaMatch ? alturaMatch[1] : '';
    const empiezaConTipoVia = /^(calle|av\.?|avenida|diagonal|diag\.?|boulevard|bv\.?|pasaje|pje\.?|ruta|camino|autopista)\s+/i.test(partePrincipal);
    const priorizaLocalidadSobreCalle = !tieneAltura && !empiezaConTipoVia && !esEsquinaNumerada;
    const tokenCallePedida = (() => {
        const m = partePrincipalGeoref.match(/^(?:diagonal\s+|avenida\s+|boulevard\s+|pasaje\s+)?(\d{1,3}(?:\s+bis)?)\b/i);
        return m ? normalizarTokenTextoGeo(m[1]) : '';
    })();
    const esContextoLp = esContextoGranLaPlataGeo(qNorm, opciones.partido_hint || '') ||
        ((esCalleNumeradaConAltura || esEsquinaNumerada) && partesResto.length === 0);

    const tokensResto = partesResto
        .join(' ')
        .split(/\s+/)
        .map(normalizarTokenTextoGeo)
        .filter(t => t.length >= 3 && !['argentina', 'bs', 'as', 'prov', 'provincia'].includes(t));
    const zonaEspecificaRaw = normalizarTokenTextoGeo(partesResto[0] || '');
    const tokensZona = (zonaEspecificaRaw && zonaEspecificaRaw !== 'buenos aires')
        ? zonaEspecificaRaw.split(/\s+/).filter(t => t.length >= 3 && !['del', 'las', 'los', 'prov', 'provincia', 'ciudad', 'argentina'].includes(t))
        : [];
    const evaluarMatchZona = (blobNorm = '') => tokensZona.length === 0 || tokensZona.every(tok => blobNorm.includes(tok));

    const candidatos = [];

    const registrarCandidato = (item) => {
        const lat = Number(item.lat);
        const lng = Number(item.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0 || lng === 0) return;
        const nuevoScore = Number(item.score || 0);
        const idxDuplicado = candidatos.findIndex(c =>
            Math.abs(c.lat - lat) < 0.0012 && Math.abs(c.lng - lng) < 0.0012
        );
        if (idxDuplicado === -1) {
            candidatos.push({
                display_name: String(item.display_name || '').trim(),
                lat: Number(lat.toFixed(7)),
                lng: Number(lng.toFixed(7)),
                calle: String(item.calle || '').trim(),
                altura: item.altura ? String(item.altura).trim() : '',
                localidad: String(item.localidad || '').trim(),
                partido: String(item.partido || '').trim(),
                provincia: String(item.provincia || '').trim(),
                fuente: item.fuente || 'georef',
                score: nuevoScore
            });
        } else if (nuevoScore > candidatos[idxDuplicado].score) {
            candidatos[idxDuplicado].score = nuevoScore;
        }
    };

    const promesasGeoref = [];

    if (georefDisponible()) {
        if (tieneAltura) {
            const urlDir = new URL('https://apis.datos.gob.ar/georef/api/direcciones');
            urlDir.searchParams.set('direccion', partePrincipalGeoref);
            urlDir.searchParams.set('max', '8');
            urlDir.searchParams.set('campos', 'estandar');
            if (partesResto.length >= 2) {
                urlDir.searchParams.set('provincia', partesResto[partesResto.length - 1]);
            }
            if (partesResto.length >= 1 && /la plata/i.test(partesResto.join(' '))) {
                urlDir.searchParams.set('departamento', 'La Plata');
            } else if (esCalleNumeradaConAltura && partesResto.length === 0) {
                // Calle numerada pura sin localidad explícita: pedir también sesgo La Plata además del global
                const urlDirLp = new URL('https://apis.datos.gob.ar/georef/api/direcciones');
                urlDirLp.searchParams.set('direccion', partePrincipalGeoref);
                urlDirLp.searchParams.set('departamento', 'La Plata');
                urlDirLp.searchParams.set('provincia', 'Buenos Aires');
                urlDirLp.searchParams.set('max', '5');
                urlDirLp.searchParams.set('campos', 'estandar');
                promesasGeoref.push(
                    fetchJsonConTimeout(urlDirLp.toString(), {}, 2200).then(data => ({ tipo: 'direcciones', data }))
                );
            }
            promesasGeoref.push(
                fetchJsonConTimeout(urlDir.toString(), {}, 2200).then(data => ({ tipo: 'direcciones', data }))
            );
        }

        const urlLoc = new URL('https://apis.datos.gob.ar/georef/api/localidades');
        urlLoc.searchParams.set('nombre', partePrincipalGeoref);
        urlLoc.searchParams.set('max', '8');
        urlLoc.searchParams.set('campos', 'estandar');
        if (partesResto.length === 1 && !/la plata|san isidro|vicente lopez/i.test(partesResto[0])) {
            urlLoc.searchParams.set('provincia', partesResto[0]);
        } else if (partesResto.length >= 2) {
            urlLoc.searchParams.set('provincia', partesResto[partesResto.length - 1]);
        }
        promesasGeoref.push(
            fetchJsonConTimeout(urlLoc.toString(), {}, 2200).then(data => ({ tipo: 'localidades', data }))
        );
    }

    const georefSettled = promesasGeoref.length > 0 ? await Promise.allSettled(promesasGeoref) : [];
    if (promesasGeoref.length > 0 && georefSettled.every(x => x.status === 'rejected')) {
        registrarFalloGeorefTemporal();
    }

    for (const resItem of georefSettled) {
        if (resItem.status !== 'fulfilled') continue;
        const { tipo, data } = resItem.value || {};
        if (tipo === 'direcciones' && Array.isArray(data?.direcciones)) {
            for (const d of data.direcciones) {
                const lat = d?.ubicacion?.lat;
                const lon = d?.ubicacion?.lon;
                if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) continue;
                const calle = d?.calle?.nombre || '';
                const altura = d?.altura?.valor ? String(d.altura.valor) : '';
                const loc = d?.localidad_censal?.nombre || '';
                const dep = d?.departamento?.nombre || '';
                const prov = d?.provincia?.nombre || '';
                const etiqueta = [
                    [calle, altura].filter(Boolean).join(' '),
                    loc || dep,
                    dep && dep !== loc ? dep : '',
                    prov
                ].filter(Boolean).join(', ');
                const blobNorm = normalizarTokenTextoGeo(etiqueta);
                let coincidencias = 0;
                for (const tok of tokensResto) {
                    if (blobNorm.includes(tok)) coincidencias += 1;
                }
                const coincideZona = evaluarMatchZona(blobNorm);
                if (tokensZona.length > 0 && !coincideZona) {
                    registrarCandidato({
                        display_name: etiqueta,
                        lat,
                        lng: lon,
                        calle,
                        altura,
                        localidad: loc,
                        partido: dep,
                        provincia: prov,
                        fuente: 'georef_direcciones',
                        score: 25 + coincidencias * 5
                    });
                } else if (tokensResto.length > 0 && coincidencias === 0 && !blobNorm.includes(normalizarTokenTextoGeo(partesResto.join(' ')))) {
                    registrarCandidato({
                        display_name: etiqueta,
                        lat,
                        lng: lon,
                        calle,
                        altura,
                        localidad: loc,
                        partido: dep,
                        provincia: prov,
                        fuente: 'georef_direcciones',
                        score: 20
                    });
                } else {
                    registrarCandidato({
                        display_name: etiqueta,
                        lat,
                        lng: lon,
                        calle,
                        altura,
                        localidad: loc,
                        partido: dep,
                        provincia: prov,
                        fuente: 'georef_direcciones',
                        score: 110 + coincidencias * 25 + (tokensZona.length > 0 && coincideZona ? 35 : 0)
                    });
                }
            }
        }
        if (tipo === 'localidades' && Array.isArray(data?.localidades)) {
            for (const l of data.localidades) {
                const lat = l?.centroide?.lat;
                const lon = l?.centroide?.lon;
                if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) continue;
                const loc = l?.nombre || '';
                const dep = l?.departamento?.nombre || l?.municipio?.nombre || '';
                const prov = l?.provincia?.nombre || '';
                const etiqueta = [loc, dep && dep !== loc ? dep : '', prov].filter(Boolean).join(', ');
                const blobNorm = normalizarTokenTextoGeo(etiqueta);
                let coincidencias = 0;
                for (const tok of tokensResto) {
                    if (blobNorm.includes(tok)) coincidencias += 1;
                }
                const esExactoLoc = normalizarTokenTextoGeo(loc) === partePrincipalNorm;
                const coincideZonaLoc = evaluarMatchZona(blobNorm);
                const baseLoc = priorizaLocalidadSobreCalle ? (esExactoLoc ? 200 : 155) : (tieneAltura ? 40 : 90);
                const penalizaZonaLoc = (tokensZona.length > 0 && !coincideZonaLoc) ? -75 : 0;
                registrarCandidato({
                    display_name: etiqueta,
                    lat,
                    lng: lon,
                    calle: '',
                    altura: '',
                    localidad: loc,
                    partido: dep,
                    provincia: prov,
                    fuente: 'georef_localidades',
                    score: baseLoc + coincidencias * 20 + (tokensZona.length > 0 && coincideZonaLoc ? 30 : 0) + penalizaZonaLoc
                });
            }
        }
    }

    const tieneCalleGeoref = candidatos.some(c => Boolean(c.calle) && c.score >= (tokensResto.length > 0 ? 110 : 85));
    const tieneMatchFuerteGeoref = tieneCalleGeoref && candidatos.some(c =>
        c.score >= (tokensResto.length > 0 ? 110 : 85) &&
        evaluarMatchZona(normalizarTokenTextoGeo(c.display_name || ''))
    );

    if (!tieneMatchFuerteGeoref || (candidatos.length < 2 && !priorizaLocalidadSobreCalle) || esEsquinaNumerada || /\by\b/i.test(partePrincipal)) {
        const qOsmBase = construirQueryConCalleParaOsm(qNorm).replace(/\by\b/gi, '&');
        let nomQuery = qOsmBase;
        if ((esCalleNumeradaConAltura || esEsquinaNumerada || esContextoLp) && partesResto.length === 0 && !/la\s+plata/i.test(nomQuery)) {
            nomQuery = `${qOsmBase}, La Plata, Buenos Aires`;
        }

        try {
            let nomRows = await consultarNominatim(nomQuery, {
                viewboxLaPlata: esContextoLp,
                bounded: esContextoLp
            });
            if ((!Array.isArray(nomRows) || nomRows.length === 0) && esContextoLp) {
                const altLpQuery = /la\s+plata/i.test(qOsmBase) ? qOsmBase : `${qOsmBase}, La Plata, Buenos Aires`;
                nomRows = await consultarNominatim(altLpQuery, {
                    viewboxLaPlata: true,
                    bounded: false
                });
            }

            if (Array.isArray(nomRows)) {
                for (const n of nomRows) {
                    const addr = n.address || {};
                    const calle = addr.road || addr.pedestrian || addr.footway || '';
                    const altura = addr.house_number || '';
                    const loc = addr.suburb || addr.town || addr.city || addr.village || addr.neighbourhood || '';
                    const dep = addr.state_district || addr.county || '';
                    const prov = addr.state || '';
                    const nomClass = String(n.class || n.category || '').toLowerCase();
                    const nomType = String(n.type || '').toLowerCase();
                    const esTipoLugar = ['city', 'town', 'village', 'suburb', 'neighbourhood', 'municipality', 'administrative', 'county', 'state'].includes(nomType);
                    // En OSM las parcelas con house_number suelen venir como class="place", type="house": NO borrar calle/altura
                    const esLugarNominatim = !calle || (['place', 'boundary'].includes(nomClass) && esTipoLugar && !altura);
                    const etiquetaLimpia = [
                        esLugarNominatim ? '' : [calle, altura].filter(Boolean).join(' '),
                        loc,
                        dep && dep !== loc ? dep : '',
                        prov
                    ].filter(Boolean).join(', ') || n.display_name;
                    const blobNorm = normalizarTokenTextoGeo(`${etiquetaLimpia} ${n.display_name || ''}`);
                    let coincidencias = 0;
                    for (const tok of tokensResto) {
                        if (blobNorm.includes(tok)) coincidencias += 1;
                    }
                    const coincideZonaNom = evaluarMatchZona(blobNorm);
                    const calleNomNorm = normalizarTokenTextoGeo(calle);
                    const coincideNumeroCalleNom = !tokenCallePedida || new RegExp(`\\b${tokenCallePedida}\\b`).test(calleNomNorm);
                    const bonusCalle = !esLugarNominatim && calle
                        ? (coincideNumeroCalleNom ? (altura && alturaBuscada && altura === alturaBuscada ? 95 : 55) : -35)
                        : 0;
                    let scoreNom;
                    if (tokensZona.length > 0 && !coincideZonaNom) {
                        scoreNom = 35 + coincidencias * 8 + Math.round(bonusCalle / 3);
                    } else if (priorizaLocalidadSobreCalle) {
                        if (esLugarNominatim) {
                            const esExactoNomLoc = normalizarTokenTextoGeo(loc || '') === partePrincipalNorm ||
                                normalizarTokenTextoGeo((n.name || '')) === partePrincipalNorm;
                            scoreNom = (esExactoNomLoc ? 185 : 145) + coincidencias * 22 + (tokensZona.length > 0 && coincideZonaNom ? 40 : 0);
                        } else {
                            scoreNom = 55 + coincidencias * 12 + (tokensZona.length > 0 && coincideZonaNom ? 25 : 0) + bonusCalle;
                        }
                    } else {
                        scoreNom = 85 + coincidencias * 25 + (tokensZona.length > 0 && coincideZonaNom ? 45 : 0) + bonusCalle;
                    }
                    registrarCandidato({
                        display_name: etiquetaLimpia,
                        lat: n.lat,
                        lng: n.lon,
                        calle: esLugarNominatim ? '' : calle,
                        altura: esLugarNominatim ? '' : altura,
                        localidad: loc,
                        partido: dep,
                        provincia: prov,
                        fuente: 'nominatim',
                        score: scoreNom
                    });
                }
            }
        } catch (nomErr) {
            console.warn('⚠️ [GeocoderAR] Fallback Nominatim omitido:', nomErr.message);
        }

        // Fallback secundario Photon (especialmente útil si Nominatim limitó rate o no resolvió calle/altura)
        const tieneCalleConScore = candidatos.some(c => Boolean(c.calle) && c.score >= 130);
        if (!tieneCalleConScore && (tieneAltura || empiezaConTipoVia || esEsquinaNumerada || esContextoLp)) {
            try {
                const phQuery = /la\s+plata|berisso|ensenada/i.test(nomQuery) ? nomQuery : `${qOsmBase}, La Plata`;
                const phResp = await consultarPhoton(phQuery, { sesgoLaPlata: esContextoLp });
                const feats = Array.isArray(phResp?.features) ? phResp.features : [];
                for (const f of feats) {
                    const coords = f?.geometry?.coordinates;
                    const props = f?.properties || {};
                    if (!Array.isArray(coords) || coords.length < 2) continue;
                    const lng = Number(coords[0]);
                    const lat = Number(coords[1]);
                    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
                    const calle = props.street || props.name || '';
                    const altura = props.housenumber ? String(props.housenumber) : '';
                    const loc = props.locality || props.district || props.city || '';
                    const dep = props.county || '';
                    const prov = props.state || '';
                    const esLugarPh = !props.street && ['city', 'town', 'village', 'district', 'locality'].includes(String(props.type || '').toLowerCase());
                    const etiquetaPh = [
                        esLugarPh ? '' : [calle, altura].filter(Boolean).join(' '),
                        loc,
                        dep && dep !== loc ? dep : '',
                        prov
                    ].filter(Boolean).join(', ');
                    const blobNorm = normalizarTokenTextoGeo(`${etiquetaPh} ${props.city || ''} ${props.county || ''}`);
                    const coincideZonaPh = evaluarMatchZona(blobNorm);
                    const bonusCallePh = !esLugarPh && props.street ? (altura && alturaBuscada && altura === alturaBuscada ? 90 : 50) : 0;
                    const scorePh = (tokensZona.length > 0 && !coincideZonaPh ? 35 : 85) + bonusCallePh + (coincideZonaPh ? 30 : 0);
                    registrarCandidato({
                        display_name: etiquetaPh || [calle, loc, prov].filter(Boolean).join(', '),
                        lat,
                        lng,
                        calle: esLugarPh ? '' : calle,
                        altura: esLugarPh ? '' : altura,
                        localidad: loc,
                        partido: dep,
                        provincia: prov,
                        fuente: 'photon',
                        score: scorePh
                    });
                }
            } catch (phErr) {
                console.warn('⚠️ [GeocoderAR] Fallback Photon omitido:', phErr.message);
            }
        }
    }

    let listaFinal = candidatos.slice();
    if (esContextoLp && listaFinal.length > 0) {
        const dentroGranLaPlata = listaFinal.filter(c => distanciaMetrosGeo(-34.9214, -57.9545, c.lat, c.lng) <= 35000);
        if (dentroGranLaPlata.length > 0) {
            listaFinal = dentroGranLaPlata;
        }
    }

    listaFinal.sort((a, b) => b.score - a.score);
    const topResultados = listaFinal.slice(0, 8).map(({ score, ...rest }) => rest);
    const salida = {
        resultados: topResultados,
        query_normalizada: qNorm,
        fuente_principal: topResultados[0]?.fuente || 'sin_resultados'
    };
    if (topResultados.length > 0) {
        setGeoCacheLimitado(_geoCacheBusquedaAr, cacheKey, salida);
    }
    return salida;
}

async function geocodificarInversoArgentina(latRaw, lngRaw) {
    const lat = Number(latRaw);
    const lng = Number(lngRaw);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
        const err = new Error('Coordenadas geográficas inválidas.');
        err.statusCode = 400;
        throw err;
    }

    const cacheKey = `${lat.toFixed(5)},${lng.toFixed(5)}`;
    const cached = getGeoCacheVigente(_geoCacheInversaAr, cacheKey);
    if (cached) {
        return cached;
    }

    let calle = '';
    let altura = '';
    let localidad = '';
    let partido = '';
    let provincia = '';
    let codigo_postal = '';
    let fuente = 'coordenadas';

    const [georefRes, nomRes] = await Promise.allSettled([
        georefDisponible()
            ? fetchJsonConTimeout(`https://apis.datos.gob.ar/georef/api/ubicacion?lat=${lat}&lon=${lng}`, {}, 2200)
            : Promise.reject(new Error('georef_cooldown')),
        (async () => {
            const ahora = Date.now();
            if (_ultimoHitNominatimMs && (ahora - _ultimoHitNominatimMs) < 1050) {
                await new Promise(r => setTimeout(r, 1050 - (ahora - _ultimoHitNominatimMs)));
            }
            _ultimoHitNominatimMs = Date.now();
            return fetchJsonConTimeout(
                `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&addressdetails=1`,
                {
                    headers: {
                        'User-Agent': 'LAMDA-Domicilios/1.0 (logistica@lamdaser.com)',
                        'Accept-Language': 'es-AR,es;q=0.9'
                    }
                },
                4500
            );
        })()
    ]);

    if (georefRes.status === 'fulfilled' && georefRes.value?.ubicacion) {
        const u = georefRes.value.ubicacion;
        partido = u.municipio?.nombre || u.departamento?.nombre || '';
        provincia = u.provincia?.nombre || '';
        fuente = 'georef_ubicacion';
    }

    if (nomRes.status === 'fulfilled' && nomRes.value) {
        const addr = nomRes.value.address || {};
        calle = addr.road || addr.pedestrian || addr.footway || '';
        altura = addr.house_number || '';
        localidad = addr.suburb || addr.town || addr.city || addr.village || addr.neighbourhood || localidad;
        partido = partido || addr.state_district || addr.county || '';
        provincia = provincia || addr.state || '';
        codigo_postal = addr.postcode || '';
        fuente = calle ? 'nominatim+georef' : fuente;
    }

    const display_name = [
        [calle, altura].filter(Boolean).join(' '),
        localidad,
        partido && partido !== localidad ? partido : '',
        provincia
    ].filter(Boolean).join(', ') || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

    const resumen_corto = [
        [calle, altura].filter(Boolean).join(' '),
        localidad || partido
    ].filter(Boolean).join(', ') || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

    const salida = {
        lat: Number(lat.toFixed(7)),
        lng: Number(lng.toFixed(7)),
        display_name,
        resumen_corto,
        calle,
        altura,
        localidad,
        partido,
        provincia,
        codigo_postal,
        fuente
    };
    setGeoCacheLimitado(_geoCacheInversaAr, cacheKey, salida);
    return salida;
}

module.exports = {
    normalizarClausulaGranLaPlataYEntreCalles,
    normalizarQueryGeocoderAr,
    geocodificarDireccionArgentina,
    geocodificarInversoArgentina
};
