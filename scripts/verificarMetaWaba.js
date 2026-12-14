#!/usr/bin/env node
/**
 * Verificador y Autodescubridor de Meta WhatsApp Cloud API (WABA)
 * ----------------------------------------------------------------
 * Usa la configuración transversal `src/shared/metaWhatsappConfig.js`.
 * Jamás hardcodea secretos ni imprime tokens completos en consola.
 *
 * Flags:
 *   --debug-token         Consulta /debug_token en Graph API
 *   --discover            Resuelve WABA y Phone Numbers (consulta directa a WHATSAPP_WABA_ID si existe)
 *   --write-env           Persiste los IDs descubiertos en .env (sin sobreescribir tokens)
 *   --send-test=+549...   Dispara plantilla `hello_world` de prueba vía Cloud API
 */

'use strict';

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const {
    obtenerConfigMetaWhatsapp,
    obtenerConfigMetaWhatsappEnmascarada,
    construirUrlGraphMeta
} = require('../src/shared/metaWhatsappConfig');

const ROOT_DIR = path.resolve(__dirname, '..');
const ENV_PATH = path.join(ROOT_DIR, '.env');

async function graphGet(urlPath, token, versionOverride = '') {
    const url = urlPath.startsWith('http') ? urlPath : construirUrlGraphMeta(urlPath, versionOverride);
    const resp = await fetch(url, {
        method: 'GET',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        signal: AbortSignal.timeout(15000)
    });
    const json = await resp.json().catch(() => ({}));
    return { status: resp.status, ok: resp.ok, data: json };
}

function upsertEnvKeys(updates = {}) {
    const raw = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf8') : '';
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const lines = raw ? raw.split(/\r?\n/) : [];

    for (const [key, value] of Object.entries(updates)) {
        if (value === undefined || value === null) continue;
        const cleanVal = String(value).replace(/[\r\n]/g, '').trim();
        const idx = lines.findIndex(l => new RegExp(`^\\s*${key}\\s*=`).test(l));
        if (idx >= 0) {
            lines[idx] = `${key}=${cleanVal}`;
        } else {
            lines.push(`${key}=${cleanVal}`);
        }
        process.env[key] = cleanVal;
    }

    const out = lines.join(eol).replace(/(\r?\n)*$/, '') + eol;
    fs.writeFileSync(ENV_PATH, out, 'utf8');
}

async function consultarDebugToken(cfg) {
    if (!cfg.accessToken || !cfg.appId || !cfg.appSecret) {
        throw new Error('Faltan WHATSAPP_ACCESS_TOKEN, META_APP_ID o META_APP_SECRET para consultar /debug_token.');
    }
    const appToken = `${cfg.appId}|${cfg.appSecret}`;
    const qs = `input_token=${encodeURIComponent(cfg.accessToken)}&access_token=${encodeURIComponent(appToken)}`;
    const res = await graphGet(`debug_token?${qs}`, null, cfg.graphApiVersion);
    if (!res.ok || !res.data?.data) {
        throw new Error(`Error /debug_token (HTTP ${res.status}): ${JSON.stringify(res.data?.error || res.data)}`);
    }
    return res.data.data;
}

async function resolverWabaDirecto(wabaId, cfg) {
    const idClean = String(wabaId || '').trim();
    if (!idClean) return null;

    const campos = 'id,name,currency,timezone_id,phone_numbers{id,display_phone_number,verified_name,quality_rating,status,code_verification_status}';
    const resDirect = await graphGet(`${encodeURIComponent(idClean)}?fields=${encodeURIComponent(campos)}`, cfg.accessToken, cfg.graphApiVersion);
    const resPhones = await graphGet(
        `${encodeURIComponent(idClean)}/phone_numbers?fields=id,display_phone_number,verified_name,quality_rating,code_verification_status,status`,
        cfg.accessToken,
        cfg.graphApiVersion
    );

    if (!resDirect.ok && !resPhones.ok) {
        return {
            ok: false,
            id: idClean,
            error_direct: resDirect.data?.error || { status: resDirect.status },
            error_phones: resPhones.data?.error || { status: resPhones.status }
        };
    }

    const phonesNested = Array.isArray(resDirect.data?.phone_numbers?.data) ? resDirect.data.phone_numbers.data : [];
    const phonesEdge = Array.isArray(resPhones.data?.data) ? resPhones.data.data : [];
    const phones = phonesEdge.length > 0 ? phonesEdge : phonesNested;

    return {
        ok: true,
        waba: {
            id: String(resDirect.data?.id || idClean),
            name: resDirect.data?.name || '(sin nombre)',
            timezone_id: resDirect.data?.timezone_id || null,
            origenes: ['direct_waba_id'],
            phone_numbers: phones
        }
    };
}

async function autodescubrirWabaYNumero(cfg, debugInfo = null) {
    const wabasMap = new Map();
    const erroresConsulta = [];
    const agregarWaba = (w, origen) => {
        if (!w || !w.id) return;
        const prev = wabasMap.get(String(w.id)) || { id: String(w.id), origenes: [], phone_numbers: [] };
        const mergedPhones = Array.isArray(w.phone_numbers) && w.phone_numbers.length > 0 ? w.phone_numbers : prev.phone_numbers;
        wabasMap.set(String(w.id), {
            ...prev,
            name: w.name || prev.name || '(sin nombre)',
            timezone_id: w.timezone_id || prev.timezone_id || null,
            origenes: [...new Set([...prev.origenes, origen])],
            phone_numbers: mergedPhones
        });
    };

    // 1. Camino prioritario: consulta directa si WHATSAPP_WABA_ID / META_WA_WABA_ID ya existe en .env
    if (cfg.wabaId) {
        const directRes = await resolverWabaDirecto(cfg.wabaId, cfg);
        if (directRes?.ok && directRes.waba) {
            agregarWaba(directRes.waba, 'direct_waba_id');
        } else if (directRes) {
            erroresConsulta.push({ origen: 'direct_waba_id', directRes });
        }
    }

    // 2. Fallback si aún no hay WABAs resueltas: assigned WABAs / granular_scopes
    if (wabasMap.size === 0) {
        const candidatosEndpoints = [
            {
                origen: 'me_assigned_wabas',
                url: 'me/assigned_whatsapp_business_accounts?fields=id,name,timezone_id'
            }
        ];
        if (cfg.businessId) {
            candidatosEndpoints.push({
                origen: 'business_owned_wabas',
                url: `${encodeURIComponent(cfg.businessId)}/owned_whatsapp_business_accounts?fields=id,name,timezone_id`
            });
        }
        for (const item of candidatosEndpoints) {
            const res = await graphGet(item.url, cfg.accessToken, cfg.graphApiVersion);
            if (res.ok && Array.isArray(res.data?.data)) {
                for (const w of res.data.data) {
                    const sub = await resolverWabaDirecto(w.id, cfg);
                    if (sub?.ok && sub.waba) agregarWaba(sub.waba, item.origen);
                }
            } else if (!res.ok) {
                erroresConsulta.push({ origen: item.origen, status: res.status, error: res.data?.error?.message || 'Error' });
            }
        }
        if (wabasMap.size === 0 && Array.isArray(debugInfo?.granular_scopes)) {
            for (const gs of debugInfo.granular_scopes) {
                for (const tid of (gs?.target_ids || [])) {
                    const sub = await resolverWabaDirecto(tid, cfg);
                    if (sub?.ok && sub.waba) agregarWaba(sub.waba, `granular_scope:${gs.scope}`);
                }
            }
        }
    }

    const wabas = [...wabasMap.values()];
    const wabaElegida = wabas.find(w => /test (whatsapp|messaging)/i.test(String(w.name || '')) && w.phone_numbers.length > 0)
        || wabas.find(w => w.phone_numbers.length > 0)
        || wabas[0]
        || null;
    const phoneElegido = wabaElegida?.phone_numbers?.[0] || null;

    return {
        wabas,
        wabaElegida,
        phoneElegido,
        erroresConsulta
    };
}

async function dispararPlantillaHelloWorld(cfg, toDigits) {
    const url = construirUrlGraphMeta(`${encodeURIComponent(cfg.phoneNumberId)}/messages`, cfg.graphApiVersion);
    const body = {
        messaging_product: 'whatsapp',
        to: toDigits,
        type: 'template',
        template: {
            name: 'hello_world',
            language: { code: 'en_US' }
        }
    };
    const resp = await fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cfg.accessToken}`
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000)
    });
    const json = await resp.json().catch(() => ({}));
    return { status: resp.status, ok: resp.ok, to: toDigits, message_id: json?.messages?.[0]?.id || null, response: json };
}

async function enviarMensajePrueba(cfg, destinoRaw) {
    if (!cfg.phoneNumberId || !cfg.accessToken) {
        throw new Error('Faltan WHATSAPP_PHONE_NUMBER_ID o WHATSAPP_ACCESS_TOKEN para enviar mensaje de prueba.');
    }
    const toPrimary = String(destinoRaw || '').replace(/\D+/g, '');
    if (toPrimary.length < 10) {
        throw new Error(`Número destino inválido: ${destinoRaw}`);
    }

    const intentos = [];
    const r1 = await dispararPlantillaHelloWorld(cfg, toPrimary);
    intentos.push({ formato: toPrimary, status: r1.status, ok: r1.ok, message_id: r1.message_id, error: r1.response?.error || null });
    if (r1.ok && r1.message_id) {
        return { ...r1, intentos };
    }

    // Regla Argentina Meta Sandbox: si 549 + 10 dígitos devuelve 131030 (recipient not in allowed list), probar 54 + 10 dígitos
    const errCode = Number(r1.response?.error?.code || 0);
    if (errCode === 131030 && /^549\d{10}$/.test(toPrimary)) {
        const toSin9 = `54${toPrimary.slice(3)}`;
        const r2 = await dispararPlantillaHelloWorld(cfg, toSin9);
        intentos.push({ formato: toSin9, status: r2.status, ok: r2.ok, message_id: r2.message_id, error: r2.response?.error || null });
        if (r2.ok && r2.message_id) {
            return { ...r2, intentos };
        }
        return { ...r2, intentos };
    }

    return { ...r1, intentos };
}

async function main() {
    const args = process.argv.slice(2);
    const doDebug = args.includes('--debug-token');
    const doDiscover = args.includes('--discover');
    const doWriteEnv = args.includes('--write-env');
    const sendArg = args.find(a => a.startsWith('--send-test='));
    const sendDestino = sendArg ? sendArg.slice('--send-test='.length).trim() : '';

    let cfg = obtenerConfigMetaWhatsapp();
    console.log('=== CONFIG WABA ACTUAL (SECRETOS ENMASCARADOS) ===');
    console.log(JSON.stringify(obtenerConfigMetaWhatsappEnmascarada(), null, 2));

    let debugInfo = null;
    if (doDebug) {
        debugInfo = await consultarDebugToken(cfg);
        console.log('\n=== /debug_token ===');
        console.log(JSON.stringify({
            is_valid: debugInfo.is_valid,
            type: debugInfo.type,
            application: debugInfo.application,
            app_id: debugInfo.app_id,
            user_id: debugInfo.user_id,
            expires_at: debugInfo.expires_at,
            data_access_expires_at: debugInfo.data_access_expires_at,
            scopes: debugInfo.scopes,
            granular_scopes: debugInfo.granular_scopes
        }, null, 2));
        if (!debugInfo.is_valid) {
            throw new Error('Token inválido según /debug_token.');
        }
    }

    if (doDiscover) {
        const disc = await autodescubrirWabaYNumero(cfg, debugInfo);
        console.log('\n=== AUTODESCUBRIMIENTO WABA & PHONE NUMBER ===');
        console.log(JSON.stringify({
            wabas: disc.wabas,
            waba_elegida: disc.wabaElegida ? { id: disc.wabaElegida.id, name: disc.wabaElegida.name } : null,
            phone_elegido: disc.phoneElegido || null,
            errores_consulta_menores: disc.erroresConsulta
        }, null, 2));

        if (!disc.wabaElegida || !disc.phoneElegido) {
            throw new Error('No se pudo resolver WABA_ID y PHONE_NUMBER_ID.');
        }

        if (doWriteEnv) {
            const numE164SinMas = String(disc.phoneElegido.display_phone_number || '').replace(/\D+/g, '');
            upsertEnvKeys({
                ...(debugInfo?.user_id ? { META_SYSTEM_USER_GRAPH_ID: String(debugInfo.user_id) } : {}),
                WHATSAPP_WABA_ID: disc.wabaElegida.id,
                META_WA_WABA_ID: disc.wabaElegida.id,
                WHATSAPP_PHONE_NUMBER_ID: disc.phoneElegido.id,
                META_WA_PHONE_NUMBER_ID: disc.phoneElegido.id,
                ...(numE164SinMas ? { META_WA_WABA_NUMBER: numE164SinMas } : {})
            });
            cfg = obtenerConfigMetaWhatsapp();
            console.log('\n✅ IDs persistidos en .env:', {
                META_SYSTEM_USER_GRAPH_ID: cfg.systemUserGraphId,
                WHATSAPP_WABA_ID: cfg.wabaId,
                META_WA_WABA_ID: cfg.wabaId,
                WHATSAPP_PHONE_NUMBER_ID: cfg.phoneNumberId,
                META_WA_PHONE_NUMBER_ID: cfg.phoneNumberId,
                META_WA_WABA_NUMBER: cfg.wabaNumber
            });
        }
    }

    if (sendDestino) {
        console.log(`\n=== ENVÍO SALIENTE DE PRUEBA -> ${sendDestino} ===`);
        const sendRes = await enviarMensajePrueba(cfg, sendDestino);
        console.log(JSON.stringify(sendRes, null, 2));
        if (!sendRes.ok || !sendRes.message_id) {
            throw new Error(`Fallo envío de prueba Meta (HTTP ${sendRes.status})`);
        }
    }
}

main().catch((err) => {
    console.error('❌ [verificarMetaWaba] Error:', err.message);
    process.exit(1);
});
