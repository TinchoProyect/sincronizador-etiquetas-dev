'use strict';

/**
 * Utilidades puras de identidad del comprador final en Nodos:
 * normalización AR 10 dígitos, validación de nombre y generación de tokens.
 * Módulo sin dependencias de BD ni servicios para evitar ciclos de require.
 */

const crypto = require('crypto');

const CONECTORES_NOMBRE_VECINO = new Set([
    'de', 'del', 'la', 'las', 'los', 'y', 'e', 'da', 'di', 'do', 'dos', 'san', 'santa', 'van', 'von'
]);

function normalizarWhatsappArgentina(raw = '') {
    const txt = String(raw ?? '').trim();
    if (!txt) {
        return { ok: true, valor: '', display: '', local10: '' };
    }
    let d = txt.replace(/\D+/g, '');
    if (d.startsWith('0054')) d = d.slice(2);
    if (d.startsWith('549') && d.length >= 12) {
        d = d.slice(3);
    } else if (d.startsWith('54') && d.length >= 12) {
        d = d.slice(2);
    }
    if (d.startsWith('0')) {
        d = d.slice(1);
    }
    if (d.length === 12) {
        if (d.startsWith('1115')) {
            d = '11' + d.slice(4);
        } else if (d.slice(3, 5) === '15') {
            d = d.slice(0, 3) + d.slice(5);
        } else if (d.slice(4, 6) === '15') {
            d = d.slice(0, 4) + d.slice(6);
        }
    }
    if (d.length === 11 && d.startsWith('9')) {
        d = d.slice(1);
    }
    if (!/^[1-9]\d{9}$/.test(d) || d.startsWith('15')) {
        return {
            ok: false,
            valor: '',
            display: '',
            local10: '',
            error: 'Ingresá un celular argentino válido de 10 dígitos (código de área + número, sin 0 ni 15). Ej: 221 670-2981 o 11 5555-4444.'
        };
    }
    const valor = `549${d}`;
    const display = d.startsWith('11')
        ? `+54 9 11 ${d.slice(2, 6)}-${d.slice(6)}`
        : `+54 9 ${d.slice(0, 3)} ${d.slice(3, 6)}-${d.slice(6)}`;
    return { ok: true, valor, display, local10: d };
}

function normalizarTelefonoVecinoNodo(rawTel = '') {
    let d = String(rawTel || '').replace(/\D+/g, '');
    if (!d) return '';

    const estandar = normalizarWhatsappArgentina(d);
    if (estandar.ok && estandar.local10) {
        return estandar.local10;
    }

    if (d.startsWith('00549') && d.length >= 14) {
        d = d.slice(5);
    } else if (d.startsWith('0054') && d.length >= 13) {
        d = d.slice(4);
    } else if (d.startsWith('549') && d.length >= 12) {
        d = d.slice(3);
    } else if (d.startsWith('54') && d.length >= 11) {
        d = d.slice(2);
    }

    if (d.startsWith('0') && d.length >= 11) {
        d = d.slice(1);
    }

    if (d.length === 12) {
        if (d.startsWith('1115')) {
            d = '11' + d.slice(4);
        } else if (/^[23]\d{2}15\d{7}$/.test(d)) {
            d = d.slice(0, 3) + d.slice(5);
        } else if (/^[23]\d{3}15\d{6}$/.test(d)) {
            d = d.slice(0, 4) + d.slice(6);
        }
    }

    if (d.length === 11 && d.startsWith('9')) {
        d = d.slice(1);
    }

    return d;
}

function validarWhatsappArgentino10(rawTel = '') {
    const d = normalizarTelefonoVecinoNodo(rawTel);
    if (!/^[1-9]\d{9}$/.test(d) || d.startsWith('15')) {
        return {
            ok: false,
            local10: '',
            wa549: '',
            display: '',
            error: 'Ingresá un número de WhatsApp argentino válido de 10 dígitos con código de área sin 0 ni 15 (ej: 221 456 7890).'
        };
    }
    const display = d.startsWith('11')
        ? `+54 9 11 ${d.slice(2, 6)}-${d.slice(6)}`
        : `+54 9 ${d.slice(0, 3)} ${d.slice(3, 6)}-${d.slice(6)}`;
    return {
        ok: true,
        local10: d,
        wa549: `549${d}`,
        display,
        error: ''
    };
}

function validarNombreApellidoVecino(rawNombre = '') {
    const limpio = String(rawNombre || '').trim().replace(/\s+/g, ' ');
    if (!limpio) {
        return { ok: false, nombreLimpio: '', error: 'Sumá nombre y apellido para identificar tu pedido.' };
    }
    const tokens = limpio.split(' ').filter(Boolean);
    const significativos = [];
    for (const tok of tokens) {
        const cleanTok = tok.replace(/^['’.-]+|['’.-]+$/g, '');
        if (!cleanTok) continue;
        if (/\d/.test(cleanTok) || !/^[\p{L}'’.-]+$/u.test(cleanTok)) {
            return { ok: false, nombreLimpio: limpio, error: 'Ingresá nombre y apellido reales sin números ni símbolos extraños.' };
        }
        const letras = (cleanTok.match(/\p{L}/gu) || []).length;
        const lower = cleanTok.toLowerCase();
        if (CONECTORES_NOMBRE_VECINO.has(lower)) {
            continue;
        }
        if (letras < 2) {
            return { ok: false, nombreLimpio: limpio, error: 'Sumá tu nombre y apellido completos (sin iniciales sueltas).' };
        }
        significativos.push(cleanTok);
    }
    if (significativos.length < 2) {
        return { ok: false, nombreLimpio: limpio, error: 'Sumá nombre y apellido para identificar tu pedido.' };
    }
    return { ok: true, nombreLimpio: limpio, error: '' };
}

function formatearCodigoVecinoNodo(nodoId, vecinoId) {
    const nPad = String(Number(nodoId || 1)).padStart(2, '0');
    const vPad = String(Number(vecinoId || 1)).padStart(4, '0');
    return `VEC-N${nPad}-${vPad}`;
}

const SESION_PORTAL_DIAS = 90;
const SESION_PORTAL_MS = SESION_PORTAL_DIAS * 24 * 60 * 60 * 1000;

function generarPortalTokenVecinoNodo() {
    return crypto.randomBytes(14).toString('hex');
}

function esSesionPortalTokenVigente(vecinoRow) {
    if (!vecinoRow || !vecinoRow.portal_token) return false;
    const refRaw =
        vecinoRow.ultimo_acceso_at ||
        vecinoRow.portal_token_emitido_at ||
        vecinoRow.updated_at ||
        vecinoRow.created_at ||
        null;
    if (!refRaw) return true;
    const refMs = new Date(refRaw).getTime();
    if (!Number.isFinite(refMs)) return true;
    return (Date.now() - refMs) <= SESION_PORTAL_MS;
}

module.exports = {
    SESION_PORTAL_DIAS,
    SESION_PORTAL_MS,
    normalizarWhatsappArgentina,
    normalizarTelefonoVecinoNodo,
    validarWhatsappArgentino10,
    validarNombreApellidoVecino,
    formatearCodigoVecinoNodo,
    generarPortalTokenVecinoNodo,
    esSesionPortalTokenVigente
};
