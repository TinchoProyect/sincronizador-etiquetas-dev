'use strict';

/**
 * Servicio público de consultas web desde lamdaser.com (/, /comprar, /emprender, /productores).
 *
 * Ambos canales (WhatsApp y Email) exigen verificación real en 2 pasos (código OTP de 4 dígitos)
 * con CERO auto-mensajes promocionales al visitante:
 *
 * A) Canal WhatsApp (Meta Cloud API — chip +54 9 221 536-1147, plantilla `otp_acceso_tienda_v1`):
 *    - Honeypot `lamda_hp_x9k2` + tiempo mínimo (>= 1200 ms) + cuotas persistentes en PostgreSQL
 *      (`web_contacto_otp_eventos`: cooldown 45s, 2/h y 3/24h por teléfono, 4/15m y 8/24h por IP real,
 *      tope diario global `META_WA_WEB_OTP_MAX_DIA`, default 80).
 *    - Estado inicial `PENDIENTE_OTP` con `otp_hash` (`scrypt` + `salt`, jamás texto plano), TTL 5 min.
 *    - Mientras esté pendiente, NO ingresa al CRM, NO aparece en Pizarra/Bandeja ni alerta.
 *
 * B) Canal Email (Gmail SMTP — `omitirLogoLamda: true`, liviano y rápido):
 *    - Validación previa `dns.resolveMx` (timeout 2.5 s) + filtro de dominios desechables/typos
 *      ANTES de tocar SMTP (cero rebotes hacia Gmail).
 *    - Cuotas persistentes en `web_contacto_otp_eventos` (cooldown 60s, 2/h y 3/24h por casilla,
 *      4/15m y 8/24h por IP real, tope diario global `EMAIL_WEB_CONTACTO_OTP_MAX_DIA`, default 50).
 *    - Estado inicial `PENDIENTE_OTP_EMAIL` con `otp_hash` (`scrypt` + `salt`), TTL 5 min.
 *    - Mientras esté pendiente, NO aparece en Pizarra/Bandeja ni dispara email de respaldo.
 *
 * C) Confirmación (`confirmarOtpConsultaWeb`):
 *    - Valida código con `crypto.timingSafeEqual` (máx 5 intentos, TTL 5 min).
 *    - Pasa a `VERIFICADO`, limpia `otp_hash`/`otp_salt`, ingresa en Pizarra y Bandeja (`RECIBIDOS`).
 *    - Si fue WhatsApp, registra en CRM (`PROSPECTO_NODO` en /emprender o `PROSPECTO` en el resto).
 *    - Alertas internas: WA personal APAGADO por defecto (`WEB_CONTACTO_ALERTA_WA_PERSONAL=false`),
 *      Email de respaldo a `miserrano75@gmail.com` ACTIVO por defecto (`WEB_CONTACTO_ALERTA_EMAIL=true`).
 */

const crypto = require('crypto');
const dns = require('dns');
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

const SUBGRUPOS_COMERCIALES_VALIDOS = {
    MAYORISTA_B2B: { key: 'MAYORISTA_B2B', label: 'Mayorista / Comercio', icon: '🏪' },
    EMPRENDER_NODO: { key: 'EMPRENDER_NODO', label: 'Emprendedor / Tienda Propia', icon: '🚀' },
    CONSUMIDOR_FINAL: { key: 'CONSUMIDOR_FINAL', label: 'Consumidor Final', icon: '🛍️' },
    PRODUCTOR_PROVEEDOR: { key: 'PRODUCTOR_PROVEEDOR', label: 'Productor / Proveedor / Pool', icon: '🌾' },
    CONSULTA_GENERAL: { key: 'CONSULTA_GENERAL', label: 'Consulta General / Otro', icon: '💬' },
    NO_CALIFICA: { key: 'NO_CALIFICA', label: 'Fuera de foco / Spam', icon: '🚫' }
};

function subgrupoDefaultDesdePerfil(perfil) {
    const p = String(perfil || '').trim().toLowerCase();
    if (p === 'emprender' || p.includes('emprend') || p.includes('tienda')) return 'EMPRENDER_NODO';
    if (p === 'minorista' || p.includes('compr') || p.includes('minor')) return 'CONSUMIDOR_FINAL';
    if (p === 'productores' || p.includes('produc') || p.includes('pool')) return 'PRODUCTOR_PROVEEDOR';
    return 'MAYORISTA_B2B';
}

function normalizarSubgrupoComercial(raw, fallbackPerfil = 'mayorista') {
    const key = String(raw || '').trim().toUpperCase();
    if (SUBGRUPOS_COMERCIALES_VALIDOS[key]) return key;
    return subgrupoDefaultDesdePerfil(fallbackPerfil);
}

// Constantes de seguridad OTP (persistidas en public.web_contacto_otp_eventos)
const OTP_TTL_SEGUNDOS = 300; // 5 min
const OTP_COOLDOWN_SEGUNDOS = 45; // WhatsApp
const OTP_EMAIL_COOLDOWN_SEGUNDOS = 60; // Email
const OTP_MAX_INTENTOS = 5;
const OTP_MAX_DEST_HORA = 2;
const OTP_MAX_DEST_24H = 3;
const OTP_MAX_IP_15M = 4;
const OTP_MAX_IP_24H = 8;

// Bloqueo de dominios desechables y typos obvios para proteger la reputación de Gmail SMTP
const DOMINIOS_EMAIL_BLOQUEADOS = new Set([
    'mailinator.com', 'guerrillamail.com', '10minutemail.com', 'yopmail.com',
    'tempmail.com', 'temp-mail.org', 'trashmail.com', 'sharklasers.com',
    'throwawaymail.com', 'getnada.com', 'dispostable.com', 'maildrop.cc',
    'gmial.com', 'gmal.com', 'gamil.com', 'gnail.com',
    'hotmal.com', 'hotmial.com', 'outlok.com', 'yaho.com'
]);

let _ultimoDespachoLabEmailOtp = null;
let _esquemaAsegurado = false;
let _promesaEsquema = null;

function crearHttpError(statusCode, message, extra = {}) {
    const err = new Error(message);
    err.statusCode = statusCode;
    Object.assign(err, extra);
    return err;
}

function limpiarIp(ipRaw) {
    const first = String(ipRaw || '').split(',')[0].trim().replace(/^::ffff:/i, '');
    return first.slice(0, 80) || 'unknown';
}

/**
 * Extrae la IP real del visitante detrás de Cloudflare / Nginx (`127.0.0.1` en `req.ip`).
 */
function extraerIpRealCliente(req) {
    if (!req) return 'unknown';
    const headers = req.headers || {};
    const candidatos = [
        headers['cf-connecting-ip'],
        headers['x-forwarded-for'],
        headers['x-real-ip'],
        req.ip,
        req.socket && req.socket.remoteAddress
    ];
    for (const c of candidatos) {
        const cleaned = limpiarIp(c);
        if (cleaned && cleaned !== 'unknown') return cleaned;
    }
    return 'unknown';
}

function _resetRateLimitParaTests() {
    // Cuotas 100% persistentes en PostgreSQL (public.web_contacto_otp_eventos).
}

function obtenerUltimoDespachoLabEmailOtp() {
    return _ultimoDespachoLabEmailOtp;
}

function limpiarUltimoDespachoLabEmailOtp() {
    _ultimoDespachoLabEmailOtp = null;
}

function obtenerConfigEmailWebOtp() {
    const habilitadoFlag = String(process.env.EMAIL_WEB_CONTACTO_OTP || '').trim().toLowerCase() === 'true';
    const maxDiaEmail = Math.max(1, Math.min(200, Math.round(Number(process.env.EMAIL_WEB_CONTACTO_OTP_MAX_DIA || 50) || 50)));
    const esLab = esModoLaboratorioMetaOtp();
    return {
        esLab,
        habilitadoFlag,
        habilitadoEmailOtp: Boolean(esLab || habilitadoFlag),
        maxDiaEmail
    };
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

function enmascararEmail(email) {
    const clean = String(email || '').trim().toLowerCase();
    const at = clean.indexOf('@');
    if (at <= 0) return '•••@•••';
    const user = clean.slice(0, at);
    const domain = clean.slice(at + 1);
    if (user.length <= 2) {
        return `${user[0]}•@${domain}`;
    }
    return `${user.slice(0, 2)}•••@${domain}`;
}

/**
 * Valida sintaxis, bloquea dominios desechables/typos obvios y verifica DNS MX (timeout 2.5 s)
 * antes de intentar despachar por Gmail SMTP.
 */
async function validarEmailConMx(emailRaw, { _testResolverMx = null } = {}) {
    const emailClean = sanitizarEmailReal(emailRaw || '');
    if (!emailClean || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailClean)) {
        throw crearHttpError(400, 'Ingresá una dirección de correo electrónico válida.');
    }

    const dominio = emailClean.split('@')[1].toLowerCase().trim();
    if (!dominio || DOMINIOS_EMAIL_BLOQUEADOS.has(dominio)) {
        throw crearHttpError(400, 'Revisá la dirección de correo: ese dominio parece tener un error o no está permitido.');
    }

    const resolver = _testResolverMx || ((dom) => dns.promises.resolveMx(dom));
    let timeoutId = null;
    try {
        const records = await Promise.race([
            resolver(dominio),
            new Promise((_, reject) => {
                timeoutId = setTimeout(() => {
                    const e = new Error('DNS MX timeout');
                    e.code = 'ETIMEOUT';
                    reject(e);
                }, 2500);
            })
        ]);
        if (!Array.isArray(records) || records.length === 0) {
            throw crearHttpError(400, 'Revisá la dirección de correo: ese dominio no parece recibir emails.');
        }
    } catch (err) {
        if (err && err.statusCode) throw err;
        const code = String(err?.code || '').toUpperCase();
        if (code === 'ENOTFOUND' || code === 'ENODATA' || code === 'EBADNAME' || code === 'EAI_NONAME') {
            throw crearHttpError(400, 'Revisá la dirección de correo: ese dominio no parece recibir emails.');
        }
        // En timeout/ESERVFAIL transitorio dejamos pasar para no frenar clientes legítimos por lag DNS
        console.warn(`[WEB-CONTACTO] Aviso DNS MX (${dominio}):`, code || err.message);
    } finally {
        if (timeoutId) clearTimeout(timeoutId);
    }

    return emailClean;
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
                subgrupo_comercial VARCHAR(40),
                calificado_manual BOOLEAN NOT NULL DEFAULT FALSE,
                calificado_por VARCHAR(80),
                calificado_at TIMESTAMPTZ,
                prospecto_vinculado_id INTEGER,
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
                carpeta VARCHAR(20) NOT NULL DEFAULT 'RECIBIDOS',
                destacado BOOLEAN NOT NULL DEFAULT FALSE,
                leido BOOLEAN NOT NULL DEFAULT FALSE,
                despejado_pizarra BOOLEAN NOT NULL DEFAULT FALSE,
                fecha_seguimiento TIMESTAMPTZ,
                historial_respuestas_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                tarea_vinculada_id BIGINT,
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
                ADD COLUMN IF NOT EXISTS carpeta VARCHAR(20) NOT NULL DEFAULT 'RECIBIDOS',
                ADD COLUMN IF NOT EXISTS destacado BOOLEAN NOT NULL DEFAULT FALSE,
                ADD COLUMN IF NOT EXISTS leido BOOLEAN NOT NULL DEFAULT FALSE,
                ADD COLUMN IF NOT EXISTS despejado_pizarra BOOLEAN NOT NULL DEFAULT FALSE,
                ADD COLUMN IF NOT EXISTS fecha_seguimiento TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS historial_respuestas_json JSONB NOT NULL DEFAULT '[]'::jsonb,
                ADD COLUMN IF NOT EXISTS tarea_vinculada_id BIGINT,
                ADD COLUMN IF NOT EXISTS estado_verificacion VARCHAR(30) NOT NULL DEFAULT 'VERIFICADO',
                ADD COLUMN IF NOT EXISTS otp_hash VARCHAR(180),
                ADD COLUMN IF NOT EXISTS otp_salt VARCHAR(64),
                ADD COLUMN IF NOT EXISTS otp_expires_at TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS otp_intentos INTEGER NOT NULL DEFAULT 0,
                ADD COLUMN IF NOT EXISTS otp_envios_count INTEGER NOT NULL DEFAULT 0,
                ADD COLUMN IF NOT EXISTS otp_ultimo_envio_at TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS otp_verificado_at TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS meta_wamid VARCHAR(140),
                ADD COLUMN IF NOT EXISTS subgrupo_comercial VARCHAR(40),
                ADD COLUMN IF NOT EXISTS calificado_manual BOOLEAN NOT NULL DEFAULT FALSE,
                ADD COLUMN IF NOT EXISTS calificado_por VARCHAR(80),
                ADD COLUMN IF NOT EXISTS calificado_at TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS prospecto_vinculado_id INTEGER;

            UPDATE public.web_consultas_contacto
            SET subgrupo_comercial = CASE LOWER(COALESCE(perfil, 'mayorista'))
                WHEN 'emprender' THEN 'EMPRENDER_NODO'
                WHEN 'minorista' THEN 'CONSUMIDOR_FINAL'
                WHEN 'productores' THEN 'PRODUCTOR_PROVEEDOR'
                ELSE 'MAYORISTA_B2B'
            END
            WHERE subgrupo_comercial IS NULL;

            CREATE INDEX IF NOT EXISTS idx_web_consultas_subgrupo_created
                ON public.web_consultas_contacto (subgrupo_comercial, created_at DESC);

            CREATE TABLE IF NOT EXISTS public.bunker_preferencias_ui (
                clave VARCHAR(100) PRIMARY KEY,
                valor JSONB NOT NULL DEFAULT '{}'::jsonb,
                updated_at TIMESTAMPTZ DEFAULT NOW()
            );

            CREATE INDEX IF NOT EXISTS idx_web_consultas_contacto_created
                ON public.web_consultas_contacto (created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_web_consultas_gestion_created
                ON public.web_consultas_contacto (estado_gestion, created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_web_consultas_carpeta_created
                ON public.web_consultas_contacto (carpeta, created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_web_consultas_pizarra_pend
                ON public.web_consultas_contacto (despejado_pizarra, carpeta, created_at DESC);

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
                canal VARCHAR(16) NOT NULL DEFAULT 'whatsapp',
                telefono_canonico VARCHAR(30),
                destino_normalizado VARCHAR(180),
                ip_origen VARCHAR(80) NOT NULL,
                simulated_lab BOOLEAN NOT NULL DEFAULT FALSE,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );

            ALTER TABLE public.web_contacto_otp_eventos
                ALTER COLUMN telefono_canonico DROP NOT NULL;

            ALTER TABLE public.web_contacto_otp_eventos
                ADD COLUMN IF NOT EXISTS canal VARCHAR(16) NOT NULL DEFAULT 'whatsapp',
                ADD COLUMN IF NOT EXISTS destino_normalizado VARCHAR(180);

            UPDATE public.web_contacto_otp_eventos
               SET destino_normalizado = telefono_canonico
             WHERE destino_normalizado IS NULL AND telefono_canonico IS NOT NULL;

            CREATE INDEX IF NOT EXISTS idx_web_contacto_otp_ev_tel
                ON public.web_contacto_otp_eventos (telefono_canonico, created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_web_contacto_otp_ev_dest
                ON public.web_contacto_otp_eventos (canal, destino_normalizado, created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_web_contacto_otp_ev_ip
                ON public.web_contacto_otp_eventos (ip_origen, created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_web_contacto_otp_ev_created
                ON public.web_contacto_otp_eventos (created_at DESC);
        `);

        try {
            await dbPool.query(`
                ALTER TABLE public.bunker_prospectos
                    ADD COLUMN IF NOT EXISTS despejado_pizarra BOOLEAN NOT NULL DEFAULT FALSE;
            `);
        } catch (bpErr) {
            console.warn('[WEB-CONTACTO] No se pudo verificar columna despejado_pizarra en bunker_prospectos:', bpErr.message);
        }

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

function construirHtmlOtpEmail({ codigo, nombre }) {
    return `
    <div style="font-family:Segoe UI,Arial,sans-serif;max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
        <div style="background:#82467E;color:#ffffff;padding:16px 22px;">
            <div style="font-size:12px;opacity:.9;letter-spacing:.05em;text-transform:uppercase;">LAMDA · Verificación de correo</div>
            <div style="font-size:18px;font-weight:700;margin-top:4px;">Tu código de 4 dígitos</div>
        </div>
        <div style="padding:22px;color:#1e293b;font-size:14px;line-height:1.6;text-align:center;">
            <p style="margin:0 0 14px;text-align:left;">Hola${nombre ? ` <strong>${escHtml(nombre)}</strong>` : ''}, ingresá este código en la página de LAMDA para confirmar tu consulta:</p>
            <div style="display:inline-block;padding:12px 28px;margin:6px 0 16px;background:#faf5ff;border:2px solid #82467E;border-radius:10px;font-size:32px;font-weight:800;letter-spacing:10px;color:#581c87;font-family:monospace;">${escHtml(codigo)}</div>
            <p style="margin:0;font-size:12.5px;color:#64748b;">Vence en 5 minutos. Si no realizaste esta consulta, ignorá este correo.</p>
        </div>
    </div>`;
}

function construirHtmlEmailInterno({ codigoConsulta, canalPreferido, perfilInfo, paginaOrigen, origenCta, articuloRef, nombre, telCanon, emailClean, mensaje, crmCategoria, verificadoOtp = false }) {
    const canalTexto = canalPreferido === 'email'
        ? (verificadoOtp ? 'Email (verificado por OTP ✓)' : 'Email')
        : (verificadoOtp ? 'WhatsApp (verificado por OTP ✓)' : 'WhatsApp');
    return `
    <div style="font-family:Segoe UI,Arial,sans-serif;max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
        <div style="background:#82467E;color:#ffffff;padding:16px 22px;">
            <div style="font-size:12px;opacity:.88;letter-spacing:.04em;text-transform:uppercase;">Nueva consulta web · ${escHtml(codigoConsulta)}${verificadoOtp ? ` · ${canalPreferido === 'email' ? 'Email' : 'WhatsApp'} verificado ✓` : ''}</div>
            <div style="font-size:18px;font-weight:700;margin-top:4px;">${escHtml(perfilInfo.label)}</div>
        </div>
        <div style="padding:20px 22px;color:#1e293b;font-size:14px;line-height:1.6;">
            <table style="width:100%;border-collapse:collapse;font-size:13.5px;margin-bottom:14px;">
                <tr><td style="padding:5px 0;color:#64748b;width:140px;">Nombre:</td><td style="padding:5px 0;font-weight:700;">${escHtml(nombre)}</td></tr>
                <tr><td style="padding:5px 0;color:#64748b;">Canal elegido:</td><td style="padding:5px 0;">${canalTexto}</td></tr>
                ${telCanon ? `<tr><td style="padding:5px 0;color:#64748b;">WhatsApp:</td><td style="padding:5px 0;font-weight:700;">+${escHtml(telCanon)}</td></tr>` : ''}
                ${emailClean ? `<tr><td style="padding:5px 0;color:#64748b;">Email:</td><td style="padding:5px 0;font-weight:700;">${escHtml(emailClean)}</td></tr>` : ''}
                <tr><td style="padding:5px 0;color:#64748b;">Página / CTA:</td><td style="padding:5px 0;">${escHtml(paginaOrigen || perfilInfo.rutaDefault)}${origenCta ? ` (${escHtml(origenCta)})` : ''}</td></tr>
                ${articuloRef ? `<tr><td style="padding:5px 0;color:#64748b;">Artículo:</td><td style="padding:5px 0;">${escHtml(articuloRef)}</td></tr>` : ''}
                ${crmCategoria ? `<tr><td style="padding:5px 0;color:#64748b;">Clasificación CRM:</td><td style="padding:5px 0;font-weight:700;color:#0f766e;">${escHtml(crmCategoria)}</td></tr>` : ''}
            </table>
            <div style="background:#f8fafc;border:1px solid #cbd5e1;border-left:4px solid #82467E;border-radius:6px;padding:12px 14px;white-space:pre-wrap;">${escHtml(mensaje)}</div>
            ${emailClean ? `<p style="margin:14px 0 0;font-size:12.5px;color:#475569;">Podés responder directamente este correo (<code>Reply-To</code> configurado a <strong>${escHtml(emailClean)}</strong>) o desde la <strong>Bandeja de Consultas Web</strong>.</p>` : ''}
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

/**
 * Despacho del código OTP por Gmail SMTP (`omitirLogoLamda: true` para máxima velocidad y entregabilidad).
 */
async function despacharOtpEmail({ toEmail, codigo, nombre = '', _testForceEmailError = false }) {
    if (_testForceEmailError) {
        return { ok: false, status: 503, code: 'SMTP_ERROR', error: 'Error simulado SMTP.' };
    }
    const cfg = obtenerConfigEmailWebOtp();
    if (cfg.esLab) {
        _ultimoDespachoLabEmailOtp = {
            to: toEmail,
            codigo: String(codigo),
            omitirLogoLamda: true,
            at: new Date().toISOString()
        };
        console.log(`🔒 [EMAIL-OTP-LAB] OTP simulado para ${toEmail} (omitirLogoLamda: true).`);
        return {
            ok: true,
            simulated_lab: true,
            message_id: `lab_email_otp_${Date.now()}`
        };
    }
    if (!cfg.habilitadoFlag) {
        return {
            ok: false,
            status: 503,
            code: 'EMAIL_WEB_OTP_DESHABILITADO',
            error: 'La verificación por correo no está habilitada en este momento.'
        };
    }
    try {
        const { enviarEmail } = require('../../facturacion/services/emailService');
        const mailRes = await enviarEmail({
            to: toEmail,
            subject: `Tu código de verificación LAMDA: ${codigo}`,
            htmlBody: construirHtmlOtpEmail({ codigo, nombre }),
            fromName: 'LAMDA · Verificación',
            omitirLogoLamda: true
        });
        if (!mailRes?.success && !mailRes?.simulated) {
            return { ok: false, status: 503, code: 'SMTP_ERROR', error: 'No pudimos enviar el correo con el código.' };
        }
        return {
            ok: true,
            simulated_lab: Boolean(mailRes.simulated),
            message_id: mailRes.messageId || null
        };
    } catch (err) {
        console.error('[EMAIL-OTP] Error SMTP despachando OTP:', err.message);
        return { ok: false, status: 503, code: 'SMTP_ERROR', error: err.message };
    }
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
            `🌐 *Nueva consulta web* (${codigoConsulta})${verificadoOtp ? ` · ✅ ${canalPreferido === 'email' ? 'Email' : 'WA'} verificado` : ''}`,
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
                subject: `[Web LAMDA ${codigoConsulta}]${verificadoOtp ? (canalPreferido === 'email' ? ' [Email Verificado]' : ' [WA Verificado]') : ''} ${perfilInfo.label} — ${nombre}`,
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
 * Verifica cuotas persistentes anti-abuso unificadas para WhatsApp y Email.
 */
async function verificarCuotasOtp({
    dbPool,
    canal = 'whatsapp',
    destinoNormalizado,
    ipLimpia,
    _testOverrideMaxGlobal = null
}) {
    const esEmail = canal === 'email';
    const cooldownSeg = esEmail ? OTP_EMAIL_COOLDOWN_SEGUNDOS : OTP_COOLDOWN_SEGUNDOS;
    const cfgWa = obtenerConfigWebContactoOtp();
    const cfgEmail = obtenerConfigEmailWebOtp();
    const maxGlobal = Number(
        _testOverrideMaxGlobal != null
            ? _testOverrideMaxGlobal
            : (esEmail ? cfgEmail.maxDiaEmail : cfgWa.maxDiaWeb)
    );

    // 1. Cooldown + cuotas por destino (teléfono o casilla de email)
    const destRes = await dbPool.query(
        `SELECT
            COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour')::int AS cnt_1h,
            COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours')::int AS cnt_24h,
            EXTRACT(EPOCH FROM (NOW() - MAX(created_at)))::int AS segs_ultimo
         FROM public.web_contacto_otp_eventos
         WHERE canal = $1
           AND COALESCE(destino_normalizado, telefono_canonico) = $2`,
        [canal, destinoNormalizado]
    );
    const dRow = destRes.rows[0] || {};
    if (dRow.segs_ultimo !== null && dRow.segs_ultimo !== undefined && dRow.segs_ultimo < cooldownSeg) {
        const espera = cooldownSeg - dRow.segs_ultimo;
        throw crearHttpError(
            429,
            `Esperá ${espera} segundos antes de pedir otro código para ${esEmail ? 'ese correo' : 'ese WhatsApp'}.`,
            { code: 'OTP_COOLDOWN', retryAfterSeconds: espera }
        );
    }
    if ((dRow.cnt_1h || 0) >= OTP_MAX_DEST_HORA) {
        throw crearHttpError(
            429,
            esEmail
                ? 'Ya enviamos el máximo de códigos recientes a este correo. Probá más tarde o validá por WhatsApp.'
                : 'Ya enviamos el máximo de códigos recientes a este número. Probá más tarde, usá Email o abrí WhatsApp directamente.',
            { code: esEmail ? 'OTP_CUOTA_EMAIL_HORA' : 'OTP_CUOTA_TEL_HORA', fallback_sugerido: true }
        );
    }
    if ((dRow.cnt_24h || 0) >= OTP_MAX_DEST_24H) {
        throw crearHttpError(
            429,
            esEmail
                ? 'Alcanzaste el límite diario de códigos para este correo. Podés validar por WhatsApp.'
                : 'Alcanzaste el límite diario de códigos para este número. Podés usar Email o abrir WhatsApp directamente.',
            { code: esEmail ? 'OTP_CUOTA_EMAIL_DIA' : 'OTP_CUOTA_TEL_DIA', fallback_sugerido: true }
        );
    }

    // 2. Cuotas por IP real del visitante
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
            'Realizaste demasiados intentos seguidos desde tu conexión. Esperá unos minutos o abrí WhatsApp directamente.',
            { code: 'OTP_CUOTA_IP_15M', fallback_sugerido: true }
        );
    }
    if ((iRow.cnt_24h || 0) >= OTP_MAX_IP_24H) {
        throw crearHttpError(
            429,
            'Alcanzaste el límite diario de códigos desde tu conexión. Podés abrir WhatsApp directamente.',
            { code: 'OTP_CUOTA_IP_DIA', fallback_sugerido: true }
        );
    }

    // 3. Tope diario global por canal (protege cuota de Meta y de Gmail SMTP 500/día)
    const esLab = esModoLaboratorioMetaOtp();
    const evaluarGlobal = !esLab || _testOverrideMaxGlobal != null;
    if (evaluarGlobal) {
        const gRes = await dbPool.query(
            `SELECT COUNT(*)::int AS cnt_global
             FROM public.web_contacto_otp_eventos
             WHERE canal = $1
               AND created_at > NOW() - INTERVAL '24 hours'
               AND ($2::boolean OR simulated_lab = FALSE)`,
            [canal, Boolean(_testOverrideMaxGlobal != null)]
        );
        const cntGlobal = gRes.rows[0]?.cnt_global || 0;
        if (cntGlobal >= maxGlobal) {
            throw crearHttpError(
                503,
                esEmail
                    ? 'El envío automático de códigos por correo está temporalmente saturado. Podés validar por WhatsApp.'
                    : 'El envío automático de códigos está temporalmente saturado. Podés usar Email o abrir WhatsApp directamente.',
                { code: esEmail ? 'OTP_TOPE_DIARIO_EMAIL' : 'OTP_TOPE_DIARIO', fallback_sugerido: true }
            );
        }
    }
}

/**
 * Paso 1 unificado (WhatsApp Meta o Email SMTP):
 * valida datos, DNS MX (en Email), cuotas por destino e IP real,
 * guarda estado pendiente con `scrypt` hash (NO ingresa a Pizarra/Bandeja/CRM ni alerta)
 * y despacha código de 4 dígitos.
 */
async function iniciarConsultaConOtp({
    dbPool = defaultPool,
    payload = {},
    ipOrigen = '',
    userAgent = '',
    _testForceMetaError = false,
    _testForceEmailError = false,
    _testOverrideMaxGlobal = null,
    _testResolverMx = null
}) {
    await asegurarEsquemaWebConsultas(dbPool);

    // 1. Honeypot anti-autofill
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

    const canal = String(payload.canal_preferido || payload.canal || 'whatsapp').trim().toLowerCase() === 'email'
        ? 'email'
        : 'whatsapp';
    const esEmail = canal === 'email';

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

    let telefonoRaw = null;
    let telCanon = null;
    let emailClean = null;
    let destinoNormalizado = '';

    if (esEmail) {
        emailClean = await validarEmailConMx(payload.email || '', { _testResolverMx });
        destinoNormalizado = emailClean;
    } else {
        telefonoRaw = String(payload.telefono || payload.whatsapp || '').trim().slice(0, 60);
        telCanon = normalizarTelefonoCanonicoAR(telefonoRaw);
        if (!telCanon || telCanon.length < 12) {
            throw crearHttpError(400, 'Ingresá un celular válido de 10 dígitos (sin 0 ni 15). Ej: 221 555-1234.');
        }
        emailClean = sanitizarEmailReal(payload.email || '') || null;
        destinoNormalizado = telCanon;
    }

    const ipLimpia = limpiarIp(ipOrigen);

    // 3. Cuotas anti-abuso persistentes
    await verificarCuotasOtp({ dbPool, canal, destinoNormalizado, ipLimpia, _testOverrideMaxGlobal });

    // 4. Generar OTP 4 dígitos + hash scrypt
    const codigoConsulta = generarCodigoConsulta();
    const codigoOtp = String(crypto.randomInt(1000, 10000));
    const salt = crypto.randomBytes(16).toString('hex');
    const otpHash = hashearOtp(codigoOtp, salt);
    const expiresAt = new Date(Date.now() + OTP_TTL_SEGUNDOS * 1000);
    const estadoPendiente = esEmail ? 'PENDIENTE_OTP_EMAIL' : 'PENDIENTE_OTP';
    const cooldownSeg = esEmail ? OTP_EMAIL_COOLDOWN_SEGUNDOS : OTP_COOLDOWN_SEGUNDOS;

    const subgrupoInicial = subgrupoDefaultDesdePerfil(perfilInfo.key);

    // 5. Persistir pendiente (NO ingresa a Pizarra, Bandeja ni CRM ni alerta)
    const insRes = await dbPool.query(
        `INSERT INTO public.web_consultas_contacto (
            codigo_consulta, canal_preferido, perfil, subgrupo_comercial, pagina_origen, origen_cta,
            articulo_referencia, nombre, telefono_raw, telefono_canonico, email,
            mensaje, crm_registrado, estado_entrega_wa, estado_entrega_email,
            carpeta, destacado, leido, despejado_pizarra,
            estado_verificacion, otp_hash, otp_salt, otp_expires_at,
            otp_intentos, otp_envios_count, otp_ultimo_envio_at,
            ip_origen, user_agent
        ) VALUES (
            $1, $2, $3, $4, $5, $6,
            $7, $8, $9, $10, $11,
            $12, FALSE, 'PENDIENTE_OTP', 'PENDIENTE_OTP',
            'RECIBIDOS', FALSE, FALSE, FALSE,
            $13, $14, $15, $16,
            0, 0, NULL,
            $17, $18
        ) RETURNING id`,
        [
            codigoConsulta,
            canal,
            perfilInfo.key,
            subgrupoInicial,
            paginaOrigen,
            origenCta,
            articuloRef,
            nombre,
            telefonoRaw,
            telCanon,
            emailClean,
            mensaje,
            estadoPendiente,
            otpHash,
            salt,
            expiresAt,
            ipLimpia,
            String(userAgent || '').slice(0, 280)
        ]
    );
    const consultaId = insRes.rows[0].id;

    // 6. Despachar OTP por el canal elegido
    const envioRes = esEmail
        ? await despacharOtpEmail({ toEmail: emailClean, codigo: codigoOtp, nombre, _testForceEmailError })
        : await despacharOtpPlantillaMeta({ toWa: telCanon, codigo: codigoOtp, scope: 'web_contacto', _testForceMetaError });

    if (!envioRes.ok) {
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
            esEmail
                ? 'No pudimos enviar el código a tu correo en este momento. Podés validar por WhatsApp o abrir la app directamente.'
                : 'No pudimos enviar el código por WhatsApp en este momento. Podés validar por Email o abrir WhatsApp directamente.',
            { code: envioRes.code || 'OTP_SEND_ERROR', fallback_sugerido: true }
        );
    }

    // 7. Registrar evento de cuota y actualizar metadata
    await dbPool.query(
        `INSERT INTO public.web_contacto_otp_eventos (consulta_id, canal, telefono_canonico, destino_normalizado, ip_origen, simulated_lab)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [consultaId, canal, telCanon, destinoNormalizado, ipLimpia, Boolean(envioRes.simulated_lab)]
    );
    await dbPool.query(
        `UPDATE public.web_consultas_contacto
         SET otp_envios_count = 1,
             otp_ultimo_envio_at = NOW(),
             meta_wamid = $1
         WHERE id = $2`,
        [envioRes.message_id || null, consultaId]
    );

    const mascara = esEmail ? enmascararEmail(emailClean) : enmascararTelefonoAR(telCanon);
    return {
        success: true,
        requiere_otp: true,
        canal_otp: canal,
        codigo_consulta: codigoConsulta,
        destino_mascara: mascara,
        ...(esEmail ? { email_mascara: mascara } : { telefono_mascara: mascara }),
        ttl_segundos: OTP_TTL_SEGUNDOS,
        cooldown_segundos: cooldownSeg,
        simulated_lab: Boolean(envioRes.simulated_lab)
    };
}

// Alias retrocompatible
const iniciarConsultaWhatsappConOtp = iniciarConsultaConOtp;

/**
 * Reenvío de código OTP (WhatsApp o Email).
 */
async function reenviarOtpConsultaWeb({
    dbPool = defaultPool,
    codigoConsulta,
    ipOrigen = '',
    _testForceMetaError = false,
    _testForceEmailError = false,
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

    const esEmail = row.canal_preferido === 'email';
    const destinoNormalizado = esEmail ? String(row.email || '').trim().toLowerCase() : row.telefono_canonico;
    if (!destinoNormalizado) {
        throw crearHttpError(400, esEmail ? 'La consulta no posee un correo válido.' : 'La consulta no posee un número de WhatsApp válido.');
    }

    const ipLimpia = limpiarIp(ipOrigen || row.ip_origen);
    await verificarCuotasOtp({ dbPool, canal: esEmail ? 'email' : 'whatsapp', destinoNormalizado, ipLimpia, _testOverrideMaxGlobal });

    const nuevoCodigo = String(crypto.randomInt(1000, 10000));
    const nuevoSalt = crypto.randomBytes(16).toString('hex');
    const nuevoHash = hashearOtp(nuevoCodigo, nuevoSalt);
    const nuevoExp = new Date(Date.now() + OTP_TTL_SEGUNDOS * 1000);

    const envioRes = esEmail
        ? await despacharOtpEmail({ toEmail: destinoNormalizado, codigo: nuevoCodigo, nombre: row.nombre, _testForceEmailError })
        : await despacharOtpPlantillaMeta({ toWa: destinoNormalizado, codigo: nuevoCodigo, scope: 'web_contacto', _testForceMetaError });

    if (!envioRes.ok) {
        throw crearHttpError(
            503,
            esEmail
                ? 'No pudimos reenviar el código a tu correo en este momento. Podés validar por WhatsApp.'
                : 'No pudimos reenviar el código en este momento. Podés usar Email o abrir WhatsApp directamente.',
            { code: envioRes.code || 'OTP_SEND_ERROR', fallback_sugerido: true }
        );
    }

    await dbPool.query(
        `INSERT INTO public.web_contacto_otp_eventos (consulta_id, canal, telefono_canonico, destino_normalizado, ip_origen, simulated_lab)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [row.id, esEmail ? 'email' : 'whatsapp', esEmail ? null : destinoNormalizado, destinoNormalizado, ipLimpia, Boolean(envioRes.simulated_lab)]
    );
    await dbPool.query(
        `UPDATE public.web_consultas_contacto
         SET estado_verificacion = $1,
             otp_hash = $2,
             otp_salt = $3,
             otp_expires_at = $4,
             otp_intentos = 0,
             otp_envios_count = COALESCE(otp_envios_count, 0) + 1,
             otp_ultimo_envio_at = NOW(),
             meta_wamid = $5
         WHERE id = $6`,
        [esEmail ? 'PENDIENTE_OTP_EMAIL' : 'PENDIENTE_OTP', nuevoHash, nuevoSalt, nuevoExp, envioRes.message_id || null, row.id]
    );

    const mascara = esEmail ? enmascararEmail(destinoNormalizado) : enmascararTelefonoAR(destinoNormalizado);
    return {
        success: true,
        canal_otp: esEmail ? 'email' : 'whatsapp',
        codigo_consulta: row.codigo_consulta,
        destino_mascara: mascara,
        ...(esEmail ? { email_mascara: mascara } : { telefono_mascara: mascara }),
        ttl_segundos: OTP_TTL_SEGUNDOS,
        cooldown_segundos: esEmail ? OTP_EMAIL_COOLDOWN_SEGUNDOS : OTP_COOLDOWN_SEGUNDOS,
        simulated_lab: Boolean(envioRes.simulated_lab)
    };
}

/**
 * Paso 2 unificado: verifica código de 4 dígitos (WhatsApp o Email),
 * marca VERIFICADO, limpia hash/salt, registra en CRM (si es WhatsApp)
 * y dispara respaldo interno por Email (`WEB_CONTACTO_ALERTA_WA_PERSONAL=false` por defecto).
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
        throw crearHttpError(400, 'Ingresá los 4 números del código que te enviamos.');
    }

    const res = await dbPool.query(
        `SELECT * FROM public.web_consultas_contacto WHERE codigo_consulta = $1 LIMIT 1`,
        [codRef]
    );
    if (res.rowCount === 0) {
        throw crearHttpError(404, 'No encontramos esa consulta. Volvé a intentarlo desde el formulario.');
    }
    const row = res.rows[0];
    const esEmail = row.canal_preferido === 'email';

    if (row.estado_verificacion === 'VERIFICADO') {
        return {
            success: true,
            verificado: true,
            ya_verificado: true,
            canal_preferido: row.canal_preferido,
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
             estado_entrega_email = 'PENDIENTE',
             carpeta = 'RECIBIDOS',
             despejado_pizarra = FALSE,
             leido = FALSE
         WHERE id = $1`,
        [row.id]
    );

    const perfilInfo = normalizarPerfil(row.perfil);
    let crmRegistrado = false;
    let crmCategoria = null;

    if (!esEmail && row.telefono_canonico && row.telefono_canonico.length >= 10) {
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
                pushnameWa: row.nombre,
                fromMe: false,
                cuerpo: cuerpoCrm,
                tipoMensaje: 'chat',
                ack: 1,
                origenEnvio: 'web_lamdaser_modal_verificado',
                unreadCountWa: 1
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
        canalPreferido: esEmail ? 'email' : 'whatsapp',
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
        canal_preferido: esEmail ? 'email' : 'whatsapp',
        perfil: perfilInfo.key,
        crm_registrado: crmRegistrado,
        crm_categoria: crmCategoria,
        ...(esperarDespachoInterno ? { despacho: despachoEstados } : {}),
        mensaje_confirmacion: esEmail
            ? `¡Correo verificado! Recibimos tu consulta (${row.codigo_consulta}) y te respondemos a la brevedad.`
            : `¡WhatsApp verificado! Recibimos tu consulta (${row.codigo_consulta}) y te respondemos a la brevedad.`
    };
}

/**
 * Punto de entrada legado: delega TANTO whatsapp como email a `iniciarConsultaConOtp`
 * para impedir cualquier bypass de verificación OTP.
 */
async function registrarConsultaWebPublica({
    dbPool = defaultPool,
    payload = {},
    ipOrigen = '',
    userAgent = '',
    _testForceMetaError = false,
    _testForceEmailError = false,
    _testOverrideMaxGlobal = null,
    _testResolverMx = null
}) {
    return iniciarConsultaConOtp({
        dbPool,
        payload,
        ipOrigen,
        userAgent,
        _testForceMetaError,
        _testForceEmailError,
        _testOverrideMaxGlobal,
        _testResolverMx
    });
}

module.exports = {
    WHATSAPP_OPERATIVO_INTERNO,
    EMAIL_OPERATIVO_INTERNO,
    OTP_TTL_SEGUNDOS,
    OTP_COOLDOWN_SEGUNDOS,
    OTP_EMAIL_COOLDOWN_SEGUNDOS,
    OTP_MAX_INTENTOS,
    OTP_MAX_TEL_HORA: OTP_MAX_DEST_HORA,
    OTP_MAX_TEL_24H: OTP_MAX_DEST_24H,
    OTP_MAX_IP_15M,
    OTP_MAX_IP_24H,
    SUBGRUPOS_COMERCIALES_VALIDOS,
    subgrupoDefaultDesdePerfil,
    normalizarSubgrupoComercial,
    extraerIpRealCliente,
    obtenerConfigEmailWebOtp,
    obtenerUltimoDespachoLabEmailOtp,
    limpiarUltimoDespachoLabEmailOtp,
    enmascararTelefonoAR,
    enmascararEmail,
    validarEmailConMx,
    asegurarEsquemaWebConsultas,
    esAlertaWaPersonalActiva,
    esAlertaEmailInternoActiva,
    detectarHoneypotWeb,
    iniciarConsultaConOtp,
    iniciarConsultaWhatsappConOtp,
    reenviarOtpConsultaWeb,
    confirmarOtpConsultaWeb,
    registrarConsultaWebPublica,
    _resetRateLimitParaTests
};
