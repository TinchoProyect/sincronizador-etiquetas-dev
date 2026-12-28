'use strict';

/**
 * Servicio del Estudio de Voz LAMDA (Exclusivo Modo Laboratorio)
 * --------------------------------------------------------------
 *  - Administra la muestra base de 10 fragmentos de Martín (data/estudio-voz/muestras-martin/).
 *  - Escanea automáticamente las 3 familias de videos parametrizados:
 *      1) scripts/kit-comercios/comercios/*.json
 *      2) scripts/video-pool/productores/*.json (individuales y series C1..C5)
 *      3) scripts/kit-productores-etapa0/productores/*.json (si existe)
 *  - Normaliza con FFmpeg, respalda en data/estudio-voz/ y sincroniza hacia tmp/.../audio/.
 *  - Ejecuta render en segundo plano (1 job a la vez) con estandar | martin | grabada.
 *  - Levanta túnel HTTPS efímero aislado con cloudflared.exe + token de 30 min.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const express = require('express');
const QRCode = require('qrcode');
const { spawn } = require('child_process');
const videoTtsService = require('../../shared/videoTtsService');

const ROOT_DIR = path.resolve(__dirname, '../../..');
const ESTUDIO_ROOT = path.join(ROOT_DIR, 'data', 'estudio-voz');
const MUESTRA_TOMAS_DIR = path.join(ESTUDIO_ROOT, 'muestras-martin', 'tomas');
const MUESTRA_MP3_PATH = path.join(ESTUDIO_ROOT, 'muestras-martin', 'muestra_martin_ivc.mp3');
const VIDEOS_BACKUP_DIR = path.join(ESTUDIO_ROOT, 'videos');
const GUION_MUESTRA_PATH = path.join(ROOT_DIR, 'scripts', 'estudio-voz', 'guion-muestra-martin.json');
const ESTUDIO_HTML_PATH = path.join(ROOT_DIR, 'src', 'logistica', 'public', 'mobile', 'estudio-voz.html');

const DIR_KIT_COMERCIOS = path.join(ROOT_DIR, 'scripts', 'kit-comercios', 'comercios');
const DIR_VIDEO_POOL = path.join(ROOT_DIR, 'scripts', 'video-pool', 'productores');
const DIR_KIT_PRODUCTORES_ETAPA0 = path.join(ROOT_DIR, 'scripts', 'kit-productores-etapa0', 'productores');

const TUNNEL_TTL_MS = 30 * 60 * 1000;
const SAFE_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;

// Estado singleton de render en segundo plano
const renderState = {
    estado: 'IDLE', // IDLE | CORRIENDO | COMPLETADO | ERROR
    proyectoId: '',
    proyectoTitulo: '',
    modoVoz: '',
    startedAt: null,
    finishedAt: null,
    exitCode: null,
    error: '',
    videoUrl: '',
    sizeMb: null,
    logs: [],
    childProc: null
};

// Estado singleton de túnel HTTPS efímero para celular
const tunnelState = {
    activo: false,
    iniciando: false,
    proveedor: '',
    urlBase: '',
    urlAcceso: '',
    qrDataUrl: '',
    token: '',
    expiresAt: null,
    microPort: null,
    microServer: null,
    childProc: null,
    timer: null,
    error: ''
};

function esModoLaboratorioEstudioVoz() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    if (dbName === 'etiquetas') return false;
    return dbName === 'etiquetas_pruebas' || flagLab === 'true' || flagLab === '1';
}

function appendRenderLog(line) {
    const clean = String(line || '').replace(/\r/g, '').trim();
    if (!clean) return;
    const stamp = new Date().toLocaleTimeString('es-AR', { hour12: false });
    renderState.logs.push(`[${stamp}] ${clean}`);
    if (renderState.logs.length > 80) {
        renderState.logs = renderState.logs.slice(-80);
    }
}

function estimarDuracionTextoSeg(texto) {
    const len = String(texto || '').trim().length;
    if (!len) return 6;
    return Math.max(4, Math.round(len / 14));
}

function sanitizeFileSegment(raw) {
    const s = String(raw || '').trim();
    if (!s || !SAFE_SEGMENT_RE.test(s) || s.includes('..')) return '';
    return s;
}

function leerJsonSeguro(filePath) {
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (_) {
        return null;
    }
}

function listarArchivosJsonDir(dirPath) {
    if (!dirPath || !fs.existsSync(dirPath)) return [];
    try {
        return fs.readdirSync(dirPath)
            .filter(f => f.toLowerCase().endsWith('.json') && !f.toLowerCase().startsWith('registro-'))
            .sort()
            .map(f => path.join(dirPath, f));
    } catch (_) {
        return [];
    }
}

function resolverInfoVideoSalida(outputVideoRel) {
    if (!outputVideoRel) return { videoExiste: false, videoSizeMb: null, videoUpdatedAt: null };
    const absPath = path.resolve(ROOT_DIR, outputVideoRel);
    if (!absPath.startsWith(ROOT_DIR + path.sep)) {
        return { videoExiste: false, videoSizeMb: null, videoUpdatedAt: null };
    }
    if (!fs.existsSync(absPath)) {
        return { videoExiste: false, videoSizeMb: null, videoUpdatedAt: null };
    }
    try {
        const st = fs.statSync(absPath);
        return {
            videoExiste: st.isFile() && st.size > 0,
            videoSizeMb: Number((st.size / (1024 * 1024)).toFixed(2)),
            videoUpdatedAt: st.mtime.toISOString()
        };
    } catch (_) {
        return { videoExiste: false, videoSizeMb: null, videoUpdatedAt: null };
    }
}

function construirEscenasConEstado(slug, escenasRaw = []) {
    const backupDir = path.join(VIDEOS_BACKUP_DIR, slug);
    let grabadasCount = 0;
    let duracionGrabadaTotalSeg = 0;
    let duracionEstimadaTotalSeg = 0;

    const escenas = (Array.isArray(escenasRaw) ? escenasRaw : []).map((sc, idx) => {
        const escId = sanitizeFileSegment(sc.id) || `escena_${idx + 1}`;
        const texto = String(sc.tts_text || sc.texto || '').trim();
        const estSeg = estimarDuracionTextoSeg(texto);
        duracionEstimadaTotalSeg += estSeg;

        const wavPath = path.join(backupDir, `${escId}.wav`);
        const grabada = fs.existsSync(wavPath);
        let duracionSeg = 0;
        let updatedAt = null;
        if (grabada) {
            duracionSeg = Number(videoTtsService.leerDuracionWavSeg(wavPath).toFixed(2));
            try { updatedAt = fs.statSync(wavPath).mtime.toISOString(); } catch (_) {}
            grabadasCount += 1;
            duracionGrabadaTotalSeg += duracionSeg;
        }
        return {
            id: escId,
            orden: idx + 1,
            etiqueta: String(sc.etiqueta || `Escena ${idx + 1}`),
            titulo: String(sc.titulo || sc.etiqueta || `Escena ${idx + 1}`),
            texto,
            duracionEstimadaSeg: estSeg,
            grabada,
            duracionSeg,
            updatedAt,
            audioUrl: grabada ? `/api/logistica/estudio-voz/audio/video/${encodeURIComponent(slug)}/${encodeURIComponent(escId + '.wav')}` : ''
        };
    });

    return {
        escenas,
        totalEscenas: escenas.length,
        grabadasCount,
        todasGrabadas: escenas.length > 0 && grabadasCount === escenas.length,
        duracionGrabadaTotalSeg: Number(duracionGrabadaTotalSeg.toFixed(1)),
        duracionEstimadaTotalSeg
    };
}

function listarProyectosVideo() {
    const proyectos = [];

    // 1. Comercios Punto de Retiro (kit-comercios)
    for (const filePath of listarArchivosJsonDir(DIR_KIT_COMERCIOS)) {
        const cfg = leerJsonSeguro(filePath);
        if (!cfg || !cfg.slug || !Array.isArray(cfg.escenas) || cfg.escenas.length === 0) continue;
        const slug = sanitizeFileSegment(cfg.slug);
        if (!slug) continue;
        const configRel = path.relative(ROOT_DIR, filePath).replace(/\\/g, '/');
        const outputVideoRel = String(cfg.output_video_rel || cfg.output_rel || '').trim();
        const vidInfo = resolverInfoVideoSalida(outputVideoRel);
        const est = construirEscenasConEstado(slug, cfg.escenas);
        proyectos.push({
            proyectoId: `kit-comercios__${slug}`,
            familia: 'kit-comercios',
            familiaLabel: 'Comercios Punto de Retiro',
            slug,
            titulo: String(cfg.comercio_nombre || slug),
            subtitulo: [cfg.destinatario_saludo, cfg.barrio_localidad].filter(Boolean).join(' · '),
            configRel,
            scriptRel: 'scripts/generarKitComercioRetiro.js',
            tmpAudioDir: path.join(ROOT_DIR, 'tmp', 'kit-comercios', slug, 'audio'),
            outputVideoRel,
            esSerie: false,
            capsulaId: '',
            cfgRaw: cfg,
            ...vidInfo,
            ...est
        });
    }

    // 2. Pool Mayorista (video-pool: individuales y series)
    for (const filePath of listarArchivosJsonDir(DIR_VIDEO_POOL)) {
        const cfg = leerJsonSeguro(filePath);
        if (!cfg) continue;
        const configRel = path.relative(ROOT_DIR, filePath).replace(/\\/g, '/');

        if (Array.isArray(cfg.capsulas) && cfg.capsulas.length > 0) {
            for (const cap of cfg.capsulas) {
                if (!cap || !cap.slug || !Array.isArray(cap.escenas) || cap.escenas.length === 0) continue;
                const slug = sanitizeFileSegment(cap.slug);
                if (!slug) continue;
                const outputVideoRel = String(cap.output_rel || cap.output_video_rel || '').trim();
                const vidInfo = resolverInfoVideoSalida(outputVideoRel);
                const est = construirEscenasConEstado(slug, cap.escenas);
                proyectos.push({
                    proyectoId: `video-pool-serie__${slug}`,
                    familia: 'video-pool',
                    familiaLabel: 'Pool Mayorista',
                    slug,
                    titulo: `${cfg.marca || cfg.slug_base || 'Pool'} · ${cap.id} — ${cap.titulo_serie || cap.numero || slug}`,
                    subtitulo: [cfg.destinatario_nombre, cfg.ubicacion, cap.numero].filter(Boolean).join(' · '),
                    configRel,
                    scriptRel: 'scripts/generarVideoBienvenidaProductorPool.js',
                    tmpAudioDir: path.join(ROOT_DIR, 'tmp', 'video-pool', slug, 'audio'),
                    outputVideoRel,
                    esSerie: true,
                    capsulaId: String(cap.id || ''),
                    cfgRaw: { ...cap, slug, voz: cfg.voz },
                    ...vidInfo,
                    ...est
                });
            }
        } else if (cfg.slug && Array.isArray(cfg.escenas) && cfg.escenas.length > 0) {
            const slug = sanitizeFileSegment(cfg.slug);
            if (!slug) continue;
            const outputVideoRel = String(cfg.output_rel || cfg.output_video_rel || '').trim();
            const vidInfo = resolverInfoVideoSalida(outputVideoRel);
            const est = construirEscenasConEstado(slug, cfg.escenas);
            proyectos.push({
                proyectoId: `video-pool__${slug}`,
                familia: 'video-pool',
                familiaLabel: 'Pool Mayorista',
                slug,
                titulo: `${cfg.marca || slug}${cfg.destinatario_nombre ? ` (${cfg.destinatario_nombre})` : ''}`,
                subtitulo: [cfg.razon_social, cfg.ubicacion].filter(Boolean).join(' · '),
                configRel,
                scriptRel: 'scripts/generarVideoBienvenidaProductorPool.js',
                tmpAudioDir: path.join(ROOT_DIR, 'tmp', 'video-pool', slug, 'audio'),
                outputVideoRel,
                esSerie: false,
                capsulaId: '',
                cfgRaw: cfg,
                ...vidInfo,
                ...est
            });
        }
    }

    // 3. Productores Etapa 0 (kit-productores-etapa0 — tolerante si la carpeta no existe)
    for (const filePath of listarArchivosJsonDir(DIR_KIT_PRODUCTORES_ETAPA0)) {
        const cfg = leerJsonSeguro(filePath);
        if (!cfg || !cfg.slug || !Array.isArray(cfg.escenas) || cfg.escenas.length === 0) continue;
        const slug = sanitizeFileSegment(cfg.slug);
        if (!slug) continue;
        const configRel = path.relative(ROOT_DIR, filePath).replace(/\\/g, '/');
        const outputVideoRel = String(cfg.output_video_rel || cfg.output_rel || '').trim();
        const vidInfo = resolverInfoVideoSalida(outputVideoRel);
        const est = construirEscenasConEstado(slug, cfg.escenas);
        proyectos.push({
            proyectoId: `kit-productores-etapa0__${slug}`,
            familia: 'kit-productores-etapa0',
            familiaLabel: 'Productores Etapa 0',
            slug,
            titulo: String(cfg.marca_display || cfg.razon_social || slug),
            subtitulo: [cfg.destinatario_saludo, cfg.origen_foco].filter(Boolean).join(' · '),
            configRel,
            scriptRel: 'scripts/generarKitProductorEtapa0.js',
            tmpAudioDir: path.join(ROOT_DIR, 'tmp', 'kit-productores-etapa0', slug, 'audio'),
            outputVideoRel,
            esSerie: false,
            capsulaId: '',
            cfgRaw: cfg,
            ...vidInfo,
            ...est
        });
    }

    return proyectos;
}

function proyectarResumenPublico(p) {
    return {
        proyectoId: p.proyectoId,
        familia: p.familia,
        familiaLabel: p.familiaLabel,
        slug: p.slug,
        titulo: p.titulo,
        subtitulo: p.subtitulo,
        configRel: p.configRel,
        outputVideoRel: p.outputVideoRel,
        esSerie: p.esSerie,
        capsulaId: p.capsulaId,
        videoExiste: p.videoExiste,
        videoSizeMb: p.videoSizeMb,
        videoUpdatedAt: p.videoUpdatedAt,
        videoUrl: p.videoExiste ? `/api/logistica/estudio-voz/video-generado/${encodeURIComponent(p.proyectoId)}` : '',
        totalEscenas: p.totalEscenas,
        grabadasCount: p.grabadasCount,
        todasGrabadas: p.todasGrabadas,
        duracionGrabadaTotalSeg: p.duracionGrabadaTotalSeg,
        duracionEstimadaTotalSeg: p.duracionEstimadaTotalSeg,
        escenas: p.escenas
    };
}

function obtenerProyectoPorId(proyectoId) {
    const id = String(proyectoId || '').trim();
    if (!id) return null;
    return listarProyectosVideo().find(p => p.proyectoId === id) || null;
}

function obtenerEstadoMuestra() {
    const guion = leerJsonSeguro(GUION_MUESTRA_PATH) || {
        id: 'muestra_martin_base',
        titulo: 'Muestra Base de Voz de Martín',
        descripcion: '',
        objetivo_duracion_seg: 140,
        fragmentos: []
    };

    let grabadosCount = 0;
    let duracionGrabadaTotalSeg = 0;
    let duracionEstimadaTotalSeg = 0;

    const fragmentos = (guion.fragmentos || []).map((frag, idx) => {
        const fragId = sanitizeFileSegment(frag.id) || `frag_${idx + 1}`;
        const estSeg = Number(frag.duracion_est_seg) || estimarDuracionTextoSeg(frag.texto);
        duracionEstimadaTotalSeg += estSeg;
        const wavPath = path.join(MUESTRA_TOMAS_DIR, `${fragId}.wav`);
        const grabado = fs.existsSync(wavPath);
        let duracionSeg = 0;
        let updatedAt = null;
        if (grabado) {
            duracionSeg = Number(videoTtsService.leerDuracionWavSeg(wavPath).toFixed(2));
            try { updatedAt = fs.statSync(wavPath).mtime.toISOString(); } catch (_) {}
            grabadosCount += 1;
            duracionGrabadaTotalSeg += duracionSeg;
        }
        return {
            id: fragId,
            orden: Number(frag.orden) || (idx + 1),
            etiqueta: String(frag.etiqueta || `Fragmento ${idx + 1}`),
            tip: String(frag.tip || ''),
            texto: String(frag.texto || ''),
            duracionEstimadaSeg: estSeg,
            grabada: grabado,
            duracionSeg,
            updatedAt,
            audioUrl: grabado ? `/api/logistica/estudio-voz/audio/muestra/tomas/${encodeURIComponent(fragId + '.wav')}` : ''
        };
    });

    let mp3Existe = fs.existsSync(MUESTRA_MP3_PATH);
    let mp3DurationSeg = 0;
    let mp3SizeKb = null;
    let mp3UpdatedAt = null;
    if (mp3Existe) {
        try {
            const st = fs.statSync(MUESTRA_MP3_PATH);
            mp3Existe = st.isFile() && st.size > 0;
            if (mp3Existe) {
                mp3SizeKb = Number((st.size / 1024).toFixed(1));
                mp3UpdatedAt = st.mtime.toISOString();
                mp3DurationSeg = Number(videoTtsService.leerDuracionWavSeg(MUESTRA_MP3_PATH).toFixed(1));
            }
        } catch (_) {
            mp3Existe = false;
        }
    }

    return {
        id: guion.id || 'muestra_martin_base',
        titulo: guion.titulo || 'Muestra Base de Voz de Martín',
        descripcion: guion.descripcion || '',
        objetivoDuracionSeg: Number(guion.objetivo_duracion_seg || 140),
        totalFragmentos: fragmentos.length,
        grabadosCount,
        todosGrabados: fragmentos.length > 0 && grabadosCount === fragmentos.length,
        duracionGrabadaTotalSeg: Number(duracionGrabadaTotalSeg.toFixed(1)),
        duracionEstimadaTotalSeg,
        mp3Existe,
        mp3DurationSeg,
        mp3SizeKb,
        mp3UpdatedAt,
        mp3Url: mp3Existe ? '/api/logistica/estudio-voz/audio/muestra/final/muestra_martin_ivc.mp3' : '',
        fragmentos
    };
}

function guardarTomaAudio({ tipo, proyectoId = '', fragmentoId, buffer, originalName = 'toma.webm' }) {
    if (!buffer || !Buffer.isBuffer(buffer) || buffer.length < 100) {
        throw new Error('El audio recibido está vacío o es demasiado corto.');
    }
    const fragId = sanitizeFileSegment(fragmentoId);
    if (!fragId) {
        throw new Error('Identificador de fragmento inválido.');
    }

    const extRaw = path.extname(String(originalName || '')).toLowerCase();
    const extSafe = /^\.[a-z0-9]{2,5}$/.test(extRaw) ? extRaw : '.webm';

    if (tipo === 'muestra') {
        const estado = obtenerEstadoMuestra();
        const existeFrag = estado.fragmentos.some(f => f.id === fragId);
        if (!existeFrag) {
            throw new Error(`Fragmento "${fragId}" no pertenece al guion de muestra base.`);
        }
        fs.mkdirSync(MUESTRA_TOMAS_DIR, { recursive: true });
        const incoming = path.join(MUESTRA_TOMAS_DIR, `_incoming_${Date.now()}_${fragId}${extSafe}`);
        const outWav = path.join(MUESTRA_TOMAS_DIR, `${fragId}.wav`);
        try {
            fs.writeFileSync(incoming, buffer);
            const norm = videoTtsService.normalizarAudioParaMuestraClon(incoming, outWav);
            if (!norm.durationSec || norm.durationSec < 0.3) {
                throw new Error('El audio quedó demasiado corto después de recortar silencios. Probá grabar de nuevo.');
            }
            return {
                ok: true,
                tipo: 'muestra',
                fragmentoId: fragId,
                durationSec: Number(norm.durationSec.toFixed(2)),
                audioUrl: `/api/logistica/estudio-voz/audio/muestra/tomas/${encodeURIComponent(fragId + '.wav')}`,
                muestra: obtenerEstadoMuestra()
            };
        } finally {
            try { if (fs.existsSync(incoming)) fs.unlinkSync(incoming); } catch (_) {}
        }
    }

    if (tipo === 'video') {
        const proy = obtenerProyectoPorId(proyectoId);
        if (!proy) {
            throw new Error(`Proyecto de video no encontrado: "${proyectoId}".`);
        }
        const existeEsc = proy.escenas.some(e => e.id === fragId);
        if (!existeEsc) {
            throw new Error(`Escena "${fragId}" no pertenece al proyecto "${proy.titulo}".`);
        }
        const backupDir = path.join(VIDEOS_BACKUP_DIR, proy.slug);
        fs.mkdirSync(backupDir, { recursive: true });
        fs.mkdirSync(proy.tmpAudioDir, { recursive: true });

        const incoming = path.join(backupDir, `_incoming_${Date.now()}_${fragId}${extSafe}`);
        const outWav = path.join(backupDir, `${fragId}.wav`);
        const tmpWav = path.join(proy.tmpAudioDir, `${fragId}.wav`);
        try {
            fs.writeFileSync(incoming, buffer);
            const norm = videoTtsService.normalizarAudioParaEscena(incoming, outWav, {
                atempo: 1.0,
                aplicarLimpiezaMicrofono: true
            });
            if (!norm.durationSec || norm.durationSec < 0.3) {
                throw new Error('El audio quedó demasiado corto después de recortar silencios. Probá grabar de nuevo.');
            }
            // Sincronización automática con la carpeta tmp/.../audio/ del motor de video
            fs.copyFileSync(outWav, tmpWav);
            const actualizado = obtenerProyectoPorId(proy.proyectoId);
            return {
                ok: true,
                tipo: 'video',
                proyectoId: proy.proyectoId,
                fragmentoId: fragId,
                durationSec: Number(norm.durationSec.toFixed(2)),
                audioUrl: `/api/logistica/estudio-voz/audio/video/${encodeURIComponent(proy.slug)}/${encodeURIComponent(fragId + '.wav')}`,
                proyecto: proyectarResumenPublico(actualizado)
            };
        } finally {
            try { if (fs.existsSync(incoming)) fs.unlinkSync(incoming); } catch (_) {}
        }
    }

    throw new Error('Tipo de grabación inválido (debe ser "muestra" o "video").');
}

function eliminarTomaAudio({ tipo, proyectoId = '', fragmentoId }) {
    const fragId = sanitizeFileSegment(fragmentoId);
    if (!fragId) throw new Error('Identificador de fragmento inválido.');

    if (tipo === 'muestra') {
        const wavPath = path.join(MUESTRA_TOMAS_DIR, `${fragId}.wav`);
        if (fs.existsSync(wavPath)) fs.unlinkSync(wavPath);
        return { ok: true, tipo: 'muestra', fragmentoId: fragId, muestra: obtenerEstadoMuestra() };
    }
    if (tipo === 'video') {
        const proy = obtenerProyectoPorId(proyectoId);
        if (!proy) throw new Error('Proyecto no encontrado.');
        const wavPath = path.join(VIDEOS_BACKUP_DIR, proy.slug, `${fragId}.wav`);
        const tmpWav = path.join(proy.tmpAudioDir, `${fragId}.wav`);
        if (fs.existsSync(wavPath)) fs.unlinkSync(wavPath);
        if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
        return {
            ok: true,
            tipo: 'video',
            proyectoId: proy.proyectoId,
            fragmentoId: fragId,
            proyecto: proyectarResumenPublico(obtenerProyectoPorId(proy.proyectoId))
        };
    }
    throw new Error('Tipo de toma inválido.');
}

function armarMuestraFinalMp3() {
    const estado = obtenerEstadoMuestra();
    const grabados = estado.fragmentos.filter(f => f.grabada);
    if (grabados.length === 0) {
        throw new Error('Todavía no grabaste ningún fragmento para armar la muestra.');
    }
    const wavPaths = grabados.map(f => path.join(MUESTRA_TOMAS_DIR, `${f.id}.wav`));
    const res = videoTtsService.concatenarMuestraClonMp3(wavPaths, MUESTRA_MP3_PATH, 0.40);
    return {
        ok: true,
        ...res,
        mp3Url: '/api/logistica/estudio-voz/audio/muestra/final/muestra_martin_ivc.mp3',
        muestra: obtenerEstadoMuestra()
    };
}

function resolverRutaAudioSegura({ tipo, scope, file }) {
    const scopeSafe = sanitizeFileSegment(scope);
    const fileSafe = sanitizeFileSegment(file);
    if (!fileSafe) return null;

    if (tipo === 'muestra' && scopeSafe === 'tomas' && fileSafe.endsWith('.wav')) {
        const full = path.resolve(MUESTRA_TOMAS_DIR, fileSafe);
        return full.startsWith(MUESTRA_TOMAS_DIR + path.sep) && fs.existsSync(full) ? full : null;
    }
    if (tipo === 'muestra' && scopeSafe === 'final' && fileSafe === 'muestra_martin_ivc.mp3') {
        return fs.existsSync(MUESTRA_MP3_PATH) ? MUESTRA_MP3_PATH : null;
    }
    if (tipo === 'video' && scopeSafe && fileSafe.endsWith('.wav')) {
        const full = path.resolve(VIDEOS_BACKUP_DIR, scopeSafe, fileSafe);
        return full.startsWith(VIDEOS_BACKUP_DIR + path.sep) && fs.existsSync(full) ? full : null;
    }
    return null;
}

function obtenerEstadoRenderPublico() {
    return {
        estado: renderState.estado,
        proyectoId: renderState.proyectoId,
        proyectoTitulo: renderState.proyectoTitulo,
        modoVoz: renderState.modoVoz,
        startedAt: renderState.startedAt,
        finishedAt: renderState.finishedAt,
        exitCode: renderState.exitCode,
        error: renderState.error,
        videoUrl: renderState.videoUrl,
        sizeMb: renderState.sizeMb,
        logs: renderState.logs.slice(-30)
    };
}

async function iniciarRenderVideo({ proyectoId, modoVoz }) {
    if (renderState.estado === 'CORRIENDO') {
        throw new Error(`Ya hay un render en curso (${renderState.proyectoTitulo}). Esperá a que termine.`);
    }
    const proy = obtenerProyectoPorId(proyectoId);
    if (!proy) {
        throw new Error(`Proyecto de video no encontrado: "${proyectoId}".`);
    }
    const scriptAbs = path.resolve(ROOT_DIR, proy.scriptRel);
    if (!fs.existsSync(scriptAbs)) {
        throw new Error(`No se encontró el script generador en disco: ${proy.scriptRel}`);
    }

    const modo = videoTtsService.normalizarModoVoz(modoVoz || 'estandar');
    if (modo === 'grabada' && !proy.todasGrabadas) {
        throw new Error(`Faltan escenas grabadas (${proy.grabadasCount}/${proy.totalEscenas}). Grabá todas las escenas antes de renderizar con voz real.`);
    }
    if (modo === 'martin') {
        const cred = videoTtsService.leerCredencialesElevenLabsEnCaliente();
        if (!cred.listoParaSintetizar) {
            throw new Error('Para usar la voz clonada de Martín necesitás configurar ELEVENLABS_API_KEY en .env y el voice_id desde el Estudio de Voz.');
        }
    }

    // Resetear estado
    renderState.estado = 'CORRIENDO';
    renderState.proyectoId = proy.proyectoId;
    renderState.proyectoTitulo = proy.titulo;
    renderState.modoVoz = modo;
    renderState.startedAt = new Date().toISOString();
    renderState.finishedAt = null;
    renderState.exitCode = null;
    renderState.error = '';
    renderState.videoUrl = '';
    renderState.sizeMb = null;
    renderState.logs = [];
    appendRenderLog(`Iniciando render: ${proy.titulo} (voz=${modo})`);

    const ejecutarProceso = (args) => {
        appendRenderLog(`Ejecutando ${path.basename(args[0])}...`);
        const child = spawn(process.execPath, args, {
            cwd: ROOT_DIR,
            env: {
                ...process.env,
                LAMDA_MODO_LABORATORIO: 'true',
                DB_NAME: 'etiquetas_pruebas'
            },
            stdio: ['ignore', 'pipe', 'pipe']
        });
        renderState.childProc = child;

        const handleData = (chunk) => {
            const lines = String(chunk || '').split(/\r?\n/);
            for (const ln of lines) {
                if (ln.trim()) appendRenderLog(ln);
            }
        };
        child.stdout.on('data', handleData);
        child.stderr.on('data', handleData);

        child.on('error', (err) => {
            renderState.childProc = null;
            renderState.estado = 'ERROR';
            renderState.finishedAt = new Date().toISOString();
            renderState.error = err.message;
            appendRenderLog(`Error al ejecutar proceso: ${err.message}`);
        });

        child.on('close', (code) => {
            renderState.childProc = null;
            renderState.exitCode = code;
            renderState.finishedAt = new Date().toISOString();
            if (code === 0) {
                const vid = resolverInfoVideoSalida(proy.outputVideoRel);
                renderState.estado = 'COMPLETADO';
                renderState.sizeMb = vid.videoSizeMb;
                renderState.videoUrl = vid.videoExiste
                    ? `/api/logistica/estudio-voz/video-generado/${encodeURIComponent(proy.proyectoId)}?t=${Date.now()}`
                    : '';
                appendRenderLog(`Render finalizado OK${vid.videoSizeMb ? ` (${vid.videoSizeMb} MB)` : ''}.`);
            } else {
                renderState.estado = 'ERROR';
                renderState.error = `El generador salió con código ${code}. Revisá los últimos mensajes.`;
                appendRenderLog(`Render falló con código ${code}.`);
            }
        });
    };

    // Sincronizar WAVs grabados hacia tmp/.../audio/ si el modo es grabada
    if (modo === 'grabada') {
        fs.mkdirSync(proy.tmpAudioDir, { recursive: true });
        for (const esc of proy.escenas) {
            const src = path.join(VIDEOS_BACKUP_DIR, proy.slug, `${esc.id}.wav`);
            const dst = path.join(proy.tmpAudioDir, `${esc.id}.wav`);
            if (fs.existsSync(src)) fs.copyFileSync(src, dst);
        }
        appendRenderLog(`Audios grabados sincronizados (${proy.totalEscenas}/${proy.totalEscenas}) en tmp.`);
    }

    if (proy.familia === 'kit-comercios') {
        const args = [scriptAbs, '--config', proy.configRel, '--solo-video', `--voz=${modo}`];
        if (modo === 'grabada') args.push('--reuse-audio');
        ejecutarProceso(args);
        return { ok: true, render: obtenerEstadoRenderPublico() };
    }

    if (proy.familia === 'video-pool') {
        const args = proy.esSerie
            ? [scriptAbs, '--serie', proy.configRel, '--only', proy.capsulaId, `--voz=${modo}`]
            : [scriptAbs, '--config', proy.configRel, `--voz=${modo}`];
        if (modo === 'grabada') args.push('--reuse-audio');
        ejecutarProceso(args);
        return { ok: true, render: obtenerEstadoRenderPublico() };
    }

    // Familia 3: kit-productores-etapa0 (sin modificar generarKitProductorEtapa0.js)
    // Pre-sintetizamos con videoTtsService cuando el modo es estandar o martin, luego corremos --reuse-audio
    (async () => {
        try {
            if (modo === 'martin' || modo === 'estandar') {
                fs.mkdirSync(proy.tmpAudioDir, { recursive: true });
                const escenasRaw = proy.cfgRaw?.escenas || [];
                for (let i = 0; i < escenasRaw.length; i++) {
                    const esc = escenasRaw[i];
                    appendRenderLog(`Sintetizando escena ${i + 1}/${escenasRaw.length} (${esc.id}) con voz "${modo}"...`);
                    await videoTtsService.sintetizarEscenaTts({
                        cfg: proy.cfgRaw,
                        escena: esc,
                        audioDir: proy.tmpAudioDir,
                        modoVoz: modo,
                        previousText: escenasRaw[i - 1]?.tts_text || '',
                        nextText: escenasRaw[i + 1]?.tts_text || '',
                        moduloIa: 'PRODUCCION_LOTES',
                        detallePrefix: 'TTS Kit Productor Etapa 0'
                    });
                }
            }
            ejecutarProceso([scriptAbs, '--config', proy.configRel, '--solo-video', '--reuse-audio']);
        } catch (err) {
            renderState.estado = 'ERROR';
            renderState.finishedAt = new Date().toISOString();
            renderState.error = err.message;
            appendRenderLog(`Error preparando audio Etapa 0: ${err.message}`);
        }
    })();

    return { ok: true, render: obtenerEstadoRenderPublico() };
}

// ============================================================================
// TÚNEL HTTPS EFÍMERO CON CLOUDFLARED + TOKEN DE 30 MIN + FALLBACK LAN
// ============================================================================
function localizarBinarioCloudflared() {
    const candidatos = [
        'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
        'C:\\Program Files\\cloudflared\\cloudflared.exe',
        'C:\\Cloudflared\\cloudflared.exe',
        '/usr/local/bin/cloudflared',
        '/usr/bin/cloudflared'
    ];
    for (const c of candidatos) {
        try {
            if (fs.existsSync(c)) return c;
        } catch (_) {}
    }
    return 'cloudflared';
}

function obtenerIpLanPrincipal() {
    const ifaces = os.networkInterfaces();
    const candidatas = [];
    for (const [name, addrs] of Object.entries(ifaces)) {
        if (!Array.isArray(addrs)) continue;
        if (/vmware|virtualbox|vbox|hyper-v|vethernet|wsl|docker|loopback|tunnel/i.test(name)) continue;
        for (const info of addrs) {
            if (!info || info.internal || info.family !== 'IPv4') continue;
            const ip = info.address || '';
            let score = 1;
            if (/wi-?fi|wlan|wireless|inal/i.test(name)) score += 10;
            if (ip.startsWith('192.168.')) score += 5;
            else if (ip.startsWith('10.')) score += 3;
            else if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) score += 2;
            else continue;
            candidatas.push({ name, ip, score });
        }
    }
    candidatas.sort((a, b) => b.score - a.score);
    return candidatas[0]?.ip || '';
}

async function obtenerInfoLanEstudioVoz() {
    const ip = obtenerIpLanPrincipal();
    if (!ip) return { disponible: false, url: '', qrDataUrl: '', ip: '' };
    const port = Number(process.env.LOGISTICA_PORT || process.env.PORT_LOGISTICA || 3005);
    const url = `http://${ip}:${port}/mobile/estudio-voz.html`;
    const qrDataUrl = await QRCode.toDataURL(url, { width: 240, margin: 2 });
    return { disponible: true, url, qrDataUrl, ip };
}

function parseCookieToken(req) {
    const hdr = String(req.headers.cookie || '');
    const m = hdr.match(/(?:^|;\s*)lamda_ev_token=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : '';
}

function tokenValido(candidate) {
    if (!tunnelState.token || !tunnelState.expiresAt) return false;
    if (Date.now() >= tunnelState.expiresAt) return false;
    const cand = String(candidate || '').trim();
    if (!cand || cand.length !== tunnelState.token.length) return false;
    try {
        return crypto.timingSafeEqual(Buffer.from(cand), Buffer.from(tunnelState.token));
    } catch (_) {
        return false;
    }
}

function detenerTunelMovil() {
    if (tunnelState.timer) {
        clearTimeout(tunnelState.timer);
        tunnelState.timer = null;
    }
    if (tunnelState.childProc) {
        try { tunnelState.childProc.kill(); } catch (_) {}
        tunnelState.childProc = null;
    }
    if (tunnelState.microServer) {
        try { tunnelState.microServer.close(); } catch (_) {}
        tunnelState.microServer = null;
    }
    tunnelState.activo = false;
    tunnelState.iniciando = false;
    tunnelState.proveedor = '';
    tunnelState.urlBase = '';
    tunnelState.urlAcceso = '';
    tunnelState.qrDataUrl = '';
    tunnelState.token = '';
    tunnelState.expiresAt = null;
    tunnelState.microPort = null;
    return { ok: true, activo: false };
}

function obtenerEstadoTunelMovil() {
    if (tunnelState.activo && tunnelState.expiresAt && Date.now() >= tunnelState.expiresAt) {
        detenerTunelMovil();
    }
    const segRestantes = (tunnelState.activo && tunnelState.expiresAt)
        ? Math.max(0, Math.floor((tunnelState.expiresAt - Date.now()) / 1000))
        : 0;
    return {
        activo: tunnelState.activo,
        iniciando: tunnelState.iniciando,
        proveedor: tunnelState.proveedor,
        url: tunnelState.urlAcceso,
        qrDataUrl: tunnelState.qrDataUrl,
        expiresAt: tunnelState.expiresAt ? new Date(tunnelState.expiresAt).toISOString() : null,
        segundosRestantes: segRestantes,
        error: tunnelState.error
    };
}

async function verificarDnsPublico(hostname) {
    try {
        const resp = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=A`, {
            headers: { Accept: 'application/dns-json' },
            signal: AbortSignal.timeout(4000)
        });
        if (!resp.ok) return false;
        const j = await resp.json().catch(() => ({}));
        return Array.isArray(j.Answer) && j.Answer.length > 0;
    } catch (_) {
        return false;
    }
}

async function abrirTunelCloudflared(microPort) {
    const bin = localizarBinarioCloudflared();
    const emptyCfgPath = path.join(os.tmpdir(), 'lamda_ev_empty_cloudflared.yml');
    try { fs.writeFileSync(emptyCfgPath, '# quick tunnel\n', 'utf8'); } catch (_) {}

    let child = null;
    try {
        const baseUrl = await new Promise((resolve, reject) => {
            child = spawn(bin, ['tunnel', '--config', emptyCfgPath, '--url', `http://127.0.0.1:${microPort}`, '--no-autoupdate'], {
                stdio: ['ignore', 'pipe', 'pipe'],
                windowsHide: true
            });

            let settled = false;
            const timeout = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    reject(new Error('Tiempo agotado esperando URL de cloudflared.'));
                }
            }, 12000);

            const scan = (chunk) => {
                const txt = String(chunk || '');
                const m = txt.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
                if (m && !settled) {
                    settled = true;
                    clearTimeout(timeout);
                    resolve(m[0]);
                }
            };
            child.stdout.on('data', scan);
            child.stderr.on('data', scan);
            child.on('error', (err) => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timeout);
                    reject(new Error(`No se pudo iniciar cloudflared (${bin}): ${err.message}`));
                }
            });
            child.on('close', (code) => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timeout);
                    reject(new Error(`cloudflared salió inesperadamente (código ${code}).`));
                }
            });
        });

        // Esperar breve propagación y comprobar DNS real (evita entregar URLs NXDOMAIN)
        await new Promise(r => setTimeout(r, 4000));
        const hostname = new URL(baseUrl).hostname;
        const dnsOk = await verificarDnsPublico(hostname);
        if (!dnsOk) {
            throw new Error(`El dominio ${hostname} no resolvió en DNS público (NXDOMAIN).`);
        }

        return { baseUrl, child, proveedor: 'cloudflared' };
    } catch (err) {
        if (child) {
            try { child.kill(); } catch (_) {}
        }
        throw err;
    }
}

async function abrirTunelLocalhostRun(microPort) {
    let child = null;
    try {
        const baseUrl = await new Promise((resolve, reject) => {
            child = spawn('ssh', [
                '-o', 'StrictHostKeyChecking=no',
                '-o', 'UserKnownHostsFile=NUL',
                '-o', 'ServerAliveInterval=30',
                '-o', 'ConnectTimeout=10',
                '-T',
                '-R', `80:127.0.0.1:${microPort}`,
                'nokey@localhost.run',
                '--', '--output', 'json'
            ], {
                stdio: ['ignore', 'pipe', 'pipe'],
                windowsHide: true
            });

            let settled = false;
            let stdoutBuf = '';
            const timeout = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    reject(new Error('Tiempo agotado esperando URL HTTPS de localhost.run.'));
                }
            }, 22000);

            child.stdout.on('data', (chunk) => {
                if (settled) return;
                stdoutBuf += String(chunk || '');
                const lines = stdoutBuf.split(/\r?\n/);
                stdoutBuf = lines.pop() || '';
                for (const ln of lines) {
                    const trimmed = ln.trim();
                    if (!trimmed) continue;
                    try {
                        const obj = JSON.parse(trimmed);
                        const addr = String(obj?.data?.address || obj?.subject || '').trim();
                        if (addr && /\.lhr\.life$/i.test(addr)) {
                            settled = true;
                            clearTimeout(timeout);
                            return resolve(`https://${addr}`);
                        }
                    } catch (_) {}
                    const m = trimmed.match(/https:\/\/[a-z0-9.-]+\.lhr\.life/i);
                    if (m) {
                        settled = true;
                        clearTimeout(timeout);
                        return resolve(m[0]);
                    }
                }
            });

            child.on('error', (err) => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timeout);
                    reject(new Error(`No se pudo iniciar ssh hacia localhost.run: ${err.message}`));
                }
            });
            child.on('close', (code) => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timeout);
                    reject(new Error(`El túnel localhost.run se cerró inesperadamente (código ${code}).`));
                }
            });
        });

        return { baseUrl, child, proveedor: 'localhost.run' };
    } catch (err) {
        if (child) {
            try { child.kill(); } catch (_) {}
        }
        throw err;
    }
}

async function iniciarTunelMovil() {
    if (!esModoLaboratorioEstudioVoz()) {
        throw new Error('El túnel móvil de Estudio de Voz solo puede abrirse en Modo Laboratorio.');
    }
    if (tunnelState.activo && tunnelState.expiresAt && Date.now() < tunnelState.expiresAt) {
        return obtenerEstadoTunelMovil();
    }
    if (tunnelState.iniciando) {
        throw new Error('El túnel seguro ya se está iniciando. Esperá unos segundos.');
    }

    detenerTunelMovil();
    tunnelState.iniciando = true;
    tunnelState.error = '';

    const token = crypto.randomBytes(24).toString('hex');
    const expiresAt = Date.now() + TUNNEL_TTL_MS;
    tunnelState.token = token;
    tunnelState.expiresAt = expiresAt;

    // 1. Micro-servidor HTTP aislado en 127.0.0.1:0 (solo expone Estudio de Voz)
    const microApp = express();
    microApp.disable('x-powered-by');
    microApp.use(express.json({ limit: '2mb' }));

    const requireToken = (req, res, next) => {
        const cand = req.query.token || req.headers['x-estudio-voz-token'] || parseCookieToken(req);
        if (!tokenValido(cand)) {
            return res.status(403).json({ ok: false, error: 'Token de sesión móvil inválido o vencido.' });
        }
        req.esTunelRemoto = true;
        return next();
    };

    microApp.get(['/estudio-voz', '/estudio-voz.html', '/mobile/estudio-voz.html'], (req, res) => {
        const cand = req.query.token || parseCookieToken(req);
        if (!tokenValido(cand)) {
            return res.status(403).send('<!DOCTYPE html><html lang="es"><body style="font-family:system-ui;background:#0f172a;color:#f8fafc;padding:32px;text-align:center;"><h2>Acceso vencido o no autorizado</h2><p>Volvé a escanear el código QR desde la PC de Laboratorio.</p></body></html>');
        }
        res.setHeader('Set-Cookie', `lamda_ev_token=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Strict; Max-Age=1800; Path=/`);
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        return res.sendFile(ESTUDIO_HTML_PATH);
    });

    // Bloquear gestión de túneles desde el celular remoto
    microApp.all('/api/logistica/estudio-voz/tunel-movil*', (_req, res) => {
        return res.status(403).json({ ok: false, error: 'Acción solo permitida desde la PC local.' });
    });

    const estudioVozRouter = require('../routes/estudioVoz');
    microApp.use('/api/logistica/estudio-voz', requireToken, estudioVozRouter);

    microApp.use((_req, res) => res.status(404).send('No encontrado'));

    const microServer = await new Promise((resolve, reject) => {
        const srv = microApp.listen(0, '127.0.0.1', () => resolve(srv));
        srv.on('error', reject);
    });
    const microPort = microServer.address().port;
    tunnelState.microServer = microServer;
    tunnelState.microPort = microPort;

    // 2. Abrir túnel HTTPS efímero (primero cloudflared con verificación DNS real; fallback automático a localhost.run)
    let tunelRes = null;
    try {
        tunelRes = await abrirTunelCloudflared(microPort);
    } catch (errCf) {
        console.warn(`⚠️ [ESTUDIO-VOZ] cloudflared no disponible (${errCf.message}). Activando fallback HTTPS localhost.run...`);
        try {
            tunelRes = await abrirTunelLocalhostRun(microPort);
        } catch (errLhr) {
            detenerTunelMovil();
            tunnelState.error = `cloudflared: ${errCf.message} | localhost.run: ${errLhr.message}`;
            throw new Error(tunnelState.error);
        }
    }

    const publicBaseUrl = tunelRes.baseUrl;
    tunnelState.childProc = tunelRes.child;
    tunnelState.proveedor = tunelRes.proveedor;
    tunelRes.child.on('close', () => {
        if (tunnelState.activo && tunnelState.childProc === tunelRes.child) {
            detenerTunelMovil();
        }
    });

    const urlAcceso = `${publicBaseUrl}/estudio-voz?token=${token}`;
    const qrDataUrl = await QRCode.toDataURL(urlAcceso, { width: 280, margin: 2 });

    tunnelState.activo = true;
    tunnelState.iniciando = false;
    tunnelState.urlBase = publicBaseUrl;
    tunnelState.urlAcceso = urlAcceso;
    tunnelState.qrDataUrl = qrDataUrl;
    tunnelState.timer = setTimeout(() => {
        console.log('⏱️ [ESTUDIO-VOZ] Túnel móvil vencido (30 min). Apagando automáticamente.');
        detenerTunelMovil();
    }, TUNNEL_TTL_MS);

    console.log(`📲 [ESTUDIO-VOZ] Túnel HTTPS efímero listo (${tunelRes.proveedor}) por 30 min -> ${publicBaseUrl}/estudio-voz`);
    return obtenerEstadoTunelMovil();
}

module.exports = {
    ESTUDIO_ROOT,
    MUESTRA_MP3_PATH,
    ESTUDIO_HTML_PATH,
    esModoLaboratorioEstudioVoz,
    listarProyectosVideo,
    proyectarResumenPublico,
    obtenerProyectoPorId,
    obtenerEstadoMuestra,
    guardarTomaAudio,
    eliminarTomaAudio,
    armarMuestraFinalMp3,
    resolverRutaAudioSegura,
    resolverInfoVideoSalida,
    obtenerEstadoRenderPublico,
    iniciarRenderVideo,
    obtenerInfoLanEstudioVoz,
    iniciarTunelMovil,
    detenerTunelMovil,
    obtenerEstadoTunelMovil
};
