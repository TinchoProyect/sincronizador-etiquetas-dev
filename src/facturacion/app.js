/**
 * Servidor principal del módulo de Facturación
 * Sistema LAMDA - Facturación Electrónica AFIP
 * Puerto: 3004
 */

if (!globalThis.WebSocket) { try { globalThis.WebSocket = require('ws'); } catch (_) {} }
const path = require('path');
const { cargarEntornoFacturacion } = require('./config/loadEnv');
cargarEntornoFacturacion();
const express = require('express');
const cors = require('cors');

console.log('🚀 [FACTURACION] =====================================');
console.log('🚀 [FACTURACION] INICIANDO MÓDULO DE FACTURACIÓN');
console.log('🚀 [FACTURACION] Sistema LAMDA - Facturación Electrónica');
console.log('🚀 [FACTURACION] =====================================');

const app = express();
const PORT = process.env.FACTURACION_PORT || 3004;

// Importar configuraciones
const { dbMiddleware, verificarTablas } = require('./config/database');
const { validarConfiguracion, ENTORNO } = require('./config/afip');
const { infoTimezone } = require('./config/timezone');

// Importar rutas
const facturasRoutes = require('./routes/facturas');
const whatsappRoutes = require('./routes/whatsapp');
const cuentasBancariasRoutes = require('./routes/cuentasBancarias');
const capitalMercaderiaRoutes = require('./routes/capitalMercaderia');
const emailRoutes = require('./routes/email');
const whatsappService = require('./services/whatsappService');

console.log('🔧 [FACTURACION] Configurando middleware...');

/**
 * CONFIGURACIÓN CORS — TOPOLOGÍA DE RED
 * Dominio externo oficial: lamda-logistica.tplinkdns.com (DDNS TP-Link)
 * Puerto de salida público: 3005 (Port Forwarding en router)
 * Host binding: 0.0.0.0 (NUNCA cambiar a localhost, bloquearía acceso externo)
 */
const corsOptions = {
    origin: [
        'http://localhost:3000',  // Servidor principal de etiquetas
        'http://localhost:3002',  // Servidor de producción
        'http://localhost:3003',  // Servidor de presupuestos
        'http://localhost:3004',  // Este mismo servidor
        'http://localhost:3005',  // Servidor de logística
        // --- Acceso externo seguro vía Cloudflare Tunnel (Dominio Oficial LAMDA) ---
        'https://logistica.lamdaser.com',
        'https://nube.lamdaser.com',
        'http://nube.lamdaser.com',
        'http://logistica.lamdaser.com',
        // --- Acceso externo vía DDNS (router TP-Link con Port Forwarding) ---
        'http://lamda-logistica.tplinkdns.com:3005',
        'https://lamda-logistica.tplinkdns.com:3005',
        'http://lamda-logistica.tplinkdns.com'
    ],
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: true
};

app.use(cors(corsOptions));
console.log('✅ [FACTURACION] CORS configurado para orígenes:', corsOptions.origin);

// Middleware básico
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// 🛡️ Runtime Cloud 24/7 + Banner Modo Laboratorio + Bandeja Zebra
const { attachLamdaCloudRuntime } = require('../shared/lamdaCloudRuntime');
attachLamdaCloudRuntime(app, PORT);

// Middleware de base de datos
app.use(dbMiddleware);

// Configurar archivos estáticos (si se necesitan en el futuro)
const staticPath = path.join(__dirname);
app.get('/shared/api-safe-parser.js', (_req, res) => {
    res.sendFile(path.join(__dirname, '../shared/apiSafeParser.js'));
});
app.use(express.static(staticPath));
app.use('/pages', express.static(path.join(__dirname, 'pages')));

console.log('📁 [FACTURACION] Archivos estáticos configurados desde:', staticPath);
console.log('📁 [FACTURACION] Páginas HTML disponibles en: /pages');

// Ruta raíz - redirigir a página de facturas
app.get('/', (req, res) => {
    console.log('[FACTURACION] Acceso a ruta raíz - redirigiendo a página de facturas');
    res.redirect('/pages/facturas.html');
});

// Disparador reactivo automático en 2do plano hacia Portal B2B ante emisión de comprobantes
const { createB2BAutoSyncMiddleware } = require('../actualizaPrecios/b2bAutoSyncTrigger');
app.use(createB2BAutoSyncMiddleware('facturacion'));

// Montar rutas del módulo
app.use('/facturacion', facturasRoutes);
app.use('/facturacion/whatsapp', whatsappRoutes);
app.use('/facturacion/cuentas-bancarias', cuentasBancariasRoutes);
app.use('/facturacion/capital-mercaderia', capitalMercaderiaRoutes);
app.use('/facturacion/email', emailRoutes);
console.log('✅ [FACTURACION] Rutas montadas en /facturacion, /facturacion/whatsapp, /facturacion/cuentas-bancarias, /facturacion/capital-mercaderia y /facturacion/email');

// Proxy manual para actualizar destinatarios en el módulo de logística (puerto 3005)
const axios = require('axios');
app.patch('/api/logistica/bunker/clientes/:id/whatsapp-contacts', async (req, res) => {
    try {
        const { id } = req.params;
        console.log(`🔄 [FACTURACION-PROXY] Reenviando actualización de contactos del cliente ID ${id} a Logística...`);
        const targetUrl = `http://localhost:3005/api/logistica/bunker/clientes/${id}/whatsapp-contacts`;
        const response = await axios.patch(targetUrl, req.body);
        res.status(response.status).json(response.data);
    } catch (error) {
        console.error('❌ [FACTURACION-PROXY] Error al reenviar actualización a Logística:', error.message);
        if (error.response) {
            res.status(error.response.status).json(error.response.data);
        } else {
            res.status(500).json({ success: false, error: 'Servidor de logística no disponible' });
        }
    }
});

// Proxy para despacho de comprobante por WhatsApp desde Facturación / Cuentas Bancarias
app.post('/api/logistica/bunker/cuentas-corrientes/movimientos/:id/whatsapp', async (req, res) => {
    try {
        const { id } = req.params;
        console.log(`📱 [FACTURACION-PROXY] Despachando WhatsApp de comprobante movimiento CC ID ${id} vía Logística...`);
        const targetUrl = `http://localhost:3005/api/logistica/bunker/cuentas-corrientes/movimientos/${id}/whatsapp`;
        const response = await axios.post(targetUrl, req.body, { timeout: 95000 });
        res.status(response.status).json(response.data);
    } catch (error) {
        console.error('❌ [FACTURACION-PROXY] Error al despachar WhatsApp vía Logística:', error.message);
        if (error.response) {
            const st = [502, 503, 504].includes(error.response.status) ? (error.response.status === 504 ? 408 : 500) : error.response.status;
            const payload = (error.response.data && typeof error.response.data === 'object')
                ? error.response.data
                : { success: false, error: 'Error en proxy de WhatsApp', message: String(error.response.data || error.message) };
            return res.status(st).json(payload);
        }
        const esTimeout = error.code === 'ECONNABORTED' || /timeout/i.test(error.message || '');
        res.status(esTimeout ? 408 : 500).json({
            success: false,
            code: esTimeout ? 'WHATSAPP_TIMEOUT' : 'LOGISTICA_NO_DISPONIBLE',
            estado_entrega: esTimeout ? 'INCIERTO_TIMEOUT' : 'ERROR',
            error: esTimeout ? 'Tiempo de espera agotado' : (error.message || 'Servidor de logística no disponible'),
            message: esTimeout
                ? 'Entrega incierta (tiempo de espera agotado) — verificar en CRM WhatsApp antes de reenviar.'
                : (error.message || 'Servidor de logística no disponible')
        });
    }
});

// Proxy para despacho de comprobante por Email desde Facturación / Cuentas Bancarias
app.post('/api/logistica/bunker/cuentas-corrientes/movimientos/:id/email', async (req, res) => {
    try {
        const { id } = req.params;
        console.log(`✉️ [FACTURACION-PROXY] Despachando Email de comprobante movimiento CC ID ${id} vía Logística...`);
        const targetUrl = `http://localhost:3005/api/logistica/bunker/cuentas-corrientes/movimientos/${id}/email`;
        const response = await axios.post(targetUrl, req.body, { timeout: 45000 });
        res.status(response.status).json(response.data);
    } catch (error) {
        console.error('❌ [FACTURACION-PROXY] Error al despachar Email vía Logística:', error.message);
        if (error.response) {
            const st = [502, 503, 504].includes(error.response.status) ? (error.response.status === 504 ? 408 : 500) : error.response.status;
            const payload = (error.response.data && typeof error.response.data === 'object')
                ? error.response.data
                : { success: false, error: 'Error en proxy de Email', message: String(error.response.data || error.message) };
            return res.status(st).json(payload);
        }
        const esTimeout = error.code === 'ECONNABORTED' || /timeout/i.test(error.message || '');
        res.status(esTimeout ? 408 : 500).json({
            success: false,
            code: esTimeout ? 'EMAIL_TIMEOUT' : 'LOGISTICA_NO_DISPONIBLE',
            estado_entrega: esTimeout ? 'INCIERTO_TIMEOUT' : 'ERROR',
            error: error.message || 'Servidor de logística no disponible',
            message: error.message || 'Servidor de logística no disponible'
        });
    }
});

// Proxy para previsualización / descarga de comprobante PDF individual
app.get('/api/logistica/bunker/cuentas-corrientes/movimientos/:id/pdf', async (req, res) => {
    try {
        const { id } = req.params;
        const targetUrl = `http://localhost:3005/api/logistica/bunker/cuentas-corrientes/movimientos/${id}/pdf`;
        const response = await axios.get(targetUrl, { responseType: 'stream' });
        res.set(response.headers);
        response.data.pipe(res);
    } catch (error) {
        console.error('❌ [FACTURACION-PROXY] Error al obtener PDF vía Logística:', error.message);
        res.status(500).json({ success: false, error: 'No se pudo generar el comprobante PDF' });
    }
});

// Ruta de health check general
app.get('/health', (req, res) => {
    console.log('[FACTURACION] Health check del servidor');
    
    res.json({
        success: true,
        service: 'facturacion-server',
        status: 'running',
        port: PORT,
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        memory: process.memoryUsage(),
        version: '1.0.0',
        entorno: ENTORNO,
        features: {
            afip_wsaa: true,
            afip_wsfe: true,
            facturacion_interna: true,
            pdf_generation: true,
            logs_detallados: true
        }
    });
});

// Middleware para rutas no encontradas
app.use('*', (req, res) => {
    console.log(`⚠️ [FACTURACION] Ruta no encontrada: ${req.method} ${req.originalUrl}`);
    
    res.status(404).json({
        success: false,
        error: 'Recurso no encontrado',
        path: req.originalUrl,
        method: req.method,
        service: 'facturacion-server',
        timestamp: new Date().toISOString()
    });
});

// Middleware de manejo de errores global
app.use((err, req, res, next) => {
    console.error('❌ [FACTURACION] Error global:', err.message);
    console.error('❌ [FACTURACION] Stack:', err.stack);
    
    res.status(err.statusCode || 500).json({
        success: false,
        error: 'Error interno del servidor',
        message: err.message,
        timestamp: new Date().toISOString(),
        stack: process.env.NODE_ENV === 'development' ? err.stack : undefined
    });
});

/**
 * Inicializar servidor
 */
const inicializarServidor = async () => {
    try {
        console.log('🔧 [FACTURACION] =====================================');
        console.log('🔧 [FACTURACION] INICIALIZANDO SERVIDOR...');
        console.log('🔧 [FACTURACION] =====================================');
        
        // 1. Validar configuración de AFIP
        console.log('🔍 [FACTURACION] Validando configuración de AFIP...');
        const validacion = validarConfiguracion();
        
        if (!validacion.valida) {
            console.error('❌ [FACTURACION] Configuración de AFIP inválida');
            validacion.errores.forEach(error => console.error(`   - ${error}`));
            console.warn('⚠️ [FACTURACION] El servidor continuará, pero AFIP puede no funcionar');
        } else {
            console.log('✅ [FACTURACION] Configuración de AFIP válida');
        }
        
        // 2. Verificar tablas de base de datos
        console.log('🔍 [FACTURACION] Verificando tablas de base de datos...');
        const estadoTablas = await verificarTablas();
        
        if (!estadoTablas.todas_existen) {
            console.error('❌ [FACTURACION] Faltan tablas requeridas en la base de datos');
            console.error('❌ [FACTURACION] El módulo puede no funcionar correctamente');
        } else {
            console.log('✅ [FACTURACION] Todas las tablas requeridas existen');
        }

        // 2.1. Migración idempotente de precisión decimal para p_unit (NUMERIC(14,4)) en ítems B2C
        try {
            const { pool: factPool } = require('./config/database');
            const precRes = await factPool.query(`
                SELECT numeric_scale
                FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND table_name = 'factura_factura_items'
                  AND column_name = 'p_unit'
                LIMIT 1
            `);
            const scaleActual = precRes.rows[0] ? parseInt(precRes.rows[0].numeric_scale, 10) : null;
            if (scaleActual !== null && scaleActual < 4) {
                await factPool.query(`ALTER TABLE public.factura_factura_items ALTER COLUMN p_unit TYPE NUMERIC(14,4)`);
                console.log('✅ [FACTURACION] Migración aplicada: factura_factura_items.p_unit -> NUMERIC(14,4)');
            }
        } catch (migErr) {
            console.warn('⚠️ [FACTURACION] No se pudo verificar/migrar precisión de p_unit:', migErr.message);
        }
        
        // 3. Mostrar información de zona horaria
        console.log('🕒 [FACTURACION] Información de zona horaria:');
        const tzInfo = infoTimezone();
        console.log(`   - Timezone: ${tzInfo.timezone}`);
        console.log(`   - Offset: ${tzInfo.offset}`);
        console.log(`   - Timestamp: ${tzInfo.formatted}`);
        
        // 4. Iniciar servidor HTTP
        const server = app.listen(PORT, '0.0.0.0', () => {
            console.log('🎉 [FACTURACION] =====================================');
            console.log('🎉 [FACTURACION] SERVIDOR INICIADO EXITOSAMENTE');
            console.log('🎉 [FACTURACION] =====================================');
            console.log(`🌐 [FACTURACION] URL: http://localhost:${PORT}`);
            console.log(`📊 [FACTURACION] API: http://localhost:${PORT}/facturacion`);
            console.log(`🏥 [FACTURACION] Health: http://localhost:${PORT}/health`);
            console.log(`🌍 [FACTURACION] Entorno AFIP: ${ENTORNO}`);
            console.log(`📁 [FACTURACION] Directorio: ${__dirname}`);
            console.log('🔍 [FACTURACION] Logs de depuración: ACTIVADOS');
            console.log('📋 [FACTURACION] Características:');
            console.log('   ✅ Facturación Electrónica AFIP (WSAA/WSFE)');
            console.log('   ✅ Facturación Interna sin AFIP');
            console.log('   ✅ Generación de PDF con CAE/QR');
            console.log('   ✅ Conversión automática coma/punto');
            console.log('   ✅ Zona horaria Argentina');
            console.log('   ✅ Logs detallados en español');
            console.log('🎉 [FACTURACION] =====================================');
            console.log('🚀 [FACTURACION] LISTO PARA RECIBIR REQUESTS');
            console.log('🎉 [FACTURACION] =====================================');
            
            // Iniciar cliente de WhatsApp Web en segundo plano
            // En Linux/Cloud escalonamos 2.5s tras el arranque para no colisionar con el pico de CPU de `pm2 restart all`
            const delayWaMs = process.platform !== 'win32' ? 2500 : 0;
            console.log(`🔌 [FACTURACION] Inicializando cliente de WhatsApp${delayWaMs > 0 ? ` (escalonado ${delayWaMs}ms)` : ''}...`);
            if (delayWaMs > 0) {
                setTimeout(() => {
                    whatsappService.inicializarWhatsApp();
                }, delayWaMs);
            } else {
                whatsappService.inicializarWhatsApp();
            }
        });
        
        return server;
        
    } catch (error) {
        console.error('❌ [FACTURACION] =====================================');
        console.error('❌ [FACTURACION] ERROR FATAL AL INICIALIZAR SERVIDOR');
        console.error('❌ [FACTURACION] =====================================');
        console.error('❌ [FACTURACION] Error:', error.message);
        console.error('❌ [FACTURACION] Stack:', error.stack);
        console.error('❌ [FACTURACION] =====================================');
        process.exit(1);
    }
};

// Ejecutar inicialización
console.log('🚀 [FACTURACION] Ejecutando inicialización del servidor...');
inicializarServidor().then(server => {
    
    // Manejo de errores del servidor
    server.on('error', (error) => {
        if (error.code === 'EADDRINUSE') {
            console.error(`❌ [FACTURACION] Puerto ${PORT} ya está en uso`);
            console.error('❌ [FACTURACION] Verifique que no haya otro proceso usando este puerto');
        } else {
            console.error('❌ [FACTURACION] Error del servidor:', error.message);
        }
        process.exit(1);
    });
    
    // Manejo de cierre graceful
    const gracefulShutdown = async (signal) => {
        console.log(`🔄 [FACTURACION] Recibida señal ${signal}, iniciando apagado graceful...`);
        try {
            await whatsappService.shutdown();
        } catch (err) {
            console.error('❌ [FACTURACION] Error durante el apagado del servicio de WhatsApp:', err.message);
        }
        server.close(() => {
            console.log('✅ [FACTURACION] Servidor HTTP cerrado exitosamente');
            process.exit(0);
        });
    };

    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
    
}).catch(error => {
    console.error('❌ [FACTURACION] Error fatal al inicializar:', error.message);
    process.exit(1);
});

// Manejo de errores no capturados
process.on('uncaughtException', (error) => {
    console.error('❌ [FACTURACION] Error no capturado:', error.message);
    console.error('❌ [FACTURACION] Stack:', error.stack);
    process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('❌ [FACTURACION] Promesa rechazada no manejada:', reason);
    console.error('❌ [FACTURACION] En promesa:', promise);
});

module.exports = app;
