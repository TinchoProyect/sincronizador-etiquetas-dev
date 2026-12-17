'use strict';

/**
 * Almacenamiento protegido de archivos del módulo Pool Mayorista B2B.
 * Guarda imágenes (WebP optimizadas vía sharp sin EXIF) y PDFs en disco externo
 * fuera de Git y fuera de PostgreSQL, registrando SHA-256 en public.pool_archivos.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_DIM_PX = 1600;

const CATEGORIAS_VALIDAS = new Set([
    'FOTO_LOTE',
    'CERTIFICADO_LOTE',
    'COTIZACION_FLETE_ADJUNTO',
    'COMPROBANTE_PAGO',
    'LIBERACION_ASISTIDA_ADJUNTO',
    'FACTURA_PRODUCTOR',
    'REMITO_TRANSPORTE',
    'FOTO_RECEPCION_GALPON',
    'FOTO_CUARENTENA',
    'FOTO_ENTREGA_LOCAL'
]);

const CATEGORIAS_PUBLICAS_LOTE = new Set(['FOTO_LOTE', 'CERTIFICADO_LOTE']);

function esModoLaboratorioMedia() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    return dbName === 'etiquetas_pruebas' || flagLab === 'true' || flagLab === '1';
}

function obtenerDirectorioPoolMedia() {
    if (esModoLaboratorioMedia()) {
        if (process.env.POOL_MEDIA_DIR_LAB) {
            return path.resolve(process.env.POOL_MEDIA_DIR_LAB);
        }
        return path.join(process.cwd(), 'data', 'pool-media');
    }
    if (process.env.POOL_MEDIA_DIR) {
        return path.resolve(process.env.POOL_MEDIA_DIR);
    }
    if (process.platform === 'win32') {
        return path.join(process.cwd(), 'data', 'pool-media');
    }
    return '/opt/lamda/pool-media';
}

function crearErrorHttp(statusCode, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
}

function detectarTipoPorMagicBytes(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
    // PDF: %PDF-
    if (buffer.slice(0, 5).toString('ascii') === '%PDF-') {
        return { kind: 'pdf', mime: 'application/pdf', ext: 'pdf' };
    }
    // PNG
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47) {
        return { kind: 'image', mime: 'image/png', ext: 'png' };
    }
    // JPEG
    if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) {
        return { kind: 'image', mime: 'image/jpeg', ext: 'jpg' };
    }
    // WEBP: RIFF....WEBP
    if (buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP') {
        return { kind: 'image', mime: 'image/webp', ext: 'webp' };
    }
    return null;
}

async function leerBufferArchivoInput(file) {
    if (!file) throw crearErrorHttp(400, 'Archivo requerido.');
    if (Buffer.isBuffer(file.buffer)) return file.buffer;
    if (file.path) return fs.promises.readFile(file.path);
    throw crearErrorHttp(400, 'Formato de carga de archivo inválido.');
}

/**
 * Procesa, valida magic bytes, guarda en disco y registra en public.pool_archivos.
 */
async function guardarArchivoPool({
    db,
    file,
    categoria,
    campanaId = null,
    ordenId = null,
    envioTroncalId = null,
    cotizacionId = null,
    actorTipo = 'SISTEMA',
    actorLabel = 'Sistema'
}) {
    const catNorm = String(categoria || '').trim().toUpperCase();
    if (!CATEGORIAS_VALIDAS.has(catNorm)) {
        throw crearErrorHttp(400, `Categoría de archivo inválida: ${catNorm}`);
    }

    const rawBuf = await leerBufferArchivoInput(file);
    const detected = detectarTipoPorMagicBytes(rawBuf);
    if (!detected) {
        throw crearErrorHttp(400, 'Formato no permitido. Solo se aceptan imágenes (JPG, PNG, WebP) o PDF.');
    }

    if (detected.kind === 'pdf' && rawBuf.length > MAX_PDF_BYTES) {
        throw crearErrorHttp(400, 'El PDF supera el máximo permitido de 10 MB.');
    }
    if (detected.kind === 'image' && rawBuf.length > MAX_IMAGE_BYTES) {
        throw crearErrorHttp(400, 'La imagen supera el máximo permitido de 8 MB.');
    }

    let finalBuf = rawBuf;
    let finalMime = detected.mime;
    let finalExt = detected.ext;

    if (detected.kind === 'image') {
        finalBuf = await sharp(rawBuf, { failOnError: false })
            .rotate()
            .resize(MAX_DIM_PX, MAX_DIM_PX, {
                fit: 'inside',
                withoutEnlargement: true
            })
            .webp({ quality: 82 })
            .toBuffer();
        finalMime = 'image/webp';
        finalExt = 'webp';
    }

    const sha256 = crypto.createHash('sha256').update(finalBuf).digest('hex');
    const archivoUid = `pm_${crypto.randomBytes(10).toString('hex')}`;
    const subDir = campanaId ? `campana_${Number(campanaId)}` : 'general';
    const fileName = `${archivoUid}.${finalExt}`;
    const relPath = `${subDir}/${fileName}`;
    const rootDir = obtenerDirectorioPoolMedia();
    const destDir = path.join(rootDir, subDir);

    await fs.promises.mkdir(destDir, { recursive: true });
    const absPath = path.join(destDir, fileName);
    await fs.promises.writeFile(absPath, finalBuf);

    const ins = await db.query(
        `INSERT INTO public.pool_archivos (
            archivo_uid, campana_id, orden_id, envio_troncal_id, cotizacion_id,
            categoria, nombre_original, ruta_relativa, mime_type, bytes, sha256,
            subido_por_actor_tipo, subido_por_actor_label, activo
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,TRUE)
        RETURNING *`,
        [
            archivoUid,
            campanaId ? Number(campanaId) : null,
            ordenId ? Number(ordenId) : null,
            envioTroncalId ? Number(envioTroncalId) : null,
            cotizacionId ? Number(cotizacionId) : null,
            catNorm,
            String(file.originalname || fileName).slice(0, 200),
            relPath,
            finalMime,
            finalBuf.length,
            sha256,
            String(actorTipo || 'SISTEMA'),
            String(actorLabel || 'Sistema').slice(0, 120)
        ]
    );

    const row = ins.rows[0];
    return {
        ...row,
        url_publica: `/api/public/pool/media/${row.archivo_uid}`
    };
}

/**
 * Crea un archivo WebP sintético limpio en disco (usado por seed demo de Laboratorio).
 */
async function guardarPngOWeBpBufferEnPool({
    db,
    buffer,
    nombreOriginal = 'lote_demo.webp',
    categoria = 'FOTO_LOTE',
    campanaId = null,
    actorTipo = 'SISTEMA',
    actorLabel = 'Seed Laboratorio'
}) {
    return guardarArchivoPool({
        db,
        file: { buffer, originalname: nombreOriginal },
        categoria,
        campanaId,
        actorTipo,
        actorLabel
    });
}

async function obtenerArchivoPoolPorUid(db, archivoUid) {
    const cleanUid = String(archivoUid || '').trim();
    if (!/^pm_[a-f0-9]{16,32}$/i.test(cleanUid)) {
        return null;
    }
    const res = await db.query(
        `SELECT * FROM public.pool_archivos WHERE archivo_uid = $1 AND activo = TRUE LIMIT 1`,
        [cleanUid]
    );
    if (res.rowCount === 0) return null;
    const row = res.rows[0];
    const rootDir = path.resolve(obtenerDirectorioPoolMedia());
    const absPath = path.resolve(rootDir, row.ruta_relativa);
    if (!absPath.startsWith(rootDir + path.sep)) {
        throw crearErrorHttp(403, 'Ruta de archivo inválida.');
    }
    return { row, absPath };
}

module.exports = {
    CATEGORIAS_VALIDAS,
    CATEGORIAS_PUBLICAS_LOTE,
    obtenerDirectorioPoolMedia,
    guardarArchivoPool,
    guardarPngOWeBpBufferEnPool,
    obtenerArchivoPoolPorUid
};
