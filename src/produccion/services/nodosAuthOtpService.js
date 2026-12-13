'use strict';

/**
 * Servicio de Autenticación del Comprador Final por WhatsApp + OTP Marca Blanca
 * -------------------------------------------------------------------------------
 * - Emite y verifica códigos OTP de 6 dígitos con hash HMAC-SHA256 + crypto.timingSafeEqual.
 * - Mantiene blindaje anti-abuso sobre la línea WhatsApp :3004 (challenge efímero firmado,
 *   cooldown 60s por teléfono, cuotas por teléfono / IP / visitor_id y tope MODO_PRUEBA).
 * - Respeta canal `AUTH_OTP` exento de `nodosSandboxPolicy.js` (con prefijo claro en MODO_PRUEBA)
 *   y blindaje doble en Laboratorio (`esModoLaboratorioOtp()`) para evitar envíos reales en tests.
 * - Mantiene sesión deslizante de 90 días sobre `portal_token`.
 */

const crypto = require('crypto');
const db = require('../config/database');
const { asegurarEsquemaEtapa13Nodos } = require('../migrations/asegurarEsquemaEtapa13Nodos');
const libretaDomiciliosService = require('./nodosLibretaDomiciliosService');
const {
    CANALES_COMUNICACION_NODOS,
    debeInterceptarComunicacionSandbox
} = require('../utils/nodosSandboxPolicy');
const {
    SESION_PORTAL_DIAS,
    SESION_PORTAL_MS,
    validarWhatsappArgentino10,
    validarNombreApellidoVecino,
    formatearCodigoVecinoNodo,
    generarPortalTokenVecinoNodo,
    esSesionPortalTokenVigente
} = require('../utils/nodosIdentidadHelpers');

const OTP_TTL_SEGUNDOS = 300;
const OTP_COOLDOWN_SEGUNDOS = 60;
const OTP_MAX_INTENTOS = 5;
const OTP_CUOTA_TEL_HORA = 3;
const OTP_CUOTA_TEL_DIA = 6;
const OTP_CUOTA_IP_15MIN = 5;
const OTP_CUOTA_IP_DIA = 15;
const OTP_CUOTA_MODO_PRUEBA_DIA = 30;
const CHALLENGE_TTL_MS = 20 * 60 * 1000;
const REGISTRO_TOKEN_TTL_MS = 15 * 60 * 1000;

let _esquemaOtpListo = false;
let _secretFallbackProceso = null;
let _waOfflineDesdeMs = null;

async function asegurarEsquemaOtp() {
    if (_esquemaOtpListo) return;
    await asegurarEsquemaEtapa13Nodos(null, { log: false });
    _esquemaOtpListo = true;
}

function obtenerSecretoOtpServidor() {
    const envSecret = String(
        process.env.NODOS_OTP_SECRET ||
        process.env.JWT_SECRET ||
        process.env.LAMDA_CLOUD_JWT_SECRET ||
        process.env.SESSION_SECRET ||
        ''
    ).trim();
    if (envSecret.length >= 16) return envSecret;
    const seedDb = String(process.env.DB_NAME || 'etiquetas_pruebas') + '|' + String(process.env.DB_PASSWORD || '');
    if (!_secretFallbackProceso) {
        _secretFallbackProceso = crypto
            .createHash('sha256')
            .update(`lamda-nodos-otp-v1|${seedDb}`)
            .digest('hex');
    }
    return _secretFallbackProceso;
}

function esModoLaboratorioOtp() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    if (dbName === 'etiquetas') return false;
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    return dbName === 'etiquetas_pruebas' && (flagLab === 'true' || flagLab === '1');
}

function crearErrorOtp(statusCode, code, message, extra = {}) {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.code = code;
    Object.assign(err, extra);
    return err;
}

function compararHexSeguro(hexA = '', hexB = '') {
    const aStr = String(hexA || '').trim();
    const bStr = String(hexB || '').trim();
    if (!aStr || !bStr || aStr.length !== bStr.length) return false;
    try {
        const bufA = Buffer.from(aStr, 'utf8');
        const bufB = Buffer.from(bStr, 'utf8');
        if (bufA.length !== bufB.length) return false;
        return crypto.timingSafeEqual(bufA, bufB);
    } catch (_) {
        return false;
    }
}

function firmarTokenEfimero(payloadObj) {
    const secret = obtenerSecretoOtpServidor();
    const b64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(b64).digest('hex');
    return `v1.${b64}.${sig}`;
}

function verificarTokenEfimero(tokenRaw, tipoEsperado) {
    const raw = String(tokenRaw || '').trim();
    const partes = raw.split('.');
    if (partes.length !== 3 || partes[0] !== 'v1') return null;
    const [, b64, sigRecibida] = partes;
    const sigEsperada = crypto
        .createHmac('sha256', obtenerSecretoOtpServidor())
        .update(b64)
        .digest('hex');
    if (!compararHexSeguro(sigRecibida, sigEsperada)) return null;
    try {
        const parsed = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
        if (!parsed || parsed.typ !== tipoEsperado) return null;
        if (!parsed.exp || Date.now() > Number(parsed.exp)) return null;
        return parsed;
    } catch (_) {
        return null;
    }
}

function emitirChallengeAuthTienda({ nodoId, slug } = {}) {
    const nid = Number(nodoId || 0);
    if (!nid) return '';
    return firmarTokenEfimero({
        typ: 'NODOS_AUTH_CHALLENGE',
        nodo_id: nid,
        slug: String(slug || '').trim().toLowerCase(),
        nonce: crypto.randomBytes(8).toString('hex'),
        exp: Date.now() + CHALLENGE_TTL_MS
    });
}

function validarChallengeAuthTienda(token, { nodoId } = {}) {
    const parsed = verificarTokenEfimero(token, 'NODOS_AUTH_CHALLENGE');
    if (!parsed) return false;
    if (nodoId && Number(parsed.nodo_id) !== Number(nodoId)) return false;
    return true;
}

function emitirRegistroTokenOtp({ nodoId, telefonoNormalizado }) {
    return firmarTokenEfimero({
        typ: 'NODOS_REGISTRO_OTP',
        nodo_id: Number(nodoId),
        tel: String(telefonoNormalizado || ''),
        nonce: crypto.randomBytes(6).toString('hex'),
        exp: Date.now() + REGISTRO_TOKEN_TTL_MS
    });
}

function validarRegistroTokenOtp(token, { nodoId }) {
    const parsed = verificarTokenEfimero(token, 'NODOS_REGISTRO_OTP');
    if (!parsed) return null;
    if (nodoId && Number(parsed.nodo_id) !== Number(nodoId)) return null;
    return parsed;
}

function generarCodigoOtp6() {
    return String(crypto.randomInt(100000, 1000000));
}

function hashearCodigoOtp(nodoId, telefonoNormalizado, codigo) {
    const secret = obtenerSecretoOtpServidor();
    return crypto
        .createHmac('sha256', secret)
        .update(`${Number(nodoId)}:${String(telefonoNormalizado)}:${String(codigo).trim()}`)
        .digest('hex');
}

async function tocarUltimoAccesoVecino(runner, vecinoId, ultimoAccesoActual = null) {
    if (!vecinoId) return;
    const msActual = ultimoAccesoActual ? new Date(ultimoAccesoActual).getTime() : 0;
    if (Number.isFinite(msActual) && msActual > 0 && (Date.now() - msActual) < 60 * 60 * 1000) {
        return;
    }
    await runner.query(
        `UPDATE public.nodos_vecinos
         SET ultimo_acceso_at = NOW()
         WHERE id = $1::int`,
        [Number(vecinoId)]
    ).catch(() => {});
}

function construirMensajeOtpMarcaBlanca({ nombreMarca, codigo, modoPrueba = false }) {
    const marcaLimpia = String(nombreMarca || 'Nuestra Tienda').replace(/\bLAMDA\b/gi, '').replace(/\s+/g, ' ').trim() || 'Nuestra Tienda';
    if (modoPrueba) {
        return `🧪 *[Modo Prueba · ${marcaLimpia}]* Tu código de acceso es: *${codigo}* (vence en 5 min).`;
    }
    return `Tu código de acceso para *${marcaLimpia}* es: *${codigo}*. Vence en 5 minutos. Si no lo pediste, ignorá este mensaje.`;
}

async function consultarDisponibilidadWhatsappOtp(opcionesTest = {}) {
    const opts = (opcionesTest && typeof opcionesTest === 'object') ? opcionesTest : {};
    const simEnv = process.env.NODOS_OTP_TEST_SIMULAR_WA_OFFLINE_SEG;
    const simOffRaw = opts.simularWaOfflineSegundos ?? (simEnv !== undefined && simEnv !== '' ? Number(simEnv) : null);

    if (esModoLaboratorioOtp()) {
        if (simOffRaw !== null && Number.isFinite(Number(simOffRaw)) && Number(simOffRaw) >= 0) {
            const offSeg = Number(simOffRaw);
            return {
                disponible: false,
                modo_laboratorio: true,
                offline_segundos: offSeg,
                fallback_permitido: offSeg > 60
            };
        }
        return {
            disponible: true,
            modo_laboratorio: true,
            offline_segundos: 0,
            fallback_permitido: false
        };
    }

    try {
        const resp = await fetch('http://127.0.0.1:3004/facturacion/whatsapp/status', {
            method: 'GET',
            signal: AbortSignal.timeout(4000)
        });
        const json = await resp.json().catch(() => ({}));
        const info = json?.data || {};
        const status = String(info.status || '').trim().toUpperCase();
        if (resp.ok && json.success && status === 'CONECTADO') {
            _waOfflineDesdeMs = null;
            return {
                disponible: true,
                modo_laboratorio: false,
                offline_segundos: 0,
                fallback_permitido: false
            };
        }
        if (_waOfflineDesdeMs === null) {
            _waOfflineDesdeMs = Date.now();
        }
        const localOff = Math.floor((Date.now() - _waOfflineDesdeMs) / 1000);
        const remoteOff = Number(info.offline_seconds || 0);
        const offlineSeg = Math.max(localOff, Number.isFinite(remoteOff) ? remoteOff : 0);
        return {
            disponible: false,
            modo_laboratorio: false,
            status: status || 'DESCONECTADO',
            offline_segundos: offlineSeg,
            fallback_permitido: offlineSeg > 60
        };
    } catch (_) {
        if (_waOfflineDesdeMs === null) {
            _waOfflineDesdeMs = Date.now();
        }
        const offlineSeg = Math.floor((Date.now() - _waOfflineDesdeMs) / 1000);
        return {
            disponible: false,
            modo_laboratorio: false,
            status: 'INACCESIBLE',
            offline_segundos: offlineSeg,
            fallback_permitido: offlineSeg > 60
        };
    }
}

async function despacharCodigoOtpWhatsApp({ wa549, mensajeTexto, modoPrueba = false }) {
    const interceptado = debeInterceptarComunicacionSandbox({
        esSimulacion: Boolean(modoPrueba),
        modoPruebaNodo: Boolean(modoPrueba),
        canal: CANALES_COMUNICACION_NODOS.AUTH_OTP
    });
    if (interceptado) {
        return { ok: false, error: 'Canal AUTH_OTP inesperadamente interceptado por sandbox.' };
    }

    // Blindaje doble en Laboratorio: NUNCA relayar OTPs de prueba a Producción ni consumir sesión WA.
    if (esModoLaboratorioOtp()) {
        console.log(`🧪 [NODOS-AUTH-OTP-LAB] Simulación local de envío AUTH_OTP -> +${wa549} | ${mensajeTexto}`);
        return {
            ok: true,
            simulated_lab: true,
            canal: CANALES_COMUNICACION_NODOS.AUTH_OTP
        };
    }

    const wpRes = await fetch('http://127.0.0.1:3004/facturacion/whatsapp/enviar-mensaje', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            destinatarios: wa549,
            mensajeTexto
        }),
        signal: AbortSignal.timeout(18000)
    });
    const wpJson = await wpRes.json().catch(() => ({}));
    if (!wpRes.ok || !wpJson.success) {
        return {
            ok: false,
            status: wpRes.status,
            error: wpJson.error || wpJson.message || 'No se pudo enviar el código por WhatsApp.'
        };
    }
    return {
        ok: true,
        simulated_lab: false,
        canal: CANALES_COMUNICACION_NODOS.AUTH_OTP
    };
}

async function resolverNodoActivoPorSlug(runner, slug) {
    const res = await runner.query(
        `SELECT id, slug, nombre_marca, COALESCE(activo, true) AS activo,
                COALESCE(modo_prueba, false) AS modo_prueba,
                COALESCE(otp_requerido_alta, true) AS otp_requerido_alta
         FROM public.nodos_maestro
         WHERE (LOWER(slug) = LOWER($1) OR LOWER(COALESCE(slug_historico, '')) = LOWER($1))
           AND COALESCE(activo, true) = true
         ORDER BY CASE WHEN LOWER(slug) = LOWER($1) THEN 0 ELSE 1 END
         LIMIT 1`,
        [String(slug || '').trim()]
    );
    if (res.rows.length === 0) {
        throw crearErrorOtp(404, 'TIENDA_NO_ENCONTRADA', 'Tienda no encontrada.');
    }
    return res.rows[0];
}

async function solicitarCodigoOtpTienda(slug, payload = {}, ctx = {}) {
    await asegurarEsquemaOtp();

    const nodo = await resolverNodoActivoPorSlug(db, slug);
    const challengeReq = String(payload.auth_challenge || payload.challenge || '').trim();
    if (!validarChallengeAuthTienda(challengeReq, { nodoId: nodo.id })) {
        throw crearErrorOtp(403, 'CHALLENGE_INVALIDO', 'Recargá la tienda para obtener una sesión de verificación válida.');
    }

    const valWa = validarWhatsappArgentino10(payload.telefono || payload.vecino_telefono || '');
    if (!valWa.ok) {
        throw crearErrorOtp(400, 'TELEFONO_INVALIDO', valWa.error);
    }
    const telNorm = valWa.local10;
    const ipOrigen = String(ctx.ip_origen || 'unknown').trim().slice(0, 80) || 'unknown';
    const visitorId = String(payload.visitor_id || ctx.visitor_id || '').trim().slice(0, 120) || null;
    const esModoPrueba = Boolean(nodo.modo_prueba);

    const [cuotaTelRes, cuotaIpRes, cuotaSandboxRes, vecExistRes] = await Promise.all([
        db.query(
            `SELECT
                EXTRACT(EPOCH FROM (NOW() - MAX(created_at))) AS seg_desde_ultimo,
                COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '1 hour')::int AS cnt_1h,
                COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int AS cnt_24h
             FROM public.nodos_auth_otp
             WHERE nodo_id = $1::int AND telefono_normalizado = $2`,
            [nodo.id, telNorm]
        ),
        db.query(
            `SELECT
                COUNT(*) FILTER (
                    WHERE ip_origen = $1
                      AND created_at >= NOW() - INTERVAL '15 minutes'
                )::int AS cnt_ip_15m,
                COUNT(*) FILTER (
                    WHERE ip_origen = $1
                      AND created_at >= NOW() - INTERVAL '24 hours'
                )::int AS cnt_ip_24h,
                COUNT(*) FILTER (
                    WHERE $2::varchar IS NOT NULL
                      AND visitor_id = $2::varchar
                      AND created_at >= NOW() - INTERVAL '15 minutes'
                )::int AS cnt_vis_15m,
                COUNT(*) FILTER (
                    WHERE $2::varchar IS NOT NULL
                      AND visitor_id = $2::varchar
                      AND created_at >= NOW() - INTERVAL '24 hours'
                )::int AS cnt_vis_24h
             FROM public.nodos_auth_otp
             WHERE created_at >= NOW() - INTERVAL '24 hours'`,
            [ipOrigen, visitorId]
        ),
        esModoPrueba
            ? db.query(
                `SELECT COUNT(*)::int AS cnt_sim_24h
                 FROM public.nodos_auth_otp
                 WHERE nodo_id = $1::int
                   AND es_simulacion = true
                   AND created_at >= NOW() - INTERVAL '24 hours'`,
                [nodo.id]
            )
            : Promise.resolve({ rows: [{ cnt_sim_24h: 0 }] }),
        db.query(
            `SELECT id FROM public.nodos_vecinos
             WHERE nodo_id = $1::int AND telefono_normalizado = $2 AND COALESCE(activo, true) = true
             LIMIT 1`,
            [nodo.id, telNorm]
        )
    ]);

    const qTel = cuotaTelRes.rows[0] || {};
    const segDesdeUltimo = qTel.seg_desde_ultimo != null ? Number(qTel.seg_desde_ultimo) : null;
    if (segDesdeUltimo !== null && segDesdeUltimo < OTP_COOLDOWN_SEGUNDOS) {
        const retryAfter = Math.max(1, Math.ceil(OTP_COOLDOWN_SEGUNDOS - segDesdeUltimo));
        throw crearErrorOtp(
            429,
            'OTP_COOLDOWN',
            `Esperá ${retryAfter} segundos antes de pedir un nuevo código.`,
            { retry_after_sec: retryAfter }
        );
    }
    if (Number(qTel.cnt_1h || 0) >= OTP_CUOTA_TEL_HORA) {
        throw crearErrorOtp(
            429,
            'OTP_RATE_LIMIT_TELEFONO_HORA',
            'Alcanzaste el límite temporal de códigos por hora para este número. Intentá más tarde.'
        );
    }
    if (Number(qTel.cnt_24h || 0) >= OTP_CUOTA_TEL_DIA) {
        throw crearErrorOtp(
            429,
            'OTP_RATE_LIMIT_TELEFONO_DIA',
            'Alcanzaste el máximo diario de códigos para este número. Si cambiaste de celular, podés solicitar ayuda abajo.'
        );
    }

    const qIp = cuotaIpRes.rows[0] || {};
    if (Number(qIp.cnt_ip_15m || 0) >= OTP_CUOTA_IP_15MIN || Number(qIp.cnt_vis_15m || 0) >= OTP_CUOTA_IP_15MIN) {
        throw crearErrorOtp(
            429,
            'OTP_RATE_LIMIT_IP_15M',
            'Demasiadas solicitudes de código desde este dispositivo. Esperá unos minutos.'
        );
    }
    if (Number(qIp.cnt_ip_24h || 0) >= OTP_CUOTA_IP_DIA || Number(qIp.cnt_vis_24h || 0) >= OTP_CUOTA_IP_DIA) {
        throw crearErrorOtp(
            429,
            'OTP_RATE_LIMIT_IP_DIA',
            'Se superó el límite diario de verificaciones desde este dispositivo.'
        );
    }

    if (esModoPrueba && Number(cuotaSandboxRes.rows[0]?.cnt_sim_24h || 0) >= OTP_CUOTA_MODO_PRUEBA_DIA) {
        throw crearErrorOtp(
            429,
            'OTP_LIMITE_DIARIO_MODO_PRUEBA',
            'Se alcanzó el tope diario de códigos de acceso en Modo Prueba para esta tienda.'
        );
    }

    const existeCuenta = vecExistRes.rows.length > 0;
    const dispWa = await consultarDisponibilidadWhatsappOtp(ctx.opcionesTest || {});
    if (!dispWa.disponible) {
        if (existeCuenta) {
            throw crearErrorOtp(
                503,
                'WA_OFFLINE_CUENTA_EXISTENTE',
                'El servicio de verificación por WhatsApp está momentáneamente demorado. Por seguridad de tu cuenta, intentá nuevamente en unos minutos.'
            );
        }
        if (dispWa.fallback_permitido) {
            return {
                ok: true,
                fallback_alta_permitido: true,
                offline_segundos: dispWa.offline_segundos,
                telefono_normalizado: telNorm,
                telefono_display: valWa.display,
                mensaje: 'Nuestro servicio de mensajería está momentáneamente demorado; podés continuar tu primera compra sin esperar el código.'
            };
        }
        throw crearErrorOtp(
            503,
            'WA_TEMPORALMENTE_NO_DISPONIBLE',
            'El servicio de verificación por WhatsApp está reconectando. Reintentá en unos segundos.'
        );
    }

    const codigo = generarCodigoOtp6();
    const codigoHash = hashearCodigoOtp(nodo.id, telNorm, codigo);
    const mensajeTexto = construirMensajeOtpMarcaBlanca({
        nombreMarca: nodo.nombre_marca,
        codigo,
        modoPrueba: esModoPrueba
    });

    const insRes = await db.query(
        `INSERT INTO public.nodos_auth_otp (
            nodo_id, telefono_normalizado, codigo_hash, expira_at,
            intentos, usado_at, ip_origen, visitor_id, es_simulacion
         ) VALUES ($1::int, $2, $3, NOW() + ($4 || ' seconds')::interval, 0, NULL, $5, $6, $7::boolean)
         RETURNING id, expira_at`,
        [nodo.id, telNorm, codigoHash, String(OTP_TTL_SEGUNDOS), ipOrigen, visitorId, esModoPrueba]
    );
    const otpId = Number(insRes.rows[0].id);

    const despacho = await despacharCodigoOtpWhatsApp({
        wa549: valWa.wa549,
        mensajeTexto,
        modoPrueba: esModoPrueba
    });
    if (!despacho.ok) {
        await db.query('DELETE FROM public.nodos_auth_otp WHERE id = $1::int', [otpId]).catch(() => {});
        const dispRe = await consultarDisponibilidadWhatsappOtp(ctx.opcionesTest || {});
        if (!existeCuenta && dispRe.fallback_permitido) {
            return {
                ok: true,
                fallback_alta_permitido: true,
                offline_segundos: dispRe.offline_segundos,
                telefono_normalizado: telNorm,
                telefono_display: valWa.display,
                mensaje: 'No pudimos enviar el mensaje en este instante; podés continuar tu primera compra y verificaremos tu WhatsApp luego.'
            };
        }
        throw crearErrorOtp(
            503,
            'ERROR_DESPACHO_OTP_WA',
            despacho.error || 'No pudimos enviar el código de verificación por WhatsApp.'
        );
    }

    return {
        ok: true,
        fallback_alta_permitido: false,
        ttl_segundos: OTP_TTL_SEGUNDOS,
        cooldown_segundos: OTP_COOLDOWN_SEGUNDOS,
        expira_at: insRes.rows[0].expira_at,
        telefono_normalizado: telNorm,
        telefono_display: valWa.display,
        canal: CANALES_COMUNICACION_NODOS.AUTH_OTP,
        ...(esModoLaboratorioOtp() ? {
            simulated_lab: true,
            debug_otp_laboratorio: codigo,
            mensaje_preview: mensajeTexto
        } : {})
    };
}

async function verificarCodigoOtpTienda(slug, payload = {}) {
    await asegurarEsquemaOtp();

    const nodo = await resolverNodoActivoPorSlug(db, slug);
    const esModoPrueba = Boolean(nodo.modo_prueba);
    const registroTokenReq = String(payload.registro_token || '').trim();

    // Camino B: completar alta de vecino nuevo que ya verificó su OTP en Paso 2 y ahora envía su Nombre y Apellido
    if (registroTokenReq) {
        const regData = validarRegistroTokenOtp(registroTokenReq, { nodoId: nodo.id });
        if (!regData || !regData.tel) {
            throw crearErrorOtp(401, 'REGISTRO_TOKEN_INVALIDO', 'Tu validación venció. Solicitá un nuevo código por WhatsApp.');
        }
        const valNom = validarNombreApellidoVecino(payload.nombre_completo || payload.vecino_nombre || '');
        if (!valNom.ok) {
            throw crearErrorOtp(400, 'NOMBRE_INVALIDO', valNom.error);
        }
        const valWaReg = validarWhatsappArgentino10(regData.tel);
        if (!valWaReg.ok) {
            throw crearErrorOtp(400, 'TELEFONO_INVALIDO', valWaReg.error);
        }

        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const exRes = await client.query(
                `SELECT * FROM public.nodos_vecinos
                 WHERE nodo_id = $1::int AND telefono_normalizado = $2
                 LIMIT 1 FOR UPDATE`,
                [nodo.id, valWaReg.local10]
            );
            let vecRow = null;
            let esNuevo = true;
            if (exRes.rows.length > 0) {
                esNuevo = false;
                const prev = exRes.rows[0];
                const tok = (prev.portal_token && esSesionPortalTokenVigente(prev))
                    ? String(prev.portal_token).trim()
                    : generarPortalTokenVecinoNodo();
                const upd = await client.query(
                    `UPDATE public.nodos_vecinos
                     SET nombre_completo = COALESCE(NULLIF(TRIM($2), ''), nombre_completo),
                         portal_token = $3,
                         portal_token_emitido_at = NOW(),
                         ultimo_acceso_at = NOW(),
                         telefono_verificado_at = NOW(),
                         auth_provider = 'WHATSAPP_OTP',
                         pendiente_verificacion_otp = false,
                         es_simulacion = false,
                         activo = true,
                         updated_at = NOW()
                     WHERE id = $1::int
                     RETURNING *`,
                    [prev.id, valNom.nombreLimpio, tok]
                );
                vecRow = upd.rows[0];
            } else {
                const tok = generarPortalTokenVecinoNodo();
                const ins = await client.query(
                    `INSERT INTO public.nodos_vecinos (
                        nodo_id, nombre_completo, telefono_whatsapp, telefono_normalizado,
                        portal_token, portal_token_emitido_at, ultimo_acceso_at,
                        telefono_verificado_at, auth_provider, pendiente_verificacion_otp,
                        activo, es_simulacion
                     ) VALUES ($1::int, $2, $3, $3, $4, NOW(), NOW(), NOW(), 'WHATSAPP_OTP', false, true, false)
                     RETURNING *`,
                    [nodo.id, valNom.nombreLimpio, valWaReg.local10, tok]
                );
                const insId = Number(ins.rows[0].id);
                const codVec = formatearCodigoVecinoNodo(nodo.id, insId);
                const updCod = await client.query(
                    'UPDATE public.nodos_vecinos SET codigo_vecino = $2 WHERE id = $1::int RETURNING *',
                    [insId, codVec]
                );
                vecRow = updCod.rows[0];
            }

            const domiciliosLibreta = await libretaDomiciliosService.listarDomiciliosActivosVecinoTx(client, vecRow.id);
            await client.query('COMMIT');
            return {
                ok: true,
                es_nuevo: esNuevo,
                requiere_nombre: false,
                portal_token: vecRow.portal_token,
                vecino: {
                    id: Number(vecRow.id),
                    codigo_vecino: vecRow.codigo_vecino,
                    nombre_completo: vecRow.nombre_completo,
                    telefono_whatsapp: vecRow.telefono_whatsapp,
                    telefono_normalizado: vecRow.telefono_normalizado,
                    telefono_display: valWaReg.display,
                    telefono_verificado_at: vecRow.telefono_verificado_at,
                    es_simulacion: Boolean(vecRow.es_simulacion),
                    saldo_custodia_lamda: Number(vecRow.saldo_custodia_lamda || 0)
                },
                domicilios_libreta: domiciliosLibreta
            };
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    // Camino A: verificar código OTP de 6 dígitos
    const valWa = validarWhatsappArgentino10(payload.telefono || payload.vecino_telefono || '');
    if (!valWa.ok) {
        throw crearErrorOtp(400, 'TELEFONO_INVALIDO', valWa.error);
    }
    const telNorm = valWa.local10;
    const codigoIngresado = String(payload.codigo || payload.otp || '').replace(/\D+/g, '').trim();
    if (!/^\d{6}$/.test(codigoIngresado)) {
        throw crearErrorOtp(400, 'OTP_FORMATO_INVALIDO', 'Ingresá el código numérico de 6 dígitos que recibiste por WhatsApp.');
    }

    const client = await db.connect();
    try {
        await client.query('BEGIN');

        const otpRes = await client.query(
            `SELECT * FROM public.nodos_auth_otp
             WHERE nodo_id = $1::int
               AND telefono_normalizado = $2
               AND usado_at IS NULL
             ORDER BY id DESC
             LIMIT 1
             FOR UPDATE`,
            [nodo.id, telNorm]
        );
        if (otpRes.rows.length === 0) {
            throw crearErrorOtp(400, 'OTP_EXPIRADO_O_INEXISTENTE', 'No hay un código activo para ese número. Solicitá uno nuevo.');
        }

        const otpRow = otpRes.rows[0];
        if (new Date(otpRow.expira_at).getTime() <= Date.now()) {
            await client.query('UPDATE public.nodos_auth_otp SET usado_at = NOW() WHERE id = $1::int', [otpRow.id]);
            await client.query('COMMIT');
            throw crearErrorOtp(400, 'OTP_EXPIRADO_O_INEXISTENTE', 'Tu código venció (dura 5 minutos). Solicitá uno nuevo.');
        }
        if (Number(otpRow.intentos || 0) >= OTP_MAX_INTENTOS) {
            throw crearErrorOtp(429, 'OTP_MAX_INTENTOS', 'Superaste el máximo de 5 intentos. Esperá un momento y solicitá un nuevo código.');
        }

        const hashIngresado = hashearCodigoOtp(nodo.id, telNorm, codigoIngresado);
        if (!compararHexSeguro(otpRow.codigo_hash, hashIngresado)) {
            const nuevosIntentos = Number(otpRow.intentos || 0) + 1;
            await client.query(
                `UPDATE public.nodos_auth_otp
                 SET intentos = $2::smallint,
                     usado_at = CASE WHEN $3::boolean THEN NOW() ELSE NULL END
                 WHERE id = $1::int`,
                [otpRow.id, nuevosIntentos, nuevosIntentos >= OTP_MAX_INTENTOS]
            );
            await client.query('COMMIT');
            const restantes = Math.max(0, OTP_MAX_INTENTOS - nuevosIntentos);
            if (restantes === 0) {
                throw crearErrorOtp(429, 'OTP_MAX_INTENTOS', 'Código incorrecto. Agotaste los 5 intentos; solicitá un código nuevo.', { intentos_restantes: 0 });
            }
            throw crearErrorOtp(401, 'OTP_INCORRECTO', `El código ingresado no coincide. Te quedan ${restantes} intento${restantes === 1 ? '' : 's'}.`, { intentos_restantes: restantes });
        }

        // OTP válido: invalidarlo junto a cualquier otro previo sin usar del mismo teléfono
        await client.query(
            `UPDATE public.nodos_auth_otp
             SET usado_at = NOW()
             WHERE nodo_id = $1::int AND telefono_normalizado = $2 AND usado_at IS NULL`,
            [nodo.id, telNorm]
        );

        const vecRes = await client.query(
            `SELECT * FROM public.nodos_vecinos
             WHERE nodo_id = $1::int AND telefono_normalizado = $2
             LIMIT 1
             FOR UPDATE`,
            [nodo.id, telNorm]
        );

        if (vecRes.rows.length > 0) {
            const prev = vecRes.rows[0];
            const nombreReq = String(payload.nombre_completo || payload.vecino_nombre || '').trim();
            const valNomOpt = nombreReq ? validarNombreApellidoVecino(nombreReq) : { ok: false };
            const tok = (prev.portal_token && String(prev.portal_token).trim().length >= 16 && esSesionPortalTokenVigente(prev))
                ? String(prev.portal_token).trim()
                : generarPortalTokenVecinoNodo();
            const upd = await client.query(
                `UPDATE public.nodos_vecinos
                 SET nombre_completo = CASE WHEN $2::varchar <> '' THEN $2::varchar ELSE nombre_completo END,
                     codigo_vecino = COALESCE(NULLIF(TRIM(codigo_vecino), ''), $4),
                     portal_token = $3,
                     portal_token_emitido_at = NOW(),
                     ultimo_acceso_at = NOW(),
                     telefono_verificado_at = NOW(),
                     auth_provider = 'WHATSAPP_OTP',
                     pendiente_verificacion_otp = false,
                     es_simulacion = false,
                     activo = true,
                     updated_at = NOW()
                 WHERE id = $1::int
                 RETURNING *`,
                [prev.id, valNomOpt.ok ? valNomOpt.nombreLimpio : '', tok, formatearCodigoVecinoNodo(nodo.id, prev.id)]
            );
            const vecRow = upd.rows[0];
            const domiciliosLibreta = await libretaDomiciliosService.listarDomiciliosActivosVecinoTx(client, vecRow.id);
            await client.query('COMMIT');
            return {
                ok: true,
                es_nuevo: false,
                requiere_nombre: false,
                portal_token: vecRow.portal_token,
                vecino: {
                    id: Number(vecRow.id),
                    codigo_vecino: vecRow.codigo_vecino,
                    nombre_completo: vecRow.nombre_completo,
                    telefono_whatsapp: vecRow.telefono_whatsapp,
                    telefono_normalizado: vecRow.telefono_normalizado,
                    telefono_display: valWa.display,
                    telefono_verificado_at: vecRow.telefono_verificado_at,
                    es_simulacion: Boolean(vecRow.es_simulacion),
                    saldo_custodia_lamda: Number(vecRow.saldo_custodia_lamda || 0)
                },
                domicilios_libreta: domiciliosLibreta
            };
        }

        // Teléfono verificado por OTP aún sin ficha en nodos_vecinos
        const nomPayload = String(payload.nombre_completo || payload.vecino_nombre || '').trim();
        const valNom = nomPayload ? validarNombreApellidoVecino(nomPayload) : { ok: false };
        if (!valNom.ok) {
            await client.query('COMMIT');
            return {
                ok: true,
                es_nuevo: true,
                requiere_nombre: true,
                registro_token: emitirRegistroTokenOtp({ nodoId: nodo.id, telefonoNormalizado: telNorm }),
                telefono_normalizado: telNorm,
                telefono_display: valWa.display
            };
        }

        const tokNuevo = generarPortalTokenVecinoNodo();
        const ins = await client.query(
            `INSERT INTO public.nodos_vecinos (
                nodo_id, nombre_completo, telefono_whatsapp, telefono_normalizado,
                portal_token, portal_token_emitido_at, ultimo_acceso_at,
                telefono_verificado_at, auth_provider, pendiente_verificacion_otp,
                activo, es_simulacion
             ) VALUES ($1::int, $2, $3, $3, $4, NOW(), NOW(), NOW(), 'WHATSAPP_OTP', false, true, false)
             RETURNING *`,
            [nodo.id, valNom.nombreLimpio, telNorm, tokNuevo]
        );
        const insId = Number(ins.rows[0].id);
        const updCod = await client.query(
            'UPDATE public.nodos_vecinos SET codigo_vecino = $2 WHERE id = $1::int RETURNING *',
            [insId, formatearCodigoVecinoNodo(nodo.id, insId)]
        );
        const vecRow = updCod.rows[0];
        await client.query('COMMIT');
        return {
            ok: true,
            es_nuevo: true,
            requiere_nombre: false,
            portal_token: vecRow.portal_token,
            vecino: {
                id: Number(vecRow.id),
                codigo_vecino: vecRow.codigo_vecino,
                nombre_completo: vecRow.nombre_completo,
                telefono_whatsapp: vecRow.telefono_whatsapp,
                telefono_normalizado: vecRow.telefono_normalizado,
                telefono_display: valWa.display,
                telefono_verificado_at: vecRow.telefono_verificado_at,
                es_simulacion: Boolean(vecRow.es_simulacion),
                saldo_custodia_lamda: Number(vecRow.saldo_custodia_lamda || 0)
            },
            domicilios_libreta: []
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

async function solicitarCambioTelefonoTienda(slug, payload = {}, ctx = {}) {
    await asegurarEsquemaOtp();

    const nodo = await resolverNodoActivoPorSlug(db, slug);
    const valAnt = validarWhatsappArgentino10(payload.telefono_anterior || '');
    if (!valAnt.ok) {
        throw crearErrorOtp(400, 'TELEFONO_ANTERIOR_INVALIDO', `Número anterior: ${valAnt.error}`);
    }
    const valNue = validarWhatsappArgentino10(payload.telefono_nuevo || '');
    if (!valNue.ok) {
        throw crearErrorOtp(400, 'TELEFONO_NUEVO_INVALIDO', `Número nuevo: ${valNue.error}`);
    }
    if (valAnt.local10 === valNue.local10) {
        throw crearErrorOtp(400, 'MISMO_TELEFONO', 'El número nuevo debe ser distinto al número anterior.');
    }
    const nombreInformado = String(payload.nombre_informado || payload.nombre_completo || '').trim().slice(0, 160);
    if (nombreInformado.length < 2) {
        throw crearErrorOtp(400, 'NOMBRE_REQUERIDO', 'Indicá tu nombre y apellido para ayudar al equipo a verificar el cambio.');
    }

    const vecRes = await db.query(
        `SELECT id FROM public.nodos_vecinos
         WHERE nodo_id = $1::int AND telefono_normalizado = $2
         LIMIT 1`,
        [nodo.id, valAnt.local10]
    );
    const vecinoIdInterno = vecRes.rows[0]?.id ? Number(vecRes.rows[0].id) : null;
    const motivo = String(payload.motivo || payload.nota || '').trim().slice(0, 500) || null;
    const ipOrigen = String(ctx.ip_origen || 'unknown').trim().slice(0, 80) || 'unknown';
    const visitorId = String(payload.visitor_id || ctx.visitor_id || '').trim().slice(0, 120) || null;

    await db.query(
        `INSERT INTO public.nodos_vecinos_cambios_telefono (
            nodo_id, vecino_id, tipo_registro, estado, nombre_informado,
            telefono_anterior, telefono_nuevo, motivo_o_nota, ip_origen, visitor_id
         ) VALUES ($1::int, $2::int, 'SOLICITUD_VECINO', 'PENDIENTE', $3, $4, $5, $6, $7, $8)`,
        [nodo.id, vecinoIdInterno, nombreInformado, valAnt.local10, valNue.local10, motivo, ipOrigen, visitorId]
    );

    // Respuesta genérica para no enumerar si la cuenta existe o no
    return {
        ok: true,
        mensaje: 'Recibimos tu solicitud de cambio de número. El equipo de la tienda la revisará y actualizará tu cuenta a la brevedad.'
    };
}

module.exports = {
    OTP_TTL_SEGUNDOS,
    OTP_COOLDOWN_SEGUNDOS,
    OTP_MAX_INTENTOS,
    OTP_CUOTA_TEL_HORA,
    OTP_CUOTA_TEL_DIA,
    OTP_CUOTA_IP_15MIN,
    OTP_CUOTA_IP_DIA,
    OTP_CUOTA_MODO_PRUEBA_DIA,
    SESION_PORTAL_DIAS,
    esModoLaboratorioOtp,
    emitirChallengeAuthTienda,
    validarChallengeAuthTienda,
    emitirRegistroTokenOtp,
    validarRegistroTokenOtp,
    generarCodigoOtp6,
    hashearCodigoOtp,
    compararHexSeguro,
    esSesionPortalTokenVigente,
    tocarUltimoAccesoVecino,
    construirMensajeOtpMarcaBlanca,
    consultarDisponibilidadWhatsappOtp,
    despacharCodigoOtpWhatsApp,
    solicitarCodigoOtpTienda,
    verificarCodigoOtpTienda,
    solicitarCambioTelefonoTienda
};
