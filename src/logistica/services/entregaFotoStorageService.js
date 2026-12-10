'use strict';

/**
 * Servicio de almacenamiento de fotos opcionales de entrega en disco (fuera de Git y fuera de PostgreSQL).
 * Reutiliza la misma raíz de medios desacoplada que `nodosFotosService.js`:
 * - Laboratorio / Windows: `<cwd>/data/nodos-fotos/entregas/<nodoId>/`
 * - Producción Linux: `<NODOS_MEDIA_DIR || '/opt/lamda/nodos-fotos'>/entregas/<nodoId>/`
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_DIM_PX = 1200;

function esModoLaboratorioMedia() {
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    return flagLab === 'true' || flagLab === '1' || dbName === 'etiquetas_pruebas';
}

function obtenerDirectorioMediaNodos() {
    if (esModoLaboratorioMedia()) {
        if (process.env.NODOS_MEDIA_DIR_LAB) {
            return path.resolve(process.env.NODOS_MEDIA_DIR_LAB);
        }
        return path.join(process.cwd(), 'data', 'nodos-fotos');
    }
    if (process.env.NODOS_MEDIA_DIR) {
        return path.resolve(process.env.NODOS_MEDIA_DIR);
    }
    if (process.platform === 'win32') {
        return path.join(process.cwd(), 'data', 'nodos-fotos');
    }
    return '/opt/lamda/nodos-fotos';
}

function decodificarBase64Imagen(rawBase64) {
    const str = String(rawBase64 || '').trim();
    if (!str) {
        const err = new Error('Imagen vacía.');
        err.statusCode = 400;
        throw err;
    }
    const cleanB64 = str.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
    const buf = Buffer.from(cleanB64, 'base64');
    if (!Buffer.isBuffer(buf) || buf.length < 32) {
        const err = new Error('El archivo de imagen es inválido o está corrupto.');
        err.statusCode = 400;
        throw err;
    }
    if (buf.length > MAX_UPLOAD_BYTES) {
        const err = new Error('La foto de entrega supera el máximo permitido de 5 MB.');
        err.statusCode = 400;
        throw err;
    }
    return buf;
}

/**
 * Comprime y persiste la foto opcional de entrega de un pedido de Nodo en formato WebP.
 * @returns {Promise<{ foto_url: string, abs_path: string, bytes: number }>}
 */
async function guardarFotoEntregaNodo({ nodoId, pedidoId, base64Data }) {
    const nId = Number(nodoId);
    const pId = Number(pedidoId);
    if (!Number.isInteger(nId) || nId <= 0 || !Number.isInteger(pId) || pId <= 0) {
        const err = new Error('Identificadores inválidos para guardar foto de entrega.');
        err.statusCode = 400;
        throw err;
    }

    const inputBuf = decodificarBase64Imagen(base64Data);
    const webpBuf = await sharp(inputBuf, { failOnError: false })
        .rotate()
        .resize(MAX_DIM_PX, MAX_DIM_PX, {
            fit: 'inside',
            withoutEnlargement: true
        })
        .webp({ quality: 78 })
        .toBuffer();

    const hexRnd = crypto.randomBytes(8).toString('hex');
    const filename = `ent_${pId}_${hexRnd}.webp`;
    const dir = path.join(obtenerDirectorioMediaNodos(), 'entregas', String(nId));
    await fs.promises.mkdir(dir, { recursive: true });
    const absPath = path.join(dir, filename);
    await fs.promises.writeFile(absPath, webpBuf);

    return {
        foto_url: `/media/nodos/entregas/${nId}/${filename}`,
        abs_path: absPath,
        bytes: webpBuf.length
    };
}

async function eliminarFotoEntregaNodoPorUrl(fotoUrl) {
    const u = String(fotoUrl || '').trim();
    const m = u.match(/^\/media\/nodos\/entregas\/(\d+)\/(ent_\d+_[a-f0-9]{16}\.webp)$/i);
    if (!m) return false;
    const absPath = path.join(obtenerDirectorioMediaNodos(), 'entregas', m[1], m[2]);
    try {
        if (fs.existsSync(absPath)) {
            await fs.promises.unlink(absPath);
            return true;
        }
    } catch (_) {}
    return false;
}

module.exports = {
    obtenerDirectorioMediaNodos,
    guardarFotoEntregaNodo,
    eliminarFotoEntregaNodoPorUrl
};
