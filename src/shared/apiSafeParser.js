(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        const api = factory();
        root.parsearRespuestaApiSegura = api.parsearRespuestaApiSegura;
        root.LamdaApiSafeParser = api;
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    /**
     * Parsea una respuesta HTTP (`fetch` Response) de forma tolerante ante respuestas HTML de proxy
     * (Cloudflare 502/503/504/520/522/524 o Nginx) evitando excepciones `Unexpected token '<' is not valid JSON`.
     *
     * @param {Response} resp
     * @returns {Promise<{
     *   ok: boolean,
     *   status: number,
     *   isJson: boolean,
     *   isHtml: boolean,
     *   incierto: boolean,
     *   estado_entrega: string,
     *   data: object|null,
     *   rawText: string,
     *   message: string
     * }>}
     */
    async function parsearRespuestaApiSegura(resp) {
        if (!resp) {
            return {
                ok: false,
                status: 0,
                isJson: false,
                isHtml: false,
                incierto: true,
                estado_entrega: 'INCIERTO_RED',
                data: null,
                rawText: '',
                message: 'Entrega incierta — sin respuesta del servidor. Verificar en CRM WhatsApp antes de reenviar.'
            };
        }

        const status = Number(resp.status || 0);
        const contentType = String(
            (resp.headers && typeof resp.headers.get === 'function')
                ? (resp.headers.get('content-type') || '')
                : (resp.headers && resp.headers['content-type']) || ''
        ).toLowerCase();

        let rawText = '';
        try {
            rawText = typeof resp.text === 'function' ? String(await resp.text() || '') : '';
        } catch (_readErr) {
            return {
                ok: false,
                status,
                isJson: false,
                isHtml: false,
                incierto: true,
                estado_entrega: 'INCIERTO_RED',
                data: null,
                rawText: '',
                message: 'Entrega incierta — se cortó la lectura de respuesta. Verificar en CRM WhatsApp antes de reenviar.'
            };
        }

        const trimmed = rawText.trim();
        const pareceHtml = contentType.includes('text/html')
            || /^<!doctype\s+html/i.test(trimmed)
            || /^<html[\s>]/i.test(trimmed)
            || /^<\s*(head|body|title|h1|center)\b/i.test(trimmed);

        if (trimmed && !pareceHtml) {
            try {
                const parsed = JSON.parse(trimmed);
                const okFlag = parsed && typeof parsed === 'object'
                    ? (parsed.success === true || parsed.ok === true)
                    : true;
                const ok = Boolean(resp.ok && okFlag);
                const estadoEntrega = (parsed && parsed.estado_entrega)
                    ? String(parsed.estado_entrega)
                    : (ok ? 'ENVIADO' : ((status === 408 || status === 504) ? 'INCIERTO_TIMEOUT' : 'ERROR'));
                const incierto = !ok && (
                    status === 408 ||
                    status === 502 ||
                    status === 503 ||
                    status === 504 ||
                    estadoEntrega === 'INCIERTO_TIMEOUT' ||
                    estadoEntrega === 'INCIERTO_RED' ||
                    estadoEntrega === 'INCIERTO_PROXY_HTML'
                );
                const msgBase = (parsed && (parsed.message || parsed.error))
                    ? String(parsed.message || parsed.error)
                    : (ok ? 'OK' : `Error HTTP ${status}`);
                const message = (incierto && !/verificar en crm/i.test(msgBase))
                    ? `Entrega incierta (${msgBase}) — verificar en CRM WhatsApp antes de reenviar.`
                    : msgBase;

                return {
                    ok,
                    status,
                    isJson: true,
                    isHtml: false,
                    incierto,
                    estado_entrega: estadoEntrega,
                    data: parsed,
                    rawText: trimmed,
                    message
                };
            } catch (_jsonErr) {
                // Caer en respuesta no-JSON controlada debajo
            }
        }

        const statusLabel = status ? `HTTP ${status}` : 'sin código HTTP';
        return {
            ok: false,
            status,
            isJson: false,
            isHtml: pareceHtml,
            incierto: true,
            estado_entrega: 'INCIERTO_PROXY_HTML',
            data: null,
            rawText: trimmed.slice(0, 300),
            message: `Entrega incierta (${statusLabel}) — verificar en CRM WhatsApp antes de reenviar.`
        };
    }

    return { parsearRespuestaApiSegura };
}));
