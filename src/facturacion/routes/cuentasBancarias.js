const express = require('express');
const router = express.Router();
const multer = require('multer');
const cuentasBancariasController = require('../controllers/cuentasBancariasController');

// Configuración de multer en memoria para recibir archivos
const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 10 * 1024 * 1024 // Limitar a 10MB
    }
});

// Rutas de Cuentas Bancarias y Cheques
router.get('/', cuentasBancariasController.listarCuentas);
router.get('/ia-status', cuentasBancariasController.verificarEstadoIA);
router.get('/bunker-clientes', cuentasBancariasController.listarClientesBunker);
router.get('/nodos-opciones', cuentasBancariasController.listarOpcionesNodos);
router.get('/pedidos-pendientes-liberacion', cuentasBancariasController.listarPedidosPendientesLiberacion);

// Rutas de Cheques (deben ir antes de /:id para evitar colisiones)
router.get('/cheques', cuentasBancariasController.listarCheques);
router.put('/cheques/:chequeId/vincular', cuentasBancariasController.vincularCheque);
router.put('/cheques/:chequeId/desvincular', cuentasBancariasController.desvincularCheque);

router.get('/:id/movimientos', cuentasBancariasController.listarMovimientos);
router.post('/:id/ingesta', upload.single('archivo'), cuentasBancariasController.ingestaExtracto);
router.put('/movimientos/:id/vincular-cliente', cuentasBancariasController.vincularCliente);
router.post('/movimientos/:id/vincular-nodo', cuentasBancariasController.vincularMovimientoANodo);
router.delete('/movimientos/:id/vincular-nodo', cuentasBancariasController.desvincularMovimientoDeNodo);
router.post('/movimientos/:id/vincular-pedido-anticipado', cuentasBancariasController.vincularMovimientoAPedidoAnticipado);
router.delete('/movimientos/:id/vincular-pedido-anticipado', cuentasBancariasController.desvincularMovimientoDePedidoAnticipado);

module.exports = router;
