'use strict';

/**
 * Servicio de Libreta Multi-Domicilio y Franjas Horarias Estructuradas por Comprador
 * ------------------------------------------------------------------------------------
 * - Fuente de verdad relacional: `public.nodos_vecinos_domicilios`.
 * - Autenticación pública estricta por `portal_token` criptográfico (nunca por teléfono solo).
 * - Espejo automático e idempotente hacia `nodos_vecinos.domicilios_guardados` (retrocompatibilidad).
 * - Validación estricta de franjas horarias con `src/shared/franjaHorariaHelper.js` (cero texto libre).
 * - 100% Marca Blanca en respuestas públicas (cero menciones a "LAMDA").
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../config/database');
const FranjaHelper = require('../../shared/franjaHorariaHelper');
const coberturaBarrialHelper = require('../../shared/coberturaBarrialHelper');
const { esSesionPortalTokenVigente } = require('../utils/nodosIdentidadHelpers');

const MIGRATION_13_PATH = path.resolve(__dirname, '../../../migrations/13_nodos_vecinos_domicilios.sql');
const AMBITOS_VALIDOS = new Set(['LOCAL', 'BARRIAL', 'POSTAL']);
const TIPOS_DOMICILIO_VALIDOS = new Set(['CASA', 'DEPTO', 'BARRIO_CERRADO', 'LOCAL', 'OTRO']);

let _esquemaLibretaPromise = null;

function crearErrorHttp(statusCode, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
}

function _sanitizarCoord(latRaw, lngRaw) {
    if (latRaw === null || latRaw === undefined || latRaw === '') return null;
    if (lngRaw === null || lngRaw === undefined || lngRaw === '') return null;
    const lat = Number(latRaw);
    const lng = Number(lngRaw);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0 || lng === 0) return null;
    if (lat < -60 || lat > -20 || lng < -76 || lng > -52) return null;
    return { lat: Number(lat.toFixed(7)), lng: Number(lng.toFixed(7)) };
}

function _formatearHoraDb(val) {
    if (!val) return null;
    const s = String(val).trim();
    if (/^\d{2}:\d{2}(:\d{2})?$/.test(s)) return s.slice(0, 5);
    return null;
}

function resolverAmbitoDefaultParaNodo(nodoRow = {}) {
    const perfil = String(nodoRow?.perfil_operativo || '').trim().toUpperCase();
    const tieneRepartoBarrial = Boolean(nodoRow?.permitir_reparto_propio || nodoRow?.permitir_envio_barrial);
    if (tieneRepartoBarrial && perfil !== 'REDES') {
        return 'BARRIAL';
    }
    return 'LOCAL';
}

function evaluarCoberturaDomicilioParaNodo(domPub = {}, nodoRow = {}) {
    const latNum = domPub.latitud != null ? Number(domPub.latitud) : null;
    const lngNum = domPub.longitud != null ? Number(domPub.longitud) : null;
    const tienePin = Number.isFinite(latNum) && Number.isFinite(lngNum) && latNum !== 0 && lngNum !== 0;
    const nLat = nodoRow?.nm_latitud ?? nodoRow?.latitud ?? null;
    const nLng = nodoRow?.nm_longitud ?? nodoRow?.longitud ?? null;
    const barrio = nodoRow?.nm_barrio_zona ?? nodoRow?.barrio_zona ?? '';
    const ev = coberturaBarrialHelper.evaluarCoberturaBarrial(
        tienePin ? latNum : null,
        tienePin ? lngNum : null,
        nodoRow?.config_envio_barrial || {},
        {
            cargoBase: Number(nodoRow?.cargo_envio_barrial || 0),
            subtotalProductos: 0,
            nodoLat: nLat != null ? Number(nLat) : null,
            nodoLng: nLng != null ? Number(nLng) : null,
            barrioNombre: barrio
        }
    );
    return {
        restringido: Boolean(ev.restringido),
        permitido: Boolean(ev.permitido),
        estado: ev.estado,
        zona_codigo: ev.zona_codigo,
        zona_nombre: ev.zona_nombre,
        cargo_efectivo: ev.cargo_efectivo != null ? Number(ev.cargo_efectivo) : null,
        distancia_centro_metros: ev.distancia_centro_metros != null ? Number(ev.distancia_centro_metros) : null,
        mensaje_personalizado: ev.mensaje_personalizado || '',
        tiene_pin_gps: tienePin,
        permitir_retiro_nodo: Boolean(nodoRow?.permitir_retiro_nodo),
        permitir_encomienda: Boolean(nodoRow?.permitir_encomienda)
    };
}

function formatearDomicilioLibretaPublico(row) {
    if (!row || typeof row !== 'object') return null;
    const fDesde = _formatearHoraDb(row.franja_desde);
    const fHasta = _formatearHoraDb(row.franja_hasta);
    const fNorm = (row.franja_codigo && fDesde && fHasta)
        ? FranjaHelper.normalizarFranjaHoraria({ franja_codigo: row.franja_codigo, franja_desde: fDesde, franja_hasta: fHasta })
        : null;
    const iconoNorm = String(row.icono || 'CASA').toUpperCase();
    const metaIco = FranjaHelper.ICONOS_DOMICILIO_META[iconoNorm] || FranjaHelper.ICONOS_DOMICILIO_META.CASA;
    const aliasLimpio = FranjaHelper.sanitizarAliasDomicilioLegible(row.alias, iconoNorm);
    const dirPrincipal = FranjaHelper.formatearDireccionCalleAlturaLegible(row.calle, row.altura, Boolean(row.sin_numero));
    const localidadLimpia = row.localidad ? String(row.localidad).trim() : '';
    const resumenPartes = [
        dirPrincipal,
        row.piso_depto ? String(row.piso_depto).trim() : '',
        localidadLimpia
    ].filter(Boolean);

    return {
        id: Number(row.id),
        vecino_id: Number(row.vecino_id),
        nodo_id: Number(row.nodo_id),
        legacy_uid: row.legacy_uid || `dom_${row.id}`,
        ambito: String(row.ambito || 'LOCAL').toUpperCase(),
        alias: aliasLimpio,
        icono: iconoNorm,
        emoji: metaIco.emoji,
        es_predeterminado: Boolean(row.es_predeterminado),
        tipo_domicilio: String(row.tipo_domicilio || 'CASA').toUpperCase(),
        domicilio_tipo_otro: row.domicilio_tipo_otro || null,
        calle: row.calle || '',
        altura: row.sin_numero ? 'S/N' : (row.altura || ''),
        sin_numero: Boolean(row.sin_numero),
        piso_depto: row.piso_depto || null,
        entrecalles: row.entrecalles || null,
        referencia: row.referencia || null,
        localidad: localidadLimpia || null,
        provincia_codigo: row.provincia_codigo || null,
        provincia_nombre: row.provincia_nombre || null,
        cp: row.cp || null,
        latitud: row.latitud != null ? Number(row.latitud) : null,
        longitud: row.longitud != null ? Number(row.longitud) : null,
        gps_origen: row.gps_origen || null,
        franja_codigo: fNorm && fNorm.ok && !fNorm.vacia ? fNorm.franja_codigo : (row.franja_codigo || null),
        franja_desde: fDesde,
        franja_hasta: fHasta,
        franja_rango: fDesde && fHasta ? `${fDesde}-${fHasta}` : null,
        franja_horaria_preferida: row.franja_horaria_preferida || (fNorm && fNorm.ok ? fNorm.franja_label : null),
        persona_autorizada: row.persona_autorizada || null,
        telefono_alternativo: row.telefono_alternativo || null,
        ultimo_uso_at: row.ultimo_uso_at || null,
        direccion_legible: dirPrincipal,
        titulo_card: dirPrincipal ? `${aliasLimpio} — ${dirPrincipal}` : aliasLimpio,
        resumen_linea: resumenPartes.join(' · ')
    };
}

async function _ejecutarBackfillLibretaSiFalta(runner) {
    const pendientes = await runner.query(
        `SELECT nv.id AS vecino_id, nv.nodo_id, nv.domicilios_guardados,
                nv.tipo_domicilio, nv.domicilio_tipo_otro, nv.domicilio_calle, nv.domicilio_altura,
                nv.domicilio_sin_numero, nv.domicilio_piso_depto, nv.domicilio_entrecalles, nv.domicilio_referencia,
                nv.latitud, nv.longitud, nv.gps_origen, nv.localidad_habitual, nv.cp_habitual,
                nm.perfil_operativo, COALESCE(nm.modulos_activos, '{}'::jsonb) AS modulos_activos
         FROM public.nodos_vecinos nv
         JOIN public.nodos_maestro nm ON nm.id = nv.nodo_id
         WHERE COALESCE(nv.activo, true) = true
           AND NOT EXISTS (
               SELECT 1 FROM public.nodos_vecinos_domicilios nvd WHERE nvd.vecino_id = nv.id
           )
           AND (
               jsonb_array_length(COALESCE(nv.domicilios_guardados, '[]'::jsonb)) > 0
               OR NULLIF(TRIM(COALESCE(nv.domicilio_calle, '')), '') IS NOT NULL
           )
         ORDER BY nv.id ASC`
    );

    for (const v of pendientes.rows) {
        const arr = Array.isArray(v.domicilios_guardados) ? [...v.domicilios_guardados] : [];
        if (arr.length === 0 && v.domicilio_calle) {
            arr.push({
                id: 'dom_' + crypto.randomBytes(5).toString('hex'),
                ambito: v.perfil_operativo === 'REDES' ? 'LOCAL' : 'BARRIAL',
                etiqueta: 'Casa',
                tipo_domicilio: v.tipo_domicilio || 'CASA',
                domicilio_tipo_otro: v.domicilio_tipo_otro || null,
                domicilio_calle: v.domicilio_calle,
                domicilio_altura: v.domicilio_sin_numero ? 'S/N' : (v.domicilio_altura || 'S/N'),
                domicilio_sin_numero: Boolean(v.domicilio_sin_numero),
                domicilio_piso_depto: v.domicilio_piso_depto || null,
                domicilio_entrecalles: v.domicilio_entrecalles || null,
                domicilio_referencia: v.domicilio_referencia || null,
                localidad_postal: v.localidad_habitual || null,
                cp_postal: v.cp_habitual || null,
                latitud: v.latitud,
                longitud: v.longitud,
                gps_origen: v.gps_origen,
                es_default: true
            });
        }

        const defaultPorAmbito = new Set();
        const dedup = new Set();
        for (let idx = 0; idx < arr.length; idx++) {
            const raw = arr[idx];
            if (!raw || typeof raw !== 'object') continue;
            const calle = String(raw.domicilio_calle || raw.calle || '').trim().slice(0, 160);
            if (!calle) continue;
            const sinNum = Boolean(raw.domicilio_sin_numero ?? raw.sin_numero);
            const altura = sinNum ? 'S/N' : String(raw.domicilio_altura || raw.altura || 'S/N').trim().slice(0, 30);
            const coords = _sanitizarCoord(raw.latitud, raw.longitud);

            let ambito = String(raw.ambito_real || raw.ambito || '').trim().toUpperCase();
            if (!AMBITOS_VALIDOS.has(ambito)) ambito = 'BARRIAL';
            if (ambito === 'POSTAL' && coords && v.perfil_operativo === 'REDES') {
                ambito = 'LOCAL';
            }

            const keyDedup = `${ambito}|${calle.toLowerCase()}|${altura.toLowerCase()}|${String(raw.domicilio_piso_depto || '').toLowerCase()}`;
            if (dedup.has(keyDedup)) continue;
            dedup.add(keyDedup);

            const wantsDefault = Boolean(raw.es_default || raw.es_predeterminado || idx === 0);
            const esDef = wantsDefault && !defaultPorAmbito.has(ambito);
            if (esDef) defaultPorAmbito.add(ambito);

            const tipoDom = TIPOS_DOMICILIO_VALIDOS.has(String(raw.tipo_domicilio || '').toUpperCase())
                ? String(raw.tipo_domicilio).toUpperCase()
                : 'CASA';
            const { icono, alias } = FranjaHelper.normalizarIconoAliasDomicilio(
                raw.alias || raw.etiqueta || 'Casa',
                raw.icono || (tipoDom === 'LOCAL' ? 'COMERCIO' : 'CASA')
            );

            await runner.query(
                `INSERT INTO public.nodos_vecinos_domicilios (
                    vecino_id, nodo_id, legacy_uid, ambito, alias, icono, es_predeterminado,
                    tipo_domicilio, domicilio_tipo_otro, calle, altura, sin_numero,
                    piso_depto, entrecalles, referencia, localidad, provincia_codigo, provincia_nombre, cp,
                    latitud, longitud, gps_origen, ultimo_uso_at
                ) VALUES (
                    $1, $2, $3, $4, $5, $6, $7,
                    $8, $9, $10, $11, $12,
                    $13, $14, $15, $16, $17, $18, $19,
                    $20, $21, $22, NOW()
                )`,
                [
                    v.vecino_id,
                    v.nodo_id,
                    String(raw.id || '').trim().slice(0, 40) || null,
                    ambito,
                    alias,
                    icono,
                    esDef,
                    tipoDom,
                    tipoDom === 'OTRO' ? (String(raw.domicilio_tipo_otro || '').trim().slice(0, 80) || null) : null,
                    calle,
                    altura,
                    sinNum,
                    String(raw.domicilio_piso_depto || raw.piso_depto || '').trim().slice(0, 60) || null,
                    String(raw.domicilio_entrecalles || '').trim().slice(0, 160) || null,
                    String(raw.domicilio_referencia || raw.referencias_domicilio || '').trim().slice(0, 240) || null,
                    String(raw.localidad_postal || raw.localidad || '').trim().slice(0, 100) || null,
                    String(raw.provincia_codigo || '').trim().slice(0, 12) || null,
                    String(raw.provincia_nombre || '').trim().slice(0, 80) || null,
                    String(raw.cp_postal || raw.cp || '').trim().slice(0, 10) || null,
                    coords ? coords.lat : null,
                    coords ? coords.lng : null,
                    coords ? String(raw.gps_origen || 'VECINO_PREVIO').trim().slice(0, 30) : null
                ]
            );
        }
    }
}

async function asegurarEsquemaLibretaDomicilios(runner = null) {
    if (!runner && _esquemaLibretaPromise) {
        return _esquemaLibretaPromise;
    }

    const exec = async () => {
        const target = runner || db;
        const sql = fs.readFileSync(MIGRATION_13_PATH, 'utf8');
        await target.query(sql);
        await _ejecutarBackfillLibretaSiFalta(target);
        return { ok: true };
    };

    if (runner) return exec();
    _esquemaLibretaPromise = exec().catch((err) => {
        _esquemaLibretaPromise = null;
        throw err;
    });
    return _esquemaLibretaPromise;
}

function extraerPortalTokenRequest(req) {
    const hdr = req && req.headers ? req.headers['x-portal-token'] : '';
    const qry = req && req.query ? req.query.portal_token : '';
    const bdy = req && req.body && typeof req.body === 'object' ? req.body.portal_token : '';
    return String(hdr || qry || bdy || '').trim();
}

async function resolverVecinoPorPortalTokenTx(client, slug, portalToken, { forUpdate = false } = {}) {
    const cleanSlug = String(slug || '').trim();
    const cleanToken = String(portalToken || '').trim();
    if (!cleanToken || cleanToken.length < 16) {
        throw crearErrorHttp(403, 'Sesión personal inválida o ausente para consultar tus direcciones.');
    }

    const lockSql = forUpdate ? 'FOR UPDATE OF nv' : '';
    const res = await client.query(
        `SELECT nv.id, nv.nodo_id, nv.nombre_completo, nv.telefono_whatsapp, nv.telefono_normalizado, nv.portal_token,
                nv.portal_token_emitido_at, nv.ultimo_acceso_at, nv.updated_at, nv.created_at,
                nm.slug AS nodo_slug, nm.nombre_marca, nm.perfil_operativo,
                nm.permitir_reparto_propio, nm.permitir_envio_barrial, nm.permitir_retiro_nodo, nm.permitir_encomienda,
                nm.cargo_envio_barrial, nm.latitud AS nm_latitud, nm.longitud AS nm_longitud,
                nm.barrio_zona AS nm_barrio_zona, nm.config_envio_barrial
         FROM public.nodos_vecinos nv
         JOIN public.nodos_maestro nm ON nm.id = nv.nodo_id
         WHERE nv.portal_token = $1
           AND ($2 = '' OR LOWER(nm.slug) = LOWER($2) OR LOWER(COALESCE(nm.slug_historico, '')) = LOWER($2))
           AND COALESCE(nv.activo, true) = true
           AND COALESCE(nm.activo, true) = true
         LIMIT 1
         ${lockSql}`,
        [cleanToken, cleanSlug]
    );
    if (res.rows.length === 0) {
        throw crearErrorHttp(404, 'Cuenta de comprador no encontrada para esta tienda.');
    }
    const vecRow = res.rows[0];
    if (!esSesionPortalTokenVigente(vecRow)) {
        const errExp = crearErrorHttp(401, 'Tu sesión venció por inactividad. Validá tu WhatsApp para continuar.');
        errExp.code = 'SESION_EXPIRADA_OTP_REQUERIDO';
        throw errExp;
    }
    const lastMs = vecRow.ultimo_acceso_at ? new Date(vecRow.ultimo_acceso_at).getTime() : 0;
    if (!Number.isFinite(lastMs) || !lastMs || (Date.now() - lastMs) >= 60 * 60 * 1000) {
        await client.query('UPDATE public.nodos_vecinos SET ultimo_acceso_at = NOW() WHERE id = $1::int', [vecRow.id]).catch(() => {});
    }
    return vecRow;
}

async function listarDomiciliosActivosVecinoTx(client, vecinoId, { ambito = null } = {}) {
    const amb = ambito ? String(ambito).trim().toUpperCase() : null;
    if (amb && !AMBITOS_VALIDOS.has(amb)) {
        throw crearErrorHttp(400, 'Ámbito de domicilio inválido.');
    }
    const res = await client.query(
        `SELECT nvd.*,
                nm.perfil_operativo, nm.permitir_reparto_propio, nm.permitir_envio_barrial,
                nm.permitir_retiro_nodo, nm.permitir_encomienda, nm.cargo_envio_barrial,
                nm.latitud AS nm_latitud, nm.longitud AS nm_longitud,
                nm.barrio_zona AS nm_barrio_zona, nm.config_envio_barrial
         FROM public.nodos_vecinos_domicilios nvd
         JOIN public.nodos_maestro nm ON nm.id = nvd.nodo_id
         WHERE nvd.vecino_id = $1::int
           AND nvd.activo = true
           AND ($2::varchar IS NULL OR nvd.ambito = $2::varchar)
         ORDER BY nvd.es_predeterminado DESC, nvd.ultimo_uso_at DESC NULLS LAST, nvd.id DESC`,
        [Number(vecinoId), amb]
    );
    return res.rows.map(row => {
        const pub = formatearDomicilioLibretaPublico(row);
        if (!pub) return null;
        const cob = evaluarCoberturaDomicilioParaNodo(pub, row);
        return {
            ...pub,
            tiene_pin_gps: cob.tiene_pin_gps,
            cobertura_barrial: cob
        };
    }).filter(Boolean);
}

async function sincronizarEspejoDomiciliosEnVecinoTx(client, vecinoId) {
    const rows = (await client.query(
        `SELECT nvd.*, nm.perfil_operativo, nm.permitir_reparto_propio, nm.permitir_envio_barrial
         FROM public.nodos_vecinos_domicilios nvd
         JOIN public.nodos_maestro nm ON nm.id = nvd.nodo_id
         WHERE nvd.vecino_id = $1::int
           AND nvd.activo = true
         ORDER BY nvd.es_predeterminado DESC, nvd.ultimo_uso_at DESC NULLS LAST, nvd.id DESC`,
        [Number(vecinoId)]
    )).rows;

    const esNodoBarrial = rows.length > 0 && resolverAmbitoDefaultParaNodo(rows[0]) === 'BARRIAL';

    const espejoJson = rows.map(r => {
        const pub = formatearDomicilioLibretaPublico(r);
        let ambitoEspejo = pub.ambito;
        if (pub.ambito === 'LOCAL') {
            ambitoEspejo = esNodoBarrial ? 'BARRIAL' : 'POSTAL';
        }
        return {
            id: pub.legacy_uid || `dom_${pub.id}`,
            domicilio_vecino_id: pub.id,
            ambito: ambitoEspejo,
            ambito_real: pub.ambito,
            etiqueta: pub.alias,
            icono: pub.icono,
            tipo_domicilio: pub.tipo_domicilio,
            domicilio_tipo_otro: pub.domicilio_tipo_otro,
            domicilio_calle: pub.calle,
            domicilio_altura: pub.altura,
            domicilio_sin_numero: pub.sin_numero,
            domicilio_piso_depto: pub.piso_depto,
            domicilio_entrecalles: pub.entrecalles,
            domicilio_referencia: pub.referencia,
            cp_postal: pub.cp,
            provincia_codigo: pub.provincia_codigo,
            provincia_nombre: pub.provincia_nombre,
            localidad_postal: pub.localidad,
            latitud: pub.latitud,
            longitud: pub.longitud,
            gps_origen: pub.gps_origen,
            franja_codigo: pub.franja_codigo,
            franja_desde: pub.franja_desde,
            franja_hasta: pub.franja_hasta,
            franja_horaria_preferida: pub.franja_horaria_preferida,
            es_default: pub.es_predeterminado,
            updated_at: r.updated_at || new Date().toISOString()
        };
    });

    const defLocalOrBarrial = rows.find(r => r.ambito === 'BARRIAL' && r.es_predeterminado)
        || rows.find(r => r.ambito === 'LOCAL' && r.es_predeterminado)
        || rows.find(r => r.es_predeterminado)
        || rows[0]
        || null;

    if (defLocalOrBarrial) {
        const dirLegible = FranjaHelper.formatearDireccionCalleAlturaLegible(
            defLocalOrBarrial.calle,
            defLocalOrBarrial.altura,
            Boolean(defLocalOrBarrial.sin_numero)
        );
        const dirResumen = `${dirLegible}${defLocalOrBarrial.piso_depto ? ` (${defLocalOrBarrial.piso_depto})` : ''}`.trim();
        await client.query(
            `UPDATE public.nodos_vecinos
             SET domicilios_guardados = $2::jsonb,
                 tipo_domicilio = $3,
                 domicilio_tipo_otro = $4,
                 domicilio_calle = $5,
                 domicilio_altura = $6,
                 domicilio_sin_numero = $7,
                 domicilio_piso_depto = $8,
                 domicilio_entrecalles = $9,
                 domicilio_referencia = $10,
                 direccion_calle = COALESCE(NULLIF($11::varchar, ''), direccion_calle),
                 latitud = COALESCE($12::numeric, latitud),
                 longitud = COALESCE($13::numeric, longitud),
                 gps_origen = COALESCE($14::varchar, gps_origen),
                 updated_at = NOW()
             WHERE id = $1::int`,
            [
                Number(vecinoId),
                JSON.stringify(espejoJson),
                defLocalOrBarrial.tipo_domicilio || 'CASA',
                defLocalOrBarrial.domicilio_tipo_otro || null,
                defLocalOrBarrial.calle,
                defLocalOrBarrial.altura,
                Boolean(defLocalOrBarrial.sin_numero),
                defLocalOrBarrial.piso_depto || null,
                defLocalOrBarrial.entrecalles || null,
                defLocalOrBarrial.referencia || null,
                dirResumen,
                defLocalOrBarrial.latitud != null ? Number(defLocalOrBarrial.latitud) : null,
                defLocalOrBarrial.longitud != null ? Number(defLocalOrBarrial.longitud) : null,
                defLocalOrBarrial.gps_origen || null
            ]
        );
    } else {
        await client.query(
            `UPDATE public.nodos_vecinos
             SET domicilios_guardados = '[]'::jsonb,
                 updated_at = NOW()
             WHERE id = $1::int`,
            [Number(vecinoId)]
        );
    }

    return espejoJson;
}

function _extraerFranjaInput(payload = {}) {
    if (!payload || typeof payload !== 'object') return null;
    if (payload.franja_horaria && typeof payload.franja_horaria === 'object') {
        return payload.franja_horaria;
    }
    if (typeof payload.franja_horaria === 'string' && payload.franja_horaria.trim()) {
        return payload.franja_horaria.trim();
    }
    const tieneCampos = payload.franja_codigo !== undefined
        || payload.franja_desde !== undefined
        || payload.franja_hasta !== undefined
        || payload.franja_horaria_preferida !== undefined
        || payload.franja_horaria_cliente !== undefined;
    if (!tieneCampos) return null;
    return {
        franja_codigo: payload.franja_codigo,
        franja_desde: payload.franja_desde,
        franja_hasta: payload.franja_hasta,
        franja_horaria_preferida: payload.franja_horaria_preferida,
        franja_horaria_cliente: payload.franja_horaria_cliente
    };
}

function _validarYNormalizarPayloadDomicilio(payload = {}, ambitoDefault = 'LOCAL') {
    const ambitoRaw = String(payload.ambito || ambitoDefault || 'LOCAL').trim().toUpperCase();
    const ambito = AMBITOS_VALIDOS.has(ambitoRaw) ? ambitoRaw : 'LOCAL';

    const calle = String(payload.calle || payload.domicilio_calle || '').trim().slice(0, 160);
    if (!FranjaHelper.esCalleValidaDomicilio(calle)) {
        throw crearErrorHttp(400, 'Indicá el nombre o número de la calle.');
    }
    const sinNumero = Boolean(payload.sin_numero ?? payload.domicilio_sin_numero);
    const altura = sinNumero ? 'S/N' : String(payload.altura || payload.domicilio_altura || '').trim().slice(0, 30);
    if (!sinNumero && !altura) {
        throw crearErrorHttp(400, 'Indicá la altura o marcá "Sin número".');
    }

    const tipoRaw = String(payload.tipo_domicilio || 'CASA').trim().toUpperCase();
    const tipoDomicilio = TIPOS_DOMICILIO_VALIDOS.has(tipoRaw) ? tipoRaw : 'CASA';
    const tipoOtro = tipoDomicilio === 'OTRO'
        ? (String(payload.domicilio_tipo_otro || '').trim().slice(0, 80) || null)
        : null;

    const coords = _sanitizarCoord(payload.latitud, payload.longitud);
    if ((ambito === 'LOCAL' || ambito === 'BARRIAL') && !coords) {
        const err = crearErrorHttp(400, 'Confirmá la ubicación exacta de tu puerta en el mapa para guardar el domicilio.');
        err.code = 'COORDENADAS_ENTREGA_OBLIGATORIAS';
        throw err;
    }

    const { icono, alias } = FranjaHelper.normalizarIconoAliasDomicilio(
        payload.alias || payload.etiqueta || payload.domicilio_alias || '',
        payload.icono || payload.domicilio_icono || (tipoDomicilio === 'LOCAL' ? 'COMERCIO' : 'CASA')
    );

    const franjaInput = _extraerFranjaInput(payload);
    const franjaNorm = FranjaHelper.normalizarFranjaHoraria(franjaInput, { obligatorio: false });
    if (!franjaNorm.ok) {
        throw crearErrorHttp(400, franjaNorm.error);
    }

    return {
        ambito,
        alias,
        icono,
        tipo_domicilio: tipoDomicilio,
        domicilio_tipo_otro: tipoOtro,
        calle,
        altura,
        sin_numero: sinNumero,
        piso_depto: String(payload.piso_depto || payload.domicilio_piso_depto || '').trim().slice(0, 60) || null,
        entrecalles: String(payload.entrecalles || payload.domicilio_entrecalles || '').trim().slice(0, 160) || null,
        referencia: String(payload.referencia || payload.referencias_domicilio || payload.domicilio_referencia || '').trim().slice(0, 240) || null,
        localidad: String(payload.localidad || payload.localidad_nombre || payload.localidad_postal || '').trim().slice(0, 100) || null,
        provincia_codigo: String(payload.provincia_codigo || '').trim().slice(0, 12) || null,
        provincia_nombre: String(payload.provincia_nombre || '').trim().slice(0, 80) || null,
        cp: String(payload.cp || payload.cp_destino || payload.cp_postal || '').replace(/\D+/g, '').slice(0, 10) || null,
        latitud: coords ? coords.lat : null,
        longitud: coords ? coords.lng : null,
        gps_origen: coords ? String(payload.gps_origen || 'VECINO_PIN_MAPA').trim().slice(0, 30) : null,
        franja: franjaNorm,
        persona_autorizada: String(payload.persona_autorizada || '').trim().slice(0, 100) || null,
        telefono_alternativo: String(payload.telefono_alternativo || '').trim().slice(0, 30) || null,
        marcar_predeterminado: payload.es_predeterminado === true || payload.es_default === true || payload.marcar_domicilio_default === true
    };
}

async function _aplicarSwapDefaultTx(client, vecinoId, ambito, domicilioIdTarget = null) {
    await client.query(
        `UPDATE public.nodos_vecinos_domicilios
         SET es_predeterminado = false,
             updated_at = NOW()
         WHERE vecino_id = $1::int
           AND ambito = $2::varchar
           AND es_predeterminado = true
           AND activo = true
           AND ($3::int IS NULL OR id <> $3::int)`,
        [Number(vecinoId), ambito, domicilioIdTarget ? Number(domicilioIdTarget) : null]
    );
    if (domicilioIdTarget) {
        await client.query(
            `UPDATE public.nodos_vecinos_domicilios
             SET es_predeterminado = true,
                 updated_at = NOW()
             WHERE id = $1::int AND vecino_id = $2::int AND activo = true`,
            [Number(domicilioIdTarget), Number(vecinoId)]
        );
    }
}

async function listarLibretaVecinoPorPortalToken(slug, portalToken, { ambito = null } = {}) {
    await asegurarEsquemaLibretaDomicilios();
    const client = await db.connect();
    try {
        const vecino = await resolverVecinoPorPortalTokenTx(client, slug, portalToken);
        const domicilios = await listarDomiciliosActivosVecinoTx(client, vecino.id, { ambito });
        return {
            ok: true,
            vecino_id: Number(vecino.id),
            nombre_completo: vecino.nombre_completo || '',
            domicilios
        };
    } finally {
        client.release();
    }
}

async function guardarDomicilioLibretaPorPortalToken(slug, portalToken, payload = {}, domicilioId = null) {
    await asegurarEsquemaLibretaDomicilios();
    const domIdParam = domicilioId ? Number(domicilioId) : null;
    if (domicilioId && (!Number.isInteger(domIdParam) || domIdParam <= 0)) {
        throw crearErrorHttp(400, 'Identificador de dirección inválido.');
    }

    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const vecino = await resolverVecinoPorPortalTokenTx(client, slug, portalToken, { forUpdate: true });
        const ambitoNodo = resolverAmbitoDefaultParaNodo(vecino);
        const ambitoReq = String(payload?.ambito || '').trim().toUpperCase();
        const ambitoFinal = (ambitoNodo === 'BARRIAL' && (!ambitoReq || ambitoReq === 'LOCAL'))
            ? 'BARRIAL'
            : (ambitoReq || ambitoNodo);
        const datos = _validarYNormalizarPayloadDomicilio({ ...payload, ambito: ambitoFinal }, ambitoNodo);

        let targetRow = null;
        if (domIdParam) {
            const exRes = await client.query(
                `SELECT * FROM public.nodos_vecinos_domicilios
                 WHERE id = $1::int AND vecino_id = $2::int AND activo = true
                 LIMIT 1 FOR UPDATE`,
                [domIdParam, Number(vecino.id)]
            );
            if (exRes.rows.length === 0) {
                throw crearErrorHttp(404, 'Dirección no encontrada en tu libreta.');
            }
            targetRow = exRes.rows[0];
        } else {
            const dupRes = await client.query(
                `SELECT * FROM public.nodos_vecinos_domicilios
                 WHERE vecino_id = $1::int AND ambito = $2 AND activo = true
                   AND LOWER(TRIM(calle)) = LOWER(TRIM($3))
                   AND LOWER(TRIM(altura)) = LOWER(TRIM($4))
                   AND COALESCE(LOWER(TRIM(piso_depto)), '') = COALESCE(LOWER(TRIM($5)), '')
                 LIMIT 1 FOR UPDATE`,
                [Number(vecino.id), datos.ambito, datos.calle, datos.altura, datos.piso_depto || '']
            );
            if (dupRes.rows.length > 0) targetRow = dupRes.rows[0];
        }

        const activosMismoAmbitoRes = await client.query(
            `SELECT id, es_predeterminado FROM public.nodos_vecinos_domicilios
             WHERE vecino_id = $1::int AND ambito = $2 AND activo = true`,
            [Number(vecino.id), datos.ambito]
        );
        const hayOtroActivo = activosMismoAmbitoRes.rows.some(r => !targetRow || Number(r.id) !== Number(targetRow.id));
        const seraDefault = Boolean(
            !hayOtroActivo
            || datos.marcar_predeterminado
            || (targetRow && targetRow.es_predeterminado && payload.es_predeterminado !== false)
        );

        if (seraDefault) {
            await _aplicarSwapDefaultTx(client, vecino.id, datos.ambito, null);
        }

        const fCod = datos.franja.vacia ? null : datos.franja.franja_codigo;
        const fDes = datos.franja.vacia ? null : datos.franja.franja_desde;
        const fHas = datos.franja.vacia ? null : datos.franja.franja_hasta;
        const fLbl = datos.franja.vacia ? null : datos.franja.franja_label;

        let savedId;
        if (targetRow) {
            const up = await client.query(
                `UPDATE public.nodos_vecinos_domicilios SET
                    ambito = $2, alias = $3, icono = $4, es_predeterminado = $5,
                    tipo_domicilio = $6, domicilio_tipo_otro = $7, calle = $8, altura = $9, sin_numero = $10,
                    piso_depto = $11, entrecalles = $12, referencia = $13,
                    localidad = $14, provincia_codigo = $15, provincia_nombre = $16, cp = $17,
                    latitud = COALESCE($18::double precision, latitud),
                    longitud = COALESCE($19::double precision, longitud),
                    gps_origen = COALESCE($20::varchar, gps_origen),
                    franja_codigo = $21, franja_desde = $22::time, franja_hasta = $23::time, franja_horaria_preferida = $24,
                    persona_autorizada = COALESCE($25::varchar, persona_autorizada),
                    telefono_alternativo = COALESCE($26::varchar, telefono_alternativo),
                    updated_at = NOW()
                 WHERE id = $1::int
                 RETURNING id`,
                [
                    targetRow.id, datos.ambito, datos.alias, datos.icono, seraDefault,
                    datos.tipo_domicilio, datos.domicilio_tipo_otro, datos.calle, datos.altura, datos.sin_numero,
                    datos.piso_depto, datos.entrecalles, datos.referencia,
                    datos.localidad, datos.provincia_codigo, datos.provincia_nombre, datos.cp,
                    datos.latitud, datos.longitud, datos.gps_origen,
                    fCod, fDes, fHas, fLbl,
                    datos.persona_autorizada, datos.telefono_alternativo
                ]
            );
            savedId = Number(up.rows[0].id);
        } else {
            const ins = await client.query(
                `INSERT INTO public.nodos_vecinos_domicilios (
                    vecino_id, nodo_id, legacy_uid, ambito, alias, icono, es_predeterminado,
                    tipo_domicilio, domicilio_tipo_otro, calle, altura, sin_numero,
                    piso_depto, entrecalles, referencia, localidad, provincia_codigo, provincia_nombre, cp,
                    latitud, longitud, gps_origen,
                    franja_codigo, franja_desde, franja_hasta, franja_horaria_preferida,
                    persona_autorizada, telefono_alternativo, ultimo_uso_at
                 ) VALUES (
                    $1, $2, $3, $4, $5, $6, $7,
                    $8, $9, $10, $11, $12,
                    $13, $14, $15, $16, $17, $18, $19,
                    $20, $21, $22,
                    $23, $24::time, $25::time, $26,
                    $27, $28, NOW()
                 )
                 RETURNING id`,
                [
                    Number(vecino.id), Number(vecino.nodo_id), 'dom_' + crypto.randomBytes(5).toString('hex'),
                    datos.ambito, datos.alias, datos.icono, seraDefault,
                    datos.tipo_domicilio, datos.domicilio_tipo_otro, datos.calle, datos.altura, datos.sin_numero,
                    datos.piso_depto, datos.entrecalles, datos.referencia,
                    datos.localidad, datos.provincia_codigo, datos.provincia_nombre, datos.cp,
                    datos.latitud, datos.longitud, datos.gps_origen,
                    fCod, fDes, fHas, fLbl,
                    datos.persona_autorizada, datos.telefono_alternativo
                ]
            );
            savedId = Number(ins.rows[0].id);
        }

        const espejo = await sincronizarEspejoDomiciliosEnVecinoTx(client, vecino.id);
        const lista = await listarDomiciliosActivosVecinoTx(client, vecino.id);
        const domicilio = lista.find(d => d.id === savedId) || null;
        await client.query('COMMIT');
        return { ok: true, domicilio, domicilios: lista, domicilios_guardados: espejo };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

async function marcarPredeterminadoPorPortalToken(slug, portalToken, domicilioId) {
    await asegurarEsquemaLibretaDomicilios();
    const domId = Number(domicilioId);
    if (!Number.isInteger(domId) || domId <= 0) {
        throw crearErrorHttp(400, 'Identificador de dirección inválido.');
    }

    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const vecino = await resolverVecinoPorPortalTokenTx(client, slug, portalToken, { forUpdate: true });
        const rowRes = await client.query(
            `SELECT id, ambito FROM public.nodos_vecinos_domicilios
             WHERE id = $1::int AND vecino_id = $2::int AND activo = true
             LIMIT 1 FOR UPDATE`,
            [domId, Number(vecino.id)]
        );
        if (rowRes.rows.length === 0) {
            throw crearErrorHttp(404, 'Dirección no encontrada en tu libreta.');
        }
        await _aplicarSwapDefaultTx(client, vecino.id, rowRes.rows[0].ambito, domId);
        const espejo = await sincronizarEspejoDomiciliosEnVecinoTx(client, vecino.id);
        const domicilios = await listarDomiciliosActivosVecinoTx(client, vecino.id);
        await client.query('COMMIT');
        return {
            ok: true,
            domicilio: domicilios.find(d => d.id === domId) || null,
            domicilios,
            domicilios_guardados: espejo
        };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

async function eliminarDomicilioPorPortalToken(slug, portalToken, domicilioId) {
    await asegurarEsquemaLibretaDomicilios();
    const domId = Number(domicilioId);
    if (!Number.isInteger(domId) || domId <= 0) {
        throw crearErrorHttp(400, 'Identificador de dirección inválido.');
    }

    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const vecino = await resolverVecinoPorPortalTokenTx(client, slug, portalToken, { forUpdate: true });
        const rowRes = await client.query(
            `SELECT id, ambito, es_predeterminado FROM public.nodos_vecinos_domicilios
             WHERE id = $1::int AND vecino_id = $2::int AND activo = true
             LIMIT 1 FOR UPDATE`,
            [domId, Number(vecino.id)]
        );
        if (rowRes.rows.length === 0) {
            throw crearErrorHttp(404, 'Dirección no encontrada en tu libreta.');
        }
        const target = rowRes.rows[0];
        await client.query(
            `UPDATE public.nodos_vecinos_domicilios
             SET activo = false,
                 es_predeterminado = false,
                 updated_at = NOW()
             WHERE id = $1::int`,
            [domId]
        );

        if (target.es_predeterminado) {
            const nextRes = await client.query(
                `SELECT id FROM public.nodos_vecinos_domicilios
                 WHERE vecino_id = $1::int AND ambito = $2 AND activo = true
                 ORDER BY ultimo_uso_at DESC NULLS LAST, id DESC
                 LIMIT 1`,
                [Number(vecino.id), target.ambito]
            );
            if (nextRes.rows.length > 0) {
                await _aplicarSwapDefaultTx(client, vecino.id, target.ambito, Number(nextRes.rows[0].id));
            }
        }

        const espejo = await sincronizarEspejoDomiciliosEnVecinoTx(client, vecino.id);
        const domicilios = await listarDomiciliosActivosVecinoTx(client, vecino.id);
        await client.query('COMMIT');
        return { ok: true, eliminado_id: domId, domicilios, domicilios_guardados: espejo };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

async function registrarOActualizarDomicilioDesdePedidoTx(client, {
    vecinoId,
    nodoId,
    ambito = 'LOCAL',
    domicilioVecinoId = null,
    alias = '',
    icono = '',
    tipoDomicilio = 'CASA',
    domicilioTipoOtro = null,
    calle = '',
    altura = '',
    sinNumero = false,
    pisoDepto = null,
    entrecalles = null,
    referencia = null,
    localidad = null,
    provinciaCodigo = null,
    provinciaNombre = null,
    cp = null,
    latitud = null,
    longitud = null,
    gpsOrigen = null,
    franjaInput = null,
    franjaNormPrecalculada = null,
    marcarPredeterminado = undefined
}) {
    const cleanCalle = String(calle || '').trim().slice(0, 160);
    const cleanAlt = sinNumero ? 'S/N' : String(altura || '').trim().slice(0, 30);
    const amb = AMBITOS_VALIDOS.has(String(ambito || '').toUpperCase()) ? String(ambito).toUpperCase() : 'LOCAL';
    const franjaNorm = franjaNormPrecalculada || FranjaHelper.normalizarFranjaHoraria(franjaInput, { obligatorio: false });
    if (!franjaNorm.ok) {
        throw crearErrorHttp(400, franjaNorm.error);
    }

    if (!cleanCalle || (!sinNumero && !cleanAlt)) {
        const libreta = await listarDomiciliosActivosVecinoTx(client, vecinoId);
        return { domicilio: null, domicilios_libreta: libreta, franja: franjaNorm };
    }

    const coords = _sanitizarCoord(latitud, longitud);
    const tipoDom = TIPOS_DOMICILIO_VALIDOS.has(String(tipoDomicilio || '').toUpperCase())
        ? String(tipoDomicilio).toUpperCase()
        : 'CASA';
    const { icono: iconoNorm, alias: aliasNorm } = FranjaHelper.normalizarIconoAliasDomicilio(
        alias,
        icono || (tipoDom === 'LOCAL' ? 'COMERCIO' : 'CASA')
    );

    const domIdReq = domicilioVecinoId ? Number(domicilioVecinoId) : null;
    let rowExistente = null;
    if (Number.isInteger(domIdReq) && domIdReq > 0) {
        const r = await client.query(
            `SELECT * FROM public.nodos_vecinos_domicilios
             WHERE id = $1::int AND vecino_id = $2::int AND activo = true
             LIMIT 1 FOR UPDATE`,
            [domIdReq, Number(vecinoId)]
        );
        if (r.rows.length > 0) rowExistente = r.rows[0];
    }
    if (!rowExistente) {
        const rDup = await client.query(
            `SELECT * FROM public.nodos_vecinos_domicilios
             WHERE vecino_id = $1::int AND ambito = $2 AND activo = true
               AND LOWER(TRIM(calle)) = LOWER(TRIM($3))
               AND LOWER(TRIM(altura)) = LOWER(TRIM($4))
               AND COALESCE(LOWER(TRIM(piso_depto)), '') = COALESCE(LOWER(TRIM($5)), '')
             LIMIT 1 FOR UPDATE`,
            [Number(vecinoId), amb, cleanCalle, cleanAlt, pisoDepto || '']
        );
        if (rDup.rows.length > 0) rowExistente = rDup.rows[0];
    }

    const existentesAmbitoRes = await client.query(
        `SELECT id, es_predeterminado FROM public.nodos_vecinos_domicilios
         WHERE vecino_id = $1::int AND ambito = $2 AND activo = true`,
        [Number(vecinoId), amb]
    );
    const hayDefaultPrevio = existentesAmbitoRes.rows.some(r =>
        r.es_predeterminado && (!rowExistente || Number(r.id) !== Number(rowExistente.id))
    );
    let seraDefault = rowExistente ? Boolean(rowExistente.es_predeterminado) : !hayDefaultPrevio;
    if (existentesAmbitoRes.rows.length === 0 || !hayDefaultPrevio || marcarPredeterminado === true) {
        seraDefault = true;
    } else if (marcarPredeterminado === false && (!rowExistente || !rowExistente.es_predeterminado)) {
        seraDefault = false;
    }
    if (seraDefault) {
        await _aplicarSwapDefaultTx(client, vecinoId, amb, null);
    }

    const tieneFranjaExplicita = Boolean(franjaInput !== null && franjaInput !== undefined);
    const fCod = tieneFranjaExplicita
        ? (franjaNorm.vacia ? null : franjaNorm.franja_codigo)
        : (rowExistente ? rowExistente.franja_codigo : null);
    const fDes = tieneFranjaExplicita
        ? (franjaNorm.vacia ? null : franjaNorm.franja_desde)
        : (rowExistente ? _formatearHoraDb(rowExistente.franja_desde) : null);
    const fHas = tieneFranjaExplicita
        ? (franjaNorm.vacia ? null : franjaNorm.franja_hasta)
        : (rowExistente ? _formatearHoraDb(rowExistente.franja_hasta) : null);
    const fLbl = tieneFranjaExplicita
        ? (franjaNorm.vacia ? null : franjaNorm.franja_label)
        : (rowExistente ? rowExistente.franja_horaria_preferida : null);

    let savedId;
    if (rowExistente) {
        const up = await client.query(
            `UPDATE public.nodos_vecinos_domicilios SET
                alias = CASE WHEN $2::varchar <> '' THEN $2::varchar ELSE alias END,
                icono = CASE WHEN $3::varchar <> '' THEN $3::varchar ELSE icono END,
                es_predeterminado = $4,
                tipo_domicilio = $5,
                domicilio_tipo_otro = COALESCE($6::varchar, domicilio_tipo_otro),
                calle = $7, altura = $8, sin_numero = $9,
                piso_depto = COALESCE($10::varchar, piso_depto),
                entrecalles = COALESCE($11::varchar, entrecalles),
                referencia = COALESCE($12::varchar, referencia),
                localidad = COALESCE($13::varchar, localidad),
                provincia_codigo = COALESCE($14::varchar, provincia_codigo),
                provincia_nombre = COALESCE($15::varchar, provincia_nombre),
                cp = COALESCE($16::varchar, cp),
                latitud = COALESCE($17::double precision, latitud),
                longitud = COALESCE($18::double precision, longitud),
                gps_origen = COALESCE($19::varchar, gps_origen),
                franja_codigo = $20, franja_desde = $21::time, franja_hasta = $22::time, franja_horaria_preferida = $23,
                ultimo_uso_at = NOW(),
                updated_at = NOW()
             WHERE id = $1::int
             RETURNING id`,
            [
                rowExistente.id,
                alias ? aliasNorm : '',
                icono ? iconoNorm : '',
                seraDefault,
                tipoDom,
                domicilioTipoOtro ? String(domicilioTipoOtro).trim().slice(0, 80) : null,
                cleanCalle,
                cleanAlt,
                Boolean(sinNumero),
                pisoDepto ? String(pisoDepto).trim().slice(0, 60) : null,
                entrecalles ? String(entrecalles).trim().slice(0, 160) : null,
                referencia ? String(referencia).trim().slice(0, 240) : null,
                localidad ? String(localidad).trim().slice(0, 100) : null,
                provinciaCodigo ? String(provinciaCodigo).trim().slice(0, 12) : null,
                provinciaNombre ? String(provinciaNombre).trim().slice(0, 80) : null,
                cp ? String(cp).trim().slice(0, 10) : null,
                coords ? coords.lat : null,
                coords ? coords.lng : null,
                coords ? String(gpsOrigen || 'VECINO_PIN_MAPA').trim().slice(0, 30) : null,
                fCod, fDes, fHas, fLbl
            ]
        );
        savedId = Number(up.rows[0].id);
    } else {
        const ins = await client.query(
            `INSERT INTO public.nodos_vecinos_domicilios (
                vecino_id, nodo_id, legacy_uid, ambito, alias, icono, es_predeterminado,
                tipo_domicilio, domicilio_tipo_otro, calle, altura, sin_numero,
                piso_depto, entrecalles, referencia, localidad, provincia_codigo, provincia_nombre, cp,
                latitud, longitud, gps_origen,
                franja_codigo, franja_desde, franja_hasta, franja_horaria_preferida, ultimo_uso_at
             ) VALUES (
                $1, $2, $3, $4, $5, $6, $7,
                $8, $9, $10, $11, $12,
                $13, $14, $15, $16, $17, $18, $19,
                $20, $21, $22,
                $23, $24::time, $25::time, $26, NOW()
             )
             RETURNING id`,
            [
                Number(vecinoId), Number(nodoId), 'dom_' + crypto.randomBytes(5).toString('hex'),
                amb, aliasNorm, iconoNorm, seraDefault,
                tipoDom,
                domicilioTipoOtro ? String(domicilioTipoOtro).trim().slice(0, 80) : null,
                cleanCalle,
                cleanAlt,
                Boolean(sinNumero),
                pisoDepto ? String(pisoDepto).trim().slice(0, 60) : null,
                entrecalles ? String(entrecalles).trim().slice(0, 160) : null,
                referencia ? String(referencia).trim().slice(0, 240) : null,
                localidad ? String(localidad).trim().slice(0, 100) : null,
                provinciaCodigo ? String(provinciaCodigo).trim().slice(0, 12) : null,
                provinciaNombre ? String(provinciaNombre).trim().slice(0, 80) : null,
                cp ? String(cp).trim().slice(0, 10) : null,
                coords ? coords.lat : null,
                coords ? coords.lng : null,
                coords ? String(gpsOrigen || 'VECINO_PIN_MAPA').trim().slice(0, 30) : null,
                fCod, fDes, fHas, fLbl
            ]
        );
        savedId = Number(ins.rows[0].id);
    }

    await sincronizarEspejoDomiciliosEnVecinoTx(client, vecinoId);
    const lista = await listarDomiciliosActivosVecinoTx(client, vecinoId);
    const domRow = lista.find(d => d.id === savedId) || null;
    const franjaPedidoFinal = (!franjaNorm.vacia)
        ? franjaNorm
        : (domRow && domRow.franja_codigo
            ? FranjaHelper.normalizarFranjaHoraria({ franja_codigo: domRow.franja_codigo, franja_desde: domRow.franja_desde, franja_hasta: domRow.franja_hasta })
            : franjaNorm);

    return {
        domicilio: domRow,
        domicilios_libreta: lista,
        franja: franjaPedidoFinal
    };
}

module.exports = {
    asegurarEsquemaLibretaDomicilios,
    extraerPortalTokenRequest,
    resolverVecinoPorPortalTokenTx,
    listarDomiciliosActivosVecinoTx,
    sincronizarEspejoDomiciliosEnVecinoTx,
    listarLibretaVecinoPorPortalToken,
    guardarDomicilioLibretaPorPortalToken,
    marcarPredeterminadoPorPortalToken,
    eliminarDomicilioPorPortalToken,
    registrarOActualizarDomicilioDesdePedidoTx,
    formatearDomicilioLibretaPublico
};
