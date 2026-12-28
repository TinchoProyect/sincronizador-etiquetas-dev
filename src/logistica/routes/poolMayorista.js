'use strict';

const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/poolMayoristaController');

// Maestros y auxiliares
router.get('/configuracion', ctrl.obtenerConfiguracionModo);
router.put('/configuracion/modo', ctrl.actualizarConfiguracionModo);
router.put('/configuracion-operativa', ctrl.actualizarConfiguracionOperativa);
router.get('/termometro-interes', ctrl.obtenerTermometroInteres);
router.get('/clientes-piloto', ctrl.listarClientesPiloto);
router.post('/clientes-piloto/toggle', ctrl.toggleClientePiloto);
router.get('/clientes/:bunkerClienteId/contactos-omnicanal', ctrl.obtenerContactosOmnicanal);
router.get('/productores', ctrl.listarProductores);
router.post('/productores', ctrl.crearProductor);
router.patch('/productores/:productorId/acuerdo-marco', ctrl.actualizarAcuerdoMarco);
router.patch('/productores/:productorId/vidriera', ctrl.actualizarVidrieraProductor);
router.post('/productores/:productorId/archivos', ctrl.subirArchivoVidrieraProductor);
router.post('/productores/:productorId/portal-token', ctrl.generarTokenPortalProductor);
router.post('/productores/:productorId/limpiar-ensayos', ctrl.limpiarEnsayosPrivadosProductor);
router.get('/productores/:productorId/video-config', ctrl.exportarPlantillaVideoProductor);
router.post('/productores/:productorId/reset-estado-cero-lab', ctrl.resetearProductorEstadoCeroLab);
router.get('/transportistas', ctrl.listarTransportistas);
router.post('/transportistas', ctrl.crearTransportista);
router.post('/transportistas/radar-publico', ctrl.radarTransportesPublico);
router.post('/transportistas/incorporar-radar', ctrl.incorporarCandidatosRadar);
router.post('/transportistas/:transportistaId/validar-aporte', ctrl.validarAporteContactoTransporte);
router.get('/arca-cuit/:cuit', ctrl.lookupArcaCuit);
router.get('/clientes-bunker-resumen', ctrl.listarClientesBunkerResumen);
router.get('/lab-network-info', ctrl.obtenerLabNetworkInfo);
router.get('/monitoreo/alertas', ctrl.listarAlertasMonitoreo);

// Campañas y Snapshot
router.get('/campanas-invitables', ctrl.listarCampanasInvitables);
router.get('/campanas', ctrl.listarCampanas);
router.post('/campanas', ctrl.crearCampana);
router.get('/campanas/:id', ctrl.obtenerCampanaDetalle);
router.post('/campanas/:id/archivos', ctrl.subirFotoCampanaAdmin);
router.patch('/campanas/:id/ficha-asistida', ctrl.editarFichaAsistida);

// Tokens y despacho omnicanal
router.post('/campanas/:id/tokens', ctrl.generarTokenActor);
router.post('/tokens/:tokenId/revocar', ctrl.revocarToken);
router.post('/despachar-omnicanal', ctrl.despacharOmnicanal);
router.post('/campanas/:id/despachar-omnicanal', ctrl.despacharOmnicanal);

// Fletes, Multi-Tramo, Compulsa Ola 2, Precio Plano / Escalones V2 y Ola 1
router.get('/compulsas', ctrl.listarCompulsas);
router.post('/compulsas', ctrl.crearOAbrirCompulsa);
router.get('/compulsas/:compulsaId', ctrl.obtenerCompulsaDetalle);
router.post('/compulsas/:compulsaId/invitar', ctrl.invitarTransportistasCompulsa);
router.post('/compulsas/:compulsaId/ofertas-manual', ctrl.cargarOfertaManualCompulsa);
router.post('/compulsas/:compulsaId/adjudicar', ctrl.adjudicarCompulsa);
router.post('/campanas/:id/cotizaciones/solicitar', ctrl.solicitarCotizacionFlete);
router.post('/campanas/:id/cotizaciones/manual', ctrl.cargarCotizacionFleteManual);
router.post('/campanas/:id/cotizaciones/:cotId/aprobar', ctrl.aprobarCotizacionFlete);
router.put('/campanas/:id/flete-tramos', ctrl.guardarTramosFlete);
router.post('/precio-plano/simular', ctrl.simularPrecioPlano);
router.post('/escalones-v2/simular', ctrl.simularTresEscalones);
router.post('/campanas/:id/economia-ola1/simular', ctrl.simularEconomiaOla1);
router.put('/campanas/:id/economia-ola1', ctrl.guardarEconomiaOla1);
router.put('/campanas/:id/precio-plano', ctrl.guardarPrecioPlano);

// Transiciones de estado de Campaña, Garantía Simétrica, Kill-Switch, Ampliación y Sobrante
router.post('/campanas/:id/publicar', ctrl.publicarCampana);
router.post('/campanas/:id/descartar-ensayo', ctrl.descartarBorradorOEnsayoAdmin);
router.post('/campanas/:id/reabrir-ensayo', ctrl.reabrirEnsayoCampana);
router.patch('/campanas/:id/visibilidad', ctrl.cambiarVisibilidadCampana);
router.post('/campanas/:id/simular-demo-lab', ctrl.simularReservasDemoLab);
router.get('/campanas/:id/extracto-muestra-lab', ctrl.descargarExtractoMuestraLab);
router.post('/campanas/:id/activar-ventana-senas', ctrl.activarVentanaSenas);
router.post('/campanas/:id/autorizar-despacho-garantizado', ctrl.autorizarDespachoGarantizado);
router.post('/hitos/:hitoId/preauditar', ctrl.preauditarHitoPago);
router.post('/campanas/:id/pausar', ctrl.pausarOReanudarCampana);
router.post('/campanas/:id/ampliar-cupo', ctrl.ampliarCupoCampana);
router.post('/campanas/:id/derivar-remanente', ctrl.derivarRemanenteCompras);
router.post('/campanas/:id/cerrar-a-cobro', ctrl.cerrarRondaACobro);
router.post('/campanas/:id/prorrogar', ctrl.prorrogarCampana);
router.post('/campanas/:id/cancelar', ctrl.cancelarCampana);

// Consultas Públicas (Moderación / Respuesta)
router.post('/consultas/:consultaId/moderar', ctrl.moderarConsulta);
router.post('/consultas/:consultaId/responder', ctrl.responderConsultaAdmin);

// Órdenes, liberación asistida, falta de pago, recepción, QC parcial, Zebra y liquidación
router.post('/ordenes/:ordenId/formalizar-bunker', ctrl.formalizarOrdenEnBunker);
router.post('/ordenes/:ordenId/generar-factura-modo-b', ctrl.generarFacturaModoBOrden);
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
