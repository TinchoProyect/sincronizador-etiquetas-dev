'use strict';

/**
 * Despachador Modular de Códigos OTP vía Meta WhatsApp Cloud API (WABA).
 * ----------------------------------------------------------------------
 * Utiliza el chip oficial dedicado (+54 9 221 536-1147) y la plantilla
 * AUTHENTICATION ya aprobada `otp_acceso_tienda_v1` (es_AR, botón COPY_CODE).
 *
 * Aislamiento estricto:
 * - Para `scope === 'web_contacto'`, se gobierna exclusivamente con el flag
 *   `META_WA_WEB_CONTACTO_OTP=true` y tope diario `META_WA_WEB_OTP_MAX_DIA` (default 80),
 *   sin alterar `META_WA_ALLOW_OUTBOUND_OTP` (flujo $0 Click-to-Verify en Tiendas Barriales).
 * - En Modo Laboratorio (`DB_NAME === 'etiquetas_pruebas'` o `LAMDA_MODO_LABORATORIO === 'true'`),
 *   JAMÁS contacta `graph.facebook.com`: simula el envío y guarda el último código en memoria
 *   solo para pruebas automatizadas.
 */

const {
    obtenerConfigMetaWhatsapp,
    construirUrlGraphMeta
} = require('./metaWhatsappConfig');

let _ultimoDespachoLab = null;

function esModoLaboratorioMetaOtp() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    return dbName === 'etiquetas_pruebas' || flagLab === 'true' || flagLab === '1';
}

function obtenerUltimoDespachoLabMetaOtp() {
    return _ultimoDespachoLab;
}

function limpiarUltimoDespachoLabMetaOtp() {
    _ultimoDespachoLab = null;
}

function obtenerConfigWebContactoOtp() {
    const base = obtenerConfigMetaWhatsapp();
    const habilitadoWebFlag = String(process.env.META_WA_WEB_CONTACTO_OTP || '').trim().toLowerCase() === 'true';
    const maxDiaWeb = Math.max(1, Math.min(2000, Math.round(Number(process.env.META_WA_WEB_OTP_MAX_DIA || 80) || 80)));
    const templateName = String(base.templateName || 'otp_acceso_tienda_v1').trim();
    const credencialesListas = Boolean(base.phoneNumberId && base.accessToken && templateName);
    const habilitadoWebContacto = Boolean(habilitadoWebFlag && credencialesListas);

    return {
        ...base,
        templateName,
        habilitadoWebFlag,
        credencialesListas,
        habilitadoWebContacto,
        maxDiaWeb
    };
}

/**
 * Envía un código OTP de verificación mediante plantilla AUTHENTICATION de Meta Cloud API.
 * @param {Object} params
 * @param {string} params.toWa - Número destino E.164 sin `+` (ej: `5492215551234`)
 * @param {string} params.codigo - Código OTP numérico (ej: `'4821'`)
 * @param {string} [params.scope='web_contacto'] - Contexto de consumo (`'web_contacto'` u otro)
 * @param {boolean} [params._testForceMetaError=false] - Solo para tests unitarios
 */
async function despacharOtpPlantillaMeta({
    toWa,
    codigo,
    scope = 'web_contacto',
    _testForceMetaError = false
} = {}) {
    const toClean = String(toWa || '').replace(/\D/g, '').trim();
    const codClean = String(codigo || '').replace(/\D/g, '').trim();

    if (!toClean || toClean.length < 10) {
        return { ok: false, status: 400, code: 'TELEFONO_INVALIDO', error: 'Número de WhatsApp destino inválido.' };
    }
    if (!codClean || codClean.length < 4) {
        return { ok: false, status: 400, code: 'CODIGO_INVALIDO', error: 'Código de verificación inválido.' };
    }

    if (_testForceMetaError) {
        return { ok: false, status: 503, code: 'META_API_ERROR', error_code: 131031, error: 'Error simulado Meta Cloud API.' };
    }

    const cfg = obtenerConfigWebContactoOtp();

    // 🔒 Blindaje estricto de Modo Laboratorio: jamás dispara llamadas reales a Meta Graph API
    if (esModoLaboratorioMetaOtp()) {
        _ultimoDespachoLab = {
            to: toClean,
            codigo: codClean,
            scope,
            template: cfg.templateName,
            waba_number: cfg.wabaNumber || '5492215361147',
            at: new Date().toISOString()
        };
        console.log(`🔒 [META-WA-OTP-LAB] OTP simulado para +${toClean} (plantilla: ${cfg.templateName}, scope: ${scope}).`);
        return {
            ok: true,
            simulated_lab: true,
            template: cfg.templateName,
            to: toClean,
            message_id: `lab_wamid_${Date.now()}`
        };
    }

    // Validación de flag dedicado en Producción
    if (scope === 'web_contacto' && !cfg.habilitadoWebContacto) {
        return {
            ok: false,
            status: 503,
            code: 'META_WEB_OTP_DESHABILITADO',
            error: 'La verificación automática por WhatsApp no está habilitada en este momento.'
        };
    }
    if (!cfg.credencialesListas) {
        return {
            ok: false,
            status: 503,
            code: 'META_CRED_INCOMPLETAS',
            error: 'Configuración de WhatsApp Cloud API incompleta.'
        };
    }

    try {
        const url = construirUrlGraphMeta(`${encodeURIComponent(cfg.phoneNumberId)}/messages`, cfg.graphApiVersion);
        const resp = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${cfg.accessToken}`
            },
            body: JSON.stringify({
                messaging_product: 'whatsapp',
                to: toClean,
                type: 'template',
                template: {
                    name: cfg.templateName,
                    language: { code: 'es_AR' },
                    components: [
                        { type: 'body', parameters: [{ type: 'text', text: codClean }] },
                        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: codClean }] }
                    ]
                }
            }),
            signal: AbortSignal.timeout(10000)
        });
        const json = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            console.error('[META-WA-OTP] Graph API error:', resp.status, json?.error?.code, json?.error?.message);
            return {
                ok: false,
                status: resp.status,
                code: 'META_API_ERROR',
                error_code: json?.error?.code || null,
                error: json?.error?.message || 'Error enviando plantilla Auth WABA'
            };
        }
        return {
            ok: true,
            simulated_lab: false,
            template: cfg.templateName,
            to: toClean,
            message_id: json?.messages?.[0]?.id || null
        };
    } catch (err) {
        console.error('[META-WA-OTP] Excepción despachando OTP:', err.message);
        return {
            ok: false,
            status: 503,
            code: 'META_NETWORK_ERROR',
            error: err.message
        };
    }
}

module.exports = {
    esModoLaboratorioMetaOtp,
    obtenerConfigWebContactoOtp,
    despacharOtpPlantillaMeta,
    obtenerUltimoDespachoLabMetaOtp,
    limpiarUltimoDespachoLabMetaOtp
};
