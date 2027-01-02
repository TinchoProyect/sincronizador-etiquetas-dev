const express = require('express');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const QRCode = require('qrcode');
const multer = require('multer');
const router = express.Router();
const nodosService = require('../services/nodosBarrialesService');
const paqueteriaService = require('../services/paqueteriaFulfillmentService');
const nodosAnaliticaService = require('../services/nodosAnaliticaService');
const nodosPwaService = require('../services/nodosPwaService');
const nodosFotosService = require('../services/nodosFotosService');
const lamdaImagenesBaseService = require('../services/lamdaImagenesBaseService');
const costosGrafoService = require('../services/costosGrafoService');
const nodosCatalogoBaseSeederService = require('../services/nodosCatalogoBaseSeederService');
const libretaDomiciliosService = require('../services/nodosLibretaDomiciliosService');
const nodosAuthOtpService = require('../services/nodosAuthOtpService');
const nodosAyudaService = require('../services/nodosAyudaService');
const nodosProductosLocalesService = require('../services/nodosProductosLocalesService');
const dbProduccion = require('../config/database');

function extraerIpClienteNodos(req) {
    const cf = req?.headers?.['cf-connecting-ip'];
    const xff = req?.headers?.['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0] : '';
    return String(cf || xff || req?.ip || 'unknown').trim().slice(0, 80) || 'unknown';
}

const uploadFotoNodoMemoria = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 12 * 1024 * 1024,
        files: 1
    }
});

const uploadReferenciasIaMemoria = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 10 * 1024 * 1024,
        files: 2
    }
});

const uploadVideoNodoDisco = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, os.tmpdir()),
        filename: (_req, file, cb) => {
            const rawExt = path.extname(String(file.originalname || '.mp4')).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10) || '.mp4';
            cb(null, `lamda_vid_${Date.now()}_${Math.random().toString(36).slice(2, 10)}${rawExt}`);
        }
    }),
    limits: {
        fileSize: 45 * 1024 * 1024,
        files: 1
    }
});

const uploadVideoBienvenidaDisco = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, os.tmpdir()),
        filename: (_req, file, cb) => {
            const rawExt = path.extname(String(file.originalname || '.mp4')).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10) || '.mp4';
            cb(null, `lamda_vid_bienv_${Date.now()}_${Math.random().toString(36).slice(2, 10)}${rawExt}`);
        }
    }),
    limits: {
        fileSize: 80 * 1024 * 1024,
        files: 1
    }
});

const uploadVideoBienvenidaGestorDisco = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, os.tmpdir()),
        filename: (_req, file, cb) => {
            const rawExt = path.extname(String(file.originalname || '.mp4')).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10) || '.mp4';
            cb(null, `lamda_vid_bienv_g_${Date.now()}_${Math.random().toString(36).slice(2, 10)}${rawExt}`);
        }
    }),
    limits: {
        fileSize: 70 * 1024 * 1024,
        files: 1
    }
});

const uploadComprobantePagoMemoria = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 1
    }
});

const uploadExtractoGaliciaMemoria = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 10 * 1024 * 1024,
        files: 1
    }
});

function middlewareSubidaComprobanteOpcional(req, res, next) {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.includes('multipart/form-data')) {
        return next();
    }
    return uploadComprobantePagoMemoria.single('comprobante')(req, res, (err) => {
        if (err) {
            const esTamano = err.code === 'LIMIT_FILE_SIZE';
            return res.status(400).json({
                ok: false,
                error: esTamano
                    ? 'El comprobante supera el límite máximo permitido (5 MB).'
                    : ('Error recibiendo comprobante: ' + err.message)
            });
        }
        return next();
    });
}

function middlewareSubidaFotoOpcional(req, res, next) {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.includes('multipart/form-data')) {
        return next();
    }
    return uploadFotoNodoMemoria.single('foto')(req, res, (err) => {
        if (err) {
            const esTamano = err.code === 'LIMIT_FILE_SIZE';
            return res.status(400).json({
                ok: false,
                error: esTamano
                    ? 'La foto supera el límite máximo permitido (12 MB).'
                    : ('Error recibiendo imagen: ' + err.message)
            });
        }
        return next();
    });
}

function middlewareSubidaReferenciasIaOpcional(req, res, next) {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.includes('multipart/form-data')) {
        return next();
    }
    return uploadReferenciasIaMemoria.array('referencias', 2)(req, res, (err) => {
        if (err) {
            const esTamano = err.code === 'LIMIT_FILE_SIZE';
            const esLimite = err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE';
            return res.status(400).json({
                ok: false,
                error: esTamano
                    ? 'Cada foto de referencia puede pesar como máximo 10 MB.'
                    : (esLimite ? 'Podés adjuntar como máximo 2 fotografías de referencia.' : ('Error recibiendo referencias: ' + err.message))
            });
        }
        return next();
    });
}

function middlewareSubidaVideoUnico(req, res, next) {
    return uploadVideoNodoDisco.single('video')(req, res, (err) => {
        if (err) {
            if (req.file && req.file.path && fs.existsSync(req.file.path)) {
                try { fs.unlinkSync(req.file.path); } catch (_) {}
            }
            const esTamano = err.code === 'LIMIT_FILE_SIZE';
            return res.status(400).json({
                ok: false,
                error: esTamano
                    ? 'El video supera el peso máximo permitido (45 MB). Grabá un clip más corto.'
                    : ('Error recibiendo el video: ' + err.message)
            });
        }
        return next();
    });
}

function middlewareSubidaVideoBienvenida(req, res, next) {
    return uploadVideoBienvenidaDisco.single('video')(req, res, (err) => {
        if (err) {
            if (req.file && req.file.path && fs.existsSync(req.file.path)) {
                try { fs.unlinkSync(req.file.path); } catch (_) {}
            }
            const esTamano = err.code === 'LIMIT_FILE_SIZE';
            return res.status(400).json({
                ok: false,
                error: esTamano
                    ? 'El video de presentación supera el peso máximo permitido (80 MB).'
                    : ('Error recibiendo el video de presentación: ' + err.message)
            });
        }
        return next();
    });
}

function middlewareSubidaVideoBienvenidaGestor(req, res, next) {
    if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
        return res.status(403).json({ ok: false, error: 'No autorizado para gestionar el video de otra tienda.' });
    }
    let abortado = false;
    const onAborted = () => {
        abortado = true;
        if (req.file && req.file.path && fs.existsSync(req.file.path)) {
            try { fs.unlinkSync(req.file.path); } catch (_) {}
        }
    };
    req.on('aborted', onAborted);
    return uploadVideoBienvenidaGestorDisco.single('video')(req, res, (err) => {
        req.removeListener('aborted', onAborted);
        if (abortado || req.aborted) {
            if (req.file && req.file.path && fs.existsSync(req.file.path)) {
                try { fs.unlinkSync(req.file.path); } catch (_) {}
            }
            return;
        }
        if (err) {
            if (req.file && req.file.path && fs.existsSync(req.file.path)) {
                try { fs.unlinkSync(req.file.path); } catch (_) {}
            }
            const esTamano = err.code === 'LIMIT_FILE_SIZE';
            return res.status(400).json({
                ok: false,
                error: esTamano
                    ? 'El video de presentación supera el peso máximo permitido (70 MB). Grabá un clip más corto.'
                    : ('Error recibiendo el video de presentación: ' + err.message)
            });
        }
        return next();
    });
}

const CLOUDFLARED_EXE = 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe';
const TUNNEL_CACHE_FILE = path.join(os.tmpdir(), 'lamda_nodos_cloudflare_tunnel.json');
const EMPTY_CF_CONFIG = path.join(os.tmpdir(), 'lamda_empty_cloudflared.yml');
let tunelCloudflareUrlActual = null;
let tunelCloudflareProc = null;
let tunelCloudflareIniciandoPromise = null;

function detectarIpLanWifiLocal() {
    try {
        const nets = os.networkInterfaces();
        let fallbackIp = null;
        for (const name of Object.keys(nets)) {
            for (const net of (nets[name] || [])) {
                if (net.family === 'IPv4' && !net.internal) {
                    const addr = String(net.address || '').trim();
                    if (!addr || addr.startsWith('169.254.')) continue;
                    if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(addr)) {
                        if (/wi-?fi|wlan|wireless|ethernet/i.test(name)) {
                            return addr;
                        }
                        if (!fallbackIp) fallbackIp = addr;
                    }
                }
            }
        }
        return fallbackIp || 'localhost';
    } catch (_) {
        return 'localhost';
    }
}

async function verificarTunelVivo(url) {
    if (!url || !/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/i.test(url)) return false;
    try {
        const res = await fetch(`${url}/api/produccion/nodos/ping-movil`, {
            signal: AbortSignal.timeout(3000)
        });
        return res.ok;
    } catch (_) {
        return false;
    }
}

async function asegurarTunelCloudflareNodos() {
    if (tunelCloudflareUrlActual) {
        return tunelCloudflareUrlActual;
    }
    if (tunelCloudflareIniciandoPromise) {
        return tunelCloudflareIniciandoPromise;
    }

    tunelCloudflareIniciandoPromise = (async () => {
        try {
            if (fs.existsSync(TUNNEL_CACHE_FILE)) {
                const cached = JSON.parse(fs.readFileSync(TUNNEL_CACHE_FILE, 'utf8'));
                if (cached?.url && (await verificarTunelVivo(cached.url))) {
                    tunelCloudflareUrlActual = cached.url;
                    return tunelCloudflareUrlActual;
                }
            }
        } catch (_) {}

        if (!fs.existsSync(CLOUDFLARED_EXE)) {
            return null;
        }

        return new Promise((resolve) => {
            let resuelto = false;
            const finalizar = (url) => {
                if (resuelto) return;
                resuelto = true;
                resolve(url || null);
            };

            const timer = setTimeout(() => finalizar(tunelCloudflareUrlActual), 9000);

            try {
                try {
                    fs.writeFileSync(EMPTY_CF_CONFIG, '# empty config for quick tunnel\n', 'utf8');
                } catch (_) {}
                const proc = spawn(CLOUDFLARED_EXE, ['tunnel', '--config', EMPTY_CF_CONFIG, '--url', 'http://127.0.0.1:3002', '--no-autoupdate'], {
                    windowsHide: true,
                    detached: true
                });
                proc.unref();
                tunelCloudflareProc = proc;

                const revisarSalida = (chunk) => {
                    const txt = String(chunk || '');
                    const match = txt.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
                    if (match && match[0]) {
                        tunelCloudflareUrlActual = match[0];
                        try {
                            fs.writeFileSync(TUNNEL_CACHE_FILE, JSON.stringify({
                                url: tunelCloudflareUrlActual,
                                pid: proc.pid,
                                updated_at: new Date().toISOString()
                            }), 'utf8');
                        } catch (_) {}
                        console.log(`🌐 [NodosBarriales] Túnel HTTPS Celular activo: ${tunelCloudflareUrlActual}`);
                        clearTimeout(timer);
                        finalizar(tunelCloudflareUrlActual);
                    }
                };

                proc.stdout.on('data', revisarSalida);
                proc.stderr.on('data', revisarSalida);
                proc.on('exit', () => {
                    tunelCloudflareProc = null;
                    tunelCloudflareUrlActual = null;
                    clearTimeout(timer);
                    finalizar(null);
                });
            } catch (_) {
                clearTimeout(timer);
                finalizar(null);
            }
        });
    })().finally(() => {
        tunelCloudflareIniciandoPromise = null;
    });

    return tunelCloudflareIniciandoPromise;
}

const NODOS_PUBLIC_HOST_CONFIG = String(process.env.NODOS_PUBLIC_HOST || 'tienda.lamdaser.com')
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, '');

function extraerHostSinPuertoNodos(req) {
    const rawHost = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').split(',')[0].trim().toLowerCase();
    return rawHost.replace(/:\d+$/, '');
}

function esSolicitudPublicaNodos(req) {
    const h = extraerHostSinPuertoNodos(req);
    if (!h) return false;
    if (h.includes('.trycloudflare.com')) return true;
    if (NODOS_PUBLIC_HOST_CONFIG && h === NODOS_PUBLIC_HOST_CONFIG) return true;
    if (h === 'tienda.lamdaser.com' || h.startsWith('tienda.')) return true;
    return false;
}

function bloquearEnHostPublicoTienda(req, res, next) {
    if (esSolicitudPublicaNodos(req)) {
        return res.status(403).json({
            ok: false,
            code: 'INTERNAL_ADMIN_ONLY',
            error: 'Ruta administrativa interna de LAMDA bloqueada en el dominio público de tiendas.'
        });
    }
    return next();
}

function extraerTokenGestorRequest(req) {
    const headerTok = String(req?.headers?.['x-nodo-gestor-token'] || '').trim();
    const queryTok = String(req?.query?.t || req?.query?.gestor_token || '').trim();
    const bodyTok = String(req?.body?.gestor_token || '').trim();
    if (headerTok || queryTok || bodyTok) {
        return headerTok || queryTok || bodyTok;
    }
    const authHdr = String(req?.headers?.authorization || '').trim();
    if (/^Bearer\s+/i.test(authHdr) && (esSolicitudPublicaNodos(req) || req?.headers?.['x-nodo-context-slug'])) {
        return authHdr.replace(/^Bearer\s+/i, '').trim();
    }
    return '';
}

function extraerContextoNodoParaAuth(req) {
    const rawId = Number(req?.query?.nodo_id || req?.body?.nodo_id || 0);
    const slug = String(
        req?.params?.slug
        || req?.headers?.['x-nodo-context-slug']
        || req?.query?.nodo_slug
        || req?.query?.slug
        || req?.body?.nodo_slug
        || req?.body?.slug
        || ''
    ).trim();
    return {
        nodoId: Number.isFinite(rawId) && rawId > 0 ? rawId : 0,
        slug
    };
}

const _gestorLoginRateLimitMap = new Map();
function verificarRateLimitLoginGestor(req, slug) {
    const ip = String(req?.headers?.['cf-connecting-ip'] || (req?.headers?.['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0] : '') || req?.ip || 'local').trim();
    const key = `${ip}::${String(slug || '').trim().toLowerCase()}`;
    const now = Date.now();
    const windowMs = 15 * 60 * 1000;
    const entry = _gestorLoginRateLimitMap.get(key);
    if (!entry || now - entry.firstAt > windowMs) {
        return { blocked: false, key };
    }
    if (entry.fails >= 10) {
        const retryMin = Math.max(1, Math.ceil((entry.firstAt + windowMs - now) / 60000));
        return { blocked: true, key, retryMin };
    }
    return { blocked: false, key };
}
function registrarResultadoLoginGestor(key, ok) {
    if (!key) return;
    if (ok) {
        _gestorLoginRateLimitMap.delete(key);
        return;
    }
    const now = Date.now();
    const windowMs = 15 * 60 * 1000;
    const entry = _gestorLoginRateLimitMap.get(key);
    if (!entry || now - entry.firstAt > windowMs) {
        _gestorLoginRateLimitMap.set(key, { fails: 1, firstAt: now });
    } else {
        entry.fails += 1;
    }
    if (_gestorLoginRateLimitMap.size > 500) {
        for (const [k, v] of _gestorLoginRateLimitMap.entries()) {
            if (now - v.firstAt > windowMs) _gestorLoginRateLimitMap.delete(k);
        }
    }
}

function esModoLaboratorioWaSegura() {
    return String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase() === 'true'
        && String(process.env.DB_NAME || '').trim() === 'etiquetas_pruebas';
}

async function autenticarGestorSiPublicoOToken(req, res, next) {
    try {
        const token = extraerTokenGestorRequest(req);
        const esPublico = esSolicitudPublicaNodos(req);
        if (!esPublico && !token) {
            return next();
        }
        if (!token) {
            return res.status(401).json({
                ok: false,
                code: 'GESTOR_TOKEN_REQUIRED',
                error: 'Iniciá sesión con tu usuario y clave de Gestor o escaneá tu QR.'
            });
        }
        const ctxAuth = await nodosService.resolverContextoAuthGestorDesdeToken(token, {
            ...extraerContextoNodoParaAuth(req),
            esInternoLamda: !esPublico
        });
        if (!ctxAuth) {
            return res.status(403).json({
                ok: false,
                code: 'GESTOR_TOKEN_INVALID',
                error: 'Tu sesión de Gestor expiró o fue revocada. Volvé a iniciar sesión o solicitá un nuevo QR.'
            });
        }
        req.gestorAuthCtx = ctxAuth;
        req.esSuperadminLamda = Boolean(ctxAuth.es_superadmin);
        req.nodoAuth = ctxAuth.nodo || null;
        return next();
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
}

// Iniciar túnel efímero en segundo plano únicamente en Laboratorio Windows sin dominio público fijo
const esLabWindowsConTunel = process.platform === 'win32'
    && String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase() === 'true'
    && !String(process.env.NODOS_PUBLIC_BASE_URL || '').trim();
if (esLabWindowsConTunel) {
    setTimeout(() => {
        asegurarTunelCloudflareNodos().catch(() => {});
    }, 800);
}

router.get('/ping-movil', (req, res) => {
    res.json({ ok: true, ts: Date.now() });
});

function aplicarCorsDirectorioPublicoLamda(req, res) {
    const origin = String(req.headers.origin || '').trim();
    const permitido = /^https:\/\/(www\.)?lamdaser\.com$/i.test(origin)
        || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
    if (permitido) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
    return permitido;
}

router.options('/publico/directorio-activo', (req, res) => {
    aplicarCorsDirectorioPublicoLamda(req, res);
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.status(204).end();
});

router.get('/publico/directorio-activo', async (req, res) => {
    aplicarCorsDirectorioPublicoLamda(req, res);
    res.setHeader('Cache-Control', 'public, max-age=300');
    try {
        const nodos = await nodosService.obtenerDirectorioPublicoNodosActivos();
        return res.json({
            ok: true,
            generado_en: new Date().toISOString(),
            total: nodos.length,
            nodos
        });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error obteniendo directorio público de tiendas activas:', error);
        return res.status(500).json({ ok: false, error: 'No se pudo obtener el directorio de tiendas activas.' });
    }
});

async function obtenerBaseUrlAccesibleCelular(req) {
    const publicBaseEnv = String(process.env.NODOS_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
    if (publicBaseEnv) {
        return publicBaseEnv;
    }
    const hostHeader = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').split(',')[0].trim();
    const hostClean = hostHeader.replace(/:\d+$/, '').toLowerCase();
    const proto = String(req?.headers?.['x-forwarded-proto'] || req?.protocol || 'http').split(',')[0].trim();
    const isPublicCloud = hostClean && !/^(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.)/i.test(hostClean);
    if (isPublicCloud) {
        if (hostClean.endsWith('.lamdaser.com') && NODOS_PUBLIC_HOST_CONFIG) {
            return `https://${NODOS_PUBLIC_HOST_CONFIG}`;
        }
        return `${proto}://${hostHeader}`;
    }
    const tunelHttps = await asegurarTunelCloudflareNodos();
    if (tunelHttps) {
        return tunelHttps;
    }
    const lanIp = detectarIpLanWifiLocal();
    return `http://${lanIp}:3002`;
}

/**
 * GET /api/produccion/nodos/inicializar
 * Devuelve Nodos Maestro, Catálogo Aislado de Nodos, Propuestas de Fracciones,
 * Ofertas por Gestor y las Fuentes de Costo de los 6 Flujos de la Pizarra.
 */
router.get('/inicializar', async (req, res) => {
    try {
        const data = await nodosService.obtenerEstadoCompletoNodos({
            incluirBranding: String(req.query?.incluir_branding || '').toLowerCase() === 'true'
        });
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /inicializar:', error);
        res.status(500).json({ ok: false, error: error.message });
    }
});

/**
 * ============================================================================
 * API MODULAR ESCALABLE ETAPA 4 (SIN BASE64/ZPL EN LISTADOS)
 * ============================================================================
 */
router.get('/resumen', bloquearEnDominioPublicoTienda, async (_req, res) => {
    try {
        const data = await nodosService.obtenerResumenNodosEscalable();
        res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /resumen:', error);
        res.status(error.statusCode || 500).json({ ok: false, error: error.message });
    }
});

router.get('/catalogo', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const data = await nodosService.obtenerCatalogoNodosEscalable(req.query || {});
        res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /catalogo:', error);
        res.status(error.statusCode || 500).json({ ok: false, error: error.message });
    }
});

router.patch('/catalogo/:id', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const articulo = await nodosService.cambiarEstadoActivoCatalogoNodo(req.params.id, req.body || {});
        res.json({ ok: true, articulo });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PATCH /catalogo/:id:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/catalogo/:id/nodos', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.actualizarOfertasNodosMasivo(req.params.id, req.body || {});
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /catalogo/:id/nodos:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.get('/presentaciones-planta', bloquearEnDominioPublicoTienda, async (_req, res) => {
    try {
        const data = await nodosService.obtenerPresentacionesPlantaNodosEscalable();
        res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /presentaciones-planta:', error);
        res.status(error.statusCode || 500).json({ ok: false, error: error.message });
    }
});

router.get('/solicitudes', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const data = await nodosService.obtenerSolicitudesNodosEscalable(req.query || {});
        res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /solicitudes:', error);
        res.status(error.statusCode || 500).json({ ok: false, error: error.message });
    }
});

router.get('/clientes-bunker', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const data = await nodosService.buscarClientesBunkerNodos(req.query || {});
        res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /clientes-bunker:', error);
        res.status(error.statusCode || 500).json({ ok: false, error: error.message });
    }
});

router.get(['/nodos/:id/branding', '/maestro/:id/branding'], bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const data = await nodosService.obtenerBrandingNodoPorId(req.params.id);
        res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /nodos/:id/branding:', error);
        res.status(error.statusCode || 404).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/calcular-preview
 * Simulación instantánea de costos de una fracción sobre cualquiera de los 6 Flujos
 */
router.post('/calcular-preview', async (req, res) => {
    try {
        const resultado = nodosService.calcularEstructuraCostosNodo(req.body || {});
        res.json({ ok: true, calculo: resultado });
    } catch (error) {
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/diccionario-bunker
 * Catálogo relacional oficial del Diccionario Búnker (Familias, Posiciones, Sustantivos Ancla,
 * Términos vinculados por familia + principal y Rubros/Subrubros) para Caso B de la Mesa Cotizadora.
 */
router.get('/diccionario-bunker', async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Diccionario Búnker restringido a administración interna.' });
        }
        const data = await nodosService.obtenerDiccionarioBunkerCotizador(
            req.query.familia_id || null,
            req.query.articulo_principal_id || null
        );
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /diccionario-bunker:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/previsualizar-anatomia
 * Resuelve en vivo para la Mesa Cotizadora el SKU oficial y la Nomenclatura Oficial del Diccionario Búnker.
 */
router.post(['/previsualizar-anatomia', '/cotizar-preview'], async (req, res) => {
    try {
        const anatomia = await nodosService.previsualizarAnatomiaCotizacionNodo(req.body || {});
        res.json({ ok: true, anatomia });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /previsualizar-anatomia:', error);
        res.status(Number(error.statusCode) || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/convertir-logo-zpl
 * Convierte un PNG/JPG base64 o monograma a ZPL ^GFA y devuelve el preview monocromático 1-bit
 */
router.post('/convertir-logo-zpl', async (req, res) => {
    try {
        const conv = await nodosService.convertirLogoAZplGfa(req.body || {});
        res.json({
            ok: true,
            width: conv.width,
            height: conv.height,
            bytesPerRow: conv.bytesPerRow,
            totalBytes: conv.totalBytes,
            logo_zpl_gfa: conv.logo_zpl_gfa,
            logo_mono_preview_base64: conv.logo_mono_preview_base64
        });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /convertir-logo-zpl:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/preview-etiqueta
 * Genera el ZPL en rollo de doble columna (X=23 izquierda / X=443 derecha) con soporte
 * de etiquetas de continuación si hay más de 6 ítems, y renderiza la vista previa PNG.
 */
router.post('/preview-etiqueta', async (req, res) => {
    try {
        const preview = await nodosService.generarPreviewVisualEtiquetaPar(req.body || {});
        res.json({ ok: true, ...preview });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /preview-etiqueta:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/maestro
 * Crea un nuevo Nodo Barrial
 */
router.post('/maestro', async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const nodo = await nodosService.guardarNodoMaestro(req.body || {}, null);
        res.json({ ok: true, nodo });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error creando Nodo:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/maestro/:id/clonar
 * Clona en 1 clic la configuración operativa de una tienda existente (ej. MANSO o Paraíso)
 */
router.post('/maestro/:id/clonar', async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const resultado = await nodosService.clonarNodoMaestro(req.params.id, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error clonando tienda:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/maestro/:id
 * Actualiza un Nodo Barrial existente y regenera su gráfico ZPL ^GFA
 */
router.put('/maestro/:id', async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const nodo = await nodosService.guardarNodoMaestro(req.body || {}, req.params.id);
        res.json({ ok: true, nodo });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error actualizando Nodo:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/maestro/:id/modalidad-contable
 * Alterna de forma atómica e idempotente entre Cuenta Madre Unificada (archiva subcuenta CB-NODO-xxx)
 * y Subcuenta Propia Autónoma.
 */
router.put('/maestro/:id/modalidad-contable', bloquearEnDominioPublicoTienda, bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const resultado = await nodosService.actualizarModalidadContableNodo(req.params.id, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /maestro/:id/modalidad-contable:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/nodos/:id/config-empaque
 * PUT /api/produccion/nodos/maestro/:id/config-empaque
 * Configura la política de empaque por Nodo (Estándar LAMDA $300+IVA, Propio Gestor $0, Sin Empaque)
 */
router.put(['/:id(\\d+)/config-empaque', '/nodos/:id/config-empaque', '/maestro/:id/config-empaque'], bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const resultado = await nodosService.actualizarConfigEmpaqueNodo(req.params.id, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error actualizando config-empaque del Nodo:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/config-empaques-servicio
 * Fuente única del catálogo de empaques de servicio LAMDA con precios vivos.
 */
router.get('/config-empaques-servicio', bloquearEnDominioPublicoTienda, async (_req, res) => {
    try {
        const data = await nodosService.obtenerCatalogoEmpaquesServicioLamda();
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /config-empaques-servicio:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/config-empaques-servicio
 * Actualiza precios/insumos del servicio de empaque LAMDA y propaga en 1 clic a todos los Nodos LAMDA_ESTANDAR.
 */
router.put('/config-empaques-servicio', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const resultado = await nodosService.actualizarCatalogoEmpaquesServicioLamda(req.body || {});
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /config-empaques-servicio:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/:nodoId/empaque-propio/movimiento-stock
 * Vincula/crea insumo propio de bolsas del Nodo y registra ingreso/ajuste de stock + umbral de alerta.
 */
router.post('/:nodoId(\\d+)/empaque-propio/movimiento-stock', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const resultado = await nodosService.registrarMovimientoStockEmpaquePropioNodo(req.params.nodoId, req.body || {});
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /:nodoId/empaque-propio/movimiento-stock:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/pedidos/resolver-empaque?codigo=...
 * Resuelve un pedido de Nodo para ajuste dinámico de empaque (CMD-EDIT-EMPAQUE / botones UI).
 */
router.get('/pedidos/resolver-empaque', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const codigo = String(req.query.codigo || '').trim();
        const resultado = await nodosService.resolverPedidoNodoParaAjusteEmpaque(codigo);
        res.json(resultado);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/pedidos/:pedidoId/ajustar-empaque
 * Ajusta atómicamente el empaque de un pedido de Nodo (incluso cerrado o con canasto retirado),
 * actualizando stock físico, ganancia_total_gestor y asiento diferencial en CB-NODO si corresponde.
 */
router.post('/pedidos/:pedidoId(\\d+)/ajustar-empaque', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const resultado = await nodosService.ajustarEmpaquePedidoVecinoNodo(req.params.pedidoId, req.body || {});
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /pedidos/:pedidoId/ajustar-empaque:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/geocodificar-ar
 * Geocodificador interno para ABM Pizarra (GeoRef AR oficial + Nominatim fallback + caché)
 */
router.get('/geocodificar-ar', async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Geocodificador restringido a administración interna.' });
        }
        const data = await nodosService.geocodificarDireccionArgentina(req.query.q || '', {
            partido_hint: req.query.partido || ''
        });
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /geocodificar-ar:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/geocodificar-inverso
 * Geocodificación inversa interna al arrastrar/pinchar mapa Leaflet en ABM Pizarra
 */
router.get('/geocodificar-inverso', async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Geocodificador restringido a administración interna.' });
        }
        const data = await nodosService.geocodificarInversoArgentina(req.query.lat, req.query.lng);
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /geocodificar-inverso:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/maestro/:id/estado
 * Archiva o reactiva un Nodo Barrial sin eliminar historial de Liquidación/Armado
 */
router.put('/maestro/:id/estado', async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const nodo = await nodosService.archivarOActivarNodoMaestro(req.params.id, req.body?.activo);
        res.json({ ok: true, nodo });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error actualizando estado del Nodo:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/maestro/:id/modo-prueba/resumen-purga
 * Consulta en solo lectura del estado MODO_PRUEBA y conteo de entidades simuladas antes de activar el Nodo.
 */
router.get('/maestro/:id/modo-prueba/resumen-purga', bloquearEnDominioPublicoTienda, bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const resumen = await nodosService.obtenerResumenPurgaModoPruebaNodo(req.params.id);
        res.json({ ok: true, ...resumen });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error consultando resumen de purga MODO_PRUEBA:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/maestro/:id/modo-prueba
 * Activa MODO_PRUEBA o pasa el Nodo a ACTIVO con purga atómica transaccional.
 */
router.post('/maestro/:id/modo-prueba', bloquearEnDominioPublicoTienda, bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const resultado = await nodosService.cambiarModoPruebaNodo(req.params.id, req.body || {});
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error cambiando estado MODO_PRUEBA del Nodo:', error);
        const bodyErr = { ok: false, error: error.message };
        if (error.code) bodyErr.code = error.code;
        if (error.resumen_purga) bodyErr.resumen_purga = error.resumen_purga;
        if (error.details) bodyErr.details = error.details;
        res.status(error.statusCode || 400).json(bodyErr);
    }
});

// ============================================================================
// MOTOR DE SIMULACIÓN 1-CLIC Y PROPUESTAS SIMULADAS (EXCLUSIVO MODO_PRUEBA)
// ============================================================================

function responderErrorSimulacionNodo(res, tag, error) {
    console.error(`❌ [NodosRoutes] ${tag}:`, error);
    const body = { ok: false, error: error.message };
    if (error.code) body.code = error.code;
    return res.status(error.statusCode || 400).json(body);
}

// --- Rutas Internas de Administración LAMDA (bloqueadas en host público) ---
router.post('/simulacion/pedidos/:id/accion', bloquearEnDominioPublicoTienda, bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const resultado = await nodosService.ejecutarAccionSimuladaPedido(req.params.id, req.body?.accion, {
            ...(req.body || {}),
            origen: 'ADMIN'
        });
        res.json(resultado);
    } catch (error) {
        responderErrorSimulacionNodo(res, 'POST /simulacion/pedidos/:id/accion', error);
    }
});

router.post('/simulacion/canastos/:id/accion', bloquearEnDominioPublicoTienda, bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const resultado = await nodosService.ejecutarAccionSimuladaCanasto(req.params.id, req.body?.accion, {
            ...(req.body || {}),
            origen: 'ADMIN'
        });
        res.json(resultado);
    } catch (error) {
        responderErrorSimulacionNodo(res, 'POST /simulacion/canastos/:id/accion', error);
    }
});

router.post('/simulacion/nodos/:nodoId/liquidar', bloquearEnDominioPublicoTienda, bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const resultado = await nodosService.ejecutarCierreLiquidacionSimuladaNodo(req.params.nodoId, {
            ...(req.body || {}),
            origen: 'ADMIN'
        });
        res.json(resultado);
    } catch (error) {
        responderErrorSimulacionNodo(res, 'POST /simulacion/nodos/:nodoId/liquidar', error);
    }
});

router.get('/simulacion/nodos/:nodoId/ganancias', bloquearEnDominioPublicoTienda, bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const resultado = await nodosService.obtenerSimuladorGananciasModoPrueba(req.params.nodoId, { origen: 'ADMIN' });
        res.json(resultado);
    } catch (error) {
        responderErrorSimulacionNodo(res, 'GET /simulacion/nodos/:nodoId/ganancias', error);
    }
});

router.post('/simulacion/propuestas/:id/resolver', bloquearEnDominioPublicoTienda, bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const resultado = await nodosService.cotizarYAprobarPropuestaFraccionSimulada(req.params.id, req.body || {}, {
            origen: 'ADMIN'
        });
        res.json(resultado);
    } catch (error) {
        responderErrorSimulacionNodo(res, 'POST /simulacion/propuestas/:id/resolver', error);
    }
});

router.post('/simulacion/propuestas-combos/:id/resolver', bloquearEnDominioPublicoTienda, bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const resultado = await nodosService.cotizarYAprobarPropuestaComboSimulada(req.params.id, req.body || {}, {
            origen: 'ADMIN'
        });
        res.json(resultado);
    } catch (error) {
        responderErrorSimulacionNodo(res, 'POST /simulacion/propuestas-combos/:id/resolver', error);
    }
});

/**
 * POST /api/produccion/nodos/maestro/:id/simulacion/reiniciar
 * Alias admin: POST /api/produccion/nodos/:nodoId/simulacion/reiniciar
 * Purga los datos simulados manteniendo el Nodo en MODO_PRUEBA (y preservando vecinos verificados y saldos reales).
 */
router.post(['/maestro/:id/simulacion/reiniciar', '/:nodoId(\\d+)/simulacion/reiniciar'], bloquearEnDominioPublicoTienda, bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const nid = req.params.id || req.params.nodoId;
        const resultado = await nodosService.reiniciarEnsayosModoPruebaNodo(nid, {
            ...(req.body || {}),
            actor: req.body?.actor || 'Administración LAMDA'
        });
        res.json(resultado);
    } catch (error) {
        responderErrorSimulacionNodo(res, 'POST /simulacion/reiniciar', error);
    }
});

// --- Rutas de Auto-Simulación del Gestor (estrictamente MODO_PRUEBA = true -> 403 si ACTIVO) ---
function validarNodoGestorSimulacion(req, res) {
    if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
        res.status(403).json({ ok: false, code: 'NODO_NO_AUTORIZADO', error: 'No autorizado para simular operaciones de otro Nodo.' });
        return false;
    }
    return true;
}

router.post('/gestor/:nodoId/simulacion/pedidos/:pedidoId/accion', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (!validarNodoGestorSimulacion(req, res)) return;
        const resultado = await nodosService.ejecutarAccionSimuladaPedido(req.params.pedidoId, req.body?.accion, {
            ...(req.body || {}),
            origen: 'GESTOR',
            nodo_id_restringido: Number(req.params.nodoId),
            actor: req.body?.actor || req.gestorAuthCtx?.nombre_completo || req.nodoAuth?.gestor_nombre || 'Auto-simulación Gestor'
        });
        res.json(resultado);
    } catch (error) {
        responderErrorSimulacionNodo(res, 'POST /gestor/:nodoId/simulacion/pedidos/:pedidoId/accion', error);
    }
});

router.post('/gestor/:nodoId/simulacion/canastos/:canastoId/accion', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (!validarNodoGestorSimulacion(req, res)) return;
        const resultado = await nodosService.ejecutarAccionSimuladaCanasto(req.params.canastoId, req.body?.accion, {
            ...(req.body || {}),
            origen: 'GESTOR',
            nodo_id_restringido: Number(req.params.nodoId),
            actor: req.body?.actor || req.gestorAuthCtx?.nombre_completo || req.nodoAuth?.gestor_nombre || 'Auto-simulación Gestor'
        });
        res.json(resultado);
    } catch (error) {
        responderErrorSimulacionNodo(res, 'POST /gestor/:nodoId/simulacion/canastos/:canastoId/accion', error);
    }
});

router.post('/gestor/:nodoId/simulacion/liquidar', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (!validarNodoGestorSimulacion(req, res)) return;
        const resultado = await nodosService.ejecutarCierreLiquidacionSimuladaNodo(req.params.nodoId, {
            ...(req.body || {}),
            origen: 'GESTOR',
            nodo_id_restringido: Number(req.params.nodoId),
            actor: req.body?.actor || req.gestorAuthCtx?.nombre_completo || req.nodoAuth?.gestor_nombre || 'Auto-simulación Gestor'
        });
        res.json(resultado);
    } catch (error) {
        responderErrorSimulacionNodo(res, 'POST /gestor/:nodoId/simulacion/liquidar', error);
    }
});

router.get('/gestor/:nodoId/simulacion/ganancias', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (!validarNodoGestorSimulacion(req, res)) return;
        const resultado = await nodosService.obtenerSimuladorGananciasModoPrueba(req.params.nodoId, {
            origen: 'GESTOR',
            nodo_id_restringido: Number(req.params.nodoId)
        });
        res.json(resultado);
    } catch (error) {
        responderErrorSimulacionNodo(res, 'GET /gestor/:nodoId/simulacion/ganancias', error);
    }
});

router.post('/gestor/:nodoId/simulacion/propuestas/:id/resolver', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (!validarNodoGestorSimulacion(req, res)) return;
        const resultado = await nodosService.cotizarYAprobarPropuestaFraccionSimulada(req.params.id, req.body || {}, {
            origen: 'GESTOR',
            nodo_id_restringido: Number(req.params.nodoId)
        });
        res.json(resultado);
    } catch (error) {
        responderErrorSimulacionNodo(res, 'POST /gestor/:nodoId/simulacion/propuestas/:id/resolver', error);
    }
});

router.post('/gestor/:nodoId/simulacion/propuestas-combos/:id/resolver', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (!validarNodoGestorSimulacion(req, res)) return;
        const resultado = await nodosService.cotizarYAprobarPropuestaComboSimulada(req.params.id, req.body || {}, {
            origen: 'GESTOR',
            nodo_id_restringido: Number(req.params.nodoId)
        });
        res.json(resultado);
    } catch (error) {
        responderErrorSimulacionNodo(res, 'POST /gestor/:nodoId/simulacion/propuestas-combos/:id/resolver', error);
    }
});

router.post('/gestor/:nodoId/simulacion/reiniciar', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (!validarNodoGestorSimulacion(req, res)) return;
        const resultado = await nodosService.reiniciarEnsayosModoPruebaNodo(req.params.nodoId, {
            ...(req.body || {}),
            origen: 'GESTOR',
            actor: req.body?.actor || req.gestorAuthCtx?.nombre_completo || req.nodoAuth?.gestor_nombre || 'Gestor del Nodo'
        });
        res.json(resultado);
    } catch (error) {
        responderErrorSimulacionNodo(res, 'POST /gestor/:nodoId/simulacion/reiniciar', error);
    }
});

/**
 * DELETE /api/produccion/nodos/maestro/:id
 * Eliminación transaccional segura de un Nodo de Prueba (EXCLUSIVA DE MODO LABORATORIO)
 */
router.delete('/maestro/:id', async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req) || !esModoLaboratorioWaSegura()) {
            return res.status(403).json({
                ok: false,
                error: 'La eliminación de Nodos solo está permitida en Modo Laboratorio interno sobre etiquetas_pruebas.'
            });
        }
        const resultado = await nodosService.eliminarNodoPruebaLaboratorio(req.params.id, {
            motivo: (req.body && req.body.motivo) || req.query?.motivo || ''
        });
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error eliminando Nodo de prueba:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/config-cuenta-canal
 * Actualiza el Alias/CBU/Titular compartido del Canal Nodos (Marca Blanca)
 * y lo propaga automáticamente a todos los Nodos que usan la cuenta recaudadora compartida.
 */
router.put('/config-cuenta-canal', async (req, res) => {
    try {
        const resultado = await nodosService.actualizarConfiguracionCuentaCanalNodos(req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /config-cuenta-canal:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/config-escala-margen
 * Devuelve la escala parametrizada de Margen LAMDA sugerido por peso de fracción
 */
router.get('/config-escala-margen', bloquearEnDominioPublicoTienda, async (_req, res) => {
    try {
        const escala = await nodosService.obtenerEscalaMargenLamdaPeso();
        res.json({ ok: true, escala_margen_lamda_peso: escala });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /config-escala-margen:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/config-escala-margen
 * Actualiza únicamente la escala inicial sugerida para nuevas cotizaciones (no altera artículos ya aprobados)
 */
router.put('/config-escala-margen', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.actualizarEscalaMargenLamdaPeso(req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /config-escala-margen:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/propuestas
 * Crea una nueva solicitud/propuesta de fracción de un gestor de Nodo hacia LAMDA
 */
router.post('/propuestas', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        const body = { ...(req.body || {}) };
        if (req.nodoAuth) {
            if (body.nodo_solicitante_id && Number(body.nodo_solicitante_id) !== Number(req.nodoAuth.id)) {
                return res.status(403).json({ ok: false, error: 'No autorizado para enviar propuestas en nombre de otro Nodo.' });
            }
            body.nodo_solicitante_id = req.nodoAuth.id;
        }
        const propuesta = await nodosService.crearPropuestaFraccion(body);
        res.json({ ok: true, propuesta });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error creando propuesta:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/propuestas/:id/anular
 * Permite al Gestor anular una solicitud propia mientras siga pendiente de cotización
 */
router.post('/propuestas/:id/anular', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        const nodoId = req.nodoAuth ? req.nodoAuth.id : (req.body && req.body.nodo_id);
        const nodoSlug = req.nodoAuth ? req.nodoAuth.slug : (req.body && req.body.nodo_slug);
        const propuesta = await nodosService.anularODescartarPropuestaFraccion(req.params.id, {
            origen: 'GESTOR',
            nodo_id: nodoId,
            nodo_slug: nodoSlug
        });
        res.json({ ok: true, propuesta });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error anulando propuesta desde Gestor:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/propuestas/:id/descartar
 * Permite a Administración de LAMDA descartar una solicitud pendiente
 */
router.post('/propuestas/:id/descartar', async (req, res) => {
    try {
        const motivo = req.body && req.body.motivo;
        const propuesta = await nodosService.anularODescartarPropuestaFraccion(req.params.id, {
            origen: 'ADMIN',
            motivo
        });
        res.json({ ok: true, propuesta });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error descartando propuesta desde Administración:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/cotizar-aprobar
 * Cotiza en Pizarra una fracción, la aprueba en el catálogo aislado de Nodos
 * y propaga el Precio Base Nodo a las ofertas de los gestores.
 */
router.post('/cotizar-aprobar', async (req, res) => {
    try {
        const resultado = await nodosService.cotizarYAprobarArticuloNodo(req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error cotizando/aprobando artículo de Nodo:', error);
        res.status(Number(error.statusCode) || 400).json({ ok: false, error: error.message });
    }
});

/**
 * ============================================================================
 * COMBOS / PACKS COMPUESTOS (LDN 8 + SOLICITUDES DESDE TIENDAS)
 * ============================================================================
 */
router.get('/combos/estado', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const data = await nodosService.obtenerEstadoCombosPizarra();
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /combos/estado:', error);
        res.status(500).json({ ok: false, error: error.message });
    }
});

router.post('/combos/previsualizar', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const preview = await nodosService.previsualizarCotizacionCombo(req.body || {});
        res.json({ ok: true, ...preview });
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/combos/cotizar-aprobar', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.cotizarYAprobarCombo(req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /combos/cotizar-aprobar:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/propuestas-combos', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        const body = { ...(req.body || {}) };
        if (req.nodoAuth) {
            if (body.nodo_solicitante_id && Number(body.nodo_solicitante_id) !== Number(req.nodoAuth.id)) {
                return res.status(403).json({ ok: false, error: 'No autorizado para enviar solicitudes en nombre de otra tienda.' });
            }
            body.nodo_solicitante_id = req.nodoAuth.id;
        }
        const propuesta = await nodosService.crearPropuestaComboGestor(body);
        res.json({ ok: true, propuesta });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error creando propuesta de combo:', error);
        res.status(error.statusCode || 400).json({
            ok: false,
            error: error.message,
            combo_existente: error.combo_existente || null,
            propuesta_existente: error.propuesta_existente || null
        });
    }
});

router.post('/propuestas-combos/:id/anular', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        const nodoIdRestringido = req.nodoAuth ? Number(req.nodoAuth.id) : (req.body?.nodo_id ? Number(req.body.nodo_id) : null);
        const propuesta = await nodosService.anularODescartarPropuestaCombo(req.params.id, {
            accion: 'anular',
            nodoIdRestringido
        });
        res.json({ ok: true, propuesta });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error anulando propuesta de combo:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/propuestas-combos/:id/descartar', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const motivo = req.body && req.body.motivo;
        const propuesta = await nodosService.anularODescartarPropuestaCombo(req.params.id, {
            accion: 'descartar',
            motivo
        });
        res.json({ ok: true, propuesta });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error descartando propuesta de combo:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/propuestas/:id/habilitar-existente', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.habilitarFraccionExistenteParaPropuesta(req.params.id, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error habilitando fracción existente en 1 clic:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/propuestas-combos/:id/habilitar-existente', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.habilitarComboExistenteParaPropuesta(req.params.id, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error habilitando combo existente en 1 clic:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/recalcular-cascada
 * Sincroniza todo el catálogo de Nodos con los costos vivos de los 6 Flujos de la Pizarra
 */
router.post('/recalcular-cascada', async (req, res) => {
    try {
        const costosSimulados = (req.body && req.body.costos_simulados) || {};
        const resultado = await nodosService.recalcularCascadaCatalogoNodos(costosSimulados);
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error recalculando cascada Nodos:', error);
        res.status(500).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/ofertas-gestor/:id
 * Actualiza el margen del gestor y/o el estado de publicación para sus vecinos
 * (bloquea mutación de `habilitado_lamda` si la petición proviene de Gestor o host público).
 */
router.put('/ofertas-gestor/:id', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth) {
            await nodosService.asegurarOfertaPerteneceANodo(req.params.id, req.nodoAuth.id);
        }
        const esAdmin = !esSolicitudPublicaNodos(req) && !req.nodoAuth && !extraerTokenGestorRequest(req);
        const oferta = await nodosService.actualizarOfertaGestor(req.params.id, req.body || {}, { esAdmin });
        res.json({ ok: true, oferta });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error actualizando oferta gestor:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PATCH /api/produccion/nodos/ofertas-gestor/:id
 * Edición atómica por celda desde Pizarra LAMDA (Nivel 2 `habilitado_lamda`, Nivel 3 `publicado_tienda`, márgenes/precios).
 */
router.patch('/ofertas-gestor/:id', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const oferta = await nodosService.actualizarOfertaGestor(req.params.id, req.body || {}, { esAdmin: true });
        res.json({ ok: true, oferta });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PATCH /ofertas-gestor/:id:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * ============================================================================
 * ÁLBUM DE FOTOS POR OFERTA DEL NODO (AUTO-MEJORA ADAPTATIVA + CICLO COMPLETO)
 * ============================================================================
 */
router.post('/ofertas-gestor/:id/fotos/preview', autenticarGestorSiPublicoOToken, middlewareSubidaFotoOpcional, async (req, res) => {
    try {
        if (req.nodoAuth) {
            await nodosService.asegurarOfertaPerteneceANodo(req.params.id, req.nodoAuth.id);
        }
        const body = req.body || {};
        const resultado = await nodosFotosService.previsualizarFotoOferta({
            ofertaId: req.params.id,
            nodoAuthId: req.nodoAuth ? req.nodoAuth.id : null,
            fileBuffer: req.file ? req.file.buffer : null,
            fotoId: body.foto_id || null,
            rotacion: body.rotacion,
            crop: body.crop,
            previewAmbas: body.preview_ambas !== false && body.preview_ambas !== 'false',
            incluirBaseEncuadre: body.incluir_base_encuadre === true || body.incluir_base_encuadre === 'true'
        });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en preview de foto de oferta:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/ofertas-gestor/:id/fotos', autenticarGestorSiPublicoOToken, middlewareSubidaFotoOpcional, async (req, res) => {
    try {
        if (req.nodoAuth) {
            await nodosService.asegurarOfertaPerteneceANodo(req.params.id, req.nodoAuth.id);
        }
        if (!req.file || !req.file.buffer) {
            return res.status(400).json({ ok: false, error: 'Debés adjuntar una foto para agregar al álbum.' });
        }
        const body = req.body || {};
        const resultado = await nodosFotosService.agregarFotoOferta({
            ofertaId: req.params.id,
            nodoAuthId: req.nodoAuth ? req.nodoAuth.id : null,
            fileBuffer: req.file.buffer,
            rotacion: body.rotacion,
            crop: body.crop,
            aplicarFiltro: body.aplicar_filtro
        });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error agregando foto a oferta:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.put('/ofertas-gestor/:id/fotos-orden', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth) {
            await nodosService.asegurarOfertaPerteneceANodo(req.params.id, req.nodoAuth.id);
        }
        const body = req.body || {};
        const resultado = await nodosFotosService.reordenarFotosOferta({
            ofertaId: req.params.id,
            nodoAuthId: req.nodoAuth ? req.nodoAuth.id : null,
            ordenIds: Array.isArray(body.orden_ids) ? body.orden_ids : null,
            portadaId: body.portada_id || null
        });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error reordenando fotos de oferta:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.put('/ofertas-gestor/:id/fotos/:fotoId', autenticarGestorSiPublicoOToken, middlewareSubidaFotoOpcional, async (req, res) => {
    try {
        if (req.nodoAuth) {
            await nodosService.asegurarOfertaPerteneceANodo(req.params.id, req.nodoAuth.id);
        }
        const body = req.body || {};
        const resultado = await nodosFotosService.editarOReemplazarFotoOferta({
            ofertaId: req.params.id,
            fotoId: req.params.fotoId,
            nodoAuthId: req.nodoAuth ? req.nodoAuth.id : null,
            fileBuffer: req.file ? req.file.buffer : null,
            rotacion: body.rotacion,
            crop: body.crop,
            aplicarFiltro: body.aplicar_filtro
        });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error editando/reemplazando foto de oferta:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.delete('/ofertas-gestor/:id/fotos/:fotoId', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth) {
            await nodosService.asegurarOfertaPerteneceANodo(req.params.id, req.nodoAuth.id);
        }
        const resultado = await nodosFotosService.eliminarFotoOferta({
            ofertaId: req.params.id,
            fotoId: req.params.fotoId,
            nodoAuthId: req.nodoAuth ? req.nodoAuth.id : null
        });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error eliminando foto de oferta:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.delete('/ofertas-gestor/:id/fotos', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth) {
            await nodosService.asegurarOfertaPerteneceANodo(req.params.id, req.nodoAuth.id);
        }
        const resultado = await nodosFotosService.vaciarAlbumOferta({
            ofertaId: req.params.id,
            nodoAuthId: req.nodoAuth ? req.nodoAuth.id : null
        });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error vaciando álbum de oferta:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/ofertas-gestor/:id/videos', autenticarGestorSiPublicoOToken, middlewareSubidaVideoUnico, async (req, res) => {
    const tempPath = req.file && req.file.path ? req.file.path : null;
    try {
        if (req.nodoAuth) {
            await nodosService.asegurarOfertaPerteneceANodo(req.params.id, req.nodoAuth.id);
        }
        if (!tempPath) {
            return res.status(400).json({ ok: false, error: 'Debés seleccionar un archivo de video para subir.' });
        }
        const resultado = await nodosFotosService.agregarVideoOferta({
            ofertaId: req.params.id,
            nodoAuthId: req.nodoAuth ? req.nodoAuth.id : null,
            tempFilePath: tempPath
        });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error subiendo video de oferta:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    } finally {
        if (tempPath && fs.existsSync(tempPath)) {
            try { fs.unlinkSync(tempPath); } catch (_) {}
        }
    }
});

router.delete('/ofertas-gestor/:id/videos/:videoId', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth) {
            await nodosService.asegurarOfertaPerteneceANodo(req.params.id, req.nodoAuth.id);
        }
        const resultado = await nodosFotosService.eliminarVideoOferta({
            ofertaId: req.params.id,
            videoId: req.params.videoId,
            nodoAuthId: req.nodoAuth ? req.nodoAuth.id : null
        });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error eliminando video de oferta:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.put('/ofertas-gestor/:id/portada', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth) {
            await nodosService.asegurarOfertaPerteneceANodo(req.params.id, req.nodoAuth.id);
        }
        const body = req.body || {};
        const resultado = await nodosFotosService.configurarPortadaOferta({
            ofertaId: req.params.id,
            nodoAuthId: req.nodoAuth ? req.nodoAuth.id : null,
            portadaModo: body.portada_modo,
            portadaMediaId: body.portada_media_id
        });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error configurando portada de oferta:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/ofertas-gestor/:id/fotos/importar-sugerida', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth) {
            await nodosService.asegurarOfertaPerteneceANodo(req.params.id, req.nodoAuth.id);
        }
        const body = req.body || {};
        const resultado = await nodosFotosService.importarFotoSugeridaOferta({
            ofertaId: req.params.id,
            nodoAuthId: req.nodoAuth ? req.nodoAuth.id : null,
            fotoSugeridaIdOUrl: body.foto_sugerida_id || body.url || ''
        });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error importando foto sugerida de oferta:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * ============================================================================
 * CONTROL POR GRUPO DE PRODUCTO BASE (PANEL GESTOR) + IMÁGENES BASE LAMDA (ADMIN)
 * ============================================================================
 */
router.patch('/gestor/:nodoId/grupos/publicacion', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para modificar otro Nodo.' });
        }
        const resultado = await nodosService.actualizarPublicacionGrupoGestor(req.params.nodoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error actualizando publicación de grupo:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.patch('/gestor/:nodoId/grupos/config', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para modificar otro Nodo.' });
        }
        const resultado = await nodosService.actualizarConfigGrupoVidrieraGestor(req.params.nodoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error actualizando configuración de grupo:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/gestor/:nodoId/grupos/foto', autenticarGestorSiPublicoOToken, middlewareSubidaFotoOpcional, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para modificar otro Nodo.' });
        }
        if (!req.file || !req.file.buffer) {
            return res.status(400).json({ ok: false, error: 'Debés adjuntar una foto para el producto.' });
        }
        const claveBase = req.body && req.body.clave_producto_base;
        const resultado = await nodosService.subirFotoPropiaGrupoGestor(req.params.nodoId, claveBase, req.file.buffer);
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error subiendo foto propia de grupo:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.get('/admin/imagenes-base', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        await nodosService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });
        const soloCatalogoNodos = String(req.query.solo_nodos || '').toLowerCase() === 'true';
        const incluirInternas = String(req.query.incluir_internas || '').toLowerCase() === 'true';
        const busqueda = String(req.query.q || '').trim();
        const familiaId = req.query.familia_id ? Number(req.query.familia_id) : null;
        const articuloPrincipal = String(req.query.articulo_principal || '').trim();
        const rutaSubrama = String(req.query.ruta_subrama || '').trim();
        const data = await lamdaImagenesBaseService.listarProductosBaseConImagenes(dbProduccion, {
            soloCatalogoNodos,
            busqueda,
            familiaId,
            articuloPrincipal,
            rutaSubrama,
            incluirInternas
        });
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error listando imágenes base LAMDA:', error);
        res.status(error.statusCode || 500).json({ ok: false, error: error.message });
    }
});

router.get('/admin/imagenes-base/biblioteca', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        await nodosService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });
        const familiaId = req.query.familia_id ? Number(req.query.familia_id) : null;
        const articuloPrincipal = String(req.query.articulo_principal || '').trim();
        const busqueda = String(req.query.q || '').trim();
        const data = await lamdaImagenesBaseService.listarBibliotecaImagenesLamda(dbProduccion, {
            familiaId,
            articuloPrincipal,
            busqueda
        });
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error listando biblioteca de imágenes LAMDA:', error);
        res.status(error.statusCode || 500).json({ ok: false, error: error.message });
    }
});

router.post('/admin/imagenes-base/biblioteca', bloquearEnDominioPublicoTienda, middlewareSubidaFotoOpcional, async (req, res) => {
    try {
        await nodosService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });
        if (!req.file || !req.file.buffer) {
            return res.status(400).json({ ok: false, error: 'Debés adjuntar una imagen.' });
        }
        const body = req.body || {};
        const origenPermitido = String(body.origen_tipo || '').trim().toUpperCase() === 'UPLOAD_MOVIL' ? 'UPLOAD_MOVIL' : 'UPLOAD_PC';
        const item = await lamdaImagenesBaseService.guardarEnBibliotecaLamda(dbProduccion, {
            familia_id: body.familia_id || null,
            familia_nombre: body.familia_nombre || null,
            articulo_principal: body.articulo_principal || null,
            etiqueta: body.etiqueta || body.titulo_referencia || body.articulo_principal || 'Imagen LAMDA',
            buffer: req.file.buffer,
            origen_tipo: origenPermitido
        });
        res.json({ ok: true, biblioteca_item: item });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error subiendo imagen a biblioteca LAMDA:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.delete('/admin/imagenes-base/biblioteca/:id', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        await nodosService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });
        const eliminada = await lamdaImagenesBaseService.eliminarImagenBibliotecaLamda(dbProduccion, req.params.id);
        res.json({ ok: true, eliminada });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error eliminando imagen de biblioteca LAMDA:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/admin/imagenes-base/asignar-biblioteca', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        await nodosService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });
        const body = req.body || {};
        const clavesSec = Array.isArray(body.claves_secundarias)
            ? body.claves_secundarias
            : (body.claves_secundarias ? String(body.claves_secundarias).split(',').map(s => s.trim()).filter(Boolean) : []);
        const resultado = await lamdaImagenesBaseService.asignarImagenBibliotecaAAncla(dbProduccion, {
            biblioteca_imagen_id: body.biblioteca_imagen_id,
            tipo_ancla: body.tipo_ancla || 'ANCLA_PRINCIPAL',
            familia_id: body.familia_id || null,
            articulo_principal: body.articulo_principal || null,
            ruta_subrama: body.ruta_subrama || null,
            ingrediente_id: body.ingrediente_id || null,
            clave_producto_base: body.clave_producto_base || null,
            claves_secundarias: clavesSec,
            articulo_sku: body.articulo_sku || null,
            titulo_referencia: body.titulo_referencia || null
        });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error asignando imagen de biblioteca LAMDA:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.get('/admin/imagenes-base/prompts', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        await nodosService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });
        const busqueda = String(req.query.q || '').trim();
        const categoria = String(req.query.categoria || '').trim();
        const data = await lamdaImagenesBaseService.listarPromptsGuardados(dbProduccion, { busqueda, categoria });
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error listando prompts guardados:', error);
        res.status(error.statusCode || 500).json({ ok: false, error: error.message });
    }
});

router.post('/admin/imagenes-base/prompts', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        await nodosService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });
        const body = req.body || {};
        const prompt = await lamdaImagenesBaseService.crearPromptGuardado(dbProduccion, {
            nombre: body.nombre,
            categoria: body.categoria || 'GENERAL',
            prompt_texto: body.prompt_texto,
            preset_base: body.preset_base || 'libre',
            regla_sin_envases: body.regla_sin_envases !== false,
            es_favorito: Boolean(body.es_favorito),
            created_by: body.created_by || req.user?.usuario || null
        });
        res.json({ ok: true, prompt });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error creando prompt guardado:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.put('/admin/imagenes-base/prompts/:id', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        await nodosService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });
        const body = req.body || {};
        const prompt = await lamdaImagenesBaseService.actualizarPromptGuardado(dbProduccion, req.params.id, {
            nombre: body.nombre,
            categoria: body.categoria,
            prompt_texto: body.prompt_texto,
            preset_base: body.preset_base,
            regla_sin_envases: body.regla_sin_envases,
            es_favorito: body.es_favorito
        });
        res.json({ ok: true, prompt });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error actualizando prompt guardado:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.delete('/admin/imagenes-base/prompts/:id', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        await nodosService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });
        const eliminado = await lamdaImagenesBaseService.eliminarPromptGuardado(dbProduccion, req.params.id);
        res.json({ ok: true, eliminado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error eliminando prompt guardado:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.get('/admin/imagenes-base/ingredientes-receta', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        await nodosService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });
        const rutaStr = String(req.query.ruta_subrama || '').trim();
        const fidelidad = await lamdaImagenesBaseService.resolverFidelidadIngredientesParaDestino(dbProduccion, {
            familia_id: req.query.familia_id ? Number(req.query.familia_id) : null,
            articulo_principal: String(req.query.articulo_principal || '').trim(),
            ruta_subrama: rutaStr,
            nombre_variante: String(req.query.nombre_variante || '').trim(),
            ingrediente_id: req.query.ingrediente_id ? Number(req.query.ingrediente_id) : null,
            articulo_sku: String(req.query.articulo_sku || '').trim() || null
        });
        res.json({ ok: true, fidelidad });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error resolviendo fidelidad de ingredientes:', error);
        res.status(error.statusCode || 500).json({ ok: false, error: error.message });
    }
});

router.post('/admin/imagenes-base/generar-ia', bloquearEnDominioPublicoTienda, middlewareSubidaReferenciasIaOpcional, async (req, res) => {
    try {
        await nodosService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });
        const body = req.body || {};
        let rutaLabels = body.ruta_subrama_labels || body.ruta_subrama || [];
        if (typeof rutaLabels === 'string') {
            try {
                const parsed = JSON.parse(rutaLabels);
                if (Array.isArray(parsed)) rutaLabels = parsed;
            } catch (_) {}
        }
        let imagenesRef = Array.isArray(req.files) && req.files.length > 0
            ? req.files.map(f => ({ buffer: f.buffer, mimeType: f.mimetype }))
            : body.imagenes_referencia;
        if (typeof imagenesRef === 'string') {
            try { imagenesRef = JSON.parse(imagenesRef); } catch (_) { imagenesRef = []; }
        }
        const preview = await lamdaImagenesBaseService.generarPreviewImagenBaseIA({
            db: dbProduccion,
            familia_id: body.familia_id ? Number(body.familia_id) : null,
            familia_nombre: body.familia_nombre || '',
            articulo_principal: body.articulo_principal || '',
            ruta_subrama_labels: rutaLabels,
            nombre_variante: body.nombre_variante || '',
            ingrediente_id: body.ingrediente_id ? Number(body.ingrediente_id) : null,
            articulo_sku: body.articulo_sku || null,
            preset_estilo: body.preset_estilo || 'cuenco_neutro',
            modo_prompt: body.modo_prompt || null,
            calidad: body.calidad || 'estandar',
            prompt_personalizado: body.prompt_personalizado || '',
            incluir_regla_sin_envases: body.incluir_regla_sin_envases !== undefined ? body.incluir_regla_sin_envases : true,
            incluir_fidelidad_ingredientes: body.incluir_fidelidad_ingredientes !== undefined ? body.incluir_fidelidad_ingredientes : true,
            prompt_guardado_id: body.prompt_guardado_id || null,
            imagenes_referencia: imagenesRef || []
        });
        res.json({ ok: true, ...preview });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error generando imagen base IA:', error);
        res.status(error.statusCode || 500).json({ ok: false, error: error.message });
    }
});

router.post('/admin/imagenes-base/confirmar-ia', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        await nodosService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });
        const body = req.body || {};
        const clavesSec = Array.isArray(body.claves_secundarias)
            ? body.claves_secundarias
            : (body.claves_secundarias ? String(body.claves_secundarias).split(',').map(s => s.trim()).filter(Boolean) : []);
        const resultado = await lamdaImagenesBaseService.confirmarPreviewImagenBaseIA(dbProduccion, {
            preview_token: body.preview_token,
            familia_id: body.familia_id || null,
            familia_nombre: body.familia_nombre || null,
            articulo_principal: body.articulo_principal || null,
            ruta_subrama: body.ruta_subrama || null,
            etiqueta: body.etiqueta || body.titulo_referencia || null,
            tipo_ancla: body.tipo_ancla || 'ANCLA_PRINCIPAL',
            ingrediente_id: body.ingrediente_id || null,
            clave_producto_base: body.clave_producto_base || null,
            claves_secundarias: clavesSec,
            articulo_sku: body.articulo_sku || null,
            titulo_referencia: body.titulo_referencia || null,
            aplicar_al_ancla: body.aplicar_al_ancla !== false
        });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error confirmando imagen base IA:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/admin/imagenes-base', bloquearEnDominioPublicoTienda, middlewareSubidaFotoOpcional, async (req, res) => {
    try {
        await nodosService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });
        if (!req.file || !req.file.buffer) {
            return res.status(400).json({ ok: false, error: 'Debés adjuntar una imagen.' });
        }
        const body = req.body || {};
        const clavesSec = body.claves_secundarias
            ? String(body.claves_secundarias).split(',').map(s => s.trim()).filter(Boolean)
            : [];
        const origenPermitido = String(body.origen_tipo || '').trim().toUpperCase() === 'UPLOAD_MOVIL' ? 'UPLOAD_MOVIL' : 'UPLOAD_PC';
        const resultado = await lamdaImagenesBaseService.guardarImagenBaseLamda(dbProduccion, {
            tipo_ancla: body.tipo_ancla || 'ANCLA_PRINCIPAL',
            familia_id: body.familia_id || null,
            familia_nombre: body.familia_nombre || null,
            articulo_principal: body.articulo_principal || null,
            ruta_subrama: body.ruta_subrama || null,
            ingrediente_id: body.ingrediente_id || null,
            clave_producto_base: body.clave_producto_base || null,
            claves_secundarias: clavesSec,
            articulo_sku: body.articulo_sku || null,
            titulo_referencia: body.titulo_referencia || null,
            origen_tipo: origenPermitido,
            buffer: req.file.buffer
        });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error guardando imagen base LAMDA:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.delete('/admin/imagenes-base/:id', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        await nodosService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });
        const rawSec = req.query.claves_secundarias || (req.body && req.body.claves_secundarias) || '';
        const clavesSec = Array.isArray(rawSec)
            ? rawSec
            : String(rawSec).split(',').map(s => s.trim()).filter(Boolean);
        const eliminada = await lamdaImagenesBaseService.eliminarImagenBaseLamda(dbProduccion, req.params.id, {
            claves_secundarias: clavesSec
        });
        res.json({ ok: true, eliminada });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error eliminando imagen base LAMDA:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/gestor/:nodoId/sumar-catalogo
 * Permite al Gestor incorporar en 1 toque a Mi Oferta y Márgenes un artículo ya cotizado
 * en el Catálogo Base de Nodos, sin pedir nueva cotización.
 */
router.post('/gestor/:nodoId/sumar-catalogo', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para modificar otro Nodo.' });
        }
        const catalogoId = req.body && req.body.catalogo_id;
        const oferta = await nodosService.sumarArticuloCatalogoANodo(req.params.nodoId, catalogoId);
        res.json({ ok: true, oferta });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error incorporando artículo de catálogo al Nodo:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

// ============================================================================
// ENDPOINTS ETAPA 2: TIENDA MARCA BLANCA DEL VECINO Y PANEL DEL GESTOR
// ============================================================================

/**
 * POST /api/produccion/nodos/gestor/:slug/login
 * Autentica al Gestor titular del nodo (multi-dispositivo) o a un Superadmin maestro LAMDA (rol_id = 1).
 */
router.post('/gestor/:slug/login', async (req, res) => {
    const slug = String(req.params.slug || '').trim();
    const rl = verificarRateLimitLoginGestor(req, slug);
    if (rl.blocked) {
        return res.status(429).json({
            ok: false,
            code: 'LOGIN_RATE_LIMITED',
            error: `Demasiados intentos fallidos. Probá nuevamente en ${rl.retryMin} min.`
        });
    }
    try {
        const usuario = String(req.body?.usuario || '').trim();
        const password = typeof req.body?.password === 'string' ? req.body.password : '';
        const sesion = await nodosService.autenticarLoginGestorOSuperadmin(slug, usuario, password);
        registrarResultadoLoginGestor(rl.key, true);
        res.json(sesion);
    } catch (error) {
        registrarResultadoLoginGestor(rl.key, false);
        res.status(error.statusCode || 401).json({
            ok: false,
            code: error.code || 'GESTOR_LOGIN_FAILED',
            error: error.message
        });
    }
});

/**
 * GET /api/produccion/nodos/portal/:slug
 * Devuelve el catálogo publicado, horarios de corte, próxima entrega, pedidos y ofertas del Nodo
 */
router.get('/portal/:slug', async (req, res, next) => {
    const vistaReq = String(req.query.vista || '').trim().toLowerCase();
    if (vistaReq === 'gestor') {
        return autenticarGestorSiPublicoOToken(req, res, () => {
            if (!req.esSuperadminLamda) {
                const slugReqLower = String(req.params.slug || '').trim().toLowerCase();
                const slugAuthLower = String(req.nodoAuth?.slug || '').trim().toLowerCase();
                const slugHistLower = String(req.nodoAuth?.slug_historico || '').trim().toLowerCase();
                if (req.nodoAuth && slugAuthLower !== slugReqLower && (!slugHistLower || slugHistLower !== slugReqLower)) {
                    return res.status(403).json({
                        ok: false,
                        code: 'GESTOR_WRONG_NODE',
                        error: 'El acceso de Gestor no corresponde a este Nodo.'
                    });
                }
            }
            return next();
        });
    }
    return next();
}, async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const fechaSimulada = req.query.fecha_simulada || null;
        const vista = req.query.vista || '';
        const data = await nodosService.obtenerDatosPortalNodo(req.params.slug, fechaSimulada, {
            vista,
            strictSlug: true
        });
        if (String(vista).trim().toLowerCase() === 'gestor' && req.gestorAuthCtx) {
            data.sesion_gestor = {
                tipo: req.gestorAuthCtx.tipo,
                es_superadmin: Boolean(req.gestorAuthCtx.es_superadmin),
                usuario: req.gestorAuthCtx.usuario || null,
                nombre_completo: req.gestorAuthCtx.nombre_completo || null
            };
        }
        if (data && data.nodo && data.nodo.id) {
            data.auth_challenge = nodosAuthOtpService.emitirChallengeAuthTienda({
                nodoId: data.nodo.id,
                slug: data.nodo.slug
            });
            data.auth_config = {
                otp_requerido_alta: data.nodo.otp_requerido_alta !== false,
                ttl_segundos: nodosAuthOtpService.OTP_TTL_SEGUNDOS,
                email_ttl_segundos: nodosAuthOtpService.EMAIL_OTP_TTL_SEGUNDOS,
                cooldown_segundos: nodosAuthOtpService.OTP_COOLDOWN_SEGUNDOS
            };
            data.auth_canales = nodosAuthOtpService.obtenerCapacidadesAuthTienda();
        }
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /portal/:slug:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/tienda/:slug/cotizar-cp
 * Cotiza envío postal nacional por Código Postal (4 dígitos) y subtotal de productos
 */
router.get('/tienda/:slug/cotizar-cp', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const resultado = await nodosService.cotizarEnvioPostalTienda(
            req.params.slug,
            req.query.cp || '',
            Number(req.query.subtotal || 0)
        );
        res.json(resultado);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/tienda/:slug/cotizar-envio
 * Cotiza envío postal nacional real considerando ítems/peso/caja y puntos de retiro reales
 */
router.post('/tienda/:slug/cotizar-envio', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const resultado = await nodosService.cotizarEnvioPostalDinamicoTienda(req.params.slug, req.body || {});
        res.json(resultado);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/tienda/:slug/geocodificar?q=...
 * Geocodificador AR público acotado a la zona del Nodo para ayudar al vecino a ubicar su calle en el mapa.
 */
router.get('/tienda/:slug/geocodificar', limitarConsultasPublicasSeguimiento, async (req, res) => {
    try {
        const q = String(req.query.q || '').trim();
        const data = await nodosService.geocodificarDireccionParaTienda(req.params.slug, q);
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /tienda/:slug/geocodificar:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/tienda/:slug/geocodificar-inverso?lat=...&lng=...
 * Geocodificación inversa pública en Marca Blanca para mostrar calle/barrio detectado al mover el pin.
 */
router.get('/tienda/:slug/geocodificar-inverso', limitarConsultasPublicasSeguimiento, async (req, res) => {
    try {
        const data = await nodosService.geocodificarInversoParaTienda(req.params.slug, req.query.lat, req.query.lng);
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /tienda/:slug/geocodificar-inverso:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/tienda/:slug/seguimiento/:token
 * Seguimiento en vivo Marca Blanca por token criptográfico (6 hitos envío / 5 hitos retiro)
 */
router.get('/tienda/:slug/seguimiento/:token', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const data = await nodosService.obtenerSeguimientoPublicoPedidoVecino(req.params.slug, req.params.token);
        const vid = String(req.query.vid || '').trim();
        if (vid && data?.pedido) {
            const ipReq = String(req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0] : '') || req.ip || '').trim();
            nodosAnaliticaService.vincularVisitanteConVecino({
                visitorId: vid,
                nodoId: data.pedido.nodo_id,
                vecinoId: data.pedido.vecino_id,
                vecinoNombre: data.identidad_vecino?.nombre_completo || data.pedido.vecino_nombre,
                vecinoTelefono: data.identidad_vecino?.telefono_whatsapp || data.pedido.vecino_telefono,
                telefonoNormalizado: data.identidad_vecino?.telefono_normalizado || null,
                identificadoVia: 'SEGUIMIENTO_TOKEN',
                ipOrigen: ipReq,
                userAgent: req.headers['user-agent'] || ''
            }).catch(() => {});
        }
        res.json({ ok: true, ...data });
    } catch (error) {
        res.status(404).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/tienda/:slug/seguimiento/:token/postventa
 * Confirmación opcional de recepción, calificación 1..5 estrellas y comentarios/reclamos con foto (Marca Blanca).
 */
router.post('/tienda/:slug/seguimiento/:token/postventa', limitarConsultasPublicasSeguimiento, async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const data = await nodosService.registrarPostventaClientePorToken(
            req.params.slug,
            req.params.token,
            req.body || {}
        );
        res.json({ ok: true, ...data });
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/seguimiento/:token
 * Seguimiento directo por token criptográfico sin requerir slug en la URL
 */
router.get('/seguimiento/:token', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const data = await nodosService.obtenerSeguimientoPublicoPedidoVecino('', req.params.token);
        const vid = String(req.query.vid || '').trim();
        if (vid && data?.pedido) {
            const ipReq = String(req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0] : '') || req.ip || '').trim();
            nodosAnaliticaService.vincularVisitanteConVecino({
                visitorId: vid,
                nodoId: data.pedido.nodo_id,
                vecinoId: data.pedido.vecino_id,
                vecinoNombre: data.identidad_vecino?.nombre_completo || data.pedido.vecino_nombre,
                vecinoTelefono: data.identidad_vecino?.telefono_whatsapp || data.pedido.vecino_telefono,
                telefonoNormalizado: data.identidad_vecino?.telefono_normalizado || null,
                identificadoVia: 'SEGUIMIENTO_TOKEN',
                ipOrigen: ipReq,
                userAgent: req.headers['user-agent'] || ''
            }).catch(() => {});
        }
        res.json({ ok: true, ...data });
    } catch (error) {
        res.status(404).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/seguimiento/:token/postventa
 * Alias público sin slug en URL para confirmación de recepción, calificación, comentario o reclamo con foto.
 */
router.post('/seguimiento/:token/postventa', limitarConsultasPublicasSeguimiento, async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const data = await nodosService.registrarPostventaClientePorToken(
            '',
            req.params.token,
            req.body || {}
        );
        res.json({ ok: true, ...data });
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

// Límite de tasa por IP para consultas públicas de seguimiento sin token (anti-enumeración en túnel móvil)
const _rateLimitSeguimientoWaMap = new Map();
const RATE_LIMIT_WA_VENTANA_MS = 60 * 1000;
const RATE_LIMIT_WA_MAX_POR_MINUTO = 12;

function limitarConsultasPublicasSeguimiento(req, res, next) {
    const ahora = Date.now();
    if (_rateLimitSeguimientoWaMap.size > 500) {
        for (const [k, v] of _rateLimitSeguimientoWaMap.entries()) {
            if (ahora - v.inicio > RATE_LIMIT_WA_VENTANA_MS) {
                _rateLimitSeguimientoWaMap.delete(k);
            }
        }
    }

    const ipRaw = String(
        req.headers['cf-connecting-ip'] ||
        (req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0] : '') ||
        req.ip ||
        req.socket?.remoteAddress ||
        'anon'
    ).trim();

    let registro = _rateLimitSeguimientoWaMap.get(ipRaw);
    if (!registro || (ahora - registro.inicio) >= RATE_LIMIT_WA_VENTANA_MS) {
        registro = { inicio: ahora, conteo: 0 };
        _rateLimitSeguimientoWaMap.set(ipRaw, registro);
    }

    registro.conteo += 1;
    if (registro.conteo > RATE_LIMIT_WA_MAX_POR_MINUTO) {
        const segRestantes = Math.max(1, Math.ceil((RATE_LIMIT_WA_VENTANA_MS - (ahora - registro.inicio)) / 1000));
        res.set('Retry-After', String(segRestantes));
        return res.status(429).json({
            ok: false,
            error: `Realizaste demasiadas consultas seguidas. Esperá ${segRestantes} segundos y volvé a intentar.`
        });
    }

    next();
}

/**
 * POST /api/produccion/nodos/tienda/:slug/seguimiento-whatsapp
 * Consulta pública de cero fricción ingresando únicamente el número de WhatsApp:
 * aplica límite de consultas por minuto y devuelve datos sensibles parcialmente enmascarados.
 */
router.post('/tienda/:slug/seguimiento-whatsapp', limitarConsultasPublicasSeguimiento, async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const data = await nodosService.consultarSeguimientoPublicoPorWhatsapp(req.params.slug, req.body || {});
        const metaTel = data._telemetria_vecino || null;
        delete data._telemetria_vecino;
        const vid = String(req.body?.visitor_id || '').trim();
        if (vid && metaTel) {
            const reqMeta = {
                ip: extraerIpRealTelemetria(req),
                userAgent: req.headers['user-agent'] || ''
            };
            nodosAnaliticaService.vincularVisitanteConVecino({
                visitorId: vid,
                nodoId: metaTel.nodo_id,
                vecinoId: metaTel.vecino_id,
                vecinoNombre: metaTel.vecino_nombre,
                vecinoTelefono: metaTel.vecino_telefono,
                telefonoNormalizado: metaTel.telefono_normalizado,
                identificadoVia: 'WHATSAPP_SEGUIMIENTO',
                ipOrigen: reqMeta.ip,
                userAgent: reqMeta.userAgent
            }).catch(() => {});
            nodosAnaliticaService.registrarEventoTelemetriaTienda(
                req.params.slug,
                {
                    visitor_id: vid,
                    tipo_evento: 'consulta_seguimiento_whatsapp',
                    vecino_nombre: metaTel.vecino_nombre,
                    vecino_telefono: metaTel.vecino_telefono,
                    telefono_normalizado: metaTel.telefono_normalizado,
                    codigo_pedido: metaTel.codigo_pedido,
                    detalle: 'Consulta por WhatsApp en Tienda'
                },
                reqMeta
            ).catch(() => {});
        }
        res.json({ ok: true, ...data });
    } catch (error) {
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/tienda/:slug/buscar-seguimiento
 * Buscador público validando coincidencia simultánea de WhatsApp + código #NB-...
 */
router.post('/tienda/:slug/buscar-seguimiento', limitarConsultasPublicasSeguimiento, async (req, res) => {
    try {
        const data = await nodosService.buscarSeguimientoPublicoPorTelefonoYPedido(req.params.slug, req.body || {});
        const metaTel = data._telemetria_vecino || null;
        delete data._telemetria_vecino;
        const vid = String(req.body?.visitor_id || '').trim();
        if (vid && metaTel) {
            const reqMeta = {
                ip: extraerIpRealTelemetria(req),
                userAgent: req.headers['user-agent'] || ''
            };
            nodosAnaliticaService.vincularVisitanteConVecino({
                visitorId: vid,
                nodoId: metaTel.nodo_id,
                vecinoId: metaTel.vecino_id,
                vecinoNombre: metaTel.vecino_nombre,
                vecinoTelefono: metaTel.vecino_telefono,
                telefonoNormalizado: metaTel.telefono_normalizado,
                identificadoVia: 'BUSQUEDA_PEDIDO',
                ipOrigen: reqMeta.ip,
                userAgent: reqMeta.userAgent
            }).catch(() => {});
            nodosAnaliticaService.registrarEventoTelemetriaTienda(
                req.params.slug,
                {
                    visitor_id: vid,
                    tipo_evento: 'consulta_seguimiento_whatsapp',
                    vecino_nombre: metaTel.vecino_nombre,
                    vecino_telefono: metaTel.vecino_telefono,
                    telefono_normalizado: metaTel.telefono_normalizado,
                    codigo_pedido: metaTel.codigo_pedido,
                    detalle: 'Búsqueda de pedido por código y WhatsApp'
                },
                reqMeta
            ).catch(() => {});
        }
        res.json({ ok: true, ...data });
    } catch (error) {
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/tienda/:slug/consultar-stock
 * Registra consulta/solicitud de aviso sobre un artículo en estado "Sin stock momentáneo" (Modo Consultar),
 * anclando el evento e identidad a [SKU] Nomenclatura Oficial LAMDA para Radar y Actividad del Nodo.
 */
router.post('/tienda/:slug/consultar-stock', limitarTelemetriaPublicaTienda, async (req, res) => {
    try {
        const resultado = await nodosService.registrarConsultaStockTiendaPublica(
            req.params.slug,
            req.body || {},
            {
                ip: extraerIpRealTelemetria(req),
                userAgent: req.headers['user-agent'] || ''
            }
        );
        res.json(resultado);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

const _rateLimitPedidosPublicosMap = new Map();
const RATE_LIMIT_PEDIDOS_VENTANA_MS = 60 * 1000;
const RATE_LIMIT_PEDIDOS_MAX_POR_MINUTO = 20;

function limitarPedidosPublicos(req, res, next) {
    const ahora = Date.now();
    if (_rateLimitPedidosPublicosMap.size > 500) {
        for (const [k, v] of _rateLimitPedidosPublicosMap.entries()) {
            if (ahora - v.inicio > RATE_LIMIT_PEDIDOS_VENTANA_MS) {
                _rateLimitPedidosPublicosMap.delete(k);
            }
        }
    }
    const ipRaw = String(
        req.headers['cf-connecting-ip'] ||
        (req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0] : '') ||
        req.ip ||
        req.socket?.remoteAddress ||
        'anon'
    ).trim();
    let reg = _rateLimitPedidosPublicosMap.get(ipRaw);
    if (!reg || (ahora - reg.inicio) >= RATE_LIMIT_PEDIDOS_VENTANA_MS) {
        reg = { inicio: ahora, conteo: 0 };
        _rateLimitPedidosPublicosMap.set(ipRaw, reg);
    }
    reg.conteo += 1;
    if (reg.conteo > RATE_LIMIT_PEDIDOS_MAX_POR_MINUTO) {
        const segRestantes = Math.max(1, Math.ceil((RATE_LIMIT_PEDIDOS_VENTANA_MS - (ahora - reg.inicio)) / 1000));
        res.set('Retry-After', String(segRestantes));
        return res.status(429).json({
            ok: false,
            error: `Demasiados pedidos seguidos desde esta conexión. Esperá ${segRestantes} segundos.`
        });
    }
    next();
}

/**
 * POST /api/produccion/nodos/gestor/:nodoId/lotes/:canastoId/confirmar-recepcion
 * Confirmación de 1 toque de recepción física del lote en el Nodo (Hito 3 -> 4 + Débito CB-NODO-xxx)
 */
router.post('/gestor/:nodoId/lotes/:canastoId/confirmar-recepcion', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para confirmar lotes de otro Nodo.' });
        }
        const resultado = await nodosService.confirmarRecepcionLotePorGestor(
            req.params.nodoId,
            req.params.canastoId,
            req.body || {}
        );
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en confirmar-recepcion de lote:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/gestor/:nodoId/mostrador/validar-qr
 * Valida en tiempo real un código QR (pantalla de cliente o etiqueta ZPL) o código manual
 * para retiro en mostrador, verificando pertenencia al nodo, recepción en local (Hito 4) y pago acreditado.
 */
router.post('/gestor/:nodoId/mostrador/validar-qr', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para validar entregas de otro Nodo.' });
        }
        const resultado = await nodosService.validarQrRetiroMostradorGestor(
            req.params.nodoId,
            req.body || {}
        );
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en mostrador/validar-qr:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/gestor/:nodoId/pedidos/:pedidoId/estado-entrega
 * Controles de 1 toque del Gestor: SALIO_REPARTO (Hito 5) y ENTREGADO (Hito 6 + cobro efectivo unificado)
 */
router.post('/gestor/:nodoId/pedidos/:pedidoId/estado-entrega', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth) {
            if (Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
                return res.status(403).json({ ok: false, error: 'No autorizado para modificar entregas de otro Nodo.' });
            }
            await nodosService.asegurarPedidoPerteneceANodo(req.params.pedidoId, req.nodoAuth.id);
        }
        const resultado = await nodosService.actualizarEstadoEntregaVecinoPorGestor(
            req.params.nodoId,
            req.params.pedidoId,
            req.body || {}
        );
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en estado-entrega de pedido vecinal:', error);
        const errBody = { ok: false, error: error.message };
        if (error.code) errBody.code = error.code;
        if (error.reserva_local) errBody.reserva_local = error.reserva_local;
        res.status(error.statusCode || 400).json(errBody);
    }
});

/**
 * ============================================================================
 * PRODUCTOS Y RESERVAS LOCALES AL RETIRAR (ETAPA 15 — ALTERNATIVA 2)
 * Rutas 100% aisladas de stock/facturación/liquidación de LAMDA.
 * ============================================================================
 */
router.get('/gestor/:nodoId/productos-locales', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para ver productos locales de otra tienda.' });
        }
        const productos = await nodosProductosLocalesService.listarProductosLocalesNodo(dbProduccion, req.params.nodoId);
        const reservas = await nodosProductosLocalesService.listarReservasLocalesNodo(dbProduccion, req.params.nodoId, {
            soloPuras: String(req.query?.solo_puras || '').toLowerCase() === 'true'
        });
        res.json({ ok: true, productos_locales: productos, reservas_locales: reservas });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET productos-locales:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/gestor/:nodoId/productos-locales', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para crear productos locales en otra tienda.' });
        }
        const producto = await nodosProductosLocalesService.guardarProductoLocalGestor(req.params.nodoId, req.body || {}, null);
        res.json({ ok: true, producto });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST productos-locales:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.put('/gestor/:nodoId/productos-locales/:productoId', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para editar productos locales de otra tienda.' });
        }
        const producto = await nodosProductosLocalesService.guardarProductoLocalGestor(req.params.nodoId, req.body || {}, req.params.productoId);
        res.json({ ok: true, producto });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT productos-locales/:productoId:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.delete('/gestor/:nodoId/productos-locales/:productoId', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para eliminar productos locales de otra tienda.' });
        }
        const resultado = await nodosProductosLocalesService.eliminarProductoLocalGestor(req.params.nodoId, req.params.productoId);
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en DELETE productos-locales/:productoId:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.put('/gestor/:nodoId/productos-locales-config', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para modificar la configuración local de otra tienda.' });
        }
        const config = await nodosProductosLocalesService.actualizarConfigProductosLocalesGestor(req.params.nodoId, req.body || {});
        res.json({ ok: true, config_productos_locales: config });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT productos-locales-config:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/gestor/:nodoId/reservas-locales/:reservaId/entregar', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para entregar reservas locales de otra tienda.' });
        }
        const resultado = await nodosProductosLocalesService.entregarReservaLocalGestor(
            req.params.nodoId,
            req.params.reservaId,
            req.body || {}
        );
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST reservas-locales/:reservaId/entregar:', error);
        const errBody = { ok: false, error: error.message };
        if (error.code) errBody.code = error.code;
        res.status(error.statusCode || 400).json(errBody);
    }
});

router.post('/gestor/:nodoId/reservas-locales/:reservaId/anular', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para anular reservas locales de otra tienda.' });
        }
        const resultado = await nodosProductosLocalesService.anularReservaLocalGestor(
            req.params.nodoId,
            req.params.reservaId,
            req.body || {}
        );
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST reservas-locales/:reservaId/anular:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/gestor/:nodoId/postventa
 * Bandeja Marca Blanca de comentarios, calificaciones y reclamos con foto para el Gestor del Nodo.
 */
router.get('/gestor/:nodoId/postventa', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para ver opiniones de otro Nodo.' });
        }
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const resultado = await nodosService.listarBandejaPostventaGestor(req.params.nodoId, req.query || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PATCH /api/produccion/nodos/gestor/:nodoId/postventa/:feedbackId
 * Actualiza estado de gestión y nota de resolución desde el Panel del Gestor (Marca Blanca).
 */
router.patch('/gestor/:nodoId/postventa/:feedbackId', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para gestionar opiniones de otro Nodo.' });
        }
        const feedback = await nodosService.actualizarEstadoPostventa({
            feedbackId: req.params.feedbackId,
            nodoId: req.params.nodoId,
            estado: req.body?.estado,
            notaResolucion: req.body?.nota_resolucion,
            publicadoVidriera: req.body?.publicado_vidriera,
            actor: req.body?.resuelto_por || 'GESTOR_NODO',
            esGestor: true
        });
        res.json({ ok: true, feedback });
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/gestor/:nodoId/pedidos/:pedidoId/aviso-transferencia-puerta
 * Permite al Gestor en calle/puerta informar (con captura opcional) que un pedido emitido en EFECTIVO
 * fue pagado por transferencia al alias de LAMDA, quitándolo del efectivo a rendir y dejándolo listo
 * para `conciliarCreditosBancariosNodos`.
 */
router.post('/gestor/:nodoId/pedidos/:pedidoId/aviso-transferencia-puerta', autenticarGestorSiPublicoOToken, middlewareSubidaComprobanteOpcional, async (req, res) => {
    try {
        if (req.nodoAuth) {
            if (Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
                return res.status(403).json({ ok: false, error: 'No autorizado para modificar pagos de otro Nodo.' });
            }
            await nodosService.asegurarPedidoPerteneceANodo(req.params.pedidoId, req.nodoAuth.id);
        }
        const resultado = await nodosService.registrarTransferenciaEnPuertaGestor(
            req.params.nodoId,
            req.params.pedidoId,
            req.body || {},
            req.file || null
        );
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en aviso-transferencia-puerta:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

// Aprobación o rechazo de envío fuera de zona a coordinar (desbloquea recién ahí pago y preparación)
router.post('/gestor/:nodoId/pedidos/:pedidoId/resolver-envio-coordinar', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth) {
            if (Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
                return res.status(403).json({ ok: false, error: 'No autorizado para resolver pedidos de otro Nodo.' });
            }
            await nodosService.asegurarPedidoPerteneceANodo(req.params.pedidoId, req.nodoAuth.id);
        }
        const resultado = await nodosService.resolverAprobacionEnvioFueraZonaGestor(
            req.params.nodoId,
            req.params.pedidoId,
            req.body || {}
        );
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en resolver-envio-coordinar:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

// Gestión operativa de pedidos desde Panel del Gestor (Edición, Pausa/Suspensión, Reanudación, Cambio a Efectivo y Cancelación)
router.put('/gestor/:nodoId/pedidos/:pedidoId/editar', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth) {
            if (Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
                return res.status(403).json({ ok: false, error: 'No autorizado para editar pedidos de otra tienda.' });
            }
            await nodosService.asegurarPedidoPerteneceANodo(req.params.pedidoId, req.nodoAuth.id);
        }
        const resultado = await nodosService.editarItemsPedidoVecinoNodo(
            req.params.pedidoId,
            req.body || {},
            { actorTipo: 'GESTOR', actorNombre: req.nodoAuth?.gestor_nombre || 'Gestor' }
        );
        res.json(resultado);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/gestor/:nodoId/pedidos/:pedidoId/suspender', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth) {
            if (Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
                return res.status(403).json({ ok: false, error: 'No autorizado para pausar pedidos de otra tienda.' });
            }
            await nodosService.asegurarPedidoPerteneceANodo(req.params.pedidoId, req.nodoAuth.id);
        }
        const resultado = await nodosService.suspenderPedidoVecinoNodo(req.params.pedidoId, req.body || {});
        res.json(resultado);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/gestor/:nodoId/pedidos/:pedidoId/reanudar', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth) {
            if (Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
                return res.status(403).json({ ok: false, error: 'No autorizado para reanudar pedidos de otra tienda.' });
            }
            await nodosService.asegurarPedidoPerteneceANodo(req.params.pedidoId, req.nodoAuth.id);
        }
        const resultado = await nodosService.reanudarPedidoVecinoNodo(req.params.pedidoId, req.body || {});
        res.json(resultado);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/gestor/:nodoId/pedidos/:pedidoId/cambiar-medio-pago', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth) {
            if (Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
                return res.status(403).json({ ok: false, error: 'No autorizado para modificar pagos de otra tienda.' });
            }
            await nodosService.asegurarPedidoPerteneceANodo(req.params.pedidoId, req.nodoAuth.id);
        }
        const resultado = await nodosService.cambiarMedioPagoPedidoVecinoNodo(
            req.params.pedidoId,
            req.body || {},
            { actorTipo: 'GESTOR', actorNombre: req.nodoAuth?.gestor_nombre || 'Gestor' }
        );
        res.json(resultado);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/gestor/:nodoId/pedidos/:pedidoId/cancelar', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth) {
            if (Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
                return res.status(403).json({ ok: false, error: 'No autorizado para cancelar pedidos de otra tienda.' });
            }
            await nodosService.asegurarPedidoPerteneceANodo(req.params.pedidoId, req.nodoAuth.id);
        }
        const resultado = await nodosService.anularPedidoVecinoNodo(req.params.pedidoId, {
            ...(req.body || {}),
            actor_tipo: 'GESTOR',
            actor_nombre: req.nodoAuth?.gestor_nombre || 'Gestor del Nodo'
        });
        res.json(resultado);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/gestor/:nodoId/pedidos/:pedidoId/reenviar-recibo-whatsapp
 * Reenvía desde el celular del gestor el recibo PNG con membrete oficial al WhatsApp registrado del cliente.
 */
router.post('/gestor/:nodoId/pedidos/:pedidoId/reenviar-recibo-whatsapp', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth) {
            if (Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
                return res.status(403).json({ ok: false, error: 'No autorizado para enviar recibos de otra tienda.' });
            }
            await nodosService.asegurarPedidoPerteneceANodo(req.params.pedidoId, req.nodoAuth.id);
        }
        const resultado = await nodosService.reenviarReciboWhatsAppPorGestor(
            req.params.nodoId,
            req.params.pedidoId,
            req.body || {}
        );
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en reenviar-recibo-whatsapp:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/pedidos/:pedidoId/recibo-marca-blanca.png
 * Renderiza el Recibo de Pago en PNG de alta definición con el membrete oficial de la tienda (cero menciones a LAMDA / nodo).
 */
router.get('/pedidos/:pedidoId/recibo-marca-blanca.png', async (req, res) => {
    try {
        const tokenGestor = extraerTokenGestorRequest(req);
        const authCtx = tokenGestor
            ? await nodosService.resolverContextoAuthGestorDesdeToken(tokenGestor, extraerContextoNodoParaAuth(req))
            : null;
        const nodoAuth = authCtx?.es_superadmin ? { es_superadmin: true } : (authCtx?.nodo || null);
        const trackingToken = String(req.query.tracking_token || '').trim();
        const portalToken = String(req.query.portal_token || '').trim();
        const esPublico = esSolicitudPublicaNodos(req) || Boolean(trackingToken || portalToken || tokenGestor);

        const rec = await nodosService.obtenerReciboPngAutorizadoPedido(req.params.pedidoId, {
            esHostPublico: esPublico,
            nodoAuth,
            trackingToken,
            portalToken
        });
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Content-Disposition', `inline; filename="${rec.filename}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=60');
        res.send(rec.buffer);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/gestor/:nodoId/geocodificar?q=...
 * Geocodificador AR autenticado para corregir ubicaciones de vecinos desde el Panel del Gestor.
 */
router.get('/gestor/:nodoId/geocodificar', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para geocodificar en otro Nodo.' });
        }
        const q = String(req.query.q || '').trim();
        const data = await nodosService.geocodificarDireccionParaGestor(req.params.nodoId, q);
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /gestor/:nodoId/geocodificar:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/gestor/:nodoId/reparto/sugerir-orden
 * Calcula orden óptimo de paradas (Nearest-Neighbor + 2-opt) desde el Nodo o GPS actual.
 */
router.post('/gestor/:nodoId/reparto/sugerir-orden', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para ordenar repartos de otro Nodo.' });
        }
        const resultado = await nodosService.sugerirOrdenRepartoGestor(req.params.nodoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /gestor/:nodoId/reparto/sugerir-orden:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/gestor/:nodoId/reparto/orden
 * Persiste orden manual de paradas desde botones táctiles Subir/Bajar.
 */
router.put('/gestor/:nodoId/reparto/orden', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para modificar el orden de otro Nodo.' });
        }
        const resultado = await nodosService.guardarOrdenManualRepartoGestor(req.params.nodoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /gestor/:nodoId/reparto/orden:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/gestor/:nodoId/reparto/seleccion
 * Agrega (AGREGAR) o quita (QUITAR) pedidos arbitrarios de la Hoja de Ruta activa del Gestor.
 */
router.put('/gestor/:nodoId/reparto/seleccion', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para modificar la hoja de ruta de otro Nodo.' });
        }
        const resultado = await nodosService.actualizarSeleccionHojaRutaGestor(req.params.nodoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /gestor/:nodoId/reparto/seleccion:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/gestor/:nodoId/reparto/iniciar
 * Pasa los pedidos de la Hoja de Ruta a EN_CAMINO_VECINO (Hito 5) preservando el orden establecido.
 */
router.post('/gestor/:nodoId/reparto/iniciar', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para iniciar reparto de otro Nodo.' });
        }
        const resultado = await nodosService.iniciarModoRepartoGestor(req.params.nodoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /gestor/:nodoId/reparto/iniciar:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/gestor/:nodoId/reparto/pedidos/:pedidoId/coordenadas
 * Guarda/corrige pin exacto en Leaflet para el pedido, el vecino y sus envíos pendientes iguales.
 */
router.put('/gestor/:nodoId/reparto/pedidos/:pedidoId/coordenadas', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth) {
            if (Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
                return res.status(403).json({ ok: false, error: 'No autorizado para editar ubicaciones de otro Nodo.' });
            }
            await nodosService.asegurarPedidoPerteneceANodo(req.params.pedidoId, req.nodoAuth.id);
        }
        const resultado = await nodosService.actualizarCoordenadasPedidoYVecinoGestor(
            req.params.nodoId,
            req.params.pedidoId,
            req.body || {}
        );
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /gestor/:nodoId/reparto/pedidos/:pedidoId/coordenadas:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/gestor/:nodoId/reparto/radar
 * Actualiza o apaga el radar en vivo de proximidad del Gestor (expira automáticamente en 4 min).
 */
router.post('/gestor/:nodoId/reparto/radar', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para actualizar radar de otro Nodo.' });
        }
        const resultado = await nodosService.actualizarRadarRepartoGestor(req.params.nodoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /gestor/:nodoId/reparto/radar:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/gestor/:nodoId/reparto/simular-acercamiento
 * Simula acercamiento GPS progresivo al domicilio del pedido en MODO_PRUEBA.
 */
router.post('/gestor/:nodoId/reparto/simular-acercamiento', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (!validarNodoGestorSimulacion(req, res)) return;
        const resultado = await nodosService.simularAcercamientoRadarRepartoGestor(req.params.nodoId, req.body || {});
        res.json(resultado);
    } catch (error) {
        responderErrorSimulacionNodo(res, 'POST /gestor/:nodoId/reparto/simular-acercamiento', error);
    }
});

/**
 * PUT /api/produccion/nodos/gestor/:nodoId/config-logistica
 * Actualiza desde el Panel del Gestor los días de entrega, horarios de corte,
 * ventanas de retiro y costo de envío barrial (100% para el gestor).
 */
router.put('/gestor/:nodoId/config-logistica', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para configurar logística de otro Nodo.' });
        }
        const nodo = await nodosService.actualizarConfiguracionGestorNodo(req.params.nodoId, req.body || {});
        res.json({ ok: true, nodo });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /gestor/:nodoId/config-logistica:', error);
        res.status(error.statusCode || 400).json({ ok: false, ...(error.code ? { code: error.code } : {}), error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/gestor/:nodoId/config-receso
 * Autogestión de períodos de receso / vacaciones por tienda.
 */
router.put('/gestor/:nodoId/config-receso', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para configurar el receso de otro Nodo.' });
        }
        const resultado = await nodosService.actualizarConfigRecesoNodo(req.params.nodoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /gestor/:nodoId/config-receso:', error);
        res.status(error.statusCode || 400).json({ ok: false, ...(error.code ? { code: error.code } : {}), error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/gestor/:nodoId/cobertura-barrial
 * Permite al Gestor configurar la zona geográfica (polígono o radio + 2° anillo opcional)
 * para ENVIO_BARRIAL cuando no está bloqueada por Administración.
 */
router.put('/gestor/:nodoId/cobertura-barrial', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para configurar cobertura de otra tienda.' });
        }
        const resultado = await nodosService.actualizarCoberturaBarrialGestor(req.params.nodoId, req.body || {});
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /gestor/:nodoId/cobertura-barrial:', error);
        res.status(error.statusCode || 400).json({
            ok: false,
            ...(error.code ? { code: error.code } : {}),
            error: error.message
        });
    }
});

/**
 * PUT /api/produccion/nodos/admin/:nodoId/cobertura-barrial
 * Actualización en caliente de cobertura geográfica barrial desde /centro-nodos (Admin LAMDA).
 */
router.put('/admin/:nodoId/cobertura-barrial', bloquearEnDominioPublicoTienda, bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.actualizarCoberturaBarrialAdmin(req.params.nodoId, req.body || {});
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /admin/:nodoId/cobertura-barrial:', error);
        res.status(error.statusCode || 400).json({
            ok: false,
            ...(error.code ? { code: error.code } : {}),
            error: error.message
        });
    }
});

/**
 * GET /api/produccion/nodos/admin/:nodoId/margenes-lamda
 * Lista el Costo Único de producción, Margen LAMDA efectivo (general o excepción puntual),
 * Precio Base propio de la tienda y preview simbiótico de vidriera.
 */
router.get('/admin/:nodoId/margenes-lamda', bloquearEnDominioPublicoTienda, bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.obtenerMargenesLamdaTienda(req.params.nodoId);
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /admin/:nodoId/margenes-lamda:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/admin/:nodoId/margen-lamda-general
 * Previsualiza o aplica el margen general LAMDA de una tienda y recalcula simbióticamente sus precios base y vidriera.
 */
router.put('/admin/:nodoId/margen-lamda-general', bloquearEnDominioPublicoTienda, bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.actualizarMargenLamdaGeneralTienda(req.params.nodoId, req.body || {});
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /admin/:nodoId/margen-lamda-general:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/admin/:nodoId/margenes-lamda/articulos
 * Guarda o resetea excepciones puntuales de margen LAMDA por artículo para una tienda específica.
 */
router.put('/admin/:nodoId/margenes-lamda/articulos', bloquearEnDominioPublicoTienda, bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const cambios = Array.isArray(req.body?.cambios)
            ? req.body.cambios
            : (Array.isArray(req.body) ? req.body : [req.body]);
        const resultado = await nodosService.actualizarMargenesLamdaArticulosTienda(req.params.nodoId, cambios);
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /admin/:nodoId/margenes-lamda/articulos:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/gestor/:nodoId/config-empaque
 * Permite al Gestor alternar su política de empaque en depósito en Marca Blanca
 * (Bolsa papel madera estándar con precio vivo vs Sin empaque, o Bolsas propias si tiene insumo vinculado).
 */
router.put('/gestor/:nodoId/config-empaque', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para configurar empaque de otra tienda.' });
        }
        const resultado = await nodosService.actualizarModalidadEmpaqueGestor(req.params.nodoId, req.body || {});
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /gestor/:nodoId/config-empaque:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/gestor/:nodoId/perfil-contacto
 * Autogestión segura de "Mi Perfil y Contacto" (WhatsApp comercial de tienda, Email oficial de marca e Instagram).
 * Aislado 100%: actualiza únicamente `config_perfil_publico`, sin alterar jamás el teléfono operativo/contable en LAMDA.
 */
router.put('/gestor/:nodoId/perfil-contacto', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para editar el perfil de otro Nodo.' });
        }
        const resultado = await nodosService.actualizarPerfilContactoGestorNodo(req.params.nodoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /gestor/:nodoId/perfil-contacto:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/gestor/:nodoId/apariencia-tienda
 * Actualiza preferencias visuales permitidas al Gestor (`AparienciaTienda v1`) y opcionalmente
 * el espejo de visibilidad en tienda del video de bienvenida.
 */
router.put('/gestor/:nodoId/apariencia-tienda', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para configurar la apariencia de otra tienda.' });
        }
        const resultado = await nodosService.actualizarAparienciaTiendaNodo(req.params.nodoId, req.body || {}, {
            esAdmin: false,
            actor: 'GESTOR_APARIENCIA'
        });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /gestor/:nodoId/apariencia-tienda:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/gestor/:nodoId/apariencia-tienda/revertir
 * Revierte la apariencia de la tienda al estado inmediatamente anterior en 1 clic.
 */
router.post('/gestor/:nodoId/apariencia-tienda/revertir', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado para revertir la apariencia de otra tienda.' });
        }
        const resultado = await nodosService.revertirAparienciaTiendaNodo(req.params.nodoId, {
            esAdmin: false,
            actor: 'GESTOR_REVERT'
        });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /gestor/:nodoId/apariencia-tienda/revertir:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/gestor/:nodoId/compartir-kit
 * Devuelve URL pública oficial Marca Blanca, QR PNG limpio y ofertas publicadas compartibles
 * para difusión directa del Gestor (WhatsApp abierto, redes, descarga QR).
 */
router.get('/gestor/:nodoId/compartir-kit', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({
                ok: false,
                code: 'GESTOR_WRONG_NODE',
                error: 'No autorizado para acceder al kit de difusión de otro Nodo.'
            });
        }
        const [kit, baseMovil] = await Promise.all([
            nodosService.obtenerKitCompartirNodo(req.params.nodoId),
            obtenerUrlPublicaQrNodos(req)
        ]);
        const urlTiendaPublica = `${baseMovil}/tienda/${encodeURIComponent(kit.nodo.slug)}`;
        const qrTiendaDataUrl = await QRCode.toDataURL(urlTiendaPublica, {
            margin: 2,
            width: 512,
            errorCorrectionLevel: 'M'
        });

        res.json({
            ok: true,
            base_url_movil: baseMovil,
            es_tunel_https: baseMovil.startsWith('https://'),
            url_tienda_publica: urlTiendaPublica,
            qr_tienda_data_url: qrTiendaDataUrl,
            nodo: kit.nodo,
            proxima_entrega: kit.proxima_entrega,
            ofertas_publicadas: (kit.ofertas_publicadas || []).map(o => ({
                ...o,
                url_directa: `${urlTiendaPublica}?oferta=${encodeURIComponent(o.oferta_id)}`
            }))
        });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /gestor/:nodoId/compartir-kit:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/gestor/:nodoId/ayuda
 * Devuelve el Centro de Ayuda digital interactivo hidratado con datos vivos del Nodo.
 * Exclusivo para Nodos con ayuda habilitada (ej. Paraíso).
 */
router.get('/gestor/:nodoId/ayuda', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({
                ok: false,
                code: 'GESTOR_WRONG_NODE',
                error: 'No autorizado para acceder a la ayuda de otro Nodo.'
            });
        }
        const data = await nodosAyudaService.obtenerAyudaHydratadaNodo(req.params.nodoId);
        res.json({ ok: true, ...data });
    } catch (error) {
        if (error.code !== 'AYUDA_NO_DISPONIBLE') {
            console.error('❌ [NodosRoutes] Error en GET /gestor/:nodoId/ayuda:', error);
        }
        res.status(error.statusCode || 400).json({
            ok: false,
            code: error.code || undefined,
            error: error.message
        });
    }
});

/**
 * GET /api/produccion/nodos/gestor/:nodoId/ayuda/manual.pdf
 * Descarga o visualiza online el Manual Oficial en PDF exclusivo del Nodo autenticado.
 */
router.get('/gestor/:nodoId/ayuda/manual.pdf', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({
                ok: false,
                code: 'GESTOR_WRONG_NODE',
                error: 'No autorizado para descargar el manual de otro Nodo.'
            });
        }
        const nodo = await nodosAyudaService.obtenerNodoBasicoPorId(req.params.nodoId);
        const pdfInfo = nodosAyudaService.resolverRutaPdfAyudaNodo(nodo.slug);
        if (!pdfInfo || !pdfInfo.exists) {
            return res.status(404).json({
                ok: false,
                code: 'AYUDA_PDF_NO_DISPONIBLE',
                error: 'El manual PDF no se encuentra disponible para esta tienda.'
            });
        }
        const descargar = String(req.query.dl || '') === '1';
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Cache-Control', 'private, no-cache');
        res.setHeader(
            'Content-Disposition',
            `${descargar ? 'attachment' : 'inline'}; filename="${pdfInfo.fileName}"`
        );
        return res.sendFile(pdfInfo.absPath);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /gestor/:nodoId/ayuda/manual.pdf:', error);
        return res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/gestor/:nodoId/ayuda/capturas/:archivo
 * Sirve de forma autenticada las capturas PNG del manual interactivo del Nodo.
 */
router.get('/gestor/:nodoId/ayuda/capturas/:archivo', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({
                ok: false,
                code: 'GESTOR_WRONG_NODE',
                error: 'No autorizado para acceder a capturas de otro Nodo.'
            });
        }
        const nodo = await nodosAyudaService.obtenerNodoBasicoPorId(req.params.nodoId);
        const cap = nodosAyudaService.resolverRutaCapturaAyudaNodo(nodo.slug, req.params.archivo);
        if (!cap) {
            return res.status(404).json({ ok: false, error: 'Captura no encontrada.' });
        }
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'private, max-age=3600');
        return res.sendFile(cap.absPath);
    } catch (error) {
        return res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/gestor/:nodoId/compradores
 * Lista los compradores registrados en `nodos_vecinos` pertenecientes exclusivamente al Nodo autenticado.
 */
router.get('/gestor/:nodoId/compradores', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({
                ok: false,
                code: 'GESTOR_WRONG_NODE',
                error: 'No autorizado para consultar compradores de otro Nodo.'
            });
        }
        const data = await nodosService.obtenerCompradoresRegistradosNodo(req.params.nodoId);
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /gestor/:nodoId/compradores:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/gestor/:nodoId/actividad-diaria?dias=7|14
 * Resumen diario determinista de visitas reales e interés comercial para el Panel del Gestor.
 */
router.get('/gestor/:nodoId/actividad-diaria', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({
                ok: false,
                code: 'GESTOR_WRONG_NODE',
                error: 'No autorizado para consultar la actividad de otro Nodo.'
            });
        }
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const diasRaw = Number(req.query?.dias);
        const dias = diasRaw >= 10 ? 14 : 7;
        const data = await nodosAnaliticaService.obtenerActividadDiariaGestorNodo(req.params.nodoId, { dias });
        res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /gestor/:nodoId/actividad-diaria:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/gestor/:nodoId/pedidos/asistido
 * Permite al titular del Nodo registrar un pedido asistido para un cliente que no pudo completar el checkout.
 */
router.post('/gestor/:nodoId/pedidos/asistido', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({
                ok: false,
                code: 'GESTOR_WRONG_NODE',
                error: 'No autorizado para cargar pedidos en otro Nodo.'
            });
        }
        const baseMovil = await obtenerUrlPublicaQrNodos(req);
        const resultado = await nodosService.crearPedidoAsistidoGestor(
            req.params.nodoId,
            req.body || {},
            {
                actor: req.body?.actor || req.gestorAuthCtx?.nombre_completo || req.nodoAuth?.gestor_nombre || 'Titular del Nodo',
                baseUrl: baseMovil
            }
        );
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /gestor/:nodoId/pedidos/asistido:', error.message);
        res.status(error.statusCode || 400).json({
            ok: false,
            ...(error.code ? { code: error.code } : {}),
            error: error.message
        });
    }
});

/**
 * PUT /api/produccion/nodos/gestor/:nodoId/vecinos/:vecinoId/ubicacion
 * Permite al titular del Nodo fijar o corregir manualmente el pin de entrega de cualquier cliente.
 */
router.put('/gestor/:nodoId/vecinos/:vecinoId/ubicacion', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({
                ok: false,
                code: 'GESTOR_WRONG_NODE',
                error: 'No autorizado para editar ubicaciones de clientes de otro Nodo.'
            });
        }
        const data = await nodosService.actualizarUbicacionEntregaClienteFinalNodo(
            req.params.vecinoId,
            req.body || {},
            { nodoIdEsperado: Number(req.params.nodoId), origenGps: 'GESTOR_MAPA' }
        );
        return res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /gestor/:nodoId/vecinos/:vecinoId/ubicacion:', error.message);
        return res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/gestor/:nodoId/vecinos/link-magico
 * Genera un Link Mágico de acceso directo (1 solo uso) para que el titular del Nodo lo envíe desde su propio WhatsApp.
 */
router.post('/gestor/:nodoId/vecinos/link-magico', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({
                ok: false,
                code: 'GESTOR_WRONG_NODE',
                error: 'No autorizado para generar accesos de otro Nodo.'
            });
        }
        const baseMovil = await obtenerUrlPublicaQrNodos(req);
        const resultado = await nodosAuthOtpService.generarLinkMagicoAccesoGestor(
            req.params.nodoId,
            {
                ...(req.body || {}),
                actor: req.body?.actor || req.gestorAuthCtx?.nombre_completo || req.nodoAuth?.gestor_nombre || 'Titular del Nodo'
            },
            baseMovil
        );
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /gestor/:nodoId/vecinos/link-magico:', error.message);
        res.status(error.statusCode || 400).json({
            ok: false,
            code: error.code || 'ERROR_LINK_MAGICO',
            error: error.message
        });
    }
});

/**
 * Webhooks públicos oficiales de Meta WhatsApp Cloud API (WABA Click-to-Verify)
 */
router.get('/webhooks/whatsapp-auth', async (req, res) => {
    try {
        const challenge = nodosAuthOtpService.verificarWebhookMetaGet(req.query || {});
        return res.status(200).type('text/plain').send(challenge);
    } catch (error) {
        return res.status(error.statusCode || 403).type('text/plain').send(error.message || 'Forbidden');
    }
});

router.post('/webhooks/whatsapp-auth', async (req, res) => {
    try {
        const reqMeta = {
            content_type: req.headers['content-type'] ? String(req.headers['content-type']).slice(0, 120) : null,
            content_encoding: req.headers['content-encoding'] ? String(req.headers['content-encoding']).slice(0, 60) : null,
            transfer_encoding: req.headers['transfer-encoding'] ? String(req.headers['transfer-encoding']).slice(0, 60) : null,
            content_length_hdr: req.headers['content-length'] ? String(req.headers['content-length']).slice(0, 20) : null,
            raw_body_encoding: req.rawBodyEncoding || null,
            user_agent: req.headers['user-agent'] ? String(req.headers['user-agent']).slice(0, 160) : null,
            has_cf_ray: Boolean(req.headers['cf-ray']),
            via: req.headers['via'] ? String(req.headers['via']).slice(0, 120) : null,
            sha1_header: req.headers['x-hub-signature'] ? String(req.headers['x-hub-signature']) : '',
            header_names: Object.keys(req.headers || {}).sort()
        };
        const out = await nodosAuthOtpService.procesarWebhookMetaWhatsappAuth(
            req.rawBody,
            req.headers['x-hub-signature-256'] || '',
            req.body || {},
            reqMeta
        );
        return res.status(200).json(out);
    } catch (error) {
        console.warn(
            '⚠️ [NodosWabaWebhook] Rechazado:',
            error.message,
            error.diagnostico_hmac ? JSON.stringify(error.diagnostico_hmac) : ''
        );
        return res.status(error.statusCode || 401).json({
            ok: false,
            code: error.code || 'WEBHOOK_WABA_ERROR',
            error: error.message
        });
    }
});

router.get('/webhooks/whatsapp-auth/diagnostico', bloquearEnDominioPublicoTienda, bloquearEnHostPublicoTienda, (req, res) => {
    const { obtenerConfigMetaWhatsappEnmascarada } = require('../../shared/metaWhatsappConfig');
    const caps = nodosAuthOtpService.obtenerCapacidadesAuthTienda();
    return res.json({
        ok: true,
        waba_config: obtenerConfigMetaWhatsappEnmascarada(),
        capacidades_auth: caps,
        estados_webhook_recientes: nodosAuthOtpService.obtenerEstadosRecientesWebhookWaba(),
        rechazos_webhook_recientes: nodosAuthOtpService.obtenerRechazosRecientesWebhookWaba()
    });
});

/**
 * Canal 1 WABA Click-to-Verify + Canal 2 Email OTP + Canal 3 Link Mágico + Canal Legacy (:3004)
 */
async function registrarTelemetriaAuthMulticanal(req, data, providerLabel, tipoEvento = 'auth_otp_verificado') {
    const vid = String(req.body?.visitor_id || req.query?.visitor_id || req.headers['x-visitor-id'] || '').trim();
    const ipReq = extraerIpClienteNodos(req);
    const uaReq = req.headers['user-agent'] || '';
    const sid = (req.body?.session_id || req.query?.session_id) ? String(req.body?.session_id || req.query?.session_id).trim() : undefined;
    if (vid && data?.vecino?.id) {
        try {
            await nodosAnaliticaService.vincularVisitanteConVecino({
                visitorId: vid,
                nodoSlug: req.params.slug,
                vecinoId: data.vecino.id,
                vecinoNombre: data.vecino.nombre_completo,
                vecinoTelefono: data.vecino.telefono_display || data.vecino.telefono_whatsapp,
                telefonoNormalizado: data.vecino.telefono_normalizado || null,
                identificadoVia: providerLabel,
                ipOrigen: ipReq,
                userAgent: uaReq
            });
            await nodosAnaliticaService.registrarEventoTelemetriaTienda(
                req.params.slug,
                {
                    tipo_evento: tipoEvento,
                    visitor_id: vid,
                    session_id: sid,
                    portal_token: data.portal_token || undefined,
                    vecino_nombre: data.vecino.nombre_completo,
                    vecino_telefono: data.vecino.telefono_display || data.vecino.telefono_whatsapp,
                    telefono_normalizado: data.vecino.telefono_normalizado || undefined,
                    detalle: `${data.es_nuevo ? 'Cuenta creada' : 'Ingreso validado'} (${providerLabel})`
                },
                { ip: ipReq, userAgent: uaReq }
            );
        } catch (errTel) {
            console.warn('⚠️ [NodosTelemetria] Error vinculando auth multicanal:', errTel.message);
        }
    } else if (vid && data?.requiere_nombre && data?.telefono_normalizado) {
        try {
            await nodosAnaliticaService.vincularVisitanteConVecino({
                visitorId: vid,
                nodoSlug: req.params.slug,
                vecinoId: null,
                vecinoNombre: null,
                vecinoTelefono: data.telefono_display || data.telefono_normalizado,
                telefonoNormalizado: data.telefono_normalizado,
                identificadoVia: providerLabel,
                ipOrigen: ipReq,
                userAgent: uaReq
            });
        } catch (_) {}
    }
}

function loguearRechazoAuthRuta(req, rutaLabel, error) {
    const status = Number(error?.statusCode || 400);
    const code = String(error?.code || 'AUTH_ERROR').trim();
    const slug = String(req?.params?.slug || '-').trim();
    console.error(`❌ [NodosAuth] ${status} ${rutaLabel} slug=${slug} code=${code}: ${error?.message || 'Error auth'}`);
}

router.post('/tienda/:slug/auth/waba/iniciar', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const data = await nodosAuthOtpService.iniciarClickToVerifyWabaTienda(req.params.slug, req.body || {}, {
            ip_origen: extraerIpClienteNodos(req),
            visitor_id: req.body?.visitor_id || req.headers['x-visitor-id'] || ''
        });
        res.json(data);
    } catch (error) {
        loguearRechazoAuthRuta(req, 'POST /auth/waba/iniciar', error);
        res.status(error.statusCode || 400).json({
            ok: false,
            code: error.code || 'WABA_INIT_ERROR',
            error: error.message
        });
    }
});

router.get('/tienda/:slug/auth/waba/estado/:challengeId', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const data = await nodosAuthOtpService.consultarEstadoClickToVerifyWaba(req.params.slug, req.params.challengeId, {
            visitor_id: req.query?.visitor_id || req.headers['x-visitor-id'] || ''
        });
        if (data?.estado === 'VERIFICADO') {
            await registrarTelemetriaAuthMulticanal(req, data, 'WABA_CLICK_TO_VERIFY');
        }
        res.json(data);
    } catch (error) {
        loguearRechazoAuthRuta(req, 'GET /auth/waba/estado', error);
        res.status(error.statusCode || 400).json({
            ok: false,
            code: error.code || 'WABA_STATUS_ERROR',
            error: error.message
        });
    }
});

router.post('/tienda/:slug/auth/waba/verificar-respaldo', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const data = await nodosAuthOtpService.verificarCodigoRespaldoWaba(req.params.slug, req.body || {});
        await registrarTelemetriaAuthMulticanal(req, data, 'WABA_CLICK_TO_VERIFY');
        res.json(data);
    } catch (error) {
        loguearRechazoAuthRuta(req, 'POST /auth/waba/verificar-respaldo', error);
        res.status(error.statusCode || 400).json({
            ok: false,
            code: error.code || 'WABA_RESPALDO_ERROR',
            error: error.message
        });
    }
});

router.post('/tienda/:slug/auth/waba/solicitar-codigo', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const data = await nodosAuthOtpService.solicitarCodigoOtpWabaOutbound(req.params.slug, req.body || {}, {
            ip_origen: extraerIpClienteNodos(req),
            visitor_id: req.body?.visitor_id || req.headers['x-visitor-id'] || ''
        });
        res.json(data);
    } catch (error) {
        loguearRechazoAuthRuta(req, 'POST /auth/waba/solicitar-codigo', error);
        const bodyErr = {
            ok: false,
            code: error.code || 'WABA_OUTBOUND_SOLICITUD_ERROR',
            error: error.message
        };
        if (error.retry_after_sec) bodyErr.retry_after_sec = error.retry_after_sec;
        if (error.fallback_canal) bodyErr.fallback_canal = error.fallback_canal;
        res.status(error.statusCode || 400).json(bodyErr);
    }
});

router.post('/tienda/:slug/auth/waba/verificar-codigo', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const data = await nodosAuthOtpService.verificarCodigoOtpWabaOutbound(req.params.slug, req.body || {});
        await registrarTelemetriaAuthMulticanal(req, data, 'WABA_OUTBOUND_OTP');
        res.json(data);
    } catch (error) {
        loguearRechazoAuthRuta(req, 'POST /auth/waba/verificar-codigo', error);
        const bodyErr = {
            ok: false,
            code: error.code || 'WABA_OUTBOUND_VERIFICAR_ERROR',
            error: error.message
        };
        if (error.intentos_restantes !== undefined) bodyErr.intentos_restantes = error.intentos_restantes;
        res.status(error.statusCode || 400).json(bodyErr);
    }
});

router.post('/tienda/:slug/auth/email/solicitar-codigo', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const data = await nodosAuthOtpService.solicitarCodigoOtpEmailTienda(req.params.slug, req.body || {}, {
            ip_origen: extraerIpClienteNodos(req),
            visitor_id: req.body?.visitor_id || req.headers['x-visitor-id'] || ''
        });
        res.json(data);
    } catch (error) {
        loguearRechazoAuthRuta(req, 'POST /auth/email/solicitar-codigo', error);
        const bodyErr = { ok: false, code: error.code || 'EMAIL_OTP_SOLICITUD_ERROR', error: error.message };
        if (error.retry_after_sec) bodyErr.retry_after_sec = error.retry_after_sec;
        res.status(error.statusCode || 400).json(bodyErr);
    }
});

router.post('/tienda/:slug/auth/email/verificar-codigo', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const data = await nodosAuthOtpService.verificarCodigoOtpEmailTienda(req.params.slug, req.body || {});
        await registrarTelemetriaAuthMulticanal(req, data, 'EMAIL_OTP');
        res.json(data);
    } catch (error) {
        loguearRechazoAuthRuta(req, 'POST /auth/email/verificar-codigo', error);
        res.status(error.statusCode || 400).json({
            ok: false,
            code: error.code || 'EMAIL_OTP_VERIFICAR_ERROR',
            error: error.message
        });
    }
});

router.post('/tienda/:slug/auth/magic-link/consumir', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const token = req.body?.token || req.body?.acceso || '';
        const data = await nodosAuthOtpService.consumirLinkMagicoTienda(req.params.slug, token);
        await registrarTelemetriaAuthMulticanal(req, data, 'MAGIC_LINK_GESTOR', 'auth_magic_link_consumido');
        res.json(data);
    } catch (error) {
        loguearRechazoAuthRuta(req, 'POST /auth/magic-link/consumir', error);
        res.status(error.statusCode || 400).json({
            ok: false,
            code: error.code || 'MAGIC_LINK_ERROR',
            error: error.message
        });
    }
});

router.post('/tienda/:slug/auth/solicitar-codigo', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const data = await nodosAuthOtpService.solicitarCodigoOtpTienda(req.params.slug, req.body || {}, {
            ip_origen: extraerIpClienteNodos(req),
            visitor_id: req.body?.visitor_id || req.headers['x-visitor-id'] || ''
        });
        res.json(data);
    } catch (error) {
        loguearRechazoAuthRuta(req, 'POST /auth/solicitar-codigo', error);
        const bodyErr = { ok: false, error: error.message };
        if (error.code) bodyErr.code = error.code;
        if (error.retry_after_sec) bodyErr.retry_after_sec = error.retry_after_sec;
        res.status(error.statusCode || 400).json(bodyErr);
    }
});

router.post('/tienda/:slug/auth/verificar-codigo', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const data = await nodosAuthOtpService.verificarCodigoOtpTienda(req.params.slug, req.body || {});
        const vid = String(req.body?.visitor_id || req.headers['x-visitor-id'] || '').trim();
        const ipReq = extraerIpClienteNodos(req);
        const uaReq = req.headers['user-agent'] || '';
        const sid = req.body?.session_id ? String(req.body.session_id).trim() : undefined;
        if (vid && data?.vecino?.id) {
            try {
                await nodosAnaliticaService.vincularVisitanteConVecino({
                    visitorId: vid,
                    nodoSlug: req.params.slug,
                    vecinoId: data.vecino.id,
                    vecinoNombre: data.vecino.nombre_completo,
                    vecinoTelefono: data.vecino.telefono_display || data.vecino.telefono_whatsapp,
                    telefonoNormalizado: data.vecino.telefono_normalizado || null,
                    identificadoVia: 'WHATSAPP_OTP',
                    ipOrigen: ipReq,
                    userAgent: uaReq
                });
                await nodosAnaliticaService.registrarEventoTelemetriaTienda(
                    req.params.slug,
                    {
                        tipo_evento: 'auth_otp_verificado',
                        visitor_id: vid,
                        session_id: sid,
                        portal_token: data.portal_token || undefined,
                        vecino_nombre: data.vecino.nombre_completo,
                        vecino_telefono: data.vecino.telefono_display || data.vecino.telefono_whatsapp,
                        telefono_normalizado: data.vecino.telefono_normalizado || undefined,
                        detalle: data.es_nuevo ? 'Cuenta creada y validada por WhatsApp OTP' : 'Ingreso validado por WhatsApp OTP'
                    },
                    { ip: ipReq, userAgent: uaReq }
                );
            } catch (errTel) {
                console.warn('⚠️ [NodosTelemetria] Error vinculando OTP verificado:', errTel.message);
            }
        } else if (vid && data?.requiere_nombre && data?.telefono_normalizado) {
            try {
                await nodosAnaliticaService.vincularVisitanteConVecino({
                    visitorId: vid,
                    nodoSlug: req.params.slug,
                    vecinoId: null,
                    vecinoNombre: null,
                    vecinoTelefono: data.telefono_display || data.telefono_normalizado,
                    telefonoNormalizado: data.telefono_normalizado,
                    identificadoVia: 'WHATSAPP_OTP',
                    ipOrigen: ipReq,
                    userAgent: uaReq
                });
                await nodosAnaliticaService.registrarEventoTelemetriaTienda(
                    req.params.slug,
                    {
                        tipo_evento: 'auth_otp_verificado',
                        visitor_id: vid,
                        session_id: sid,
                        vecino_telefono: data.telefono_display || data.telefono_normalizado,
                        telefono_normalizado: data.telefono_normalizado,
                        detalle: 'WhatsApp validado por OTP (pendiente nombre)'
                    },
                    { ip: ipReq, userAgent: uaReq }
                );
            } catch (errTel) {
                console.warn('⚠️ [NodosTelemetria] Error vinculando OTP parcial:', errTel.message);
            }
        }
        res.json(data);
    } catch (error) {
        loguearRechazoAuthRuta(req, 'POST /auth/verificar-codigo', error);
        const bodyErr = { ok: false, error: error.message };
        if (error.code) bodyErr.code = error.code;
        if (error.intentos_restantes !== undefined) bodyErr.intentos_restantes = error.intentos_restantes;
        res.status(error.statusCode || 400).json(bodyErr);
    }
});

router.post('/tienda/:slug/auth/solicitar-cambio-telefono', limitarConsultasPublicasSeguimiento, async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const data = await nodosAuthOtpService.solicitarCambioTelefonoTienda(req.params.slug, req.body || {}, {
            ip_origen: extraerIpClienteNodos(req),
            visitor_id: req.body?.visitor_id || req.headers['x-visitor-id'] || ''
        });
        res.json(data);
    } catch (error) {
        loguearRechazoAuthRuta(req, 'POST /auth/solicitar-cambio-telefono', error);
        const bodyErr = { ok: false, error: error.message };
        if (error.code) bodyErr.code = error.code;
        res.status(error.statusCode || 400).json(bodyErr);
    }
});

/**
 * POST /api/produccion/nodos/tienda/:slug/pedido
 * Registra el pedido de un vecino desde la Tienda Marca Blanca
 */
router.post('/tienda/:slug/pedido', limitarPedidosPublicos, async (req, res) => {
    try {
        const portalTokenHdr = libretaDomiciliosService.extraerPortalTokenRequest(req);
        const payloadPed = {
            ...(req.body || {}),
            ...(portalTokenHdr ? { portal_token: portalTokenHdr } : {})
        };
        const resultado = await nodosService.crearPedidoVecinoTienda(req.params.slug, payloadPed);
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /tienda/:slug/pedido:', error);
        res.status(error.statusCode || 400).json({
            ok: false,
            ...(error.code ? { code: error.code } : {}),
            ...(error.detalle ? { detalle: error.detalle } : {}),
            error: error.message
        });
    }
});

/**
 * GET /api/produccion/nodos/tienda/:slug/pedidos/:codigoOToken/estado-pago
 * Consulta pública autenticada por tracking_token, portal_token o teléfono del comprador
 */
router.get('/tienda/:slug/pedidos/:codigoOToken/estado-pago', async (req, res) => {
    try {
        const data = await nodosService.obtenerEstadoPagoPublicoPedidoTienda(
            req.params.slug,
            req.params.codigoOToken,
            {
                tracking_token: req.query?.tracking_token || req.query?.t || '',
                portal_token: req.query?.portal_token || '',
                telefono: req.query?.telefono || ''
            }
        );
        res.json(data);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/tienda/:slug/pedidos/:codigoOToken/aviso-pago
 * Registra un aviso declarativo de transferencia (1 toque o tramo parcial + titular emisor opcional + comprobante opcional <= 5 MB)
 */
router.post('/tienda/:slug/pedidos/:codigoOToken/aviso-pago', limitarPedidosPublicos, middlewareSubidaComprobanteOpcional, async (req, res) => {
    try {
        const payload = {
            ...(req.body || {}),
            tracking_token: req.body?.tracking_token || req.query?.tracking_token || req.query?.t || '',
            portal_token: req.body?.portal_token || req.query?.portal_token || '',
            telefono: req.body?.telefono || req.query?.telefono || ''
        };
        const data = await nodosService.registrarAvisoPagoCompradorTienda(
            req.params.slug,
            req.params.codigoOToken,
            payload,
            req.file || null
        );
        res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /tienda/:slug/pedidos/:codigoOToken/aviso-pago:', error.message);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/comprobante-pago/:avisoId
 * Descarga/visualización protegida del comprobante adjuntado por el comprador
 */
router.get('/comprobante-pago/:avisoId', async (req, res) => {
    try {
        const esPublico = esSolicitudPublicaNodos(req);
        const gestorToken = extraerTokenGestorRequest(req);
        const info = await nodosService.obtenerArchivoComprobanteAvisoPagoNodos(req.params.avisoId, {
            requerirAutorizacion: esPublico,
            comprobanteToken: req.query?.ct || '',
            trackingToken: req.query?.tracking_token || '',
            gestorToken
        });
        res.setHeader('Content-Type', info.mime || 'application/octet-stream');
        res.setHeader('Content-Disposition', `inline; filename="${info.filename}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=3600');
        return res.sendFile(info.absPath);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/pedidos/:pedidoId/etiqueta
 * Devuelve la etiqueta térmica Zebra en doble columna (PNG + ZPL) de un pedido vecinal
 */
router.get('/pedidos/:pedidoId/etiqueta', async (req, res) => {
    try {
        const esPublico = esSolicitudPublicaNodos(req);
        const gestorToken = extraerTokenGestorRequest(req);
        const trackingToken = String(req.query?.tracking_token || '').trim();
        const etiqueta = await nodosService.obtenerEtiquetaDePedidoAutorizada(req.params.pedidoId, {
            requerirAutorizacion: esPublico || Boolean(gestorToken) || Boolean(trackingToken),
            gestorToken,
            trackingToken,
            copias: req.query?.copias
        });
        res.json({ ok: true, ...etiqueta });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /pedidos/:pedidoId/etiqueta:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

// ============================================================================
// ENDPOINTS ETAPA 3: MESA DE ARMADO, 4° DEPÓSITO (ESTACION_NODOS) Y QR MAESTRO
// ============================================================================

/**
 * GET /api/produccion/nodos/deposito/tablero
 * Devuelve los Canastos de ESTACION_NODOS, el resumen consolidado a fraccionar y las bolsas por vecino
 */
router.get('/deposito/tablero', async (req, res) => {
    try {
        const data = await nodosService.obtenerTableroMesaArmadoDeposito({
            nodo_id: req.query.nodo_id || 0
        });
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /deposito/tablero:', error);
        res.status(500).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/deposito/abrir-pack
 * Abre 1..N packs/bultos cerrados desde la Mesa de Armado de /deposito-nodos,
 * dejando las unidades sueltas disponibles y trazables en stock_real_consolidado.
 */
router.post('/deposito/abrir-pack', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.abrirPackDesdeMesaDepositoNodos(req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        const statusCode = Number(error.statusCode) || 400;
        console.error('❌ [NodosRoutes] Error en POST /deposito/abrir-pack:', error);
        res.status(statusCode).json({ ok: false, error: error.message, code: error.code || null });
    }
});

/**
 * POST /api/produccion/nodos/deposito/pedidos/:pedidoId/armar-bolsa
 * Marca el pedido de un vecino como preparado, lo aloja en el Canasto de ESTACION_NODOS
 * y devuelve su par gemelo de etiquetas térmicas Zebra.
 */
router.post('/deposito/pedidos/:pedidoId/armar-bolsa', async (req, res) => {
    try {
        const resultado = await nodosService.armarBolsaPedidoVecino(req.params.pedidoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /deposito/pedidos/:pedidoId/armar-bolsa:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/deposito/canastos/:canastoId/armar-todo
 * Marca todas las bolsas pendientes del Canasto como listas en ESTACION_NODOS
 */
router.post('/deposito/canastos/:canastoId/armar-todo', async (req, res) => {
    try {
        const resultado = await nodosService.armarTodasBolsasDeCanasto(req.params.canastoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /deposito/canastos/:canastoId/armar-todo:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/deposito/canastos/:canastoId/etiqueta-qr
 * Genera la Etiqueta Maestra del Canasto con su QR Maestro y manifiesto de bolsas
 */
router.get('/deposito/canastos/:canastoId/etiqueta-qr', async (req, res) => {
    try {
        const etiqueta = await nodosService.generarEtiquetaQrMaestroCanasto(req.params.canastoId);
        res.json({ ok: true, ...etiqueta });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /deposito/canastos/:canastoId/etiqueta-qr:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/deposito/imprimir-zpl
 * Despacha código ZPL generado en Nodos por el puente backend zebraPrintBridgeService
 * (apto para local, Cloud + loopback :3099 y Laboratorio).
 */
router.post('/deposito/imprimir-zpl', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.imprimirZplNodosEnZebra({
            zpl: req.body?.zpl,
            tipoEtiqueta: req.body?.tipo_etiqueta || 'ETIQUETA_NODO_ZPL',
            descripcion: req.body?.descripcion || '',
            esSimulacion: Boolean(req.body?.es_simulacion)
        });
        res.json({ ok: true, despacho: resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /deposito/imprimir-zpl:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/deposito/canastos/:canastoId/imprimir-todo-zebra
 * Imprime en 1 clic toda la secuencia ZPL de un Canasto (Manifiesto/QR Maestro paginado + todas las bolsas).
 */
router.post('/deposito/canastos/:canastoId/imprimir-todo-zebra', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.imprimirTodoElCanastoEnZebra(req.params.canastoId);
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /deposito/canastos/:canastoId/imprimir-todo-zebra:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/deposito/canastos/:canastoId/entregar-gestor
 * Confirma el retiro del Canasto por el Gestor (escaneo QR Maestro), pasa los pedidos
 * a "En reparto / En poder del Gestor" e impacta el Débito por Costo Base LAMDA en Cta. Cte.
 */
router.post('/deposito/canastos/:canastoId/entregar-gestor', async (req, res) => {
    try {
        const resultado = await nodosService.confirmarRetiroCanastoPorGestor(req.params.canastoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /deposito/canastos/:canastoId/entregar-gestor:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/deposito/canastos/:canastoId/reabrir-prueba
 * Permite en Modo Laboratorio reabrir un Canasto entregado para volver a probar el flujo
 */
router.post('/deposito/canastos/:canastoId/reabrir-prueba', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req) || !esModoLaboratorioWaSegura()) {
            return res.status(403).json({
                ok: false,
                error: 'Operación /reabrir-prueba bloqueada fuera del Laboratorio aislado.'
            });
        }
        const tablero = await nodosService.reabrirCanastoParaPruebaLaboratorio(req.params.canastoId);
        res.json({ ok: true, tablero });
    } catch (error) {
        const statusCode = Number(error.statusCode) || 400;
        console.error('❌ [NodosRoutes] Error en POST /deposito/canastos/:canastoId/reabrir-prueba:', error);
        res.status(statusCode).json({ ok: false, error: error.message });
    }
});

// ============================================================================
// ENDPOINTS BLOQUE B: FULFILLMENT PAQUETERÍA 24/7, ZPL MARCA BLANCA Y CSV POSTAL
// ============================================================================

/**
 * GET /api/produccion/nodos/deposito/fulfillment/preimposicion.csv
 * Descarga el CSV masivo de Preimposición (Correo Argentino Paq.ar / Andreani)
 */
router.get('/deposito/fulfillment/preimposicion.csv', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const csvData = await nodosService.exportarCsvPreimposicionFulfillment({
            nodo_id: req.query.nodo_id || 0,
            operador_postal: req.query.operador_postal || 'CORREO_ARGENTINO',
            solo_pendientes: req.query.solo_pendientes !== '0',
            pedido_ids: req.query.pedido_ids || ''
        });
        if (String(req.query.format || '').toLowerCase() === 'json') {
            return res.json({ ok: true, ...csvData });
        }
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${csvData.filename}"`);
        return res.send(csvData.csv_content);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /deposito/fulfillment/preimposicion.csv:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/deposito/fulfillment/:pedidoId/etiqueta-zpl
 * Genera la etiqueta térmica Zebra ZD220 100% Marca Blanca (Cara Cliente) + Talón Interno LAMDA
 */
router.get('/deposito/fulfillment/:pedidoId/etiqueta-zpl', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const etiqueta = await nodosService.generarEtiquetaFulfillmentMarcaBlanca(req.params.pedidoId, {
            copias: req.query?.copias
        });
        if (String(req.query.download || '') === '1') {
            const fname = `Etiqueta_Fulfillment_${String(etiqueta.pedido_codigo || req.params.pedidoId).replace(/[^A-Za-z0-9_-]/g, '')}.zpl`;
            res.setHeader('Content-Type', 'application/x-zpl; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
            return res.send(etiqueta.zpl);
        }
        res.json({ ok: true, ...etiqueta });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /deposito/fulfillment/:pedidoId/etiqueta-zpl:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/deposito/fulfillment/:pedidoId/empaquetar
 * Marca una orden online (con pago conciliado) como controlada y empaquetada en Depósito Central LAMDA
 */
router.post('/deposito/fulfillment/:pedidoId/empaquetar', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.marcarEmpaqueFulfillmentPedido(req.params.pedidoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /deposito/fulfillment/:pedidoId/empaquetar:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/deposito/fulfillment/:pedidoId/despachar
 * Confirma atómicamente el despacho postal (Guía + Costo Flete LAMDA + Hito 4 + Descuento Stock + Débito Cta. Cte.)
 */
router.post('/deposito/fulfillment/:pedidoId/despachar', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.confirmarDespachoPostalPedido(req.params.pedidoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /deposito/fulfillment/:pedidoId/despachar:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/deposito/fulfillment/:pedidoId/entregar-final
 * Registra la entrega final en destino de un envío postal (Hito 6 ENTREGADO)
 */
router.post('/deposito/fulfillment/:pedidoId/entregar-final', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.marcarEntregaFinalPostalPedido(req.params.pedidoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /deposito/fulfillment/:pedidoId/entregar-final:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/deposito/paqueteria/cajas
 * Lista el catálogo parametrizable de perfiles de cajas estándar
 */
router.get('/deposito/paqueteria/cajas', bloquearEnHostPublicoTienda, async (_req, res) => {
    try {
        const cajas = await nodosService.listarCajasPaqueteria();
        res.json({ ok: true, cajas });
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/deposito/paqueteria/cajas/:codigo
 * Crea o actualiza un perfil de caja estándar (dimensiones + tara + peso máx)
 */
router.put('/deposito/paqueteria/cajas/:codigo', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const caja = await nodosService.guardarCajaPaqueteria(req.params.codigo, req.body || {});
        res.json({ ok: true, caja });
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/deposito/fulfillment/:pedidoId/embalaje
 * Permite ajustar perfil de caja, dimensiones y peso real antes de imponer el envío
 */
router.put('/deposito/fulfillment/:pedidoId/embalaje', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.actualizarEmbalajePedidoFulfillment(req.params.pedidoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/deposito/fulfillment/:pedidoId/imponer-api
 * Impone el envío en 1 clic contra la API de paquetería (Zipnova/Carrier) solo tras pago conciliado
 */
router.post('/deposito/fulfillment/:pedidoId/imponer-api', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.imponerEnvioApiFulfillment(req.params.pedidoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /deposito/fulfillment/:pedidoId/imponer-api:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/deposito/fulfillment/:pedidoId/rotulo-carrier
 * Descarga o devuelve el rótulo oficial del carrier (ZPL 203 dpi prioritario o fallback PDF 10x15)
 */
router.get('/deposito/fulfillment/:pedidoId/rotulo-carrier', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const rot = await nodosService.obtenerRotuloCarrierFulfillment(req.params.pedidoId, {
            formato: req.query.formato || 'zpl',
            refrescar: req.query.refrescar === '1'
        });
        if (String(req.query.download || '') === '1') {
            if (rot.formato === 'PDF' && rot.pdf_base64) {
                res.setHeader('Content-Type', 'application/pdf');
                res.setHeader('Content-Disposition', `inline; filename="Rotulo_${rot.codigo_pedido || req.params.pedidoId}.pdf"`);
                return res.send(Buffer.from(rot.pdf_base64, 'base64'));
            }
            if (rot.zpl) {
                res.setHeader('Content-Type', 'application/x-zpl; charset=utf-8');
                res.setHeader('Content-Disposition', `attachment; filename="Rotulo_${rot.codigo_pedido || req.params.pedidoId}.zpl"`);
                return res.send(rot.zpl);
            }
        }
        res.json(rot);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /deposito/fulfillment/:pedidoId/rotulo-carrier:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/webhooks/paqueteria/:proveedor
 * Receptor público de Webhooks Push (status / shipment), protegido por token secreto en .env
 */
router.post('/webhooks/paqueteria/:proveedor', async (req, res) => {
    const t0 = Date.now();
    try {
        const auth = paqueteriaService.validarTokenWebhook(req.params.proveedor, req);
        if (!auth.ok) {
            return res.status(401).json({ ok: false, error: auth.motivo || 'No autorizado.' });
        }
        const resultado = await nodosService.procesarWebhookPaqueteria(req.params.proveedor, req.body || {});
        const elapsedMs = Date.now() - t0;
        return res.status(200).json({ ...resultado, elapsed_ms: elapsedMs });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /webhooks/paqueteria/:proveedor:', error);
        return res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

// ============================================================================
// ENDPOINTS ETAPA 4: CONCILIACIÓN DE COBROS Y LIQUIDACIÓN DE CUENTA CORRIENTE
// ============================================================================

/**
 * GET /api/produccion/nodos/liquidacion/tablero
 * Devuelve los lotes, el cuadro de liquidación y compensación automática,
 * los titulares bancarios aprendidos y el libro mayor de Cuenta Corriente del Nodo.
 */
router.get('/liquidacion/tablero', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        const nodoIdSeguro = req.nodoAuth ? Number(req.nodoAuth.id) : (req.query.nodo_id || 0);
        const data = await nodosService.obtenerTableroLiquidacionCobros({
            nodo_id: nodoIdSeguro
        });
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /liquidacion/tablero:', error);
        res.status(error.statusCode || 500).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/liquidacion/conciliador-galicia
 * Devuelve propuestas automáticas de cruce de Banco Galicia (LAMDA.SER.MARTIN), créditos libres y avisos pendientes
 */
router.get('/liquidacion/conciliador-galicia', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const data = await nodosService.obtenerTableroConciliadorGaliciaNodos({
            nodo_id: req.query?.nodo_id || 0,
            usar_ia: String(req.query?.usar_ia || '').toLowerCase() === 'true'
        });
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /liquidacion/conciliador-galicia:', error);
        res.status(error.statusCode || 500).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/liquidacion/conciliador-galicia/ingesta-extracto
 * Sube un archivo .xls / .xlsx de Banco Galicia, lo ingesta con deduplicación SHA-256 en fin_movimientos_bancarios
 * y devuelve inmediatamente las sugerencias híbridas de conciliación sobre pedidos pendientes.
 */
router.post(
    '/liquidacion/conciliador-galicia/ingesta-extracto',
    bloquearEnHostPublicoTienda,
    (req, res, next) => {
        uploadExtractoGaliciaMemoria.single('archivo')(req, res, (err) => {
            if (err) {
                return res.status(400).json({
                    ok: false,
                    error: err.code === 'LIMIT_FILE_SIZE'
                        ? 'El extracto bancario supera el límite de 10 MB.'
                        : ('Error recibiendo archivo Excel: ' + err.message)
                });
            }
            next();
        });
    },
    async (req, res) => {
        try {
            if (!req.file || !req.file.buffer) {
                return res.status(400).json({ ok: false, error: 'Seleccioná un archivo .xls o .xlsx de Banco Galicia.' });
            }
            const resultado = await nodosService.ingestarExtractoGaliciaParaNodos(req.file.buffer, {
                nodo_id: req.body?.nodo_id || req.query?.nodo_id || 0,
                usar_ia: String(req.body?.usar_ia ?? 'true').toLowerCase() !== 'false'
            });
            const tablero = await nodosService.obtenerTableroLiquidacionCobros({
                nodo_id: req.body?.nodo_id || req.query?.nodo_id || 0
            });
            res.json({ ok: true, ...resultado, tablero });
        } catch (error) {
            console.error('❌ [NodosRoutes] Error en POST /liquidacion/conciliador-galicia/ingesta-extracto:', error);
            res.status(error.statusCode || 400).json({ ok: false, error: error.message });
        }
    }
);

/**
 * POST /api/produccion/nodos/liquidacion/conciliador-galicia/conciliar
 * Confirma 1 o múltiples imputaciones N:M entre créditos de fin_movimientos_bancarios y pedidos pendientes
 */
router.post('/liquidacion/conciliador-galicia/conciliar', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.conciliarCreditosBancariosNodos(req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /liquidacion/conciliador-galicia/conciliar:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/liquidacion/pedidos/:pedidoId/reclamar-pago-no-recibido
 * Marca en 1 clic "Pago no recibido / Solicitar comprobante" (o levanta el reclamo con { levantar_reclamo: true })
 */
router.post('/liquidacion/pedidos/:pedidoId/reclamar-pago-no-recibido', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.marcarPagoNoRecibidoPedidoNodo(req.params.pedidoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /liquidacion/pedidos/:pedidoId/reclamar-pago-no-recibido:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/liquidacion/pedidos/:pedidoId/conciliar-pago
 * Concilia una transferencia vecinal en Banco LAMDA (acreditando a favor del Nodo y
 * aprendiendo el titular) o registra el cobro en efectivo en mano del Gestor.
 */
router.post('/liquidacion/pedidos/:pedidoId/conciliar-pago', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth) {
            await nodosService.asegurarPedidoPerteneceANodo(req.params.pedidoId, req.nodoAuth.id);
            const medio = String(req.body?.medio_pago || '').trim().toUpperCase();
            if (medio !== 'EFECTIVO') {
                return res.status(403).json({
                    ok: false,
                    error: 'Desde el Panel del Gestor solo se puede registrar cobro en efectivo en mano.'
                });
            }
        }
        const tablero = await nodosService.conciliarPagoPedidoVecino(req.params.pedidoId, req.body || {});
        res.json({
            ok: true,
            tablero,
            envio_whatsapp_recibo: tablero?.ultimo_envio_whatsapp_recibo || null
        });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /liquidacion/pedidos/:pedidoId/conciliar-pago:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/gestor/:nodoId/pedidos/:pedidoId/validar-pago-manual
 * Valida manualmente un pago Stand-by desde Panel Gestor cuando `permitir_validacion_pago_manual === true`.
 */
router.post('/gestor/:nodoId/pedidos/:pedidoId/validar-pago-manual', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        await nodosService.asegurarPedidoPerteneceANodo(req.params.pedidoId, req.params.nodoId);
        const actor = req.gestorAuthCtx?.nombre_completo || req.gestorAuthCtx?.usuario || req.body?.actor || undefined;
        const resultado = await nodosService.validarPagoManualPedidoVecinoNodo(
            req.params.pedidoId,
            req.body || {},
            {
                nodoIdEsperado: Number(req.params.nodoId),
                origen: 'PANEL_GESTOR',
                actor
            }
        );
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /gestor/:nodoId/pedidos/:pedidoId/validar-pago-manual:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/pedidos/:pedidoId/validacion-manual-info
 * Devuelve datos de confirmación del pedido + estado de la llave `permitir_validacion_pago_manual` para PC Depósito.
 */
router.get('/pedidos/:pedidoId/validacion-manual-info', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const info = await nodosService.obtenerInfoValidacionManualPedidoNodo(req.params.pedidoId);
        res.json({ ok: true, ...info });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /pedidos/:pedidoId/validacion-manual-info:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/pedidos/:pedidoId/validar-pago-manual
 * Valida manualmente un pago Stand-by desde PC Depósito / Presupuestos cuando `permitir_validacion_pago_manual === true`.
 */
router.post('/pedidos/:pedidoId/validar-pago-manual', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.validarPagoManualPedidoVecinoNodo(
            req.params.pedidoId,
            req.body || {},
            { origen: 'PC_DEPOSITO' }
        );
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /pedidos/:pedidoId/validar-pago-manual:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/liquidacion/canastos/:canastoId/conciliar-todo
 * Concilia todos los cobros pendientes del lote (transferencias + efectivo)
 */
router.post('/liquidacion/canastos/:canastoId/conciliar-todo', async (req, res) => {
    try {
        const tablero = await nodosService.conciliarTodosLosPagosPendientesCanasto(req.params.canastoId);
        res.json({ ok: true, tablero });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /liquidacion/canastos/:canastoId/conciliar-todo:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/liquidacion/canastos/:canastoId/cerrar-liquidacion
 * Ejecuta la compensación automática y deja saldada la Cuenta Corriente del lote
 */
router.post('/liquidacion/canastos/:canastoId/cerrar-liquidacion', async (req, res) => {
    try {
        const tablero = await nodosService.cerrarLiquidacionCanasto(req.params.canastoId, req.body || {});
        res.json({ ok: true, tablero });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /liquidacion/canastos/:canastoId/cerrar-liquidacion:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/liquidacion/nodos/:nodoId/liquidar-flexible
 * Motor unificado flexible: liquida 1 venta, varias ventas o múltiples canastos hacia la Cuenta Comercial
 * del titular (`CUENTA_CORRIENTE_TITULAR`) o como Pago Directo externo (`PAGO_DIRECTO_GESTOR`).
 */
router.post('/liquidacion/nodos/:nodoId/liquidar-flexible', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.generarLiquidacionFlexibleNodo(req.params.nodoId, req.body || {});
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /liquidacion/nodos/:nodoId/liquidar-flexible:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/liquidacion/actas/:liquidacionId
 * Detalle auditable de un Acta de Liquidación (consumido por Centro de Nodos, Liquidaciones y Cuenta Corriente Búnker).
 */
router.get('/liquidacion/actas/:liquidacionId', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const acta = await nodosService.obtenerDetalleActaLiquidacionNodo(req.params.liquidacionId);
        res.json({ ok: true, acta });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /liquidacion/actas/:liquidacionId:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/liquidacion/actas/:liquidacionId/pdf
 * PDF ejecutivo A4 del Acta de Liquidación para descargar o compartir con el titular.
 */
router.get('/liquidacion/actas/:liquidacionId/pdf', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const acta = await nodosService.obtenerDetalleActaLiquidacionNodo(req.params.liquidacionId);
        const { generarPdfActaLiquidacionNodo } = require('../services/actaLiquidacionNodoPdfService');
        const pdfBuffer = await generarPdfActaLiquidacionNodo(acta);
        const inline = String(req.query?.inline || '') === '1';
        const safeCode = String(acta.codigo_liquidacion || `LIQ-${acta.id}`).replace(/[^a-zA-Z0-9_-]/g, '-');
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="Acta_${safeCode}.pdf"`);
        res.send(pdfBuffer);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /liquidacion/actas/:liquidacionId/pdf:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/liquidacion/nodos/:nodoId/corte-fulfillment
 * Genera un Corte de Liquidación Continua sobre todas las órdenes despachadas con pago conciliado pendientes de corte
 */
router.post('/liquidacion/nodos/:nodoId/corte-fulfillment', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.generarCorteLiquidacionFulfillment(req.params.nodoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /liquidacion/nodos/:nodoId/corte-fulfillment:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/liquidacion/nodos/:nodoId/registrar-pago-rendicion
 * Registra un pago o rendición real contra la cuenta corriente operativa del Nodo (llevándola hacia $0,00).
 */
router.post('/liquidacion/nodos/:nodoId/registrar-pago-rendicion', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.registrarPagoRendicionNodo(req.params.nodoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /liquidacion/nodos/:nodoId/registrar-pago-rendicion:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/liquidacion/compensaciones/resumen-cliente/:codigoBunker
 * Devuelve nodos con cuenta separada vinculados al cliente titular (`CB-XXXX`), saldo disponible
 * a favor en sus subcuentas `CB-NODO-*`, deuda mayorista + simulación Salvavidas e historial de compensaciones.
 */
router.get('/liquidacion/compensaciones/resumen-cliente/:codigoBunker', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resumen = await nodosService.obtenerResumenCompensacionClienteMadre(req.params.codigoBunker);
        res.json(resumen);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /liquidacion/compensaciones/resumen-cliente/:codigoBunker:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/liquidacion/nodos/:nodoId/compensar-cuenta-madre
 * Ejecuta una compensación contable manual atómica y simétrica desde `CB-NODO-*` hacia `CB-XXXX`
 * con soporte de Salvavidas, idempotency_key y confirmación explícita ante anticipo/excedente.
 */
router.post('/liquidacion/nodos/:nodoId/compensar-cuenta-madre', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.compensarSaldoNodoConCuentaMadre(req.params.nodoId, req.body || {});
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /liquidacion/nodos/:nodoId/compensar-cuenta-madre:', error);
        res.status(error.statusCode || 400).json({
            ok: false,
            error: error.message,
            ...(error?.details && typeof error.details === 'object' ? error.details : {})
        });
    }
});

/**
 * POST /api/produccion/nodos/liquidacion/compensaciones/:codigoCompensacion/revertir
 * Genera el contra-asiento espejo inmutable (`REVERSION_COMPENSACION_NODO`) en ambas cuentas.
 */
router.post('/liquidacion/compensaciones/:codigoCompensacion/revertir', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.revertirCompensacionNodoConCuentaMadre(req.params.codigoCompensacion, req.body || {});
        res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /liquidacion/compensaciones/:codigoCompensacion/revertir:', error);
        res.status(error.statusCode || 400).json({
            ok: false,
            error: error.message,
            ...(error?.details && typeof error.details === 'object' ? error.details : {})
        });
    }
});

/**
 * POST /api/produccion/nodos/liquidacion/canastos/:canastoId/reabrir-prueba
 * Permite en Modo Laboratorio reabrir los cobros y la liquidación del lote para repetir la prueba
 */
router.post('/liquidacion/canastos/:canastoId/reabrir-prueba', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req) || !esModoLaboratorioWaSegura()) {
            return res.status(403).json({
                ok: false,
                error: 'Operación /reabrir-prueba bloqueada fuera del Laboratorio aislado.'
            });
        }
        const tablero = await nodosService.reabrirLiquidacionCanastoPrueba(req.params.canastoId);
        res.json({ ok: true, tablero });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /liquidacion/canastos/:canastoId/reabrir-prueba:', error);
        res.status(error.status === 403 ? 403 : 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/liquidacion/pedidos/:pedidoId/anular
 * Anula un pedido de vecino antes de su entrega/despacho revirtiendo subcuenta y Cta. Cte. si correspondiera
 */
router.post('/liquidacion/pedidos/:pedidoId/anular', async (req, res) => {
    try {
        const resultado = await nodosService.anularPedidoVecinoNodo(req.params.pedidoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /liquidacion/pedidos/:pedidoId/anular:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/liquidacion/pedidos/:pedidoId/nota-credito
 * Aplica una Nota de Crédito / ajuste parcial sobre un pedido de vecino antes del cierre del lote
 */
router.post('/liquidacion/pedidos/:pedidoId/nota-credito', async (req, res) => {
    try {
        const resultado = await nodosService.aplicarNotaCreditoPedidoVecino(req.params.pedidoId, req.body || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /liquidacion/pedidos/:pedidoId/nota-credito:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/bunker-arbol/:nodoId
 * Devuelve el árbol desplegable de un Nodo Barrial (cuadratura en vivo + subcuentas de vecinos)
 */
router.get('/bunker-arbol/:nodoId', async (req, res) => {
    try {
        const data = await nodosService.obtenerArbolNodoClientesBunker(req.params.nodoId, {
            search: req.query.search || ''
        });
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /bunker-arbol/:nodoId:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/vecinos/:vecinoId/subcuenta
 * Devuelve el detalle completo de la subcuenta de un vecino comprador (pedidos + libro mayor + KPIs)
 */
router.get('/vecinos/:vecinoId/subcuenta', async (req, res) => {
    try {
        const data = await nodosService.obtenerSubcuentaVecinoDetalle(req.params.vecinoId);
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /vecinos/:vecinoId/subcuenta:', error);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * Resuelve la URL pública HTTPS accesible desde cualquier celular (túnel Cloudflare activo o dominio Cloud),
 * garantizando que los códigos QR jamás apunten a `localhost`.
 */
async function obtenerUrlPublicaQrNodos(req) {
    const publicBaseEnv = String(process.env.NODOS_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
    if (publicBaseEnv) {
        return publicBaseEnv;
    }
    const hostHeader = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').split(',')[0].trim();
    const hostClean = hostHeader.replace(/:\d+$/, '').toLowerCase();
    const proto = String(req?.headers?.['x-forwarded-proto'] || req?.protocol || 'http').split(',')[0].trim();
    const isPublicCloud = hostClean && !/^(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.)/i.test(hostClean);
    if (isPublicCloud) {
        if (hostClean.endsWith('.lamdaser.com') && NODOS_PUBLIC_HOST_CONFIG) {
            return `https://${NODOS_PUBLIC_HOST_CONFIG}`;
        }
        return `${proto}://${hostHeader}`;
    }
    if (tunelCloudflareUrlActual && !(await verificarTunelVivo(tunelCloudflareUrlActual))) {
        tunelCloudflareUrlActual = null;
    }
    const tunelHttps = await asegurarTunelCloudflareNodos();
    if (tunelHttps) {
        return tunelHttps;
    }
    const lanIp = detectarIpLanWifiLocal();
    return `http://${lanIp}:3002`;
}

function obtenerBaseUrlEscritorioNodos(req) {
    const hostHeader = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').split(',')[0].trim();
    const proto = String(req?.headers?.['x-forwarded-proto'] || req?.protocol || 'http').split(',')[0].trim();
    const isPublicCloud = hostHeader && !/^(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.)/i.test(hostHeader);
    if (isPublicCloud) {
        return `${proto}://${hostHeader}`;
    }
    const localHostOnly = hostHeader ? hostHeader.split(':')[0] : 'localhost';
    return `http://${localHostOnly || 'localhost'}:3002`;
}

async function construirPayloadQrNodo(nodo, baseMovil, req = null) {
    const slugEnc = encodeURIComponent(nodo.slug);
    const tokenQ = nodo.gestor_token ? `?t=${encodeURIComponent(nodo.gestor_token)}` : '';
    const basePc = obtenerBaseUrlEscritorioNodos(req);
    const urlMovilGestor = `${baseMovil}/gestor/${slugEnc}${tokenQ}`;
    const urlMovilTienda = `${baseMovil}/tienda/${slugEnc}`;
    const urlMovilTiendaQrAfiche = `${baseMovil}/tienda/${slugEnc}?utm_source=qr&utm_medium=afiche`;
    const urlMovilTiendaAdmin = `${baseMovil}/tienda/${slugEnc}?modo_admin=1`;
    const urlMovilTiendaClienteLimpio = `${baseMovil}/tienda/${slugEnc}?modo_admin=0`;
    const urlPcGestor = `${basePc}/gestor/${slugEnc}${tokenQ}`;
    const urlPcTienda = `${basePc}/tienda/${slugEnc}`;
    const urlPcTiendaAdmin = `${basePc}/tienda/${slugEnc}?modo_admin=1`;

    const [qrGestorDataUrl, qrTiendaDataUrl, qrAficheDataUrl, qrTiendaAdminDataUrl] = await Promise.all([
        QRCode.toDataURL(urlMovilGestor, { margin: 2, width: 360, errorCorrectionLevel: 'M' }),
        QRCode.toDataURL(urlMovilTienda, { margin: 2, width: 360, errorCorrectionLevel: 'M' }),
        QRCode.toDataURL(urlMovilTiendaQrAfiche, { margin: 2, width: 360, errorCorrectionLevel: 'M' }),
        QRCode.toDataURL(urlMovilTiendaAdmin, { margin: 2, width: 320, errorCorrectionLevel: 'M' })
    ]);

    return {
        ok: true,
        tipo: 'NODO_GESTOR',
        base_url_movil: baseMovil,
        es_dominio_publico_fijo: Boolean(String(process.env.NODOS_PUBLIC_BASE_URL || '').trim()),
        es_tunel_https: baseMovil.startsWith('https://'),
        nodo,
        url_movil_gestor: urlMovilGestor,
        url_pc_gestor: urlPcGestor,
        qr_gestor_data_url: qrGestorDataUrl,
        url_movil_tienda: urlMovilTienda,
        url_pc_tienda: urlPcTienda,
        qr_tienda_data_url: qrTiendaDataUrl,
        url_movil_tienda_qr_afiche: urlMovilTiendaQrAfiche,
        qr_afiche_data_url: qrAficheDataUrl,
        url_movil_tienda_admin: urlMovilTiendaAdmin,
        url_pc_tienda_admin: urlPcTiendaAdmin,
        qr_tienda_admin_data_url: qrTiendaAdminDataUrl,
        url_movil_tienda_cliente_limpio: urlMovilTiendaClienteLimpio
    };
}

/**
 * GET /api/produccion/nodos/tienda/:slug/mi-cuenta
 * PUT /api/produccion/nodos/tienda/:slug/mi-cuenta/domicilios
 * Endpoints modernos por header `x-portal-token` (sin exponer portal_token en URL).
 */
router.get('/tienda/:slug/mi-cuenta', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const portalToken = libretaDomiciliosService.extraerPortalTokenRequest(req);
        const data = await nodosService.obtenerPortalCuentaVecinoMarcaBlanca(req.params.slug, portalToken);
        const vid = String(req.query.vid || '').trim();
        if (vid && data?.vecino) {
            nodosAnaliticaService.vincularVisitanteConVecino({
                visitorId: vid,
                nodoId: data.nodo?.id || null,
                vecinoId: data.vecino.id,
                vecinoNombre: data.vecino.nombre_completo,
                vecinoTelefono: data.vecino.telefono_whatsapp,
                identificadoVia: 'MI_CUENTA',
                ipOrigen: extraerIpClienteNodos(req),
                userAgent: req.headers['user-agent'] || ''
            }).catch(() => {});
        }
        res.json({ ok: true, ...data });
    } catch (error) {
        loguearRechazoAuthRuta(req, 'POST /auth/solicitar-cambio-telefono', error);
        const bodyErr = { ok: false, error: error.message };
        if (error.code) bodyErr.code = error.code;
        res.status(error.statusCode || 400).json(bodyErr);
    }
});

router.put('/tienda/:slug/mi-cuenta/domicilios', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const portalToken = libretaDomiciliosService.extraerPortalTokenRequest(req);
        const resultado = await nodosService.actualizarDomiciliosGuardadosVecino(
            req.params.slug,
            portalToken,
            req.body || {}
        );
        res.json(resultado);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, ...(error.code ? { code: error.code } : {}), error: error.message });
    }
});

router.post('/tienda/:slug/mi-cuenta/reintegro', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const portalToken = libretaDomiciliosService.extraerPortalTokenRequest(req);
        const resultado = await nodosService.solicitarReintegroMiCuentaTienda(
            req.params.slug,
            portalToken,
            req.body || {}
        );
        res.json(resultado);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, ...(error.code ? { code: error.code } : {}), error: error.message });
    }
});

router.post('/tienda/:slug/mi-cuenta/reintegro/:id/cancelar', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const portalToken = libretaDomiciliosService.extraerPortalTokenRequest(req);
        const resultado = await nodosService.cancelarReintegroMiCuentaTienda(
            req.params.slug,
            portalToken,
            req.params.id
        );
        res.json(resultado);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, ...(error.code ? { code: error.code } : {}), error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/tienda/:slug/mi-cuenta/:portalToken
 * Portal personal 100% Marca Blanca del Vecino ("Mi Cuenta / Mis Pedidos"):
 * saldo al día / pendiente, pedido en curso con seguimiento en vivo, recibos digitales e historial.
 */
router.get('/tienda/:slug/mi-cuenta/:portalToken', async (req, res) => {
    try {
        const data = await nodosService.obtenerPortalCuentaVecinoMarcaBlanca(
            req.params.slug,
            req.params.portalToken
        );
        const vid = String(req.query.vid || '').trim();
        if (vid && data?.vecino) {
            const ipReq = String(req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0] : '') || req.ip || '').trim();
            nodosAnaliticaService.vincularVisitanteConVecino({
                visitorId: vid,
                nodoId: data.nodo?.id || null,
                vecinoId: data.vecino.id,
                vecinoNombre: data.vecino.nombre_completo,
                vecinoTelefono: data.vecino.telefono_whatsapp,
                identificadoVia: 'MI_CUENTA',
                ipOrigen: ipReq,
                userAgent: req.headers['user-agent'] || ''
            }).catch(() => {});
        }
        res.json({ ok: true, ...data });
    } catch (error) {
        loguearRechazoAuthRuta(req, 'POST /auth/solicitar-cambio-telefono', error);
        const bodyErr = { ok: false, error: error.message };
        if (error.code) bodyErr.code = error.code;
        res.status(error.statusCode || 400).json(bodyErr);
    }
});

/**
 * PUT /api/produccion/nodos/tienda/:slug/mi-cuenta/:portalToken/domicilios
 * Actualiza la libreta multi-domicilio del vecino desde el Checkout / Mi Cuenta.
 */
router.put('/tienda/:slug/mi-cuenta/:portalToken/domicilios', async (req, res) => {
    try {
        const resultado = await nodosService.actualizarDomiciliosGuardadosVecino(
            req.params.slug,
            req.params.portalToken,
            req.body || {}
        );
        res.json(resultado);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * Libreta Multi-Domicilio Marca Blanca (Fase A):
 * Autenticación estricta por `portal_token` (header `x-portal-token`, query `portal_token` o body `portal_token`).
 * Jamás expone direcciones ingresando únicamente un teléfono.
 */
router.get('/tienda/:slug/mi-libreta', limitarConsultasPublicasSeguimiento, async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const portalToken = libretaDomiciliosService.extraerPortalTokenRequest(req);
        const ambito = req.query.ambito ? String(req.query.ambito).trim().toUpperCase() : null;
        const data = await libretaDomiciliosService.listarLibretaVecinoPorPortalToken(req.params.slug, portalToken, { ambito });
        res.json(data);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/tienda/:slug/mi-libreta', limitarConsultasPublicasSeguimiento, async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const portalToken = libretaDomiciliosService.extraerPortalTokenRequest(req);
        const data = await libretaDomiciliosService.guardarDomicilioLibretaPorPortalToken(req.params.slug, portalToken, req.body || {});
        res.json(data);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.put('/tienda/:slug/mi-libreta/:domicilioId', limitarConsultasPublicasSeguimiento, async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const portalToken = libretaDomiciliosService.extraerPortalTokenRequest(req);
        const data = await libretaDomiciliosService.guardarDomicilioLibretaPorPortalToken(
            req.params.slug,
            portalToken,
            req.body || {},
            req.params.domicilioId
        );
        res.json(data);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/tienda/:slug/mi-libreta/:domicilioId/predeterminado', limitarConsultasPublicasSeguimiento, async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const portalToken = libretaDomiciliosService.extraerPortalTokenRequest(req);
        const data = await libretaDomiciliosService.marcarPredeterminadoPorPortalToken(
            req.params.slug,
            portalToken,
            req.params.domicilioId
        );
        res.json(data);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.delete('/tienda/:slug/mi-libreta/:domicilioId', limitarConsultasPublicasSeguimiento, async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const portalToken = libretaDomiciliosService.extraerPortalTokenRequest(req);
        const data = await libretaDomiciliosService.eliminarDomicilioPorPortalToken(
            req.params.slug,
            portalToken,
            req.params.domicilioId
        );
        res.json(data);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/maestro/:idOrSlug/credenciales-gestor
 * Define o actualiza usuario/contraseña de acceso del gestor desde Centro de Nodos (solo Admin LAMDA).
 */
router.put('/maestro/:idOrSlug/credenciales-gestor', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.configurarCredencialesGestorNodo(req.params.idOrSlug, req.body || {});
        res.json(resultado);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/accesos-qr/nodo/:idOrSlug
 * Genera los códigos QR grandes y enlaces directos del Gestor del Nodo (/gestor/:slug)
 * y de la Tienda Pública del Nodo (/tienda/:slug) sobre el túnel móvil activo.
 */
router.get('/accesos-qr/nodo/:idOrSlug', async (req, res) => {
    try {
        const [nodo, baseMovil] = await Promise.all([
            nodosService.obtenerDatosQrAccesoNodo(req.params.idOrSlug),
            obtenerUrlPublicaQrNodos(req)
        ]);
        const payload = await construirPayloadQrNodo(nodo, baseMovil, req);
        res.json(payload);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /accesos-qr/nodo/:idOrSlug:', error.message);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/accesos-qr/nodo/:idOrSlug/rotar-token
 * Rota inmediatamente el gestor_token criptográfico e invalida los QRs anteriores del Gestor.
 */
router.post('/accesos-qr/nodo/:idOrSlug/rotar-token', async (req, res) => {
    try {
        const [nodo, baseMovil] = await Promise.all([
            nodosService.rotarGestorTokenNodo(req.params.idOrSlug),
            obtenerUrlPublicaQrNodos(req)
        ]);
        const payload = await construirPayloadQrNodo(nodo, baseMovil, req);
        res.json(payload);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /accesos-qr/nodo/:idOrSlug/rotar-token:', error.message);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/accesos-qr/vecino/:vecinoId
 * Genera el código QR personal "Ver como Cliente" de un vecino comprador (/tienda/:slug/mi-cuenta/:portalToken)
 * sobre el túnel móvil activo, sin exponer datos de otros vecinos ni de LAMDA.
 */
router.get('/accesos-qr/vecino/:vecinoId', async (req, res) => {
    try {
        const [datosVec, baseMovil] = await Promise.all([
            nodosService.obtenerDatosQrAccesoVecino(req.params.vecinoId),
            obtenerUrlPublicaQrNodos(req)
        ]);
        const slugEnc = encodeURIComponent(datosVec.nodo.slug);
        const tokEnc = encodeURIComponent(datosVec.portal_token);
        const basePc = obtenerBaseUrlEscritorioNodos(req);
        const urlMovilVecino = `${baseMovil}/tienda/${slugEnc}/mi-cuenta/${tokEnc}`;
        const urlPcVecino = `${basePc}/tienda/${slugEnc}/mi-cuenta/${tokEnc}`;
        const qrVecinoDataUrl = await QRCode.toDataURL(urlMovilVecino, {
            margin: 2,
            width: 360,
            errorCorrectionLevel: 'M'
        });

        res.json({
            ok: true,
            tipo: 'VECINO_CLIENTE',
            base_url_movil: baseMovil,
            es_tunel_https: baseMovil.startsWith('https://'),
            vecino: {
                id: datosVec.vecino_id,
                codigo_vecino: datosVec.codigo_vecino,
                nombre_completo: datosVec.nombre_completo,
                telefono_whatsapp: datosVec.telefono_whatsapp,
                saldo_actual: datosVec.saldo_actual
            },
            nodo: datosVec.nodo,
            url_movil_vecino: urlMovilVecino,
            url_pc_vecino: urlPcVecino,
            qr_vecino_data_url: qrVecinoDataUrl
        });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /accesos-qr/vecino/:vecinoId:', error.message);
        res.status(400).json({ ok: false, error: error.message });
    }
});

// ============================================================================
// ENDPOINTS INTEGRACIÓN CON EL CIRCUITO OPERATIVO HABITUAL DE LAMDA
// (Pizarra Principal :3000 -> Producción/Carro Personal -> Imprimir -> Armar/Chequeo -> Reparto :3005)
// ============================================================================

/**
 * GET /api/produccion/nodos/circuito-lamda/estado
 * Devuelve el estado sincronizado de todos los Canastos de Nodos dentro del circuito operativo LAMDA
 */
router.get('/circuito-lamda/estado', async (req, res) => {
    try {
        const data = await nodosService.obtenerEstadoCircuitoOperativoLamda();
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /circuito-lamda/estado:', error);
        res.status(500).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/circuito-lamda/canastos/:canastoId/etapa
 * Permite avanzar o situar un Canasto en una etapa específica del circuito habitual de LAMDA
 */
router.post('/circuito-lamda/canastos/:canastoId/etapa', async (req, res) => {
    try {
        const etapa = req.body?.etapa || 'IMPRIMIR_CON_FALTANTES';
        const data = await nodosService.cambiarEtapaCircuitoLamdaCanasto(req.params.canastoId, etapa, req.body || {});
        res.json({ ok: true, ...data });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /circuito-lamda/canastos/:canastoId/etapa:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/reset-pruebas
 * Pone a cero todos los datos de muestra de Nodos (tablas nodos_* + clientes + cuentas corrientes + presupuestos canastos)
 */
router.post('/reset-pruebas', async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req) || !esModoLaboratorioWaSegura()) {
            return res.status(403).json({
                ok: false,
                error: 'Operación /reset-pruebas bloqueada fuera del Laboratorio aislado.'
            });
        }
        const conservarArticulosBase = req.body?.conservar_articulos_base !== false;
        const resultado = await nodosService.ponerACeroDatosNodosBarriales({ conservarArticulosBase });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /reset-pruebas:', error);
        res.status(500).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/whatsapp-prueba
 * Despacha el mensaje directamente por el servicio interno de WhatsApp de LAMDA (:3004/facturacion/whatsapp/enviar-mensaje)
 * sin abrir ventanas externas wa.me en el navegador, y normaliza las URLs de /gestor y /tienda a la IP LAN Wi-Fi
 * para que puedan tocarse y abrirse directamente desde el celular.
 */
router.post('/whatsapp-prueba', async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req) || !esModoLaboratorioWaSegura()) {
            return res.status(403).json({
                ok: false,
                error: 'Endpoint de WhatsApp de laboratorio deshabilitado en Producción.'
            });
        }
        const telefonoPrueba = '5492216615746';
        const telefonoOriginal = String(req.body?.telefono_original || '').trim();
        const destinatarioNombre = String(req.body?.destinatario_nombre || 'Cliente / Vecino').trim();
        const soloPreview = Boolean(req.body?.solo_preview);
        const baseUrlMovil = await obtenerBaseUrlAccesibleCelular(req);

        let mensajeNormalizado = String(req.body?.mensaje || '').trim();
        mensajeNormalizado = mensajeNormalizado
            .replace(/https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+)(:\d+)?(\/gw\/3002)?(?=\/(gestor|tienda|deposito-nodos|liquidacion-nodos))/gi, baseUrlMovil)
            .replace(/https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+)(:\d+)?/gi, baseUrlMovil);

        const urlRegex = /https?:\/\/[^\s)]+\/(gestor|tienda)\/[^\s)]+/gi;
        const rawUrls = [...new Set(mensajeNormalizado.match(urlRegex) || [])];
        const linksDetectados = [];
        for (const u of rawUrls) {
            let qrDataUrl = null;
            try {
                qrDataUrl = await QRCode.toDataURL(u, { margin: 1, width: 180 });
            } catch (_) {}
            linksDetectados.push({
                tipo: /\/gestor\//i.test(u) ? 'GESTOR' : 'TIENDA',
                label: /\/gestor\//i.test(u) ? '🎛️ Panel del Gestor' : '🛒 Tienda del Vecino',
                url: u,
                qr_data_url: qrDataUrl
            });
        }

        if (soloPreview) {
            return res.json({
                ok: true,
                preview_only: true,
                enviado_directo: false,
                modo_laboratorio: true,
                simulated: false,
                telefono_destino_forzado: telefonoPrueba,
                telefono_destino_display: '221 661 5746',
                telefono_original: telefonoOriginal,
                destinatario_nombre: destinatarioNombre,
                base_url_movil: baseUrlMovil,
                mensaje_enviado: mensajeNormalizado,
                links_detectados: linksDetectados,
                resultados_wa: []
            });
        }

        console.log(`🧪 [MODO LABORATORIO - NODOS WA INTERNO] Despachando vía servicio interno (:3004) para "${destinatarioNombre}" (${telefonoOriginal || 'S/T'}) -> ${telefonoPrueba} (221 661 5746) | Base Móvil: ${baseUrlMovil}`);

        let estadoWa = null;
        for (let intento = 0; intento < 15; intento++) {
            try {
                const stRes = await fetch('http://127.0.0.1:3004/facturacion/whatsapp/status');
                if (stRes.ok) {
                    const stJson = await stRes.json();
                    estadoWa = stJson?.data || null;
                    if (estadoWa?.status === 'CONECTADO' || estadoWa?.status === 'ESPERANDO_QR') {
                        break;
                    }
                }
            } catch (_) {}
            await new Promise(r => setTimeout(r, 1500));
        }

        const wpRes = await fetch('http://127.0.0.1:3004/facturacion/whatsapp/enviar-mensaje', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                destinatarios: telefonoOriginal || telefonoPrueba,
                mensajeTexto: mensajeNormalizado
            })
        });

        const wpJson = await wpRes.json();
        if (!wpRes.ok || !wpJson.success) {
            throw new Error(wpJson.error || wpJson.message || 'No se pudo despachar el mensaje por el servicio interno de WhatsApp (:3004).');
        }

        const resultados = Array.isArray(wpJson?.data?.resultados) ? wpJson.data.resultados : [];
        const primerResultado = resultados[0] || {};
        if (primerResultado.status && primerResultado.status !== 'enviado') {
            throw new Error(primerResultado.error || `No se pudo enviar el mensaje (${primerResultado.status}).`);
        }

        res.json({
            ok: true,
            preview_only: false,
            enviado_directo: true,
            modo_laboratorio: true,
            simulated: Boolean(primerResultado.simulated),
            step_text_wa: estadoWa?.stepText || '',
            telefono_destino_forzado: telefonoPrueba,
            telefono_destino_display: '221 661 5746',
            telefono_original: telefonoOriginal,
            destinatario_nombre: destinatarioNombre,
            base_url_movil: baseUrlMovil,
            mensaje_enviado: mensajeNormalizado,
            links_detectados: linksDetectados,
            resultados_wa: resultados
        });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /whatsapp-prueba:', error.message);
        res.status(500).json({ ok: false, error: error.message });
    }
});

// ============================================================================
// TELEMETRÍA PÚBLICA DE TIENDA Y CENTRO INTERNO DE NODOS Y ANALÍTICA
// ============================================================================

const _rateLimitTelemetriaTiendaMap = new Map();
const RATE_LIMIT_TEL_VENTANA_MS = 60 * 1000;
const RATE_LIMIT_TEL_MAX_POR_MINUTO = 120;

function extraerIpRealTelemetria(req) {
    return String(
        req.headers['cf-connecting-ip'] ||
        (req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0] : '') ||
        req.ip ||
        req.socket?.remoteAddress ||
        'anon'
    ).trim();
}

function limitarTelemetriaPublicaTienda(req, res, next) {
    const ahora = Date.now();
    if (_rateLimitTelemetriaTiendaMap.size > 1500) {
        for (const [k, v] of _rateLimitTelemetriaTiendaMap.entries()) {
            if (ahora - v.inicio > RATE_LIMIT_TEL_VENTANA_MS) {
                _rateLimitTelemetriaTiendaMap.delete(k);
            }
        }
    }
    const ip = extraerIpRealTelemetria(req);
    let reg = _rateLimitTelemetriaTiendaMap.get(ip);
    if (!reg || (ahora - reg.inicio) >= RATE_LIMIT_TEL_VENTANA_MS) {
        reg = { inicio: ahora, conteo: 0 };
        _rateLimitTelemetriaTiendaMap.set(ip, reg);
    }
    reg.conteo += 1;
    if (reg.conteo > RATE_LIMIT_TEL_MAX_POR_MINUTO) {
        return res.status(429).json({ ok: false, error: 'Límite de eventos por minuto alcanzado.' });
    }
    const rawSize = Number(req.headers['content-length'] || 0);
    if (rawSize > 16384) {
        return res.status(413).json({ ok: false, error: 'Payload de telemetría excede el tamaño máximo permitido.' });
    }
    return next();
}

function bloquearEnDominioPublicoTienda(req, res, next) {
    if (esSolicitudPublicaNodos(req)) {
        return res.status(403).json({
            ok: false,
            error: 'Acceso restringido. El Centro de Nodos y Analítica es exclusivo del entorno interno de LAMDA.'
        });
    }
    return next();
}

/**
 * POST /api/produccion/nodos/tienda/:slug/telemetria
 * Único endpoint público de recepción liviana y no bloqueante de eventos de tienda y seguimiento.
 */
router.post('/tienda/:slug/telemetria', limitarTelemetriaPublicaTienda, async (req, res) => {
    try {
        const bodyObj = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
        if (JSON.stringify(bodyObj).length > 16384) {
            return res.status(413).json({ ok: false, error: 'Payload excede el tamaño permitido.' });
        }
        const resultado = await nodosAnaliticaService.registrarEventoTelemetriaTienda(
            req.params.slug,
            bodyObj,
            {
                ip: extraerIpRealTelemetria(req),
                userAgent: req.headers['user-agent'] || ''
            }
        );
        if (!resultado?.ok) {
            console.warn(
                `⚠️ [NodosTelemetria] Evento omitido (slug="${req.params.slug}", tipo="${bodyObj?.tipo_evento || bodyObj?.evento || ''}", motivo="${resultado?.motivo || 'desconocido'}")`
            );
        }
        return res.json({
            ok: true,
            registrado: Boolean(resultado?.ok),
            motivo: resultado?.ok ? null : (resultado?.motivo || null)
        });
    } catch (error) {
        console.warn('⚠️ [NodosTelemetria] Evento descartado sin bloquear tienda:', error.message);
        return res.status(200).json({ ok: true, registrado: false });
    }
});

/**
 * GET /api/produccion/nodos/centro-analitica/resumen
 * Vista A: Listado integral de Nodos (Modalidad Contable + Resumen Comercial + Pulso Hoy).
 * Bloqueado estrictamente con HTTP 403 en tienda.lamdaser.com.
 */
router.get('/centro-analitica/resumen', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const data = await nodosAnaliticaService.obtenerResumenCentroNodos({
            calcularProximaEntregaFn: nodosService.calcularProximaEntregaNodo
        });
        res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /centro-analitica/resumen:', error.message);
        res.status(500).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/centro-analitica/nodo/:id/ficha
 * Vista A (Detalle): Movimientos contables filtrados por referencia del Nodo, Lotes, Remitos, Liquidaciones y Pedidos.
 * Bloqueado estrictamente con HTTP 403 en tienda.lamdaser.com.
 */
router.get('/centro-analitica/nodo/:id/ficha', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const data = await nodosAnaliticaService.obtenerFichaDetalleNodo(req.params.id, {
            calcularProximaEntregaFn: nodosService.calcularProximaEntregaNodo
        });
        res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /centro-analitica/nodo/:id/ficha:', error.message);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/centro-analitica/radar
 * Vista B: Radar en Vivo, Flujo de Nube, Embudo, Búsquedas y Carritos Abandonados por Nodo.
 * Bloqueado estrictamente con HTTP 403 en tienda.lamdaser.com.
 */
router.get('/centro-analitica/radar', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const incluirSimulacion = ['true', '1', 'si', 'yes'].includes(
            String(req.query.incluir_simulacion || '').trim().toLowerCase()
        );
        const data = await nodosAnaliticaService.obtenerRadarAnaliticaNodos({
            nodoId: req.query.nodo_id || 'todos',
            rango: req.query.rango || '24h',
            fecha: req.query.fecha || null,
            audiencia: req.query.audiencia || 'clientes',
            limiteEventos: req.query.limite || 400,
            incluirSimulacion
        });
        res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /centro-analitica/radar:', error.message);
        res.status(500).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/centro-analitica/telefonos-internos
 * Lista los teléfonos internos de prueba excluidos automáticamente de métricas de clientes.
 */
router.get('/centro-analitica/telefonos-internos', bloquearEnDominioPublicoTienda, async (_req, res) => {
    try {
        const telefonos = await nodosAnaliticaService.obtenerTelefonosInternosPrueba(null, { forzar: true });
        res.json({ ok: true, telefonos });
    } catch (error) {
        res.status(500).json({ ok: false, error: error.message });
    }
});

/**
 * PUT /api/produccion/nodos/centro-analitica/telefonos-internos
 * Actualiza teléfonos internos y reclasifica retroactivamente visitantes, eventos y carritos.
 */
router.put('/centro-analitica/telefonos-internos', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const lista = Array.isArray(req.body?.telefonos) ? req.body.telefonos : [];
        const r = await nodosAnaliticaService.guardarTelefonosInternosPrueba(lista);
        res.json(r);
    } catch (error) {
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/centro-analitica/visitante/:visitorId/clasificar
 * Reclasifica un visitante (CLIENTE | LAMDA_SUPERADMIN | NODO_GESTOR) retroactivamente.
 */
router.post('/centro-analitica/visitante/:visitorId/clasificar', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const r = await nodosAnaliticaService.clasificarVisitanteManualDesdeCentro(req.params.visitorId, req.body || {});
        res.json(r);
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * GET /api/produccion/nodos/centro-analitica/postventa
 * Bandeja transversal Multi-Nodo de opiniones y reclamos con nomenclatura oficial LAMDA.
 */
router.get('/centro-analitica/postventa', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const resultado = await nodosService.listarBandejaPostventaAdmin(req.query || {});
        res.json({ ok: true, ...resultado });
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

/**
 * PATCH /api/produccion/nodos/centro-analitica/postventa/:feedbackId
 * Actualiza estado y nota de resolución desde Centro de Nodos LAMDA.
 */
router.patch('/centro-analitica/postventa/:feedbackId', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const feedback = await nodosService.actualizarEstadoPostventa({
            feedbackId: req.params.feedbackId,
            estado: req.body?.estado,
            notaResolucion: req.body?.nota_resolucion,
            publicadoVidriera: req.body?.publicado_vidriera,
            actor: req.body?.resuelto_por || 'ADMIN_LAMDA',
            esGestor: false
        });
        res.json({ ok: true, feedback });
    } catch (error) {
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

// ============================================================================
// MODAL INTERNO OMNICANAL DE COMUNICACIONES (WHATSAPP :3004 + EMAIL SMTP)
// ============================================================================

function construirPlantillasOmnicanalNodo(nodoDet, qrPayload) {
    const marca = nodoDet.nombre_marca || 'Nodo Barrial';
    const marcaCompleta = nodoDet.bajada_marca ? `${marca} · ${nodoDet.bajada_marca}` : marca;
    const gestor = nodoDet.gestor_nombre || 'Gestor/a';
    const retiro = nodoDet.direccion_retiro || nodoDet.barrio_zona || '-';
    const aliasLinea = nodoDet.alias_bancario_display
        ? `🏦 Alias recaudador vecinos: ${nodoDet.alias_bancario_display}\n`
        : '';
    const enModoPrueba = Boolean(nodoDet.modo_prueba);

    const bloqueModoPruebaGestor = enModoPrueba
        ? [
            ``,
            `🧪 *Estado actual: MODO PRUEBA (Entrenamiento activo)*`,
            `Tenés *luz verde total para probar sin miedo* tanto la tienda como tu panel móvil de gestor: podés cargar pedidos ficticios (incluso de productos sin stock real), compartirle el link de la tienda a algunos amigos de confianza ("cómplices") para que entren con su WhatsApp y prueben comprar, simular etapas y ver en vivo cómo se calculan tus ganancias y comisiones. *No mueve stock ni dinero real*; antes del lanzamiento real limpiamos todo a $0,00 conservando tu configuración.`
        ].join('\n')
        : null;

    const marcaBlancaTienda = String(marca || 'Nuestra tienda').replace(/\blamda\b/gi, 'Tienda').trim();
    const bajadaBlancaTienda = String(nodoDet.bajada_marca || '').replace(/\blamda\b/gi, 'Tienda').trim();
    const marcaCompletaBlanca = bajadaBlancaTienda ? `${marcaBlancaTienda} · ${bajadaBlancaTienda}` : marcaBlancaTienda;

    const mensajeSoloTiendaModoPrueba = [
        `🧪 *${marcaCompletaBlanca} — Modo Prueba*`,
        ``,
        `¡Hola! Antes del lanzamiento oficial estamos probando nuestra tienda *${marcaBlancaTienda}* y te la comparto en confianza para que nos des una mano probándola 🙌`,
        ``,
        `Podés entrar con tu WhatsApp, recorrer el catálogo, armar un carrito y confirmar cualquier pedido de prueba sin ningún problema (incluso probar opciones de entrega o aviso de pago). *Quedate tranqui: es todo 100% simulado ("queda en la nada"), no genera compra real, ni cargos ni compromiso*; nos sirve un montón para verificar que todo funcione bien.`,
        ``,
        `👉 Entrá acá a probarla:`,
        qrPayload.url_movil_tienda,
        ``,
        `💬 Cualquier comentario o detalle que notes, avisame por acá. ¡Gracias!`
    ].join('\n');

    return {
        gestor_y_tienda: {
            id: 'gestor_y_tienda',
            titulo: enModoPrueba
                ? '🧪 Invitación Gestor + Tienda (MODO PRUEBA)'
                : 'Invitación Gestor + Tienda Pública',
            qr_tipo_sugerido: 'tienda_afiche',
            asunto: enModoPrueba
                ? `🧪 [MODO PRUEBA] Accesos y Código QR de tu Nodo — ${marca}`
                : `🌱 Accesos y Código QR de tu Nodo — ${marca}`,
            mensaje_texto: [
                `🌱 *Bienvenido/a a ${marcaCompleta}*`,
                `👤 Gestor/a: ${gestor}`,
                `📍 Punto de retiro: ${retiro}`,
                aliasLinea ? aliasLinea.trimEnd() : null,
                bloqueModoPruebaGestor,
                ``,
                `🎛️ *1. Tu Panel Móvil de Gestor (uso privado — canastos, márgenes, cobros y reparto):*`,
                qrPayload.url_movil_gestor,
                ``,
                enModoPrueba
                    ? `🛒 *2. Tu Tienda Pública Vecinal (para probar vos o compartir con tus amigos de confianza "cómplices"):*`
                    : `🛒 *2. Tu Tienda Pública Vecinal (para compartir con tus vecinos):*`,
                qrPayload.url_movil_tienda
            ].filter(v => v !== null).join('\n')
        },
        solo_tienda: {
            id: 'solo_tienda',
            titulo: enModoPrueba
                ? '🧪 Solo Tienda Pública (MODO PRUEBA)'
                : 'Solo Tienda Pública Vecinal',
            qr_tipo_sugerido: 'tienda_afiche',
            asunto: enModoPrueba
                ? `🧪 [MODO PRUEBA] Tienda Online y Código QR — ${marca}`
                : `🛒 Tienda Online y Código QR — ${marca}`,
            mensaje_texto: enModoPrueba
                ? mensajeSoloTiendaModoPrueba
                : [
                    `🛒 *Tienda Online — ${marcaCompleta}*`,
                    `📍 Retiro / Zona: ${retiro}`,
                    ``,
                    `Hacé tu pedido directo desde el celular entrando en este enlace o escaneando el Código QR adjunto:`,
                    qrPayload.url_movil_tienda
                ].join('\n')
        },
        admin_prueba: {
            id: 'admin_prueba',
            titulo: 'Acceso Admin de Prueba con ?modo_admin=1',
            qr_tipo_sugerido: 'admin_prueba',
            asunto: `🛠️ Identificación de Celular Admin / Prueba — ${marca}`,
            mensaje_texto: [
                `🛠️ *Identificación de Dispositivo Admin / Prueba — ${marca}*`,
                ``,
                `Abrí este enlace o escaneá el QR adjunto una sola vez en tu celular para que tus visitas de prueba a la tienda de *${marca}* queden identificadas como Administración y no distorsionen las métricas de clientes reales en el Radar:`,
                qrPayload.url_movil_tienda_admin,
                ``,
                `🔄 Si luego querés volver a simular un vecino real en ese celular:`,
                qrPayload.url_movil_tienda_cliente_limpio
            ].join('\n')
        }
    };
}

async function resolverImagenQrParaEnvio(nodoDet, qrPayload, qrTipo = 'tienda_afiche') {
    const slugLimpio = String(nodoDet.slug || 'nodo').replace(/[^a-z0-9_-]/gi, '-').toLowerCase();
    let urlObjetivo = qrPayload.url_movil_tienda_qr_afiche || qrPayload.url_movil_tienda;
    let sufijo = 'tienda-afiche';
    let label = 'QR Tienda Pública (con trazabilidad de Afiche)';

    if (qrTipo === 'gestor') {
        urlObjetivo = qrPayload.url_movil_gestor;
        sufijo = 'panel-gestor';
        label = 'QR Panel Móvil del Gestor';
    } else if (qrTipo === 'tienda_limpio') {
        urlObjetivo = qrPayload.url_movil_tienda;
        sufijo = 'tienda';
        label = 'QR Tienda Pública (enlace limpio)';
    } else if (qrTipo === 'admin_prueba') {
        urlObjetivo = qrPayload.url_movil_tienda_admin;
        sufijo = 'modo-admin';
        label = 'QR Identificación Celular Admin (?modo_admin=1)';
    }

    const dataUrlAlta = await QRCode.toDataURL(urlObjetivo, {
        margin: 2,
        width: 520,
        errorCorrectionLevel: 'M'
    });
    const base64Data = String(dataUrlAlta || '').replace(/^data:image\/png;base64,/i, '').trim();
    return {
        qr_tipo: qrTipo,
        label,
        url: urlObjetivo,
        filename: `QR-${slugLimpio}-${sufijo}.png`,
        mimeType: 'image/png',
        dataUrl: dataUrlAlta,
        base64Data
    };
}

/**
 * GET /api/produccion/nodos/comunicaciones-modal.js
 * Sirve el componente JS compartido del modal omnicanal interno para Pizarra, Centro de Nodos y Clientes Búnker.
 */
router.get('/comunicaciones-modal.js', bloquearEnDominioPublicoTienda, (req, res) => {
    const modalScriptPath = path.join(__dirname, '..', 'js', 'components', 'nodoEnvioOmnicanalModal.js');
    res.set('Content-Type', 'application/javascript; charset=utf-8');
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (!fs.existsSync(modalScriptPath)) {
        return res.status(404).send('// nodoEnvioOmnicanalModal.js no encontrado');
    }
    return res.sendFile(modalScriptPath);
});

/**
 * GET /api/produccion/nodos/comunicaciones/nodo/:idOrSlug/contexto
 * Precarga contactos (ficha madre Búnker + subficha + gestor), plantillas, QRs y estado del motor :3004.
 */
router.get('/comunicaciones/nodo/:idOrSlug/contexto', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        const [datosContactos, baseMovil] = await Promise.all([
            nodosService.obtenerContactosOmnicanalNodo(req.params.idOrSlug),
            obtenerUrlPublicaQrNodos(req)
        ]);
        const qrPayload = await construirPayloadQrNodo(datosContactos.nodo_qr, baseMovil, req);
        const plantillas = construirPlantillasOmnicanalNodo(datosContactos.nodo_detalle, qrPayload);

        let estadoWa = null;
        try {
            const stRes = await fetch('http://127.0.0.1:3004/facturacion/whatsapp/status', {
                signal: AbortSignal.timeout(2500)
            });
            if (stRes.ok) {
                const stJson = await stRes.json();
                estadoWa = stJson?.data || null;
            }
        } catch (_) {}

        const videoBienvCfg = nodosFotosService.normalizarConfigVideoBienvenida(datosContactos.nodo_detalle?.config_video_bienvenida);
        const videoBienvDisco = videoBienvCfg.tiene_video && videoBienvCfg.activo
            ? nodosFotosService.resolverRutaArchivoVideoBienvenidaDisco(datosContactos.nodo_detalle.id, videoBienvCfg, 'whatsapp')
            : null;

        res.json({
            ok: true,
            modo_laboratorio: esModoLaboratorioWaSegura(),
            telefono_resguardo_laboratorio: '221 661 5746',
            whatsapp_motor: {
                status: estadoWa?.status || 'DESCONOCIDO',
                step_text: estadoWa?.stepText || ''
            },
            nodo: datosContactos.nodo_detalle,
            video_bienvenida: {
                disponible: Boolean(videoBienvCfg.tiene_video && videoBienvCfg.activo && videoBienvDisco),
                activo: Boolean(videoBienvCfg.activo),
                mostrar_en_tienda: Boolean(videoBienvCfg.mostrar_en_tienda),
                habilitar_en_difusion: Boolean(videoBienvCfg.habilitar_en_difusion),
                url_whatsapp: videoBienvCfg.url_whatsapp || '',
                url_web: videoBienvCfg.url_web || '',
                poster_url: videoBienvCfg.poster_url || '',
                duration_sec: videoBienvCfg.duration_sec || 0,
                bytes_whatsapp: videoBienvCfg.bytes_whatsapp || 0,
                tiene_audio: Boolean(videoBienvCfg.tiene_audio)
            },
            cliente_operativo: datosContactos.cliente_operativo,
            contactos_whatsapp: datosContactos.contactos_whatsapp,
            contactos_email: datosContactos.contactos_email,
            accesos_qr: {
                base_url_movil: qrPayload.base_url_movil,
                es_tunel_https: qrPayload.es_tunel_https,
                es_dominio_publico_fijo: qrPayload.es_dominio_publico_fijo,
                url_movil_gestor: qrPayload.url_movil_gestor,
                url_movil_tienda: qrPayload.url_movil_tienda,
                url_movil_tienda_qr_afiche: qrPayload.url_movil_tienda_qr_afiche,
                url_movil_tienda_admin: qrPayload.url_movil_tienda_admin,
                url_movil_tienda_cliente_limpio: qrPayload.url_movil_tienda_cliente_limpio,
                qr_gestor_data_url: qrPayload.qr_gestor_data_url,
                qr_tienda_data_url: qrPayload.qr_tienda_data_url,
                qr_afiche_data_url: qrPayload.qr_afiche_data_url,
                qr_tienda_admin_data_url: qrPayload.qr_tienda_admin_data_url
            },
            plantillas
        });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /comunicaciones/nodo/:idOrSlug/contexto:', error.message);
        res.status(400).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/comunicaciones/nodo/:idOrSlug/enviar
 * Despacha internamente por el motor propio de WhatsApp (:3004) y/o Email SMTP (:3004),
 * adjuntando opcionalmente la imagen PNG en alta resolución del Código QR seleccionado.
 */
router.post('/comunicaciones/nodo/:idOrSlug/enviar', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const body = req.body || {};
        const enviarWhatsapp = Boolean(body.enviar_whatsapp);
        const enviarEmail = Boolean(body.enviar_email);
        const adjuntarQr = body.adjuntar_qr !== false;
        const adjuntarVideoBienvenida = Boolean(body.adjuntar_video_bienvenida);
        const qrTipo = String(body.qr_tipo || 'tienda_afiche').trim();
        const asunto = String(body.asunto || '').trim();
        const mensajeTexto = String(body.mensaje_texto || '').trim();

        if (!enviarWhatsapp && !enviarEmail) {
            return res.status(400).json({ ok: false, error: 'Seleccioná al menos un canal de envío (WhatsApp y/o Email).' });
        }
        if (!mensajeTexto) {
            return res.status(400).json({ ok: false, error: 'El cuerpo del mensaje no puede estar vacío.' });
        }

        const listaWa = Array.isArray(body.destinatarios_whatsapp)
            ? [...new Set(body.destinatarios_whatsapp.map(t => String(t || '').replace(/[^\d+]/g, '').trim()).filter(t => t.replace(/\D/g, '').length >= 7))]
            : [];
        const listaEmails = Array.isArray(body.destinatarios_email)
            ? [...new Set(body.destinatarios_email.map(e => String(e || '').trim().toLowerCase()).filter(e => e.includes('@')))]
            : [];

        if (enviarWhatsapp && listaWa.length === 0) {
            return res.status(400).json({ ok: false, error: 'Seleccioná o ingresá al menos un número de WhatsApp válido.' });
        }
        if (enviarEmail && listaEmails.length === 0) {
            return res.status(400).json({ ok: false, error: 'Seleccioná o ingresá al menos una dirección de Email válida.' });
        }

        const [datosContactos, baseMovil] = await Promise.all([
            nodosService.obtenerContactosOmnicanalNodo(req.params.idOrSlug),
            obtenerUrlPublicaQrNodos(req)
        ]);
        const qrPayload = await construirPayloadQrNodo(datosContactos.nodo_qr, baseMovil, req);
        const nodoDet = datosContactos.nodo_detalle;
        const nombreDestinatarioSaludo = String(
            body.nombre_destinatario ||
            datosContactos.cliente_operativo?.cliente_nombre ||
            nodoDet.gestor_nombre ||
            nodoDet.nombre_marca ||
            'Cliente'
        ).trim();

        let qrImgInfo = null;
        if (adjuntarQr) {
            qrImgInfo = await resolverImagenQrParaEnvio(nodoDet, qrPayload, qrTipo);
        }

        let videoBienvArchivo = null;
        if (adjuntarVideoBienvenida) {
            const cfgVid = nodosFotosService.normalizarConfigVideoBienvenida(nodoDet.config_video_bienvenida);
            if (!cfgVid.tiene_video || !cfgVid.activo) {
                return res.status(400).json({ ok: false, error: 'Este Nodo no tiene un video de presentación activo para adjuntar.' });
            }
            videoBienvArchivo = nodosFotosService.resolverRutaArchivoVideoBienvenidaDisco(nodoDet.id, cfgVid, 'whatsapp');
            if (!videoBienvArchivo) {
                return res.status(404).json({ ok: false, error: 'El archivo MP4 del video de presentación no está disponible en disco.' });
            }
        }

        const resultadoWhatsapp = {
            attempted: enviarWhatsapp,
            ok: false,
            simulated: false,
            destinatarios: listaWa,
            adjunto_qr: qrImgInfo ? qrImgInfo.filename : null,
            adjunto_video: videoBienvArchivo ? `${nodoDet.slug || 'nodo'}-presentacion.mp4` : null,
            resultados: [],
            error: null
        };

        const resultadoEmail = {
            attempted: enviarEmail,
            ok: false,
            simulated: false,
            destinatarios: listaEmails,
            adjunto_qr: qrImgInfo ? qrImgInfo.filename : null,
            messageId: null,
            error: null
        };

        const promesas = [];

        if (enviarWhatsapp) {
            promesas.push((async () => {
                try {
                    const soloVideoSinQr = Boolean(videoBienvArchivo && !qrImgInfo);
                    const endpointWa = soloVideoSinQr
                        ? 'http://127.0.0.1:3004/facturacion/whatsapp/enviar-video'
                        : (qrImgInfo
                            ? 'http://127.0.0.1:3004/facturacion/whatsapp/enviar-imagen'
                            : 'http://127.0.0.1:3004/facturacion/whatsapp/enviar-mensaje');
                    const payloadWa = soloVideoSinQr
                        ? {
                            destinatarios: listaWa.join(', '),
                            filePath: videoBienvArchivo.fullPath,
                            filename: `${nodoDet.slug || 'nodo'}-presentacion.mp4`,
                            mensajeTexto
                        }
                        : (qrImgInfo
                            ? {
                                destinatarios: listaWa.join(', '),
                                base64Data: qrImgInfo.base64Data,
                                mimeType: qrImgInfo.mimeType,
                                filename: qrImgInfo.filename,
                                mensajeTexto
                            }
                            : {
                                destinatarios: listaWa.join(', '),
                                mensajeTexto
                            });

                    const wpRes = await fetch(endpointWa, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(payloadWa),
                        signal: AbortSignal.timeout(60000)
                    });
                    const wpJson = await wpRes.json().catch(() => ({}));
                    let dets = Array.isArray(wpJson?.data?.resultados)
                        ? wpJson.data.resultados
                        : (Array.isArray(wpJson?.detalles) ? wpJson.detalles : []);

                    if (!wpRes.ok || !wpJson.success) {
                        resultadoWhatsapp.resultados = dets;
                        resultadoWhatsapp.simulated = dets.some(r => Boolean(r && r.simulated));
                        resultadoWhatsapp.ok = false;
                        resultadoWhatsapp.error = wpJson.error || wpJson.message || `Error HTTP ${wpRes.status} en motor WhatsApp (:3004).`;
                        return;
                    }

                    // Si pidió QR + Video juntos, enviamos el MP4 a continuación como segundo adjunto limpio
                    if (videoBienvArchivo && qrImgInfo) {
                        const vidRes = await fetch('http://127.0.0.1:3004/facturacion/whatsapp/enviar-video', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                destinatarios: listaWa.join(', '),
                                filePath: videoBienvArchivo.fullPath,
                                filename: `${nodoDet.slug || 'nodo'}-presentacion.mp4`,
                                mensajeTexto: `🎬 Video de presentación · ${nodoDet.nombre_marca || 'Tienda'}`
                            }),
                            signal: AbortSignal.timeout(60000)
                        });
                        const vidJson = await vidRes.json().catch(() => ({}));
                        const detsVid = Array.isArray(vidJson?.data?.resultados) ? vidJson.data.resultados : [];
                        dets = [...dets, ...detsVid];
                        if (!vidRes.ok || !vidJson.success) {
                            resultadoWhatsapp.resultados = dets;
                            resultadoWhatsapp.simulated = dets.some(r => Boolean(r && r.simulated));
                            resultadoWhatsapp.ok = false;
                            resultadoWhatsapp.error = vidJson.error || vidJson.message || `El texto/QR salió pero falló el adjunto de video (HTTP ${vidRes.status}).`;
                            return;
                        }
                    }

                    resultadoWhatsapp.resultados = dets;
                    resultadoWhatsapp.simulated = dets.some(r => Boolean(r && r.simulated));
                    const exitosos = dets.filter(r => r && (r.success === true || r.status === 'enviado'));
                    resultadoWhatsapp.ok = dets.length === 0 ? true : exitosos.length > 0;
                    if (!resultadoWhatsapp.ok) {
                        resultadoWhatsapp.error = dets[0]?.error || 'No se pudo entregar el mensaje por WhatsApp.';
                    }
                } catch (errWa) {
                    resultadoWhatsapp.ok = false;
                    resultadoWhatsapp.error = errWa.message || 'No se pudo contactar al motor interno de WhatsApp (:3004).';
                }
            })());
        }

        if (enviarEmail) {
            promesas.push((async () => {
                try {
                    const asuntoFinal = asunto || `🌱 Accesos y Código QR — ${nodoDet.nombre_marca || 'Nodo Barrial'}`;
                    const payloadEmail = {
                        clienteNombre: nombreDestinatarioSaludo,
                        destinatarios: listaEmails,
                        asunto: asuntoFinal,
                        mensajeTexto,
                        notaAdjunto: qrImgInfo
                            ? `En el cuerpo y adjunto de este correo encontrará la imagen PNG (${qrImgInfo.filename}) lista para escanear, reenviar o imprimir.`
                            : '',
                        adjuntos: qrImgInfo
                            ? [{
                                filename: qrImgInfo.filename,
                                base64Data: qrImgInfo.base64Data,
                                mimeType: qrImgInfo.mimeType,
                                cid: 'qr-nodo-acceso'
                            }]
                            : []
                    };

                    const emRes = await fetch('http://127.0.0.1:3004/facturacion/email/notificacion/enviar', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(payloadEmail),
                        signal: AbortSignal.timeout(35000)
                    });
                    const emJson = await emRes.json().catch(() => ({}));
                    if (!emRes.ok || !emJson.success) {
                        resultadoEmail.ok = false;
                        resultadoEmail.error = emJson.message || emJson.error || `Error HTTP ${emRes.status} en servidor de Email (:3004).`;
                    } else {
                        resultadoEmail.ok = true;
                        resultadoEmail.simulated = Boolean(emJson.simulated || emJson?.data?.simulated);
                        resultadoEmail.messageId = emJson?.data?.messageId || null;
                    }
                } catch (errEm) {
                    resultadoEmail.ok = false;
                    resultadoEmail.error = errEm.message || 'No se pudo contactar al servicio interno de Email (:3004).';
                }
            })());
        }

        await Promise.all(promesas);

        const intentados = [resultadoWhatsapp, resultadoEmail].filter(r => r.attempted);
        const exitosos = intentados.filter(r => r.ok);
        const todoOk = intentados.length > 0 && exitosos.length === intentados.length;
        const algunoOk = exitosos.length > 0;

        return res.status(algunoOk ? 200 : 500).json({
            ok: algunoOk,
            todo_ok: todoOk,
            parcial: algunoOk && !todoOk,
            modo_laboratorio: esModoLaboratorioWaSegura(),
            whatsapp: resultadoWhatsapp,
            email: resultadoEmail,
            error: !algunoOk
                ? [resultadoWhatsapp.error, resultadoEmail.error].filter(Boolean).join(' | ')
                : null
        });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /comunicaciones/nodo/:idOrSlug/enviar:', error.message);
        res.status(500).json({ ok: false, error: error.message });
    }
});

// ============================================================================
// VIDEO DE BIENVENIDA / PRESENTACIÓN POR NODO (ABM ADMIN — 100% OPCIONAL)
// ============================================================================

router.post('/maestro/:id/video-bienvenida', bloquearEnDominioPublicoTienda, middlewareSubidaVideoBienvenida, async (req, res) => {
    try {
        if (!req.file || !req.file.path) {
            return res.status(400).json({ ok: false, error: 'Debés seleccionar un archivo de video MP4.' });
        }
        await nodosService.asegurarEsquemaNodosBarriales();
        const body = req.body || {};
        const parseOptBool = (val) => (val === undefined || val === null || val === '') ? null : (val === true || val === 'true' || val === '1');
        const configVideo = await nodosFotosService.subirOIngestarVideoBienvenidaNodo({
            nodoId: Number(req.params.id),
            tempFilePath: req.file.path,
            preservarArchivoOrigen: false,
            activo: parseOptBool(body.activo),
            mostrarEnTienda: parseOptBool(body.mostrar_en_tienda),
            habilitarEnDifusion: parseOptBool(body.habilitar_en_difusion),
            etiquetaBoton: body.etiqueta_boton || null
        });
        res.json({ ok: true, config_video_bienvenida: configVideo });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error subiendo video de bienvenida:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.put('/maestro/:id/video-bienvenida/preferencias', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        await nodosService.asegurarEsquemaNodosBarriales();
        const body = req.body || {};
        const configVideo = await nodosFotosService.actualizarPreferenciasVideoBienvenidaNodo({
            nodoId: Number(req.params.id),
            esAdmin: true,
            activo: body.activo,
            mostrar_en_tienda: body.mostrar_en_tienda,
            habilitar_en_difusion: body.habilitar_en_difusion,
            etiqueta_boton: body.etiqueta_boton,
            permitir_autogestion_video_gestor: body.permitir_autogestion_video_gestor
        });
        res.json({ ok: true, config_video_bienvenida: configVideo });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error actualizando preferencias de video de bienvenida:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.delete('/maestro/:id/video-bienvenida', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        await nodosService.asegurarEsquemaNodosBarriales();
        const configVideo = await nodosFotosService.eliminarVideoBienvenidaNodo({
            nodoId: Number(req.params.id)
        });
        res.json({ ok: true, config_video_bienvenida: configVideo });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error eliminando video de bienvenida:', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

// Autogestión Asíncrona de Video de Bienvenida por el Gestor (202 Accepted + Polling + Borrador; sin DELETE)
router.post('/gestor/:nodoId/video-bienvenida', autenticarGestorSiPublicoOToken, middlewareSubidaVideoBienvenidaGestor, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            if (req.file?.path && fs.existsSync(req.file.path)) {
                try { fs.unlinkSync(req.file.path); } catch (_) {}
            }
            return res.status(403).json({ ok: false, error: 'No autorizado para subir video en otra tienda.' });
        }
        if (!req.file || !req.file.path) {
            return res.status(400).json({ ok: false, error: 'Debés seleccionar un archivo de video MP4, MOV o WebM.' });
        }
        await nodosService.asegurarEsquemaNodosBarriales();
        const job = await nodosFotosService.iniciarSubidaAsincronaVideoBienvenidaGestor({
            nodoId: Number(req.params.nodoId),
            tempFilePath: req.file.path
        });
        return res.status(202).json({ ok: true, ...job });
    } catch (error) {
        if (req.file?.path && fs.existsSync(req.file.path)) {
            try { fs.unlinkSync(req.file.path); } catch (_) {}
        }
        console.error('❌ [NodosRoutes] Error iniciando subida de video bienvenida gestor:', error.message);
        return res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.get('/gestor/:nodoId/video-bienvenida/estado', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado.' });
        }
        await nodosService.asegurarEsquemaNodosBarriales();
        const estado = await nodosFotosService.obtenerEstadoVideoBienvenidaGestor(Number(req.params.nodoId));
        return res.json({ ok: true, ...estado });
    } catch (error) {
        return res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.put('/gestor/:nodoId/video-bienvenida/preferencias', autenticarGestorSiPublicoOToken, async (req, res) => {
    try {
        if (req.nodoAuth && Number(req.params.nodoId) !== Number(req.nodoAuth.id)) {
            return res.status(403).json({ ok: false, error: 'No autorizado.' });
        }
        await nodosService.asegurarEsquemaNodosBarriales();
        const body = req.body || {};
        const configVideo = await nodosFotosService.actualizarPreferenciasVideoBienvenidaNodo({
            nodoId: Number(req.params.nodoId),
            esAdmin: false,
            mostrar_en_tienda: body.mostrar_en_tienda,
            habilitar_en_difusion: body.habilitar_en_difusion
        });
        return res.json({ ok: true, config_video_bienvenida: configVideo });
    } catch (error) {
        return res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.put('/maestro/:id/apariencia-tienda', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.actualizarAparienciaTiendaNodo(Number(req.params.id), req.body || {}, {
            esAdmin: true,
            actor: 'ADMIN_CENTRO_NODOS'
        });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error actualizando apariencia de tienda (Admin):', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/maestro/:id/apariencia-tienda/revertir', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const resultado = await nodosService.revertirAparienciaTiendaNodo(Number(req.params.id), {
            esAdmin: true,
            actor: 'ADMIN_REVERT'
        });
        res.json({ ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [NodosRoutes] Error revirtiendo apariencia de tienda (Admin):', error);
        res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

// ============================================================================
// PWA MARCA BLANCA POR NODO — MANIFESTS E ICONOS PNG DIFERENCIADOS (TIENDA vs GESTOR)
// ============================================================================
router.get('/pwa/:slug/:recurso', async (req, res) => {
    try {
        const slug = String(req.params.slug || '').trim();
        const recurso = String(req.params.recurso || '').trim().toLowerCase();

        const manifestMatch = /^(tienda|gestor)\.webmanifest$/.exec(recurso);
        const iconMatch = /^icon-(tienda|gestor)-(180|192|512)\.png$/.exec(recurso);

        if (!manifestMatch && !iconMatch) {
            return res.status(404).json({ ok: false, error: 'Recurso PWA no reconocido.' });
        }

        const nodo = await nodosPwaService.obtenerNodoPublicoPwaPorSlug(slug);
        if (!nodo) {
            return res.status(404).json({ ok: false, error: 'Nodo Barrial no encontrado o inactivo.' });
        }

        if (manifestMatch) {
            const rol = manifestMatch[1];
            const tokenQuery = String(req.query.t || req.query.gestor_token || '').trim();
            const hostHdr = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
            const isLocal = !hostHdr || /^(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.)/i.test(hostHdr);
            const protoHdr = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()
                || (req.secure || !isLocal ? 'https' : (req.protocol || 'http'));
            const baseOrigin = hostHdr ? `${protoHdr}://${hostHdr}` : '';
            const manifest = nodosPwaService.construirManifestPwaNodo(nodo, rol, tokenQuery, baseOrigin);
            res.set('Cache-Control', 'no-cache, must-revalidate');
            res.set('Content-Type', 'application/manifest+json; charset=utf-8');
            return res.status(200).send(JSON.stringify(manifest, null, 2));
        }

        const rolIcon = iconMatch[1];
        const sizeIcon = parseInt(iconMatch[2], 10);
        const pngBuffer = await nodosPwaService.renderizarIconoPngNodo(nodo, rolIcon, sizeIcon);
        // Header cacheable estándar para WebAPK Minting Server de Android Chrome; la invalidación la garantiza el hash ?v=5_<sha1>
        res.set('Cache-Control', 'public, max-age=86400');
        res.set('Content-Type', 'image/png');
        return res.status(200).send(pngBuffer);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error sirviendo recurso PWA:', error.message);
        return res.status(500).json({ ok: false, error: 'Error generando recurso PWA del Nodo.' });
    }
});

// Aliases administrativos transversales del Motor Unificado de Costos y Precios
router.get('/costos/radar', bloquearEnDominioPublicoTienda, async (_req, res) => {
    try {
        const data = await costosGrafoService.obtenerRadarCostos(dbProduccion, { incluirCatalogoSelectores: true });
        return res.json(data);
    } catch (err) {
        return res.status(err.statusCode || 500).json({ ok: false, error: err.message });
    }
});

router.post('/costos/simular', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const body = req.body || {};
        const disparador = body.disparador && typeof body.disparador === 'object' ? body.disparador : body;
        const filtros = body.filtros && typeof body.filtros === 'object' ? body.filtros : body;
        const sim = await costosGrafoService.simularCascada(dbProduccion, disparador, filtros);
        return res.json(sim);
    } catch (err) {
        return res.status(err.statusCode || 500).json({ ok: false, error: err.message, detalle: err.detalle || null });
    }
});

router.post('/costos/aplicar', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const body = req.body || {};
        const disparador = body.disparador && typeof body.disparador === 'object' ? body.disparador : body;
        const filtros = body.filtros && typeof body.filtros === 'object' ? body.filtros : body;
        const resApl = await costosGrafoService.aplicarCascada(dbProduccion, disparador, filtros);
        return res.json(resApl);
    } catch (err) {
        return res.status(err.statusCode || 500).json({ ok: false, error: err.message, detalle: err.detalle || null });
    }
});

// Endpoints Etapa 6: Reglas de incidencias paramétricas + Catálogo Base Maestro + Nivel 2 Dry-Run
router.get('/reglas-incidencias', bloquearEnDominioPublicoTienda, async (_req, res) => {
    try {
        const data = await nodosCatalogoBaseSeederService.listarReglasIncidencias(dbProduccion);
        return res.json(data);
    } catch (err) {
        return res.status(err.statusCode || 500).json({ ok: false, error: err.message });
    }
});

router.put('/reglas-incidencias', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const payload = {
            ...(req.body || {}),
            usuario: req.user ? (req.user.username || req.user.nombre || String(req.user.id || '')) : 'ADMIN_NODOS'
        };
        const data = await nodosCatalogoBaseSeederService.guardarReglaIncidencia(null, payload);
        return res.json(data);
    } catch (err) {
        return res.status(err.statusCode || 500).json({ ok: false, error: err.message });
    }
});

router.post('/catalogo-base/sembrar', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const body = req.body || {};
        const nivel = Number(body.nivel ?? 1);
        const dryRun = Boolean(body.dry_run);
        if (nivel === 2) {
            if (!dryRun) {
                return res.status(400).json({
                    ok: false,
                    error: 'Nivel 2 requiere dry_run: true. No se permite crear presentaciones hogar nuevas sin validación previa.'
                });
            }
            const prev = await nodosCatalogoBaseSeederService.previsualizarNivel2GranelesDryRun(dbProduccion);
            return res.json(prev);
        }
        const resN1 = await nodosCatalogoBaseSeederService.sembrarCatalogoBaseNivel1(dbProduccion, {
            aplicarReglasExistentes: Boolean(body.aplicar_reglas_existentes),
            dryRun
        });
        return res.json(resN1);
    } catch (err) {
        return res.status(err.statusCode || 500).json({ ok: false, error: err.message });
    }
});

router.post('/nodos/:id/sembrar-catalogo-base', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const body = req.body || {};
        const publicarPorDefecto = body.publicar_por_defecto !== undefined ? Boolean(body.publicar_por_defecto) : true;
        const dryRun = Boolean(body.dry_run);
        const resNodo = await nodosCatalogoBaseSeederService.sembrarCatalogoBaseEnNodo(
            dbProduccion,
            req.params.id,
            { publicarPorDefecto, dryRun }
        );
        return res.json(resNodo);
    } catch (err) {
        return res.status(err.statusCode || 500).json({ ok: false, error: err.message });
    }
});

router.get('/catalogo-base/nivel2-preview', bloquearEnDominioPublicoTienda, async (_req, res) => {
    try {
        const prev = await nodosCatalogoBaseSeederService.previsualizarNivel2GranelesDryRun(dbProduccion);
        return res.json(prev);
    } catch (err) {
        return res.status(err.statusCode || 500).json({ ok: false, error: err.message });
    }
});

// Helper autoritativo para validar identidad del vecino al autogestionar un pedido
async function _resolverPedidoAutorizadoVecino(slug, codigoOToken, cred = {}) {
    const cleanSlug = String(slug || '').trim();
    const ref = String(codigoOToken || '').trim();
    const res = await dbProduccion.query(
        `SELECT npv.id, npv.nodo_id, npv.vecino_id, npv.codigo_pedido, npv.vecino_nombre, npv.vecino_telefono, npv.tracking_token,
                nv.portal_token, nv.telefono_normalizado
         FROM public.nodos_pedidos_vecinos npv
         JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
         LEFT JOIN public.nodos_vecinos nv ON nv.id = npv.vecino_id
         WHERE (LOWER(nm.slug) = LOWER($1) OR LOWER(COALESCE(nm.slug_historico, '')) = LOWER($1))
           AND (npv.tracking_token = $2 OR UPPER(npv.codigo_pedido) = UPPER($2))
         LIMIT 1`,
        [cleanSlug, ref]
    );
    if (res.rows.length === 0) {
        const err = new Error('No encontramos ese pedido en esta tienda.');
        err.statusCode = 404;
        throw err;
    }
    const row = res.rows[0];
    const tokSeg = String(cred.tracking_token || '').trim();
    const tokPortal = String(cred.portal_token || '').trim();
    const telIn = String(cred.telefono || '').replace(/\D+/g, '').slice(-10);
    const telRow = String(row.telefono_normalizado || row.vecino_telefono || '').replace(/\D+/g, '').slice(-10);

    const autorizadoPorLink =
        (row.tracking_token && (ref === row.tracking_token || tokSeg === row.tracking_token)) ||
        (row.portal_token && tokPortal && tokPortal === row.portal_token) ||
        (telIn && telIn.length >= 8 && telRow && telIn === telRow);

    if (!autorizadoPorLink) {
        const errAuth = new Error('Por seguridad debés ingresar desde tu enlace personal o confirmar tu teléfono registrado.');
        errAuth.statusCode = 403;
        throw errAuth;
    }
    return row;
}

function _dispararTelemetriaAutogestionPedido(req, pedAuth, tipoEvento, detalleTxt) {
    const vid = String(req.body?.visitor_id || '').trim();
    if (!vid || vid.length < 6 || !pedAuth) return;
    const reqMeta = {
        ip: extraerIpRealTelemetria(req),
        userAgent: req.headers['user-agent'] || ''
    };
    nodosAnaliticaService.vincularVisitanteConVecino({
        visitorId: vid,
        nodoId: pedAuth.nodo_id,
        vecinoId: pedAuth.vecino_id,
        vecinoNombre: pedAuth.vecino_nombre,
        vecinoTelefono: pedAuth.vecino_telefono,
        telefonoNormalizado: pedAuth.telefono_normalizado,
        identificadoVia: 'AUTOGESTION_PEDIDO',
        ipOrigen: reqMeta.ip,
        userAgent: reqMeta.userAgent
    }).catch(() => {});
    nodosAnaliticaService.registrarEventoTelemetriaTienda(
        req.params.slug,
        {
            visitor_id: vid,
            tipo_evento: tipoEvento,
            vecino_nombre: pedAuth.vecino_nombre,
            vecino_telefono: pedAuth.vecino_telefono,
            telefono_normalizado: pedAuth.telefono_normalizado,
            pedido_id: pedAuth.id,
            codigo_pedido: pedAuth.codigo_pedido,
            detalle: detalleTxt
        },
        reqMeta
    ).catch(() => {});
}

// Autoservicio del Vecino en Tienda (pre-armado y sin pago acreditado)
router.put('/tienda/:slug/pedidos/:codigoOToken/editar', limitarPedidosPublicos, async (req, res) => {
    try {
        const pedAuth = await _resolverPedidoAutorizadoVecino(req.params.slug, req.params.codigoOToken, req.body || {});
        const resultado = await nodosService.editarItemsPedidoVecinoNodo(
            pedAuth.id,
            req.body || {},
            { actorTipo: 'VECINO', actorNombre: pedAuth.vecino_nombre || 'Comprador' }
        );
        _dispararTelemetriaAutogestionPedido(req, pedAuth, 'pedido_editado', `Pedido editado #${pedAuth.codigo_pedido}`);
        return res.json(resultado);
    } catch (error) {
        return res.status(error.statusCode || 400).json({
            ok: false,
            ...(error.code ? { code: error.code } : {}),
            ...(error.detalle ? { detalle: error.detalle } : {}),
            error: error.message
        });
    }
});

router.put('/tienda/:slug/pedidos/:codigoOToken/entrega', limitarPedidosPublicos, async (req, res) => {
    try {
        const pedAuth = await _resolverPedidoAutorizadoVecino(req.params.slug, req.params.codigoOToken, {
            ...(req.body || {}),
            portal_token: req.body?.portal_token || req.headers['x-portal-token'] || req.query?.portal_token || ''
        });
        const resultado = await nodosService.cambiarEntregaPedidoPendienteVecino(
            pedAuth.id,
            req.body || {},
            { actorTipo: 'VECINO', actorNombre: pedAuth.vecino_nombre || 'Comprador' }
        );
        _dispararTelemetriaAutogestionPedido(req, pedAuth, 'pedido_editado', `Entrega actualizada #${pedAuth.codigo_pedido}`);
        return res.json(resultado);
    } catch (error) {
        return res.status(error.statusCode || 400).json({
            ok: false,
            ...(error.code ? { code: error.code } : {}),
            ...(error.detalle ? { detalle: error.detalle } : {}),
            error: error.message
        });
    }
});

router.post('/tienda/:slug/pedidos/:codigoOToken/cancelar', limitarPedidosPublicos, async (req, res) => {
    try {
        const pedAuth = await _resolverPedidoAutorizadoVecino(req.params.slug, req.params.codigoOToken, req.body || {});
        const resultado = await nodosService.anularPedidoVecinoNodo(pedAuth.id, {
            ...(req.body || {}),
            actor_tipo: 'VECINO',
            actor_nombre: pedAuth.vecino_nombre || 'Comprador',
            motivo: (req.body && req.body.motivo) ? String(req.body.motivo) : 'Cancelado por el cliente desde la tienda'
        });
        _dispararTelemetriaAutogestionPedido(
            req,
            pedAuth,
            'pedido_cancelado',
            (req.body && req.body.motivo) ? String(req.body.motivo).slice(0, 180) : `Pedido cancelado #${pedAuth.codigo_pedido}`
        );
        return res.json(resultado);
    } catch (error) {
        return res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/tienda/:slug/pedidos/:codigoOToken/cambiar-medio-pago', limitarPedidosPublicos, async (req, res) => {
    try {
        const pedAuth = await _resolverPedidoAutorizadoVecino(req.params.slug, req.params.codigoOToken, req.body || {});
        const resultado = await nodosService.cambiarMedioPagoPedidoVecinoNodo(
            pedAuth.id,
            req.body || {},
            { actorTipo: 'VECINO', actorNombre: pedAuth.vecino_nombre || 'Comprador' }
        );
        _dispararTelemetriaAutogestionPedido(req, pedAuth, 'pedido_editado', `Cambio a ${req.body?.nuevo_medio_pago || 'EFECTIVO'} (#${pedAuth.codigo_pedido})`);
        return res.json(resultado);
    } catch (error) {
        return res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

// Rutas Administrativas Internas de Aviso de Pago Marca Blanca (bloqueadas en host público)
router.get('/comunicaciones/pedido/:pedidoId/aviso-pago-contexto', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const ctx = await nodosService.obtenerContextoAvisoPagoPedidoNodo(req.params.pedidoId);
        return res.json(ctx);
    } catch (error) {
        return res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.post('/comunicaciones/pedido/:pedidoId/aviso-pago-enviar', bloquearEnDominioPublicoTienda, async (req, res) => {
    try {
        const resEnvio = await nodosService.enviarAvisoPagoPedidoNodo(req.params.pedidoId, req.body || {});
        return res.json(resEnvio);
    } catch (error) {
        return res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

// ==========================================
// 👥 BASE DEDICADA DE CLIENTES FINALES DE NODOS (/clientes-nodos)
// ==========================================
router.get('/clientes-finales', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const data = await nodosService.listarClientesFinalesNodos(req.query || {});
        return res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /clientes-finales:', error);
        return res.status(error.statusCode || 500).json({ ok: false, error: error.message });
    }
});

router.get('/clientes-finales/cambios-telefono', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const data = await nodosService.listarSolicitudesCambioTelefonoNodos(req.query || {});
        return res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /clientes-finales/cambios-telefono:', error);
        return res.status(error.statusCode || 500).json({ ok: false, error: error.message });
    }
});

router.post('/clientes-finales/cambios-telefono/:id/descartar', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const data = await nodosService.descartarSolicitudCambioTelefonoNodo(req.params.id, req.body || {});
        return res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /clientes-finales/cambios-telefono/:id/descartar:', error);
        return res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.get('/clientes-finales/reintegros', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const data = await nodosService.listarSolicitudesReintegroAdmin(req.query || {});
        return res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /clientes-finales/reintegros:', error);
        return res.status(error.statusCode || 500).json({ ok: false, error: error.message });
    }
});

router.post('/clientes-finales/reintegros/:id/rechazar', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const data = await nodosService.rechazarSolicitudReintegroAdmin(req.params.id, req.body || {});
        return res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /clientes-finales/reintegros/:id/rechazar:', error);
        return res.status(error.statusCode || 400).json({ ok: false, ...(error.code ? { code: error.code } : {}), error: error.message });
    }
});

router.get('/clientes-finales/mapa', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const data = await nodosService.obtenerMapaClientesFinalesNodos(req.query || {});
        return res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /clientes-finales/mapa:', error);
        return res.status(error.statusCode || 500).json({ ok: false, error: error.message });
    }
});

router.get('/clientes-finales/:vecinoId/ficha', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const data = await nodosService.obtenerFichaClienteFinalNodo(req.params.vecinoId);
        return res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en GET /clientes-finales/:vecinoId/ficha:', error);
        return res.status(error.statusCode || 500).json({ ok: false, error: error.message });
    }
});

/**
 * POST /api/produccion/nodos/admin/:nodoId/pedidos/asistido
 * Permite al Administrador de LAMDA rescatar un carrito abierto o cargar un pedido asistido (cero `wa.me`/`mailto:`).
 */
router.post('/admin/:nodoId/pedidos/asistido', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const baseMovil = await obtenerUrlPublicaQrNodos(req);
        const resultado = await nodosService.crearPedidoAsistidoAdmin(
            req.params.nodoId,
            req.body || {},
            {
                actor: req.body?.actor || 'Admin LAMDA',
                baseUrl: baseMovil
            }
        );
        return res.json(resultado);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /admin/:nodoId/pedidos/asistido:', error.message);
        return res.status(error.statusCode || 400).json({
            ok: false,
            ...(error.code ? { code: error.code } : {}),
            error: error.message
        });
    }
});

router.put('/clientes-finales/:vecinoId/ubicacion', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const data = await nodosService.actualizarUbicacionEntregaClienteFinalNodo(
            req.params.vecinoId,
            req.body || {},
            { origenGps: 'ADMIN_LAMDA_MAPA' }
        );
        return res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PUT /clientes-finales/:vecinoId/ubicacion:', error.message);
        return res.status(error.statusCode || 400).json({ ok: false, error: error.message });
    }
});

router.patch('/clientes-finales/:vecinoId', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const data = await nodosService.actualizarDatosAdminClienteFinalNodo(req.params.vecinoId, req.body || {});
        return res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en PATCH /clientes-finales/:vecinoId:', error);
        return res.status(error.statusCode || 400).json({ ok: false, ...(error.code ? { code: error.code } : {}), error: error.message });
    }
});

router.post('/clientes-finales/:vecinoId/migrar-telefono', bloquearEnHostPublicoTienda, async (req, res) => {
    try {
        if (esSolicitudPublicaNodos(req)) {
            return res.status(403).json({ ok: false, error: 'Operación restringida a administración interna.' });
        }
        const data = await nodosService.migrarOFusionarTelefonoClienteFinalNodo(req.params.vecinoId, req.body || {});
        return res.json(data);
    } catch (error) {
        console.error('❌ [NodosRoutes] Error en POST /clientes-finales/:vecinoId/migrar-telefono:', error);
        const bodyErr = { ok: false, error: error.message };
        if (error.code) bodyErr.code = error.code;
        if (error.colision) bodyErr.colision = error.colision;
        return res.status(error.statusCode || 400).json(bodyErr);
    }
});

// Sirve el componente modal omnicanal compartido para :3000, :3002 y :3003
router.get('/components/nodoEnvioOmnicanalModal.js', (_req, res) => {
    res.type('application/javascript');
    res.sendFile(path.join(__dirname, '..', 'js', 'components', 'nodoEnvioOmnicanalModal.js'));
});

module.exports = router;
