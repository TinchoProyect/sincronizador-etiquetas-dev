'use strict';

/**
 * Configuración Transversal Centralizada de Meta WhatsApp Cloud API (WABA)
 * -------------------------------------------------------------------------
 * Fuente única de verdad para Tiendas Nodos, CRM WhatsApp, alertas, scripts
 * y automatizaciones del ecosistema LAMDA sin duplicar lecturas de `process.env`.
 */

const crypto = require('crypto');

const DEFAULT_GRAPH_API_VERSION = 'v21.0';

function normalizarNumeroE164SinMas(raw = '') {
    return String(raw || '').replace(/\D+/g, '').trim();
}

function normalizarVersionGraphMeta(raw = DEFAULT_GRAPH_API_VERSION) {
    const s = String(raw || DEFAULT_GRAPH_API_VERSION).trim();
    return /^v\d+\.\d+$/i.test(s) ? s.toLowerCase() : DEFAULT_GRAPH_API_VERSION;
}

function enmascararSecretoMeta(val = '') {
    const s = String(val || '').trim();
    if (!s) return null;
    if (s.length <= 8) return `${s.slice(0, 2)}*** (len=${s.length})`;
    return `${s.slice(0, 6)}...${s.slice(-4)} (len=${s.length})`;
}

function compararHexTiempoConstante(aHex = '', bHex = '') {
    const aBuf = Buffer.from(String(aHex || ''), 'utf8');
    const bBuf = Buffer.from(String(bHex || ''), 'utf8');
    if (aBuf.length === 0 || aBuf.length !== bBuf.length) return false;
    return crypto.timingSafeEqual(aBuf, bBuf);
}

/**
 * Lee y normaliza todas las variables maestras de Meta / WABA con soporte dual de alias:
 * - Primarias `META_WA_*` / `META_*`
 * - Alias compatibles `WHATSAPP_*` / `META_APP_SECRET`
 */
function obtenerConfigMetaWhatsapp() {
    const businessId = String(process.env.META_BUSINESS_ID || '').trim();
    const appId = String(process.env.META_APP_ID || '').trim();
    const systemUserId = String(process.env.META_SYSTEM_USER_ID || '').trim();
    const systemUserGraphId = String(process.env.META_SYSTEM_USER_GRAPH_ID || '').trim();
    const wabaId = String(process.env.META_WA_WABA_ID || process.env.WHATSAPP_WABA_ID || '').trim();
    const phoneNumberId = String(process.env.META_WA_PHONE_NUMBER_ID || process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
    const wabaNumber = normalizarNumeroE164SinMas(
        process.env.META_WA_WABA_NUMBER || process.env.WHATSAPP_PHONE_NUMBER || ''
    );
    const accessToken = String(process.env.META_WA_ACCESS_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
    const appSecret = String(process.env.META_WA_APP_SECRET || process.env.META_APP_SECRET || '').trim();
    const verifyToken = String(process.env.META_WA_VERIFY_TOKEN || process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
    const graphApiVersion = normalizarVersionGraphMeta(process.env.META_GRAPH_API_VERSION || DEFAULT_GRAPH_API_VERSION);
    const allowOutbound = String(process.env.META_WA_ALLOW_OUTBOUND_OTP || '').trim().toLowerCase() === 'true';
    const templateName = String(process.env.META_WA_AUTH_TEMPLATE_NAME || '').trim();
    const tiendasActivo = String(process.env.META_WA_TIENDAS_ACTIVO || '').trim().toLowerCase() === 'true';

    const credencialesCompletas = Boolean(phoneNumberId && accessToken && appSecret);
    const activo = Boolean(tiendasActivo && credencialesCompletas && wabaNumber);

    return {
        activo,
        tiendasActivo,
        credencialesCompletas,
        businessId,
        appId,
        systemUserId,
        systemUserGraphId,
        wabaId,
        phoneNumberId,
        wabaNumber,
        accessToken,
        appSecret,
        verifyToken,
        graphApiVersion,
        allowOutbound,
        templateName
    };
}

/**
 * Devuelve una vista segura para diagnósticos/logs sin exponer secretos crudos.
 */
function obtenerConfigMetaWhatsappEnmascarada() {
    const cfg = obtenerConfigMetaWhatsapp();
    return {
        graph_api_version: cfg.graphApiVersion,
        business_id: cfg.businessId || null,
        app_id: cfg.appId || null,
        system_user_id: cfg.systemUserId || null,
        system_user_graph_id: cfg.systemUserGraphId || null,
        waba_id: cfg.wabaId || null,
        phone_number_id: cfg.phoneNumberId || null,
        waba_number: cfg.wabaNumber || null,
        tiendas_activo: cfg.tiendasActivo,
        credenciales_completas: cfg.credencialesCompletas,
        activo_en_tiendas: cfg.activo,
        access_token: enmascararSecretoMeta(cfg.accessToken),
        app_secret: enmascararSecretoMeta(cfg.appSecret),
        verify_token: enmascararSecretoMeta(cfg.verifyToken)
    };
}

function construirUrlGraphMeta(relativePath = '', versionOverride = '') {
    const cfg = obtenerConfigMetaWhatsapp();
    const ver = versionOverride ? normalizarVersionGraphMeta(versionOverride) : cfg.graphApiVersion;
    const cleanPath = String(relativePath || '').replace(/^\/+/, '');
    return `https://graph.facebook.com/${ver}/${cleanPath}`;
}

function verificarFirmaXHubSignature256(rawBodyBuf, signatureHeader = '', secretOverride = '') {
    const cfg = obtenerConfigMetaWhatsapp();
    const secret = String(secretOverride || cfg.appSecret || '').trim();
    if (!secret) {
        return {
            ok: false,
            code: 'META_APP_SECRET_NO_CONFIGURADO',
            message: 'META_APP_SECRET / META_WA_APP_SECRET no configurado.'
        };
    }
    const sigHdr = String(signatureHeader || '').trim();
    if (!sigHdr.startsWith('sha256=')) {
        return {
            ok: false,
            code: 'FIRMA_WEBHOOK_INVALIDA',
            message: 'Cabecera X-Hub-Signature-256 ausente o inválida.'
        };
    }
    const rawBuf = Buffer.isBuffer(rawBodyBuf)
        ? rawBodyBuf
        : Buffer.from(typeof rawBodyBuf === 'string' ? rawBodyBuf : JSON.stringify(rawBodyBuf || {}), 'utf8');
    const expectedHex = crypto
        .createHmac('sha256', secret)
        .update(rawBuf)
        .digest('hex');
    const receivedHex = sigHdr.slice('sha256='.length).trim().toLowerCase();
    if (!compararHexTiempoConstante(receivedHex, expectedHex)) {
        return {
            ok: false,
            code: 'FIRMA_WEBHOOK_INVALIDA',
            message: 'Firma criptográfica del webhook Meta inválida.'
        };
    }
    return { ok: true };
}

module.exports = {
    DEFAULT_GRAPH_API_VERSION,
    normalizarNumeroE164SinMas,
    normalizarVersionGraphMeta,
    enmascararSecretoMeta,
    compararHexTiempoConstante,
    obtenerConfigMetaWhatsapp,
    obtenerConfigMetaWhatsappEnmascarada,
    construirUrlGraphMeta,
    verificarFirmaXHubSignature256
};
