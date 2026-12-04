'use strict';

const capitalMercaderiaService = require('../services/capitalMercaderiaService');

function resolverErrorHttp(res, error, mensajeDefault) {
    const status = Number(error?.statusCode) || 500;
    console.error(`❌ [CAPITAL-MERCADERIA] ${mensajeDefault}:`, error.message);
    return res.status(status).json({
        ok: false,
        error: error.message || mensajeDefault,
        ...(error?.code ? { code: error.code } : {})
    });
}

async function obtenerMonitorVivo(req, res) {
    try {
        const data = await capitalMercaderiaService.calcularMonitorVivoCapital(req.db);
        return res.json({ ok: true, ...data });
    } catch (error) {
        return resolverErrorHttp(res, error, 'Error calculando monitor vivo de capital en mercadería');
    }
}

async function capturarFoto(req, res) {
    try {
        const payload = req.body || {};
        const result = await capitalMercaderiaService.capturarFotoPatrimonial(req.db, payload);
        return res.status(201).json({ ok: true, ...result });
    } catch (error) {
        return resolverErrorHttp(res, error, 'Error capturando foto patrimonial');
    }
}

async function listarFotos(req, res) {
    try {
        const fotos = await capitalMercaderiaService.listarFotosPatrimoniales(req.db);
        return res.json({ ok: true, fotos });
    } catch (error) {
        return resolverErrorHttp(res, error, 'Error listando fotos patrimoniales');
    }
}

async function obtenerDetalleFoto(req, res) {
    try {
        const foto = await capitalMercaderiaService.obtenerFotoPatrimonialPorId(req.db, req.params.id);
        return res.json({ ok: true, ...foto });
    } catch (error) {
        return resolverErrorHttp(res, error, 'Error obteniendo detalle de foto patrimonial');
    }
}

async function exportarCsvFoto(req, res) {
    try {
        const foto = await capitalMercaderiaService.obtenerFotoPatrimonialPorId(req.db, req.params.id);
        const csv = capitalMercaderiaService.generarCsvFotoPatrimonial(foto);
        const slugPeriodo = String(foto.cabecera.periodo_etiqueta || `foto_${foto.cabecera.id}`)
            .replace(/[^a-zA-Z0-9_-]+/g, '_')
            .replace(/^_+|_+$/g, '') || `foto_${foto.cabecera.id}`;
        const fileName = `monitor_patrimonial_${foto.cabecera.id}_${slugPeriodo}.csv`;

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        return res.send(csv);
    } catch (error) {
        return resolverErrorHttp(res, error, 'Error exportando CSV de foto patrimonial');
    }
}

module.exports = {
    obtenerMonitorVivo,
    capturarFoto,
    listarFotos,
    obtenerDetalleFoto,
    exportarCsvFoto
};
