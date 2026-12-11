const express = require('express');
const router = express.Router();

// Middleware base y Controlador
const auth = require('../middleware/auth');
const { validatePermissions, extraerChoferIdDeRequest } = require('../middleware/auth');
const tratamientosController = require('../controllers/tratamientosController');

function validateSessionOChofer(req, res, next) {
    if (extraerChoferIdDeRequest(req)) {
        return next();
    }
    return auth.validateSession(req, res, next);
}

/**
 * ====================================================
 * ENDPOINTS: RETIROS ESPECIALES (TRATAMIENTOS / INMUNIZACIÓN)
 * ====================================================
 */

// 1. Desktop / Chofer: Búsqueda dinámica de Clientes
router.get('/clientes', tratamientosController.buscarClientes);

// 1. Desktop: Generar QR anónimo o con ruta = null
router.post('/generar-qr', tratamientosController.generarQR);

// 1. Chofer: Generar QR anclando de inmediato su id_ruta 
router.post('/generar-qr-chofer', tratamientosController.generarQRChofer);

// 1b. Info y Despacho Omnicanal de Link Check-in (Dashboard PC o Chofer)
router.get('/:id/info-envio', validateSessionOChofer, tratamientosController.obtenerInfoEnvio);
router.post('/:id/enviar-link-checkin', validateSessionOChofer, tratamientosController.enviarLinkCheckinOmnicanal);

// 2. WebApp Ligera: Validación inicial (Mostrar Nombre Cliente)
router.get('/sesion/:hash', tratamientosController.obtenerSesion);

// 3. WebApp Ligera: Endpoint PUERTAS AFUERA (Sin Auth Requerida)
// El cliente envía datos usando el hash proporcionado en el QR.
router.post('/precheckin/:hash', tratamientosController.procesarPreCheckin);


const pdfTratamientosController = require('../controllers/pdfTratamientosController');

/**
 * Fase 3 (Flujo Híbrido Avanzado)
 */
// 4. Chofer (Móvil): Completar o modificar un check-in in-situ — requiere token JWT de chofer
router.put('/chofer/checkin/:hash', auth.verificarTokenChofer, tratamientosController.checkInChofer);

// 4b. Dashboard (PC): Misma operación — usa validateSession (sin token Bearer de chofer)
router.put('/dashboard/checkin/:hash', auth.validateSession, tratamientosController.checkInChofer);

// 5. Trazabilidad: Exportación a PDF de la Orden de Tratamiento
router.get('/print/:hash', pdfTratamientosController.imprimirPDF);

// 6. Asignar domicilio de entrega/retiro a un tratamiento
router.put('/:id/domicilio',
    validatePermissions('logistica.asignar_domicilio'),
    tratamientosController.asignarDomicilio
);

// 7. Revertir envío a logística de una orden de tratamiento
router.post('/:id/revertir-envio',
    validatePermissions('logistica.revertir_envio'),
    tratamientosController.revertirEnvio
);

// 8. Evidencias multimedia protegidas (Admin / Chofer) y Descarga Anónima para Proveedor
router.get('/:id/evidencias', validateSessionOChofer, tratamientosController.listarEvidenciasInterno);
router.post('/:id/evidencias', validateSessionOChofer, tratamientosController.middlewareUploadEvidencia, tratamientosController.subirEvidenciaInterno);
router.patch('/evidencias/:uid', auth.validateSession, tratamientosController.actualizarEvidenciaInterno);
router.delete('/evidencias/:uid', auth.validateSession, tratamientosController.eliminarEvidenciaInterno);
router.get('/evidencias/:uid/archivo', validateSessionOChofer, tratamientosController.verArchivoEvidenciaInterno);
router.get('/evidencias/:uid/poster', validateSessionOChofer, tratamientosController.verPosterEvidenciaInterno);
router.get('/evidencias/:uid/descarga-anonima', auth.validateSession, tratamientosController.descargarEvidenciaAnonimaInterno);

module.exports = router;
