'use strict';

/**
 * Servicio Puerta entre Nodos Compradores (:3002) y el Catálogo Maestro de Rutas (`public.logistica_rutas_maestras*`).
 *
 * REGLA DE MARCA BLANCA ESTRICTA:
 *   Ninguna respuesta destinada a tienda pública, cotizador público o tracking público
 *   puede exponer la palabra "LAMDA" (todo se presenta en nombre neutro o del Nodo).
 */

const GeoHelper = require('../../shared/geoPoligonoHelper');
const CalHelper = require('../../shared/rutasMaestrasCalendarioHelper');

// Área general de cobertura para modo "Captura Abierta" (Gran La Plata amplio: La Plata, Berisso, Ensenada, City Bell, Villa Elisa, Los Hornos, Tolosa, Ringuelet, etc.)
const BBOX_AREA_LOCAL_ABIERTA_DEFAULT = {
    minLat: -35.22,
    maxLat: -34.72,
    minLng: -58.28,
    maxLng: -57.70
};

const CENTRO_AREA_LOCAL_ABIERTA_DEFAULT = {
    lat: -34.9205,
    lng: -57.9536,
    bounds: [
        [-35.02, -58.08],
        [-34.83, -57.82]
    ]
};

function esModoCapturaAbiertaNodo(nodo = {}) {
    return Boolean(nodo?.modulos_activos?.ruta_local_captura_abierta);
}

function estaDentroAreaLocalAbierta(lat, lng) {
    const la = Number(lat);
    const ln = Number(lng);
    if (!Number.isFinite(la) || !Number.isFinite(ln)) return false;
    return (
        la >= BBOX_AREA_LOCAL_ABIERTA_DEFAULT.minLat &&
        la <= BBOX_AREA_LOCAL_ABIERTA_DEFAULT.maxLat &&
        ln >= BBOX_AREA_LOCAL_ABIERTA_DEFAULT.minLng &&
        ln <= BBOX_AREA_LOCAL_ABIERTA_DEFAULT.maxLng
    );
}

function sanitizarTextoPublicoMarcaBlanca(textoRaw = '', reemplazoNeutro = 'Envío a domicilio') {
    let txt = String(textoRaw || '').trim();
    if (!txt) return '';
    txt = txt
        .replace(/Ruta\s+Local\s+LAMDA/gi, reemplazoNeutro)
        .replace(/Log[ií]stica\s+local\s+LAMDA/gi, reemplazoNeutro)
        .replace(/recorrido\s+programado\s+LAMDA/gi, 'recorrido programado')
        .replace(/recorrido\s+LAMDA/gi, 'recorrido programado')
        .replace(/\bLAMDA\b/gi, '');
    return txt.replace(/\s{2,}/g, ' ').replace(/\s+·\s*$/, '').trim() || reemplazoNeutro;
}

function sanitizarTrackingPublicoMarcaBlanca(trackingRaw = '') {
    const raw = String(trackingRaw || '').trim();
    if (!raw) return null;
    if (/^LAMDA-LP-/i.test(raw)) {
        return raw.replace(/^LAMDA-LP-/i, 'ENV-');
    }
    if (/\blamda\b/i.test(raw)) {
        return raw.replace(/\blamda\b/gi, 'ENV').replace(/--+/g, '-');
    }
    return raw;
}

function formatearVentanaLimpia(diaEntregaNombre = '', ventanaRaw = '') {
    let v = sanitizarTextoPublicoMarcaBlanca(ventanaRaw || '09:00 a 16:00 hs', '09:00 a 16:00 hs');
    if (diaEntregaNombre) {
        const diaEsc = diaEntregaNombre.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        v = v.replace(new RegExp(`^${diaEsc}\\s+(?:de\\s+|a\\s+|·\\s*)?`, 'i'), '').trim();
    }
    return v || '09:00 a 16:00 hs';
}

function formatearPlazoEntregaLocal(calendario, franjaFallback = '') {
    const asig = calendario?.asignada;
    if (!asig) {
        return sanitizarTextoPublicoMarcaBlanca(franjaFallback || 'Entrega coordinada', 'Entrega coordinada');
    }
    const vLimpia = formatearVentanaLimpia(asig.dia_entrega_nombre, asig.ventana_retiro || franjaFallback);
    return `${asig.dia_entrega_nombre} ${asig.fecha_entrega_corta} · ${vLimpia}`;
}

function normalizarCoordenadaCheckout(latRaw, lngRaw) {
    if (latRaw === null || latRaw === undefined || latRaw === '' || lngRaw === null || lngRaw === undefined || lngRaw === '') {
        return { valida: false, lat: null, lng: null };
    }
    const p = GeoHelper.normalizarPunto({ lat: latRaw, lng: lngRaw });
    if (!p || (p.lat === 0 && p.lng === 0)) {
        return { valida: false, lat: null, lng: null };
    }
    return { valida: true, lat: p.lat, lng: p.lng };
}

function calcularCentroYBoundsZonas(zonas = []) {
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;

    for (const z of zonas) {
        const bMinLat = Number(z.bbox_min_lat);
        const bMaxLat = Number(z.bbox_max_lat);
        const bMinLng = Number(z.bbox_min_lng);
        const bMaxLng = Number(z.bbox_max_lng);
        if ([bMinLat, bMaxLat, bMinLng, bMaxLng].every(Number.isFinite)) {
            if (bMinLat < minLat) minLat = bMinLat;
            if (bMaxLat > maxLat) maxLat = bMaxLat;
            if (bMinLng < minLng) minLng = bMinLng;
            if (bMaxLng > maxLng) maxLng = bMaxLng;
            continue;
        }
        const poli = GeoHelper.normalizarPoligono(z.poligono_json);
        if (poli.length >= 3) {
            const box = GeoHelper.calcularBboxYCentroide(poli);
            if (box.bbox_min_lat != null) {
                if (box.bbox_min_lat < minLat) minLat = box.bbox_min_lat;
                if (box.bbox_max_lat > maxLat) maxLat = box.bbox_max_lat;
                if (box.bbox_min_lng < minLng) minLng = box.bbox_min_lng;
                if (box.bbox_max_lng > maxLng) maxLng = box.bbox_max_lng;
            }
        }
    }

    if (![minLat, maxLat, minLng, maxLng].every(Number.isFinite)) {
        return null;
    }

    return {
        lat: Number(((minLat + maxLat) / 2).toFixed(6)),
        lng: Number(((minLng + maxLng) / 2).toFixed(6)),
        bounds: [
            [Number(minLat.toFixed(6)), Number(minLng.toFixed(6))],
            [Number(maxLat.toFixed(6)), Number(maxLng.toFixed(6))]
        ]
    };
}

async function _cargarRutasYZonasNodo(queryRunner, nodoId) {
    const regCheck = await queryRunner.query(
        `SELECT to_regclass('public.logistica_rutas_maestras') AS tbl`
    );
    if (!regCheck.rows[0]?.tbl) {
        return { links: [], zonasPorRuta: new Map(), allZonas: [] };
    }

    const linksRes = await queryRunner.query(`
        SELECT
            lrmn.*,
            rm.codigo AS ruta_codigo,
            rm.nombre AS ruta_nombre,
            rm.color AS ruta_color,
            rm.dia_semana_entrega,
            rm.franja_horaria_entrega,
            rm.cierre_dia_semana,
            rm.cierre_hora,
            rm.excepciones_calendario,
            rm.tarifa_neta_default,
            rm.envio_gratis_desde_default
        FROM public.logistica_rutas_maestras_nodos lrmn
        JOIN public.logistica_rutas_maestras rm ON rm.id = lrmn.ruta_maestra_id
        WHERE lrmn.nodo_id = $1::int
          AND lrmn.autorizado_lamda = true
          AND lrmn.activo_nodo = true
          AND rm.activo = true
        ORDER BY lrmn.prioridad ASC, rm.dia_semana_entrega ASC, rm.id ASC
    `, [Number(nodoId)]);

    const links = linksRes.rows;
    if (links.length === 0) {
        return { links: [], zonasPorRuta: new Map(), allZonas: [] };
    }

    const rutaIds = links.map(l => Number(l.ruta_maestra_id));
    const zonasRes = await queryRunner.query(`
        SELECT *
        FROM public.logistica_rutas_maestras_zonas
        WHERE ruta_maestra_id = ANY($1::int[])
          AND activo = true
        ORDER BY ruta_maestra_id ASC, orden ASC, id ASC
    `, [rutaIds]);

    const zonasPorRuta = new Map();
    for (const z of zonasRes.rows) {
        const rid = Number(z.ruta_maestra_id);
        if (!zonasPorRuta.has(rid)) zonasPorRuta.set(rid, []);
        zonasPorRuta.get(rid).push(z);
    }

    return { links, zonasPorRuta, allZonas: zonasRes.rows };
}

/**
 * Resumen Marca Blanca para `/api/produccion/nodos/portal/:slug`
 */
async function obtenerResumenRutasMaestrasParaNodo(queryRunner, nodo, opciones = {}) {
    const capturaAbierta = esModoCapturaAbiertaNodo(nodo);
    const coberturaNacApagada = nodo?.config_paqueteria?.cobertura_nacional_activa === false;
    if (!nodo || !nodo.id) {
        return {
            tiene_rutas_locales: false,
            solo_ruta_local: false,
            modo_captura_abierta: false,
            cantidad_rutas: 0,
            rutas_resumen: [],
            poligonos_cobertura: [],
            centro_mapa: null,
            calendario_combinado: null
        };
    }

    const { links, zonasPorRuta, allZonas } = await _cargarRutasYZonasNodo(queryRunner, nodo.id);
    if (links.length === 0) {
        return {
            tiene_rutas_locales: false,
            solo_ruta_local: Boolean(capturaAbierta && coberturaNacApagada),
            modo_captura_abierta: capturaAbierta,
            cantidad_rutas: 0,
            rutas_resumen: [],
            poligonos_cobertura: [],
            centro_mapa: capturaAbierta ? CENTRO_AREA_LOCAL_ABIERTA_DEFAULT : null,
            calendario_combinado: null
        };
    }

    const fechaReferencia = opciones.fechaReferencia || null;
    const calendarios = [];
    const rutasResumen = [];
    const poligonosCobertura = [];
    let todasSoloLocal = true;

    for (const link of links) {
        const modoCoex = String(link.modo_coexistencia_postal || 'SOLO_RUTA_LOCAL').toUpperCase();
        if (modoCoex !== 'SOLO_RUTA_LOCAL') todasSoloLocal = false;

        const cal = capturaAbierta
            ? null
            : CalHelper.calcularProximasSalidasRuta(link, {
                fechaReferencia,
                nombreMarcaNodo: nodo.nombre_marca,
                configReceso: nodo.config_receso || null
            });
        if (cal) calendarios.push(cal);

        const tarifaBase = link.tarifa_neta_override !== null
            ? Number(link.tarifa_neta_override)
            : Number(link.tarifa_neta_default || 0);
        const gratisDesde = link.envio_gratis_desde_override !== null
            ? Number(link.envio_gratis_desde_override)
            : Number(link.envio_gratis_desde_default || 0);

        rutasResumen.push({
            ruta_maestra_id: Number(link.ruta_maestra_id),
            titulo_checkout: capturaAbierta
                ? 'Envío a domicilio'
                : sanitizarTextoPublicoMarcaBlanca(cal?.titulo_publico, 'Envío a domicilio'),
            dia_semana_entrega: link.dia_semana_entrega,
            dia_entrega_nombre: CalHelper.DIAS_SEMANA_0_A_6[link.dia_semana_entrega] || '',
            franja_horaria_entrega: capturaAbierta
                ? 'Día y horario a confirmar según tu zona'
                : formatearVentanaLimpia(
                    CalHelper.DIAS_SEMANA_0_A_6[link.dia_semana_entrega],
                    link.franja_horaria_entrega
                ),
            plazo_label: capturaAbierta
                ? 'Día de entrega a confirmar según tu ubicación'
                : formatearPlazoEntregaLocal(cal, link.franja_horaria_entrega),
            modo_coexistencia_postal: modoCoex,
            tarifa_neta_base: Number(tarifaBase.toFixed(2)),
            envio_gratis_desde: Number(gratisDesde.toFixed(2)),
            es_sin_cargo_base: tarifaBase <= 0,
            calendario: cal
        });

        if (!capturaAbierta) {
            const zonas = zonasPorRuta.get(Number(link.ruta_maestra_id)) || [];
            for (const z of zonas) {
                const poli = GeoHelper.normalizarPoligono(z.poligono_json);
                if (poli.length >= 3) {
                    poligonosCobertura.push({
                        ruta_maestra_id: Number(link.ruta_maestra_id),
                        zona_id: Number(z.id),
                        zona_nombre: sanitizarTextoPublicoMarcaBlanca(
                            z.nombre || CalHelper.DIAS_SEMANA_0_A_6[link.dia_semana_entrega] || 'Zona de entrega',
                            'Zona de entrega'
                        ),
                        color: link.ruta_color || '#0ea5e9',
                        dia_entrega_nombre: CalHelper.DIAS_SEMANA_0_A_6[link.dia_semana_entrega] || '',
                        poligono_json: poli
                    });
                }
            }
        }
    }

    const calendarioCombinado = capturaAbierta ? null : CalHelper.combinarCalendariosMultiRuta(calendarios);
    const centroMapa = capturaAbierta
        ? CENTRO_AREA_LOCAL_ABIERTA_DEFAULT
        : calcularCentroYBoundsZonas(allZonas);

    return {
        tiene_rutas_locales: true,
        solo_ruta_local: Boolean(todasSoloLocal || coberturaNacApagada),
        modo_captura_abierta: capturaAbierta,
        cantidad_rutas: links.length,
        rutas_resumen: rutasResumen,
        poligonos_cobertura: capturaAbierta ? [] : poligonosCobertura,
        centro_mapa: centroMapa,
        calendario_combinado: calendarioCombinado
    };
}

/**
 * Evalúa opciones reales de entrega para el checkout del Nodo (100% Marca Blanca).
 */
async function evaluarOpcionesRutasMaestrasParaCheckout(queryRunner, nodo, params = {}) {
    const capturaAbierta = esModoCapturaAbiertaNodo(nodo);
    const coberturaNacApagada = nodo?.config_paqueteria?.cobertura_nacional_activa === false;
    const { links, zonasPorRuta, allZonas } = await _cargarRutasYZonasNodo(queryRunner, nodo.id);
    if (links.length === 0) {
        return {
            tiene_rutas_locales: false,
            solo_ruta_local: Boolean(capturaAbierta && coberturaNacApagada),
            modo_captura_abierta: capturaAbierta,
            modo_coexistencia_dominante: (capturaAbierta && coberturaNacApagada) ? 'SOLO_RUTA_LOCAL' : null,
            poligonos_cobertura: [],
            centro_mapa: capturaAbierta ? CENTRO_AREA_LOCAL_ABIERTA_DEFAULT : null,
            opciones: []
        };
    }

    const coords = normalizarCoordenadaCheckout(params.latitud, params.longitud);
    const cpNorm = GeoHelper.normalizarCodigoPostal(params.codigoPostal || '');
    const subtotal = Math.max(0, Number(params.subtotalProductos) || 0);
    const cfgPaq = params.cfgPaq || {};
    const calcularGrossUpFn = typeof params.calcularGrossUpFleteFn === 'function'
        ? params.calcularGrossUpFleteFn
        : ((neto, alic) => ({
            costo_flete_real_api: Number(neto.toFixed(2)),
            precio_final_cliente: alic > 0 ? Math.ceil(neto / (1 - alic / 100)) : Number(neto.toFixed(2)),
            cobertura_fiscal_flete: alic > 0 ? Number((Math.ceil(neto / (1 - alic / 100)) - neto).toFixed(2)) : 0,
            alicuota_cobertura_flete_pct: alic
        }));

    if (capturaAbierta) {
        let todasSoloLocalAb = true;
        let hayReemplazarPostalAb = false;
        let linkTarifaRef = links[0];
        let menorTarifa = Infinity;

        for (const lk of links) {
            const mCoex = String(lk.modo_coexistencia_postal || 'SOLO_RUTA_LOCAL').toUpperCase();
            if (mCoex !== 'SOLO_RUTA_LOCAL') todasSoloLocalAb = false;
            if (mCoex === 'REEMPLAZAR_POSTAL') hayReemplazarPostalAb = true;
            const tCand = lk.tarifa_neta_override !== null
                ? Number(lk.tarifa_neta_override)
                : Number(lk.tarifa_neta_default || 0);
            if (tCand < menorTarifa) {
                menorTarifa = tCand;
                linkTarifaRef = lk;
            }
        }

        const modoDominanteAb = (todasSoloLocalAb || coberturaNacApagada)
            ? 'SOLO_RUTA_LOCAL'
            : (hayReemplazarPostalAb ? 'REEMPLAZAR_POSTAL' : 'PRIORIZAR_CON_POSTAL');

        if (!coords.valida || !estaDentroAreaLocalAbierta(coords.lat, coords.lng)) {
            return {
                tiene_rutas_locales: true,
                solo_ruta_local: Boolean(todasSoloLocalAb || coberturaNacApagada),
                modo_captura_abierta: true,
                modo_coexistencia_dominante: modoDominanteAb,
                poligonos_cobertura: [],
                centro_mapa: CENTRO_AREA_LOCAL_ABIERTA_DEFAULT,
                coordenada_evaluada: coords.valida ? { lat: coords.lat, lng: coords.lng } : null,
                opciones: []
            };
        }

        const tarifaNetaBase = Number.isFinite(menorTarifa) ? Math.max(0, menorTarifa) : 0;
        const umbralGratis = linkTarifaRef.envio_gratis_desde_override !== null
            ? Number(linkTarifaRef.envio_gratis_desde_override)
            : Number(linkTarifaRef.envio_gratis_desde_default || 0);
        const esGratis = tarifaNetaBase <= 0 || (umbralGratis > 0 && subtotal >= umbralGratis);
        const alicPct = esGratis ? 0 : Math.max(0, Number(cfgPaq.alicuota_cobertura_flete_pct ?? 2.5));
        const gu = esGratis
            ? { costo_flete_real_api: 0, precio_final_cliente: 0, cobertura_fiscal_flete: 0, alicuota_cobertura_flete_pct: 0 }
            : calcularGrossUpFn(tarifaNetaBase, alicPct);
        const faltanteGratis = (!esGratis && umbralGratis > subtotal)
            ? Number((umbralGratis - subtotal).toFixed(2))
            : 0;

        return {
            tiene_rutas_locales: true,
            solo_ruta_local: Boolean(todasSoloLocalAb || coberturaNacApagada),
            modo_captura_abierta: true,
            modo_coexistencia_dominante: modoDominanteAb,
            poligonos_cobertura: [],
            centro_mapa: CENTRO_AREA_LOCAL_ABIERTA_DEFAULT,
            coordenada_evaluada: { lat: coords.lat, lng: coords.lng },
            opciones: [{
                opcion_id: 'RUTA_LOCAL_ABIERTA:0',
                ruta_maestra_id: null,
                ruta_maestra_zona_id: null,
                es_ruta_local_programada: true,
                es_captura_abierta: true,
                proveedor_api: 'ENVIO_LOCAL_PROGRAMADO',
                operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                carrier_id: 'ENVIO_LOCAL',
                carrier_nombre: 'Envío a domicilio',
                service_type: 'CAPTURA_ABIERTA',
                logistic_type: 'reparto_local_programado',
                modalidad_postal: 'DOMICILIO',
                modo_coexistencia_postal: modoDominanteAb,
                origen_cobertura: 'CAPTURA_ABIERTA_LOCAL',
                pendiente_confirmacion_pin: false,
                zona_local_codigo: 'CAPTURA_ABIERTA',
                zona_local_nombre: 'Gran La Plata',
                dia_semana_entrega: null,
                dia_entrega_nombre: 'A confirmar',
                fecha_entrega_iso: new Date().toISOString().slice(0, 10),
                fecha_entrega_corta: null,
                franja_horaria_entrega: 'Día y horario a confirmar según tu zona',
                timestamp_entrega: null,
                timestamp_corte: null,
                cierre_dia_nombre: null,
                cierre_hora: null,
                label_corte: null,
                es_excepcion: false,
                motivo_excepcion: null,
                plazo_label: 'Día de entrega a confirmar según tu ubicación',
                fecha_estimada: new Date().toISOString().slice(0, 10),
                calendario: null,
                prioridad: Number(linkTarifaRef.prioridad || 10),
                costo_flete_real_api: gu.costo_flete_real_api,
                cobertura_fiscal_flete: gu.cobertura_fiscal_flete,
                alicuota_cobertura_flete_pct: gu.alicuota_cobertura_flete_pct,
                precio_final_cliente: gu.precio_final_cliente,
                bonificado: esGratis,
                bonificado_por_zona: tarifaNetaBase <= 0,
                bonificado_por_monto: tarifaNetaBase > 0 && esGratis,
                envio_local_gratis_desde_monto: umbralGratis,
                faltante_envio_local_gratis: faltanteGratis,
                desglose_montos: {
                    price: gu.costo_flete_real_api,
                    price_insurance: 0,
                    price_incl_tax: gu.costo_flete_real_api,
                    cobertura_fiscal_flete: gu.cobertura_fiscal_flete,
                    alicuota_cobertura_flete_pct: gu.alicuota_cobertura_flete_pct,
                    precio_final_cliente: gu.precio_final_cliente
                },
                tags: esGratis ? ['envio_local_gratis'] : ['envio_local'],
                pickup_points: []
            }]
        };
    }

    const domicilioVecinoId = Number(params.domicilioVecinoId || params.nodoVecinoDomicilioId || 0) || null;
    let vecinoId = Number(params.vecinoId || 0) || null;
    if (domicilioVecinoId && !vecinoId) {
        const dOwnerRes = await queryRunner.query(
            `SELECT vecino_id
             FROM public.nodos_vecinos_domicilios
             WHERE id = $1::int AND nodo_id = $2::int AND activo = true
             LIMIT 1`,
            [domicilioVecinoId, Number(nodo.id)]
        );
        vecinoId = dOwnerRes.rows[0]?.vecino_id ? Number(dOwnerRes.rows[0].vecino_id) : null;
    }
    if (!vecinoId && params.telefonoVecino) {
        const telDig = String(params.telefonoVecino).replace(/\D+/g, '');
        if (telDig.length >= 8) {
            const ult8 = telDig.slice(-8);
            const vRes = await queryRunner.query(
                `SELECT id
                 FROM public.nodos_vecinos
                 WHERE nodo_id = $1::int
                   AND (
                     telefono_normalizado = $2
                     OR RIGHT(REGEXP_REPLACE(COALESCE(telefono_normalizado, telefono_whatsapp, ''), '[^0-9]', '', 'g'), 8) = $3
                   )
                 ORDER BY id DESC
                 LIMIT 1`,
                [Number(nodo.id), telDig, ult8]
            );
            vecinoId = vRes.rows[0]?.id ? Number(vRes.rows[0].id) : null;
        }
    }

    const rutaIds = links.map(l => Number(l.ruta_maestra_id));
    const asigPorRuta = new Map();
    if (vecinoId || domicilioVecinoId) {
        const asigsRes = await queryRunner.query(
            `SELECT ruta_maestra_id, nodo_vecino_id, nodo_vecino_domicilio_id, tipo_regla
             FROM public.logistica_rutas_maestras_asignaciones
             WHERE ruta_maestra_id = ANY($1::int[])
               AND (
                   ($2::int IS NOT NULL AND nodo_vecino_domicilio_id = $2::int)
                   OR ($3::int IS NOT NULL AND nodo_vecino_id = $3::int)
               )`,
            [rutaIds, domicilioVecinoId, vecinoId]
        );
        for (const a of asigsRes.rows) {
            const ridKey = Number(a.ruta_maestra_id);
            const esDomMatch = Boolean(domicilioVecinoId && a.nodo_vecino_domicilio_id && Number(a.nodo_vecino_domicilio_id) === domicilioVecinoId);
            // Precedencia determinista: domicilio puntual prevalece sobre regla general del vecino
            if (!asigPorRuta.has(ridKey) || esDomMatch) {
                asigPorRuta.set(ridKey, String(a.tipo_regla || '').toUpperCase());
            }
        }
    }

    const poligonosCobertura = [];
    const opciones = [];
    let todasSoloLocal = true;
    let hayReemplazarPostal = false;

    for (const link of links) {
        const rid = Number(link.ruta_maestra_id);
        const modoCoex = String(link.modo_coexistencia_postal || 'SOLO_RUTA_LOCAL').toUpperCase();
        if (modoCoex !== 'SOLO_RUTA_LOCAL') todasSoloLocal = false;
        if (modoCoex === 'REEMPLAZAR_POSTAL') hayReemplazarPostal = true;

        const zonas = zonasPorRuta.get(rid) || [];
        for (const z of zonas) {
            const poli = GeoHelper.normalizarPoligono(z.poligono_json);
            if (poli.length >= 3) {
                poligonosCobertura.push({
                    ruta_maestra_id: rid,
                    zona_id: Number(z.id),
                    zona_nombre: sanitizarTextoPublicoMarcaBlanca(
                        z.nombre || CalHelper.DIAS_SEMANA_0_A_6[link.dia_semana_entrega] || 'Zona de entrega',
                        'Zona de entrega'
                    ),
                    color: link.ruta_color || '#0ea5e9',
                    dia_entrega_nombre: CalHelper.DIAS_SEMANA_0_A_6[link.dia_semana_entrega] || '',
                    poligono_json: poli
                });
            }
        }

        const reglaAsig = asigPorRuta.get(rid) || null;
        if (reglaAsig === 'EXCLUIR') continue;

        let origenCobertura = null;
        let zonaMatch = null;
        let pendienteConfirmacionPin = false;

        if (reglaAsig === 'INCLUIR') {
            origenCobertura = 'ASIGNACION_EXPLICITA';
            zonaMatch = zonas[0] || null;
        } else if (coords.valida) {
            for (const z of zonas) {
                const dentro = GeoHelper.estaPuntoDentroDePoligono(coords.lat, coords.lng, z.poligono_json, {
                    bbox: z,
                    incluirBorde: true
                });
                if (dentro) {
                    origenCobertura = 'POLIGONO_GPS';
                    zonaMatch = z;
                    break;
                }
            }
        } else if (cpNorm) {
            for (const z of zonas) {
                const cpsZona = Array.isArray(z.codigos_postales) ? z.codigos_postales : [];
                if (cpsZona.includes(cpNorm)) {
                    origenCobertura = 'CODIGO_POSTAL_ORIENTATIVO';
                    zonaMatch = z;
                    pendienteConfirmacionPin = true;
                    break;
                }
            }
        }

        if (!origenCobertura) continue;

        const cal = CalHelper.calcularProximasSalidasRuta(link, {
            fechaReferencia: params.fechaReferencia || null,
            nombreMarcaNodo: nodo.nombre_marca,
            configReceso: nodo.config_receso || null
        });
        const asig = cal.asignada;
        if (!asig) continue;

        const tarifaNetaBase = link.tarifa_neta_override !== null
            ? Number(link.tarifa_neta_override)
            : (zonaMatch && zonaMatch.tarifa_neta_override !== null
                ? Number(zonaMatch.tarifa_neta_override)
                : Number(link.tarifa_neta_default || 0));

        const umbralGratis = link.envio_gratis_desde_override !== null
            ? Number(link.envio_gratis_desde_override)
            : (zonaMatch && zonaMatch.envio_gratis_desde_override !== null
                ? Number(zonaMatch.envio_gratis_desde_override)
                : Number(link.envio_gratis_desde_default || 0));

        const esGratis = tarifaNetaBase <= 0 || (umbralGratis > 0 && subtotal >= umbralGratis);
        const alicPct = esGratis ? 0 : Math.max(0, Number(cfgPaq.alicuota_cobertura_flete_pct ?? 2.5));
        const gu = esGratis
            ? { costo_flete_real_api: 0, precio_final_cliente: 0, cobertura_fiscal_flete: 0, alicuota_cobertura_flete_pct: 0 }
            : calcularGrossUpFn(tarifaNetaBase, alicPct);
        const faltanteGratis = (!esGratis && umbralGratis > subtotal)
            ? Number((umbralGratis - subtotal).toFixed(2))
            : 0;

        const tituloPublico = sanitizarTextoPublicoMarcaBlanca(
            cal.titulo_publico || `Envío a domicilio · ${asig.dia_entrega_nombre}`,
            `Envío a domicilio · ${asig.dia_entrega_nombre}`
        );
        const plazoLabel = formatearPlazoEntregaLocal(cal, link.franja_horaria_entrega);
        const zonaId = zonaMatch ? Number(zonaMatch.id) : 0;

        opciones.push({
            opcion_id: `RUTA_LOCAL:${rid}:${zonaId}`,
            ruta_maestra_id: rid,
            ruta_maestra_zona_id: zonaMatch ? Number(zonaMatch.id) : null,
            es_ruta_local_programada: true,
            proveedor_api: 'ENVIO_LOCAL_PROGRAMADO',
            operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
            carrier_id: 'ENVIO_LOCAL',
            carrier_nombre: tituloPublico,
            service_type: zonaMatch?.codigo || `RUTA_${rid}`,
            logistic_type: 'reparto_local_programado',
            modalidad_postal: 'DOMICILIO',
            modo_coexistencia_postal: modoCoex,
            origen_cobertura: origenCobertura,
            pendiente_confirmacion_pin: pendienteConfirmacionPin,
            zona_local_codigo: zonaMatch?.codigo || `RUTA_${rid}`,
            zona_local_nombre: sanitizarTextoPublicoMarcaBlanca(zonaMatch?.nombre || 'Zona de entrega', 'Zona de entrega'),
            dia_semana_entrega: link.dia_semana_entrega,
            dia_entrega_nombre: asig.dia_entrega_nombre,
            fecha_entrega_iso: asig.fecha_entrega_iso,
            fecha_entrega_corta: asig.fecha_entrega_corta,
            franja_horaria_entrega: formatearVentanaLimpia(asig.dia_entrega_nombre, asig.ventana_retiro),
            timestamp_entrega: asig.timestamp_entrega,
            timestamp_corte: asig.timestamp_corte,
            cierre_dia_nombre: asig.cierre_dia_nombre,
            cierre_hora: asig.cierre_hora,
            label_corte: asig.label_corte,
            es_excepcion: Boolean(asig.es_excepcion),
            motivo_excepcion: asig.motivo_excepcion || null,
            plazo_label: plazoLabel,
            fecha_estimada: asig.fecha_entrega_iso,
            calendario: cal,
            prioridad: Number(link.prioridad || 10),
            costo_flete_real_api: gu.costo_flete_real_api,
            cobertura_fiscal_flete: gu.cobertura_fiscal_flete,
            alicuota_cobertura_flete_pct: gu.alicuota_cobertura_flete_pct,
            precio_final_cliente: gu.precio_final_cliente,
            bonificado: esGratis,
            bonificado_por_zona: tarifaNetaBase <= 0,
            bonificado_por_monto: tarifaNetaBase > 0 && esGratis,
            envio_local_gratis_desde_monto: umbralGratis,
            faltante_envio_local_gratis: faltanteGratis,
            desglose_montos: {
                price: gu.costo_flete_real_api,
                price_insurance: 0,
                price_incl_tax: gu.costo_flete_real_api,
                cobertura_fiscal_flete: gu.cobertura_fiscal_flete,
                alicuota_cobertura_flete_pct: gu.alicuota_cobertura_flete_pct,
                precio_final_cliente: gu.precio_final_cliente
            },
            tags: esGratis ? ['envio_local_gratis'] : ['envio_local'],
            pickup_points: []
        });
    }

    opciones.sort((a, b) => {
        const ta = a.timestamp_entrega ?? Number.MAX_SAFE_INTEGER;
        const tb = b.timestamp_entrega ?? Number.MAX_SAFE_INTEGER;
        if (ta !== tb) return ta - tb;
        if (a.prioridad !== b.prioridad) return a.prioridad - b.prioridad;
        return a.ruta_maestra_id - b.ruta_maestra_id;
    });

    const modoDominante = (todasSoloLocal || coberturaNacApagada)
        ? 'SOLO_RUTA_LOCAL'
        : (hayReemplazarPostal ? 'REEMPLAZAR_POSTAL' : 'PRIORIZAR_CON_POSTAL');

    return {
        tiene_rutas_locales: true,
        solo_ruta_local: Boolean(todasSoloLocal || coberturaNacApagada),
        modo_captura_abierta: false,
        modo_coexistencia_dominante: modoDominante,
        poligonos_cobertura: poligonosCobertura,
        centro_mapa: calcularCentroYBoundsZonas(allZonas),
        coordenada_evaluada: coords.valida ? { lat: coords.lat, lng: coords.lng } : null,
        opciones
    };
}

module.exports = {
    sanitizarTextoPublicoMarcaBlanca,
    sanitizarTrackingPublicoMarcaBlanca,
    formatearVentanaLimpia,
    formatearPlazoEntregaLocal,
    normalizarCoordenadaCheckout,
    esModoCapturaAbiertaNodo,
    estaDentroAreaLocalAbierta,
    obtenerResumenRutasMaestrasParaNodo,
    evaluarOpcionesRutasMaestrasParaCheckout
};
