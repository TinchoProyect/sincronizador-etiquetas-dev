const express = require('express');
const router = express.Router();
const clientesBunkerController = require('../controllers/clientesBunkerController');

console.log('🔍 [CLIENTES-BUNKER-ROUTES] Preparando rutas de la entidad...');

// Obtener todos los clientes (con filtro opcional de búsqueda '?search=...')
router.get('/', clientesBunkerController.obtenerTodos);

// Directorio unificado de permisos de notificaciones (WhatsApp y Email) y bloqueos automáticos (antes de '/:id')
router.get('/permisos-notificaciones', clientesBunkerController.obtenerDirectorioPermisosNotificaciones);

// Sugerir un código legacy (Lomasoft ID) único de 3 dígitos disponible
router.get('/sugerir-legacy', clientesBunkerController.sugerirLegacy);

// Subcuentas, accesos QR y operatoria contable de Vecinos de Nodos Barriales (antes de '/:id')
router.get('/nodos-vecinos/:vecinoId/subcuenta', clientesBunkerController.obtenerSubcuentaVecinoNodo);
router.get('/nodos-vecinos/:vecinoId/qr-acceso', clientesBunkerController.obtenerQrAccesoVecinoNodo);
router.post('/nodos-pedidos/:pedidoId/conciliar-pago', clientesBunkerController.conciliarPagoPedidoVecinoNodo);
router.post('/nodos-pedidos/:pedidoId/anular', clientesBunkerController.anularPedidoVecinoNodo);
router.post('/nodos-pedidos/:pedidoId/nota-credito', clientesBunkerController.aplicarNotaCreditoPedidoVecinoNodo);

// Obtener estructura en Árbol y accesos QR de un Nodo Barrial (cuadratura en vivo + clientes vecinos)
router.get('/:id/arbol-nodo', clientesBunkerController.obtenerArbolNodo);
router.get('/:id/qr-nodo', clientesBunkerController.obtenerQrAccesoNodo);
router.post('/:id/qr-nodo/rotar', clientesBunkerController.rotarQrAccesoNodo);

// Obtener historial de artículos comprados/facturados por cliente
router.get('/:id/articulos-comprados', clientesBunkerController.obtenerArticulosComprados);

// Historial ("cajón") y cambio asistido de titularidad fiscal por CUIT
router.get('/:id/historial-fiscal', clientesBunkerController.obtenerHistorialFiscal);
router.post('/:id/cambio-titularidad-fiscal', clientesBunkerController.cambiarTitularidadFiscal);

// Obtener un cliente específico por ID
router.get('/:id', clientesBunkerController.obtenerPorId);

// Crear un nuevo cliente
router.post('/', clientesBunkerController.crear);

// Consultar datos de padrón de contribuyente en ARCA (ex-AFIP)
router.post('/consultar-arca', clientesBunkerController.consultarArca);

// Actualizar un cliente existente
router.put('/:id', clientesBunkerController.actualizar);

// Actualizar solo contactos de WhatsApp de un cliente (acoplamiento flexible)
router.patch('/:id/whatsapp-contacts', clientesBunkerController.actualizarContactosWhatsapp);

// Actualizar permisos granulares de un contacto (WhatsApp o Email) y sincronizar bloqueos/saldos
router.put('/:id/permisos-contacto', clientesBunkerController.actualizarPermisosContacto);

// Guardar permanentemente destinatarios y canales de Reportes de Saldo por cliente
router.put('/:id/destinatarios-saldo', clientesBunkerController.actualizarDestinatariosSaldo);

// Actualizar las listas de precios Bunker asociadas a un cliente
router.put('/:id/listas', clientesBunkerController.actualizarListas);

// Eliminar un cliente
router.delete('/:id', clientesBunkerController.eliminar);

console.log('✅ [CLIENTES-BUNKER-ROUTES] Rutas de Clientes Búnker expuestas.');
module.exports = router;
