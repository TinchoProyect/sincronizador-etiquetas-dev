'use strict';

const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/poolMayoristaController');

// Maestros y auxiliares
router.get('/productores', ctrl.listarProductores);
router.post('/productores', ctrl.crearProductor);
router.get('/transportistas', ctrl.listarTransportistas);
router.post('/transportistas', ctrl.crearTransportista);
router.get('/arca-cuit/:cuit', ctrl.lookupArcaCuit);
router.get('/clientes-bunker-resumen', ctrl.listarClientesBunkerResumen);
router.get('/lab-network-info', ctrl.obtenerLabNetworkInfo);

// Campañas y Snapshot
router.get('/campanas', ctrl.listarCampanas);
router.post('/campanas', ctrl.crearCampana);
router.get('/campanas/:id', ctrl.obtenerCampanaDetalle);
router.post('/campanas/:id/archivos', ctrl.subirFotoCampanaAdmin);
router.patch('/campanas/:id/ficha-asistida', ctrl.editarFichaAsistida);

// Tokens y despacho omnicanal
router.post('/campanas/:id/tokens', ctrl.generarTokenActor);
router.post('/tokens/:tokenId/revocar', ctrl.revocarToken);
router.post('/campanas/:id/despachar-omnicanal', ctrl.despacharOmnicanal);

// Fletes y Precio Plano
router.post('/campanas/:id/cotizaciones/solicitar', ctrl.solicitarCotizacionFlete);
router.post('/campanas/:id/cotizaciones/manual', ctrl.cargarCotizacionFleteManual);
router.post('/campanas/:id/cotizaciones/:cotId/aprobar', ctrl.aprobarCotizacionFlete);
router.post('/precio-plano/simular', ctrl.simularPrecioPlano);
router.put('/campanas/:id/precio-plano', ctrl.guardarPrecioPlano);

// Transiciones de estado de Campaña
router.post('/campanas/:id/publicar', ctrl.publicarCampana);
router.post('/campanas/:id/cerrar-a-cobro', ctrl.cerrarRondaACobro);
router.post('/campanas/:id/prorrogar', ctrl.prorrogarCampana);
router.post('/campanas/:id/cancelar', ctrl.cancelarCampana);

// Órdenes, liberación asistida, falta de pago, recepción, QC parcial, Zebra y liquidación
router.post('/ordenes/:ordenId/liberar-asistido', ctrl.liberarOrdenAsistido);
router.post('/ordenes/:ordenId/cancelar-falta-pago', ctrl.cancelarOrdenFaltaPago);
router.post('/campanas/:id/recepcion', ctrl.registrarRecepcion);
router.post('/ordenes/:ordenId/qc-cajas', ctrl.registrarQcCajas);
router.post('/ordenes/:ordenId/rotulos-zebra', ctrl.rotulosZebraOrden);
router.get('/ordenes/:ordenId/rotulos-pdf', ctrl.rotulosPdfOrden);
router.post('/ordenes/:ordenId/confirmar-entrega-mvp', ctrl.confirmarEntregaMvp);
router.get('/campanas/:id/liquidacion', ctrl.obtenerLiquidacion);
router.put('/campanas/:id/liquidacion', ctrl.actualizarLiquidacion);
router.post('/campanas/:id/liquidacion/generar-factura-borrador', ctrl.generarFacturaComisionBorrador);
router.get('/campanas/:id/liquidacion/pdf', ctrl.descargarPdfLiquidacion);
router.get('/campanas/:id/eventos', ctrl.listarEventosCampana);

module.exports = router;
