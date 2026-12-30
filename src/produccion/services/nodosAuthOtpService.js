'use strict';

/**
 * Servicio de Autenticación Multicanal del Comprador Final (Marca Blanca)
 * -------------------------------------------------------------------------------
 * - Mantiene el núcleo HMAC-SHA256 + crypto.timingSafeEqual + sesión deslizante 90d.
 * - Desacopla el envío de códigos/accesos respecto del WhatsApp personal (:3004):
 *   1. Canal Primario WABA Click-to-Verify (Meta WhatsApp Cloud API webhook firmado
 *      `X-Hub-Signature-256`, costo $0 en ventana 24h + código de respaldo PC).
 *   2. Canal Inmediato y Fallback Permanente Email OTP (Resend API / SMTP dedicado
 *      con Display Name del Nodo, bloqueo explícito de GMAIL_USER / correos personales).
 *   3. Link Mágico de 1 solo uso emitido desde `/gestor`.
 *   4. Bloqueo seguro de `:3004` (`NODOS_OTP_ALLOW_WA_LOCAL=false` por defecto cuando
 *      existe Email OTP o WABA activo).
 */

const crypto = require('crypto');
const path = require('path');
const QRCode = require('qrcode');
const db = require('../config/database');
const { asegurarEsquemaEtapa13Nodos } = require('../migrations/asegurarEsquemaEtapa13Nodos');
const { asegurarEsquemaEtapa15AuthMulticanal } = require('../migrations/asegurarEsquemaEtapa15AuthMulticanal');
const { asegurarEsquemaEtapa16IdentidadBlindada } = require('../migrations/asegurarEsquemaEtapa16IdentidadBlindada');
const { asegurarEsquemaEtapa17Nodos } = require('../migrations/asegurarEsquemaEtapa17Nodos');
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
const {
    obtenerConfigMetaWhatsapp,
    construirUrlGraphMeta,
    verificarFirmaXHubSignature256
} = require('../../shared/metaWhatsappConfig');

const OTP_TTL_SEGUNDOS = 300;
const EMAIL_OTP_TTL_SEGUNDOS = 900;
const OTP_COOLDOWN_SEGUNDOS = 60;
const OTP_MAX_INTENTOS = 5;
const OTP_CUOTA_TEL_HORA = 3;
const OTP_CUOTA_TEL_DIA = 6;
const OTP_CUOTA_IP_15MIN = 5;
const OTP_CUOTA_IP_DIA = 15;
const OTP_CUOTA_MODO_PRUEBA_DIA = 30;
const WABA_OUTBOUND_COSTO_USD = 0.0260;
const WABA_OUTBOUND_CUOTA_TEL_HORA = 3;
const WABA_OUTBOUND_CUOTA_TEL_DIA = 5;
const WABA_OUTBOUND_CUOTA_IP_15M = 5;
const WABA_OUTBOUND_CUOTA_IP_DIA = 12;
const CHALLENGE_TTL_MS = 20 * 60 * 1000;
const REGISTRO_TOKEN_TTL_MS = 15 * 60 * 1000;
const EMAIL_REMITENTE_DEFAULT_LAB = 'accesos@tienda.lamdaser.com';
const CORREOS_PERSONALES_BLOQUEADOS = new Set(['miserrano75@gmail.com']);

let _esquemaOtpListo = false;
let _secretFallbackProceso = null;
let _waOfflineDesdeMs = null;
let _smtpAuthTransporterCache = { key: '', transporter: null };
const _ultimoDespachoLabAuth = {
    email: null,
    waba_reply: null,
    waba_outbound: null
};
const _wabaWebhookStatusesRecientes = [];
const _wabaWebhookRechazosRecientes = [];

function obtenerEstadosRecientesWebhookWaba() {
    return _wabaWebhookStatusesRecientes.slice();
}

function obtenerRechazosRecientesWebhookWaba() {
    return _wabaWebhookRechazosRecientes.slice();
}

function resumirEstructuraPayloadMetaSinPii(bodyObj = {}) {
    if (!bodyObj || typeof bodyObj !== 'object') {
        return {
            object: null,
            entry_count: 0,
            entry_ids: [],
            fields: [],
            phone_number_ids: [],
            messages_count: 0,
            message_types: [],
            statuses_count: 0,
            status_values: [],
            status_errors: []
        };
    }
    const entries = Array.isArray(bodyObj.entry) ? bodyObj.entry : [];
    const entryIds = [];
    const fields = [];
    const phoneNumberIds = [];
    const messageTypes = [];
    const statusValues = [];
    const statusErrors = [];
    let messagesCount = 0;
    let statusesCount = 0;

    for (const ent of entries) {
        if (ent && ent.id) entryIds.push(String(ent.id));
        const changes = Array.isArray(ent?.changes) ? ent.changes : [];
        for (const ch of changes) {
            if (ch && ch.field) {
                const f = String(ch.field).trim();
                if (f && !fields.includes(f)) fields.push(f);
            }
            const val = ch?.value || {};
            if (val?.metadata?.phone_number_id) {
                const pid = String(val.metadata.phone_number_id);
                if (!phoneNumberIds.includes(pid)) phoneNumberIds.push(pid);
            }
            if (Array.isArray(val.messages)) {
                messagesCount += val.messages.length;
                for (const m of val.messages) {
                    if (m && m.type) {
                        const t = String(m.type).toLowerCase();
                        if (!messageTypes.includes(t)) messageTypes.push(t);
                    }
                }
            }
            if (Array.isArray(val.statuses)) {
                statusesCount += val.statuses.length;
                for (const st of val.statuses) {
                    if (st && st.status) {
                        const s = String(st.status).toLowerCase();
                        if (!statusValues.includes(s)) statusValues.push(s);
                    }
                    if (Array.isArray(st?.errors)) {
                        for (const e of st.errors) {
                            statusErrors.push({
                                code: e?.code ?? null,
                                title: e?.title ? String(e.title).slice(0, 100) : null
                            });
                        }
                    }
                }
            }
        }
    }

    return {
        object: bodyObj.object ? String(bodyObj.object) : null,
        entry_count: entries.length,
        entry_ids: entryIds,
        fields,
        phone_number_ids: phoneNumberIds,
        messages_count: messagesCount,
        message_types: messageTypes,
        statuses_count: statusesCount,
        status_values: statusValues,
        status_errors: statusErrors
    };
}

function registrarRechazoWebhookWaba(registro = {}) {
    const entry = {
        ...registro,
        received_at: new Date().toISOString()
    };
    _wabaWebhookRechazosRecientes.unshift(entry);
    if (_wabaWebhookRechazosRecientes.length > 20) {
        _wabaWebhookRechazosRecientes.length = 20;
    }
    return entry;
}

async function asegurarEsquemaOtp() {
    if (_esquemaOtpListo) return;
    await asegurarEsquemaEtapa13Nodos(null, { log: false });
    await asegurarEsquemaEtapa15AuthMulticanal(null, { log: false });
    await asegurarEsquemaEtapa16IdentidadBlindada(null, { log: false });
    await asegurarEsquemaEtapa17Nodos(null, { log: false });
    _esquemaOtpListo = true;
}

function esElegibleNotificacionWhatsappSaliente(vecino) {
    if (!vecino || vecino.activo === false) return false;
    const telNorm = String(vecino.telefono_normalizado || '').trim();
    if (!telNorm) return false;
    return Boolean(vecino.telefono_verificado_at);
}

async function resolverVecinoPorPortalTokenActivo(runner, nodoId, portalTokenRaw = '') {
    const clean = String(portalTokenRaw || '').trim();
    if (!clean || clean.length < 16 || !nodoId) return null;
    const res = await runner.query(
        `SELECT id, nodo_id, email_contacto, email_verificado_at, telefono_normalizado,
                telefono_verificado_at, portal_token, portal_token_emitido_at, ultimo_acceso_at, created_at
         FROM public.nodos_vecinos
         WHERE nodo_id = $1::int
           AND portal_token = $2
           AND COALESCE(activo, true) = true
         LIMIT 1`,
        [Number(nodoId), clean]
    );
    const row = res.rows[0] || null;
    if (!row || !esSesionPortalTokenVigente(row)) return null;
    return row;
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

function emitirRegistroTokenOtp({ nodoId, telefonoNormalizado = '', email = '', authProvider = 'WHATSAPP_OTP' }) {
    return firmarTokenEfimero({
        typ: 'NODOS_REGISTRO_OTP',
        nodo_id: Number(nodoId),
        tel: String(telefonoNormalizado || ''),
        email: String(email || '').trim().toLowerCase(),
        auth_provider: String(authProvider || 'WHATSAPP_OTP').trim().toUpperCase(),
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

function hashearCodigoOtp(nodoId, identidad, codigo) {
    const secret = obtenerSecretoOtpServidor();
    return crypto
        .createHmac('sha256', secret)
        .update(`${Number(nodoId)}:${String(identidad).trim().toLowerCase()}:${String(codigo).trim()}`)
        .digest('hex');
}

function sanitizarNombreMarcaBlanca(nombreMarca = '') {
    return String(nombreMarca || 'Nuestra Tienda')
        .replace(/\bLAMDA\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim() || 'Nuestra Tienda';
}

function validarEmailBasico(emailRaw = '') {
    const limpio = String(emailRaw || '').trim().toLowerCase();
    if (!limpio || limpio.length > 180) return { ok: false, error: 'Ingresá un correo electrónico válido.' };
    if (!/^[^\s@<>()[\]\\.,;:\s@"]+(?:\.[^\s@<>()[\]\\.,;:\s@"]+)*@(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(limpio)) {
        return { ok: false, error: 'Ingresá un correo electrónico válido.' };
    }
    return { ok: true, email: limpio };
}

function esEmailPersonalBloqueado(emailRaw = '') {
    const limpio = String(emailRaw || '').trim().toLowerCase();
    if (!limpio) return true;
    const matchAngle = limpio.match(/<([^>]+)>/);
    const dir = (matchAngle ? matchAngle[1] : limpio).trim().toLowerCase();
    if (!dir) return true;
    if (CORREOS_PERSONALES_BLOQUEADOS.has(dir)) return true;
    const gmailEnv = String(process.env.GMAIL_USER || '').trim().toLowerCase();
    if (gmailEnv && dir === gmailEnv) return true;
    if (dir.endsWith('@gmail.com') && dir.includes('miserrano')) return true;
    return false;
}

function normalizarNumeroWabaE164SinMas(raw = '') {
    const digits = String(raw || '').replace(/\D+/g, '');
    if (!digits) return '';
    if (digits.startsWith('549')) return digits;
    if (digits.startsWith('54') && digits.length >= 12) return `549${digits.slice(2)}`;
    if (digits.length === 10) return `549${digits}`;
    return digits;
}

function obtenerConfigEmailAuth() {
    const resendKey = String(process.env.RESEND_API_KEY || '').trim();
    const smtpHost = String(process.env.NODOS_AUTH_SMTP_HOST || '').trim();
    const smtpPort = Number(process.env.NODOS_AUTH_SMTP_PORT || 587);
    const smtpUser = String(process.env.NODOS_AUTH_SMTP_USER || '').trim();
    const smtpPass = String(process.env.NODOS_AUTH_SMTP_PASS || '').trim();
    const smtpSecure = String(process.env.NODOS_AUTH_SMTP_SECURE || '').trim().toLowerCase() === 'true' || smtpPort === 465;

    const fromRaw = String(process.env.NODOS_AUTH_EMAIL_FROM || '').trim();
    const fromValido = Boolean(fromRaw && !esEmailPersonalBloqueado(fromRaw));

    const esLab = esModoLaboratorioOtp();
    const permitirRealLab = String(process.env.NODOS_AUTH_EMAIL_PERMITIR_REAL_LAB || '').trim().toLowerCase() === 'true';
    const forzarMockLab = Boolean(esLab && !permitirRealLab);

    const resendOk = Boolean(!forzarMockLab && resendKey && fromValido);
    const smtpOk = Boolean(!forzarMockLab && smtpHost && smtpUser && smtpPass && fromValido);
    const fromEfectivo = fromValido
        ? fromRaw
        : (esLab ? EMAIL_REMITENTE_DEFAULT_LAB : '');

    return {
        resendKey,
        smtpHost,
        smtpPort,
        smtpUser,
        smtpPass,
        smtpSecure,
        fromEmail: fromEfectivo,
        fromBloqueadoPorPersonal: Boolean(fromRaw && esEmailPersonalBloqueado(fromRaw)),
        activo: resendOk || smtpOk || (esLab && Boolean(fromEfectivo)),
        transporte: resendOk ? 'RESEND' : (smtpOk ? 'SMTP_DEDICADO' : (esLab && Boolean(fromEfectivo) ? 'MOCK_LAB' : 'NINGUNO'))
    };
}

function obtenerConfigWabaAuth() {
    return obtenerConfigMetaWhatsapp();
}

function obtenerCapacidadesAuthTienda() {
    const waba = obtenerConfigWabaAuth();
    const emailCfg = obtenerConfigEmailAuth();
    const flagLegacy = String(process.env.NODOS_OTP_ALLOW_WA_LOCAL ?? '').trim().toLowerCase();

    let waLocalLegacyPermitido = false;
    if (flagLegacy === 'false' || flagLegacy === '0') {
        waLocalLegacyPermitido = false;
    } else if (flagLegacy === 'true' || flagLegacy === '1') {
        waLocalLegacyPermitido = true;
    } else {
        // Desacople automático por defecto: si hay WABA o Email Marca Blanca activo, :3004 queda bloqueado.
        waLocalLegacyPermitido = !(waba.activo || emailCfg.activo);
    }

    const wabaOutboundActivo = Boolean(waba.activo && waba.allowOutbound && waba.templateName);

    let canalPrimario = 'NINGUNO';
    if (wabaOutboundActivo) canalPrimario = 'WABA_OUTBOUND_OTP';
    else if (waba.activo) canalPrimario = 'WABA_CLICK_TO_VERIFY';
    else if (emailCfg.activo) canalPrimario = 'EMAIL_OTP';
    else if (waLocalLegacyPermitido) canalPrimario = 'WA_LOCAL_LEGACY';

    return {
        canal_primario: canalPrimario,
        waba_click_to_verify_activo: waba.activo,
        waba_outbound_activo: wabaOutboundActivo,
        waba_outbound_max_dia_global: waba.outboundMaxDiaGlobal,
        waba_credenciales_listas: waba.credencialesCompletas,
        waba_tiendas_activo: waba.tiendasActivo,
        waba_numero_display: waba.activo ? `+${waba.wabaNumber}` : null,
        waba_ttl_segundos: OTP_TTL_SEGUNDOS,
        email_otp_activo: emailCfg.activo,
        email_otp_ttl_segundos: EMAIL_OTP_TTL_SEGUNDOS,
        email_transporte: emailCfg.transporte,
        email_from_dominio: emailCfg.fromEmail ? emailCfg.fromEmail.split('@')[1] || null : null,
        wa_local_legacy_permitido: waLocalLegacyPermitido,
        link_magico_gestor_activo: true
    };
}

function obtenerUltimoDespachoLabAuth() {
    return {
        email: _ultimoDespachoLabAuth.email,
        waba_reply: _ultimoDespachoLabAuth.waba_reply,
        waba_outbound: _ultimoDespachoLabAuth.waba_outbound
    };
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
    const marcaLimpia = sanitizarNombreMarcaBlanca(nombreMarca);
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
    const cap = obtenerCapacidadesAuthTienda();
    if (!cap.wa_local_legacy_permitido) {
        return {
            ok: false,
            status: 403,
            code: 'CANAL_WA_LOCAL_DESHABILITADO',
            error: 'El canal WhatsApp interno está deshabilitado por política Marca Blanca.'
        };
    }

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
        `SELECT id, slug, nombre_marca, tema_visual, COALESCE(activo, true) AS activo,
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

// ============================================================================
// HELPER COMPARTIDO DE SESIÓN EN `public.nodos_vecinos`
// ============================================================================

async function autenticarOActualizarVecinoPorTelefonoTx(client, {
    nodo,
    telNorm,
    telDisplay = '',
    nombreOpcional = '',
    emailOpcional = '',
    authProvider = 'WHATSAPP_OTP',
    permitirAltaSinNombreSiNoHayNombre = false,
    telefonoVerificado = true,
    emailVerificado = false,
    vecinoSesionId = null
}) {
    const valNomOpt = nombreOpcional ? validarNombreApellidoVecino(nombreOpcional) : { ok: false };
    const emailVal = emailOpcional ? validarEmailBasico(emailOpcional) : { ok: false };
    const emailClean = emailVal.ok ? emailVal.email : '';
    const formatearRespuestaVecinoTx = async (vecRow, { esNuevo = false, cuentaUnificada = false } = {}) => {
        const domiciliosLibreta = await libretaDomiciliosService.listarDomiciliosActivosVecinoTx(client, vecRow.id);
        return {
            requiere_nombre: false,
            es_nuevo: esNuevo,
            ...(cuentaUnificada ? { cuenta_unificada_con_whatsapp: true } : {}),
            portal_token: vecRow.portal_token,
            vecino: {
                id: Number(vecRow.id),
                codigo_vecino: vecRow.codigo_vecino,
                nombre_completo: vecRow.nombre_completo,
                telefono_whatsapp: vecRow.telefono_whatsapp,
                telefono_normalizado: vecRow.telefono_normalizado,
                telefono_display: telDisplay || vecRow.telefono_normalizado,
                email_contacto: vecRow.email_contacto || null,
                telefono_verificado: Boolean(vecRow.telefono_verificado_at),
                telefono_verificado_at: vecRow.telefono_verificado_at || null,
                email_verificado: Boolean(vecRow.email_verificado_at),
                email_verificado_at: vecRow.email_verificado_at || null,
                pendiente_verificacion_otp: Boolean(vecRow.pendiente_verificacion_otp),
                auth_provider: vecRow.auth_provider,
                es_simulacion: Boolean(vecRow.es_simulacion),
                saldo_custodia_lamda: Number(vecRow.saldo_custodia_lamda || 0)
            },
            domicilios_libreta: domiciliosLibreta
        };
    };

    // Rama A: vinculación posterior de WhatsApp desde una sesión Email vigente (`vecinoSesionId`)
    if (vecinoSesionId && telefonoVerificado && telNorm) {
        const sesRes = await client.query(
            `SELECT * FROM public.nodos_vecinos
             WHERE id = $1::int AND nodo_id = $2::int
             LIMIT 1 FOR UPDATE`,
            [Number(vecinoSesionId), nodo.id]
        );
        const vecSes = sesRes.rows[0] || null;
        if (vecSes) {
            const telRes = await client.query(
                `SELECT * FROM public.nodos_vecinos
                 WHERE nodo_id = $1::int AND telefono_normalizado = $2
                 LIMIT 1 FOR UPDATE`,
                [nodo.id, telNorm]
            );
            const vecTel = telRes.rows[0] || null;

            if (!vecTel || Number(vecTel.id) === Number(vecSes.id)) {
                const tok = (vecSes.portal_token && String(vecSes.portal_token).trim().length >= 16 && esSesionPortalTokenVigente(vecSes))
                    ? String(vecSes.portal_token).trim()
                    : generarPortalTokenVecinoNodo();
                const upd = await client.query(
                    `UPDATE public.nodos_vecinos
                     SET telefono_whatsapp = $2,
                         telefono_normalizado = $2,
                         telefono_verificado_at = NOW(),
                         pendiente_verificacion_otp = false,
                         codigo_vecino = COALESCE(NULLIF(TRIM(codigo_vecino), ''), $4),
                         portal_token = $3,
                         portal_token_emitido_at = NOW(),
                         ultimo_acceso_at = NOW(),
                         auth_provider = $5::varchar,
                         es_simulacion = false,
                         activo = true,
                         updated_at = NOW()
                     WHERE id = $1::int
                     RETURNING *`,
                    [vecSes.id, telNorm, tok, formatearCodigoVecinoNodo(nodo.id, vecSes.id), authProvider]
                );
                return formatearRespuestaVecinoTx(upd.rows[0], { esNuevo: false });
            }

            // El WhatsApp ya tenía cuenta propia verificable: unificamos email verificado sin duplicar filas
            let emailParaUnificar = '';
            let emailVerifParaUnificar = null;
            if (vecSes.email_verificado_at && vecSes.email_contacto && !vecTel.email_verificado_at) {
                emailParaUnificar = String(vecSes.email_contacto).trim().toLowerCase();
                emailVerifParaUnificar = vecSes.email_verificado_at;
                await client.query(
                    `UPDATE public.nodos_vecinos
                     SET email_contacto = NULL,
                         email_verificado_at = NULL,
                         updated_at = NOW()
                     WHERE id = $1::int`,
                    [vecSes.id]
                );
            }
            const tokTel = (vecTel.portal_token && String(vecTel.portal_token).trim().length >= 16 && esSesionPortalTokenVigente(vecTel))
                ? String(vecTel.portal_token).trim()
                : generarPortalTokenVecinoNodo();
            const updTel = await client.query(
                `UPDATE public.nodos_vecinos
                 SET email_contacto = CASE WHEN $5::varchar <> '' THEN $5::varchar ELSE email_contacto END,
                     email_verificado_at = COALESCE(email_verificado_at, $6::timestamptz),
                     codigo_vecino = COALESCE(NULLIF(TRIM(codigo_vecino), ''), $3),
                     portal_token = $2,
                     portal_token_emitido_at = NOW(),
                     ultimo_acceso_at = NOW(),
                     telefono_verificado_at = NOW(),
                     pendiente_verificacion_otp = false,
                     auth_provider = $4::varchar,
                     es_simulacion = false,
                     activo = true,
                     updated_at = NOW()
                 WHERE id = $1::int
                 RETURNING *`,
                [vecTel.id, tokTel, formatearCodigoVecinoNodo(nodo.id, vecTel.id), authProvider, emailParaUnificar, emailVerifParaUnificar]
            );
            return formatearRespuestaVecinoTx(updTel.rows[0], { esNuevo: false, cuentaUnificada: true });
        }
    }

    // Rama B: autenticación exclusiva por Email (NUNCA busca ni apropia cuentas por teléfono)
    if (!telefonoVerificado && emailVerificado) {
        if (!emailClean) {
            throw crearErrorOtp(400, 'EMAIL_INVALIDO', 'Ingresá un correo electrónico válido.');
        }
        const exEmailRes = await client.query(
            `SELECT * FROM public.nodos_vecinos
             WHERE nodo_id = $1::int
               AND LOWER(TRIM(COALESCE(email_contacto, ''))) = $2
               AND (email_verificado_at IS NOT NULL OR auth_provider = 'EMAIL_OTP')
             ORDER BY (email_verificado_at IS NOT NULL) DESC, id ASC
             LIMIT 1 FOR UPDATE`,
            [nodo.id, emailClean]
        );
        const prev = exEmailRes.rows[0] || null;

        if (prev) {
            if (telNorm && telNorm !== String(prev.telefono_normalizado || '').trim()) {
                const colRes = await client.query(
                    `SELECT id FROM public.nodos_vecinos
                     WHERE nodo_id = $1::int AND telefono_normalizado = $2 AND id <> $3::int
                     LIMIT 1 FOR UPDATE`,
                    [nodo.id, telNorm, prev.id]
                );
                if (colRes.rows.length > 0) {
                    throw crearErrorOtp(
                        409,
                        'TELEFONO_YA_REGISTRADO_REQUIERE_WHATSAPP',
                        'Ese número de WhatsApp ya está registrado en esta tienda. Validá tu WhatsApp para ingresar a tu cuenta o vincular tu email.'
                    );
                }
            }
            const tok = (prev.portal_token && String(prev.portal_token).trim().length >= 16 && esSesionPortalTokenVigente(prev))
                ? String(prev.portal_token).trim()
                : generarPortalTokenVecinoNodo();
            const upd = await client.query(
                `UPDATE public.nodos_vecinos
                 SET nombre_completo = CASE WHEN $2::varchar <> '' THEN $2::varchar ELSE nombre_completo END,
                     email_contacto = $5::varchar,
                     email_verificado_at = COALESCE(email_verificado_at, NOW()),
                     codigo_vecino = COALESCE(NULLIF(TRIM(codigo_vecino), ''), $4),
                     portal_token = $3,
                     portal_token_emitido_at = NOW(),
                     ultimo_acceso_at = NOW(),
                     auth_provider = $6::varchar,
                     es_simulacion = false,
                     activo = true,
                     updated_at = NOW()
                 WHERE id = $1::int
                 RETURNING *`,
                [prev.id, valNomOpt.ok ? valNomOpt.nombreLimpio : '', tok, formatearCodigoVecinoNodo(nodo.id, prev.id), emailClean, authProvider]
            );
            return formatearRespuestaVecinoTx(upd.rows[0], { esNuevo: false });
        }

        if (telNorm) {
            const colTelRes = await client.query(
                `SELECT id FROM public.nodos_vecinos
                 WHERE nodo_id = $1::int AND telefono_normalizado = $2
                 LIMIT 1 FOR UPDATE`,
                [nodo.id, telNorm]
            );
            if (colTelRes.rows.length > 0) {
                throw crearErrorOtp(
                    409,
                    'TELEFONO_YA_REGISTRADO_REQUIERE_WHATSAPP',
                    'Ese número de WhatsApp ya está registrado en esta tienda. Validá tu WhatsApp para ingresar a tu cuenta o vincular tu email.'
                );
            }
        }

        if ((!valNomOpt.ok && !permitirAltaSinNombreSiNoHayNombre) || !telNorm) {
            return {
                requiere_nombre: true,
                es_nuevo: true,
                requiere_telefono: !telNorm,
                registro_token: emitirRegistroTokenOtp({
                    nodoId: nodo.id,
                    telefonoNormalizado: telNorm || '',
                    email: emailClean,
                    authProvider
                }),
                telefono_normalizado: telNorm || '',
                telefono_display: telDisplay || '',
                email: emailClean
            };
        }

        const nombreFinal = valNomOpt.ok ? valNomOpt.nombreLimpio : 'Cliente Verificado';
        const tokNuevo = generarPortalTokenVecinoNodo();
        const ins = await client.query(
            `INSERT INTO public.nodos_vecinos (
                nodo_id, nombre_completo, telefono_whatsapp, telefono_normalizado,
                email_contacto, email_verificado_at, portal_token, portal_token_emitido_at, ultimo_acceso_at,
                telefono_verificado_at, auth_provider, pendiente_verificacion_otp,
                activo, es_simulacion
             ) VALUES ($1::int, $2, $3, $3, $4, NOW(), $5, NOW(), NOW(), NULL, $6::varchar, true, true, false)
             RETURNING *`,
            [nodo.id, nombreFinal, telNorm, emailClean, tokNuevo, authProvider]
        );
        const insId = Number(ins.rows[0].id);
        const updCod = await client.query(
            'UPDATE public.nodos_vecinos SET codigo_vecino = $2 WHERE id = $1::int RETURNING *',
            [insId, formatearCodigoVecinoNodo(nodo.id, insId)]
        );
        return formatearRespuestaVecinoTx(updCod.rows[0], { esNuevo: true });
    }

    // Rama C: autenticación por WhatsApp verificado (WABA / OTP)
    const exRes = await client.query(
        `SELECT * FROM public.nodos_vecinos
         WHERE nodo_id = $1::int AND telefono_normalizado = $2
         LIMIT 1 FOR UPDATE`,
        [nodo.id, telNorm]
    );

    if (exRes.rows.length > 0) {
        const prev = exRes.rows[0];
        const tok = (prev.portal_token && String(prev.portal_token).trim().length >= 16 && esSesionPortalTokenVigente(prev))
            ? String(prev.portal_token).trim()
            : generarPortalTokenVecinoNodo();
        const upd = await client.query(
            `UPDATE public.nodos_vecinos
             SET nombre_completo = CASE WHEN $2::varchar <> '' THEN $2::varchar ELSE nombre_completo END,
                 email_contacto = CASE
                     WHEN $5::varchar <> '' AND email_verificado_at IS NULL THEN $5::varchar
                     ELSE email_contacto
                 END,
                 codigo_vecino = COALESCE(NULLIF(TRIM(codigo_vecino), ''), $4),
                 portal_token = $3,
                 portal_token_emitido_at = NOW(),
                 ultimo_acceso_at = NOW(),
                 telefono_verificado_at = NOW(),
                 auth_provider = $6::varchar,
                 pendiente_verificacion_otp = false,
                 es_simulacion = false,
                 activo = true,
                 updated_at = NOW()
             WHERE id = $1::int
             RETURNING *`,
            [prev.id, valNomOpt.ok ? valNomOpt.nombreLimpio : '', tok, formatearCodigoVecinoNodo(nodo.id, prev.id), emailClean, authProvider]
        );
        return formatearRespuestaVecinoTx(upd.rows[0], { esNuevo: false });
    }

    if (!valNomOpt.ok && !permitirAltaSinNombreSiNoHayNombre) {
        return {
            requiere_nombre: true,
            es_nuevo: true,
            registro_token: emitirRegistroTokenOtp({
                nodoId: nodo.id,
                telefonoNormalizado: telNorm,
                email: emailClean,
                authProvider
            }),
            telefono_normalizado: telNorm,
            telefono_display: telDisplay,
            email: emailClean || undefined
        };
    }

    const nombreFinal = valNomOpt.ok ? valNomOpt.nombreLimpio : 'Cliente Verificado';
    const tokNuevo = generarPortalTokenVecinoNodo();
    const ins = await client.query(
        `INSERT INTO public.nodos_vecinos (
            nodo_id, nombre_completo, telefono_whatsapp, telefono_normalizado,
            email_contacto, portal_token, portal_token_emitido_at, ultimo_acceso_at,
            telefono_verificado_at, auth_provider, pendiente_verificacion_otp,
            activo, es_simulacion
         ) VALUES ($1::int, $2, $3, $3, NULLIF($4::varchar, ''), $5, NOW(), NOW(), NOW(), $6::varchar, false, true, false)
         RETURNING *`,
        [nodo.id, nombreFinal, telNorm, emailClean, tokNuevo, authProvider]
    );
    const insId = Number(ins.rows[0].id);
    const updCod = await client.query(
        'UPDATE public.nodos_vecinos SET codigo_vecino = $2 WHERE id = $1::int RETURNING *',
        [insId, formatearCodigoVecinoNodo(nodo.id, insId)]
    );
    return formatearRespuestaVecinoTx(updCod.rows[0], { esNuevo: true });
}

// ============================================================================
// CANAL LEGACY (:3004) CON CORTE AUTOMÁTICO DE SEGURIDAD
// ============================================================================

async function solicitarCodigoOtpTienda(slug, payload = {}, ctx = {}) {
    await asegurarEsquemaOtp();

    const cap = obtenerCapacidadesAuthTienda();
    if (!cap.wa_local_legacy_permitido) {
        throw crearErrorOtp(
            403,
            'CANAL_WA_LOCAL_DESHABILITADO',
            'El envío de códigos por la línea interna está deshabilitado. Utilizá los canales marca blanca de la tienda.'
        );
    }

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
        throw crearErrorOtp(429, 'OTP_RATE_LIMIT_TELEFONO_HORA', 'Alcanzaste el límite temporal de códigos por hora para este número. Intentá más tarde.');
    }
    if (Number(qTel.cnt_24h || 0) >= OTP_CUOTA_TEL_DIA) {
        throw crearErrorOtp(429, 'OTP_RATE_LIMIT_TELEFONO_DIA', 'Alcanzaste el máximo diario de códigos para este número. Si cambiaste de celular, podés solicitar ayuda abajo.');
    }

    const qIp = cuotaIpRes.rows[0] || {};
    if (Number(qIp.cnt_ip_15m || 0) >= OTP_CUOTA_IP_15MIN || Number(qIp.cnt_vis_15m || 0) >= OTP_CUOTA_IP_15MIN) {
        throw crearErrorOtp(429, 'OTP_RATE_LIMIT_IP_15M', 'Demasiadas solicitudes de código desde este dispositivo. Esperá unos minutos.');
    }
    if (Number(qIp.cnt_ip_24h || 0) >= OTP_CUOTA_IP_DIA || Number(qIp.cnt_vis_24h || 0) >= OTP_CUOTA_IP_DIA) {
        throw crearErrorOtp(429, 'OTP_RATE_LIMIT_IP_DIA', 'Se superó el límite diario de verificaciones desde este dispositivo.');
    }

    if (esModoPrueba && Number(cuotaSandboxRes.rows[0]?.cnt_sim_24h || 0) >= OTP_CUOTA_MODO_PRUEBA_DIA) {
        throw crearErrorOtp(429, 'OTP_LIMITE_DIARIO_MODO_PRUEBA', 'Se alcanzó el tope diario de códigos de acceso en Modo Prueba para esta tienda.');
    }

    const existeCuenta = vecExistRes.rows.length > 0;
    const dispWa = await consultarDisponibilidadWhatsappOtp(ctx.opcionesTest || {});
    if (!dispWa.disponible) {
        if (existeCuenta) {
            throw crearErrorOtp(503, 'WA_OFFLINE_CUENTA_EXISTENTE', 'El servicio de verificación por WhatsApp está momentáneamente demorado. Intentá nuevamente en unos minutos.');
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
        throw crearErrorOtp(503, 'WA_TEMPORALMENTE_NO_DISPONIBLE', 'El servicio de verificación por WhatsApp está reconectando. Reintentá en unos segundos.');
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
        throw crearErrorOtp(despacho.status || 503, despacho.code || 'ERROR_DESPACHO_OTP_WA', despacho.error || 'No pudimos enviar el código de verificación por WhatsApp.');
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
    const registroTokenReq = String(payload.registro_token || '').trim();

    // Camino B: completar alta de vecino nuevo que ya verificó su OTP (WA, WABA o Email)
    if (registroTokenReq) {
        const regData = validarRegistroTokenOtp(registroTokenReq, { nodoId: nodo.id });
        if (!regData || (!regData.tel && !regData.email)) {
            throw crearErrorOtp(401, 'REGISTRO_TOKEN_INVALIDO', 'Tu validación venció. Solicitá una nueva verificación.');
        }
        const valNom = validarNombreApellidoVecino(payload.nombre_completo || payload.vecino_nombre || '');
        if (!valNom.ok) {
            throw crearErrorOtp(400, 'NOMBRE_INVALIDO', valNom.error);
        }
        const telCandidate = regData.tel || payload.telefono || payload.vecino_telefono || '';
        const valWaReg = validarWhatsappArgentino10(telCandidate);
        if (!valWaReg.ok) {
            throw crearErrorOtp(400, 'TELEFONO_INVALIDO', valWaReg.error);
        }
        const esEmailReg = String(regData.auth_provider || '').toUpperCase() === 'EMAIL_OTP';

        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const authRes = await autenticarOActualizarVecinoPorTelefonoTx(client, {
                nodo,
                telNorm: valWaReg.local10,
                telDisplay: valWaReg.display,
                nombreOpcional: valNom.nombreLimpio,
                emailOpcional: esEmailReg ? regData.email : (regData.email || payload.email || ''),
                authProvider: regData.auth_provider || 'WHATSAPP_OTP',
                telefonoVerificado: !esEmailReg,
                emailVerificado: esEmailReg
            });
            await client.query('COMMIT');
            return {
                ok: true,
                ...authRes
            };
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    // Camino A: verificar código OTP de 6 dígitos (canal WhatsApp legacy)
    const valWa = validarWhatsappArgentino10(payload.telefono || payload.vecino_telefono || '');
    if (!valWa.ok) {
        throw crearErrorOtp(400, 'TELEFONO_INVALIDO', valWa.error);
    }
    const telNorm = valWa.local10;
    const codigoIngresado = String(payload.codigo || payload.otp || '').replace(/\D+/g, '').trim();
    if (!/^\d{6}$/.test(codigoIngresado)) {
        throw crearErrorOtp(400, 'OTP_FORMATO_INVALIDO', 'Ingresá el código numérico de 6 dígitos que recibiste.');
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

        await client.query(
            `UPDATE public.nodos_auth_otp
             SET usado_at = NOW()
             WHERE nodo_id = $1::int AND telefono_normalizado = $2 AND usado_at IS NULL`,
            [nodo.id, telNorm]
        );

        const authRes = await autenticarOActualizarVecinoPorTelefonoTx(client, {
            nodo,
            telNorm,
            telDisplay: valWa.display,
            nombreOpcional: payload.nombre_completo || payload.vecino_nombre || '',
            authProvider: 'WHATSAPP_OTP'
        });

        await client.query('COMMIT');
        return {
            ok: true,
            ...authRes
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

// ============================================================================
// CANAL 1: META WHATSAPP CLOUD API (WABA CLICK-TO-VERIFY + RESPALDO PC)
// ============================================================================

function generarCodigoCortoClickToVerify(slug = '') {
    const pref = String(slug || 'TIENDA')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Za-z0-9]/g, '')
        .toUpperCase()
        .slice(0, 3) || 'TND';
    const alfabeto = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = crypto.randomBytes(5);
    let suf = '';
    for (let i = 0; i < 5; i++) {
        suf += alfabeto[bytes[i] % alfabeto.length];
    }
    return `${pref}-${suf}`;
}

function verificarWebhookMetaGet(query = {}) {
    const waba = obtenerConfigWabaAuth();
    const mode = String(query['hub.mode'] || '').trim();
    const token = String(query['hub.verify_token'] || '').trim();
    const challenge = String(query['hub.challenge'] || '').trim();
    if (!waba.verifyToken) {
        throw crearErrorOtp(403, 'META_VERIFY_TOKEN_NO_CONFIGURADO', 'Verify token de webhook Meta no configurado.');
    }
    if (mode === 'subscribe' && compararHexSeguro(token, waba.verifyToken)) {
        return challenge || 'OK';
    }
    throw crearErrorOtp(403, 'META_WEBHOOK_VERIFY_FAILED', 'Token de verificación inválido.');
}

function verificarFirmaMetaWebhook(rawBodyBuf, signatureHeader = '', opts = {}) {
    const res = verificarFirmaXHubSignature256(rawBodyBuf, signatureHeader, '', opts);
    if (!res.ok) {
        const err = crearErrorOtp(401, res.code, res.message);
        err.diagnostico_hmac = res.diagnostico || null;
        throw err;
    }
    return true;
}

async function despacharRespuestaServicioWaba({ toWa, mensajeTexto, nombreMarca }) {
    const waba = obtenerConfigWabaAuth();
    if (!waba.activo) return { ok: false, skipped: true };

    if (esModoLaboratorioOtp()) {
        _ultimoDespachoLabAuth.waba_reply = {
            to: toWa,
            body: mensajeTexto,
            nombre_marca: sanitizarNombreMarcaBlanca(nombreMarca),
            at: new Date().toISOString()
        };
        return { ok: true, simulated_lab: true };
    }

    try {
        const url = construirUrlGraphMeta(`${encodeURIComponent(waba.phoneNumberId)}/messages`, waba.graphApiVersion);
        const resp = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${waba.accessToken}`
            },
            body: JSON.stringify({
                messaging_product: 'whatsapp',
                to: toWa,
                type: 'text',
                text: { body: mensajeTexto }
            }),
            signal: AbortSignal.timeout(10000)
        });
        const json = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            return { ok: false, status: resp.status, error: json?.error?.message || 'Error WABA Graph API' };
        }
        return { ok: true, message_id: json?.messages?.[0]?.id || null };
    } catch (err) {
        return { ok: false, error: err.message };
    }
}

async function despacharPlantillaAuthWaba({ toWa, codigo, _testForceMetaError = false } = {}) {
    const waba = obtenerConfigWabaAuth();
    if (!waba.activo || !waba.allowOutbound || !waba.templateName) {
        return { ok: false, code: 'WABA_OUTBOUND_NO_HABILITADO', error: 'Plantilla saliente WABA no habilitada.' };
    }
    if (_testForceMetaError) {
        return { ok: false, status: 503, error_code: 131031, error: 'Error simulado Meta API (fallback).' };
    }
    if (esModoLaboratorioOtp()) {
        _ultimoDespachoLabAuth.waba_outbound = { to: toWa, template: waba.templateName, codigo, at: new Date().toISOString() };
        return { ok: true, simulated_lab: true, message_id: `lab_wamid_${Date.now()}` };
    }
    try {
        const url = `https://graph.facebook.com/${waba.graphApiVersion}/${encodeURIComponent(waba.phoneNumberId)}/messages`;
        const resp = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${waba.accessToken}`
            },
            body: JSON.stringify({
                messaging_product: 'whatsapp',
                to: toWa,
                type: 'template',
                template: {
                    name: waba.templateName,
                    language: { code: 'es_AR' },
                    components: [
                        { type: 'body', parameters: [{ type: 'text', text: String(codigo) }] },
                        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: String(codigo) }] }
                    ]
                }
            }),
            signal: AbortSignal.timeout(10000)
        });
        const json = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            return {
                ok: false,
                status: resp.status,
                error_code: json?.error?.code || null,
                error: json?.error?.message || 'Error enviando plantilla Auth WABA'
            };
        }
        return { ok: true, message_id: json?.messages?.[0]?.id || null };
    } catch (err) {
        return { ok: false, status: 503, error: err.message };
    }
}

async function solicitarCodigoOtpWabaOutbound(slug, payload = {}, ctx = {}) {
    await asegurarEsquemaOtp();
    const waba = obtenerConfigWabaAuth();
    if (!waba.activo || !waba.allowOutbound || !waba.templateName) {
        throw crearErrorOtp(
            503,
            'WABA_OUTBOUND_NO_HABILITADO',
            'El envío directo por WhatsApp está en mantenimiento. Podés validar con QR o con tu Email.',
            { fallback_canal: waba.activo ? 'WABA_CLICK_TO_VERIFY' : 'EMAIL_OTP' }
        );
    }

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
    const esLab = esModoLaboratorioOtp();
    const esSimulacionEfectiva = Boolean(esModoPrueba || esLab);

    const [cuotaTelRes, cuotaIpRes, cuotaSandboxRes, cuotaGlobalRes] = await Promise.all([
        db.query(
            `SELECT
                EXTRACT(EPOCH FROM (NOW() - MAX(created_at))) AS seg_desde_ultimo,
                COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '1 hour')::int AS cnt_1h,
                COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int AS cnt_24h
             FROM public.nodos_auth_challenges
             WHERE nodo_id = $1::int
               AND tipo = 'WABA_OUTBOUND_OTP'
               AND telefono_normalizado = $2
               AND estado <> 'FALLIDO'`,
            [nodo.id, telNorm]
        ),
        db.query(
            `SELECT
                COUNT(*) FILTER (WHERE ip_origen = $1 AND created_at >= NOW() - INTERVAL '15 minutes')::int AS cnt_ip_15m,
                COUNT(*) FILTER (WHERE ip_origen = $1 AND created_at >= NOW() - INTERVAL '24 hours')::int AS cnt_ip_24h,
                COUNT(*) FILTER (WHERE $2::varchar IS NOT NULL AND visitor_id = $2::varchar AND created_at >= NOW() - INTERVAL '15 minutes')::int AS cnt_vis_15m,
                COUNT(*) FILTER (WHERE $2::varchar IS NOT NULL AND visitor_id = $2::varchar AND created_at >= NOW() - INTERVAL '24 hours')::int AS cnt_vis_24h
             FROM public.nodos_auth_challenges
             WHERE tipo = 'WABA_OUTBOUND_OTP'
               AND estado <> 'FALLIDO'
               AND created_at >= NOW() - INTERVAL '24 hours'`,
            [ipOrigen, visitorId]
        ),
        esSimulacionEfectiva
            ? db.query(
                `SELECT COUNT(*)::int AS cnt_sim_24h
                 FROM public.nodos_auth_challenges
                 WHERE nodo_id = $1::int
                   AND tipo = 'WABA_OUTBOUND_OTP'
                   AND es_simulacion = true
                   AND estado <> 'FALLIDO'
                   AND created_at >= NOW() - INTERVAL '24 hours'`,
                [nodo.id]
            )
            : Promise.resolve({ rows: [{ cnt_sim_24h: 0 }] }),
        !esSimulacionEfectiva || ctx._testOverrideMaxGlobal != null
            ? db.query(
                `SELECT COUNT(*)::int AS cnt_real_24h
                 FROM public.nodos_auth_challenges
                 WHERE tipo = 'WABA_OUTBOUND_OTP'
                   ${!esSimulacionEfectiva ? 'AND es_simulacion = false' : ''}
                   AND estado <> 'FALLIDO'
                   AND created_at >= NOW() - INTERVAL '24 hours'`
            )
            : Promise.resolve({ rows: [{ cnt_real_24h: 0 }] })
    ]);

    const qTel = cuotaTelRes.rows[0] || {};
    const segDesdeUltimo = qTel.seg_desde_ultimo != null ? Number(qTel.seg_desde_ultimo) : null;
    if (segDesdeUltimo !== null && segDesdeUltimo < OTP_COOLDOWN_SEGUNDOS) {
        const retryAfter = Math.max(1, Math.ceil(OTP_COOLDOWN_SEGUNDOS - segDesdeUltimo));
        throw crearErrorOtp(
            429,
            'OTP_COOLDOWN',
            `Esperá ${retryAfter} segundos antes de pedir un nuevo código por WhatsApp.`,
            { retry_after_sec: retryAfter }
        );
    }
    if (Number(qTel.cnt_1h || 0) >= WABA_OUTBOUND_CUOTA_TEL_HORA || Number(qTel.cnt_24h || 0) >= WABA_OUTBOUND_CUOTA_TEL_DIA) {
        throw crearErrorOtp(429, 'OTP_RATE_LIMIT_TELEFONO', 'Alcanzaste el máximo temporal de códigos por WhatsApp para este número. Intentá más tarde o validá con tu Email.');
    }

    const qIp = cuotaIpRes.rows[0] || {};
    if (
        Number(qIp.cnt_ip_15m || 0) >= WABA_OUTBOUND_CUOTA_IP_15M ||
        Number(qIp.cnt_vis_15m || 0) >= WABA_OUTBOUND_CUOTA_IP_15M ||
        Number(qIp.cnt_ip_24h || 0) >= WABA_OUTBOUND_CUOTA_IP_DIA ||
        Number(qIp.cnt_vis_24h || 0) >= WABA_OUTBOUND_CUOTA_IP_DIA
    ) {
        throw crearErrorOtp(429, 'OTP_RATE_LIMIT_IP', 'Demasiadas solicitudes de verificación desde este dispositivo. Esperá unos minutos o usá tu Email.');
    }

    if (esSimulacionEfectiva && Number(cuotaSandboxRes.rows[0]?.cnt_sim_24h || 0) >= OTP_CUOTA_MODO_PRUEBA_DIA) {
        throw crearErrorOtp(429, 'OTP_LIMITE_DIARIO_MODO_PRUEBA', 'Se alcanzó el tope diario de códigos simulados para esta tienda.');
    }

    const evaluarTopeGlobal = !esSimulacionEfectiva || ctx._testOverrideMaxGlobal != null;
    const limiteGlobal = Number(ctx._testOverrideMaxGlobal || waba.outboundMaxDiaGlobal || 150);
    if (evaluarTopeGlobal && Number(cuotaGlobalRes.rows[0]?.cnt_real_24h || 0) >= limiteGlobal) {
        throw crearErrorOtp(
            503,
            'WABA_OUTBOUND_TOPE_DIARIO',
            'El envío automático está saturado momentáneamente. Validá al instante con tu WhatsApp o por Email.',
            { fallback_canal: 'WABA_CLICK_TO_VERIFY' }
        );
    }

    let vecinoSesionId = null;
    if (payload.portal_token) {
        const sesRow = await resolverVecinoPorPortalTokenActivo(db, nodo.id, payload.portal_token);
        if (sesRow) vecinoSesionId = Number(sesRow.id);
    }

    const codigo = generarCodigoOtp6();
    const hash = hashearCodigoOtp(nodo.id, telNorm, codigo);
    const tokenPublico = 'wout_' + crypto.randomBytes(16).toString('hex');
    const costoInicialUsd = esSimulacionEfectiva ? 0 : WABA_OUTBOUND_COSTO_USD;

    const insRes = await db.query(
        `INSERT INTO public.nodos_auth_challenges (
            nodo_id, tipo, estado, token_publico, secreto_hash,
            telefono_normalizado, vecino_id, ip_origen, visitor_id,
            es_simulacion, costo_estimado_usd, expira_at
         ) VALUES ($1::int, 'WABA_OUTBOUND_OTP', 'PENDIENTE', $2, $3, $4, $5::int, $6, $7, $8::boolean, $9::numeric, NOW() + ($10 || ' seconds')::interval)
         RETURNING id, expira_at`,
        [nodo.id, tokenPublico, hash, telNorm, vecinoSesionId, ipOrigen, visitorId, esSimulacionEfectiva, costoInicialUsd, String(OTP_TTL_SEGUNDOS)]
    );
    const chDbId = Number(insRes.rows[0].id);

    if (esSimulacionEfectiva && !ctx._testForceMetaError) {
        _ultimoDespachoLabAuth.waba_outbound = {
            to: valWa.wa549,
            template: waba.templateName,
            codigo,
            es_modo_prueba: esModoPrueba,
            at: new Date().toISOString()
        };
        return {
            ok: true,
            challenge_id: tokenPublico,
            ttl_segundos: OTP_TTL_SEGUNDOS,
            cooldown_segundos: OTP_COOLDOWN_SEGUNDOS,
            expira_at: insRes.rows[0].expira_at,
            telefono_normalizado: telNorm,
            telefono_display: valWa.display,
            canal: 'WABA_OUTBOUND_OTP',
            simulated_modo_prueba: esModoPrueba,
            ...(esModoPrueba ? { debug_otp_modo_prueba: codigo } : {}),
            ...(esLab ? { simulated_lab: true, debug_otp_laboratorio: codigo } : {})
        };
    }

    const despacho = await despacharPlantillaAuthWaba({
        toWa: valWa.wa549,
        codigo,
        _testForceMetaError: Boolean(ctx._testForceMetaError)
    });
    if (!despacho.ok) {
        await db.query(
            `UPDATE public.nodos_auth_challenges
             SET estado = 'FALLIDO',
                 costo_estimado_usd = 0
             WHERE id = $1::int`,
            [chDbId]
        ).catch(() => {});
        throw crearErrorOtp(
            503,
            'WABA_OUTBOUND_NO_DISPONIBLE',
            'No pudimos enviar el código directo en este momento. Podés validar al instante con el QR/WhatsApp o con tu Email.',
            {
                fallback_canal: 'WABA_CLICK_TO_VERIFY',
                meta_error: despacho.error || null
            }
        );
    }

    if (despacho.message_id) {
        await db.query(
            `UPDATE public.nodos_auth_challenges SET meta_message_id = $2 WHERE id = $1::int`,
            [chDbId, String(despacho.message_id).slice(0, 128)]
        ).catch(() => {});
    }

    return {
        ok: true,
        challenge_id: tokenPublico,
        ttl_segundos: OTP_TTL_SEGUNDOS,
        cooldown_segundos: OTP_COOLDOWN_SEGUNDOS,
        expira_at: insRes.rows[0].expira_at,
        telefono_normalizado: telNorm,
        telefono_display: valWa.display,
        canal: 'WABA_OUTBOUND_OTP',
        meta_message_id: despacho.message_id || null
    };
}

async function verificarCodigoOtpWabaOutbound(slug, payload = {}) {
    await asegurarEsquemaOtp();
    const nodo = await resolverNodoActivoPorSlug(db, slug);

    const valWa = validarWhatsappArgentino10(payload.telefono || payload.vecino_telefono || '');
    if (!valWa.ok) {
        throw crearErrorOtp(400, 'TELEFONO_INVALIDO', valWa.error);
    }
    const telNorm = valWa.local10;
    const codigo = String(payload.codigo || payload.otp || '').replace(/\D+/g, '').trim();
    if (!/^\d{6}$/.test(codigo)) {
        throw crearErrorOtp(400, 'OTP_FORMATO_INVALIDO', 'Ingresá el código numérico de 6 dígitos que recibiste en WhatsApp.');
    }

    let vecinoSesionId = null;
    if (payload.portal_token) {
        const sesRow = await resolverVecinoPorPortalTokenActivo(db, nodo.id, payload.portal_token);
        if (sesRow) vecinoSesionId = Number(sesRow.id);
    }

    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const chRes = await client.query(
            `SELECT * FROM public.nodos_auth_challenges
             WHERE nodo_id = $1::int
               AND tipo = 'WABA_OUTBOUND_OTP'
               AND telefono_normalizado = $2
               AND estado = 'PENDIENTE'
             ORDER BY id DESC
             LIMIT 1
             FOR UPDATE`,
            [nodo.id, telNorm]
        );
        if (chRes.rows.length === 0) {
            throw crearErrorOtp(400, 'OTP_EXPIRADO_O_INEXISTENTE', 'No hay un código activo para ese WhatsApp. Solicitá uno nuevo.');
        }

        const chRow = chRes.rows[0];
        if (new Date(chRow.expira_at).getTime() <= Date.now()) {
            await client.query(`UPDATE public.nodos_auth_challenges SET estado = 'EXPIRADO' WHERE id = $1::int`, [chRow.id]);
            await client.query('COMMIT');
            throw crearErrorOtp(400, 'OTP_EXPIRADO_O_INEXISTENTE', 'Tu código venció (dura 5 minutos). Solicitá uno nuevo.');
        }
        if (Number(chRow.intentos || 0) >= OTP_MAX_INTENTOS) {
            throw crearErrorOtp(429, 'OTP_MAX_INTENTOS', 'Superaste el máximo de 5 intentos. Solicitá un nuevo código.');
        }

        const hashIngresado = hashearCodigoOtp(nodo.id, telNorm, codigo);
        if (!compararHexSeguro(chRow.secreto_hash, hashIngresado)) {
            const ni = Number(chRow.intentos || 0) + 1;
            await client.query(
                `UPDATE public.nodos_auth_challenges
                 SET intentos = $2::smallint,
                     estado = CASE WHEN $3::boolean THEN 'EXPIRADO' ELSE estado END
                 WHERE id = $1::int`,
                [chRow.id, ni, ni >= OTP_MAX_INTENTOS]
            );
            await client.query('COMMIT');
            const rest = Math.max(0, OTP_MAX_INTENTOS - ni);
            if (rest === 0) {
                throw crearErrorOtp(429, 'OTP_MAX_INTENTOS', 'Código incorrecto. Agotaste los 5 intentos; solicitá un código nuevo.');
            }
            throw crearErrorOtp(401, 'OTP_INCORRECTO', `El código ingresado no coincide. Te quedan ${rest} intento${rest === 1 ? '' : 's'}.`);
        }

        await client.query(
            `UPDATE public.nodos_auth_challenges
             SET estado = 'CONSUMIDO', verificado_at = NOW(), consumido_at = NOW()
             WHERE nodo_id = $1::int AND tipo = 'WABA_OUTBOUND_OTP' AND telefono_normalizado = $2 AND estado = 'PENDIENTE'`,
            [nodo.id, telNorm]
        );

        const sesionIdFinal = vecinoSesionId || (chRow.vecino_id ? Number(chRow.vecino_id) : null);
        const authRes = await autenticarOActualizarVecinoPorTelefonoTx(client, {
            nodo,
            telNorm,
            telDisplay: valWa.display,
            nombreOpcional: payload.nombre_completo || payload.vecino_nombre || '',
            authProvider: 'WABA_OUTBOUND_OTP',
            telefonoVerificado: true,
            emailVerificado: false,
            vecinoSesionId: sesionIdFinal
        });
        await client.query('COMMIT');
        return { ok: true, ...authRes };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

async function iniciarClickToVerifyWabaTienda(slug, payload = {}, ctx = {}) {
    await asegurarEsquemaOtp();
    const waba = obtenerConfigWabaAuth();
    if (!waba.activo) {
        throw crearErrorOtp(503, 'WABA_NO_CONFIGURADO', 'La verificación directa por WhatsApp oficial aún no está activa en este entorno.');
    }

    const nodo = await resolverNodoActivoPorSlug(db, slug);
    const challengeReq = String(payload.auth_challenge || payload.challenge || '').trim();
    if (!validarChallengeAuthTienda(challengeReq, { nodoId: nodo.id })) {
        throw crearErrorOtp(403, 'CHALLENGE_INVALIDO', 'Recargá la tienda para obtener una sesión de verificación válida.');
    }

    const ipOrigen = String(ctx.ip_origen || 'unknown').trim().slice(0, 80) || 'unknown';
    const visitorId = String(payload.visitor_id || ctx.visitor_id || '').trim().slice(0, 120) || null;
    const rlRes = await db.query(
        `SELECT COUNT(*) FILTER (WHERE ip_origen = $1 AND created_at >= NOW() - INTERVAL '15 minutes')::int AS cnt_ip,
                COUNT(*) FILTER (WHERE $2::varchar IS NOT NULL AND visitor_id = $2::varchar AND created_at >= NOW() - INTERVAL '15 minutes')::int AS cnt_vis
         FROM public.nodos_auth_challenges
         WHERE tipo = 'WABA_CLICK_TO_VERIFY'
           AND created_at >= NOW() - INTERVAL '15 minutes'`,
        [ipOrigen, visitorId]
    );
    const rl = rlRes.rows[0] || {};
    if (Number(rl.cnt_ip || 0) >= 12 || Number(rl.cnt_vis || 0) >= 12) {
        throw crearErrorOtp(429, 'WABA_RATE_LIMIT', 'Demasiados intentos de verificación en pocos minutos. Esperá un momento.');
    }

    const tokenPublico = 'c2v_' + crypto.randomBytes(18).toString('hex');
    const codigoCorto = generarCodigoCortoClickToVerify(nodo.slug);
    const respaldoInicial = generarCodigoOtp6();
    const secretoHash = hashearCodigoOtp(nodo.id, tokenPublico, respaldoInicial);
    const esModoPrueba = Boolean(nodo.modo_prueba);
    let vecinoSesionId = null;
    if (payload.portal_token) {
        const sesRow = await resolverVecinoPorPortalTokenActivo(db, nodo.id, payload.portal_token);
        if (sesRow) vecinoSesionId = Number(sesRow.id);
    }
    const valNomSug = validarNombreApellidoVecino(payload.nombre_completo || payload.vecino_nombre || '');
    const nombreSugeridoInicio = valNomSug.ok ? valNomSug.nombreLimpio : null;

    const ins = await db.query(
        `INSERT INTO public.nodos_auth_challenges (
            nodo_id, tipo, estado, token_publico, codigo_corto, secreto_hash,
            vecino_id, nombre_sugerido, ip_origen, visitor_id, es_simulacion, expira_at
         ) VALUES ($1::int, 'WABA_CLICK_TO_VERIFY', 'PENDIENTE', $2, $3, $4, $5::int, $6, $7, $8, $9::boolean, NOW() + ($10 || ' seconds')::interval)
         RETURNING id, expira_at`,
        [nodo.id, tokenPublico, codigoCorto, secretoHash, vecinoSesionId, nombreSugeridoInicio, ipOrigen, visitorId, esModoPrueba, String(OTP_TTL_SEGUNDOS)]
    );

    const marcaLimpia = sanitizarNombreMarcaBlanca(nodo.nombre_marca);
    const textoPrearmado = `Hola ${marcaLimpia}! Quiero validar mi acceso (código: ${codigoCorto})`;
    const waUrl = `https://wa.me/${waba.wabaNumber}?text=${encodeURIComponent(textoPrearmado)}`;
    let qrDataUrl = null;
    try {
        qrDataUrl = await QRCode.toDataURL(waUrl, { margin: 2, width: 240, errorCorrectionLevel: 'M' });
    } catch (_) {}

    return {
        ok: true,
        challenge_id: tokenPublico,
        codigo_corto: codigoCorto,
        ttl_segundos: OTP_TTL_SEGUNDOS,
        expira_at: ins.rows[0].expira_at,
        wa_url: waUrl,
        qr_data_url: qrDataUrl,
        waba_number_display: `+${waba.wabaNumber}`,
        texto_mensaje: textoPrearmado
    };
}

async function procesarWebhookMetaWhatsappAuth(rawBodyBuf, signatureHeader = '', bodyObj = {}, reqMeta = {}) {
    await asegurarEsquemaOtp();
    try {
        verificarFirmaMetaWebhook(rawBodyBuf, signatureHeader, {
            bodyObj,
            sha1Header: reqMeta.sha1_header || ''
        });
    } catch (err) {
        const registroForense = registrarRechazoWebhookWaba({
            code: err.code || 'FIRMA_WEBHOOK_INVALIDA',
            content_type: reqMeta.content_type || null,
            content_encoding: reqMeta.content_encoding || null,
            transfer_encoding: reqMeta.transfer_encoding || null,
            content_length_hdr: reqMeta.content_length_hdr || null,
            raw_body_encoding: reqMeta.raw_body_encoding || null,
            user_agent: reqMeta.user_agent || null,
            has_cf_ray: Boolean(reqMeta.has_cf_ray),
            via: reqMeta.via || null,
            header_names: Array.isArray(reqMeta.header_names) ? reqMeta.header_names : [],
            ...(err.diagnostico_hmac || {}),
            payload_resumen: resumirEstructuraPayloadMetaSinPii(bodyObj)
        });
        err.diagnostico_hmac = registroForense;
        throw err;
    }

    const payload = (bodyObj && typeof bodyObj === 'object')
        ? bodyObj
        : JSON.parse(Buffer.isBuffer(rawBodyBuf) ? rawBodyBuf.toString('utf8') : String(rawBodyBuf || '{}'));

    const entries = Array.isArray(payload.entry) ? payload.entry : [];
    const mensajes = [];
    const estadosEntrantes = [];
    for (const ent of entries) {
        const changes = Array.isArray(ent?.changes) ? ent.changes : [];
        for (const ch of changes) {
            const val = ch?.value || {};
            const phoneNumIdMeta = val?.metadata?.phone_number_id ? String(val.metadata.phone_number_id) : null;
            const msgs = Array.isArray(val.messages) ? val.messages : [];
            for (const m of msgs) {
                mensajes.push(m);
            }
            const sts = Array.isArray(val.statuses) ? val.statuses : [];
            for (const st of sts) {
                estadosEntrantes.push({ st, phone_number_id: phoneNumIdMeta });
            }
        }
    }

    const estadosProcesados = [];
    for (const { st, phone_number_id } of estadosEntrantes) {
        const regEstado = {
            message_id: String(st?.id || '').trim() || null,
            status: String(st?.status || '').trim().toLowerCase() || 'unknown',
            recipient_id: String(st?.recipient_id || '').trim() || null,
            timestamp: st?.timestamp ? String(st.timestamp) : null,
            conversation_id: st?.conversation?.id ? String(st.conversation.id) : null,
            pricing_category: st?.pricing?.category ? String(st.pricing.category) : null,
            errors: Array.isArray(st?.errors) && st.errors.length > 0 ? st.errors : null,
            phone_number_id,
            received_at: new Date().toISOString()
        };
        estadosProcesados.push(regEstado);
        _wabaWebhookStatusesRecientes.unshift(regEstado);
        if (_wabaWebhookStatusesRecientes.length > 50) {
            _wabaWebhookStatusesRecientes.length = 50;
        }
        console.log(
            `📩 [NodosWabaWebhook] Status Meta (${regEstado.status}): msg=${regEstado.message_id || 'N/A'} to=${regEstado.recipient_id || 'N/A'}`
        );
    }

    const procesados = [];
    for (const msg of mensajes) {
        const fromRaw = String(msg?.from || '').trim();
        const texto = String(msg?.text?.body || msg?.button?.text || '').trim();
        const valWa = validarWhatsappArgentino10(fromRaw);
        const matchCod = texto.toUpperCase().match(/\b([A-Z0-9]{2,6}-[A-Z0-9]{4,8})\b/);
        if (!valWa.ok || !matchCod) continue;

        const codigoCorto = matchCod[1].toUpperCase();
        const telNorm = valWa.local10;

        let resultadoMsg = null;
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const chRes = await client.query(
                `SELECT c.*, nm.slug, nm.nombre_marca, nm.modo_prueba, nm.activo AS nodo_activo
                 FROM public.nodos_auth_challenges c
                 JOIN public.nodos_maestro nm ON nm.id = c.nodo_id
                 WHERE c.tipo = 'WABA_CLICK_TO_VERIFY'
                   AND UPPER(c.codigo_corto) = $1
                 ORDER BY c.id DESC
                 LIMIT 1
                 FOR UPDATE OF c`,
                [codigoCorto]
            );
            if (chRes.rows.length === 0) {
                await client.query('COMMIT');
                procesados.push({ codigo_corto: codigoCorto, status: 'INEXISTENTE' });
                continue;
            }

            const row = chRes.rows[0];
            if (row.estado !== 'PENDIENTE') {
                await client.query('COMMIT');
                procesados.push({ codigo_corto: codigoCorto, status: row.estado });
                continue;
            }
            if (new Date(row.expira_at).getTime() <= Date.now()) {
                await client.query(
                    `UPDATE public.nodos_auth_challenges SET estado = 'EXPIRADO' WHERE id = $1::int`,
                    [row.id]
                );
                await client.query('COMMIT');
                procesados.push({ codigo_corto: codigoCorto, status: 'EXPIRADO' });
                continue;
            }

            const codigoRespaldo6 = generarCodigoOtp6();
            const hashRespaldo = hashearCodigoOtp(row.nodo_id, row.token_publico, codigoRespaldo6);

            const vecinoSesionLinkId = row.vecino_id ? Number(row.vecino_id) : null;
            let portalTokEmit = null;
            let vecIdEmit = null;
            let reqNombre = true;
            let regTokEmit = null;

            if (vecinoSesionLinkId) {
                const authLink = await autenticarOActualizarVecinoPorTelefonoTx(client, {
                    nodo: { id: row.nodo_id },
                    telNorm,
                    telDisplay: valWa.display,
                    authProvider: 'WABA_CLICK_TO_VERIFY',
                    telefonoVerificado: true,
                    emailVerificado: false,
                    vecinoSesionId: vecinoSesionLinkId,
                    permitirAltaSinNombreSiNoHayNombre: true
                });
                portalTokEmit = authLink.portal_token;
                vecIdEmit = authLink.vecino.id;
                reqNombre = false;
            } else {
                const vecRes = await client.query(
                    `SELECT * FROM public.nodos_vecinos
                     WHERE nodo_id = $1::int AND telefono_normalizado = $2
                     LIMIT 1 FOR UPDATE`,
                    [row.nodo_id, telNorm]
                );

                if (vecRes.rows.length > 0) {
                    const prev = vecRes.rows[0];
                    portalTokEmit = (prev.portal_token && String(prev.portal_token).trim().length >= 16 && esSesionPortalTokenVigente(prev))
                        ? String(prev.portal_token).trim()
                        : generarPortalTokenVecinoNodo();
                    vecIdEmit = Number(prev.id);
                    reqNombre = false;
                    await client.query(
                        `UPDATE public.nodos_vecinos
                         SET codigo_vecino = COALESCE(NULLIF(TRIM(codigo_vecino), ''), $3),
                             portal_token = $2,
                             portal_token_emitido_at = NOW(),
                             ultimo_acceso_at = NOW(),
                             telefono_verificado_at = NOW(),
                             auth_provider = 'WABA_CLICK_TO_VERIFY',
                             pendiente_verificacion_otp = false,
                             es_simulacion = false,
                             activo = true,
                             updated_at = NOW()
                         WHERE id = $1::int`,
                        [vecIdEmit, portalTokEmit, formatearCodigoVecinoNodo(row.nodo_id, vecIdEmit)]
                    );
                } else {
                    const valNomSug = validarNombreApellidoVecino(row.nombre_sugerido || '');
                    if (valNomSug.ok) {
                        const authNuevo = await autenticarOActualizarVecinoPorTelefonoTx(client, {
                            nodo: { id: row.nodo_id },
                            telNorm,
                            telDisplay: valWa.display,
                            nombreOpcional: valNomSug.nombreLimpio,
                            authProvider: 'WABA_CLICK_TO_VERIFY',
                            telefonoVerificado: true,
                            emailVerificado: false
                        });
                        portalTokEmit = authNuevo.portal_token;
                        vecIdEmit = authNuevo.vecino.id;
                        reqNombre = false;
                    } else {
                        regTokEmit = emitirRegistroTokenOtp({
                            nodoId: row.nodo_id,
                            telefonoNormalizado: telNorm,
                            authProvider: 'WABA_CLICK_TO_VERIFY'
                        });
                    }
                }
            }

            await client.query(
                `UPDATE public.nodos_auth_challenges
                 SET estado = 'VERIFICADO',
                     telefono_normalizado = $2,
                     vecino_id = $3::int,
                     portal_token_emitido = $4,
                     requiere_nombre = $5::boolean,
                     registro_token_emitido = $6,
                     secreto_hash = $7,
                     verificado_at = NOW()
                 WHERE id = $1::int`,
                [row.id, telNorm, vecIdEmit, portalTokEmit, reqNombre, regTokEmit, hashRespaldo]
            );

            await client.query('COMMIT');
            resultadoMsg = {
                ok: true,
                row,
                valWa,
                codigoRespaldo6,
                challenge_id: row.token_publico
            };
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }

        if (resultadoMsg) {
            const marcaLimpia = sanitizarNombreMarcaBlanca(resultadoMsg.row.nombre_marca);
            const prefijoPrueba = resultadoMsg.row.modo_prueba ? '🧪 [Modo Prueba] ' : '';
            const textoRta = `${prefijoPrueba}✅ ¡Listo! Verificamos tu WhatsApp en *${marcaLimpia}*.\n\n📱 *Desde el celular:* solo volvé a la pantalla de la tienda (avanza sola, no hace falta escribir código).\n💻 *Desde una computadora (o si la pantalla te lo pide):* ingresá *${resultadoMsg.codigoRespaldo6}*`;
            const envioRta = await despacharRespuestaServicioWaba({
                toWa: resultadoMsg.valWa.wa549,
                mensajeTexto: textoRta,
                nombreMarca: marcaLimpia
            });
            procesados.push({
                codigo_corto: codigoCorto,
                challenge_id: resultadoMsg.challenge_id,
                status: 'VERIFICADO',
                respuesta_enviada: Boolean(envioRta?.ok),
                ...(esModoLaboratorioOtp() ? { debug_respaldo_laboratorio: resultadoMsg.codigoRespaldo6, texto_rta: textoRta } : {})
            });
        }
    }

    const resumenOk = resumirEstructuraPayloadMetaSinPii(payload);
    console.log(
        `✅ [NodosWabaWebhook] Aceptado 200: fields=${JSON.stringify(resumenOk.fields)} len=${Buffer.isBuffer(rawBodyBuf) ? rawBodyBuf.length : 0} msgs=${mensajes.length} statuses=${estadosEntrantes.length} procesados=${procesados.length}`
    );
    return { ok: true, procesados, estados_procesados: estadosProcesados };
}

async function consultarEstadoClickToVerifyWaba(slug, challengeId, ctx = {}) {
    await asegurarEsquemaOtp();
    const nodo = await resolverNodoActivoPorSlug(db, slug);
    const chId = String(challengeId || '').trim();
    if (!chId) {
        throw crearErrorOtp(400, 'CHALLENGE_REQUERIDO', 'Identificador de verificación requerido.');
    }

    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const chRes = await client.query(
            `SELECT * FROM public.nodos_auth_challenges
             WHERE nodo_id = $1::int
               AND tipo = 'WABA_CLICK_TO_VERIFY'
               AND token_publico = $2
             LIMIT 1
             FOR UPDATE`,
            [nodo.id, chId]
        );
        if (chRes.rows.length === 0) {
            await client.query('COMMIT');
            throw crearErrorOtp(404, 'CHALLENGE_INEXISTENTE', 'Sesión de verificación no encontrada.');
        }

        const row = chRes.rows[0];
        const visitorReq = String(ctx.visitor_id || '').trim();
        const noExpirado = new Date(row.expira_at).getTime() > Date.now();
        const mismoDispositivo = Boolean(row.visitor_id && visitorReq && row.visitor_id === visitorReq);

        if (row.estado === 'REVOCADO') {
            await client.query('COMMIT');
            throw crearErrorOtp(410, 'CHALLENGE_YA_CONSUMIDO', 'Esta verificación ya fue utilizada. Si necesitás ingresar de nuevo, solicitá una nueva.');
        }

        if (row.estado === 'CONSUMIDO') {
            if (!noExpirado || !mismoDispositivo) {
                await client.query('COMMIT');
                throw crearErrorOtp(410, 'CHALLENGE_YA_CONSUMIDO', 'Esta verificación ya fue utilizada. Si necesitás ingresar de nuevo, solicitá una nueva.');
            }
            // Idempotente para el mismo navegador dentro de los 5 min (evita 410 si el polling móvil se cortó en segundo plano)
        }

        if (row.estado === 'PENDIENTE') {
            if (!noExpirado) {
                await client.query(`UPDATE public.nodos_auth_challenges SET estado = 'EXPIRADO' WHERE id = $1::int`, [row.id]);
                await client.query('COMMIT');
                return { ok: true, estado: 'EXPIRADO', challenge_id: chId };
            }
            await client.query('COMMIT');
            return { ok: true, estado: 'PENDIENTE', challenge_id: chId, expira_at: row.expira_at };
        }

        if (row.estado === 'EXPIRADO') {
            await client.query('COMMIT');
            return { ok: true, estado: 'EXPIRADO', challenge_id: chId };
        }

        // VERIFICADO -> validar que sea el mismo dispositivo si se informó visitor_id al inicio
        if (row.visitor_id && visitorReq && row.visitor_id !== visitorReq) {
            await client.query('COMMIT');
            throw crearErrorOtp(403, 'CHALLENGE_DISPOSITIVO_DISTINTO', 'Abrí este acceso desde el mismo navegador donde iniciaste la validación o usá el código de 6 dígitos que te enviamos por WhatsApp.');
        }

        if (row.estado === 'VERIFICADO') {
            await client.query(
                `UPDATE public.nodos_auth_challenges
                 SET estado = 'CONSUMIDO',
                     consumido_at = COALESCE(consumido_at, NOW())
                 WHERE id = $1::int`,
                [row.id]
            );
        }

        const telNorm = String(row.telefono_normalizado || '');
        const valWa = validarWhatsappArgentino10(telNorm);
        const telDisplay = valWa.ok ? valWa.display : telNorm;

        if (row.vecino_id && !row.requiere_nombre) {
            const vRes = await client.query('SELECT * FROM public.nodos_vecinos WHERE id = $1::int LIMIT 1', [Number(row.vecino_id)]);
            const vecRow = vRes.rows[0];
            if (vecRow) {
                const domiciliosLibreta = await libretaDomiciliosService.listarDomiciliosActivosVecinoTx(client, vecRow.id);
                await client.query('COMMIT');
                return {
                    ok: true,
                    estado: 'VERIFICADO',
                    es_nuevo: false,
                    requiere_nombre: false,
                    portal_token: row.portal_token_emitido || vecRow.portal_token,
                    vecino: {
                        id: Number(vecRow.id),
                        codigo_vecino: vecRow.codigo_vecino,
                        nombre_completo: vecRow.nombre_completo,
                        telefono_whatsapp: vecRow.telefono_whatsapp,
                        telefono_normalizado: vecRow.telefono_normalizado,
                        telefono_display: telDisplay,
                        email_contacto: vecRow.email_contacto || null,
                        telefono_verificado: Boolean(vecRow.telefono_verificado_at),
                        telefono_verificado_at: vecRow.telefono_verificado_at,
                        email_verificado: Boolean(vecRow.email_verificado_at),
                        email_verificado_at: vecRow.email_verificado_at || null,
                        pendiente_verificacion_otp: Boolean(vecRow.pendiente_verificacion_otp),
                        auth_provider: vecRow.auth_provider,
                        es_simulacion: Boolean(vecRow.es_simulacion),
                        saldo_custodia_lamda: Number(vecRow.saldo_custodia_lamda || 0)
                    },
                    domicilios_libreta: domiciliosLibreta
                };
            }
        }

        await client.query('COMMIT');
        return {
            ok: true,
            estado: 'VERIFICADO',
            es_nuevo: true,
            requiere_nombre: true,
            registro_token: row.registro_token_emitido || emitirRegistroTokenOtp({
                nodoId: nodo.id,
                telefonoNormalizado: telNorm,
                authProvider: 'WABA_CLICK_TO_VERIFY'
            }),
            telefono_normalizado: telNorm,
            telefono_display: telDisplay
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

async function verificarCodigoRespaldoWaba(slug, payload = {}) {
    await asegurarEsquemaOtp();
    const nodo = await resolverNodoActivoPorSlug(db, slug);
    const chId = String(payload.challenge_id || '').trim();
    const codigo = String(payload.codigo || payload.otp || '').replace(/\D+/g, '').trim();
    if (!chId || !/^\d{6}$/.test(codigo)) {
        throw crearErrorOtp(400, 'DATOS_INVALIDOS', 'Ingresá el código de 6 dígitos que recibiste en WhatsApp.');
    }

    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const chRes = await client.query(
            `SELECT * FROM public.nodos_auth_challenges
             WHERE nodo_id = $1::int AND tipo = 'WABA_CLICK_TO_VERIFY' AND token_publico = $2
             LIMIT 1 FOR UPDATE`,
            [nodo.id, chId]
        );
        if (chRes.rows.length === 0) {
            throw crearErrorOtp(404, 'CHALLENGE_INEXISTENTE', 'Verificación no encontrada.');
        }
        const row = chRes.rows[0];
        if (row.estado === 'REVOCADO' || row.respaldo_usado_at !== null) {
            await client.query('COMMIT');
            throw crearErrorOtp(410, 'CHALLENGE_YA_CONSUMIDO', 'Este código ya fue utilizado.');
        }
        if (row.estado === 'EXPIRADO' || new Date(row.expira_at).getTime() <= Date.now()) {
            await client.query(`UPDATE public.nodos_auth_challenges SET estado = 'EXPIRADO' WHERE id = $1::int`, [row.id]);
            await client.query('COMMIT');
            throw crearErrorOtp(410, 'CHALLENGE_EXPIRADO', 'Este código venció. Iniciá una nueva validación.');
        }
        if (!['VERIFICADO', 'CONSUMIDO'].includes(row.estado) || !row.telefono_normalizado) {
            throw crearErrorOtp(400, 'WHATSAPP_AUN_NO_ENVIADO', 'Todavía no recibimos tu mensaje desde WhatsApp.');
        }
        if (Number(row.intentos || 0) >= OTP_MAX_INTENTOS) {
            throw crearErrorOtp(429, 'OTP_MAX_INTENTOS', 'Agotaste los 5 intentos. Iniciá una nueva verificación.');
        }
        const hashIngresado = hashearCodigoOtp(nodo.id, row.token_publico, codigo);
        if (!compararHexSeguro(row.secreto_hash, hashIngresado)) {
            const ni = Number(row.intentos || 0) + 1;
            await client.query(
                `UPDATE public.nodos_auth_challenges
                 SET intentos = $2::smallint,
                     estado = CASE WHEN $3::boolean THEN 'REVOCADO' ELSE estado END
                 WHERE id = $1::int`,
                [row.id, ni, ni >= OTP_MAX_INTENTOS]
            );
            await client.query('COMMIT');
            throw crearErrorOtp(401, 'OTP_INCORRECTO', `El código ingresado no coincide. Te quedan ${Math.max(0, OTP_MAX_INTENTOS - ni)} intentos.`);
        }

        await client.query(
            `UPDATE public.nodos_auth_challenges
             SET estado = 'CONSUMIDO',
                 consumido_at = COALESCE(consumido_at, NOW()),
                 respaldo_usado_at = NOW()
             WHERE id = $1::int`,
            [row.id]
        );

        const telNorm = String(row.telefono_normalizado);
        const valWa = validarWhatsappArgentino10(telNorm);
        let vecinoSesionLinkId = row.vecino_id ? Number(row.vecino_id) : null;
        if (!vecinoSesionLinkId && payload.portal_token) {
            const sesRow = await resolverVecinoPorPortalTokenActivo(client, nodo.id, payload.portal_token);
            if (sesRow) vecinoSesionLinkId = Number(sesRow.id);
        }
        const authRes = await autenticarOActualizarVecinoPorTelefonoTx(client, {
            nodo,
            telNorm,
            telDisplay: valWa.ok ? valWa.display : telNorm,
            nombreOpcional: payload.nombre_completo || '',
            authProvider: 'WABA_CLICK_TO_VERIFY',
            telefonoVerificado: true,
            emailVerificado: false,
            vecinoSesionId: vecinoSesionLinkId
        });
        await client.query('COMMIT');
        return { ok: true, ...authRes };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

// ============================================================================
// CANAL 2: EMAIL OTP (6 DÍGITOS) MARCA BLANCA — DESACOPLE INMEDIATO DE :3004
// ============================================================================

function cargarNodemailerSmtp() {
    try {
        return require('nodemailer');
    } catch (_) {
        const rutaFacturacion = path.resolve(__dirname, '../../facturacion/node_modules/nodemailer');
        return require(rutaFacturacion);
    }
}

function obtenerTransporterSmtpAuth(cfg) {
    const key = `${cfg.smtpHost}:${cfg.smtpPort}:${cfg.smtpUser}:${cfg.smtpSecure}`;
    if (_smtpAuthTransporterCache.transporter && _smtpAuthTransporterCache.key === key) {
        return _smtpAuthTransporterCache.transporter;
    }
    const nm = cargarNodemailerSmtp();
    const transporter = nm.createTransport({
        host: cfg.smtpHost,
        port: cfg.smtpPort,
        secure: cfg.smtpSecure,
        auth: { user: cfg.smtpUser, pass: cfg.smtpPass }
    });
    _smtpAuthTransporterCache = { key, transporter };
    return transporter;
}

function escaparHtmlEmail(str = '') {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function colorHexSeguro(val, fallback) {
    const s = String(val || '').trim();
    return /^#[0-9a-fA-F]{3,8}$/.test(s) ? s : fallback;
}

function resolverLogoPngAbsolutoEmail(slug = '', temaVisual = null) {
    const base = String(process.env.PUBLIC_TIENDA_BASE_URL || 'https://tienda.lamdaser.com').replace(/\/+$/, '');
    const logos = (temaVisual && typeof temaVisual === 'object' && temaVisual.logos) ? temaVisual.logos : {};
    const candidatos = [
        logos.horizontal_png,
        logos.principal_png,
        logos.horizontal,
        logos.isotipo_png,
        logos.isotipo,
        logos.icon_192
    ];
    let elegido = candidatos.find((u) => typeof u === 'string' && /\.(png|jpe?g)(\?.*)?$/i.test(u.trim()));
    if (!elegido && slug) {
        elegido = `/api/produccion/nodos/pwa/${encodeURIComponent(slug)}/icon-tienda-180.png`;
    }
    if (!elegido) return '';
    const limpio = String(elegido).trim();
    if (/^https?:\/\//i.test(limpio)) return limpio;
    return `${base}${limpio.startsWith('/') ? '' : '/'}${limpio}`;
}

async function enviarCorreoMarcaBlancaGenerico({
    toEmail,
    nombreMarca,
    subject,
    htmlInner,
    textBody,
    modoPrueba = false,
    slug = '',
    temaVisual = null,
    forzarMock = false,
    debugExtra = {}
}) {
    const cfg = obtenerConfigEmailAuth();
    if (!cfg.activo && !forzarMock) {
        throw crearErrorOtp(503, 'EMAIL_OTP_NO_CONFIGURADO', 'El envío de correos aún no está configurado en el servidor.');
    }
    const fromEfectivo = cfg.fromEmail || (forzarMock ? EMAIL_REMITENTE_DEFAULT_LAB : '');
    if (!fromEfectivo || esEmailPersonalBloqueado(fromEfectivo)) {
        throw crearErrorOtp(500, 'EMAIL_REMITENTE_PERSONAL_PROHIBIDO', 'Bloqueado: el remitente configurado no cumple la política marca blanca (prohibido usar correos personales).');
    }
    if (!forzarMock && esEmailPersonalBloqueado(cfg.smtpUser) && cfg.transporte === 'SMTP_DEDICADO') {
        throw crearErrorOtp(500, 'EMAIL_REMITENTE_PERSONAL_PROHIBIDO', 'Bloqueado: las credenciales SMTP no pueden corresponder a una casilla personal.');
    }

    const marcaLimpia = sanitizarNombreMarcaBlanca(nombreMarca);
    const marcaHtml = escaparHtmlEmail(marcaLimpia);
    const paleta = (temaVisual && typeof temaVisual === 'object' && temaVisual.paleta) ? temaVisual.paleta : {};
    const accent = colorHexSeguro(paleta.terracota || paleta.primario, '#D36344');
    const bgPage = colorHexSeguro(paleta.fondo, '#F8FAFC');
    const bgWarm = colorHexSeguro(paleta.superficie_calida, '#F1F5F9');
    const borderColor = colorHexSeguro(paleta.borde, '#E2E8F0');
    const textColor = colorHexSeguro(paleta.texto, '#0F172A');
    const logoUrl = slug ? resolverLogoPngAbsolutoEmail(slug, temaVisual) : '';

    const fromHeader = fromEfectivo.includes('<') ? fromEfectivo : `"${marcaLimpia.replace(/"/g, '')}" <${fromEfectivo}>`;
    const htmlBody = `
        <div style="margin:0;padding:24px 12px;background:${bgPage};font-family:Arial,Helvetica,sans-serif;color:${textColor};">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid ${borderColor};border-radius:16px;overflow:hidden;">
            <tr>
              <td style="padding:20px 24px 16px 24px;border-bottom:3px solid ${accent};background:${bgWarm};text-align:center;">
                ${logoUrl ? `<img src="${escaparHtmlEmail(logoUrl)}" alt="${marcaHtml}" style="max-height:48px;max-width:200px;display:block;margin:0 auto 10px auto;border-radius:8px;" />` : ''}
                <div style="font-size:19px;font-weight:900;color:${textColor};letter-spacing:-0.01em;">${marcaHtml}</div>
              </td>
            </tr>
            <tr>
              <td style="padding:22px 24px 24px 24px;">
                ${modoPrueba ? `<div style="background:#fef3c7;color:#92400e;border:1px solid #f59e0b;border-radius:8px;padding:6px 10px;font-size:12px;font-weight:700;margin-bottom:14px;text-align:center;">🧪 MODO PRUEBA</div>` : ''}
                ${htmlInner}
              </td>
            </tr>
          </table>
        </div>`;

    if (forzarMock || cfg.transporte === 'MOCK_LAB') {
        const reg = {
            to: toEmail,
            from: fromHeader,
            from_email: fromEfectivo,
            subject,
            text: textBody,
            html: htmlBody,
            ...debugExtra,
            at: new Date().toISOString()
        };
        _ultimoDespachoLabAuth.email = reg;
        return {
            ok: true,
            simulated_lab: esModoLaboratorioOtp(),
            simulated_modo_prueba: Boolean(modoPrueba && !esModoLaboratorioOtp()),
            transporte: 'MOCK_LAB',
            from: fromHeader,
            preview: reg
        };
    }

    if (cfg.transporte === 'RESEND') {
        const resp = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${cfg.resendKey}`
            },
            body: JSON.stringify({
                from: fromHeader,
                to: [toEmail],
                subject,
                html: htmlBody,
                text: textBody
            }),
            signal: AbortSignal.timeout(12000)
        });
        const json = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            throw crearErrorOtp(502, 'ERROR_ENVIO_RESEND', json?.message || 'No se pudo enviar el email de verificación.');
        }
        return { ok: true, transporte: 'RESEND', id: json?.id || null, from: fromHeader };
    }

    const transporter = obtenerTransporterSmtpAuth(cfg);
    const info = await transporter.sendMail({
        from: fromHeader,
        to: toEmail,
        subject,
        text: textBody,
        html: htmlBody
    });
    return { ok: true, transporte: 'SMTP_DEDICADO', message_id: info?.messageId || null, from: fromHeader };
}

async function despacharEmailOtpMarcaBlanca({ toEmail, nombreMarca, codigo, modoPrueba = false, slug = '', temaVisual = null, ttlSegundos = EMAIL_OTP_TTL_SEGUNDOS }) {
    const ttlMin = Math.max(1, Math.round(Number(ttlSegundos || EMAIL_OTP_TTL_SEGUNDOS) / 60));
    const marcaLimpia = sanitizarNombreMarcaBlanca(nombreMarca);
    const marcaHtml = escaparHtmlEmail(marcaLimpia);
    const codigoHtml = escaparHtmlEmail(codigo);
    const paleta = (temaVisual && typeof temaVisual === 'object' && temaVisual.paleta) ? temaVisual.paleta : {};
    const accent = colorHexSeguro(paleta.terracota || paleta.primario, '#D36344');
    const accentDark = colorHexSeguro(paleta.terracota_oscuro || paleta.primario_oscuro, accent);
    const bgWarm = colorHexSeguro(paleta.superficie_calida, '#F1F5F9');
    const textColor = colorHexSeguro(paleta.texto, '#0F172A');
    const mutedColor = colorHexSeguro(paleta.texto_secundario, '#475569');

    const subject = `${modoPrueba ? '[Modo Prueba] ' : ''}Tu código de acceso a ${marcaLimpia}: ${codigo}`;
    const textBody = `${modoPrueba ? '[MODO PRUEBA] ' : ''}Tu código de verificación para ${marcaLimpia} es: ${codigo}\nVence en ${ttlMin} minutos. Si no solicitaste este acceso, ignorá este correo.`;
    const htmlInner = `
        <p style="margin:0 0 16px 0;font-size:14px;color:${mutedColor};line-height:1.5;text-align:center;">Usá este código para confirmar tu identidad e ingresar a tu cuenta en <strong style="color:${textColor};">${marcaHtml}</strong>:</p>
        <div style="font-size:32px;font-weight:900;letter-spacing:6px;text-align:center;padding:15px 16px;background:${bgWarm};border:2px solid ${accent};border-radius:12px;color:${accentDark};margin-bottom:16px;">${codigoHtml}</div>
        <p style="margin:0;font-size:12px;color:${mutedColor};line-height:1.5;text-align:center;">El código vence en <strong>${ttlMin} minutos</strong> y es de un solo uso. Si no lo pediste, podés ignorar este correo.</p>`;

    return enviarCorreoMarcaBlancaGenerico({
        toEmail,
        nombreMarca: marcaLimpia,
        subject,
        htmlInner,
        textBody,
        modoPrueba,
        slug,
        temaVisual,
        debugExtra: { codigo }
    });
}

async function solicitarCodigoOtpEmailTienda(slug, payload = {}, ctx = {}) {
    await asegurarEsquemaOtp();
    const emailCfg = obtenerConfigEmailAuth();
    if (!emailCfg.activo) {
        throw crearErrorOtp(503, 'EMAIL_OTP_NO_CONFIGURADO', 'El envío de códigos por Email aún no está configurado en el servidor.');
    }

    const nodo = await resolverNodoActivoPorSlug(db, slug);
    const challengeReq = String(payload.auth_challenge || payload.challenge || '').trim();
    if (!validarChallengeAuthTienda(challengeReq, { nodoId: nodo.id })) {
        throw crearErrorOtp(403, 'CHALLENGE_INVALIDO', 'Recargá la tienda para obtener una sesión de verificación válida.');
    }

    const valEmail = validarEmailBasico(payload.email || '');
    if (!valEmail.ok) {
        throw crearErrorOtp(400, 'EMAIL_INVALIDO', valEmail.error);
    }
    const emailNorm = valEmail.email;
    const telRaw = String(payload.telefono || payload.vecino_telefono || '').trim();
    let telNorm = '';
    if (telRaw) {
        const valWa = validarWhatsappArgentino10(telRaw);
        if (!valWa.ok) throw crearErrorOtp(400, 'TELEFONO_INVALIDO', valWa.error);
        telNorm = valWa.local10;
    }

    const ipOrigen = String(ctx.ip_origen || 'unknown').trim().slice(0, 80) || 'unknown';
    const visitorId = String(payload.visitor_id || ctx.visitor_id || '').trim().slice(0, 120) || null;
    const esModoPrueba = Boolean(nodo.modo_prueba);

    const cuotasRes = await db.query(
        `SELECT
            EXTRACT(EPOCH FROM (NOW() - MAX(created_at) FILTER (WHERE LOWER(destino_email) = $2))) AS seg_desde_ultimo,
            COUNT(*) FILTER (WHERE LOWER(destino_email) = $2 AND created_at >= NOW() - INTERVAL '1 hour')::int AS cnt_1h,
            COUNT(*) FILTER (WHERE LOWER(destino_email) = $2 AND created_at >= NOW() - INTERVAL '24 hours')::int AS cnt_24h,
            COUNT(*) FILTER (WHERE ip_origen = $3 AND created_at >= NOW() - INTERVAL '15 minutes')::int AS cnt_ip_15m,
            COUNT(*) FILTER (WHERE $4::varchar IS NOT NULL AND visitor_id = $4::varchar AND created_at >= NOW() - INTERVAL '15 minutes')::int AS cnt_vis_15m
         FROM public.nodos_auth_challenges
         WHERE nodo_id = $1::int
           AND tipo = 'EMAIL_OTP'
           AND created_at >= NOW() - INTERVAL '24 hours'`,
        [nodo.id, emailNorm, ipOrigen, visitorId]
    );
    const q = cuotasRes.rows[0] || {};
    if (q.seg_desde_ultimo != null && Number(q.seg_desde_ultimo) < OTP_COOLDOWN_SEGUNDOS) {
        const retryAfter = Math.max(1, Math.ceil(OTP_COOLDOWN_SEGUNDOS - Number(q.seg_desde_ultimo)));
        throw crearErrorOtp(429, 'OTP_COOLDOWN', `Esperá ${retryAfter} segundos antes de pedir otro código por email.`, { retry_after_sec: retryAfter });
    }
    if (Number(q.cnt_1h || 0) >= 5 || Number(q.cnt_24h || 0) >= 12) {
        throw crearErrorOtp(429, 'EMAIL_OTP_RATE_LIMIT', 'Alcanzaste el límite de códigos para este email. Intentá más tarde.');
    }
    if (Number(q.cnt_ip_15m || 0) >= 8 || Number(q.cnt_vis_15m || 0) >= 8) {
        throw crearErrorOtp(429, 'OTP_RATE_LIMIT_IP_15M', 'Demasiadas solicitudes desde este dispositivo. Esperá unos minutos.');
    }

    const codigo = generarCodigoOtp6();
    const hash = hashearCodigoOtp(nodo.id, emailNorm, codigo);
    const tokenPublico = 'eml_' + crypto.randomBytes(16).toString('hex');

    const insRes = await db.query(
        `INSERT INTO public.nodos_auth_challenges (
            nodo_id, tipo, estado, token_publico, secreto_hash,
            destino_email, telefono_normalizado, ip_origen, visitor_id, es_simulacion, expira_at
         ) VALUES ($1::int, 'EMAIL_OTP', 'PENDIENTE', $2, $3, $4, NULLIF($5::varchar, ''), $6, $7, $8::boolean, NOW() + ($9 || ' seconds')::interval)
         RETURNING id, expira_at`,
        [nodo.id, tokenPublico, hash, emailNorm, telNorm, ipOrigen, visitorId, esModoPrueba, String(EMAIL_OTP_TTL_SEGUNDOS)]
    );
    const chDbId = Number(insRes.rows[0].id);

    try {
        const envio = await despacharEmailOtpMarcaBlanca({
            toEmail: emailNorm,
            nombreMarca: nodo.nombre_marca,
            codigo,
            modoPrueba: esModoPrueba,
            slug: nodo.slug,
            temaVisual: nodo.tema_visual,
            ttlSegundos: EMAIL_OTP_TTL_SEGUNDOS
        });
        return {
            ok: true,
            email: emailNorm,
            ttl_segundos: EMAIL_OTP_TTL_SEGUNDOS,
            ttl_minutos: Math.round(EMAIL_OTP_TTL_SEGUNDOS / 60),
            cooldown_segundos: OTP_COOLDOWN_SEGUNDOS,
            expira_at: insRes.rows[0].expira_at,
            canal: 'EMAIL_OTP',
            ...(esModoLaboratorioOtp() ? {
                simulated_lab: Boolean(envio.simulated_lab),
                debug_otp_laboratorio: codigo,
                from_preview: envio.from
            } : {})
        };
    } catch (err) {
        await db.query('DELETE FROM public.nodos_auth_challenges WHERE id = $1::int', [chDbId]).catch(() => {});
        throw err;
    }
}

async function verificarCodigoOtpEmailTienda(slug, payload = {}) {
    await asegurarEsquemaOtp();
    const nodo = await resolverNodoActivoPorSlug(db, slug);

    const valEmail = validarEmailBasico(payload.email || '');
    if (!valEmail.ok) {
        throw crearErrorOtp(400, 'EMAIL_INVALIDO', valEmail.error);
    }
    const emailNorm = valEmail.email;
    const codigo = String(payload.codigo || payload.otp || '').replace(/\D+/g, '').trim();
    if (!/^\d{6}$/.test(codigo)) {
        throw crearErrorOtp(400, 'OTP_FORMATO_INVALIDO', 'Ingresá el código numérico de 6 dígitos que enviamos a tu email.');
    }

    const telPayload = String(payload.telefono || payload.vecino_telefono || '').trim();
    const valWaPayload = telPayload ? validarWhatsappArgentino10(telPayload) : { ok: false };
    if (telPayload && !valWaPayload.ok) {
        throw crearErrorOtp(400, 'TELEFONO_INVALIDO', valWaPayload.error);
    }

    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const chRes = await client.query(
            `SELECT * FROM public.nodos_auth_challenges
             WHERE nodo_id = $1::int
               AND tipo = 'EMAIL_OTP'
               AND LOWER(destino_email) = $2
               AND estado = 'PENDIENTE'
             ORDER BY id DESC
             LIMIT 1
             FOR UPDATE`,
            [nodo.id, emailNorm]
        );
        if (chRes.rows.length === 0) {
            throw crearErrorOtp(400, 'OTP_EXPIRADO_O_INEXISTENTE', 'No hay un código activo para ese email. Solicitá uno nuevo.');
        }

        const chRow = chRes.rows[0];
        if (new Date(chRow.expira_at).getTime() <= Date.now()) {
            await client.query(`UPDATE public.nodos_auth_challenges SET estado = 'EXPIRADO' WHERE id = $1::int`, [chRow.id]);
            await client.query('COMMIT');
            throw crearErrorOtp(400, 'OTP_EXPIRADO_O_INEXISTENTE', 'El código venció (dura 15 minutos). Solicitá uno nuevo.');
        }
        if (Number(chRow.intentos || 0) >= OTP_MAX_INTENTOS) {
            throw crearErrorOtp(429, 'OTP_MAX_INTENTOS', 'Agotaste los 5 intentos. Solicitá un nuevo código.');
        }

        const hashIngresado = hashearCodigoOtp(nodo.id, emailNorm, codigo);
        if (!compararHexSeguro(chRow.secreto_hash, hashIngresado)) {
            const ni = Number(chRow.intentos || 0) + 1;
            await client.query(
                `UPDATE public.nodos_auth_challenges
                 SET intentos = $2::smallint,
                     estado = CASE WHEN $3::boolean THEN 'EXPIRADO' ELSE estado END
                 WHERE id = $1::int`,
                [chRow.id, ni, ni >= OTP_MAX_INTENTOS]
            );
            await client.query('COMMIT');
            const rest = Math.max(0, OTP_MAX_INTENTOS - ni);
            if (rest === 0) {
                throw crearErrorOtp(429, 'OTP_MAX_INTENTOS', 'Código incorrecto. Agotaste los 5 intentos; solicitá un código nuevo.');
            }
            throw crearErrorOtp(401, 'OTP_INCORRECTO', `El código ingresado no coincide. Te quedan ${rest} intento${rest === 1 ? '' : 's'}.`);
        }

        await client.query(
            `UPDATE public.nodos_auth_challenges
             SET estado = 'CONSUMIDO', verificado_at = NOW(), consumido_at = NOW()
             WHERE nodo_id = $1::int AND tipo = 'EMAIL_OTP' AND LOWER(destino_email) = $2 AND estado = 'PENDIENTE'`,
            [nodo.id, emailNorm]
        );

        const telNormFinal = valWaPayload.ok ? valWaPayload.local10 : String(chRow.telefono_normalizado || '').trim();
        const telDisplayFinal = telNormFinal ? (validarWhatsappArgentino10(telNormFinal).display || telNormFinal) : '';

        // Buscar cuenta existente ÚNICAMENTE por email verificado/origen Email (prohibido pre-hijack por email declarado no verificado ni apropiación por teléfono)
        const rEmail = await client.query(
            `SELECT * FROM public.nodos_vecinos
             WHERE nodo_id = $1::int
               AND LOWER(TRIM(COALESCE(email_contacto, ''))) = $2
               AND (email_verificado_at IS NOT NULL OR auth_provider = 'EMAIL_OTP')
             ORDER BY (email_verificado_at IS NOT NULL) DESC, id ASC
             LIMIT 1 FOR UPDATE`,
            [nodo.id, emailNorm]
        );
        const vecMatch = rEmail.rows[0] || null;

        if (vecMatch) {
            const authRes = await autenticarOActualizarVecinoPorTelefonoTx(client, {
                nodo,
                telNorm: telNormFinal || vecMatch.telefono_normalizado,
                telDisplay: telDisplayFinal || vecMatch.telefono_normalizado,
                nombreOpcional: payload.nombre_completo || payload.vecino_nombre || '',
                emailOpcional: emailNorm,
                authProvider: 'EMAIL_OTP',
                telefonoVerificado: false,
                emailVerificado: true
            });
            await client.query('COMMIT');
            return { ok: true, ...authRes };
        }

        if (telNormFinal) {
            const colTelRes = await client.query(
                `SELECT id FROM public.nodos_vecinos
                 WHERE nodo_id = $1::int AND telefono_normalizado = $2
                 LIMIT 1 FOR UPDATE`,
                [nodo.id, telNormFinal]
            );
            if (colTelRes.rows.length > 0) {
                throw crearErrorOtp(
                    409,
                    'TELEFONO_YA_REGISTRADO_REQUIERE_WHATSAPP',
                    'Ese número de WhatsApp ya está registrado en esta tienda. Validá tu WhatsApp para ingresar a tu cuenta o vincular tu email.'
                );
            }
        }

        const valNom = validarNombreApellidoVecino(payload.nombre_completo || payload.vecino_nombre || '');
        if (!valNom.ok || !telNormFinal) {
            await client.query('COMMIT');
            return {
                ok: true,
                es_nuevo: true,
                requiere_nombre: true,
                requiere_telefono: !telNormFinal,
                registro_token: emitirRegistroTokenOtp({
                    nodoId: nodo.id,
                    telefonoNormalizado: telNormFinal,
                    email: emailNorm,
                    authProvider: 'EMAIL_OTP'
                }),
                telefono_normalizado: telNormFinal,
                telefono_display: telDisplayFinal,
                email: emailNorm
            };
        }

        const authRes = await autenticarOActualizarVecinoPorTelefonoTx(client, {
            nodo,
            telNorm: telNormFinal,
            telDisplay: telDisplayFinal,
            nombreOpcional: valNom.nombreLimpio,
            emailOpcional: emailNorm,
            authProvider: 'EMAIL_OTP',
            telefonoVerificado: false,
            emailVerificado: true
        });
        await client.query('COMMIT');
        return { ok: true, ...authRes };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

// ============================================================================
// CANAL 3: LINK MÁGICO DE 1 SOLO USO EMITIDO DESDE `/gestor`
// ============================================================================

async function generarLinkMagicoAccesoGestor(nodoId, payload = {}, baseUrl = '') {
    await asegurarEsquemaOtp();
    const nid = Number(nodoId || 0);
    if (!Number.isInteger(nid) || nid <= 0) {
        throw crearErrorOtp(400, 'NODO_INVALIDO', 'Nodo inválido.');
    }

    const nodoRes = await db.query(
        `SELECT id, slug, nombre_marca, gestor_nombre, COALESCE(activo, true) AS activo, COALESCE(modo_prueba, false) AS modo_prueba
         FROM public.nodos_maestro
         WHERE id = $1::int LIMIT 1`,
        [nid]
    );
    if (nodoRes.rows.length === 0 || nodoRes.rows[0].activo === false) {
        throw crearErrorOtp(404, 'NODO_NO_ENCONTRADO', 'Tienda no encontrada o archivada.');
    }
    const nodo = nodoRes.rows[0];

    let vecinoRow = null;
    if (payload.vecino_id) {
        const vRes = await db.query(
            'SELECT * FROM public.nodos_vecinos WHERE id = $1::int AND nodo_id = $2::int LIMIT 1',
            [Number(payload.vecino_id), nid]
        );
        if (vRes.rows.length === 0) {
            throw crearErrorOtp(404, 'VECINO_NO_ENCONTRADO', 'Cliente no encontrado en esta tienda.');
        }
        vecinoRow = vRes.rows[0];
    }

    const telFuente = payload.telefono || payload.vecino_telefono || vecinoRow?.telefono_normalizado || '';
    const valWa = validarWhatsappArgentino10(telFuente);
    if (!valWa.ok) {
        throw crearErrorOtp(400, 'TELEFONO_INVALIDO', valWa.error);
    }
    const telNorm = valWa.local10;

    if (!vecinoRow) {
        const vTelRes = await db.query(
            'SELECT * FROM public.nodos_vecinos WHERE nodo_id = $1::int AND telefono_normalizado = $2 LIMIT 1',
            [nid, telNorm]
        );
        vecinoRow = vTelRes.rows[0] || null;
    }

    const nombreSugerido = String(payload.nombre_completo || vecinoRow?.nombre_completo || '').trim().slice(0, 160) || null;
    const ttlMinutos = Math.max(15, Math.min(1440, Math.round(Number(payload.ttl_minutos || 60))));
    const actor = String(payload.actor || nodo.gestor_nombre || 'Titular del Nodo').trim().slice(0, 120);

    const itemsCarritoRaw = Array.isArray(payload.items_carrito) ? payload.items_carrito : [];
    const itemsCarritoNorm = [];
    for (const it of itemsCarritoRaw.slice(0, 30)) {
        if (!it || typeof it !== 'object') continue;
        const cant = Math.max(0, Math.round(Number(it.cantidad || 0)));
        if (cant < 1) continue;
        const ofertaId = Number(it.oferta_id || 0);
        const sku = String(it.sku || it.sku_nodo || '').trim().replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64);
        if (!((Number.isInteger(ofertaId) && ofertaId > 0) || sku)) continue;
        itemsCarritoNorm.push({
            ...(Number.isInteger(ofertaId) && ofertaId > 0 ? { oferta_id: ofertaId } : {}),
            ...(sku ? { sku } : {}),
            cantidad: Math.min(999, cant)
        });
    }

    const tokenPublico = 'mlk_' + crypto.randomBytes(12).toString('hex');
    const secretoRaw = crypto.randomBytes(18).toString('base64url');
    const secretoHash = hashearCodigoOtp(nid, tokenPublico, secretoRaw);

    const ins = await db.query(
        `INSERT INTO public.nodos_auth_challenges (
            nodo_id, tipo, estado, token_publico, secreto_hash,
            telefono_normalizado, vecino_id, nombre_sugerido, actor_emisor,
            items_carrito_json, es_simulacion, expira_at
         ) VALUES ($1::int, 'MAGIC_LINK', 'PENDIENTE', $2, $3, $4, $5::int, $6, $7, $8::jsonb, $9::boolean, NOW() + ($10 || ' minutes')::interval)
         RETURNING id, expira_at`,
        [
            nid,
            tokenPublico,
            secretoHash,
            telNorm,
            vecinoRow ? Number(vecinoRow.id) : null,
            nombreSugerido,
            actor,
            itemsCarritoNorm.length > 0 ? JSON.stringify(itemsCarritoNorm) : null,
            Boolean(nodo.modo_prueba),
            String(ttlMinutos)
        ]
    );

    const tokenCompleto = `${tokenPublico}.${secretoRaw}`;
    const baseClean = String(baseUrl || 'https://tienda.lamdaser.com').replace(/\/+$/, '');
    const serialCarrito = itemsCarritoNorm
        .map(it => `${it.sku || `OF_${it.oferta_id}`}:${it.cantidad}`)
        .join(',');
    const linkAcceso = `${baseClean}/tienda/${encodeURIComponent(nodo.slug)}?acceso=${encodeURIComponent(tokenCompleto)}${serialCarrito ? `&carrito=${encodeURIComponent(serialCarrito)}` : ''}`;
    const marcaLimpia = sanitizarNombreMarcaBlanca(nodo.nombre_marca);
    const saludo = nombreSugerido ? `Hola ${nombreSugerido.split(/\s+/)[0]}!` : '¡Hola!';
    const msgWa = itemsCarritoNorm.length > 0
        ? `${Boolean(nodo.modo_prueba) ? '🧪 [MODO PRUEBA] ' : ''}${saludo} Te dejé tu pedido ya cargado en ${marcaLimpia} para que lo confirmes en 1 toque (el enlace inicia tu sesión automáticamente y vale por 1 ingreso):\n${linkAcceso}`
        : `${Boolean(nodo.modo_prueba) ? '🧪 [MODO PRUEBA] ' : ''}${saludo} Te comparto tu acceso directo para entrar a ${marcaLimpia} (válido por 1 ingreso):\n${linkAcceso}`;
    const waUrl = `https://wa.me/${valWa.wa549}?text=${encodeURIComponent(msgWa)}`;

    return {
        ok: true,
        challenge_id: tokenPublico,
        token_acceso: tokenCompleto,
        link_acceso: linkAcceso,
        items_carrito: itemsCarritoNorm,
        ttl_minutos: ttlMinutos,
        expira_at: ins.rows[0].expira_at,
        telefono_normalizado: telNorm,
        telefono_display: valWa.display,
        vecino_id: vecinoRow ? Number(vecinoRow.id) : null,
        vecino_nombre: nombreSugerido,
        mensaje_whatsapp: msgWa,
        wa_url: waUrl
    };
}

async function consumirLinkMagicoTienda(slug, tokenRaw = '') {
    await asegurarEsquemaOtp();
    const nodo = await resolverNodoActivoPorSlug(db, slug);
    const partes = String(tokenRaw || '').trim().split('.');
    if (partes.length !== 2 || !partes[0] || !partes[1]) {
        throw crearErrorOtp(401, 'MAGIC_LINK_INVALIDO', 'El enlace de acceso es inválido o está incompleto.');
    }
    const [tokenPublico, secretoRaw] = partes;

    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const chRes = await client.query(
            `SELECT * FROM public.nodos_auth_challenges
             WHERE nodo_id = $1::int
               AND tipo = 'MAGIC_LINK'
               AND token_publico = $2
             LIMIT 1
             FOR UPDATE`,
            [nodo.id, tokenPublico]
        );
        if (chRes.rows.length === 0) {
            throw crearErrorOtp(401, 'MAGIC_LINK_INVALIDO', 'El enlace de acceso no corresponde a esta tienda o ya no existe.');
        }

        const row = chRes.rows[0];
        if (row.estado !== 'PENDIENTE') {
            await client.query('COMMIT');
            throw crearErrorOtp(410, 'MAGIC_LINK_YA_USADO', 'Este enlace directo ya fue utilizado (solo permite 1 ingreso). Podés volver a entrar desde "Ingresar".');
        }
        if (new Date(row.expira_at).getTime() <= Date.now()) {
            await client.query(`UPDATE public.nodos_auth_challenges SET estado = 'EXPIRADO' WHERE id = $1::int`, [row.id]);
            await client.query('COMMIT');
            throw crearErrorOtp(410, 'MAGIC_LINK_EXPIRADO', 'Este enlace directo venció. Pedile uno nuevo a la tienda o ingresá con tu código.');
        }

        const hashIngresado = hashearCodigoOtp(nodo.id, tokenPublico, secretoRaw);
        if (!compararHexSeguro(row.secreto_hash, hashIngresado)) {
            throw crearErrorOtp(401, 'MAGIC_LINK_INVALIDO', 'La firma del enlace de acceso es inválida.');
        }

        await client.query(
            `UPDATE public.nodos_auth_challenges
             SET estado = 'CONSUMIDO', verificado_at = NOW(), consumido_at = NOW()
             WHERE id = $1::int`,
            [row.id]
        );

        const telNorm = String(row.telefono_normalizado || '');
        const valWa = validarWhatsappArgentino10(telNorm);
        const authRes = await autenticarOActualizarVecinoPorTelefonoTx(client, {
            nodo,
            telNorm,
            telDisplay: valWa.ok ? valWa.display : telNorm,
            nombreOpcional: row.nombre_sugerido || '',
            authProvider: 'MAGIC_LINK_GESTOR'
        });

        await client.query('COMMIT');
        return {
            ok: true,
            via: 'MAGIC_LINK_GESTOR',
            items_carrito: Array.isArray(row.items_carrito_json) ? row.items_carrito_json : [],
            ...authRes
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

    return {
        ok: true,
        mensaje: 'Recibimos tu solicitud de cambio de número. El equipo de la tienda la revisará y actualizará tu cuenta a la brevedad.'
    };
}

module.exports = {
    OTP_TTL_SEGUNDOS,
    EMAIL_OTP_TTL_SEGUNDOS,
    OTP_COOLDOWN_SEGUNDOS,
    OTP_MAX_INTENTOS,
    OTP_CUOTA_TEL_HORA,
    OTP_CUOTA_TEL_DIA,
    OTP_CUOTA_IP_15MIN,
    OTP_CUOTA_IP_DIA,
    OTP_CUOTA_MODO_PRUEBA_DIA,
    WABA_OUTBOUND_COSTO_USD,
    SESION_PORTAL_DIAS,
    esModoLaboratorioOtp,
    esElegibleNotificacionWhatsappSaliente,
    esEmailPersonalBloqueado,
    validarEmailBasico,
    obtenerConfigEmailAuth,
    obtenerConfigWabaAuth,
    obtenerEstadosRecientesWebhookWaba,
    obtenerRechazosRecientesWebhookWaba,
    obtenerCapacidadesAuthTienda,
    obtenerUltimoDespachoLabAuth,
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
    verificarWebhookMetaGet,
    verificarFirmaMetaWebhook,
    iniciarClickToVerifyWabaTienda,
    procesarWebhookMetaWhatsappAuth,
    consultarEstadoClickToVerifyWaba,
    verificarCodigoRespaldoWaba,
    despacharPlantillaAuthWaba,
    solicitarCodigoOtpWabaOutbound,
    verificarCodigoOtpWabaOutbound,
    despacharEmailOtpMarcaBlanca,
    enviarCorreoMarcaBlancaGenerico,
    escaparHtmlEmail,
    colorHexSeguro,
    sanitizarNombreMarcaBlanca,
    solicitarCodigoOtpEmailTienda,
    verificarCodigoOtpEmailTienda,
    generarLinkMagicoAccesoGestor,
    consumirLinkMagicoTienda,
    solicitarCambioTelefonoTienda
};
