'use strict';

/**
 * Servicio de Evidencias Multimedia para Retiros (Fotos WebP + Video Corto <= 15s MP4)
 * ------------------------------------------------------------------------------------
 * - Almacenamiento en disco fuera de Git y fuera de PostgreSQL:
 *     * Laboratorio / Windows: `<cwd>/data/retiros-evidencias` (o `RETIROS_MEDIA_DIR_LAB`)
 *     * Producción Linux:      `RETIROS_MEDIA_DIR || '/opt/lamda/retiros-evidencias'`
 * - Cola secuencial estricta (`concurrency = 1`, `-threads 1`) para proteger CPU y `:3004`.
 * - Metadatos preparados para futuro Legajo de Reclamo a Proveedores (sin datos del cliente).
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

let _sharpLib = null;
function obtenerSharp() {
    if (!_sharpLib) {
        _sharpLib = require('sharp');
    }
    return _sharpLib;
}

const MAX_FOTOS_POR_RETIRO = 4;
const MAX_FOTO_UPLOAD_BYTES = 12 * 1024 * 1024;
const MAX_FOTO_DIM = 1600;

const MAX_VIDEOS_POR_RETIRO = 1;
const MAX_VIDEO_DURATION_SEC = 15;
const MAX_VIDEO_UPLOAD_BYTES = 35 * 1024 * 1024;
const VIDEO_TRANSCODE_TIMEOUT_MS = 60000;

const CATEGORIAS_VALIDAS = new Set(['defecto', 'etiqueta_lote', 'envase', 'planta_mantenimiento']);
const ORIGENES_VALIDOS = new Set(['CHECKIN_PUBLICO', 'PORTAL_B2B', 'CHOFER', 'ADMIN', 'MANTENIMIENTO']);

let _cachedMediaBinaries = null;
function obtenerBinariosMultimedia() {
    if (_cachedMediaBinaries) return _cachedMediaBinaries;
    let ffmpegBin = null;
    let ffprobeBin = null;

    if (process.platform !== 'win32') {
        if (fs.existsSync('/usr/bin/ffmpeg')) ffmpegBin = '/usr/bin/ffmpeg';
        if (fs.existsSync('/usr/bin/ffprobe')) ffprobeBin = '/usr/bin/ffprobe';
    }
    if (!ffmpegBin) {
        try {
            const st = require('ffmpeg-static');
            if (typeof st === 'string' && fs.existsSync(st)) ffmpegBin = st;
        } catch (_) {}
    }
    if (!ffprobeBin) {
        try {
            const pr = require('ffprobe-static');
            const pPath = typeof pr === 'string' ? pr : pr?.path;
            if (pPath && fs.existsSync(pPath)) ffprobeBin = pPath;
        } catch (_) {}
    }

    _cachedMediaBinaries = {
        ffmpeg: ffmpegBin || 'ffmpeg',
        ffprobe: ffprobeBin || 'ffprobe'
    };
    return _cachedMediaBinaries;
}

// Cola secuencial estricta (concurrency = 1) para proteger CPU y WhatsApp (:3004)
let _colaVideoPromise = Promise.resolve();
function encolarTareaVideo(tareaFn) {
    const run = _colaVideoPromise.then(() => tareaFn());
    _colaVideoPromise = run.catch(() => {});
    return run;
}

function esModoLaboratorioEvidencias() {
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    return flagLab === 'true' || flagLab === '1' || dbName === 'etiquetas_pruebas';
}

function obtenerDirectorioEvidenciasRetiros() {
    if (esModoLaboratorioEvidencias()) {
        if (process.env.RETIROS_MEDIA_DIR_LAB) {
            return path.resolve(process.env.RETIROS_MEDIA_DIR_LAB);
        }
        return path.join(process.cwd(), 'data', 'retiros-evidencias');
    }
    if (process.env.RETIROS_MEDIA_DIR) {
        return path.resolve(process.env.RETIROS_MEDIA_DIR);
    }
    if (process.platform === 'win32') {
        return path.join(process.cwd(), 'data', 'retiros-evidencias');
    }
    return '/opt/lamda/retiros-evidencias';
}

function esUidEvidenciaSeguro(uid) {
    return /^ev_[a-f0-9]{16,32}$/i.test(String(uid || '').trim());
}

function generarUidEvidencia() {
    return `ev_${crypto.randomBytes(10).toString('hex')}`;
}

function normalizarCategoria(raw) {
    const clean = String(raw || '').trim().toLowerCase();
    return CATEGORIAS_VALIDAS.has(clean) ? clean : 'defecto';
}

function normalizarOrigenCarga(raw) {
    const clean = String(raw || '').trim().toUpperCase();
    return ORIGENES_VALIDOS.has(clean) ? clean : 'CHECKIN_PUBLICO';
}

function resolverRutaAbsolutaSegura(relPath) {
    const root = path.resolve(obtenerDirectorioEvidenciasRetiros());
    const cleanRel = String(relPath || '').replace(/^[/\\]+/, '');
    if (!cleanRel || cleanRel.includes('..')) {
        const err = new Error('Ruta multimedia inválida.');
        err.statusCode = 400;
        throw err;
    }
    const abs = path.resolve(root, cleanRel);
    const rootWithSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
    if (!abs.startsWith(rootWithSep)) {
        const err = new Error('Acceso fuera del reservorio multimedia denegado.');
        err.statusCode = 403;
        throw err;
    }
    return abs;
}

function construirSubcarpetaMensual() {
    const now = new Date();
    const yyyy = String(now.getUTCFullYear());
    const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
    return { yyyy, mm, relDir: `${yyyy}/${mm}` };
}

function ejecutarProcesoConTimeout(cmd, args, timeoutMs = VIDEO_TRANSCODE_TIMEOUT_MS, captureStdoutBuffer = false) {
    return new Promise((resolve, reject) => {
        const proc = spawn(cmd, args, { windowsHide: true });
        const stdoutChunks = [];
        const stderrChunks = [];
        let finalizado = false;

        const timer = setTimeout(() => {
            if (finalizado) return;
            finalizado = true;
            try { proc.kill('SIGKILL'); } catch (_) {}
            const err = new Error('El procesamiento del video superó el tiempo máximo permitido.');
            err.statusCode = 408;
            reject(err);
        }, timeoutMs);

        proc.stdout.on('data', (chunk) => {
            stdoutChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        proc.stderr.on('data', (chunk) => {
            if (stderrChunks.length < 24) {
                stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            }
        });

        proc.on('error', (err) => {
            if (finalizado) return;
            finalizado = true;
            clearTimeout(timer);
            reject(err);
        });

        proc.on('close', (code) => {
            if (finalizado) return;
            finalizado = true;
            clearTimeout(timer);
            const outBuf = Buffer.concat(stdoutChunks);
            const errTxt = Buffer.concat(stderrChunks).toString('utf8');
            if (code !== 0) {
                const err = new Error(errTxt.trim().split('\n').slice(-3).join(' ') || `Proceso finalizó con código ${code}`);
                err.code = code;
                return reject(err);
            }
            resolve({
                stdoutBuffer: outBuf,
                stdout: captureStdoutBuffer ? '' : outBuf.toString('utf8'),
                stderr: errTxt
            });
        });
    });
}

async function inspeccionarVideoConFfprobe(filePath, maxBytes = MAX_VIDEO_UPLOAD_BYTES) {
    if (!filePath || !fs.existsSync(filePath)) {
        const err = new Error('No se recibió un archivo de video válido.');
        err.statusCode = 400;
        throw err;
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 256) {
        const err = new Error('El archivo está vacío o dañado.');
        err.statusCode = 400;
        throw err;
    }
    if (stat.size > maxBytes) {
        const maxMb = Math.round(maxBytes / (1024 * 1024));
        const err = new Error(`El video supera el peso máximo permitido (${maxMb} MB).`);
        err.statusCode = 400;
        throw err;
    }

    const { ffprobe } = obtenerBinariosMultimedia();
    let parsed;
    try {
        const res = await ejecutarProcesoConTimeout(
            ffprobe,
            ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
            15000,
            false
        );
        parsed = JSON.parse(res.stdout || '{}');
    } catch (_) {
        const err = new Error('Archivo inválido o no reconocido como video. Subí un MP4, MOV o WebM real.');
        err.statusCode = 400;
        throw err;
    }

    const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
    const vStream = streams.find(
        s => s && s.codec_type === 'video' && !['mjpeg', 'png', 'gif', 'webp'].includes(String(s.codec_name || '').toLowerCase())
    );
    if (!vStream) {
        const err = new Error('El archivo no contiene una pista de video válida.');
        err.statusCode = 400;
        throw err;
    }

    const width = Number(vStream.width || 0);
    const height = Number(vStream.height || 0);
    if (width < 32 || height < 32) {
        const err = new Error('Las dimensiones del video son inválidas.');
        err.statusCode = 400;
        throw err;
    }

    const durFormat = Number(parsed?.format?.duration || 0);
    const durStream = Number(vStream.duration || 0);
    const durationRaw = durFormat > 0 ? durFormat : (durStream > 0 ? durStream : 0);
    if (!Number.isFinite(durationRaw) || durationRaw <= 0.1) {
        const err = new Error('No se pudo determinar una duración válida en el video.');
        err.statusCode = 400;
        throw err;
    }

    const aStream = streams.find(s => s && s.codec_type === 'audio') || null;
    return {
        width,
        height,
        duration_sec: durationRaw,
        tiene_audio: Boolean(aStream),
        video_codec: String(vStream.codec_name || '').toLowerCase(),
        bytes: stat.size
    };
}

async function contarCupoActual(db, { idOrden, codigoQrHash, tipoMedia }) {
    if (idOrden) {
        const r = await db.query(
            `SELECT COUNT(*)::int AS cnt
             FROM public.retiros_evidencias
             WHERE activo = true AND tipo_media = $1
               AND (id_orden_tratamiento = $2 OR ($3 <> '' AND codigo_qr_hash = $3))`,
            [tipoMedia, Number(idOrden), String(codigoQrHash || '').trim()]
        );
        return r.rows[0]?.cnt || 0;
    }
    const r = await db.query(
        `SELECT COUNT(*)::int AS cnt
         FROM public.retiros_evidencias
         WHERE activo = true AND tipo_media = $1 AND codigo_qr_hash = $2`,
        [tipoMedia, String(codigoQrHash || '').trim()]
    );
    return r.rows[0]?.cnt || 0;
}

function formatearFilaEvidencia(row) {
    if (!row) return null;
    return {
        id: Number(row.id),
        evidencia_uid: row.evidencia_uid,
        id_orden_tratamiento: row.id_orden_tratamiento !== null ? Number(row.id_orden_tratamiento) : null,
        codigo_qr_hash: row.codigo_qr_hash,
        id_mantenimiento_movimiento: row.id_mantenimiento_movimiento !== null ? Number(row.id_mantenimiento_movimiento) : null,
        tipo_media: row.tipo_media,
        categoria: row.categoria,
        articulo_numero: row.articulo_numero || null,
        numero_lote: row.numero_lote || null,
        proveedor_id: row.proveedor_id !== null ? Number(row.proveedor_id) : null,
        reclamo_proveedor_id: row.reclamo_proveedor_id !== null ? Number(row.reclamo_proveedor_id) : null,
        motivo_tecnico: row.motivo_tecnico || null,
        origen_carga: row.origen_carga,
        mime_type: row.mime_type,
        bytes: Number(row.bytes || 0),
        width: row.width !== null ? Number(row.width) : null,
        height: row.height !== null ? Number(row.height) : null,
        duration_sec: row.duration_sec !== null ? Number(row.duration_sec) : null,
        tiene_audio: Boolean(row.tiene_audio),
        recortado_max_sec: Boolean(row.recortado_max_sec),
        sha256: row.sha256,
        exif_eliminado: Boolean(row.exif_eliminado),
        apto_proveedor: Boolean(row.apto_proveedor),
        created_at: row.created_at
    };
}

async function agregarFotoEvidencia(db, {
    idOrden = null,
    codigoQrHash,
    idMantenimientoMovimiento = null,
    categoria = 'defecto',
    origenCarga = 'CHECKIN_PUBLICO',
    filePath = null,
    fileBuffer = null,
    articuloNumero = null,
    numeroLote = null,
    motivoTecnico = null
}) {
    const hash = String(codigoQrHash || '').trim();
    if (!hash) {
        const err = new Error('Falta identificador del retiro para adjuntar foto.');
        err.statusCode = 400;
        throw err;
    }

    try {
        const actuales = await contarCupoActual(db, { idOrden, codigoQrHash: hash, tipoMedia: 'foto' });
        if (actuales >= MAX_FOTOS_POR_RETIRO) {
            const err = new Error(`Máximo alcanzado: hasta ${MAX_FOTOS_POR_RETIRO} fotos por retiro.`);
            err.statusCode = 400;
            throw err;
        }

        let inputBuf = fileBuffer;
        if (!inputBuf && filePath) {
            const st = fs.statSync(filePath);
            if (st.size > MAX_FOTO_UPLOAD_BYTES) {
                const err = new Error('La foto supera el máximo permitido (12 MB).');
                err.statusCode = 400;
                throw err;
            }
            inputBuf = await fs.promises.readFile(filePath);
        }
        if (!Buffer.isBuffer(inputBuf) || inputBuf.length < 32) {
            const err = new Error('El archivo de imagen está vacío o es inválido.');
            err.statusCode = 400;
            throw err;
        }
        if (inputBuf.length > MAX_FOTO_UPLOAD_BYTES) {
            const err = new Error('La foto supera el máximo permitido (12 MB).');
            err.statusCode = 400;
            throw err;
        }

        let meta;
        try {
            meta = await obtenerSharp()(inputBuf, { failOnError: false }).metadata();
        } catch (_) {
            meta = null;
        }
        if (!meta || !meta.width || !meta.height) {
            const err = new Error('Archivo de imagen inválido. Subí una foto JPG, PNG, WebP o HEIC válida.');
            err.statusCode = 400;
            throw err;
        }

        // Sin .withMetadata(): elimina automáticamente EXIF/GPS del teléfono del cliente
        const out = await obtenerSharp()(inputBuf, { failOnError: false })
            .rotate()
            .resize(MAX_FOTO_DIM, MAX_FOTO_DIM, { fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 82, effort: 4 })
            .toBuffer({ resolveWithObject: true });

        const uid = generarUidEvidencia();
        const { relDir } = construirSubcarpetaMensual();
        const relPath = `${relDir}/${uid}.webp`;
        const absPath = resolverRutaAbsolutaSegura(relPath);
        await fs.promises.mkdir(path.dirname(absPath), { recursive: true });
        await fs.promises.writeFile(absPath, out.data);

        const sha256 = crypto.createHash('sha256').update(out.data).digest('hex');

        const ins = await db.query(
            `INSERT INTO public.retiros_evidencias (
                evidencia_uid, id_orden_tratamiento, codigo_qr_hash, id_mantenimiento_movimiento,
                tipo_media, categoria, articulo_numero, numero_lote, motivo_tecnico,
                origen_carga, ruta_relativa, poster_ruta_relativa, mime_type, bytes,
                width, height, duration_sec, tiene_audio, recortado_max_sec,
                sha256, exif_eliminado, apto_proveedor, activo
            ) VALUES (
                $1, $2, $3, $4,
                'foto', $5, $6, $7, $8,
                $9, $10, NULL, 'image/webp', $11,
                $12, $13, NULL, false, false,
                $14, true, true, true
            )
            RETURNING *`,
            [
                uid,
                idOrden ? Number(idOrden) : null,
                hash,
                idMantenimientoMovimiento ? Number(idMantenimientoMovimiento) : null,
                normalizarCategoria(categoria),
                articuloNumero ? String(articuloNumero).trim().slice(0, 60) : null,
                numeroLote ? String(numeroLote).trim().slice(0, 80) : null,
                motivoTecnico ? String(motivoTecnico).trim().slice(0, 180) : null,
                normalizarOrigenCarga(origenCarga),
                relPath,
                out.data.length,
                out.info.width,
                out.info.height,
                sha256
            ]
        );

        return formatearFilaEvidencia(ins.rows[0]);
    } finally {
        if (filePath && fs.existsSync(filePath)) {
            fs.promises.unlink(filePath).catch(() => {});
        }
    }
}

async function agregarVideoEvidencia(db, {
    idOrden = null,
    codigoQrHash,
    idMantenimientoMovimiento = null,
    categoria = 'defecto',
    origenCarga = 'CHECKIN_PUBLICO',
    tempFilePath,
    articuloNumero = null,
    numeroLote = null,
    motivoTecnico = null
}) {
    const hash = String(codigoQrHash || '').trim();
    if (!hash) {
        if (tempFilePath && fs.existsSync(tempFilePath)) fs.promises.unlink(tempFilePath).catch(() => {});
        const err = new Error('Falta identificador del retiro para adjuntar video.');
        err.statusCode = 400;
        throw err;
    }

    try {
        const actuales = await contarCupoActual(db, { idOrden, codigoQrHash: hash, tipoMedia: 'video' });
        if (actuales >= MAX_VIDEOS_POR_RETIRO) {
            const err = new Error(`Ya se subió ${MAX_VIDEOS_POR_RETIRO} video corto para este retiro. Eliminá el actual si querés reemplazarlo.`);
            err.statusCode = 400;
            throw err;
        }

        const probeIn = await inspeccionarVideoConFfprobe(tempFilePath, MAX_VIDEO_UPLOAD_BYTES);
        const recortado = probeIn.duration_sec > (MAX_VIDEO_DURATION_SEC + 0.4);

        return await encolarTareaVideo(async () => {
            const recheck = await contarCupoActual(db, { idOrden, codigoQrHash: hash, tipoMedia: 'video' });
            if (recheck >= MAX_VIDEOS_POR_RETIRO) {
                const err = new Error(`Ya existe ${MAX_VIDEOS_POR_RETIRO} video corto cargado en este retiro.`);
                err.statusCode = 400;
                throw err;
            }

            const uid = generarUidEvidencia();
            const { relDir } = construirSubcarpetaMensual();
            const relVideo = `${relDir}/${uid}.mp4`;
            const relPoster = `${relDir}/${uid}_poster.webp`;
            const absVideo = resolverRutaAbsolutaSegura(relVideo);
            const absTmpVideo = `${absVideo}.tmp.mp4`;
            const absPoster = resolverRutaAbsolutaSegura(relPoster);
            await fs.promises.mkdir(path.dirname(absVideo), { recursive: true });

            const { ffmpeg } = obtenerBinariosMultimedia();
            const vfFilter = "scale='min(720,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2";
            const ffArgs = [
                '-y',
                '-threads', '1',
                '-i', tempFilePath,
                '-t', String(MAX_VIDEO_DURATION_SEC),
                '-vf', vfFilter,
                '-c:v', 'libx264',
                '-preset', 'veryfast',
                '-profile:v', 'main',
                '-pix_fmt', 'yuv420p',
                '-crf', '26',
                '-maxrate', '1200k',
                '-bufsize', '2400k',
                '-r', '30'
            ];
            if (probeIn.tiene_audio) {
                ffArgs.push('-c:a', 'aac', '-b:a', '64k', '-ac', '1');
            } else {
                ffArgs.push('-an');
            }
            ffArgs.push('-movflags', '+faststart', '-threads', '1', absTmpVideo);

            let archivoFinalCreado = false;
            try {
                await ejecutarProcesoConTimeout(ffmpeg, ffArgs, VIDEO_TRANSCODE_TIMEOUT_MS, false);
                fs.renameSync(absTmpVideo, absVideo);
                archivoFinalCreado = true;

                const probeOut = await inspeccionarVideoConFfprobe(absVideo, MAX_VIDEO_UPLOAD_BYTES);
                const seekSec = Math.min(0.6, Math.max(0, Number((probeOut.duration_sec * 0.2).toFixed(2))));
                const frameRes = await ejecutarProcesoConTimeout(
                    ffmpeg,
                    ['-y', '-threads', '1', '-ss', String(seekSec), '-i', absVideo, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-'],
                    15000,
                    true
                );

                const posterBuf = await obtenerSharp()(frameRes.stdoutBuffer, { failOnError: false })
                    .resize(800, 800, { fit: 'inside', withoutEnlargement: true })
                    .webp({ quality: 80, effort: 4 })
                    .toBuffer();
                await fs.promises.writeFile(absPoster, posterBuf);

                const videoBuf = await fs.promises.readFile(absVideo);
                const sha256 = crypto.createHash('sha256').update(videoBuf).digest('hex');

                const ins = await db.query(
                    `INSERT INTO public.retiros_evidencias (
                        evidencia_uid, id_orden_tratamiento, codigo_qr_hash, id_mantenimiento_movimiento,
                        tipo_media, categoria, articulo_numero, numero_lote, motivo_tecnico,
                        origen_carga, ruta_relativa, poster_ruta_relativa, mime_type, bytes,
                        width, height, duration_sec, tiene_audio, recortado_max_sec,
                        sha256, exif_eliminado, apto_proveedor, activo
                    ) VALUES (
                        $1, $2, $3, $4,
                        'video', $5, $6, $7, $8,
                        $9, $10, $11, 'video/mp4', $12,
                        $13, $14, $15, $16, $17,
                        $18, true, true, true
                    )
                    RETURNING *`,
                    [
                        uid,
                        idOrden ? Number(idOrden) : null,
                        hash,
                        idMantenimientoMovimiento ? Number(idMantenimientoMovimiento) : null,
                        normalizarCategoria(categoria),
                        articuloNumero ? String(articuloNumero).trim().slice(0, 60) : null,
                        numeroLote ? String(numeroLote).trim().slice(0, 80) : null,
                        motivoTecnico ? String(motivoTecnico).trim().slice(0, 180) : null,
                        normalizarOrigenCarga(origenCarga),
                        relVideo,
                        relPoster,
                        videoBuf.length,
                        probeOut.width,
                        probeOut.height,
                        Number(probeOut.duration_sec.toFixed(1)),
                        Boolean(probeOut.tiene_audio),
                        recortado,
                        sha256
                    ]
                );

                return formatearFilaEvidencia(ins.rows[0]);
            } catch (err) {
                try { if (fs.existsSync(absTmpVideo)) fs.unlinkSync(absTmpVideo); } catch (_) {}
                if (archivoFinalCreado) {
                    try { if (fs.existsSync(absVideo)) fs.unlinkSync(absVideo); } catch (_) {}
                    try { if (fs.existsSync(absPoster)) fs.unlinkSync(absPoster); } catch (_) {}
                }
                throw err;
            }
        });
    } finally {
        if (tempFilePath && fs.existsSync(tempFilePath)) {
            fs.promises.unlink(tempFilePath).catch(() => {});
        }
    }
}

async function listarEvidencias(db, { idOrden = null, codigoQrHash = '' }) {
    const cleanHash = String(codigoQrHash || '').trim();
    if (!idOrden && !cleanHash) return [];

    const res = idOrden
        ? await db.query(
            `SELECT *
             FROM public.retiros_evidencias
             WHERE activo = true
               AND (id_orden_tratamiento = $1 OR ($2 <> '' AND codigo_qr_hash = $2))
             ORDER BY (CASE WHEN tipo_media = 'video' THEN 0 ELSE 1 END), created_at ASC`,
            [Number(idOrden), cleanHash]
        )
        : await db.query(
            `SELECT *
             FROM public.retiros_evidencias
             WHERE activo = true AND codigo_qr_hash = $1
             ORDER BY (CASE WHEN tipo_media = 'video' THEN 0 ELSE 1 END), created_at ASC`,
            [cleanHash]
        );

    return res.rows.map(formatearFilaEvidencia);
}

async function obtenerEvidenciaPorUid(db, uid) {
    if (!esUidEvidenciaSeguro(uid)) return null;
    const res = await db.query(
        'SELECT * FROM public.retiros_evidencias WHERE evidencia_uid = $1 AND activo = true LIMIT 1',
        [String(uid).trim()]
    );
    return res.rows[0] || null;
}

async function actualizarEvidencia(db, uid, { apto_proveedor, categoria }) {
    if (!esUidEvidenciaSeguro(uid)) {
        const err = new Error('Identificador de evidencia inválido.');
        err.statusCode = 400;
        throw err;
    }
    const sets = [];
    const params = [];
    if (apto_proveedor !== undefined) {
        params.push(Boolean(apto_proveedor));
        sets.push(`apto_proveedor = $${params.length}`);
    }
    if (categoria !== undefined) {
        params.push(normalizarCategoria(categoria));
        sets.push(`categoria = $${params.length}`);
    }
    if (sets.length === 0) {
        const current = await obtenerEvidenciaPorUid(db, uid);
        return formatearFilaEvidencia(current);
    }
    params.push(String(uid).trim());
    const upd = await db.query(
        `UPDATE public.retiros_evidencias
         SET ${sets.join(', ')}
         WHERE evidencia_uid = $${params.length} AND activo = true
         RETURNING *`,
        params
    );
    if (upd.rowCount === 0) {
        const err = new Error('Evidencia no encontrada.');
        err.statusCode = 404;
        throw err;
    }
    return formatearFilaEvidencia(upd.rows[0]);
}

async function eliminarEvidencia(db, uid, { codigoQrHashRestringido = null } = {}) {
    if (!esUidEvidenciaSeguro(uid)) {
        const err = new Error('Identificador de evidencia inválido.');
        err.statusCode = 400;
        throw err;
    }
    const row = await obtenerEvidenciaPorUid(db, uid);
    if (!row) {
        const err = new Error('Evidencia no encontrada.');
        err.statusCode = 404;
        throw err;
    }
    if (codigoQrHashRestringido && String(row.codigo_qr_hash) !== String(codigoQrHashRestringido)) {
        const err = new Error('No autorizado para eliminar esta evidencia.');
        err.statusCode = 403;
        throw err;
    }

    await db.query('DELETE FROM public.retiros_evidencias WHERE id = $1', [row.id]);
    try {
        const abs = resolverRutaAbsolutaSegura(row.ruta_relativa);
        if (fs.existsSync(abs)) await fs.promises.unlink(abs);
    } catch (_) {}
    if (row.poster_ruta_relativa) {
        try {
            const absP = resolverRutaAbsolutaSegura(row.poster_ruta_relativa);
            if (fs.existsSync(absP)) await fs.promises.unlink(absP);
        } catch (_) {}
    }
    return { deleted: true, evidencia_uid: row.evidencia_uid };
}

/**
 * Elimina de BD y de disco todas las evidencias asociadas a una orden o hash de staging
 * (ej. cuando el cliente anula su devolución B2B o administración la descarta).
 */
async function eliminarEvidenciasDeOrden(db, { idOrden = null, codigoQrHash = '' } = {}) {
    const ordNum = idOrden ? Number(idOrden) : null;
    const cleanHash = String(codigoQrHash || '').trim();
    if (!ordNum && !cleanHash) return { deletedCount: 0 };

    const res = await db.query(
        `SELECT id, ruta_relativa, poster_ruta_relativa
         FROM public.retiros_evidencias
         WHERE ($1::integer IS NOT NULL AND id_orden_tratamiento = $1::integer)
            OR ($2 <> '' AND codigo_qr_hash = $2)`,
        [ordNum, cleanHash]
    );
    if (res.rowCount === 0) return { deletedCount: 0 };

    const ids = res.rows.map(r => Number(r.id));
    await db.query('DELETE FROM public.retiros_evidencias WHERE id = ANY($1::bigint[])', [ids]);

    for (const r of res.rows) {
        for (const rel of [r.ruta_relativa, r.poster_ruta_relativa]) {
            if (!rel) continue;
            try {
                const abs = resolverRutaAbsolutaSegura(rel);
                if (fs.existsSync(abs)) await fs.promises.unlink(abs);
            } catch (_) {}
        }
    }
    return { deletedCount: ids.length };
}

async function sincronizarMetadatosEvidenciasOrden(db, {
    idOrden,
    codigoQrHash = '',
    articuloNumero = null,
    numeroLote = null,
    motivoTecnico = null,
    idMantenimientoMovimiento = null
}) {
    const cleanHash = String(codigoQrHash || '').trim();
    const ordIdNum = idOrden ? Number(idOrden) : null;
    if (!ordIdNum && !cleanHash) return 0;

    const res = await db.query(
        `UPDATE public.retiros_evidencias
         SET id_orden_tratamiento = COALESCE(id_orden_tratamiento, $1),
             articulo_numero = COALESCE(NULLIF($3, ''), articulo_numero),
             numero_lote = COALESCE(NULLIF($4, ''), numero_lote),
             motivo_tecnico = COALESCE(NULLIF($5, ''), motivo_tecnico),
             id_mantenimiento_movimiento = COALESCE($6, id_mantenimiento_movimiento)
         WHERE activo = true
           AND (
               ($1::integer IS NOT NULL AND id_orden_tratamiento = $1::integer)
               OR ($2 <> '' AND codigo_qr_hash = $2)
           )`,
        [
            ordIdNum,
            cleanHash,
            articuloNumero ? String(articuloNumero).trim().slice(0, 60) : '',
            numeroLote ? String(numeroLote).trim().slice(0, 80) : '',
            motivoTecnico ? String(motivoTecnico).trim().slice(0, 180) : '',
            idMantenimientoMovimiento ? Number(idMantenimientoMovimiento) : null
        ]
    );
    return res.rowCount || 0;
}

async function limpiarEvidenciasHuerfanasStaging(db, horas = 24) {
    try {
        const h = Math.max(1, parseInt(horas, 10) || 24);
        const res = await db.query(
            `SELECT id, ruta_relativa, poster_ruta_relativa
             FROM public.retiros_evidencias
             WHERE id_orden_tratamiento IS NULL
               AND created_at < NOW() - ($1::text || ' hours')::interval`,
            [String(h)]
        );
        if (res.rowCount === 0) return 0;

        for (const r of res.rows) {
            try {
                const abs = resolverRutaAbsolutaSegura(r.ruta_relativa);
                if (fs.existsSync(abs)) await fs.promises.unlink(abs);
            } catch (_) {}
            if (r.poster_ruta_relativa) {
                try {
                    const absP = resolverRutaAbsolutaSegura(r.poster_ruta_relativa);
                    if (fs.existsSync(absP)) await fs.promises.unlink(absP);
                } catch (_) {}
            }
        }
        const ids = res.rows.map(r => Number(r.id));
        await db.query('DELETE FROM public.retiros_evidencias WHERE id = ANY($1::bigint[])', [ids]);
        return ids.length;
    } catch (err) {
        console.warn('[EVIDENCIAS-RETIROS] Error limpiando staging huérfano:', err.message);
        return 0;
    }
}

function construirNombreAnonimoProveedor(evidencia) {
    const sanitizar = (val, fallback) => {
        const s = String(val || '')
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-zA-Z0-9_-]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 32);
        return s || fallback;
    };
    const sku = sanitizar(evidencia?.articulo_numero, 'SIN-SKU');
    const lote = sanitizar(evidencia?.numero_lote, 'SIN-LOTE');
    const uidTail = sanitizar(String(evidencia?.evidencia_uid || '').slice(-6), '000000');
    const ext = evidencia?.tipo_media === 'video' ? 'mp4' : 'webp';
    return `Evidencia_${sku}_Lote-${lote}_${uidTail}.${ext}`;
}

function servirArchivoConRange(req, res, absPath, contentType, { attachmentFilename = null } = {}) {
    if (!fs.existsSync(absPath)) {
        return res.status(404).json({ success: false, error: 'Archivo multimedia no encontrado en disco.' });
    }
    const stat = fs.statSync(absPath);
    const totalSize = stat.size;

    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    if (attachmentFilename) {
        res.setHeader('Content-Disposition', `attachment; filename="${attachmentFilename}"`);
    }

    const range = req.headers.range;
    if (range && typeof range === 'string' && range.startsWith('bytes=')) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const rawEnd = parts[1] ? parseInt(parts[1], 10) : (totalSize - 1);
        const end = Number.isFinite(rawEnd) ? Math.min(rawEnd, totalSize - 1) : (totalSize - 1);

        if (!Number.isFinite(start) || start < 0 || start >= totalSize || end < start) {
            res.setHeader('Content-Range', `bytes */${totalSize}`);
            return res.status(416).end();
        }

        const chunkSize = (end - start) + 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
        res.setHeader('Content-Length', chunkSize);
        const stream = fs.createReadStream(absPath, { start, end });
        stream.on('error', () => { if (!res.headersSent) res.status(500).end(); });
        return stream.pipe(res);
    }

    res.status(200);
    res.setHeader('Content-Length', totalSize);
    const stream = fs.createReadStream(absPath);
    stream.on('error', () => { if (!res.headersSent) res.status(500).end(); });
    return stream.pipe(res);
}

async function enviarDescargaAnonimaProveedor(req, res, evidencia) {
    const absPath = resolverRutaAbsolutaSegura(evidencia.ruta_relativa);
    if (!fs.existsSync(absPath)) {
        return res.status(404).json({ success: false, error: 'Archivo multimedia no encontrado en disco.' });
    }
    const filename = construirNombreAnonimoProveedor(evidencia);
    const mantenerAudio = String(req.query.con_audio || '') === '1';

    if (evidencia.tipo_media !== 'video' || !evidencia.tiene_audio || mantenerAudio) {
        return servirArchivoConRange(req, res, absPath, evidencia.mime_type || 'application/octet-stream', {
            attachmentFilename: filename
        });
    }

    // Remux rápido sin pista de audio (-c:v copy -an, < 50ms) para resguardar privacidad del cliente
    const tmpOut = path.join(os.tmpdir(), `lamda_anon_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.mp4`);
    const cleanup = () => {
        if (fs.existsSync(tmpOut)) fs.promises.unlink(tmpOut).catch(() => {});
    };

    try {
        const { ffmpeg } = obtenerBinariosMultimedia();
        await ejecutarProcesoConTimeout(
            ffmpeg,
            ['-y', '-threads', '1', '-i', absPath, '-c:v', 'copy', '-an', '-movflags', '+faststart', tmpOut],
            15000,
            false
        );

        const st = fs.statSync(tmpOut);
        res.status(200);
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Content-Length', st.size);
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');

        const stream = fs.createReadStream(tmpOut);
        res.on('finish', cleanup);
        res.on('close', cleanup);
        stream.on('error', () => {
            cleanup();
            if (!res.headersSent) res.status(500).end();
        });
        return stream.pipe(res);
    } catch (err) {
        cleanup();
        throw err;
    }
}

async function verificarJwtUsuarioSupabase(authHeader) {
    const raw = String(authHeader || '').trim();
    const m = raw.match(/^Bearer\s+(.+)$/i);
    if (!m) {
        const err = new Error('Token de sesión requerido.');
        err.statusCode = 401;
        throw err;
    }
    const token = m[1].trim();

    if (esModoLaboratorioEvidencias() && token === 'LAB-OFFLINE-TOKEN') {
        return { id: 'lab-demo', es_lab: true };
    }

    const supaUrl = String(process.env.SUPABASE_B2B_URL || '').replace(/\/+$/, '');
    const supaAnonOrService = process.env.SUPABASE_B2B_ANON_KEY || process.env.SUPABASE_B2B_SERVICE_KEY || '';
    if (!supaUrl || !supaAnonOrService) {
        const err = new Error('Validación B2B no configurada en este entorno.');
        err.statusCode = 503;
        throw err;
    }

    const resp = await fetch(`${supaUrl}/auth/v1/user`, {
        method: 'GET',
        headers: {
            'apikey': supaAnonOrService,
            'Authorization': `Bearer ${token}`
        },
        signal: AbortSignal.timeout(8000)
    });
    if (!resp.ok) {
        const err = new Error('Sesión B2B inválida o expirada.');
        err.statusCode = 401;
        throw err;
    }
    const userJson = await resp.json();
    if (!userJson || !userJson.id) {
        const err = new Error('Usuario B2B no verificado.');
        err.statusCode = 401;
        throw err;
    }
    return userJson;
}

module.exports = {
    MAX_FOTOS_POR_RETIRO,
    MAX_FOTO_UPLOAD_BYTES,
    MAX_FOTO_DIM,
    MAX_VIDEOS_POR_RETIRO,
    MAX_VIDEO_DURATION_SEC,
    MAX_VIDEO_UPLOAD_BYTES,
    obtenerBinariosMultimedia,
    esModoLaboratorioEvidencias,
    obtenerDirectorioEvidenciasRetiros,
    esUidEvidenciaSeguro,
    normalizarCategoria,
    normalizarOrigenCarga,
    resolverRutaAbsolutaSegura,
    agregarFotoEvidencia,
    agregarVideoEvidencia,
    listarEvidencias,
    obtenerEvidenciaPorUid,
    actualizarEvidencia,
    eliminarEvidencia,
    eliminarEvidenciasDeOrden,
    sincronizarMetadatosEvidenciasOrden,
    limpiarEvidenciasHuerfanasStaging,
    construirNombreAnonimoProveedor,
    servirArchivoConRange,
    enviarDescargaAnonimaProveedor,
    verificarJwtUsuarioSupabase
};
