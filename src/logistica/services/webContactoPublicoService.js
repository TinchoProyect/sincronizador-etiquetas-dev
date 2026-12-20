'use strict';

/**
 * Servicio público de consultas web desde lamdaser.com (/, /comprar, /emprender, /productores).
 *
 * Arquitectura Outbox anti-pérdida + Cero spam + Cero auto-mensajes al visitante:
 * 1. Validación anti-spam silenciosa: honeypot, tiempo mínimo de llenado (>= 1200 ms si viene)
 *    y rate-limit por IP (5 consultas / 15 min).
 * 2. Persistencia inmediata en PostgreSQL `public.web_consultas_contacto` (patrón Outbox).
 * 3. Si el visitante dejó un WhatsApp válido, ingresa directo al CRM (`crm_whatsapp_chats` /
 *    `crm_whatsapp_mensajes`) con `fromMe: false`, `esperando_respuesta = true` y clasificación
 *    automática `PROSPECTO_NODO` (/emprender) o `PROSPECTO` (/, /comprar, /productores).
 * 4. Despacho interno asíncrono (no bloquea la respuesta al usuario):
 *    - Aviso interno a WhatsApp operativo (`5492216615746`) vía `despacharMensajeWhatsappSeguro()` (protegido en Lab).
 *    - Correo interno a `miserrano75@gmail.com` vía `emailService.enviarEmail()` con `replyTo` del visitante (protegido en Lab).
 *    - NUNCA envía WhatsApp ni correo automático al visitante.
 */

const crypto = require('crypto');
const { pool: defaultPool } = require('../config/database');
const crmWhatsappDb = require('../../services/crmWhatsappDbService');
const {
    despacharMensajeWhatsappSeguro,
    esEntornoLaboratorioRuntime
} = require('./b2bWhatsappAuthService');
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

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_REQ = 5;
const _ipRateLimitMap = new Map();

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

function verificarRateLimitIp(ip) {
    const ahora = Date.now();
    if (_ipRateLimitMap.size > 500) {
        for (const [k, arr] of _ipRateLimitMap.entries()) {
            const vig = arr.filter(ts => ahora - ts < RATE_LIMIT_WINDOW_MS);
            if (vig.length === 0) _ipRateLimitMap.delete(k);
            else _ipRateLimitMap.set(k, vig);
        }
    }
    const prev = (_ipRateLimitMap.get(ip) || []).filter(ts => ahora - ts < RATE_LIMIT_WINDOW_MS);
    if (prev.length >= RATE_LIMIT_MAX_REQ) {
        const retrySec = Math.max(10, Math.ceil((RATE_LIMIT_WINDOW_MS - (ahora - prev[0])) / 1000));
        return { permitido: false, retryAfterSeconds: retrySec };
    }
    prev.push(ahora);
    _ipRateLimitMap.set(ip, prev);
    return { permitido: true, retryAfterSeconds: 0 };
}

function _resetRateLimitParaTests() {
    _ipRateLimitMap.clear();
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
                ip_origen VARCHAR(80),
                user_agent VARCHAR(280),
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );

            CREATE INDEX IF NOT EXISTS idx_web_consultas_contacto_created
                ON public.web_consultas_contacto (created_at DESC);

            CREATE INDEX IF NOT EXISTS idx_web_consultas_contacto_perfil_created
                ON public.web_consultas_contacto (perfil, created_at DESC);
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

function construirTextoCrm({ codigoConsulta, perfilInfo, paginaOrigen, articuloRef, mensaje, emailClean, canalPreferido }) {
    const rutaLabel = paginaOrigen || perfilInfo.rutaDefault;
    const partes = [];
    if (perfilInfo.key === 'emprender') {
        partes.push(`[Consulta web lamdaser.com/emprender · ${codigoConsulta}] Quiero abrir mi propia tienda online de alimentos saludables.`);
    } else if (perfilInfo.key === 'productores') {
        partes.push(`[Consulta web lamdaser.com/productores · ${codigoConsulta}] Productor / proveedor interesado en distribución directa o Pool Mayorista.`);
    } else if (perfilInfo.key === 'minorista') {
        partes.push(`[Consulta web lamdaser.com/comprar · ${codigoConsulta}] Consulta por compra minorista / consumo personal.`);
    } else {
        partes.push(`[Consulta web lamdaser.com${rutaLabel === '/' ? '' : rutaLabel} · ${codigoConsulta}] Consulta por abastecimiento mayorista (B2B).`);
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

function construirHtmlEmailInterno({ codigoConsulta, canalPreferido, perfilInfo, paginaOrigen, origenCta, articuloRef, nombre, telCanon, emailClean, mensaje, crmCategoria }) {
    return `
    <div style="font-family:Segoe UI,Arial,sans-serif;max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
        <div style="background:#82467E;color:#ffffff;padding:16px 22px;">
            <div style="font-size:12px;opacity:.88;letter-spacing:.04em;text-transform:uppercase;">Nueva consulta web · ${escHtml(codigoConsulta)}</div>
            <div style="font-size:18px;font-weight:700;margin-top:4px;">${escHtml(perfilInfo.label)}</div>
        </div>
        <div style="padding:20px 22px;color:#1e293b;font-size:14px;line-height:1.6;">
            <table style="width:100%;border-collapse:collapse;font-size:13.5px;margin-bottom:14px;">
                <tr><td style="padding:5px 0;color:#64748b;width:140px;">Nombre:</td><td style="padding:5px 0;font-weight:700;">${escHtml(nombre)}</td></tr>
                <tr><td style="padding:5px 0;color:#64748b;">Canal elegido:</td><td style="padding:5px 0;">${canalPreferido === 'email' ? 'Email' : 'WhatsApp'}</td></tr>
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
    crmCategoria
}) {
    const estado = { wa: 'PENDIENTE', email: 'PENDIENTE' };

    // 1. Aviso interno por WhatsApp operativo (221 661-5746) — NUNCA al visitante
    const textoWaInterno = [
        `🌐 *Nueva consulta web* (${codigoConsulta})`,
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

    // 2. Correo interno a miserrano75@gmail.com con replyTo del visitante — NUNCA auto-respuesta al visitante
    try {
        const { enviarEmail } = require('../../facturacion/services/emailService');
        const mailRes = await enviarEmail({
            to: EMAIL_OPERATIVO_INTERNO,
            subject: `[Web LAMDA ${codigoConsulta}] ${perfilInfo.label} — ${nombre}`,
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
                crmCategoria
            }),
            fromName: 'LAMDA · Consulta Web',
            replyTo: emailClean || null
        });
        estado.email = mailRes?.simulated ? 'SIMULADO_LAB' : (mailRes?.success ? 'ENVIADO' : 'ERROR');
    } catch (mailErr) {
        console.warn(`[WEB-CONTACTO] Aviso Email interno (${codigoConsulta}):`, mailErr.message);
        estado.email = 'ERROR';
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
 * Registra una consulta pública del modal de lamdaser.com, la ingresa en CRM (si hay WhatsApp)
 * y dispara avisos internos de forma asíncrona sin bloquear la UX del visitante.
 */
async function registrarConsultaWebPublica({
    dbPool = defaultPool,
    payload = {},
    ipOrigen = '',
    userAgent = '',
    esperarDespachoInterno = false
}) {
    await asegurarEsquemaWebConsultas(dbPool);

    // 1. Honeypot anti-spam (éxito falso silencioso sin guardar ni despachar)
    const honeypot = String(payload.website || payload.empresa_url_honeypot || '').trim();
    if (honeypot) {
        return {
            success: true,
            codigo_consulta: 'WEB-OK',
            mensaje_confirmacion: 'Recibimos tu consulta. Te respondemos a la brevedad.'
        };
    }

    // 2. Tiempo mínimo de llenado (si el frontend lo informa)
    if (payload.elapsed_ms !== undefined && payload.elapsed_ms !== null && payload.elapsed_ms !== '') {
        const elapsed = Number(payload.elapsed_ms);
        if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < 1200) {
            throw crearHttpError(400, 'Por favor revisá tu consulta y volvé a enviarla en unos segundos.');
        }
    }

    // 3. Rate-limit por IP (5 consultas / 15 min)
    const ipLimpia = limpiarIp(ipOrigen);
    const rl = verificarRateLimitIp(ipLimpia);
    if (!rl.permitido) {
        throw crearHttpError(
            429,
            'Recibimos varias consultas seguidas desde tu conexión. Esperá unos minutos e intentá nuevamente.',
            { retryAfterSeconds: rl.retryAfterSeconds }
        );
    }

    // 4. Normalización y validación de campos
    const canalPreferido = String(payload.canal_preferido || payload.canal || 'whatsapp').trim().toLowerCase() === 'email'
        ? 'email'
        : 'whatsapp';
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
    const telCanon = telefonoRaw ? normalizarTelefonoCanonicoAR(telefonoRaw) : '';
    const emailClean = sanitizarEmailReal(payload.email || '');

    if (canalPreferido === 'whatsapp') {
        if (!telCanon || telCanon.length < 10) {
            throw crearHttpError(400, 'Ingresá un número de WhatsApp válido con código de área.');
        }
    } else if (!emailClean) {
        throw crearHttpError(400, 'Ingresá una dirección de correo electrónico válida.');
    }

    const codigoConsulta = generarCodigoConsulta();

    // 5. Persistencia síncrona (Outbox) — nunca se pierde la consulta
    const insRes = await dbPool.query(
        `INSERT INTO public.web_consultas_contacto (
            codigo_consulta, canal_preferido, perfil, pagina_origen, origen_cta,
            articulo_referencia, nombre, telefono_raw, telefono_canonico, email,
            mensaje, ip_origen, user_agent
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
        RETURNING id`,
        [
            codigoConsulta,
            canalPreferido,
            perfilInfo.key,
            paginaOrigen,
            origenCta,
            articuloRef,
            nombre,
            telefonoRaw || null,
            telCanon || null,
            emailClean || null,
            mensaje,
            ipLimpia,
            String(userAgent || '').slice(0, 280)
        ]
    );
    const consultaId = insRes.rows[0].id;

    // 6. Ingreso directo al CRM (cuando dejó número de WhatsApp válido)
    let crmRegistrado = false;
    let crmCategoria = null;
    if (telCanon && telCanon.length >= 10) {
        const cuerpoCrm = construirTextoCrm({
            codigoConsulta,
            perfilInfo,
            paginaOrigen,
            articuloRef,
            mensaje,
            emailClean,
            canalPreferido
        });
        try {
            await crmWhatsappDb.registrarMensajeWhatsapp({
                msgId: `web_${codigoConsulta}_${Date.now()}`,
                chatId: `${telCanon}@c.us`,
                telefono: telCanon,
                pushname: nombre,
                fromMe: false,
                cuerpo: cuerpoCrm,
                tipoMensaje: 'chat',
                ack: 1,
                origenEnvio: 'web_lamdaser_modal'
            });
            crmRegistrado = true;
            const catRes = await dbPool.query(
                `SELECT categoria_contacto FROM public.crm_whatsapp_chats WHERE telefono_normalizado = $1 ORDER BY updated_at DESC LIMIT 1`,
                [telCanon]
            );
            crmCategoria = catRes.rows[0]?.categoria_contacto || null;
        } catch (crmErr) {
            console.warn(`[WEB-CONTACTO] No se pudo ingresar en CRM (${codigoConsulta}):`, crmErr.message);
        }

        await dbPool.query(
            `UPDATE public.web_consultas_contacto
             SET crm_registrado = $1,
                 crm_categoria = $2
             WHERE id = $3`,
            [crmRegistrado, crmCategoria, consultaId]
        ).catch(() => {});
    }

    // 7. Avisos internos (WA operativo + Email interno con replyTo) — NO envía nada al visitante
    const despachoPromise = despacharAlertasInternasAsync({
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
        crmCategoria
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
        canal_preferido: canalPreferido,
        perfil: perfilInfo.key,
        crm_registrado: crmRegistrado,
        crm_categoria: crmCategoria,
        ...(esperarDespachoInterno ? { despacho: despachoEstados } : {}),
        mensaje_confirmacion: `Recibimos tu consulta (${codigoConsulta}). Te respondemos a la brevedad.`
    };
}

module.exports = {
    WHATSAPP_OPERATIVO_INTERNO,
    EMAIL_OPERATIVO_INTERNO,
    asegurarEsquemaWebConsultas,
    registrarConsultaWebPublica,
    _resetRateLimitParaTests
};
