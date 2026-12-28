'use strict';

/**
 * Rutas API del Estudio de Voz LAMDA (Exclusivo Modo Laboratorio)
 * Montadas bajo /api/logistica/estudio-voz
 */

const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const videoTtsService = require('../../shared/videoTtsService');
const estudioVozService = require('../services/estudioVozService');

const router = express.Router();
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 25 * 1024 * 1024 } // 25 MB máx por toma
});

// Guardia estricta de Laboratorio
router.use((_req, res, next) => {
    if (!estudioVozService.esModoLaboratorioEstudioVoz()) {
        return res.status(403).json({
            ok: false,
            error: 'Estudio de Voz disponible únicamente en Modo Laboratorio.'
        });
    }
    return next();
});

router.use(express.json({ limit: '2mb' }));

// GET /estado — Panorama general (ElevenLabs, muestra, proyectos, render, modo remoto)
router.get('/estado', async (req, res) => {
    try {
        const cred = videoTtsService.leerCredencialesElevenLabsEnCaliente();
        const suscripcion = req.esTunelRemoto
            ? { disponible: false, oculto_remoto: true }
            : await videoTtsService.consultarSuscripcionElevenLabs();
        const muestra = estudioVozService.obtenerEstadoMuestra();
        const proyectos = estudioVozService.listarProyectosVideo().map(estudioVozService.proyectarResumenPublico);
        const lan = req.esTunelRemoto ? { disponible: false } : await estudioVozService.obtenerInfoLanEstudioVoz();
        return res.json({
            ok: true,
            esTunelRemoto: Boolean(req.esTunelRemoto),
            elevenlabs: {
                apiKeyDisponible: cred.apiKeyDisponible,
                voiceIdDisponible: cred.voiceIdDisponible,
                voiceId: cred.voiceId,
                voiceName: cred.voiceName,
                modelId: cred.modelId,
                pronunciationDictActivo: Boolean(cred.pronunciationDictId && cred.pronunciationVersionId),
                listoParaSintetizar: cred.listoParaSintetizar,
                suscripcion
            },
            muestraResumen: {
                totalFragmentos: muestra.totalFragmentos,
                grabadosCount: muestra.grabadosCount,
                todosGrabados: muestra.todosGrabados,
                duracionGrabadaTotalSeg: muestra.duracionGrabadaTotalSeg,
                mp3Existe: muestra.mp3Existe
            },
            proyectosCount: proyectos.length,
            render: estudioVozService.obtenerEstadoRenderPublico(),
            lan
        });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// GET /muestra
router.get('/muestra', (_req, res) => {
    try {
        return res.json({ ok: true, muestra: estudioVozService.obtenerEstadoMuestra() });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// POST /muestra/armar — Une los WAVs grabados en muestra_martin_ivc.mp3 (192 kbps)
router.post('/muestra/armar', (_req, res) => {
    try {
        const result = estudioVozService.armarMuestraFinalMp3();
        return res.json(result);
    } catch (err) {
        return res.status(400).json({ ok: false, error: err.message });
    }
});

// POST /muestra/subir-elevenlabs — Crea/actualiza el clon de Martín y el diccionario LAMDA
router.post('/muestra/subir-elevenlabs', async (req, res) => {
    try {
        if (!fs.existsSync(estudioVozService.MUESTRA_MP3_PATH)) {
            estudioVozService.armarMuestraFinalMp3();
        }
        const nombre = String(req.body?.nombre || 'Martin LAMDA').trim();
        const actualizarExistente = Boolean(req.body?.actualizarExistente);
        const result = await videoTtsService.crearOActualizarClonElevenLabs({
            mp3Path: estudioVozService.MUESTRA_MP3_PATH,
            nombre,
            actualizarExistente
        });
        return res.json({
            ok: true,
            ...result,
            credenciales: {
                listoParaSintetizar: true,
                voiceId: result.voiceId,
                voiceName: result.voiceName
            }
        });
    } catch (err) {
        return res.status(400).json({ ok: false, error: err.message });
    }
});

// POST /config-elevenlabs — Guarda voice_id/model_id manuales (sin exponer ni guardar API key)
router.post('/config-elevenlabs', (req, res) => {
    try {
        const voiceId = String(req.body?.voice_id || '').trim();
        const voiceName = String(req.body?.voice_name || 'Martin LAMDA').trim();
        const modelId = String(req.body?.model_id || 'eleven_multilingual_v2').trim();
        const saved = videoTtsService.guardarConfigVozLocal({
            voice_id: voiceId,
            voice_name: voiceName,
            model_id: modelId
        });
        const cred = videoTtsService.leerCredencialesElevenLabsEnCaliente();
        return res.json({ ok: true, config: saved, listoParaSintetizar: cred.listoParaSintetizar });
    } catch (err) {
        return res.status(400).json({ ok: false, error: err.message });
    }
});

// GET /proyectos
router.get('/proyectos', (_req, res) => {
    try {
        const proyectos = estudioVozService.listarProyectosVideo().map(estudioVozService.proyectarResumenPublico);
        return res.json({ ok: true, proyectos });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// GET /proyectos/:proyectoId
router.get('/proyectos/:proyectoId', (req, res) => {
    try {
        const proy = estudioVozService.obtenerProyectoPorId(req.params.proyectoId);
        if (!proy) return res.status(404).json({ ok: false, error: 'Proyecto no encontrado.' });
        return res.json({ ok: true, proyecto: estudioVozService.proyectarResumenPublico(proy) });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// POST /guardar-toma (multipart/form-data)
router.post('/guardar-toma', upload.single('audio'), (req, res) => {
    try {
        if (!req.file || !req.file.buffer) {
            return res.status(400).json({ ok: false, error: 'No se recibió archivo de audio.' });
        }
        const tipo = String(req.body?.tipo || '').trim();
        const proyectoId = String(req.body?.proyectoId || '').trim();
        const fragmentoId = String(req.body?.fragmentoId || '').trim();
        const result = estudioVozService.guardarTomaAudio({
            tipo,
            proyectoId,
            fragmentoId,
            buffer: req.file.buffer,
            originalName: req.file.originalname || 'toma.webm'
        });
        return res.json(result);
    } catch (err) {
        return res.status(400).json({ ok: false, error: err.message });
    }
});

// DELETE /toma
router.delete('/toma', (req, res) => {
    try {
        const tipo = String(req.body?.tipo || req.query?.tipo || '').trim();
        const proyectoId = String(req.body?.proyectoId || req.query?.proyectoId || '').trim();
        const fragmentoId = String(req.body?.fragmentoId || req.query?.fragmentoId || '').trim();
        const result = estudioVozService.eliminarTomaAudio({ tipo, proyectoId, fragmentoId });
        return res.json(result);
    } catch (err) {
        return res.status(400).json({ ok: false, error: err.message });
    }
});

// GET /audio/:tipo/:scope/:file — Reproduce o descarga audio procesado
router.get('/audio/:tipo/:scope/:file', (req, res) => {
    try {
        const filePath = estudioVozService.resolverRutaAudioSegura({
            tipo: req.params.tipo,
            scope: req.params.scope,
            file: req.params.file
        });
        if (!filePath) return res.status(404).json({ ok: false, error: 'Audio no encontrado.' });
        const ext = path.extname(filePath).toLowerCase();
        res.setHeader('Content-Type', ext === '.mp3' ? 'audio/mpeg' : 'audio/wav');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        if (req.query.download === '1') {
            res.setHeader('Content-Disposition', `attachment; filename="${path.basename(filePath)}"`);
        }
        return res.sendFile(filePath);
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// POST /render — Lanza el render del MP4 en segundo plano
router.post('/render', async (req, res) => {
    try {
        const proyectoId = String(req.body?.proyectoId || '').trim();
        const modoVoz = String(req.body?.modoVoz || 'estandar').trim();
        const result = await estudioVozService.iniciarRenderVideo({ proyectoId, modoVoz });
        return res.json(result);
    } catch (err) {
        return res.status(400).json({ ok: false, error: err.message });
    }
});

// GET /render/estado
router.get('/render/estado', (_req, res) => {
    return res.json({ ok: true, render: estudioVozService.obtenerEstadoRenderPublico() });
});

// GET /video-generado/:proyectoId — Streaming HTTP Range del MP4 generado
router.get('/video-generado/:proyectoId', (req, res) => {
    try {
        const proy = estudioVozService.obtenerProyectoPorId(req.params.proyectoId);
        if (!proy || !proy.outputVideoRel) {
            return res.status(404).json({ ok: false, error: 'Video no encontrado.' });
        }
        const rootDir = path.resolve(__dirname, '../../..');
        const absPath = path.resolve(rootDir, proy.outputVideoRel);
        if (!absPath.startsWith(rootDir + path.sep) || !fs.existsSync(absPath)) {
            return res.status(404).json({ ok: false, error: 'El archivo MP4 aún no fue generado.' });
        }
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Cache-Control', 'no-store');
        if (req.query.download === '1') {
            res.setHeader('Content-Disposition', `attachment; filename="${path.basename(absPath)}"`);
        }
        return res.sendFile(absPath);
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// Túnel HTTPS efímero para grabar desde celular (bloqueado si el request ya viene desde túnel remoto)
router.use('/tunel-movil', (req, res, next) => {
    if (req.esTunelRemoto) {
        return res.status(403).json({ ok: false, error: 'Gestión de túnel permitida solo desde la PC local.' });
    }
    return next();
});

router.get('/tunel-movil/estado', async (_req, res) => {
    const lan = await estudioVozService.obtenerInfoLanEstudioVoz();
    return res.json({ ok: true, tunel: estudioVozService.obtenerEstadoTunelMovil(), lan });
});

router.post('/tunel-movil/iniciar', async (_req, res) => {
    try {
        const tunel = await estudioVozService.iniciarTunelMovil();
        const lan = await estudioVozService.obtenerInfoLanEstudioVoz();
        return res.json({ ok: true, tunel, lan });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

router.post('/tunel-movil/detener', (_req, res) => {
    const result = estudioVozService.detenerTunelMovil();
    return res.json(result);
});

module.exports = router;
