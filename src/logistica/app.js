if (!globalThis.WebSocket) { try { globalThis.WebSocket = require('ws'); } catch (_) {} }
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });
const express = require('express');
const cors = require('cors');
const { createProxyMiddleware } = require('http-proxy-middleware');

console.log('[LOGISTICA] 🚀 Iniciando servidor del módulo de logística...');

const app = express();
const PORT = process.env.LOGISTICA_PORT || process.env.PORT_LOGISTICA || 3005;

// Importar configuraciones y middleware
const { dbMiddleware } = require('./config/database');
const {
    lamdaCloudAuthGuard,
    galponBridgeRoleLockMiddleware,
    renderLoginHtmlPage,
    limpiarCookieSesionCloud
} = require('../shared/lamdaCloudAuthGuard');
const { getPortalB2BUrl, ALLOWED_PORTAL_B2B_ORIGINS } = require('../shared/portalUrlHelper');
const {
    NODOS_PROXY_PREFIXES,
    NODOS_READ_ONLY_PREFIXES,
    registerSharedFrontendAssets
} = require('../shared/nodosGatewayRoutesConfig');

console.log('[LOGISTICA] Configurando middleware...');

/**
 * ==========================================
 * CONFIGURACIÓN CORS — TOPOLOGÍA DE RED
 * ==========================================
 * 
 * INFRAESTRUCTURA:
 *   - El sistema LAMDA está desplegado detrás de un router TP-Link con DDNS habilitado.
 *   - Dominio externo oficial: lamda-logistica.tplinkdns.com
 *   - Puerto de salida público (Port Forwarding): 3005 -> IP local del host
 *   - El host (app.listen) DEBE mantenerse siempre en '0.0.0.0' para aceptar
 *     tráfico de todas las interfaces de red (LAN, Wi-Fi, WAN vía Port Forwarding).
 *     NUNCA regresar a 'localhost' o '127.0.0.1', ya que bloquearía el acceso externo.
 * 
 * ORÍGENES PERMITIDOS:
 *   - localhost:30XX  → Comunicación inter-módulos en el mismo host
 *   - 127.0.0.1:30XX  → Alias loopback para módulos locales
 *   - lamda-logistica.tplinkdns.com:3005 → Acceso externo vía DDNS (HTTP y HTTPS)
 *   - lamda-logistica.tplinkdns.com (sin puerto) → Fallback si el router redirige al 80
 * ==========================================
 */
const allowedOrigins = [
    // --- Módulos locales (inter-proceso en el mismo servidor) ---
    'http://localhost:3000',
    'http://localhost:3002',
    'http://localhost:3003',
    'http://localhost:3004',
    'http://localhost:3005',
    'http://localhost:5173',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:3002',
    'http://127.0.0.1:3003',
    'http://127.0.0.1:3004',
    'http://127.0.0.1:3005',
    'http://127.0.0.1:5173',
    // --- Acceso por IP local (dispositivos móviles en la misma red LAN) ---
    'http://192.168.1.178:3000',
    'http://192.168.1.178:3002',
    'http://192.168.1.178:3003',
    'http://192.168.1.178:3004',
    'http://192.168.1.178:3005',
    // --- Acceso externo seguro vía Cloudflare Tunnel (Dominio Oficial LAMDA) ---
    'https://lamdaser.com',
    'http://lamdaser.com',
    'https://www.lamdaser.com',
    'http://www.lamdaser.com',
    ...ALLOWED_PORTAL_B2B_ORIGINS,
    'https://logistica.lamdaser.com',
    'https://nube.lamdaser.com',
    'http://nube.lamdaser.com',
    'https://nube-prueba.lamdaser.com',
    'http://nube-prueba.lamdaser.com',
    'http://logistica.lamdaser.com',
    'https://tienda.lamdaser.com',
    'http://tienda.lamdaser.com',
    // --- Acceso externo vía DDNS (router TP-Link con Port Forwarding) ---
    'http://lamda-logistica.tplinkdns.com:3005',
    'https://lamda-logistica.tplinkdns.com:3005',
    'http://lamda-logistica.tplinkdns.com'
];

if (!allowedOrigins.includes(`http://localhost:${PORT}`)) {
    allowedOrigins.push(`http://localhost:${PORT}`);
}
if (!allowedOrigins.includes(`http://127.0.0.1:${PORT}`)) {
    allowedOrigins.push(`http://127.0.0.1:${PORT}`);
}

const corsOptions = {
    origin: function (origin, callback) {
        // Permitir requests sin origin (ej. apps móviles nativas, Postman, curl)
        if (
            !origin ||
            allowedOrigins.includes(origin) ||
            /^https?:\/\/(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|100\.\d+\.\d+\.\d+)(:\d+)?$/i.test(origin) ||
            /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/i.test(origin) ||
            /^https:\/\/[a-z0-9-]+\.pages\.dev$/i.test(origin) ||
            (process.env.LAMDA_MODO_LABORATORIO === 'true' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin))
        ) {
            callback(null, true);
        } else {
            console.warn(`[CORS] Origen denegado: ${origin}`);
            callback(new Error('CORS: origen no permitido'));
        }
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Lamda-Physical-Station', 'X-Lamda-Physical-Token', 'X-Lamda-Print-Token', 'X-Nodo-Gestor-Token', 'X-Nodo-Context-Slug', 'X-Portal-Token', 'X-Visitor-Id', 'X-Pool-Token', 'X-Lab-Cliente-Codigo', 'X-Estudio-Voz-Token'],
    credentials: true
};

app.use(cors(corsOptions));
app.options('/api/public/pool/*', cors(corsOptions));
console.log('[LOGISTICA] ✅ CORS configurado');

// CUIDADO: El Middleware json() debe ir DESPUÉS de los Proxys
// para evitar el Falso Silencioso en Peticiones POST donde el Proxy
// se queda infinito esperando un Body Stream que ya fue consumido.
// Middleware de logging personalizado
app.use((req, res, next) => {
    const timestamp = new Date().toISOString();
    console.log(`[LOGISTICA] ${timestamp} - ${req.method} ${req.path}`);
    next();
});

// Middleware de base de datos
app.use(dbMiddleware);

// 🔒 Candado Triple Anti-Doble Arranque (LAMDA_ROLE=GALPON_BRIDGE_ONLY -> HTTP 423 / HTTP 302)
app.use(galponBridgeRoleLockMiddleware);

// 🔐 Rutas Públicas de Autenticación Unificada (/login y /logout en Gateway 3005)
app.get('/login', (req, res) => {
    const redirectUrl = req.query.redirect || '/gw/3000/';
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    return res.status(200).send(renderLoginHtmlPage(redirectUrl));
});
app.post('/login', express.json(), express.urlencoded({ extended: true }), require('../usuarios/login').login);
app.all('/logout', (req, res) => {
    limpiarCookieSesionCloud(res);
    if (req.method === 'GET') {
        return res.redirect(302, '/login');
    }
    return res.json({ ok: true, message: 'Sesión cerrada correctamente' });
});

// Configurar archivos estáticos
const staticPath = path.join(__dirname);
const PAGINA_PUBLICA_DIST = path.join(__dirname, '../../pagina-publica-web/dist');
const fsPublico = require('fs');
const { registrarAccesoServidorSitio } = require('./controllers/cloudflareAnalyticsController');
const {
    META_VERIFICATION_PATH,
    META_VERIFICATION_CONTENT,
    HTML_PRIVACIDAD,
    HTML_ELIMINACION
} = require('../shared/lamdaLegalPages');
app.use((req, res, next) => {
    const host = (req.headers.host || '').toLowerCase();
    const recursosPublicos = ['/institucional.html', '/llms.txt', '/llms-full.txt', '/catalogo-publico.json', '/sitemap.xml', '/robots.txt'];
    if (recursosPublicos.includes(req.path)) {
        registrarAccesoServidorSitio(req, req.path);
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
        const cleanPath = (req.path || '/').replace(/\/+$/, '') || '/';
        const qIdx = (req.originalUrl || req.url || '').indexOf('?');
        const qs = qIdx !== -1 ? (req.originalUrl || req.url).slice(qIdx) : '';
        const esLabWeb = String(process.env.DB_NAME || '').trim().toLowerCase() === 'etiquetas_pruebas'
            || String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase() === 'true';

        if (cleanPath === '/mayorista') {
            const dest = (host === 'lamdaser.com' || host === 'www.lamdaser.com') ? '/' : '/institucional.html';
            return res.redirect(301, dest + qs);
        }
        if (cleanPath === META_VERIFICATION_PATH) {
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            return res.status(200).send(META_VERIFICATION_CONTENT);
        }
        if (cleanPath === '/privacidad') {
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('Cache-Control', 'public, max-age=300');
            return res.status(200).send(HTML_PRIVACIDAD);
        }
        if (cleanPath === '/eliminacion-datos') {
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('Cache-Control', 'public, max-age=300');
            return res.status(200).send(HTML_ELIMINACION);
        }
        const rutasMultipagina = {
            '/comprar': path.join(PAGINA_PUBLICA_DIST, 'comprar', 'index.html'),
            '/emprender': path.join(PAGINA_PUBLICA_DIST, 'emprender', 'index.html'),
            '/productores': path.join(PAGINA_PUBLICA_DIST, 'productores', 'index.html')
        };
        if (rutasMultipagina[cleanPath] && fsPublico.existsSync(rutasMultipagina[cleanPath])) {
            registrarAccesoServidorSitio(req, cleanPath);
            return res.sendFile(rutasMultipagina[cleanPath]);
        }
        if (esLabWeb && cleanPath === '/productores') {
            const { generarPaginaProductores } = require('../../scripts/sitio-web/pageProductores');
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            return res.status(200).send(generarPaginaProductores());
        }
        if (esLabWeb && cleanPath === '/institucional.html' && !fsPublico.existsSync(path.join(PAGINA_PUBLICA_DIST, 'web-assets', 'lamda-web.css'))) {
            const { generarPaginaMayorista } = require('../../scripts/sitio-web/pageMayorista');
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            return res.status(200).send(generarPaginaMayorista([], []));
        }
        if ((req.path || '').startsWith('/web-assets/')) {
            const assetsRoot = path.resolve(PAGINA_PUBLICA_DIST, 'web-assets');
            const srcAssetsRoot = path.resolve(__dirname, '../../pagina-publica-web/assets');
            const rel = req.path.slice('/web-assets/'.length);
            const targetFile = path.resolve(assetsRoot, rel);
            if (targetFile.startsWith(assetsRoot + path.sep) && fsPublico.existsSync(targetFile) && fsPublico.statSync(targetFile).isFile()) {
                return res.sendFile(targetFile);
            }
            if (esLabWeb && rel === 'lamda-web.css') {
                const { generarCssWeb } = require('../../scripts/sitio-web/assetsWeb');
                res.setHeader('Content-Type', 'text/css; charset=utf-8');
                return res.status(200).send(generarCssWeb());
            }
            if (esLabWeb && rel === 'lamda-web-core.js') {
                const { generarJsCoreWeb } = require('../../scripts/sitio-web/assetsWeb');
                res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
                return res.status(200).send(generarJsCoreWeb());
            }
            const fallbackFile = path.resolve(srcAssetsRoot, rel);
            if (fallbackFile.startsWith(srcAssetsRoot + path.sep) && fsPublico.existsSync(fallbackFile) && fsPublico.statSync(fallbackFile).isFile()) {
                return res.sendFile(fallbackFile);
            }
            return res.status(404).end();
        }
        const activosRaizWeb = new Set(['/logo_LAMDA.png', '/favicon.ico', '/favicon-48x48.png', '/favicon-96x96.png', '/favicon.png', '/icon-192.png']);
        if (activosRaizWeb.has(req.path)) {
            const localCandidate = path.join(staticPath, req.path.slice(1));
            const distCandidate = path.join(PAGINA_PUBLICA_DIST, req.path.slice(1));
            if (!fsPublico.existsSync(localCandidate) && fsPublico.existsSync(distCandidate)) {
                return res.sendFile(distCandidate);
            }
        }
    }

    if ((host === 'lamdaser.com' || host === 'www.lamdaser.com') && req.path === '/') {
        registrarAccesoServidorSitio(req, '/institucional.html');
        return res.sendFile(path.join(staticPath, 'institucional.html'));
    }
    next();
});

// Normalizar el alias estático PWA /lamda-manifest.json hacia la ruta pública homologada del manifest
// sin abrir ninguna ruta privada ni tocar lamdaCloudAuthGuard.js.
app.use((req, res, next) => {
    if ((req.method === 'GET' || req.method === 'HEAD') && req.path === '/lamda-manifest.json') {
        const qIdx = (req.originalUrl || req.url || '').indexOf('?');
        const qs = qIdx !== -1 ? (req.originalUrl || req.url).slice(qIdx) : '';
        req.url = '/lamda-prueba-manifest.json' + qs;
        req.originalUrl = req.url;
    }
    next();
});

// Endpoints públicos de Pre-Alta Comercial B2B y Onboarding/Recuperación Segura desde portal.lamdaser.com
const b2bOnboardingPublicCtrl = require('./controllers/b2bOnboardingController');
app.get('/api/b2b/lookup-cuit/:cuit', b2bOnboardingPublicCtrl.lookupCuitAltaB2B);
app.get('/api/b2b/solicitud-alta-prefill/:token', b2bOnboardingPublicCtrl.obtenerPrefillAltaB2B);
app.get('/api/b2b/geocodificar', b2bOnboardingPublicCtrl.geocodificarAltaB2B);
app.get('/api/b2b/geocodificar-inverso', b2bOnboardingPublicCtrl.geocodificarInversoAltaB2B);
app.post('/api/b2b/solicitud-alta-prospecto', express.json({ limit: '16kb' }), b2bOnboardingPublicCtrl.recibirSolicitudAltaProspecto);
app.get('/api/b2b/validar-token', b2bOnboardingPublicCtrl.validarToken);
app.post('/api/b2b/completar-onboarding', express.json({ limit: '16kb' }), b2bOnboardingPublicCtrl.completarOnboarding);
app.post('/api/b2b/recuperar-clave/solicitar', express.json({ limit: '8kb' }), b2bOnboardingPublicCtrl.solicitarRecuperacionClave);
app.post('/api/b2b/recuperar-clave/verificar', express.json({ limit: '8kb' }), b2bOnboardingPublicCtrl.verificarOtpRecuperacionClave);
app.post('/api/b2b/recuperar-clave/confirmar', express.json({ limit: '8kb' }), b2bOnboardingPublicCtrl.confirmarNuevaClaveRecuperacion);

// Endpoint público de consultas web (modal directo en lamdaser.com, outbox + OTP Meta WA + CRM + avisos internos async)
function responderErrorWebContacto(res, error) {
    const status = error.statusCode || 500;
    if (error.retryAfterSeconds) {
        res.setHeader('Retry-After', String(error.retryAfterSeconds));
    }
    const body = {
        success: false,
        message: error.message || 'No pudimos procesar tu consulta en este momento.'
    };
    if (error.code) body.code = error.code;
    if (error.fallback_sugerido) body.fallback_sugerido = true;
    if (error.retryAfterSeconds) body.retry_after_seconds = error.retryAfterSeconds;
    if (error.intentos_restantes !== undefined) body.intentos_restantes = error.intentos_restantes;
    return res.status(status).json(body);
}

app.post('/api/public/web-contacto', express.json({ limit: '12kb' }), async (req, res) => {
    try {
        const { registrarConsultaWebPublica, extraerIpRealCliente } = require('./services/webContactoPublicoService');
        const resultado = await registrarConsultaWebPublica({
            dbPool: req.db || require('./config/database').pool,
            payload: req.body || {},
            ipOrigen: extraerIpRealCliente(req),
            userAgent: req.headers['user-agent'] || ''
        });
        return res.status(201).json(resultado);
    } catch (error) {
        return responderErrorWebContacto(res, error);
    }
});

app.post('/api/public/web-contacto/iniciar-otp', express.json({ limit: '12kb' }), async (req, res) => {
    try {
        const { iniciarConsultaConOtp, extraerIpRealCliente } = require('./services/webContactoPublicoService');
        const resultado = await iniciarConsultaConOtp({
            dbPool: req.db || require('./config/database').pool,
            payload: req.body || {},
            ipOrigen: extraerIpRealCliente(req),
            userAgent: req.headers['user-agent'] || ''
        });
        return res.status(201).json(resultado);
    } catch (error) {
        return responderErrorWebContacto(res, error);
    }
});

app.post('/api/public/web-contacto/confirmar-otp', express.json({ limit: '4kb' }), async (req, res) => {
    try {
        const { confirmarOtpConsultaWeb } = require('./services/webContactoPublicoService');
        const resultado = await confirmarOtpConsultaWeb({
            dbPool: req.db || require('./config/database').pool,
            codigoConsulta: req.body?.codigo_consulta,
            codigo: req.body?.codigo
        });
        return res.status(200).json(resultado);
    } catch (error) {
        return responderErrorWebContacto(res, error);
    }
});

app.post('/api/public/web-contacto/reenviar-otp', express.json({ limit: '4kb' }), async (req, res) => {
    try {
        const { reenviarOtpConsultaWeb, extraerIpRealCliente } = require('./services/webContactoPublicoService');
        const resultado = await reenviarOtpConsultaWeb({
            dbPool: req.db || require('./config/database').pool,
            codigoConsulta: req.body?.codigo_consulta,
            ipOrigen: extraerIpRealCliente(req)
        });
        return res.status(200).json(resultado);
    } catch (error) {
        return responderErrorWebContacto(res, error);
    }
});

// 🛡️ Escudo Unificado de Autenticación Cloud 24/7 (Cookie HttpOnly lamda_cloud_jwt + Bearer)
// Protege /pages/*, /gw/3000..3004 y /api/* salvo la lista blanca pública
app.use(lamdaCloudAuthGuard);

// 🌐 Fallback por Referer para Sub-Rutas Relativas a la Raíz bajo /gw/3000..3004
// Si una página servida desde /gw/300X/... solicita /js/..., /css/..., /facturacion/... o /api/...
// sin prefijo /gw/300X, se reescribe hacia el Gateway correspondiente antes de los estáticos de 3005.
const fs = require('fs');
function resolvePageCanonicalRoute(reqPath, qs) {
    const m = /^(?:\/gw\/(300[0234]))?\/pages\/([^/?#]+\.html)$/i.exec(reqPath || '');
    if (!m) return null;
    const fileName = m[2];
    if (fs.existsSync(path.join(staticPath, 'pages', fileName))) {
        return { owner: '3005', canonicalPath: `/pages/${fileName}`, url: `/pages/${fileName}${qs || ''}` };
    }
    const moduleDirs = [
        { gw: '3000', dir: path.join(__dirname, '../app-etiquetas/pages') },
        { gw: '3002', dir: path.join(__dirname, '../produccion/pages') },
        { gw: '3003', dir: path.join(__dirname, '../presupuestos/pages') },
        { gw: '3004', dir: path.join(__dirname, '../facturacion/pages') }
    ];
    for (const mod of moduleDirs) {
        if (fs.existsSync(path.join(mod.dir, fileName))) {
            return { owner: mod.gw, canonicalPath: `/gw/${mod.gw}/pages/${fileName}`, url: `/gw/${mod.gw}/pages/${fileName}${qs || ''}` };
        }
    }
    return null;
}

app.use((req, res, next) => {
    const reqPath = req.path || '/';
    const qIdx = (req.originalUrl || req.url || '').indexOf('?');
    const qs = qIdx !== -1 ? (req.originalUrl || req.url).slice(qIdx) : '';

    if (req.method === 'GET' || req.method === 'HEAD') {
        const pageRoute = resolvePageCanonicalRoute(reqPath, qs);
        if (pageRoute) {
            if (reqPath !== pageRoute.canonicalPath) {
                return res.redirect(302, pageRoute.url);
            }
            return next();
        }
    }

    if (reqPath.startsWith('/gw/300')) return next();
    const referer = String(req.headers.referer || req.headers.referrer || '');
    const gwMatch = /\/gw\/(300[0234])(\/|$)/i.exec(referer);
    if (!gwMatch) return next();
    const gwPort = gwMatch[1];
    if (
        reqPath.startsWith('/api/logistica') ||
        reqPath.startsWith('/api/bunker') ||
        reqPath.startsWith('/api/b2b') ||
        reqPath.startsWith('/api/system') ||
        reqPath.startsWith('/api/presupuestos') ||
        reqPath.startsWith('/api/supabase') ||
        reqPath.startsWith('/api/produccion') ||
        reqPath.startsWith('/api/tiempos') ||
        reqPath.startsWith('/api/facturacion') ||
        reqPath.startsWith('/centro-nodos') ||
        reqPath.startsWith('/clientes-nodos') ||
        reqPath.startsWith('/deposito-nodos') ||
        reqPath.startsWith('/liquidacion-nodos') ||
        reqPath.startsWith('/tienda') ||
        reqPath.startsWith('/gestor') ||
        reqPath.startsWith('/seguimiento') ||
        reqPath.startsWith('/img/nodos') ||
        reqPath.startsWith('/media/nodos') ||
        reqPath === '/lamda-cloud-runtime.js' ||
        reqPath.startsWith('/shared/') ||
        reqPath === '/lamda-manifest.json' ||
        reqPath === '/lamda-prueba-manifest.json' ||
        reqPath === '/lamda-prueba-sw.js' ||
        reqPath === '/sw-nodo-pwa.js' ||
        reqPath === '/vendor/jsQR.js' ||
        reqPath === '/env-config.js' ||
        reqPath === '/login' ||
        reqPath === '/logout' ||
        reqPath === '/health' ||
        reqPath.startsWith('/mobile') ||
        reqPath === '/estudio-voz' ||
        reqPath === '/pool-carga-mixta-demo' ||
        reqPath === '/institucional.html' ||
        reqPath === '/catalogo-publico.json'
    ) {
        return next();
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && /^\/(js|css)\//i.test(reqPath)) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        return res.redirect(307, `/gw/${gwPort}${req.originalUrl || req.url}`);
    }
    req.url = `/gw/${gwPort}${req.url}`;
    req.originalUrl = `/gw/${gwPort}${req.originalUrl || req.url}`;
    return next();
});

// 🧭 Normalización de barra final y entradas de módulos bajo Gateway Unificado (/gw/3000..3004 y /presupuestos)
// Evita que el navegador cargue /gw/3000 sin barra final (lo cual resolvería css/style.css hacia /gw/css/style.css -> 404).
app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const p = req.path || '';
    const qIdx = (req.originalUrl || req.url || '').indexOf('?');
    const qs = qIdx !== -1 ? (req.originalUrl || req.url).slice(qIdx) : '';

    if (/^\/gw\/3000$/i.test(p)) {
        return res.redirect(302, '/gw/3000/' + qs);
    }
    if (/^\/gw\/3002\/?$/i.test(p)) {
        return res.redirect(302, '/gw/3002/pages/produccion.html' + qs);
    }
    if (/^(\/gw\/3003|\/presupuestos)\/?$/i.test(p)) {
        return res.redirect(302, '/gw/3003/pages/presupuestos.html' + qs);
    }
    if (/^\/gw\/3004\/?$/i.test(p)) {
        return res.redirect(302, '/gw/3004/pages/facturas.html' + qs);
    }
    // Resguardo defensivo: si algún recurso relativo se pidió bajo /gw/(css|js|img|pages|documentos)/...,
    // reescribirlo hacia /gw/3000/...
    const orphanGwAsset = /^\/gw\/(css|js|img|pages|documentos|favicon\.ico)(\/.*|$)/i.exec(p);
    if (orphanGwAsset) {
        req.url = '/gw/3000/' + orphanGwAsset[1] + (orphanGwAsset[2] || '') + qs;
        req.originalUrl = req.url;
    }
    next();
});

// 🌐 GATEWAY UNIFICADO CLOUD 24/7 (/gw/3000, /gw/3002, /gw/3003, /gw/3004)
[
    { prefix: '/gw/3000', target: process.env.ETIQUETAS_PROXY_TARGET || 'http://127.0.0.1:3000', name: 'Etiquetas (3000)' },
    { prefix: '/gw/3002', target: 'http://127.0.0.1:3002', name: 'Producción (3002)' },
    { prefix: '/gw/3003', target: 'http://127.0.0.1:3003', name: 'Presupuestos (3003)' },
    { prefix: '/gw/3004', target: 'http://127.0.0.1:3004', name: 'Facturación (3004)' }
].forEach(({ prefix, target, name }) => {
    app.use(prefix, createProxyMiddleware({
        target,
        changeOrigin: true,
        ws: true,
        pathRewrite: (pathUrl) => pathUrl.replace(new RegExp('^' + prefix), '') || '/',
        on: {
            proxyRes: (proxyRes, req) => {
                const reqPath = String(req?.path || req?.url || '');
                const ctype = String(proxyRes.headers['content-type'] || '').toLowerCase();
                if (reqPath === '/' || reqPath === '' || /\.(html?|js|css)(\?.*)?$/i.test(reqPath) || ctype.includes('text/html') || ctype.includes('javascript')) {
                    delete proxyRes.headers['etag'];
                    delete proxyRes.headers['last-modified'];
                    proxyRes.headers['cache-control'] = 'no-store, no-cache, must-revalidate, proxy-revalidate';
                    proxyRes.headers['pragma'] = 'no-cache';
                    proxyRes.headers['expires'] = '0';
                }
            },
            error: (err, req, res) => {
                console.error(`[LOGISTICA-GW] ❌ Error en Gateway ${name}:`, err.message);
                if (!res.headersSent) {
                    res.status(503).json({ error: `Módulo ${name} fuera de línea.` });
                }
            }
        }
    }));
});
registerSharedFrontendAssets(app);
app.use(express.static(staticPath));
app.use('/pages', express.static(path.join(staticPath, 'pages')));
app.use('/js', express.static(path.join(staticPath, 'js')));
app.use('/css', express.static(path.join(staticPath, 'css')));
app.use('/img', express.static(path.join(staticPath, 'img')));

// 🧪 SOLO en Modo Laboratorio: servir el build compilado de b2b-portal (/portal-lab y /pool/*) desde :3005
// para poder probar vistas de Cliente B2B, Prospecto, Productor y Transporte tanto en PC como en celular
// sin requerir consola adicional en :5173. En Producción (etiquetas) este bloque no se activa.
const esModoLabApp = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').toLowerCase() === 'true'
    || String(process.env.DB_NAME || '').trim().toLowerCase() === 'etiquetas_pruebas';
const b2bDistDir = path.join(__dirname, '../../b2b-portal/dist');
const b2bDistIndex = path.join(b2bDistDir, 'index.html');
if (esModoLabApp && fs.existsSync(b2bDistIndex)) {
    app.use('/assets', express.static(path.join(b2bDistDir, 'assets'), { fallthrough: true }));
    app.get(['/isotipo_L_LAMDA.png', '/logo_LAMDA.png', '/favicon.png', '/apple-touch-icon.png', '/icons.svg'], (req, res, next) => {
        const relName = String(req.path || '').replace(/^\/+/, '');
        const assetFile = path.join(b2bDistDir, relName);
        if (relName && fs.existsSync(assetFile)) return res.sendFile(assetFile);
        return next();
    });
    const servirPortalLabHtml = (_req, res) => {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        return res.sendFile(b2bDistIndex);
    };
    app.get([
        '/portal-lab',
        '/portal-lab/*',
        '/pool/productor/:token',
        '/pool/transporte/:token',
        '/pool/campana/:slug',
        '/pool/orden/:token'
    ], servirPortalLabHtml);
    console.log('[LOGISTICA] 🧪 Portal B2B Laboratorio embebido disponible en /portal-lab y /pool/* (:3005)');
}
// Guard solo-Laboratorio para prototipo visual aislado de Carga Mixta (Pueblo Viejo SRL)
app.get(['/pool-carga-mixta-demo', '/mobile/pool-carga-mixta-demo.html'], (req, res, next) => {
    const isLabDemo = String(process.env.MODO_LABORATORIO || process.env.LAMDA_MODO_LABORATORIO || '').toLowerCase() === 'true'
        || String(process.env.DB_NAME || '').trim().toLowerCase() === 'etiquetas_pruebas';
    if (!isLabDemo) {
        return res.status(404).send('No disponible fuera de Modo Laboratorio.');
    }
    if (req.path === '/pool-carga-mixta-demo') {
        const qIdx = (req.originalUrl || '').indexOf('?');
        const qs = qIdx !== -1 ? req.originalUrl.slice(qIdx) : '';
        return res.redirect(302, '/mobile/pool-carga-mixta-demo.html' + qs);
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    return next();
});
app.get(['/mobile', '/mobile/', '/mobile/index.html'], (req, res, next) => {
    const isLab = String(process.env.MODO_LABORATORIO).toLowerCase() === 'true' || process.env.DB_NAME === 'etiquetas_pruebas';
    if (!isLab) return next();
    return res.redirect('/mobile/home.html');
});
app.get('/mobile/manifest.json', (req, res, next) => {
    const isLab = String(process.env.MODO_LABORATORIO || process.env.LAMDA_MODO_LABORATORIO || '').toLowerCase() === 'true' || process.env.DB_NAME === 'etiquetas_pruebas';
    const flagNube = String(process.env.LAMDA_MODO_PRUEBA_NUBE || '').trim().toLowerCase();
    const flagRedirect = String(process.env.SAFE_DELIVERY_REDIRECT || '').trim().toLowerCase();
    const host = String(req.headers.host || '').toLowerCase();
    const isPruebaNube = flagNube === 'true' || flagNube === '1' || flagRedirect === 'true' || flagRedirect === '1' || host.includes('nube-prueba');
    if (!isLab && !isPruebaNube) return next();
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({
        id: '/mobile/?app=lamda-movil-prueba',
        name: 'LAMDA Móvil Prueba',
        short_name: 'LAMDA Móvil Prueba',
        description: 'Entorno de Prueba y Desarrollo — LAMDA Móvil (Escala de Grises)',
        start_url: '/mobile/home.html',
        scope: '/mobile/',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#e4e4e7',
        theme_color: '#52525b',
        icons: [
            { src: '/mobile/icon-lab-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
            { src: '/mobile/icon-lab-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
            { src: '/mobile/apple-touch-icon-lab.png', sizes: '180x180', type: 'image/png', purpose: 'any' }
        ]
    });
});
app.use('/mobile', express.static(path.join(staticPath, 'public/mobile'), {
    etag: false,
    lastModified: false,
    setHeaders: (res) => {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
        res.setHeader('CDN-Cache-Control', 'no-store');
    }
}));

console.log('[LOGISTICA] 📁 Archivos estáticos configurados desde:', staticPath);

// ==========================================
// 🛡️ REVERSE PROXIES (Microservicios)
// ==========================================
console.log('[LOGISTICA] 🔗 Inicializando Reverse Proxies para Integraciones Cruzadas...');

// Proxy para la interfaz de Usuario (HTML/CSS) de Presupuestos
app.use('/presupuestos', createProxyMiddleware({
    target: 'http://127.0.0.1:3003',
    changeOrigin: true,
    pathRewrite: {
        '^/presupuestos': '', // Remueve /presupuestos cuando llega al 3003
    },
    on: {
        error: (err, req, res) => {
            console.error('[LOGISTICA] ❌ Error en Proxy de Presupuestos (UI):', err.message);
            if (!res.headersSent) res.status(503).send('Módulo de presupuestos fuera de línea.');
        }
    }
}));

// Proxy para las transacciones API de Presupuestos
app.use('/api/presupuestos', createProxyMiddleware({
    target: 'http://127.0.0.1:3003',
    changeOrigin: true,
    pathRewrite: (path, req) => {
        // Restauramos el prefijo que Express elimina para que enganche al router del 3003
        return '/api/presupuestos' + req.url; 
    },
    on: {
        error: (err, req, res) => {
            console.error('[LOGISTICA] ❌ Error en Proxy de Presupuestos (API):', err.message);
            if (!res.headersSent) res.status(503).json({ error: 'Módulo de presupuestos fuera de línea.' });
        }
    }
}));

const PRODUCCION_PROXY_TARGET = String(process.env.PRODUCCION_PROXY_TARGET || 'http://127.0.0.1:3002').replace(/\/+$/, '');

function reenviarHostPublicoProxyNodos(proxyReq, req) {
    const fwdHost = req.headers['x-forwarded-host'] || req.headers.host;
    if (fwdHost && !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(String(fwdHost).trim())) {
        proxyReq.setHeader('x-forwarded-host', fwdHost);
    }
}

// Proxy hacia el módulo de Producción (target configurable para tests de Gateway)
// Proxy para las transacciones API de Supabase (puerto 3002)
app.use('/api/supabase', createProxyMiddleware({
    target: PRODUCCION_PROXY_TARGET,
    changeOrigin: true,
    pathRewrite: (path, req) => {
        return '/api/supabase' + req.url; 
    },
    on: {
        error: (err, req, res) => {
            console.error('[LOGISTICA] ❌ Error en Proxy de Supabase (API):', err.message);
            if (!res.headersSent) res.status(503).json({ error: 'Módulo de producción/Supabase fuera de línea.' });
        }
    }
}));

// Proxy para las transacciones API de Producción (puerto 3002)
app.use('/api/produccion', createProxyMiddleware({
    target: PRODUCCION_PROXY_TARGET,
    changeOrigin: true,
    xfwd: true,
    pathRewrite: (path, req) => {
        return '/api/produccion' + req.url; 
    },
    on: {
        proxyReq: reenviarHostPublicoProxyNodos,
        error: (err, req, res) => {
            console.error('[LOGISTICA] ❌ Error en Proxy de Producción (API):', err.message);
            if (!res.headersSent) res.status(503).json({ error: 'Módulo de producción fuera de línea.' });
        }
    }
}));

// Alias espejo para Admin de Imágenes Base Elementales Nodos (:3002)
app.use('/api/nodos/admin/imagenes-base', createProxyMiddleware({
    target: PRODUCCION_PROXY_TARGET,
    changeOrigin: true,
    pathRewrite: (_p, req) => '/api/produccion/nodos/admin/imagenes-base' + (req.url === '/' ? '' : req.url),
    on: {
        error: (err, _req, res) => {
            console.error('[LOGISTICA] ❌ Error en Proxy Imágenes Base Nodos:', err.message);
            if (!res.headersSent) res.status(503).json({ ok: false, error: 'Módulo de imágenes base Nodos fuera de línea.' });
        }
    }
}));

// Proxy para vistas móviles y operativas de Nodos (puerto 3002)
NODOS_PROXY_PREFIXES.forEach((nodoPrefix) => {
    app.use(nodoPrefix, (req, res, next) => {
        if (NODOS_READ_ONLY_PREFIXES.includes(nodoPrefix) && req.method !== 'GET' && req.method !== 'HEAD') {
            return res.status(405).end();
        }
        return next();
    }, createProxyMiddleware({
        target: PRODUCCION_PROXY_TARGET,
        changeOrigin: true,
        xfwd: true,
        pathRewrite: (pathUrl, req) => {
            if (req.url === '/') return nodoPrefix;
            if (req.url.startsWith('/?')) return nodoPrefix + req.url.slice(1);
            return nodoPrefix + req.url;
        },
        on: {
            proxyReq: reenviarHostPublicoProxyNodos,
            error: (err, req, res) => {
                console.error(`[LOGISTICA] ❌ Error en Proxy de Nodos (${nodoPrefix}):`, err.message);
                if (!res.headersSent) res.status(503).send('Módulo de Nodos Barriales fuera de línea.');
            }
        }
    }));
});

// Proxy para las transacciones API de Tiempos y Métricas de Producción (puerto 3002)
app.use('/api/tiempos', createProxyMiddleware({
    target: PRODUCCION_PROXY_TARGET,
    changeOrigin: true,
    pathRewrite: (path, req) => {
        return '/api/tiempos' + req.url; 
    },
    on: {
        error: (err, req, res) => {
            console.error('[LOGISTICA] ❌ Error en Proxy de Tiempos (API):', err.message);
            if (!res.headersSent) res.status(503).json({ error: 'Módulo de tiempos fuera de línea.' });
        }
    }
}));


// Proxy para las transacciones API de Facturación (puerto 3004)
app.use('/api/facturacion', createProxyMiddleware({
    target: 'http://127.0.0.1:3004',
    changeOrigin: true,
    pathRewrite: (path, req) => {
        return '/facturacion' + req.url; 
    },
    on: {
        error: (err, req, res) => {
            console.error('[LOGISTICA] ❌ Error en Proxy de Facturación (API):', err.message);
            if (!res.headersSent) res.status(503).json({ error: 'Módulo de facturación fuera de línea.' });
        }
    }
}));
// ==========================================

// Middleware básico (Parseo de Body para RUTAS NATIVAS de Logística)
// Se inyecta aquí para no interferir con el parseo en crudo del Proxy.


app.use(express.json({ limit: '200mb' }));
app.use(express.urlencoded({ extended: true, limit: '200mb' }));

// 🛡️ Runtime Cloud 24/7 + Banner Modo Laboratorio + Bandeja Zebra
const { attachLamdaCloudRuntime } = require('../shared/lamdaCloudRuntime');
attachLamdaCloudRuntime(app, PORT);

// Ruta raíz - en Dominio Único Cloud lleva a la Página Principal (/gw/3000/); en puerto local 3005 abre el dashboard de Logística
app.get('/', (req, res) => {
    const hostHeader = String(req.headers.host || '').toLowerCase();
    const isLocalDirect3005 = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(hostHeader) && !req.headers['x-forwarded-proto'] && !req.headers['cf-connecting-ip'];
    if (!isLocalDirect3005) {
        console.log('[LOGISTICA] Acceso a ruta raíz Cloud - redirigiendo a Página Principal (/gw/3000/)');
        return res.redirect(302, '/gw/3000/');
    }
    console.log('[LOGISTICA] Acceso a ruta raíz local (3005) - redirigiendo a dashboard');
    return res.redirect('/pages/dashboard.html');
});

// Solución dinámica para inyección de IP Pública en Frontend
app.get('/env-config.js', (req, res) => {
    res.type('.js');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.send(
        `window.PUBLIC_BASE_URL = window.location.origin;\n` +
        `window.B2B_PORTAL_URL = ${JSON.stringify(getPortalB2BUrl())};`
    );
});

// Rutas API
console.log('[LOGISTICA] Montando rutas API...');

// Disparador reactivo automático en 2do plano hacia Portal B2B ante cambios locales
const { createB2BAutoSyncMiddleware, triggerB2BSync, esModoLaboratorioOSinCredencialesB2B } = require('../actualizaPrecios/b2bAutoSyncTrigger');
app.use(createB2BAutoSyncMiddleware('logistica'));

// Rutas de Domicilios
app.use('/api/logistica/domicilios', require('./routes/domicilios'));
console.log('[LOGISTICA] ✅ Rutas de Domicilios montadas en /api/logistica/domicilios');

// Rutas públicas tokenizadas de Autogestión de Domicilio del Cliente
app.get('/mi-domicilio/:token', (req, res) => {
    const cleanToken = String(req.params.token || '').trim();
    if (!/^[a-z0-9_-]{8,80}$/i.test(cleanToken)) {
        return res.status(404).send('Enlace de domicilio inválido.');
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    return res.sendFile(path.join(staticPath, 'public', 'mi-domicilio.html'));
});
app.use('/api/public/domicilio', require('./routes/domicilioPublico'));
console.log('[LOGISTICA] ✅ Rutas públicas de Autogestión de Domicilios montadas en /mi-domicilio/:token y /api/public/domicilio');

// Rutas públicas tokenizadas de Pre-retiro / Check-in de Mercadería
app.get('/checkin-retiro/:hash', (req, res) => {
    const cleanHash = String(req.params.hash || '').trim();
    if (!/^[a-z0-9_-]{16,128}$/i.test(cleanHash)) {
        return res.status(404).send('Enlace de pre-retiro inválido.');
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    return res.sendFile(path.join(staticPath, 'public', 'checkin-retiro.html'));
});
app.use('/api/public/retiro', require('./routes/retiroPublico'));
console.log('[LOGISTICA] ✅ Rutas públicas de Pre-retiro montadas en /checkin-retiro/:hash y /api/public/retiro');

// Rutas de Rutas
app.use('/api/logistica/rutas', require('./routes/rutas'));
console.log('[LOGISTICA] ✅ Rutas de Rutas montadas en /api/logistica/rutas');

// Rutas Maestras de Reparto LAMDA (desacoplado de Contacto Calle)
app.use('/api/logistica/rutas-maestras', require('./routes/rutasMaestras'));
console.log('[LOGISTICA] ✅ Rutas de Rutas Maestras montadas en /api/logistica/rutas-maestras');

// Rutas de Configuración
app.use('/api/logistica/config', require('./routes/config'));
console.log('[LOGISTICA] ✅ Rutas de Configuración montadas en /api/logistica/config');

// Rutas de Artículos
app.use('/api/logistica/articulos', require('./routes/articulos'));
console.log('[LOGISTICA] ✅ Rutas de Artículos montadas en /api/logistica/articulos');

// Rutas del Búnker (Core Financiero)
app.use('/api/logistica/bunker', require('./routes/bunker'));
app.use('/api/bunker', require('./routes/bunker'));
console.log('[LOGISTICA] ✅ Rutas del Búnker montadas en /api/logistica/bunker y /api/bunker');

// Rutas de Clientes Búnker
app.use('/api/logistica/bunker/clientes', require('./routes/clientesBunker'));
console.log('[LOGISTICA] ✅ Rutas de Clientes Búnker montadas en /api/logistica/bunker/clientes');

// Rutas de Prospectos (CRM Preventa Calle y Depósito)
app.use('/api/logistica/prospectos', require('./routes/prospectos'));
console.log('[LOGISTICA] ✅ Rutas de Prospectos montadas en /api/logistica/prospectos');

// Rutas de Cuenta Corriente Búnker
app.use('/api/logistica/bunker/cuentas-corrientes', require('./routes/cuentaCorriente'));
console.log('[LOGISTICA] ✅ Rutas de Cuenta Corriente montadas en /api/logistica/bunker/cuentas-corrientes');


// Rutas del Diccionario ABM Búnker
app.use('/api/logistica/bunker-diccionario', require('./routes/bunkerDiccionario'));
console.log('[LOGISTICA] ✅ Rutas ABM de Diccionario montadas en /api/logistica/bunker-diccionario');

// Rutas de Taxonomía Búnker (Rubros/Subrubros)
app.use('/api/logistica/bunker-taxonomia', require('./routes/bunkerTaxonomia'));
console.log('[LOGISTICA] ✅ Rutas de Taxonomía montadas en /api/logistica/bunker-taxonomia');

// Rutas de Presupuestos
app.use('/api/logistica/presupuestos', require('./routes/presupuestos'));
console.log('[LOGISTICA] ✅ Rutas de Presupuestos montadas en /api/logistica/presupuestos');

// Rutas de Usuarios
app.use('/api/logistica/usuarios', require('./routes/usuarios'));
console.log('[LOGISTICA] ✅ Rutas de Usuarios montadas en /api/logistica/usuarios');

// Rutas de Móvil y Resolución QR Pública (sin exponer rutas privadas de móvil)
const movilRouter = require('./routes/movil');
app.use('/api/logistica/movil', movilRouter);
app.get('/api/logistica/public-qr-resolve/:token', movilRouter.resolverQrPublicoHandler);
console.log('[LOGISTICA] ✅ Rutas de Móvil y Resolución QR montadas');

// Rutas de Diagnóstico (desarrollo)
app.use('/api/logistica/diagnostico', require('./routes/diagnostico-secuencia'));
console.log('[LOGISTICA] ✅ Rutas de Diagnóstico montadas en /api/logistica/diagnostico');

// Rutas de Onboarding B2B
app.use('/api/logistica/b2b-onboarding', require('./routes/b2bOnboarding'));
app.use('/api/b2b', require('./routes/b2bOnboarding'));
console.log('[LOGISTICA] ✅ Rutas de Onboarding B2B montadas en /api/logistica/b2b-onboarding y /api/b2b');

// Rutas de Colaborador B2B (Exclusivo Matías)
app.use('/api/b2b/colaborador', require('./routes/b2bColaborador'));
app.use('/api/logistica/b2b-colaborador', require('./routes/b2bColaborador'));
console.log('[LOGISTICA] ✅ Rutas de Colaborador B2B montadas en /api/b2b/colaborador');

// Rutas de Telemetría Cloudflare & B2B
app.use('/api/logistica/telemetria', require('./routes/telemetria'));
console.log('[LOGISTICA] ✅ Rutas de Telemetría Cloudflare montadas en /api/logistica/telemetria');

// Rutas de Tratamientos e Inmunización (Retiros Fase 1 y 2)
app.use('/api/logistica/tratamientos', require('./routes/tratamientos'));
console.log('[LOGISTICA] ✅ Rutas de Tratamientos montadas en /api/logistica/tratamientos');

// Rutas de Auditorías de Rutas (Conciliación)
app.use('/api/logistica/auditorias', require('./routes/auditorias'));
console.log('[LOGISTICA] ✅ Rutas de Auditorías montadas en /api/logistica/auditorias');

// Rutas del Reservorio Cronológico Satelital
app.use('/api/logistica/reservorio', require('./routes/reservorioRoutes'));
console.log('[LOGISTICA] ✅ Rutas del Reservorio Satelital montadas en /api/logistica/reservorio');

// Rutas de Jerarquía y Subcategorías B2B
app.use('/api/logistica/b2b-jerarquia', require('./routes/b2bJerarquia'));
app.use('/api/bunker/portal-b2b-jerarquia', require('./routes/b2bJerarquia'));
console.log('[LOGISTICA] ✅ Rutas de Jerarquía B2B montadas en /api/logistica/b2b-jerarquia');

// Rutas de Pagos en Efectivo Ensobrados
app.use('/api/logistica/pagos-efectivo', require('./routes/pagosEfectivo'));
console.log('[LOGISTICA] ✅ Rutas de Pagos en Efectivo montadas en /api/logistica/pagos-efectivo');

// Rutas de Inspección Visual de Partidas / Fotos de Lotes B2B
app.use('/api/logistica/b2b-fotos-lotes', require('./routes/b2bFotosLotes'));
console.log('[LOGISTICA] ✅ Rutas de Fotos de Partidas B2B montadas en /api/logistica/b2b-fotos-lotes');

// Rutas del Módulo Pool Mayorista B2B (Torre de Control interna + Endpoints públicos multi-actor)
app.use('/api/logistica/pool', require('./routes/poolMayorista'));
app.use('/api/public/pool', require('./routes/poolPublico'));
console.log('[LOGISTICA] ✅ Rutas de Pool Mayorista B2B montadas en /api/logistica/pool y /api/public/pool');

// Rutas del Estudio de Voz LAMDA (Exclusivo Modo Laboratorio)
if (esModoLabApp) {
    const estudioVozRoutes = require('./routes/estudioVoz');
    app.use('/api/logistica/estudio-voz', estudioVozRoutes);
    app.get('/estudio-voz', (_req, res) => res.redirect(302, '/mobile/estudio-voz.html'));
    console.log('[LOGISTICA] 🎙️ Estudio de Voz (Modo Laboratorio) montado en /mobile/estudio-voz.html y /api/logistica/estudio-voz');
}


// Ruta de health check
app.get('/health', (req, res) => {
    console.log('[LOGISTICA] Health check del servidor');
    
    res.json({
        success: true,
        service: 'logistica-server',
        status: 'running',
        port: PORT,
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        memory: process.memoryUsage(),
        version: '1.0.0',
        database: {
            name: process.env.DB_NAME || 'etiquetas',
            host: process.env.DB_HOST || 'localhost'
        },
        features: {
            domicilios: true,   // ✅ Implementado
            rutas: true,        // ✅ Implementado
            movil: false,       // Pendiente
            tracking: false,    // Pendiente
            optimizacion: false // Pendiente
        },
        google_maps: {
            api_key_configured: !!process.env.GOOGLE_MAPS_API_KEY
        }
    });
});

// Middleware para rutas no encontradas
app.use('*', (req, res) => {
    console.log(`[LOGISTICA] ⚠️ Ruta no encontrada: ${req.method} ${req.originalUrl}`);
    
    res.status(404).json({
        success: false,
        error: 'Recurso no encontrado',
        path: req.originalUrl,
        method: req.method,
        service: 'logistica-server',
        timestamp: new Date().toISOString()
    });
});

// Middleware de manejo de errores (debe ir al final)
app.use((err, req, res, next) => {
    console.error('[LOGISTICA] ❌ Error no manejado:', err.message);
    console.error('[LOGISTICA] ❌ Stack:', err.stack);
    
    res.status(err.status || 500).json({
        success: false,
        error: err.message || 'Error interno del servidor',
        service: 'logistica-server',
        timestamp: new Date().toISOString()
    });
});

/**
 * ==========================================
 * INICIALIZACIÓN DEL SERVIDOR — BINDING DE RED
 * ==========================================
 * Host: '0.0.0.0' → Escucha en TODAS las interfaces de red del host.
 * Esto es OBLIGATORIO porque el sistema está detrás de un router TP-Link
 * con Port Forwarding (puerto 3005 → IP local del host) y DDNS habilitado
 * en el dominio: lamda-logistica.tplinkdns.com
 * 
 * ⚠️ NUNCA cambiar '0.0.0.0' por 'localhost' o '127.0.0.1'.
 *    Hacerlo bloquearía todo el tráfico externo (móviles, red LAN, WAN).
 * ==========================================
 */
const server = app.listen(PORT, '0.0.0.0', () => {
    console.log('[LOGISTICA] 🎉 ================================');
    console.log('[LOGISTICA] 🎉 SERVIDOR INICIADO EXITOSAMENTE');
    console.log('[LOGISTICA] 🎉 ================================');
    console.log(`[LOGISTICA] 🌐 URL Local: http://localhost:${PORT}`);
    console.log(`[LOGISTICA] 🏥 Health: http://localhost:${PORT}/health`);
    console.log(`[LOGISTICA] 📁 Archivos estáticos: ${staticPath}`);
    console.log('[LOGISTICA] 📊 Base de datos:', process.env.DB_NAME || 'etiquetas');
    console.log('[LOGISTICA] 🌍 Entorno:', process.env.NODE_ENV || 'production');
    console.log('[LOGISTICA] 🎉 ================================\n');

    // Asegurar regla de jerarquía Nivel 3 (marca) para Repostería -> Escurrida y preferencias UI
    (async () => {
        const { pool: logisticaDbPool } = require('./config/database');
        try {
            await logisticaDbPool.query(`
                CREATE TABLE IF NOT EXISTS public.bunker_preferencias_ui (
                    clave VARCHAR(100) PRIMARY KEY,
                    valor JSONB NOT NULL DEFAULT '{}'::jsonb,
                    updated_at TIMESTAMPTZ DEFAULT NOW()
                );
                DELETE FROM public.bunker_preferencias_ui WHERE clave IS NULL;
                DELETE FROM public.bunker_preferencias_ui a
                USING public.bunker_preferencias_ui b
                WHERE a.ctid < b.ctid AND a.clave = b.clave;
                ALTER TABLE public.bunker_preferencias_ui ALTER COLUMN clave SET NOT NULL;
                ALTER TABLE public.bunker_preferencias_ui ALTER COLUMN valor SET NOT NULL;
                DO $$
                BEGIN
                    IF NOT EXISTS (
                        SELECT 1 FROM pg_constraint
                        WHERE conrelid = 'public.bunker_preferencias_ui'::regclass
                          AND contype = 'p'
                    ) THEN
                        ALTER TABLE public.bunker_preferencias_ui
                        ADD CONSTRAINT bunker_preferencias_ui_pkey PRIMARY KEY (clave);
                    END IF;
                END $$;
                CREATE UNIQUE INDEX IF NOT EXISTS idx_bunker_preferencias_ui_clave_unq
                ON public.bunker_preferencias_ui (clave);
            `);
            await logisticaDbPool.query(`
                INSERT INTO public.bunker_portal_b2b_jerarquia (familia_id, articulo_principal, eje_nivel_3, updated_at, reglas_nivel_4, reglas_nivel_5)
                VALUES (31, 'Escurrida', 'marca', NOW(), '{}'::jsonb, '{}'::jsonb)
                ON CONFLICT (familia_id, articulo_principal) DO NOTHING;
            `);
            const { asegurarEsquemaEstadoSuspenso } = require('../shared/estadoComercialHelper');
            const resSusp = await asegurarEsquemaEstadoSuspenso(logisticaDbPool);
            console.log('[LOGISTICA] ✅ Columnas En Suspenso verificadas:', JSON.stringify(resSusp));
            const { asegurarEsquemaLotesEnvioCC } = require('./services/lotesEnvioSaldoService');
            const resLotes = await asegurarEsquemaLotesEnvioCC(logisticaDbPool);
            console.log('[LOGISTICA] ✅ Esquema Lotes Envío CC verificado:', JSON.stringify(resLotes));
            const { asegurarSyncNoProducidoPorLambda } = require('../shared/syncNoProducidoHelper');
            const resSyncNoProd = await asegurarSyncNoProducidoPorLambda(logisticaDbPool);
            console.log('[LOGISTICA] ✅ Sincronización no_producido_por_lambda verificada:', JSON.stringify(resSyncNoProd));
            const { asegurarEsquemaPoolMayorista } = require('./services/poolSchemaService');
            const resPoolSchema = await asegurarEsquemaPoolMayorista(logisticaDbPool);
            console.log('[LOGISTICA] ✅ Esquema Pool Mayorista B2B verificado:', JSON.stringify(resPoolSchema));
        } catch (err) {
            console.warn('[LOGISTICA] ⚠️ Aviso asegurando tablas/jerarquía inicial Búnker:', err.message);
        }

        if (!esModoLaboratorioOSinCredencialesB2B()) {
            console.log('⚡ [LOGISTICA-B2B] Programando sincronización catch-up inicial y ciclo de ingesta Portal B2B (Producción Titular)...');
            triggerB2BSync('pagosEfectivo', 'logistica:startup-catchup', 2000);
            triggerB2BSync('precios', 'logistica:startup-catchup', 3500);
            triggerB2BSync('pedidos', 'logistica:startup-catchup', 5500);
            triggerB2BSync('retiros', 'logistica:startup-catchup', 7000);
            triggerB2BSync('listas', 'logistica:startup-catchup', 9000);
            triggerB2BSync('politicas', 'logistica:startup-catchup', 11000);
            triggerB2BSync('ofertas', 'logistica:startup-catchup', 14000);
        }

        // Pulso liviano cada 15s en LOGISTICA (:3005) para detectar al instante pedidos nuevos,
        // confirmaciones de Standby, ediciones o cancelaciones del Portal B2B (sonda ~70ms si no hay cambios)
        const { revisarPedidosB2BRapido } = require('../actualizaPrecios/syncB2BPedidosRapido');
        setInterval(() => {
            try {
                if (esModoLaboratorioOSinCredencialesB2B()) return;
                revisarPedidosB2BRapido({ force: false, externalPool: logisticaDbPool }).catch(() => {});
            } catch (_) {}
        }, 15 * 1000);

        // Respaldo continuo cada 45s para ingestar sobres de efectivo y retiros del Portal B2B
        setInterval(() => {
            if (esModoLaboratorioOSinCredencialesB2B()) return;
            triggerB2BSync('pagosEfectivo', 'logistica:periodic-45s', 500);
            triggerB2BSync('retiros', 'logistica:periodic-45s', 2500);
        }, 45 * 1000);
    })();
});

// Manejo de errores del servidor
server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
        console.error(`[LOGISTICA] ❌ Puerto ${PORT} ya está en uso`);
        console.error('[LOGISTICA] ❌ Verifique que no haya otro proceso usando este puerto');
    } else {
        console.error('[LOGISTICA] ❌ Error del servidor:', error);
    }
    process.exit(1);
});

// Manejo de cierre graceful
process.on('SIGTERM', () => {
    console.log('[LOGISTICA] 🔄 Recibida señal SIGTERM, cerrando servidor...');
    try { require('./services/estudioVozService').detenerTunelMovil(); } catch (_) {}
    server.close(() => {
        console.log('[LOGISTICA] ✅ Servidor cerrado exitosamente');
        process.exit(0);
    });
});

process.on('SIGINT', () => {
    console.log('[LOGISTICA] 🔄 Recibida señal SIGINT (Ctrl+C), cerrando servidor...');
    try { require('./services/estudioVozService').detenerTunelMovil(); } catch (_) {}
    server.close(() => {
        console.log('[LOGISTICA] ✅ Servidor cerrado exitosamente');
        process.exit(0);
    });
});

// Manejo de errores no capturados
process.on('uncaughtException', (error) => {
    console.error('[LOGISTICA] ❌ Error no capturado:', error);
    process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('[LOGISTICA] ❌ Promesa rechazada no manejada:', reason);
    console.error('[LOGISTICA] ❌ En promesa:', promise);
});

module.exports = app;
