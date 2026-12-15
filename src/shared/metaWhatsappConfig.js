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
    const templateName = String(process.env.META_WA_AUTH_TEMPLATE_NAME || 'otp_acceso_tienda_v1').trim();
    const outboundMaxDiaGlobal = Math.max(1, Math.min(5000, Math.round(Number(process.env.META_WA_OUTBOUND_MAX_DIA_GLOBAL || 150) || 150)));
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
        templateName,
        outboundMaxDiaGlobal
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
        allow_outbound_otp: cfg.allowOutbound,
        auth_template_name: cfg.templateName || null,
        outbound_max_dia_global: cfg.outboundMaxDiaGlobal,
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

function calcularSha256Prefijo(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);
}

function escaparUnicodeLower(str = '') {
    return String(str).replace(/[^\x00-\x7f]/g, (ch) => (
        '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')
    ));
}

function escaparSlashesSinDuplicar(str = '') {
    return String(str).split('\\/').map((p) => p.replace(/\//g, '\\/')).join('\\/');
}

function verificarFirmaXHubSignature256(rawBodyBuf, signatureHeader = '', secretOverride = '', opts = {}) {
    const cfg = obtenerConfigMetaWhatsapp();
    const secret = String(secretOverride || cfg.appSecret || '').trim();
    if (!secret) {
        return {
            ok: false,
            code: 'META_APP_SECRET_NO_CONFIGURADO',
            message: 'META_APP_SECRET / META_WA_APP_SECRET no configurado.',
            diagnostico: {
                motivo: 'SECRET_NO_CONFIGURADO',
                raw_body_is_buffer: Buffer.isBuffer(rawBodyBuf),
                raw_body_len: Buffer.isBuffer(rawBodyBuf) ? rawBodyBuf.length : 0
            }
        };
    }
    const isBuf = Buffer.isBuffer(rawBodyBuf);
    const rawBuf = isBuf
        ? rawBodyBuf
        : Buffer.from(typeof rawBodyBuf === 'string' ? rawBodyBuf : JSON.stringify(rawBodyBuf || {}), 'utf8');
    const sigHdr = String(signatureHeader || '').trim();
    if (!sigHdr.startsWith('sha256=')) {
        return {
            ok: false,
            code: 'FIRMA_WEBHOOK_INVALIDA',
            message: 'Cabecera X-Hub-Signature-256 ausente o inválida.',
            diagnostico: {
                motivo: sigHdr ? 'FORMATO_CABECERA_INVALIDO' : 'CABECERA_AUSENTE',
                raw_body_is_buffer: isBuf,
                raw_body_len: rawBuf.length,
                raw_body_sha256_prefix: calcularSha256Prefijo(rawBuf),
                sig_header_present: Boolean(sigHdr),
                sig_header_prefix: sigHdr ? sigHdr.slice(0, 19) : null,
                expected_prefix: null
            }
        };
    }
    const expectedHex = crypto
        .createHmac('sha256', secret)
        .update(rawBuf)
        .digest('hex');
    const receivedHex = sigHdr.slice('sha256='.length).trim().toLowerCase();
    if (!compararHexTiempoConstante(receivedHex, expectedHex)) {
        const rawStr = rawBuf.toString('utf8');
        const hmacSha256DeStr = (s, key = secret) => crypto
            .createHmac('sha256', key)
            .update(Buffer.from(s, 'utf8'))
            .digest('hex');

        const rawHasNonAscii = /[^\x00-\x7f]/.test(rawStr);
        const rawHasUnicodeEscape = /\\u[0-9a-fA-F]{4}/.test(rawStr);
        const rawHasEscapedSlash = rawStr.includes('\\/');
        const rawStartsHex = rawBuf.subarray(0, 12).toString('hex');
        const rawEndsHex = rawBuf.subarray(Math.max(0, rawBuf.length - 8)).toString('hex');

        let matchesJsonStringify = null;
        let matchesJsonStringifyEscapedSlash = null;
        let rawEqualsJsonStringify = null;
        let jsonStringifyByteLen = null;
        if (opts && typeof opts.bodyObj === 'object' && opts.bodyObj !== null) {
            try {
                const strCompact = JSON.stringify(opts.bodyObj);
                const bufCompact = Buffer.from(strCompact, 'utf8');
                jsonStringifyByteLen = bufCompact.length;
                rawEqualsJsonStringify = Buffer.compare(rawBuf, bufCompact) === 0;
                const hmacCompact = hmacSha256DeStr(strCompact);
                matchesJsonStringify = compararHexTiempoConstante(receivedHex, hmacCompact);

                const strEscSlash = escaparSlashesSinDuplicar(strCompact);
                const hmacEscSlash = hmacSha256DeStr(strEscSlash);
                matchesJsonStringifyEscapedSlash = compararHexTiempoConstante(receivedHex, hmacEscSlash);
            } catch (_) {}
        }

        const strUnicodeEscaped = escaparUnicodeLower(rawStr);
        const rawUnicodeEscapedMatches = compararHexTiempoConstante(receivedHex, hmacSha256DeStr(strUnicodeEscaped));
        const rawUnicodeEscapedAndSlashMatches = compararHexTiempoConstante(
            receivedHex,
            hmacSha256DeStr(escaparSlashesSinDuplicar(strUnicodeEscaped))
        );

        let rawUnicodeUnescapedMatches = false;
        if (rawHasUnicodeEscape) {
            const unescaped = rawStr.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => (
                String.fromCharCode(parseInt(hex, 16))
            ));
            rawUnicodeUnescapedMatches = compararHexTiempoConstante(receivedHex, hmacSha256DeStr(unescaped));
        }

        let rawSlashUnescapedMatches = false;
        if (rawHasEscapedSlash) {
            rawSlashUnescapedMatches = compararHexTiempoConstante(
                receivedHex,
                hmacSha256DeStr(rawStr.replace(/\\\//g, '/'))
            );
        }

        const rawTrimmedMatches = compararHexTiempoConstante(receivedHex, hmacSha256DeStr(rawStr.trim()));
        const verifyTokenAsSecretMatches = cfg.verifyToken
            ? compararHexTiempoConstante(receivedHex, crypto.createHmac('sha256', cfg.verifyToken).update(rawBuf).digest('hex'))
            : false;

        const rawSpecialAsciiChars = [...new Set(rawStr.replace(/[a-zA-Z0-9\s]/g, '').split(''))].sort();
        const rawEqEscapedMatches = compararHexTiempoConstante(
            receivedHex,
            hmacSha256DeStr(rawStr.replace(/=/g, '\\u003d'))
        );
        const rawPlusEscapedMatches = compararHexTiempoConstante(
            receivedHex,
            hmacSha256DeStr(rawStr.replace(/\+/g, '\\u002b'))
        );
        const strHtmlHexEscaped = rawStr
            .replace(/</g, '\\u003c')
            .replace(/>/g, '\\u003e')
            .replace(/&/g, '\\u0026')
            .replace(/'/g, '\\u0027')
            .replace(/=/g, '\\u003d');
        const rawHtmlHexEscapedMatches = compararHexTiempoConstante(
            receivedHex,
            hmacSha256DeStr(strHtmlHexEscaped)
        );
        const rawHtmlHexAndSlashMatches = compararHexTiempoConstante(
            receivedHex,
            hmacSha256DeStr(escaparSlashesSinDuplicar(strHtmlHexEscaped))
        );
        const rawPlusLfMatches = compararHexTiempoConstante(
            receivedHex,
            hmacSha256DeStr(rawStr + '\n')
        );
        const rawPlusCrlfMatches = compararHexTiempoConstante(
            receivedHex,
            hmacSha256DeStr(rawStr + '\r\n')
        );
        const secretHexBytesMatches = /^[0-9a-f]{32}$/i.test(secret)
            ? compararHexTiempoConstante(
                receivedHex,
                crypto.createHmac('sha256', Buffer.from(secret, 'hex')).update(rawBuf).digest('hex')
            )
            : false;
        const secretUpperMatches = compararHexTiempoConstante(
            receivedHex,
            crypto.createHmac('sha256', secret.toUpperCase()).update(rawBuf).digest('hex')
        );
        const appIdPipeSecretMatches = cfg.appId
            ? compararHexTiempoConstante(
                receivedHex,
                crypto.createHmac('sha256', `${cfg.appId}|${secret}`).update(rawBuf).digest('hex')
            )
            : false;

        const sha1Hdr = opts && opts.sha1Header ? String(opts.sha1Header).trim() : '';
        let sha1HeaderMatches = null;
        let sha1HeaderPrefix = null;
        let sha1ExpectedPrefix = null;
        if (sha1Hdr.startsWith('sha1=')) {
            const receivedSha1 = sha1Hdr.slice('sha1='.length).trim().toLowerCase();
            const expectedSha1 = crypto.createHmac('sha1', secret).update(rawBuf).digest('hex');
            sha1HeaderMatches = compararHexTiempoConstante(receivedSha1, expectedSha1);
            sha1HeaderPrefix = receivedSha1.slice(0, 12);
            sha1ExpectedPrefix = expectedSha1.slice(0, 12);
        }

        return {
            ok: false,
            code: 'FIRMA_WEBHOOK_INVALIDA',
            message: 'Firma criptográfica del webhook Meta inválida.',
            diagnostico: {
                motivo: 'HMAC_MISMATCH',
                secret_sha256_prefix: calcularSha256Prefijo(Buffer.from(secret, 'utf8')),
                raw_body_is_buffer: isBuf,
                raw_body_len: rawBuf.length,
                raw_body_sha256_prefix: calcularSha256Prefijo(rawBuf),
                raw_has_non_ascii: rawHasNonAscii,
                raw_has_unicode_escape: rawHasUnicodeEscape,
                raw_has_escaped_slash: rawHasEscapedSlash,
                raw_special_ascii_chars: rawSpecialAsciiChars,
                raw_starts_hex: rawStartsHex,
                raw_ends_hex: rawEndsHex,
                raw_equals_json_stringify: rawEqualsJsonStringify,
                json_stringify_byte_len: jsonStringifyByteLen,
                sig_header_present: true,
                sig_header_len: receivedHex.length,
                sig_header_prefix: receivedHex.slice(0, 12),
                expected_prefix: expectedHex.slice(0, 12),
                matches_json_stringify: matchesJsonStringify,
                matches_json_stringify_escaped_slash: matchesJsonStringifyEscapedSlash,
                raw_unicode_escaped_matches: rawUnicodeEscapedMatches,
                raw_unicode_escaped_and_slash_matches: rawUnicodeEscapedAndSlashMatches,
                raw_unicode_unescaped_matches: rawUnicodeUnescapedMatches,
                raw_slash_unescaped_matches: rawSlashUnescapedMatches,
                raw_eq_escaped_matches: rawEqEscapedMatches,
                raw_plus_escaped_matches: rawPlusEscapedMatches,
                raw_html_hex_escaped_matches: rawHtmlHexEscapedMatches,
                raw_html_hex_and_slash_matches: rawHtmlHexAndSlashMatches,
                raw_plus_lf_matches: rawPlusLfMatches,
                raw_plus_crlf_matches: rawPlusCrlfMatches,
                secret_hex_bytes_matches: secretHexBytesMatches,
                secret_upper_matches: secretUpperMatches,
                app_id_pipe_secret_matches: appIdPipeSecretMatches,
                raw_trimmed_matches: rawTrimmedMatches,
                verify_token_as_secret_matches: verifyTokenAsSecretMatches,
                sha1_header_present: Boolean(sha1Hdr),
                sha1_header_matches: sha1HeaderMatches,
                sha1_header_prefix: sha1HeaderPrefix,
                sha1_expected_prefix: sha1ExpectedPrefix
            }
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
