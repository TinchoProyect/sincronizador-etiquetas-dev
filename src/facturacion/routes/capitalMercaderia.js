'use strict';

const express = require('express');
const router = express.Router();
const capitalMercaderiaController = require('../controllers/capitalMercaderiaController');

router.get('/vivo', capitalMercaderiaController.obtenerMonitorVivo);
router.get('/fotos', capitalMercaderiaController.listarFotos);
router.post('/fotos', capitalMercaderiaController.capturarFoto);
router.get('/fotos/:id', capitalMercaderiaController.obtenerDetalleFoto);
router.get('/fotos/:id/csv', capitalMercaderiaController.exportarCsvFoto);

module.exports = router;
