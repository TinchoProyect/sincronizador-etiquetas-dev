'use strict';

const express = require('express');
const router = express.Router();
const RutasMaestrasController = require('../controllers/rutasMaestrasController');

// Catálogos auxiliares, búsqueda de vecinos, simulación de cobertura y previsualización geométrica
router.get('/catalogos', RutasMaestrasController.obtenerCatalogos);
router.get('/vecinos', RutasMaestrasController.buscarVecinos);
router.post('/simular-cobertura', RutasMaestrasController.simularCobertura);
router.post('/preview-buffer', RutasMaestrasController.previewBuffer);
router.get('/nodo/:nodoId', RutasMaestrasController.listarPorNodo);

// CRUD de Rutas Maestras
router.get('/', RutasMaestrasController.listar);
router.get('/:id', RutasMaestrasController.obtenerPorId);
router.post('/', RutasMaestrasController.crear);
router.put('/:id', RutasMaestrasController.actualizar);
router.delete('/:id', RutasMaestrasController.eliminar);

// Zonas / Polígonos de la Ruta Maestra
router.post('/:id/zonas', RutasMaestrasController.guardarZona);
router.put('/:id/zonas/:zonaId', RutasMaestrasController.guardarZona);
router.delete('/:id/zonas/:zonaId', RutasMaestrasController.eliminarZona);

// Habilitación N:M de Nodos
router.post('/:id/nodos', RutasMaestrasController.vincularNodo);
router.delete('/:id/nodos/:nodoId', RutasMaestrasController.desvincularNodo);

// Asignaciones explícitas (INCLUIR / EXCLUIR) de vecinos
router.get('/:id/asignaciones', RutasMaestrasController.listarAsignaciones);
router.post('/:id/asignaciones', RutasMaestrasController.guardarAsignacion);
router.delete('/:id/asignaciones/:asignacionId', RutasMaestrasController.eliminarAsignacion);

// Asignación posterior de Ruta Maestra a pedidos de Nodos Locales (captura abierta)
router.post('/pedidos-locales/:pedidoId/asignar-ruta', RutasMaestrasController.asignarRutaAPedidoLocal);

module.exports = router;
