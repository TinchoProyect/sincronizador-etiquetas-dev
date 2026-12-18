'use strict';

const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/poolPublicoController');

// 1. Transporte / Expreso
router.get('/transporte/:token', ctrl.obtenerVistaTransporte);
router.post('/transporte/:token/cotizar', ctrl.enviarCotizacionTransporte);
router.post('/transporte/:token/despacho', ctrl.actualizarDespachoTransporte);

// 2. Productor Externo
router.get('/productor/:token', ctrl.obtenerVistaProductor);
router.put('/productor/:token/ficha', ctrl.guardarFichaProductor);
router.post('/productor/:token/fotos', ctrl.subirFotoProductor);
router.post('/productor/:token/ordenes/:ordenId/validar-pago', ctrl.validarPagoOrdenProductor);
router.post('/productor/:token/entregar-transporte', ctrl.registrarEntregaTransporteProductor);

// 3. Cliente B2B autenticado (JWT Supabase / Lab)
router.get('/b2b/campanas', ctrl.listarCampanasB2B);
router.get('/b2b/campanas/:slug', ctrl.obtenerCampanaB2B);
router.post('/b2b/campanas/:slug/reservar', ctrl.reservarComoClienteB2B);
router.get('/b2b/mis-ordenes', ctrl.listarMisOrdenesB2B);
router.patch('/b2b/ordenes/:codigo/modificar', ctrl.modificarReservaB2B);
router.post('/b2b/ordenes/:codigo/comprobante', ctrl.subirComprobanteB2B);
router.post('/b2b/ordenes/:codigo/cancelar', ctrl.cancelarReservaB2B);

// 4. Prospecto invitado por WhatsApp / link abierto
router.get('/campana/:slug', ctrl.obtenerCampanaProspectoPublico);
router.get('/prospecto/lookup-cuit/:cuit', ctrl.lookupCuitProspecto);
router.get('/prospecto/geocodificar', ctrl.geocodificarProspecto);
router.post('/prospecto/otp/solicitar', ctrl.solicitarOtpProspectoHandler);
router.post('/campana/:slug/reservar-prospecto', ctrl.reservarComoProspecto);
router.post('/campana/:slug/reenviar-link-reserva', ctrl.reenviarLinkReservaPorCuit);

// 5. Tracking 7 etapas y media protegida
router.get('/tracking/:token', ctrl.obtenerTrackingPublico);
router.patch('/tracking/:token/modificar', ctrl.modificarReservaTracking);
router.post('/tracking/:token/cancelar', ctrl.cancelarReservaTracking);
router.post('/tracking/:token/comprobante', ctrl.subirComprobanteTracking);
router.get('/media/:archivoUid', ctrl.servirMediaPoolProtegida);

module.exports = router;
