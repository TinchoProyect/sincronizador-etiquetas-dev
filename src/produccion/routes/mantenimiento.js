const express = require('express');
const router = express.Router();
const mantenimientoCtrl = require('../controllers/mantenimiento');

// Middleware para logging
router.use((req, res, next) => {
    console.log(`🛠️ [MANTENIMIENTO API] ${req.method} ${req.url}`);
    next();
});

// Rutas GET (Visualización)
router.get('/stock', mantenimientoCtrl.getStockMantenimiento);
router.post('/conciliar/confirmar', mantenimientoCtrl.confirmarConciliacion);
router.post('/liberar', mantenimientoCtrl.liberarStock);
router.post('/descartar', mantenimientoCtrl.descartarStock);
router.get('/motivos-descarte', mantenimientoCtrl.getMotivosDescarte);
router.get('/descartes', mantenimientoCtrl.getRegistroDescartes);
router.get('/historial', mantenimientoCtrl.getHistorialMantenimiento);
router.get('/lote-opciones', mantenimientoCtrl.obtenerOpcionesLoteMantenimiento);
router.post('/reclasificar-liberacion', mantenimientoCtrl.reclasificarLiberacionExistente);
router.post('/imprimir-etiqueta-liberacion', mantenimientoCtrl.imprimirEtiquetaLiberacion);
router.get('/vigia-auditor', mantenimientoCtrl.diagnosticoVigiaAuditor);
router.post('/transferir-ingrediente', mantenimientoCtrl.transferirAIngredientes);
router.post('/revertir', mantenimientoCtrl.revertirMovimiento);
router.post('/conciliar/deshacer', mantenimientoCtrl.deshacerConciliacion);
router.get('/trazar-factura', mantenimientoCtrl.trazarFacturaOriginal);
router.post('/limpiar-registro', mantenimientoCtrl.limpiarRegistroAdministrativo);
router.get('/buscar-orden-retiro/:idFactura/:articulo', mantenimientoCtrl.buscarOrdenRetiro);

// Rutas Logística Inversa
router.get('/retiros/local', mantenimientoCtrl.getRetirosLocal);
router.get('/retiros/ruta', mantenimientoCtrl.getRetirosRuta);
router.get('/buscar-clientes-modal', mantenimientoCtrl.buscarClientesModal);
router.get('/rutas-recientes-cliente', mantenimientoCtrl.obtenerRutasRecientesCliente);
router.get('/reporte-trazabilidad-datos', mantenimientoCtrl.generarReporteTrazabilidadDatos);
router.post('/registrar-retiro-retroactivo', mantenimientoCtrl.registrarRetiroRetroactivo);
router.post('/retiros/recibir-local/:id', mantenimientoCtrl.recibirRetiroLocal);
// Revertir Recepción Local (Devuelve de Stock Mantenimiento a Orden de Retiro PENDIENTE)
router.delete('/ingreso', mantenimientoCtrl.revertirIngresoLocal);
router.post('/emitir-nc-borrador', mantenimientoCtrl.emitirNotaCreditoBorrador);


// Nuevos endpoints de traslados a mantenimiento
router.post('/traslado-ventas', mantenimientoCtrl.trasladoVentas);
router.post('/traslado-ingredientes', mantenimientoCtrl.trasladoIngredientes);
router.post('/anular-traslado', mantenimientoCtrl.anularTraslado);
router.post('/anular-traslado-agrupado', mantenimientoCtrl.anularTrasladoAgrupado);
router.post('/retornar-ingrediente', mantenimientoCtrl.retornarIngrediente);

// ---- TRANSFORMACIÓN CON INGREDIENTES ----
router.post('/transformar-con-ingrediente', mantenimientoCtrl.transformarConIngrediente);

// ---- NUEVO MÓDULO DE TRATAMIENTOS ----
router.post('/tratamientos/iniciar', mantenimientoCtrl.iniciarTratamiento);
router.get('/tratamientos', mantenimientoCtrl.getTratamientosActivos);
router.post('/tratamientos/:id/sellar', mantenimientoCtrl.sellarTratamiento);
router.post('/tratamientos/:id/anular', mantenimientoCtrl.anularTratamiento);
router.post('/tratamientos/:id/abrir', mantenimientoCtrl.abrirTratamiento);
router.post('/tratamientos/:id/finalizar', mantenimientoCtrl.finalizarTratamiento);
router.post('/retorno-a-logistica', mantenimientoCtrl.retornoALogistica);
router.get('/reporte-arribo/:id', mantenimientoCtrl.imprimirComprobanteArribo);
router.post('/asignar-articulo', mantenimientoCtrl.asignarArticuloOficial);
router.post('/desasignar-articulo', mantenimientoCtrl.desasignarArticuloOficial);
router.get('/presupuestos-entregados', mantenimientoCtrl.getPresupuestosEntregados);
router.post('/vincular-presupuesto', mantenimientoCtrl.vincularPresupuesto);
router.post('/desvincular-presupuesto', mantenimientoCtrl.desvincularPresupuesto);
router.post('/corregir-recepcion-rt', mantenimientoCtrl.corregirRecepcionRT);

// ---- EVIDENCIAS MULTIMEDIA DE RETIROS EN PLANTA (LEGAJO PROVEEDOR) ----
router.get('/retiro/:ordenId/evidencias', mantenimientoCtrl.listarEvidenciasRetiroMant);
router.post('/retiro/:ordenId/evidencias', (req, res, next) => {
    mantenimientoCtrl.middlewareUploadEvidenciaMant(req, res, (err) => {
        if (err) {
            return res.status(400).json({
                success: false,
                error: err.code === 'LIMIT_FILE_SIZE'
                    ? 'El archivo supera el tamaño máximo permitido (35 MB video / 12 MB foto).'
                    : err.message
            });
        }
        return next();
    });
}, mantenimientoCtrl.subirEvidenciaRetiroMant);
router.patch('/evidencias/:uid', mantenimientoCtrl.actualizarEvidenciaMant);
router.delete('/evidencias/:uid', mantenimientoCtrl.eliminarEvidenciaMant);
router.get('/evidencias/:uid/archivo', mantenimientoCtrl.verArchivoEvidenciaMant);
router.get('/evidencias/:uid/poster', mantenimientoCtrl.verPosterEvidenciaMant);
router.get('/evidencias/:uid/descarga-anonima', mantenimientoCtrl.descargarEvidenciaAnonimaMant);

module.exports = router;
