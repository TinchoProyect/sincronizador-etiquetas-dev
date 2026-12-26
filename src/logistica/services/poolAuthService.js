'use strict';

/**
 * Autenticación multi-actor y emisión/validación de tokens criptográficos
 * para el módulo Pool Mayorista B2B.
 */

const crypto = require('crypto');
const QRCode = require('qrcode');
const { verificarJwtUsuarioSupabase } = require('./retirosEvidenciasService');
const { getPortalB2BUrl } = require('../../shared/portalUrlHelper');
const { normalizarTelefonoCanonicoAR } = require('./portalB2BAccesoService');

const ROLES_TOKEN_VALIDOS = new Set([
    'PRODUCTOR_CAMPANA',
    'PRODUCTOR_PORTAL',
    'TRANSPORTE_COTIZACION',
    'PROSPECTO_INVITACION',
    'TRACKING_ORDEN'
]);

const OTP_TTL_MIN = 10;
const OTP_MAX_INTENTOS = 5;

function esModoLaboratorioPool() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    return dbName === 'etiquetas_pruebas' || flagLab === 'true' || flagLab === '1';
}

function crearErrorHttp(statusCode, message, extra = {}) {
    const err = new Error(message);
    err.statusCode = statusCode;
    Object.assign(err, extra);
    return err;
}

function hashToken(rawToken) {
    return crypto.createHash('sha256').update(String(rawToken || '').trim()).digest('hex');
}

function resolverPortalBaseUrlPool() {
    if (esModoLaboratorioPool()) {
        const portLog = Number(process.env.LOGISTICA_PORT || process.env.PORT_LOGISTICA || 3005);
        return String(process.env.POOL_PORTAL_LAB_URL || `http://localhost:${portLog}`).replace(/\/+$/, '');
    }
    return getPortalB2BUrl();
}

function construirUrlActorPool({ rol, rawToken, slug = '', baseUrlOverride = '' }) {
    const cleanOverride = (esModoLaboratorioPool() && /^https?:\/\/[a-z0-9.:-]+$/i.test(String(baseUrlOverride || '').trim()))
        ? String(baseUrlOverride).trim().replace(/\/+$/, '')
        : '';
    const base = cleanOverride || resolverPortalBaseUrlPool();
    switch (rol) {
        case 'PRODUCTOR_CAMPANA':
        case 'PRODUCTOR_PORTAL':
            return `${base}/pool/productor/${rawToken}`;
        case 'TRANSPORTE_COTIZACION':
            return `${base}/pool/transporte/${rawToken}`;
        case 'PROSPECTO_INVITACION':
            return `${base}/pool/campana/${encodeURIComponent(slug || '')}?inv=${rawToken}`;
        case 'TRACKING_ORDEN':
            return `${base}/pool/orden/${rawToken}`;
        default:
            return base;
    }
}

async function crearTokenAcceso(db, {
    rol,
    campanaId = null,
    compulsaId = null,
    productorId = null,
    cotizacionId = null,
    ordenId = null,
    prospectoId = null,
    bunkerClienteId = null,
    slug = '',
    baseUrlOverride = '',
    destinatarioLabel = '',
    destinatarioContacto = '',
    permisos = [],
    expiresDays = 45,
    createdByUsuarioId = null,
    rawTokenOverride = null
}) {
    const rolNorm = String(rol || '').trim().toUpperCase();
    if (!ROLES_TOKEN_VALIDOS.has(rolNorm)) {
        throw crearErrorHttp(400, `Rol de token inválido: ${rolNorm}`);
    }

    const rawToken = rawTokenOverride && /^[a-z0-9_-]{24,96}$/i.test(rawTokenOverride)
        ? rawTokenOverride
        : crypto.randomBytes(24).toString('hex');

    const tokenHash = hashToken(rawToken);
    const prefix = rawToken.slice(0, 8);
    const expiresAt = expiresDays ? new Date(Date.now() + Number(expiresDays) * 86400 * 1000) : null;

    const ins = await db.query(
        `INSERT INTO public.pool_tokens_acceso (
            token_hash, token_prefix, rol, campana_id, compulsa_id, productor_id, cotizacion_id, orden_id, prospecto_id, bunker_cliente_id,
            destinatario_label, destinatario_contacto, permisos, activo, expires_at, created_by_usuario_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,TRUE,$14,$15)
        RETURNING id, token_prefix, rol, campana_id, compulsa_id, productor_id, cotizacion_id, orden_id, prospecto_id, bunker_cliente_id,
                  destinatario_label, destinatario_contacto, activo, expires_at, created_at`,
        [
            tokenHash,
            prefix,
            rolNorm,
            campanaId ? Number(campanaId) : null,
            compulsaId ? Number(compulsaId) : null,
            productorId ? Number(productorId) : null,
            cotizacionId ? Number(cotizacionId) : null,
            ordenId ? Number(ordenId) : null,
            prospectoId ? Number(prospectoId) : null,
            bunkerClienteId ? Number(bunkerClienteId) : null,
            String(destinatarioLabel || '').slice(0, 140) || null,
            String(destinatarioContacto || '').slice(0, 140) || null,
            JSON.stringify(Array.isArray(permisos) ? permisos : []),
            expiresAt,
            createdByUsuarioId ? Number(createdByUsuarioId) : null
        ]
    );

    const insRow = ins.rows[0];
    if (rolNorm === 'PRODUCTOR_PORTAL' && productorId) {
        await db.query(
            `UPDATE public.pool_productores
             SET portal_token_activo = $2,
                 portal_token_id = $3,
                 updated_at = NOW()
             WHERE id = $1`,
            [Number(productorId), rawToken, Number(insRow.id)]
        );
    }

    const urlPortal = construirUrlActorPool({ rol: rolNorm, rawToken, slug, baseUrlOverride });
    let qrDataUrl = null;
    try {
        qrDataUrl = await QRCode.toDataURL(urlPortal, { margin: 1, width: 220 });
    } catch (_) {}

    return {
        ...insRow,
        token: rawToken,
        url_portal: urlPortal,
        qr_data_url: qrDataUrl
    };
}

async function validarTokenAcceso(db, rawToken, rolEsperado = null, { touch = true } = {}) {
    const clean = String(rawToken || '').trim();
    if (!/^[a-z0-9_-]{16,128}$/i.test(clean)) {
        throw crearErrorHttp(401, 'Enlace de acceso inválido.');
    }
    const tokenHash = hashToken(clean);
    const res = await db.query(
        `SELECT * FROM public.pool_tokens_acceso
         WHERE token_hash = $1
         LIMIT 1`,
        [tokenHash]
    );
    if (res.rowCount === 0) {
        throw crearErrorHttp(404, 'Enlace no encontrado o caducado.');
    }
    const tok = res.rows[0];
    if (!tok.activo || tok.revocado_at) {
        throw crearErrorHttp(401, 'Este enlace fue revocado.');
    }
    if (tok.expires_at && new Date(tok.expires_at).getTime() <= Date.now()) {
        throw crearErrorHttp(401, 'Este enlace expiró.');
    }
    if (rolEsperado) {
        const permitidos = Array.isArray(rolEsperado) ? rolEsperado : [rolEsperado];
        if (!permitidos.includes(tok.rol)) {
            throw crearErrorHttp(403, 'El enlace no corresponde a este tipo de acceso.');
        }
    }

    if (touch) {
        await db.query(
            `UPDATE public.pool_tokens_acceso
             SET ultimo_uso_at = NOW(), cantidad_usos = cantidad_usos + 1
             WHERE id = $1`,
            [tok.id]
        ).catch(() => {});
    }

    return tok;
}

async function revocarTokenAcceso(db, tokenId, usuarioId = null) {
    const res = await db.query(
        `UPDATE public.pool_tokens_acceso
         SET activo = FALSE, revocado_at = NOW(), revocado_por_usuario_id = $2
         WHERE id = $1
         RETURNING *`,
        [Number(tokenId), usuarioId ? Number(usuarioId) : null]
    );
    if (res.rowCount === 0) throw crearErrorHttp(404, 'Token no encontrado.');
    return res.rows[0];
}

/**
 * Autentica un Cliente B2B existente mediante JWT de Supabase (solo app_metadata.cliente_id)
 * o LAB-OFFLINE-TOKEN en Modo Laboratorio.
 */
async function autenticarClienteB2BDesdeRequest(db, req) {
    const authHeader = req.headers.authorization || '';
    const userJson = await verificarJwtUsuarioSupabase(authHeader);

    let codigoCliente = '';
    if (userJson && userJson.es_lab) {
        const rawLabCli = String(req.headers['x-lab-cliente-codigo'] || req.query?.lab_cliente || '').trim().toUpperCase();
        codigoCliente = (rawLabCli && rawLabCli !== 'LAB-DEMO') ? rawLabCli : '';
    } else {
        // Seguridad crítica: nunca leer user_metadata para autorización
        codigoCliente = String(userJson?.app_metadata?.cliente_id || '').trim().toUpperCase();
    }

    if (!codigoCliente && !(userJson && userJson.es_lab)) {
        throw crearErrorHttp(403, 'La sesión B2B no tiene un cliente_id verificado en app_metadata.');
    }

    let cliRes;
    if (codigoCliente) {
        cliRes = await db.query(
            `SELECT bc.id, bc.codigo_bunker_cliente, bc.lomas_soft_id, bc.cliente_nombre, bc.razon_social,
                    bc.cuit_cuil, bc.condicion_iva, bc.domicilio_fiscal, bc.provincia,
                    bc.whatsapp_facturas, bc.email_facturas, bc.email_portal, bc.email_portal_nombre
             FROM public.bunker_clientes bc
             WHERE UPPER(bc.codigo_bunker_cliente) = $1
                OR bc.id::text = $1
                OR bc.lomas_soft_id::text = $1
             LIMIT 1`,
            [codigoCliente]
        );
    } else {
        cliRes = await db.query(
            `SELECT bc.id, bc.codigo_bunker_cliente, bc.lomas_soft_id, bc.cliente_nombre, bc.razon_social,
                    bc.cuit_cuil, bc.condicion_iva, bc.domicilio_fiscal, bc.provincia,
                    bc.whatsapp_facturas, bc.email_facturas, bc.email_portal, bc.email_portal_nombre
             FROM public.bunker_clientes bc
             WHERE UPPER(COALESCE(bc.codigo_bunker_cliente, '')) NOT LIKE 'CB-NODO-%'
             ORDER BY (CASE WHEN EXISTS (SELECT 1 FROM public.pool_ordenes po WHERE po.bunker_cliente_id = bc.id) THEN 0 ELSE 1 END), bc.id ASC
             LIMIT 1`
        );
    }
    if (cliRes.rowCount === 0) {
        throw crearErrorHttp(404, `Cliente B2B ${codigoCliente || 'LAB'} no encontrado en padrón LAMDA.`);
    }
    const cliente = cliRes.rows[0];

    const domRes = await db.query(
        `SELECT id, alias, direccion, localidad, provincia, codigo_postal,
                latitud, longitud, es_predeterminado, telefono_contacto, instrucciones_entrega
         FROM public.clientes_domicilios
         WHERE bunker_cliente_id = $1 AND COALESCE(activo, TRUE) = TRUE
         ORDER BY es_predeterminado DESC, id ASC`,
        [cliente.id]
    );

    return {
        user: userJson,
        cliente,
        domicilios: domRes.rows
    };
}

function generarCodigoOtp6() {
    return String(crypto.randomInt(100000, 999999));
}

function hashearOtp(otp, salt) {
    return crypto.scryptSync(String(otp), String(salt), 32).toString('hex');
}

function verificarHashOtp(otp, salt, expectedHex) {
    try {
        const comp = crypto.scryptSync(String(otp || ''), String(salt || ''), 32);
        const exp = Buffer.from(String(expectedHex || ''), 'hex');
        if (comp.length !== exp.length) return false;
        return crypto.timingSafeEqual(comp, exp);
    } catch {
        return false;
    }
}

async function solicitarOtpProspecto(db, { campanaId, whatsappRaw }) {
    const telCanonico = normalizarTelefonoCanonicoAR(whatsappRaw);
    if (!telCanonico || telCanonico.length < 10) {
        throw crearErrorHttp(400, 'Ingresá un número de WhatsApp válido (con código de área).');
    }

    const recent = await db.query(
        `SELECT COUNT(*)::int AS cnt
         FROM public.pool_prospecto_otp
         WHERE campana_id = $1 AND telefono_canonico = $2
           AND created_at > NOW() - INTERVAL '10 minutes'`,
        [Number(campanaId), telCanonico]
    );
    if ((recent.rows[0]?.cnt || 0) >= 4) {
        throw crearErrorHttp(429, 'Demasiadas solicitudes de código. Esperá unos minutos.');
    }

    const otp = generarCodigoOtp6();
    const salt = crypto.randomBytes(16).toString('hex');
    const otpHash = hashearOtp(otp, salt);
    const expiresAt = new Date(Date.now() + OTP_TTL_MIN * 60 * 1000);

    await db.query(
        `INSERT INTO public.pool_prospecto_otp (campana_id, telefono_canonico, otp_hash, salt, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [Number(campanaId), telCanonico, otpHash, salt, expiresAt]
    );

    const factUrl = String(process.env.FACTURACION_API_URL || `http://127.0.0.1:${process.env.FACTURACION_PORT || 3004}`).replace(/\/+$/, '');
    let waResult = { simulated: esModoLaboratorioPool(), sent: false };
    try {
        const resp = await fetch(`${factUrl}/facturacion/whatsapp/enviar-mensaje`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                destinatarios: telCanonico,
                mensajeTexto: `🔐 *LAMDA Pool Mayorista*\nTu código de verificación para confirmar la reserva es: *${otp}*\nVálido por ${OTP_TTL_MIN} minutos.`
            }),
            signal: AbortSignal.timeout(5000)
        });
        const j = await resp.json().catch(() => ({}));
        waResult = { sent: Boolean(resp.ok && j.success), simulated: Boolean(j.simulated || esModoLaboratorioPool()) };
    } catch (err) {
        waResult = { sent: false, simulated: esModoLaboratorioPool(), error: err.message };
    }

    return {
        telefono_canonico: telCanonico,
        expira_en_minutos: OTP_TTL_MIN,
        whatsapp: waResult,
        ...(esModoLaboratorioPool() ? { debug_otp_lab: otp } : {})
    };
}

async function verificarOtpProspecto(db, { campanaId, whatsappRaw, otpCode }) {
    const telCanonico = normalizarTelefonoCanonicoAR(whatsappRaw);
    const cleanOtp = String(otpCode || '').trim();
    if (!telCanonico || !/^\d{6}$/.test(cleanOtp)) {
        throw crearErrorHttp(400, 'Código OTP inválido (se requieren 6 dígitos).');
    }

    const res = await db.query(
        `SELECT * FROM public.pool_prospecto_otp
         WHERE campana_id = $1 AND telefono_canonico = $2 AND usado = FALSE
         ORDER BY id DESC LIMIT 1`,
        [Number(campanaId), telCanonico]
    );
    if (res.rowCount === 0) {
        throw crearErrorHttp(400, 'No hay un código activo para este WhatsApp. Solicitá uno nuevo.');
    }
    const row = res.rows[0];
    if (new Date(row.expires_at).getTime() <= Date.now()) {
        throw crearErrorHttp(400, 'El código OTP venció. Solicitá uno nuevo.');
    }
    if (row.intentos >= OTP_MAX_INTENTOS) {
        throw crearErrorHttp(429, 'Se superaron los intentos permitidos para este código.');
    }

    const ok = verificarHashOtp(cleanOtp, row.salt, row.otp_hash);
    if (!ok) {
        await db.query(`UPDATE public.pool_prospecto_otp SET intentos = intentos + 1 WHERE id = $1`, [row.id]);
        throw crearErrorHttp(400, 'El código ingresado es incorrecto.');
    }

    await db.query(`UPDATE public.pool_prospecto_otp SET usado = TRUE, usado_en = NOW() WHERE id = $1`, [row.id]);
    return { valid: true, telefono_canonico: telCanonico };
}

module.exports = {
    ROLES_TOKEN_VALIDOS,
    esModoLaboratorioPool,
    hashToken,
    construirUrlActorPool,
    crearTokenAcceso,
    validarTokenAcceso,
    revocarTokenAcceso,
    autenticarClienteB2BDesdeRequest,
    solicitarOtpProspecto,
    verificarOtpProspecto
};
