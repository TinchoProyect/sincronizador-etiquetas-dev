#!/usr/bin/env node
/**
 * LAMDA Print Bridge Agent — Conector Local de Impresora Zebra + Loopback 127.0.0.1:3099
 * --------------------------------------------------------------------------------------
 * Corre como servicio ligero de hardware en la PC física del depósito (`PcAlmacen`).
 *
 * REGLAS OPERATIVAS (Switch Determinista Estación Depósito):
 *  1. Carga determinista de `.env` desde la raíz del repo (inmune al `cwd` de Windows).
 *  2. Levanta un micro-servidor HTTP exclusivo en Loopback (`http://127.0.0.1:3099`):
 *     - `GET /zebra-local-presence`, `/local-presence`, `/status`: emite token HMAC temporal
 *       (`PCALMACEN_VERIFIED`) + telemetría real (`cloudPollerOk`, `lastCloudPollAt`,
 *       `lastCloudError`, `printerShareOk`, `printerName`, `printerStatusText`).
 *     - `POST /imprimir` y `/print-zpl`: despacho directo de ZPL local (con CORS + PNA).
 *  3. Instancia única limpia en `:3099`: si el puerto ya está en uso (`EADDRINUSE`)
 *     en modo standalone, sale limpiamente sin arrancar un segundo poller.
 *  4. Log rotado/acotado en `logs/zebra-bridge.log` (máx. 1 MB, rotación a `.1`).
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const { exec } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
require('dotenv').config({ path: path.join(ROOT_DIR, '.env'), quiet: true });

const {
    obtenerSecretoPresenciaZebra,
    generarTokenPresenciaFisicaGalpon,
    registrarHeartbeatAgenteZebra,
    obtenerTrabajosLiberadosParaAgente,
    confirmarImpresionAgente,
    obtenerResumenColaRetenida
} = require('../src/services/zebraPrintBridgeService');

const CLOUD_API_URL = (process.env.LAMDA_CLOUD_PRINT_URL || process.env.CLOUD_BASE_URL || 'https://logistica.lamdaser.com').replace(/\/+$/, '');
const PRINT_TOKEN = String(process.env.LAMDA_PRINT_BRIDGE_TOKEN || obtenerSecretoPresenciaZebra()).trim();
const POLL_INTERVAL_MS = parseInt(process.env.ZEBRA_BRIDGE_POLL_MS || '1000', 10);
const LOCAL_PRESENCE_PORT = parseInt(process.env.ZEBRA_LOCAL_PRESENCE_PORT || '3099', 10);
const DEFAULT_PRINTER_NAME = String(process.env.ZEBRA_PRINTER_NAME || 'Zebra').trim() || 'Zebra';
const LOG_DIR = path.join(ROOT_DIR, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'zebra-bridge.log');
const LOG_MAX_BYTES = 1024 * 1024;
const MAX_PRINT_BODY_BYTES = 2 * 1024 * 1024;

const bridgeTelemetry = {
    version: '2.1.0-estacion-deposito',
    printerName: DEFAULT_PRINTER_NAME,
    printerShareOk: null,
    printerStatusText: 'VERIFICANDO',
    lastPrinterCheckAt: null,
    cloudPollerOk: null,
    lastCloudPollAt: null,
    lastCloudOkAt: null,
    lastCloudError: null,
    lastCloudStatusCode: null,
    totalPrintedSession: 0,
    lastPrintedAt: null,
    lastPrintError: null
};

const _rateLimitedLogTimestamps = new Map();

function escribirLogPuente(nivel = 'INFO', mensaje = '', extra = null, rateLimitKey = null, rateLimitMs = 60000) {
    try {
        if (rateLimitKey) {
            const now = Date.now();
            const prev = _rateLimitedLogTimestamps.get(rateLimitKey) || 0;
            if ((now - prev) < rateLimitMs) return;
            _rateLimitedLogTimestamps.set(rateLimitKey, now);
        }
        if (!fs.existsSync(LOG_DIR)) {
            fs.mkdirSync(LOG_DIR, { recursive: true });
        }
        try {
            if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size >= LOG_MAX_BYTES) {
                const rotated = `${LOG_FILE}.1`;
                try { if (fs.existsSync(rotated)) fs.unlinkSync(rotated); } catch (_) {}
                fs.renameSync(LOG_FILE, rotated);
            }
        } catch (_) {}

        const ts = new Date().toISOString();
        const extraStr = extra ? ` | ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : '';
        fs.appendFileSync(LOG_FILE, `[${ts}] [${nivel}] ${mensaje}${extraStr}\n`, 'utf8');
    } catch (_) {}
}

function obtenerTelemetriaPuente() {
    return { ...bridgeTelemetry };
}

function esDryRunZebra() {
    return String(process.env.ZEBRA_DRY_RUN || '').trim().toLowerCase() === 'true';
}

function verificarEstadoImpresoraWindows(nombreImpresora = DEFAULT_PRINTER_NAME) {
    return new Promise((resolve) => {
        const printerTarget = String(nombreImpresora || DEFAULT_PRINTER_NAME).trim() || 'Zebra';
        const nowIso = new Date().toISOString();
        bridgeTelemetry.printerName = printerTarget;
        bridgeTelemetry.lastPrinterCheckAt = nowIso;

        if (esDryRunZebra() || process.platform !== 'win32') {
            bridgeTelemetry.printerShareOk = true;
            bridgeTelemetry.printerStatusText = esDryRunZebra() ? 'DRY_RUN' : 'SIMULADO_NO_WIN32';
            return resolve({
                printerShareOk: true,
                printerStatusText: bridgeTelemetry.printerStatusText,
                printerName: printerTarget
            });
        }

        const safeTarget = printerTarget.replace(/'/g, "''");
        const psScript = `$p = Get-Printer -ErrorAction SilentlyContinue | Where-Object { $_.ShareName -eq '${safeTarget}' -or $_.Name -eq '${safeTarget}' } | Select-Object -First 1 Name,Shared,ShareName,PrinterStatus,WorkOffline; if ($p) { $p | ConvertTo-Json -Compress } else { '{}' }`;
        const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
        exec(
            `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encoded}`,
            { encoding: 'utf8', timeout: 4000, windowsHide: true },
            (err, stdout) => {
                if (err) {
                    bridgeTelemetry.printerShareOk = null;
                    bridgeTelemetry.printerStatusText = 'CHECK_TIMEOUT';
                    return resolve({
                        printerShareOk: null,
                        printerStatusText: 'CHECK_TIMEOUT',
                        printerName: printerTarget
                    });
                }
                let parsed = null;
                try {
                    parsed = JSON.parse(String(stdout || '').trim() || '{}');
                } catch (_) {
                    parsed = {};
                }
                if (!parsed || !parsed.Name) {
                    bridgeTelemetry.printerShareOk = false;
                    bridgeTelemetry.printerStatusText = 'NOT_FOUND';
                    escribirLogPuente('WARN', `Impresora/recurso "${printerTarget}" no encontrada en Windows`, null, 'printer_not_found', 120000);
                    return resolve({
                        printerShareOk: false,
                        printerStatusText: 'NOT_FOUND',
                        printerName: printerTarget
                    });
                }

                const statusText = String(parsed.PrinterStatus || 'Normal').trim();
                const isShared = Boolean(parsed.Shared) || String(parsed.ShareName || '').trim().toLowerCase() === printerTarget.toLowerCase();
                const workOffline = Boolean(parsed.WorkOffline);
                const badStatuses = /offline|error|paused|paperout|dooropen|jammed|notavailable/i;

                if (!isShared) {
                    bridgeTelemetry.printerShareOk = false;
                    bridgeTelemetry.printerStatusText = 'NOT_SHARED';
                    escribirLogPuente('WARN', `Impresora "${parsed.Name}" existe pero no está compartida como "${printerTarget}"`, null, 'printer_not_shared', 120000);
                } else if (workOffline || badStatuses.test(statusText)) {
                    bridgeTelemetry.printerShareOk = false;
                    bridgeTelemetry.printerStatusText = workOffline ? 'OFFLINE' : statusText.toUpperCase();
                    escribirLogPuente('WARN', `Impresora "${printerTarget}" en estado no operativo: ${bridgeTelemetry.printerStatusText}`, null, 'printer_bad_status', 60000);
                } else {
                    bridgeTelemetry.printerShareOk = true;
                    bridgeTelemetry.printerStatusText = 'ONLINE';
                }

                return resolve({
                    printerShareOk: bridgeTelemetry.printerShareOk,
                    printerStatusText: bridgeTelemetry.printerStatusText,
                    printerName: printerTarget,
                    raw: parsed
                });
            }
        );
    });
}

function leerBodyJson(req, maxBytes = MAX_PRINT_BODY_BYTES) {
    return new Promise((resolve, reject) => {
        let total = 0;
        const chunks = [];
        req.on('data', (chunk) => {
            total += chunk.length;
            if (total > maxBytes) {
                reject(new Error('Payload ZPL excede el límite permitido (2 MB).'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8').trim();
            if (!raw) return resolve({});
            try {
                resolve(JSON.parse(raw));
            } catch (err) {
                reject(new Error('JSON inválido en solicitud de impresión.'));
            }
        });
        req.on('error', reject);
    });
}

function iniciarServidorPresenciaLoopback(port = LOCAL_PRESENCE_PORT, options = {}) {
    const opts = options || {};
    const exitOnAddrInUse = Boolean(opts.exitOnAddrInUse);

    const server = http.createServer(async (req, res) => {
        const origin = req.headers.origin || '*';
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Access-Control-Request-Private-Network');
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

        if (req.method === 'OPTIONS') {
            res.writeHead(204);
            return res.end();
        }

        const urlPath = String(req.url || '').split('?')[0];
        if (req.method === 'GET' && (urlPath === '/local-presence' || urlPath === '/zebra-local-presence' || urlPath === '/status')) {
            const nowTs = Date.now();
            const hmacToken = generarTokenPresenciaFisicaGalpon('PCALMACEN_VERIFIED', nowTs);
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            return res.end(JSON.stringify({
                ok: true,
                station: 'PCALMACEN_VERIFIED',
                timestamp: nowTs,
                token: hmacToken,
                printer: bridgeTelemetry.printerName,
                printerName: bridgeTelemetry.printerName,
                printerShareOk: bridgeTelemetry.printerShareOk,
                printerStatusText: bridgeTelemetry.printerStatusText,
                lastPrinterCheckAt: bridgeTelemetry.lastPrinterCheckAt,
                cloudPollerOk: bridgeTelemetry.cloudPollerOk,
                lastCloudPollAt: bridgeTelemetry.lastCloudPollAt,
                lastCloudOkAt: bridgeTelemetry.lastCloudOkAt,
                lastCloudError: bridgeTelemetry.lastCloudError,
                lastCloudStatusCode: bridgeTelemetry.lastCloudStatusCode,
                totalPrintedSession: bridgeTelemetry.totalPrintedSession,
                lastPrintedAt: bridgeTelemetry.lastPrintedAt,
                lastPrintError: bridgeTelemetry.lastPrintError,
                pollMs: POLL_INTERVAL_MS,
                version: bridgeTelemetry.version
            }));
        }

        if (req.method === 'POST' && (urlPath === '/imprimir' || urlPath === '/print-zpl')) {
            try {
                const body = await leerBodyJson(req);
                const zpl = String(body.zpl || body.zplContent || '').trim();
                const nombreImpresora = String(body.nombreImpresora || bridgeTelemetry.printerName || 'Zebra').trim() || 'Zebra';
                if (!zpl) {
                    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
                    return res.end(JSON.stringify({ ok: false, error: 'El contenido ZPL está vacío.' }));
                }
                await imprimirFisicamenteEnWindows(zpl, nombreImpresora);
                bridgeTelemetry.totalPrintedSession += 1;
                bridgeTelemetry.lastPrintedAt = new Date().toISOString();
                bridgeTelemetry.lastPrintError = null;
                escribirLogPuente('INFO', `Impresión directa POST ${urlPath} OK (${Buffer.byteLength(zpl, 'utf8')} bytes -> ${nombreImpresora})`);
                res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({
                    ok: true,
                    printed: true,
                    printer: nombreImpresora,
                    bytes: Buffer.byteLength(zpl, 'utf8'),
                    dryRun: esDryRunZebra()
                }));
            } catch (err) {
                bridgeTelemetry.lastPrintError = err.message;
                escribirLogPuente('ERROR', `Error en impresión directa POST ${urlPath}: ${err.message}`);
                const statusCode = /inválido|excede/i.test(err.message) ? 400 : 500;
                res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
                return res.end(JSON.stringify({ ok: false, error: err.message }));
            }
        }

        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Endpoint no encontrado en Zebra Loopback Agent' }));
    });

    server.on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
            console.warn(`⚠️ [ZEBRA-LOOPBACK] El puerto 127.0.0.1:${port} ya está activo en esta estación.`);
            escribirLogPuente('INFO', `Puerto 127.0.0.1:${port} ya en uso; evitando instancia duplicada.`, null, 'eaddrinuse', 10000);
            if (typeof opts.onAddrInUse === 'function') {
                opts.onAddrInUse(err);
            }
            if (exitOnAddrInUse) {
                process.exit(0);
            }
        } else {
            console.warn('⚠️ [ZEBRA-LOOPBACK] Error en micro-servidor loopback:', err.message);
            escribirLogPuente('ERROR', `Error en micro-servidor loopback :${port}: ${err.message}`);
        }
    });

    server.listen(port, '127.0.0.1', () => {
        const addr = server.address();
        const activePort = (addr && typeof addr === 'object' && addr.port) ? addr.port : port;
        console.log(`🔒 [ZEBRA-LOOPBACK] Presencia Física activa en http://127.0.0.1:${activePort}/zebra-local-presence`);
        escribirLogPuente('INFO', `Micro-servidor Zebra iniciado en 127.0.0.1:${activePort}`);
        if (typeof opts.onListening === 'function') {
            opts.onListening(activePort, server);
        }
    });

    return server;
}

function imprimirFisicamenteEnWindows(zplPayload, nombreImpresora = DEFAULT_PRINTER_NAME) {
    return new Promise((resolve, reject) => {
        if (esDryRunZebra()) {
            console.log(`🧪 [ZEBRA-AGENT] ZEBRA_DRY_RUN=true: Despacho ZPL verificado hacia cola local (${zplPayload.length} bytes) sin gastar papel térmico.`);
            return resolve('DRY_RUN_OK');
        }
        if (process.platform !== 'win32') {
            return reject(new Error('El Agente Físico Zebra requiere ejecutarse en Windows (PcAlmacen).'));
        }
        const printerTarget = String(nombreImpresora || DEFAULT_PRINTER_NAME).trim() || 'Zebra';
        const tempFile = path.join(__dirname, `../temp_agent_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.zpl`);
        try {
            fs.writeFileSync(tempFile, zplPayload, 'utf8');
        } catch (err) {
            return reject(err);
        }
        const cmd = `COPY /B "${tempFile}" \\\\localhost\\${printerTarget}`;
        exec(cmd, { windowsHide: true }, (error, stdout, stderr) => {
            fs.unlink(tempFile, () => {});
            if (error) {
                return reject(new Error(stderr || error.message));
            }
            resolve(stdout);
        });
    });
}

async function cicloAgenteRemoto() {
    const headers = { 'Accept': 'application/json' };
    if (PRINT_TOKEN) headers['x-lamda-print-token'] = PRINT_TOKEN;

    bridgeTelemetry.lastCloudPollAt = new Date().toISOString();
    let resp;
    try {
        resp = await fetch(`${CLOUD_API_URL}/api/system/print-queue/agent-pull`, { headers });
    } catch (netErr) {
        bridgeTelemetry.cloudPollerOk = false;
        bridgeTelemetry.lastCloudStatusCode = 0;
        bridgeTelemetry.lastCloudError = `Error de red hacia Cloud: ${netErr.message}`;
        escribirLogPuente('WARN', bridgeTelemetry.lastCloudError, null, 'cloud_net_err', 60000);
        return;
    }

    bridgeTelemetry.lastCloudStatusCode = resp.status;
    if (!resp.ok) {
        let bodyMsg = '';
        try { bodyMsg = await resp.text(); } catch (_) {}
        bridgeTelemetry.cloudPollerOk = false;
        bridgeTelemetry.lastCloudError = resp.status === 401
            ? 'HTTP 401: Token LAMDA_PRINT_BRIDGE_TOKEN rechazado por Cloud (.env desfasado).'
            : `HTTP ${resp.status} en agent-pull${bodyMsg ? ': ' + bodyMsg.slice(0, 120) : ''}`;
        escribirLogPuente('ERROR', bridgeTelemetry.lastCloudError, null, `cloud_http_${resp.status}`, 60000);
        return;
    }

    bridgeTelemetry.cloudPollerOk = true;
    bridgeTelemetry.lastCloudOkAt = new Date().toISOString();
    bridgeTelemetry.lastCloudError = null;

    const data = await resp.json();
    const jobs = (data && Array.isArray(data.jobs)) ? data.jobs : [];

    for (const job of jobs) {
        try {
            console.log(`🖨️ [ZEBRA-AGENT] Imprimiendo trabajo liberado #${job.id}: ${job.descripcion || job.tipo_etiqueta}`);
            await imprimirFisicamenteEnWindows(job.zpl_payload, job.nombre_impresora || bridgeTelemetry.printerName);
            bridgeTelemetry.totalPrintedSession += 1;
            bridgeTelemetry.lastPrintedAt = new Date().toISOString();
            bridgeTelemetry.lastPrintError = null;
            await fetch(`${CLOUD_API_URL}/api/system/print-queue/agent-ack/${job.id}`, {
                method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({ exito: true })
            });
            escribirLogPuente('INFO', `Trabajo #${job.id} impreso OK: ${job.descripcion || job.tipo_etiqueta}`);
            console.log(`✅ [ZEBRA-AGENT] Trabajo #${job.id} impreso con éxito.`);
        } catch (err) {
            bridgeTelemetry.lastPrintError = err.message;
            escribirLogPuente('ERROR', `Fallo imprimiendo trabajo #${job.id}: ${err.message}`);
            console.error(`❌ [ZEBRA-AGENT] Error en trabajo #${job.id} (${err.message}). Se devuelve a bandeja retenida.`);
            await fetch(`${CLOUD_API_URL}/api/system/print-queue/agent-ack/${job.id}`, {
                method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({ exito: false, errorDetalle: err.message })
            });
        }
    }
}

async function cicloAgenteBaseLocal() {
    await registrarHeartbeatAgenteZebra({ estacionId: 'PCALMACEN', ipOrigen: '127.0.0.1', estadoImpresora: 'ONLINE' });
    const jobs = await obtenerTrabajosLiberadosParaAgente(20);
    for (const job of jobs) {
        try {
            console.log(`🖨️ [ZEBRA-AGENT] Imprimiendo trabajo liberado #${job.id}: ${job.descripcion || job.tipo_etiqueta}`);
            await imprimirFisicamenteEnWindows(job.zpl_payload, job.nombre_impresora || bridgeTelemetry.printerName);
            bridgeTelemetry.totalPrintedSession += 1;
            bridgeTelemetry.lastPrintedAt = new Date().toISOString();
            bridgeTelemetry.lastPrintError = null;
            await confirmarImpresionAgente(job.id, true, null);
            escribirLogPuente('INFO', `Trabajo local #${job.id} impreso OK: ${job.descripcion || job.tipo_etiqueta}`);
            console.log(`✅ [ZEBRA-AGENT] Trabajo #${job.id} impreso con éxito.`);
        } catch (err) {
            bridgeTelemetry.lastPrintError = err.message;
            escribirLogPuente('ERROR', `Fallo trabajo local #${job.id}: ${err.message}`);
            console.error(`❌ [ZEBRA-AGENT] Error en trabajo #${job.id} (${err.message}). Se devuelve a bandeja retenida.`);
            await confirmarImpresionAgente(job.id, false, err.message);
        }
    }
}

async function iniciar() {
    console.log('==================================================================');
    console.log('🖨️  LAMDA PRINT BRIDGE AGENT — CONECTOR FÍSICO ZEBRA (GALPÓN)');
    console.log('==================================================================');
    console.log(`Modo de conexión : ${CLOUD_API_URL ? `Nube (${CLOUD_API_URL})` : `PostgreSQL Directo (${process.env.DB_NAME || 'etiquetas'})`}`);
    console.log(`Frecuencia Poll  : ${POLL_INTERVAL_MS} ms (~1s para clics locales desde PcAlmacen)`);
    console.log(`Impresora target : \\\\localhost\\${bridgeTelemetry.printerName}`);

    iniciarServidorPresenciaLoopback(LOCAL_PRESENCE_PORT, {
        exitOnAddrInUse: true,
        onListening: async () => {
            await verificarEstadoImpresoraWindows(bridgeTelemetry.printerName);
            setInterval(() => {
                verificarEstadoImpresoraWindows(bridgeTelemetry.printerName).catch(() => {});
            }, 30000);

            if (!CLOUD_API_URL) {
                try {
                    const resumen = await obtenerResumenColaRetenida();
                    if (resumen.pendingConfirmationCount > 0) {
                        console.log(`📌 Hay ${resumen.pendingConfirmationCount} etiqueta(s) retenida(s) esperando confirmación en pantalla.`);
                    }
                } catch (_) {}
            }

            setInterval(async () => {
                try {
                    if (CLOUD_API_URL) {
                        await cicloAgenteRemoto();
                    } else {
                        await cicloAgenteBaseLocal();
                    }
                } catch (err) {
                    escribirLogPuente('WARN', `Excepción en ciclo poller: ${err.message}`, null, 'poller_exc', 60000);
                }
            }, POLL_INTERVAL_MS);
        }
    });
}

if (require.main === module) {
    iniciar();
}

module.exports = {
    iniciar,
    iniciarServidorPresenciaLoopback,
    imprimirFisicamenteEnWindows,
    verificarEstadoImpresoraWindows,
    obtenerTelemetriaPuente,
    escribirLogPuente,
    cicloAgenteRemoto
};
