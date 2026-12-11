'use strict';

const express = require('express');
const router = express.Router();

const {
    obtenerRetiroPublico,
    buscarCatalogoPublicoRetiro,
    buscarArticuloPublicoRetiro,
    obtenerQrPublicoRetiro,
    confirmarRetiroPublico
} = require('../controllers/tratamientosController');
const { imprimirRotuloBultoPDF } = require('../controllers/pdfTratamientosController');

router.get('/:hash', obtenerRetiroPublico);
router.get('/:hash/catalogo', buscarCatalogoPublicoRetiro);
router.get('/:hash/buscar-articulo', buscarArticuloPublicoRetiro);
router.get('/:hash/qr', obtenerQrPublicoRetiro);
router.get('/:hash/rotulo-pdf', imprimirRotuloBultoPDF);
router.post('/:hash/confirmar', confirmarRetiroPublico);

module.exports = router;
