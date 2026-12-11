'use strict';

const express = require('express');
const router = express.Router();

const {
    obtenerRetiroPublico,
    buscarCatalogoPublicoRetiro,
    confirmarRetiroPublico
} = require('../controllers/tratamientosController');

router.get('/:hash', obtenerRetiroPublico);
router.get('/:hash/catalogo', buscarCatalogoPublicoRetiro);
router.post('/:hash/confirmar', confirmarRetiroPublico);

module.exports = router;
