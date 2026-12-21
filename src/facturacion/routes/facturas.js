/**
 * Rutas del módulo de facturación
 */

const express = require('express');
const router = express.Router();

console.log('🔍 [FACTURACION-ROUTES] Configurando rutas...');

// Importar controladores
const facturasController = require('../controllers/facturas');
const afipController = require('../controllers/afip');

// Importar middleware
const { requestLogger, errorHandler } = require('../middleware/auth');
const { validarCrearFactura, validarEmitirFactura } = require('../middleware/validation');

// Aplicar logger a todas las rutas
router.use(requestLogger);

// ===== RUTA DE CONFIGURACIÓN DE EMPRESA =====

/**
 * @route GET /facturacion/company-config
 * @desc Obtener datos de configuración de la empresa (CUIT, dirección, banco, etc)
 * @access Privado
 */
router.get('/company-config', (req, res) => {
    console.log('🔍 [FACTURACION-ROUTES] GET /company-config');
    const { COMPANY_CONFIG } = require('../config/company');
    res.json({
        success: true,
        data: COMPANY_CONFIG
    });
});

// ===== RUTAS DE FACTURAS =====

/**
 * @route POST /facturacion/facturas
 * @desc Crear borrador de factura
 * @access Privado
 */
router.post('/facturas', validarCrearFactura, facturasController.crearFactura);

/**
 * @route PUT /facturacion/facturas/:id
 * @desc Actualizar borrador de factura
 * @access Privado
 */
router.put('/facturas/:id', facturasController.actualizarFactura);

/**
 * @route POST /facturacion/facturas/:id/emitir
 * @desc Emitir factura (AFIP o interna)
 * @access Privado
 */
router.post('/facturas/:id/emitir', validarEmitirFactura, facturasController.emitirFactura);

/**
 * @route POST /facturacion/facturas/:id/diferir
 * @desc Pasar factura borrador a facturación diferida (descuenta stock y debita en CC)
 * @access Privado
 */
router.post('/facturas/:id/diferir', facturasController.diferirFactura);

/**
 * @route POST /facturacion/facturas/diferir-lote
 * @desc Pasar lote de borradores a facturación diferida
 * @access Privado
 */
router.post('/facturas/diferir-lote', facturasController.diferirLoteFacturas);

/**
 * @route POST /facturacion/facturas/:id/revertir-diferida
 * @desc Revertir factura diferida a borrador (restablece stock y anula débito en CC)
 * @access Privado
 */
router.post('/facturas/:id/revertir-diferida', facturasController.revertirDiferidaFactura);

/**
 * @route POST /facturacion/facturas/:id/anular
 * @desc Anular factura y generar/emitir Nota de Crédito espejo
 * @access Privado
 */
router.post('/facturas/:id/anular', facturasController.anularFactura);

/**
 * @route POST /facturacion/facturas/:id/marcar-enviado
 * @desc Marcar factura como enviada/notificada
 * @access Privado
 */
router.post('/facturas/:id/marcar-enviado', facturasController.marcarEnviado);

/**
 * @route POST /facturacion/facturas/:id/desmarcar-enviado
 * @desc Desmarcar factura como enviada (volver a pendiente)
 * @access Privado
 */
router.post('/facturas/:id/desmarcar-enviado', facturasController.desmarcarEnviado);

/**
 * @route POST /facturacion/facturas/marcar-enviado-lote
 * @desc Marcar lote de facturas como enviadas/notificadas
 * @access Privado
 */
router.post('/facturas/marcar-enviado-lote', facturasController.marcarEnviadoLote);

/**
 * @route DELETE /facturacion/facturas/:id
 * @desc Eliminar borrador de factura (rechazado si tiene CAE)
 * @access Privado
 */
router.delete('/facturas/:id', facturasController.eliminarBorrador);

/**
 * @route POST /facturacion/facturas/:id/cambiar-circuito
 * @desc Mover borrador entre circuito Oficial (ARCA) e Interno (Presupuesto Aprobado)
 * @access Privado
 */
router.post('/facturas/:id/cambiar-circuito', facturasController.cambiarCircuito);

/**
 * @route GET /facturacion/facturas/:id
 * @desc Obtener factura por ID
 * @access Privado
 */
router.get('/facturas/:id', facturasController.obtenerFactura);

/**
 * @route GET /facturacion/facturas/heredadas/:presupuestoId
 * @desc Obtener factura heredada por ID de presupuesto
 * @access Privado
 */
router.get('/facturas/heredadas/:presupuestoId', facturasController.obtenerFacturaHeredada);

/**
 * @route GET /facturacion/facturas
 * @desc Listar facturas con filtros
 * @access Privado
 */
router.get('/facturas', facturasController.listarFacturas);

/**
 * @route POST /facturacion/facturas/:id/pdf
 * @desc Generar PDF de factura
 * @access Privado
 */
router.get('/facturas/:id/pdf', facturasController.generarPDF);
router.post('/facturas/:id/pdf', facturasController.generarPDF);

/**
 * @route GET /facturacion/facturas/:id/trazabilidad-financiacion
 * @desc Obtener datos de trazabilidad y estado del Servicio de Financiación
 * @access Privado
 */
router.get('/facturas/:id/trazabilidad-financiacion', facturasController.obtenerTrazabilidadFinanciacion);

/**
 * @route GET /facturacion/facturas/:id/trazabilidad-financiacion-pdf
 * @desc Generar/previsualizar PDF "Trazabilidad y Estado del Servicio de Financiación"
 * @access Privado
 */
router.get('/facturas/:id/trazabilidad-financiacion-pdf', facturasController.generarTrazabilidadFinanciacionPDF);

/**
 * @route POST /facturacion/facturas/heredadas/:presupuestoId/pdf
 * @desc Generar PDF de factura heredada por ID de presupuesto
 * @access Privado
 */
router.post('/facturas/heredadas/:presupuestoId/pdf', facturasController.generarPDFHeredada);

router.get('/presupuestos/:id/previsualizacion-fiscal', facturasController.previsualizarFiscalPresupuesto);

router.post('/presupuestos/:id/facturar', facturasController.facturarPresupuesto);

/**
 * @route POST /facturacion/presupuestos/:id/facturar-local
 * @desc Crear y emitir factura local (Puesto 90, sin AFIP) desde presupuesto
 * @access Privado
 */
router.post('/presupuestos/:id/facturar-local', facturasController.facturarPresupuestoLocal);

/**
 * @route POST /facturacion/presupuestos/:id/sincronizar
 * @desc Sincronizar borrador de factura desde presupuesto
 * @access Privado
 */
router.post('/presupuestos/:id/sincronizar', facturasController.sincronizarBorrador);

/**
 * @route GET /facturacion/facturas/:id/validar-afip
 * @desc Validar factura para AFIP (pre-WSFE)
 * @access Privado
 */
router.get('/facturas/:id/validar-afip', facturasController.validarFacturaAfip);

// ===== RUTAS DE AFIP =====

/**
 * @route GET /facturacion/afip/ultimo
 * @desc Consultar último comprobante autorizado
 * @access Privado
 */
router.get('/afip/ultimo', afipController.obtenerUltimo);

/**
 * @route POST /facturacion/afip/sincronizar
 * @desc Sincronizar numeración con AFIP
 * @access Privado
 */
router.post('/afip/sincronizar', afipController.sincronizar);

/**
 * @route GET /facturacion/afip/auth/status
 * @desc Verificar estado de autenticación con AFIP
 * @access Privado
 */
router.get('/afip/auth/status', afipController.verificarAuth);

/**
 * @route GET /facturacion/afip/numeracion
 * @desc Obtener estado de numeración
 * @access Privado
 */
router.get('/afip/numeracion', afipController.obtenerNumeracion);

/**
 * @route POST /facturacion/afip/homo/ta/refresh
 * @desc Renovar Token de Acceso (TA) de homologación
 * @access Privado
 */
router.post('/afip/homo/ta/refresh', afipController.renovarTAHomo);

/**
 * @route GET /facturacion/devoluciones
 * @desc Buscar Notas de Crédito para conciliación
 * @access Privado
 */
router.get('/devoluciones', facturasController.buscarDevoluciones);

// ===== RUTA DE HEALTH CHECK =====

/**
 * @route GET /facturacion/health
 * @desc Health check del módulo
 * @access Público
 */
router.get('/health', (req, res) => {
    console.log('🔍 [FACTURACION-ROUTES] GET /health - Health check');

    res.json({
        success: true,
        module: 'facturacion',
        status: 'active',
        timestamp: new Date().toISOString(),
        version: '1.0.0',
        features: {
            afip_wsaa: true,
            afip_wsfe: true,
            facturacion_interna: true,
            pdf_generation: false // Pendiente
        }
    });
});

// Middleware de error
router.use(errorHandler);

console.log('✅ [FACTURACION-ROUTES] Rutas configuradas:');
console.log('   📄 POST   /facturacion/facturas');
console.log('   📝 PUT    /facturacion/facturas/:id');
console.log('   📤 POST   /facturacion/facturas/:id/emitir');
console.log('   🔍 GET    /facturacion/facturas/:id');
console.log('   📋 GET    /facturacion/facturas');
console.log('   📑 POST   /facturacion/facturas/:id/pdf');
console.log('   🔄 POST   /facturacion/presupuestos/:id/facturar');
console.log('   ✅ GET    /facturacion/facturas/:id/validar-afip');
console.log('   🔢 GET    /facturacion/afip/ultimo');
console.log('   🔄 POST   /facturacion/afip/sincronizar');
console.log('   🔐 GET    /facturacion/afip/auth/status');
console.log('   📊 GET    /facturacion/afip/numeracion');
console.log('   🔑 POST   /facturacion/afip/homo/ta/refresh');
console.log('   🏥 GET    /facturacion/health');

module.exports = router;
