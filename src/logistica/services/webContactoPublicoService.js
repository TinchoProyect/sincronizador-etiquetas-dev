'use strict';

/**
 * Servicio público de consultas web desde lamdaser.com (/, /comprar, /emprender, /productores).
 *
 * Dos flujos limpios con CERO auto-mensajes al visitante:
 *
 * A) Canal WhatsApp (verificación real en 2 pasos vía Meta Cloud API — chip +54 9 221 536-1147):
 *    1. `iniciarConsultaWhatsappConOtp`:
 *       - Honeypot + tiempo mínimo (>= 1200 ms) + cuotas persistentes en PostgreSQL
 *         (`web_contacto_otp_eventos`: cooldown 45s, 2/h y 3/24h por teléfono, 4/15m y 8/24h por IP,
 *         tope global diario `META_WA_WEB_OTP_MAX_DIA`, default 80).
 *       - Guarda en `public.web_consultas_contacto` con `estado_verificacion = 'PENDIENTE_OTP'`,
 *         `otp_hash` (`scrypt` + `salt`, jamás texto plano), vencimiento 5 min.
 *       - Despacha plantilla neutra aprobada `otp_acceso_tienda_v1` vía `metaWhatsappOtpSender`.
 *       - Mientras esté `PENDIENTE_OTP`, NO ingresa al CRM ni dispara alertas internas.
 *    2. `confirmarOtpConsultaWeb`:
 *       - Valida código de 4 dígitos con `crypto.timingSafeEqual` (máx 5 intentos, TTL 5 min).
 *       - Pasa a `VERIFICADO`, limpia `otp_hash`/`otp_salt`, ingresa limpio al CRM
 *         (`PROSPECTO_NODO` en /emprender o `PROSPECTO` en /, /comprar, /productores,
 *         `esperando_respuesta = true`, rotulado como WhatsApp verificado OTP).
 *       - Dispara alertas internas en 2do plano (WA `5492216615746` + Email `miserrano75@gmail.com`).
 *    3. `reenviarOtpConsultaWeb`:
 *       - Re-genera OTP y re-aplica todas las cuotas anti-abuso.
 *
 * B) Canal Email (1 paso directo, sin auto-respuesta al visitante):
 *    - Honeypot + tiempo mínimo + rate-limit por IP (5/15m).
 *    - Persiste en `web_consultas_contacto` con `estado_verificacion = 'NO_APLICA'`.
 *    - Dispara aviso interno a `miserrano75@gmail.com` (`replyTo` = visitante) + aviso WA interno.
 */

const crypto = require('crypto');
const { pool: defaultPool } = require('../config/database');
const crmWhatsappDb = require('../../services/crmWhatsappDbService');
const { despacharMensajeWhatsappSeguro } = require('./b2bWhatsappAuthService');
const {
    despacharOtpPlantillaMeta,
    obtenerConfigWebContactoOtp,
    esModoLaboratorioMetaOtp
} = require('../../shared/metaWhatsappOtpSender');
const {
    normalizarTelefonoCanonicoAR,
    sanitizarEmailReal
} = require('../../shared/whatsappPermisosService');

const WHATSAPP_OPERATIVO_INTERNO = '5492216615746';
const EMAIL_OPERATIVO_INTERNO = 'miserrano75@gmail.com';

const PERFILES_VALIDOS = {
    mayorista: { key: 'mayorista', label: 'Compra Mayorista / Comercio (B2B)', rutaDefault: '/' },
    emprender: { key: 'emprender', label: 'Abrir mi propia tienda online', rutaDefault: '/emprender' },
    minorista: { key: 'minorista', label: 'Compra Minorista / Consumo Personal', rutaDefault: '/comprar' },
    productores: { key: 'productores', label: 'Productor de Origen / Pool Mayorista', rutaDefault: '/productores' }
};

// Cuotas Email (en memoria)
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_EMAIL_MAX_REQ = 5;
const _ipEmailRateLimitMap = new Map();

// Constantes de seguridad OTP WhatsApp (persistidas en public.web_contacto_otp_eventos)
const OTP_TTL_SEGUNDOS = 300; // 5 min
const OTP_COOLDOWN_SEGUNDOS = 45;
const OTP_MAX_INTENTOS = 5;
const OTP_MAX_TEL_HORA = 2;
const OTP_MAX_TEL_24H = 3;
const OTP_MAX_IP_15M = 4;
const OTP_MAX_IP_24H = 8;

let _esquemaAsegurado = false;
let _promesaEsquema = null;

function crearHttpError(statusCode, message, extra = {}) {
    const err = new Error(message);
    err.statusCode = statusCode;
    Object.assign(err, extra);
    return err;
}

function limpiarIp(ipRaw) {
    const first = String(ipRaw || '').split(',')[0].trim();
    return first.slice(0, 80) || 'unknown';
}

function verificarRateLimitEmailIp(ip) {
    const ahora = Date.now();
    if (_ipEmailRateLimitMap.size > 500) {
        for (const [k, arr] of _ipEmailRateLimitMap.entries()) {
            const vig = arr.filter(ts => ahora - ts < RATE_LIMIT_WINDOW_MS);
            if (vig.length === 0) _ipEmailRateLimitMap.delete(k);
            else _ipEmailRateLimitMap.set(k, vig);
        }
    }
    const prev = (_ipEmailRateLimitMap.get(ip) || []).filter(ts => ahora - ts < RATE_LIMIT_WINDOW_MS);
    if (prev.length >= RATE_LIMIT_EMAIL_MAX_REQ) {
        const retrySec = Math.max(10, Math.ceil((RATE_LIMIT_WINDOW_MS - (ahora - prev[0])) / 1000));
        return { permitido: false, retryAfterSeconds: retrySec };
    }
    prev.push(ahora);
    _ipEmailRateLimitMap.set(ip, prev);
    return { permitido: true, retryAfterSeconds: 0 };
}

function _resetRateLimitParaTests() {
    _ipEmailRateLimitMap.clear();
}

function hashearOtp(codigo, salt) {
    return crypto.scryptSync(String(codigo || ''), String(salt || ''), 32).toString('hex');
}

function verificarOtpHash(codigo, salt, expectedHex) {
    try {
        if (!codigo || !salt || !expectedHex) return false;
        const computed = crypto.scryptSync(String(codigo), String(salt), 32);
        const expected = Buffer.from(String(expectedHex), 'hex');
        if (computed.length !== expected.length) return false;
        return crypto.timingSafeEqual(computed, expected);
    } catch {
        return false;
    }
}

function enmascararTelefonoAR(telCanon) {
    const digits = String(telCanon || '').replace(/\D/g, '');
    if (digits.length < 10) return '••••';
    const local10 = digits.slice(-10);
    const last4 = local10.slice(-4);
    if (local10.startsWith('11')) {
        return `+54 9 11 ••••-${last4}`;
    }
    const area = local10.slice(0, 3);
    return `+54 9 ${area} •••-${last4}`;
}

async function asegurarEsquemaWebConsultas(dbPool = defaultPool) {
    if (_esquemaAsegurado) return;
    if (_promesaEsquema) return _promesaEsquema;

    _promesaEsquema = (async () => {
        await dbPool.query(`
            CREATE TABLE IF NOT EXISTS public.web_consultas_contacto (
                id BIGSERIAL PRIMARY KEY,
                codigo_consulta VARCHAR(32) UNIQUE NOT NULL,
                canal_preferido VARCHAR(20) NOT NULL DEFAULT 'whatsapp',
                perfil VARCHAR(40) NOT NULL DEFAULT 'mayorista',
                pagina_origen VARCHAR(120),
                origen_cta VARCHAR(80),
                articulo_referencia VARCHAR(200),
                nombre VARCHAR(160) NOT NULL,
                telefono_raw VARCHAR(60),
                telefono_canonico VARCHAR(30),
                email VARCHAR(180),
                mensaje TEXT NOT NULL,
                crm_registrado BOOLEAN NOT NULL DEFAULT FALSE,
                crm_categoria VARCHAR(40),
                estado_entrega_wa VARCHAR(30) NOT NULL DEFAULT 'PENDIENTE',
                estado_entrega_email VARCHAR(30) NOT NULL DEFAULT 'PENDIENTE',
                estado_gestion VARCHAR(20) NOT NULL DEFAULT 'PENDIENTE',
                atendido_at TIMESTAMPTZ,
                atendido_por VARCHAR(80),
                ultima_respuesta_at TIMESTAMPTZ,
                ultima_respuesta_canal VARCHAR(20),
                notas_internas TEXT,
                estado_verificacion VARCHAR(30) NOT NULL DEFAULT 'VERIFICADO',
                otp_hash VARCHAR(180),
                otp_salt VARCHAR(64),
                otp_expires_at TIMESTAMPTZ,
                otp_intentos INTEGER NOT NULL DEFAULT 0,
                otp_envios_count INTEGER NOT NULL DEFAULT 0,
                otp_ultimo_envio_at TIMESTAMPTZ,
                otp_verificado_at TIMESTAMPTZ,
                meta_wamid VARCHAR(140),
                ip_origen VARCHAR(80),
                user_agent VARCHAR(280),
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );

            ALTER TABLE public.web_consultas_contacto
                ADD COLUMN IF NOT EXISTS estado_gestion VARCHAR(20) NOT NULL DEFAULT 'PENDIENTE',
                ADD COLUMN IF NOT EXISTS atendido_at TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS atendido_por VARCHAR(80),
                ADD COLUMN IF NOT EXISTS ultima_respuesta_at TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS ultima_respuesta_canal VARCHAR(20),
                ADD COLUMN IF NOT EXISTS notas_internas TEXT,
                ADD COLUMN IF NOT EXISTS estado_verificacion VARCHAR(30) NOT NULL DEFAULT 'VERIFICADO',
                ADD COLUMN IF NOT EXISTS otp_hash VARCHAR(180),
                ADD COLUMN IF NOT EXISTS otp_salt VARCHAR(64),
                ADD COLUMN IF NOT EXISTS otp_expires_at TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS otp_intentos INTEGER NOT NULL DEFAULT 0,
                ADD COLUMN IF NOT EXISTS otp_envios_count INTEGER NOT NULL DEFAULT 0,
                ADD COLUMN IF NOT EXISTS otp_ultimo_envio_at TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS otp_verificado_at TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS meta_wamid VARCHAR(140);

            CREATE INDEX IF NOT EXISTS idx_web_consultas_contacto_created
                ON public.web_consultas_contacto (created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_web_consultas_gestion_created
                ON public.web_consultas_contacto (estado_gestion, created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_web_consultas_contacto_perfil_created
                ON public.web_consultas_contacto (perfil, created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_web_consultas_otp_tel_created
                ON public.web_consultas_contacto (telefono_canonico, created_at DESC)
                WHERE telefono_canonico IS NOT NULL;

            CREATE INDEX IF NOT EXISTS idx_web_consultas_otp_ip_created
                ON public.web_consultas_contacto (ip_origen, created_at DESC);

            CREATE TABLE IF NOT EXISTS public.web_contacto_otp_eventos (
                id BIGSERIAL PRIMARY KEY,
                consulta_id BIGINT REFERENCES public.web_consultas_contacto(id) ON DELETE SET NULL,
                telefono_canonico VARCHAR(30) NOT NULL,
                ip_origen VARCHAR(80) NOT NULL,
                simulated_lab BOOLEAN NOT NULL DEFAULT FALSE,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );

            CREATE INDEX IF NOT EXISTS idx_web_contacto_otp_ev_tel
                ON public.web_contacto_otp_eventos (telefono_canonico, created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_web_contacto_otp_ev_ip
                ON public.web_contacto_otp_eventos (ip_origen, created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_web_contacto_otp_ev_created
                ON public.web_contacto_otp_eventos (created_at DESC);
        `);
        _esquemaAsegurado = true;
    })().catch((err) => {
        _promesaEsquema = null;
        throw err;
    });

    return _promesaEsquema;
}

function normalizarPerfil(raw) {
    const clean = String(raw || '').trim().toLowerCase();
    if (PERFILES_VALIDOS[clean]) return PERFILES_VALIDOS[clean];
    if (clean.includes('emprend') || clean.includes('tienda')) return PERFILES_VALIDOS.emprender;
    if (clean.includes('compr') || clean.includes('minor')) return PERFILES_VALIDOS.minorista;
    if (clean.includes('produc') || clean.includes('pool')) return PERFILES_VALIDOS.productores;
    return PERFILES_VALIDOS.mayorista;
}

function generarCodigoConsulta() {
    const now = new Date();
    const ymd = now.toISOString().slice(0, 10).replace(/-/g, '');
    const rnd = crypto.randomBytes(2).toString('hex').toUpperCase();
    return `WEB-${ymd}-${rnd}`;
}

function construirTextoCrm({ codigoConsulta, perfilInfo, paginaOrigen, articuloRef, mensaje, emailClean, canalPreferido, verificadoOtp = false }) {
    const rutaLabel = paginaOrigen || perfilInfo.rutaDefault;
    const tagVerif = verificadoOtp ? '✅ [WhatsApp verificado OTP] ' : '';
    const partes = [];
    if (perfilInfo.key === 'emprender') {
        partes.push(`${tagVerif}[Consulta web lamdaser.com/emprender · ${codigoConsulta}] Quiero abrir mi propia tienda online de alimentos saludables.`);
    } else if (perfilInfo.key === 'productores') {
        partes.push(`${tagVerif}[Consulta web lamdaser.com/productores · ${codigoConsulta}] Productor / proveedor interesado en distribución directa o Pool Mayorista.`);
    } else if (perfilInfo.key === 'minorista') {
        partes.push(`${tagVerif}[Consulta web lamdaser.com/comprar · ${codigoConsulta}] Consulta por compra minorista / consumo personal.`);
    } else {
        partes.push(`${tagVerif}[Consulta web lamdaser.com${rutaLabel === '/' ? '' : rutaLabel} · ${codigoConsulta}] Consulta por abastecimiento mayorista (B2B).`);
    }
    if (articuloRef) partes.push(`Artículo: ${articuloRef}`);
    if (canalPreferido === 'email') partes.push(`(Prefiere respuesta por Email${emailClean ? `: ${emailClean}` : ''})`);
    partes.push(`Mensaje: ${mensaje}`);
    return partes.join('\n');
}

function escHtml(raw) {
    return String(raw || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function construirHtmlEmailInterno({ codigoConsulta, canalPreferido, perfilInfo, paginaOrigen, origenCta, articuloRef, nombre, telCanon, emailClean, mensaje, crmCategoria, verificadoOtp = false }) {
    return `
    <div style="font-family:Segoe UI,Arial,sans-serif;max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
        <div style="background:#82467E;color:#ffffff;padding:16px 22px;">
            <div style="font-size:12px;opacity:.88;letter-spacing:.04em;text-transform:uppercase;">Nueva consulta web · ${escHtml(codigoConsulta)}${verificadoOtp ? ' · WhatsApp verificado ✓' : ''}</div>
            <div style="font-size:18px;font-weight:700;margin-top:4px;">${escHtml(perfilInfo.label)}</div>
        </div>
        <div style="padding:20px 22px;color:#1e293b;font-size:14px;line-height:1.6;">
            <table style="width:100%;border-collapse:collapse;font-size:13.5px;margin-bottom:14px;">
                <tr><td style="padding:5px 0;color:#64748b;width:140px;">Nombre:</td><td style="padding:5px 0;font-weight:700;">${escHtml(nombre)}</td></tr>
                <tr><td style="padding:5px 0;color:#64748b;">Canal elegido:</td><td style="padding:5px 0;">${canalPreferido === 'email' ? 'Email' : (verificadoOtp ? 'WhatsApp (verificado por OTP ✓)' : 'WhatsApp')}</td></tr>
                ${telCanon ? `<tr><td style="padding:5px 0;color:#64748b;">WhatsApp:</td><td style="padding:5px 0;font-weight:700;">+${escHtml(telCanon)}</td></tr>` : ''}
                ${emailClean ? `<tr><td style="padding:5px 0;color:#64748b;">Email:</td><td style="padding:5px 0;">${escHtml(emailClean)}</td></tr>` : ''}
                <tr><td style="padding:5px 0;color:#64748b;">Página / CTA:</td><td style="padding:5px 0;">${escHtml(paginaOrigen || perfilInfo.rutaDefault)}${origenCta ? ` (${escHtml(origenCta)})` : ''}</td></tr>
                ${articuloRef ? `<tr><td style="padding:5px 0;color:#64748b;">Artículo:</td><td style="padding:5px 0;">${escHtml(articuloRef)}</td></tr>` : ''}
                ${crmCategoria ? `<tr><td style="padding:5px 0;color:#64748b;">Clasificación CRM:</td><td style="padding:5px 0;font-weight:700;color:#0f766e;">${escHtml(crmCategoria)}</td></tr>` : ''}
            </table>
            <div style="background:#f8fafc;border:1px solid #cbd5e1;border-left:4px solid #82467E;border-radius:6px;padding:12px 14px;white-space:pre-wrap;">${escHtml(mensaje)}</div>
            ${emailClean ? `<p style="margin:14px 0 0;font-size:12.5px;color:#475569;">Podés responder directamente este correo (<code>Reply-To</code> configurado a <strong>${escHtml(emailClean)}</strong>).</p>` : ''}
        </div>
    </div>`;
}

function esAlertaWaPersonalActiva() {
    return String(process.env.WEB_CONTACTO_ALERTA_WA_PERSONAL || '').trim().toLowerCase() === 'true';
}

function esAlertaEmailInternoActiva() {
    return String(process.env.WEB_CONTACTO_ALERTA_EMAIL || 'true').trim().toLowerCase() !== 'false';
}

function detectarHoneypotWeb(payload = {}) {
    const campos = ['lamda_hp_x9k2', 'empresa_url_honeypot', 'website'];
    for (const campo of campos) {
        if (String(payload[campo] || '').trim()) {
            return { disparado: true, campo };
        }
    }
    return { disparado: false, campo: null };
}

async function despacharAlertasInternasAsync({
    dbPool,
    consultaId,
    codigoConsulta,
    canalPreferido,
    perfilInfo,
    paginaOrigen,
    origenCta,
    articuloRef,
    nombre,
    telCanon,
    emailClean,
    mensaje,
    crmCategoria,
    verificadoOtp = false
}) {
    const estado = { wa: 'DESACTIVADO', email: 'DESACTIVADO' };

    if (esAlertaWaPersonalActiva()) {
        const textoWaInterno = [
            `🌐 *Nueva consulta web* (${codigoConsulta})${verificadoOtp ? ' · ✅ WA verificado' : ''}`,
            `• Perfil: ${perfilInfo.label}`,
            `• Prefiere respuesta por: ${canalPreferido === 'email' ? 'Email' : 'WhatsApp'}`,
            `• Nombre: ${nombre}`,
            telCanon ? `• WhatsApp: +${telCanon}` : null,
            emailClean ? `• Email: ${emailClean}` : null,
            `• Origen: ${paginaOrigen || perfilInfo.rutaDefault}${origenCta ? ` (${origenCta})` : ''}`,
            articuloRef ? `• Artículo: ${articuloRef}` : null,
            crmCategoria ? `• CRM: ${crmCategoria}` : null,
            `• Mensaje: ${mensaje}`
        ].filter(Boolean).join('\n');

        try {
            const waRes = await despacharMensajeWhatsappSeguro({
                telefonoCanonico: WHATSAPP_OPERATIVO_INTERNO,
                mensajeTexto: textoWaInterno
            });
            estado.wa = waRes?.simulated ? 'SIMULADO_LAB' : (waRes?.ok ? 'ENVIADO' : 'ERROR');
        } catch (waErr) {
            console.warn(`[WEB-CONTACTO] Aviso WA interno (${codigoConsulta}):`, waErr.message);
            estado.wa = 'ERROR';
        }
    }

    if (esAlertaEmailInternoActiva()) {
        try {
            const { enviarEmail } = require('../../facturacion/services/emailService');
            const mailRes = await enviarEmail({
                to: EMAIL_OPERATIVO_INTERNO,
                subject: `[Web LAMDA ${codigoConsulta}]${verificadoOtp ? ' [WA Verificado]' : ''} ${perfilInfo.label} — ${nombre}`,
                htmlBody: construirHtmlEmailInterno({
                    codigoConsulta,
                    canalPreferido,
                    perfilInfo,
                    paginaOrigen,
                    origenCta,
                    articuloRef,
                    nombre,
                    telCanon,
                    emailClean,
                    mensaje,
                    crmCategoria,
                    verificadoOtp
                }),
                fromName: 'LAMDA · Consulta Web',
                replyTo: emailClean || null
            });
            estado.email = mailRes?.simulated ? 'SIMULADO_LAB' : (mailRes?.success ? 'ENVIADO' : 'ERROR');
        } catch (mailErr) {
            console.warn(`[WEB-CONTACTO] Aviso Email interno (${codigoConsulta}):`, mailErr.message);
            estado.email = 'ERROR';
        }
    }

    try {
        await dbPool.query(
            `UPDATE public.web_consultas_contacto
             SET estado_entrega_wa = $1,
                 estado_entrega_email = $2
             WHERE id = $3`,
            [estado.wa, estado.email, consultaId]
        );
    } catch (updErr) {
        console.warn(`[WEB-CONTACTO] Error actualizando estados outbox (${codigoConsulta}):`, updErr.message);
    }

    return estado;
}

/**
 * Verifica todas las cuotas persistentes anti-abuso para envío de OTP por Meta Cloud API.
 */
async function verificarCuotasOtp({ dbPool, telCanon, ipLimpia, _testOverrideMaxGlobal = null }) {
    const cfg = obtenerConfigWebContactoOtp();
    const maxGlobal = Number(_testOverrideMaxGlobal != null ? _testOverrideMaxGlobal : cfg.maxDiaWeb);

    // 1. Cooldown + cuotas por teléfono destino
    const telRes = await dbPool.query(
        `SELECT
            COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour')::int AS cnt_1h,
            COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours')::int AS cnt_24h,
            EXTRACT(EPOCH FROM (NOW() - MAX(created_at)))::int AS segs_ultimo
         FROM public.web_contacto_otp_eventos
         WHERE telefono_canonico = $1`,
        [telCanon]
    );
    const tRow = telRes.rows[0] || {};
    if (tRow.segs_ultimo !== null && tRow.segs_ultimo !== undefined && tRow.segs_ultimo < OTP_COOLDOWN_SEGUNDOS) {
        const espera = OTP_COOLDOWN_SEGUNDOS - tRow.segs_ultimo;
        throw crearHttpError(
            429,
            `Esperá ${espera} segundos antes de pedir otro código para ese WhatsApp.`,
            { code: 'OTP_COOLDOWN', retryAfterSeconds: espera }
        );
    }
    if ((tRow.cnt_1h || 0) >= OTP_MAX_TEL_HORA) {
        throw crearHttpError(
            429,
            'Ya enviamos el máximo de códigos recientes a este número. Probá nuevamente más tarde, escribinos por Email o abrí WhatsApp directamente.',
            { code: 'OTP_CUOTA_TEL_HORA', fallback_sugerido: true }
        );
    }
    if ((tRow.cnt_24h || 0) >= OTP_MAX_TEL_24H) {
        throw crearHttpError(
            429,
            'Alcanzaste el límite diario de códigos para este número. Podés enviarnos tu consulta por Email o abrir WhatsApp directamente.',
            { code: 'OTP_CUOTA_TEL_DIA', fallback_sugerido: true }
        );
    }

    // 2. Cuotas por IP
    const ipRes = await dbPool.query(
        `SELECT
            COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '15 minutes')::int AS cnt_15m,
            COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours')::int AS cnt_24h
         FROM public.web_contacto_otp_eventos
         WHERE ip_origen = $1`,
        [ipLimpia]
    );
    const iRow = ipRes.rows[0] || {};
    if ((iRow.cnt_15m || 0) >= OTP_MAX_IP_15M) {
        throw crearHttpError(
            429,
            'Realizaste demasiados intentos seguidos desde tu conexión. Esperá unos minutos, usá Email o abrí WhatsApp directamente.',
            { code: 'OTP_CUOTA_IP_15M', fallback_sugerido: true }
        );
    }
    if ((iRow.cnt_24h || 0) >= OTP_MAX_IP_24H) {
        throw crearHttpError(
            429,
            'Alcanzaste el límite diario de códigos desde tu conexión. Podés enviarnos tu consulta por Email o abrir WhatsApp directamente.',
            { code: 'OTP_CUOTA_IP_DIA', fallback_sugerido: true }
        );
    }

    // 3. Tope diario global (solo envíos reales no simulados, salvo override explícito en test)
    const esLab = esModoLaboratorioMetaOtp();
    const evaluarGlobal = !esLab || _testOverrideMaxGlobal != null;
    if (evaluarGlobal) {
        const gRes = await dbPool.query(
            `SELECT COUNT(*)::int AS cnt_global
             FROM public.web_contacto_otp_eventos
             WHERE created_at > NOW() - INTERVAL '24 hours'
               AND ($1::boolean OR simulated_lab = FALSE)`,
            [Boolean(_testOverrideMaxGlobal != null)]
        );
        const cntGlobal = gRes.rows[0]?.cnt_global || 0;
        if (cntGlobal >= maxGlobal) {
            throw crearHttpError(
                503,
                'El envío automático de códigos está temporalmente saturado. Podés enviarnos tu consulta por Email o abrir WhatsApp directamente.',
                { code: 'OTP_TOPE_DIARIO', fallback_sugerido: true }
            );
        }
    }
}

/**
 * Paso 1 WhatsApp: valida datos, aplica anti-abuso, guarda PENDIENTE_OTP (NO toca CRM)
 * y envía código de 4 dígitos mediante el chip oficial de Meta (+54 9 221 536-1147).
 */
async function iniciarConsultaWhatsappConOtp({
    dbPool = defaultPool,
    payload = {},
    ipOrigen = '',
    userAgent = '',
    _testForceMetaError = false,
    _testOverrideMaxGlobal = null
}) {
    await asegurarEsquemaWebConsultas(dbPool);

    // 1. Honeypot anti-spam
    const hp = detectarHoneypotWeb(payload);
    if (hp.disparado) {
        console.warn('[WEB-CONTACTO] Honeypot disparado:', { campo: hp.campo, ip: limpiarIp(ipOrigen), perfil: payload.perfil || '' });
        return {
            success: true,
            requiere_otp: false,
            codigo_consulta: 'WEB-OK',
            mensaje_confirmacion: 'Recibimos tu consulta. Te respondemos a la brevedad.'
        };
    }

    // 2. Tiempo mínimo de llenado
    if (payload.elapsed_ms !== undefined && payload.elapsed_ms !== null && payload.elapsed_ms !== '') {
        const elapsed = Number(payload.elapsed_ms);
        if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < 1200) {
            throw crearHttpError(400, 'Por favor revisá tu consulta y volvé a enviarla en unos segundos.');
        }
    }

    const perfilInfo = normalizarPerfil(payload.perfil || 'mayorista');
    const paginaOrigen = String(payload.pagina_origen || perfilInfo.rutaDefault).trim().slice(0, 120);
    const origenCta = String(payload.origen_cta || '').trim().slice(0, 80) || null;
    const articuloRef = String(payload.articulo_referencia || '').trim().slice(0, 200) || null;

    const nombre = String(payload.nombre || '').trim().slice(0, 160);
    if (nombre.length < 2) {
        throw crearHttpError(400, 'Ingresá tu nombre para que podamos responderte.');
    }

    const mensaje = String(payload.mensaje || '').trim().slice(0, 1500);
    if (mensaje.length < 5) {
        throw crearHttpError(400, 'Contanos brevemente tu consulta (al menos 5 caracteres).');
    }

    const telefonoRaw = String(payload.telefono || payload.whatsapp || '').trim().slice(0, 60);
    const telCanon = normalizarTelefonoCanonicoAR(telefonoRaw);
    if (!telCanon || telCanon.length < 12) {
        throw crearHttpError(400, 'Ingresá un celular válido de 10 dígitos (sin 0 ni 15). Ej: 221 555-1234.');
    }

    const emailClean = sanitizarEmailReal(payload.email || '');
    const ipLimpia = limpiarIp(ipOrigen);

    // 3. Cuotas anti-abuso persistentes
    await verificarCuotasOtp({ dbPool, telCanon, ipLimpia, _testOverrideMaxGlobal });

    // 4. Generar OTP de 4 dígitos + hash scrypt (nunca texto plano en BD)
    const codigoConsulta = generarCodigoConsulta();
    const codigoOtp = String(crypto.randomInt(1000, 10000));
    const salt = crypto.randomBytes(16).toString('hex');
    const otpHash = hashearOtp(codigoOtp, salt);
    const expiresAt = new Date(Date.now() + OTP_TTL_SEGUNDOS * 1000);

    // 5. Persistir en estado PENDIENTE_OTP (NO ingresa al CRM ni dispara alertas internas)
    const insRes = await dbPool.query(
        `INSERT INTO public.web_consultas_contacto (
            codigo_consulta, canal_preferido, perfil, pagina_origen, origen_cta,
            articulo_referencia, nombre, telefono_raw, telefono_canonico, email,
            mensaje, crm_registrado, estado_entrega_wa, estado_entrega_email,
            estado_verificacion, otp_hash, otp_salt, otp_expires_at,
            otp_intentos, otp_envios_count, otp_ultimo_envio_at,
            ip_origen, user_agent
        ) VALUES (
            $1, 'whatsapp', $2, $3, $4,
            $5, $6, $7, $8, $9,
            $10, FALSE, 'PENDIENTE_OTP', 'PENDIENTE_OTP',
            'PENDIENTE_OTP', $11, $12, $13,
            0, 0, NULL,
            $14, $15
        ) RETURNING id`,
        [
            codigoConsulta,
            perfilInfo.key,
            paginaOrigen,
            origenCta,
            articuloRef,
            nombre,
            telefonoRaw,
            telCanon,
            emailClean || null,
            mensaje,
            otpHash,
            salt,
            expiresAt,
            ipLimpia,
            String(userAgent || '').slice(0, 280)
        ]
    );
    const consultaId = insRes.rows[0].id;

    // 6. Enviar OTP por chip dedicado Meta (+54 9 221 536-1147) usando otp_acceso_tienda_v1
    const metaRes = await despacharOtpPlantillaMeta({
        toWa: telCanon,
        codigo: codigoOtp,
        scope: 'web_contacto',
        _testForceMetaError
    });

    if (!metaRes.ok) {
        await dbPool.query(
            `UPDATE public.web_consultas_contacto
             SET estado_verificacion = 'ERROR_ENVIO_OTP',
                 otp_hash = NULL,
                 otp_salt = NULL
             WHERE id = $1`,
            [consultaId]
        ).catch(() => {});
        throw crearHttpError(
            503,
            'No pudimos enviar el código por WhatsApp en este momento. Podés enviarnos tu consulta por Email o abrir WhatsApp directamente.',
            { code: metaRes.code || 'META_OTP_ERROR', fallback_sugerido: true }
        );
    }

    // 7. Registrar evento de cuota y actualizar metadata de la consulta
    await dbPool.query(
        `INSERT INTO public.web_contacto_otp_eventos (consulta_id, telefono_canonico, ip_origen, simulated_lab)
         VALUES ($1, $2, $3, $4)`,
        [consultaId, telCanon, ipLimpia, Boolean(metaRes.simulated_lab)]
    );
    await dbPool.query(
        `UPDATE public.web_consultas_contacto
         SET otp_envios_count = 1,
             otp_ultimo_envio_at = NOW(),
             meta_wamid = $1
         WHERE id = $2`,
        [metaRes.message_id || null, consultaId]
    );

    return {
        success: true,
        requiere_otp: true,
        codigo_consulta: codigoConsulta,
        telefono_mascara: enmascararTelefonoAR(telCanon),
        ttl_segundos: OTP_TTL_SEGUNDOS,
        cooldown_segundos: OTP_COOLDOWN_SEGUNDOS,
        simulated_lab: Boolean(metaRes.simulated_lab)
    };
}

/**
 * Reenvío de código OTP (renueva hash/salt, reinicia intentos y extiende TTL 5 min).
 */
async function reenviarOtpConsultaWeb({
    dbPool = defaultPool,
    codigoConsulta,
    ipOrigen = '',
    _testForceMetaError = false,
    _testOverrideMaxGlobal = null
}) {
    await asegurarEsquemaWebConsultas(dbPool);

    const codRef = String(codigoConsulta || '').trim().toUpperCase();
    if (!codRef) {
        throw crearHttpError(400, 'Referencia de consulta requerida.');
    }

    const res = await dbPool.query(
        `SELECT * FROM public.web_consultas_contacto WHERE codigo_consulta = $1 LIMIT 1`,
        [codRef]
    );
    if (res.rowCount === 0) {
        throw crearHttpError(404, 'No encontramos la consulta pendiente.');
    }
    const row = res.rows[0];
    if (row.estado_verificacion === 'VERIFICADO') {
        return {
            success: true,
            ya_verificado: true,
            codigo_consulta: row.codigo_consulta
        };
    }
    if (!row.telefono_canonico) {
        throw crearHttpError(400, 'La consulta no posee un número de WhatsApp válido.');
    }

    const ipLimpia = limpiarIp(ipOrigen || row.ip_origen);
    await verificarCuotasOtp({ dbPool, telCanon: row.telefono_canonico, ipLimpia, _testOverrideMaxGlobal });

    const nuevoCodigo = String(crypto.randomInt(1000, 10000));
    const nuevoSalt = crypto.randomBytes(16).toString('hex');
    const nuevoHash = hashearOtp(nuevoCodigo, nuevoSalt);
    const nuevoExp = new Date(Date.now() + OTP_TTL_SEGUNDOS * 1000);

    const metaRes = await despacharOtpPlantillaMeta({
        toWa: row.telefono_canonico,
        codigo: nuevoCodigo,
        scope: 'web_contacto',
        _testForceMetaError
    });
    if (!metaRes.ok) {
        throw crearHttpError(
            503,
            'No pudimos reenviar el código en este momento. Podés enviarnos tu consulta por Email o abrir WhatsApp directamente.',
            { code: metaRes.code || 'META_OTP_ERROR', fallback_sugerido: true }
        );
    }

    await dbPool.query(
        `INSERT INTO public.web_contacto_otp_eventos (consulta_id, telefono_canonico, ip_origen, simulated_lab)
         VALUES ($1, $2, $3, $4)`,
        [row.id, row.telefono_canonico, ipLimpia, Boolean(metaRes.simulated_lab)]
    );
    await dbPool.query(
        `UPDATE public.web_consultas_contacto
         SET estado_verificacion = 'PENDIENTE_OTP',
             otp_hash = $1,
             otp_salt = $2,
             otp_expires_at = $3,
             otp_intentos = 0,
             otp_envios_count = COALESCE(otp_envios_count, 0) + 1,
             otp_ultimo_envio_at = NOW(),
             meta_wamid = $4
         WHERE id = $5`,
        [nuevoHash, nuevoSalt, nuevoExp, metaRes.message_id || null, row.id]
    );

    return {
        success: true,
        codigo_consulta: row.codigo_consulta,
        telefono_mascara: enmascararTelefonoAR(row.telefono_canonico),
        ttl_segundos: OTP_TTL_SEGUNDOS,
        cooldown_segundos: OTP_COOLDOWN_SEGUNDOS,
        simulated_lab: Boolean(metaRes.simulated_lab)
    };
}

/**
 * Paso 2 WhatsApp: verifica el código de 4 dígitos, marca VERIFICADO,
 * ingresa limpio al CRM y dispara alertas internas en 2do plano.
 */
async function confirmarOtpConsultaWeb({
    dbPool = defaultPool,
    codigoConsulta,
    codigo,
    esperarDespachoInterno = false
}) {
    await asegurarEsquemaWebConsultas(dbPool);

    const codRef = String(codigoConsulta || '').trim().toUpperCase();
    const codOtp = String(codigo || '').replace(/\D/g, '').trim();

    if (!codRef) {
        throw crearHttpError(400, 'Referencia de consulta requerida.');
    }
    if (!/^\d{4}$/.test(codOtp)) {
        throw crearHttpError(400, 'Ingresá los 4 números del código que te enviamos por WhatsApp.');
    }

    const res = await dbPool.query(
        `SELECT * FROM public.web_consultas_contacto WHERE codigo_consulta = $1 LIMIT 1`,
        [codRef]
    );
    if (res.rowCount === 0) {
        throw crearHttpError(404, 'No encontramos esa consulta. Volvé a intentarlo desde el formulario.');
    }
    const row = res.rows[0];

    if (row.estado_verificacion === 'VERIFICADO') {
        return {
            success: true,
            verificado: true,
            ya_verificado: true,
            codigo_consulta: row.codigo_consulta,
            crm_registrado: Boolean(row.crm_registrado),
            crm_categoria: row.crm_categoria || null,
            mensaje_confirmacion: `Tu consulta (${row.codigo_consulta}) ya fue verificada. Te respondemos a la brevedad.`
        };
    }

    if ((row.otp_intentos || 0) >= OTP_MAX_INTENTOS) {
        throw crearHttpError(
            429,
            'Superaste el máximo de intentos para este código. Tocá "Reenviar código" para recibir uno nuevo.',
            { code: 'OTP_MAX_INTENTOS' }
        );
    }

    if (!row.otp_expires_at || new Date(row.otp_expires_at).getTime() < Date.now()) {
        await dbPool.query(
            `UPDATE public.web_consultas_contacto SET estado_verificacion = 'EXPIRADO' WHERE id = $1`,
            [row.id]
        ).catch(() => {});
        throw crearHttpError(
            410,
            'El código venció. Tocá "Reenviar código" para recibir uno nuevo.',
            { code: 'OTP_EXPIRADO' }
        );
    }

    const match = verificarOtpHash(codOtp, row.otp_salt, row.otp_hash);
    if (!match) {
        const nuevosIntentos = (row.otp_intentos || 0) + 1;
        await dbPool.query(
            `UPDATE public.web_consultas_contacto SET otp_intentos = $1 WHERE id = $2`,
            [nuevosIntentos, row.id]
        );
        const restantes = Math.max(0, OTP_MAX_INTENTOS - nuevosIntentos);
        if (restantes === 0) {
            throw crearHttpError(
                429,
                'Código incorrecto. Agotaste los intentos disponibles; tocá "Reenviar código" para recibir uno nuevo.',
                { code: 'OTP_MAX_INTENTOS' }
            );
        }
        throw crearHttpError(
            400,
            `El código no coincide. Te ${restantes === 1 ? 'queda 1 intento' : `quedan ${restantes} intentos`}.`,
            { code: 'OTP_INCORRECTO', intentos_restantes: restantes }
        );
    }

    // Marcar VERIFICADO y limpiar hash/salt
    await dbPool.query(
        `UPDATE public.web_consultas_contacto
         SET estado_verificacion = 'VERIFICADO',
             otp_verificado_at = NOW(),
             otp_hash = NULL,
             otp_salt = NULL,
             estado_entrega_wa = 'PENDIENTE',
             estado_entrega_email = 'PENDIENTE'
         WHERE id = $1`,
        [row.id]
    );

    const perfilInfo = normalizarPerfil(row.perfil);
    let crmRegistrado = false;
    let crmCategoria = null;

    if (row.telefono_canonico && row.telefono_canonico.length >= 10) {
        const cuerpoCrm = construirTextoCrm({
            codigoConsulta: row.codigo_consulta,
            perfilInfo,
            paginaOrigen: row.pagina_origen,
            articuloRef: row.articulo_referencia,
            mensaje: row.mensaje,
            emailClean: row.email,
            canalPreferido: 'whatsapp',
            verificadoOtp: true
        });
        try {
            await crmWhatsappDb.registrarMensajeWhatsapp({
                msgId: `web_${row.codigo_consulta}_${Date.now()}`,
                chatId: `${row.telefono_canonico}@c.us`,
                telefono: row.telefono_canonico,
                pushname: row.nombre,
                fromMe: false,
                cuerpo: cuerpoCrm,
                tipoMensaje: 'chat',
                ack: 1,
                origenEnvio: 'web_lamdaser_modal_verificado'
            });
            crmRegistrado = true;
            const catRes = await dbPool.query(
                `SELECT categoria_contacto FROM public.crm_whatsapp_chats WHERE telefono_normalizado = $1 ORDER BY updated_at DESC LIMIT 1`,
                [row.telefono_canonico]
            );
            crmCategoria = catRes.rows[0]?.categoria_contacto || null;
        } catch (crmErr) {
            console.warn(`[WEB-CONTACTO] No se pudo ingresar en CRM (${row.codigo_consulta}):`, crmErr.message);
        }

        await dbPool.query(
            `UPDATE public.web_consultas_contacto
             SET crm_registrado = $1,
                 crm_categoria = $2
             WHERE id = $3`,
            [crmRegistrado, crmCategoria, row.id]
        ).catch(() => {});
    }

    const despachoPromise = despacharAlertasInternasAsync({
        dbPool,
        consultaId: row.id,
        codigoConsulta: row.codigo_consulta,
        canalPreferido: 'whatsapp',
        perfilInfo,
        paginaOrigen: row.pagina_origen,
        origenCta: row.origen_cta,
        articuloRef: row.articulo_referencia,
        nombre: row.nombre,
        telCanon: row.telefono_canonico,
        emailClean: row.email,
        mensaje: row.mensaje,
        crmCategoria,
        verificadoOtp: true
    });

    let despachoEstados = null;
    if (esperarDespachoInterno) {
        despachoEstados = await despachoPromise;
    } else {
        despachoPromise.catch(() => {});
    }

    return {
        success: true,
        verificado: true,
        codigo_consulta: row.codigo_consulta,
        canal_preferido: 'whatsapp',
        perfil: perfilInfo.key,
        crm_registrado: crmRegistrado,
        crm_categoria: crmCategoria,
        ...(esperarDespachoInterno ? { despacho: despachoEstados } : {}),
        mensaje_confirmacion: `¡WhatsApp verificado! Recibimos tu consulta (${row.codigo_consulta}) y te respondemos a la brevedad.`
    };
}

/**
 * Canal Email (1 paso directo, sin auto-respuesta al visitante).
 * Si alguien invoca este endpoint con canal_preferido === 'whatsapp', delega a
 * `iniciarConsultaWhatsappConOtp` para impedir bypass de la verificación OTP.
 */
async function registrarConsultaWebPublica({
    dbPool = defaultPool,
    payload = {},
    ipOrigen = '',
    userAgent = '',
    esperarDespachoInterno = false
}) {
    const canalRaw = String(payload.canal_preferido || payload.canal || 'whatsapp').trim().toLowerCase();
    if (canalRaw !== 'email') {
        return iniciarConsultaWhatsappConOtp({ dbPool, payload, ipOrigen, userAgent });
    }

    await asegurarEsquemaWebConsultas(dbPool);

    const hp = detectarHoneypotWeb(payload);
    if (hp.disparado) {
        console.warn('[WEB-CONTACTO] Honeypot disparado:', { campo: hp.campo, ip: limpiarIp(ipOrigen), perfil: payload.perfil || '' });
        return {
            success: true,
            codigo_consulta: 'WEB-OK',
            mensaje_confirmacion: 'Recibimos tu consulta. Te respondemos a la brevedad.'
        };
    }

    if (payload.elapsed_ms !== undefined && payload.elapsed_ms !== null && payload.elapsed_ms !== '') {
        const elapsed = Number(payload.elapsed_ms);
        if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < 1200) {
            throw crearHttpError(400, 'Por favor revisá tu consulta y volvé a enviarla en unos segundos.');
        }
    }

    const ipLimpia = limpiarIp(ipOrigen);
    const rl = verificarRateLimitEmailIp(ipLimpia);
    if (!rl.permitido) {
        throw crearHttpError(
            429,
            'Recibimos varias consultas seguidas desde tu conexión. Esperá unos minutos e intentá nuevamente.',
            { retryAfterSeconds: rl.retryAfterSeconds }
        );
    }

    const perfilInfo = normalizarPerfil(payload.perfil || 'mayorista');
    const paginaOrigen = String(payload.pagina_origen || perfilInfo.rutaDefault).trim().slice(0, 120);
    const origenCta = String(payload.origen_cta || '').trim().slice(0, 80) || null;
    const articuloRef = String(payload.articulo_referencia || '').trim().slice(0, 200) || null;

    const nombre = String(payload.nombre || '').trim().slice(0, 160);
    if (nombre.length < 2) {
        throw crearHttpError(400, 'Ingresá tu nombre para que podamos responderte.');
    }

    const mensaje = String(payload.mensaje || '').trim().slice(0, 1500);
    if (mensaje.length < 5) {
        throw crearHttpError(400, 'Contanos brevemente tu consulta (al menos 5 caracteres).');
    }

    const emailClean = sanitizarEmailReal(payload.email || '');
    if (!emailClean) {
        throw crearHttpError(400, 'Ingresá una dirección de correo electrónico válida.');
    }

    const codigoConsulta = generarCodigoConsulta();
    const insRes = await dbPool.query(
        `INSERT INTO public.web_consultas_contacto (
            codigo_consulta, canal_preferido, perfil, pagina_origen, origen_cta,
            articulo_referencia, nombre, telefono_raw, telefono_canonico, email,
            mensaje, estado_verificacion, ip_origen, user_agent
        ) VALUES ($1,'email',$2,$3,$4,$5,$6,NULL,NULL,$7,$8,'NO_APLICA',$9,$10)
        RETURNING id`,
        [
            codigoConsulta,
            perfilInfo.key,
            paginaOrigen,
            origenCta,
            articuloRef,
            nombre,
            emailClean,
            mensaje,
            ipLimpia,
            String(userAgent || '').slice(0, 280)
        ]
    );
    const consultaId = insRes.rows[0].id;

    const despachoPromise = despacharAlertasInternasAsync({
        dbPool,
        consultaId,
        codigoConsulta,
        canalPreferido: 'email',
        perfilInfo,
        paginaOrigen,
        origenCta,
        articuloRef,
        nombre,
        telCanon: '',
        emailClean,
        mensaje,
        crmCategoria: null,
        verificadoOtp: false
    });

    let despachoEstados = null;
    if (esperarDespachoInterno) {
        despachoEstados = await despachoPromise;
    } else {
        despachoPromise.catch(() => {});
    }

    return {
        success: true,
        codigo_consulta: codigoConsulta,
        canal_preferido: 'email',
        perfil: perfilInfo.key,
        crm_registrado: false,
        crm_categoria: null,
        ...(esperarDespachoInterno ? { despacho: despachoEstados } : {}),
        mensaje_confirmacion: `Recibimos tu consulta (${codigoConsulta}). Te respondemos a la brevedad.`
    };
}

module.exports = {
    WHATSAPP_OPERATIVO_INTERNO,
    EMAIL_OPERATIVO_INTERNO,
    OTP_TTL_SEGUNDOS,
    OTP_COOLDOWN_SEGUNDOS,
    OTP_MAX_INTENTOS,
    OTP_MAX_TEL_HORA,
    OTP_MAX_TEL_24H,
    OTP_MAX_IP_15M,
    OTP_MAX_IP_24H,
    asegurarEsquemaWebConsultas,
    esAlertaWaPersonalActiva,
    esAlertaEmailInternoActiva,
    detectarHoneypotWeb,
    enmascararTelefonoAR,
    iniciarConsultaWhatsappConOtp,
    reenviarOtpConsultaWeb,
    confirmarOtpConsultaWeb,
    registrarConsultaWebPublica,
    _resetRateLimitParaTests
};
