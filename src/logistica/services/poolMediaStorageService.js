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

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 65 * 1024 * 1024;
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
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
    'FOTO_ENTREGA_LOCAL',
    'VIDEO_PLANTA',
    'VIDEO_PRODUCTO',
    'AUDIO_PRODUCTOR',
    'CONSULTA_MEDIA_FOTO',
    'CONSULTA_MEDIA_VIDEO',
    'CONSULTA_MEDIA_AUDIO',
    'FLETE_GUIA_CARGA',
    'FOTO_PLANTA_PRODUCTOR',
    'VIDEO_PLANTA_PRODUCTOR',
    'CERTIFICADO_PRODUCTOR',
    'LOGO_PRODUCTOR',
    'FACTURA_LAMDA_LOGISTICA',
    'LIQUIDACION_PDF',
    'PAQUETE_CONTABLE_XLSX',
    'FACTURAS_LOTE_ZIP',
    'EXTRACTO_BANCARIO_PRODUCTOR'
]);

const CATEGORIAS_PUBLICAS_LOTE = new Set([
    'FOTO_LOTE',
    'CERTIFICADO_LOTE',
    'VIDEO_PLANTA',
    'VIDEO_PRODUCTO',
    'AUDIO_PRODUCTOR',
    'CONSULTA_MEDIA_FOTO',
    'CONSULTA_MEDIA_VIDEO',
    'CONSULTA_MEDIA_AUDIO',
    'FOTO_PLANTA_PRODUCTOR',
    'VIDEO_PLANTA_PRODUCTOR',
    'CERTIFICADO_PRODUCTOR',
    'LOGO_PRODUCTOR'
]);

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

function detectarTipoPorMagicBytes(buffer, mimeHint = '') {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
    const hint = String(mimeHint || '').toLowerCase();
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
    // WAV: RIFF....WAVE
    if (buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WAVE') {
        return { kind: 'audio', mime: 'audio/wav', ext: 'wav' };
    }
    // OGG / Opus audio: OggS
    if (buffer.slice(0, 4).toString('ascii') === 'OggS') {
        return { kind: 'audio', mime: 'audio/ogg', ext: 'ogg' };
    }
    // MP3: ID3 or MPEG frame sync
    if (
        buffer.slice(0, 3).toString('ascii') === 'ID3' ||
        (buffer[0] === 0xFF && (buffer[1] === 0xFB || buffer[1] === 0xF3 || buffer[1] === 0xF2))
    ) {
        return { kind: 'audio', mime: 'audio/mpeg', ext: 'mp3' };
    }
    // WebM / Matroska (EBML 0x1A 0x45 0xDF 0xA3) -> audio or video depending on category/hint
    if (buffer[0] === 0x1A && buffer[1] === 0x45 && buffer[2] === 0xDF && buffer[3] === 0xA3) {
        if (hint.startsWith('audio/')) {
            return { kind: 'audio', mime: 'audio/webm', ext: 'webm' };
        }
        return { kind: 'video', mime: 'video/webm', ext: 'webm' };
    }
    // MP4 / M4A / MOV: ISO Base Media File Format (....ftyp)
    if (buffer.slice(4, 8).toString('ascii') === 'ftyp') {
        const brand = buffer.slice(8, 12).toString('ascii').trim();
        if (brand === 'M4A' || brand === 'mp42' && hint.startsWith('audio/') || hint.startsWith('audio/')) {
            return { kind: 'audio', mime: 'audio/mp4', ext: 'm4a' };
        }
        if (brand === 'qt') {
            return { kind: 'video', mime: 'video/quicktime', ext: 'mov' };
        }
        return { kind: 'video', mime: 'video/mp4', ext: 'mp4' };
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
    productorId = null,
    ordenId = null,
    envioTroncalId = null,
    cotizacionId = null,
    actorTipo = 'SISTEMA',
    actorLabel = 'Sistema',
    duracionSegundos = null
}) {
    const catNorm = String(categoria || '').trim().toUpperCase();
    if (!CATEGORIAS_VALIDAS.has(catNorm)) {
        throw crearErrorHttp(400, `Categoría de archivo inválida: ${catNorm}`);
    }

    const rawBuf = await leerBufferArchivoInput(file);
    const mimeHint = file.mimetype || (catNorm.includes('AUDIO') ? 'audio/webm' : '');
    let detected = detectarTipoPorMagicBytes(rawBuf, mimeHint);
    if (!detected) {
        throw crearErrorHttp(400, 'Formato no permitido. Se aceptan imágenes (JPG, PNG, WebP), PDF, videos (MP4/WebM/MOV) o audios (MP3/OGG/WebM/M4A/WAV).');
    }
    // Si una categoría es explícitamente de audio y subió WebM sin mimeHint claro, tratarlo como audio
    if (catNorm.includes('AUDIO') && detected.ext === 'webm') {
        detected = { kind: 'audio', mime: 'audio/webm', ext: 'webm' };
    }

    if (detected.kind === 'pdf' && rawBuf.length > MAX_PDF_BYTES) {
        throw crearErrorHttp(400, 'El PDF supera el máximo permitido de 10 MB.');
    }
    if (detected.kind === 'image' && rawBuf.length > MAX_IMAGE_BYTES) {
        throw crearErrorHttp(400, 'La imagen supera el máximo permitido de 20 MB.');
    }
    if (detected.kind === 'video' && rawBuf.length > MAX_VIDEO_BYTES) {
        throw crearErrorHttp(400, 'El video supera el máximo permitido de 65 MB.');
    }
    if (detected.kind === 'audio' && rawBuf.length > MAX_AUDIO_BYTES) {
        throw crearErrorHttp(400, 'El audio supera el máximo permitido de 12 MB.');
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
    const subDir = campanaId
        ? `campana_${Number(campanaId)}`
        : (productorId ? `productor_${Number(productorId)}` : 'general');
    const fileName = `${archivoUid}.${finalExt}`;
    const relPath = `${subDir}/${fileName}`;
    const rootDir = obtenerDirectorioPoolMedia();
    const destDir = path.join(rootDir, subDir);

    await fs.promises.mkdir(destDir, { recursive: true });
    const absPath = path.join(destDir, fileName);
    await fs.promises.writeFile(absPath, finalBuf);

    const ins = await db.query(
        `INSERT INTO public.pool_archivos (
            archivo_uid, campana_id, productor_id, orden_id, envio_troncal_id, cotizacion_id,
            categoria, nombre_original, ruta_relativa, mime_type, bytes, sha256,
            subido_por_actor_tipo, subido_por_actor_label, duracion_segundos, activo
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,TRUE)
        RETURNING *`,
        [
            archivoUid,
            campanaId ? Number(campanaId) : null,
            productorId ? Number(productorId) : null,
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
            String(actorLabel || 'Sistema').slice(0, 120),
            duracionSegundos ? Number(duracionSegundos) : null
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
    productorId = null,
    actorTipo = 'SISTEMA',
    actorLabel = 'Seed Laboratorio'
}) {
    return guardarArchivoPool({
        db,
        file: { buffer, originalname: nombreOriginal },
        categoria,
        campanaId,
        productorId,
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

/**
 * Persiste un archivo binario generado por el servidor (.pdf, .xlsx, .csv, .zip)
 * en disco protegido y en public.pool_archivos para descarga segura vía /api/public/pool/media/:uid.
 */
async function guardarArchivoBinarioPool({
    db,
    buffer,
    nombreOriginal = 'archivo.bin',
    mimeType = 'application/octet-stream',
    ext = 'bin',
    categoria,
    campanaId = null,
    productorId = null,
    ordenId = null,
    actorTipo = 'SISTEMA',
    actorLabel = 'LAMDA Sistema'
}) {
    const catNorm = String(categoria || '').trim().toUpperCase();
    if (!CATEGORIAS_VALIDAS.has(catNorm)) {
        throw crearErrorHttp(400, `Categoría de archivo inválida: ${catNorm}`);
    }
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw crearErrorHttp(400, 'Buffer de archivo vacío.');
    }
    const cleanExt = String(ext || 'bin').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const archivoUid = `pm_${crypto.randomBytes(10).toString('hex')}`;
    const subDir = campanaId
        ? `campana_${Number(campanaId)}`
        : (productorId ? `productor_${Number(productorId)}` : 'general');
    const fileName = `${archivoUid}.${cleanExt}`;
    const relPath = `${subDir}/${fileName}`;
    const rootDir = obtenerDirectorioPoolMedia();
    const destDir = path.join(rootDir, subDir);

    await fs.promises.mkdir(destDir, { recursive: true });
    await fs.promises.writeFile(path.join(destDir, fileName), buffer);

    const ins = await db.query(
        `INSERT INTO public.pool_archivos (
            archivo_uid, campana_id, productor_id, orden_id,
            categoria, nombre_original, ruta_relativa, mime_type, bytes, sha256,
            subido_por_actor_tipo, subido_por_actor_label, activo
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,TRUE)
        RETURNING *`,
        [
            archivoUid,
            campanaId ? Number(campanaId) : null,
            productorId ? Number(productorId) : null,
            ordenId ? Number(ordenId) : null,
            catNorm,
            String(nombreOriginal || fileName).slice(0, 200),
            relPath,
            String(mimeType || 'application/octet-stream').slice(0, 120),
            buffer.length,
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

module.exports = {
    CATEGORIAS_VALIDAS,
    CATEGORIAS_PUBLICAS_LOTE,
    obtenerDirectorioPoolMedia,
    guardarArchivoPool,
    guardarArchivoBinarioPool,
    guardarPngOWeBpBufferEnPool,
    obtenerArchivoPoolPorUid
};
