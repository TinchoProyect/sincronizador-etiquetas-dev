'use strict';

const CANONICAL_PORTAL_B2B_URL = 'https://portal.lamdaser.com';
const LEGACY_WORKERS_PORTAL_URL = 'https://proud-darkness-ac3d.miserrano75.workers.dev';
const ALLOWED_PORTAL_B2B_ORIGINS = [
    CANONICAL_PORTAL_B2B_URL,
    LEGACY_WORKERS_PORTAL_URL
];

function isLabRuntimeEnv() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    return dbName === 'etiquetas_pruebas' || flagLab === 'true' || flagLab === '1';
}

function normalizeUrlOrigin(rawUrl) {
    const clean = String(rawUrl || '').trim().replace(/\/+$/, '');
    if (!clean) return '';
    try {
        return new URL(clean).origin;
    } catch {
        return clean;
    }
}

/**
 * Fuente única de verdad para la URL canónica del Portal B2B.
 * Ignora placeholders locales de laboratorio (127.0.0.1:59999 / localhost) salvo allowLocal=true.
 */
function getPortalB2BUrl(options = {}) {
    const allowLocal = Boolean(options && options.allowLocal);
    const rawEnv = String(process.env.B2B_PORTAL_URL || '').trim().replace(/\/+$/, '');
    if (!rawEnv) {
        return CANONICAL_PORTAL_B2B_URL;
    }
    const lower = rawEnv.toLowerCase();
    if (lower.includes('59999')) {
        return CANONICAL_PORTAL_B2B_URL;
    }
    if (!allowLocal && (lower.includes('127.0.0.1') || lower.includes('localhost'))) {
        return CANONICAL_PORTAL_B2B_URL;
    }
    if (/^https?:\/\//i.test(rawEnv)) {
        return rawEnv;
    }
    return CANONICAL_PORTAL_B2B_URL;
}

/**
 * Resuelve el origin seguro para redirectTo en Magic Links, preservando
 * si el usuario opera desde el host .workers.dev histórico o el dominio canónico.
 */
function resolverRedirectOriginB2B(req) {
    const candidate = req?.headers?.origin || req?.headers?.referer || '';
    const parsedOrigin = normalizeUrlOrigin(candidate);
    if (parsedOrigin) {
        if (ALLOWED_PORTAL_B2B_ORIGINS.includes(parsedOrigin)) {
            return parsedOrigin;
        }
        if (
            isLabRuntimeEnv() &&
            /^http:\/\/(localhost|127\.0\.0\.1)(:5173)?$/i.test(parsedOrigin)
        ) {
            return parsedOrigin;
        }
    }
    return getPortalB2BUrl();
}

module.exports = {
    CANONICAL_PORTAL_B2B_URL,
    LEGACY_WORKERS_PORTAL_URL,
    ALLOWED_PORTAL_B2B_ORIGINS,
    getPortalB2BUrl,
    resolverRedirectOriginB2B
};
