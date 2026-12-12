'use strict';

const express = require('express');
const router = express.Router();

const {
    middlewareUploadEvidencia,
    obtenerRetiroPublico,
    buscarCatalogoPublicoRetiro,
    buscarArticuloPublicoRetiro,
    obtenerQrPublicoRetiro,
    confirmarRetiroPublico,
    listarEvidenciasPublico,
    subirEvidenciaPublico,
    verArchivoEvidenciaPublico,
    verPosterEvidenciaPublico,
    eliminarEvidenciaPublico,
    subirEvidenciaB2BStaging,
    eliminarEvidenciaB2BStaging,
    anularRetiroB2B
} = require('../controllers/tratamientosController');
const { imprimirRotuloBultoPDF } = require('../controllers/pdfTratamientosController');

// Rutas B2B staging autenticadas por JWT Supabase (deben ir antes de /:hash)
router.post('/b2b-evidencia', middlewareUploadEvidencia, subirEvidenciaB2BStaging);
router.delete('/b2b-evidencia/:hash/:uid', eliminarEvidenciaB2BStaging);
router.post('/b2b-anular', anularRetiroB2B);

router.get('/:hash', obtenerRetiroPublico);
router.get('/:hash/catalogo', buscarCatalogoPublicoRetiro);
router.get('/:hash/buscar-articulo', buscarArticuloPublicoRetiro);
router.get('/:hash/qr', obtenerQrPublicoRetiro);
router.get('/:hash/rotulo-pdf', imprimirRotuloBultoPDF);
router.get('/:hash/evidencias', listarEvidenciasPublico);
router.post('/:hash/evidencia', middlewareUploadEvidencia, subirEvidenciaPublico);
router.get('/:hash/evidencia/:uid', verArchivoEvidenciaPublico);
router.get('/:hash/evidencia/:uid/poster', verPosterEvidenciaPublico);
router.delete('/:hash/evidencia/:uid', eliminarEvidenciaPublico);
router.post('/:hash/confirmar', confirmarRetiroPublico);

module.exports = router;
