'use strict';

/**
 * Servicio Unificado de Síntesis y Normalización de Voz para Videos LAMDA
 * ------------------------------------------------------------------------
 * Soporta 3 variantes intercambiables desde CLI (`--voz=...`) o JSON:
 *   - 'estandar': Gemini TTS preconstruido (Orus u otro configurado en cfg.voz).
 *   - 'martin':   ElevenLabs API con el clon privado de Martín (sin acelerar cadencia).
 *   - 'grabada':  Audio real grabado por Martín (Estudio de Voz o --audio-dir).
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const ffmpegPath = require('ffmpeg-static');
let ffprobePath = '';
try {
    const ffprobeStatic = require('ffprobe-static');
    ffprobePath = typeof ffprobeStatic === 'string' ? ffprobeStatic : (ffprobeStatic?.path || '');
} catch (_) {}

const {
    leerCredencialesGeminiEnCaliente,
    registrarEventoIaSistema
} = require('../services/iaCreditoMonitorService');

const ROOT_DIR = path.resolve(__dirname, '../..');
const ESTUDIO_VOZ_DIR = path.join(ROOT_DIR, 'data', 'estudio-voz');
const CONFIG_VOZ_LOCAL_PATH = path.join(ESTUDIO_VOZ_DIR, 'config-voz.json');
const MODOS_VOZ_VALIDOS = ['estandar', 'martin', 'grabada'];
const EXTENSIONES_AUDIO_GRABADO = ['.wav', '.mp3', '.m4a', '.ogg', '.webm', '.opus', '.aac'];

const REGLAS_PRONUNCIACION_LAMDA = [
    { string_to_replace: 'LAMDA', alias: 'Lamda' },
    { string_to_replace: 'ARCA', alias: 'Arca' },
    { string_to_replace: 'CUIT', alias: 'cuit' },
    { string_to_replace: 'CUIL', alias: 'cuil' },
    { string_to_replace: 'CBU', alias: 'ce be u' },
    { string_to_replace: 'QR', alias: 'cu erre' },
    { string_to_replace: 'IVA', alias: 'iva' },
    { string_to_replace: 'RNE', alias: 'erre ene e' },
    { string_to_replace: 'RNPA', alias: 'erre ene pe a' }
];

function normalizarModoVoz(raw, fallback = 'estandar') {
    const clean = String(raw || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .toLowerCase();
    if (MODOS_VOZ_VALIDOS.includes(clean)) return clean;
    if (clean === 'elevenlabs' || clean === 'clon' || clean === 'clonada') return 'martin';
    if (clean === 'real' || clean === 'manual' || clean === 'microfono') return 'grabada';
    if (clean === 'gemini' || clean === 'default') return 'estandar';
    return MODOS_VOZ_VALIDOS.includes(fallback) ? fallback : 'estandar';
}

function leerVarEnvEnCaliente(varName) {
    try {
        const envPath = path.join(ROOT_DIR, '.env');
        if (fs.existsSync(envPath)) {
            const raw = fs.readFileSync(envPath, 'utf8');
            const re = new RegExp(`^\\s*${varName}\\s*=\\s*([^\\r\\n#]+)`, 'm');
            const m = raw.match(re);
            if (m && m[1]) {
                const val = m[1].trim().replace(/^['"]|['"]$/g, '');
                if (val) {
                    process.env[varName] = val;
                    return val;
                }
            }
        }
    } catch (_) {}
    return String(process.env[varName] || '').trim();
}

function leerConfigVozLocal() {
    const defaults = {
        voice_id: '',
        voice_name: '',
        model_id: 'eleven_multilingual_v2',
        pronunciation_dictionary_id: '',
        pronunciation_version_id: '',
        updated_at: null
    };
    try {
        if (fs.existsSync(CONFIG_VOZ_LOCAL_PATH)) {
            const parsed = JSON.parse(fs.readFileSync(CONFIG_VOZ_LOCAL_PATH, 'utf8'));
            return { ...defaults, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
        }
    } catch (_) {}
    return defaults;
}

function guardarConfigVozLocal(patch = {}) {
    fs.mkdirSync(path.dirname(CONFIG_VOZ_LOCAL_PATH), { recursive: true });
    const prev = leerConfigVozLocal();
    const next = {
        voice_id: patch.voice_id !== undefined ? String(patch.voice_id || '').trim() : prev.voice_id,
        voice_name: patch.voice_name !== undefined ? String(patch.voice_name || '').trim() : prev.voice_name,
        model_id: patch.model_id !== undefined ? String(patch.model_id || 'eleven_multilingual_v2').trim() : (prev.model_id || 'eleven_multilingual_v2'),
        pronunciation_dictionary_id: patch.pronunciation_dictionary_id !== undefined
            ? String(patch.pronunciation_dictionary_id || '').trim()
            : prev.pronunciation_dictionary_id,
        pronunciation_version_id: patch.pronunciation_version_id !== undefined
            ? String(patch.pronunciation_version_id || '').trim()
            : prev.pronunciation_version_id,
        updated_at: new Date().toISOString()
    };
    fs.writeFileSync(CONFIG_VOZ_LOCAL_PATH, JSON.stringify(next, null, 2) + '\n', 'utf8');
    return next;
}

function leerCredencialesElevenLabsEnCaliente() {
    const localCfg = leerConfigVozLocal();
    const apiKeyRaw = leerVarEnvEnCaliente('ELEVENLABS_API_KEY');
    const apiKey = (apiKeyRaw && !/YOUR_ELEVENLABS|REEMPLAZAR/i.test(apiKeyRaw) && apiKeyRaw.length > 10)
        ? apiKeyRaw
        : '';
    const voiceIdEnv = leerVarEnvEnCaliente('ELEVENLABS_VOICE_ID_MARTIN');
    const voiceId = String(voiceIdEnv || localCfg.voice_id || '').trim();
    const modelIdEnv = leerVarEnvEnCaliente('ELEVENLABS_MODEL_ID');
    const modelId = String(modelIdEnv || localCfg.model_id || 'eleven_multilingual_v2').trim();
    const dictIdEnv = leerVarEnvEnCaliente('ELEVENLABS_PRONUNCIATION_DICT_ID');
    const dictVerEnv = leerVarEnvEnCaliente('ELEVENLABS_PRONUNCIATION_VERSION_ID');
    const pronunciationDictId = String(dictIdEnv || localCfg.pronunciation_dictionary_id || '').trim();
    const pronunciationVersionId = String(dictVerEnv || localCfg.pronunciation_version_id || '').trim();

    return {
        apiKey,
        apiKeyDisponible: Boolean(apiKey),
        voiceId,
        voiceIdDisponible: Boolean(voiceId),
        voiceName: localCfg.voice_name || (voiceId ? 'Martin LAMDA' : ''),
        modelId,
        pronunciationDictId,
        pronunciationVersionId,
        listoParaSintetizar: Boolean(apiKey && voiceId)
    };
}

function wrapPcmToWav(pcmBuf, sampleRate = 24000, channels = 1, bitsPerSample = 16) {
    const byteRate = sampleRate * channels * (bitsPerSample / 8);
    const blockAlign = channels * (bitsPerSample / 8);
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + pcmBuf.length, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);
    header.write('data', 36);
    header.writeUInt32LE(pcmBuf.length, 40);
    return Buffer.concat([header, pcmBuf]);
}

function leerDuracionWavSeg(wavPath) {
    try {
        const buf = fs.readFileSync(wavPath);
        if (buf.length >= 44 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') {
            let offset = 12;
            let byteRate = 0;
            let dataSize = 0;
            while (offset + 8 <= buf.length) {
                const chunkId = buf.toString('ascii', offset, offset + 4);
                const chunkSize = buf.readUInt32LE(offset + 4);
                if (chunkId === 'fmt ' && offset + 20 <= buf.length) {
                    byteRate = buf.readUInt32LE(offset + 16);
                } else if (chunkId === 'data') {
                    dataSize = chunkSize;
                    break;
                }
                offset += 8 + chunkSize + (chunkSize % 2);
            }
            if (byteRate > 0 && dataSize > 0) {
                return dataSize / byteRate;
            }
        }
    } catch (_) {}

    if (ffprobePath && fs.existsSync(ffprobePath)) {
        try {
            const out = execFileSync(ffprobePath, [
                '-v', 'error',
                '-show_entries', 'format=duration',
                '-of', 'default=noprint_wrappers=1:nokey=1',
                wavPath
            ], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
            const parsed = Number(out);
            if (Number.isFinite(parsed) && parsed > 0) return parsed;
        } catch (_) {}
    }
    return 0;
}

function runFfmpegSync(args) {
    return execFileSync(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
        stdio: ['ignore', 'pipe', 'pipe']
    });
}

function normalizarAudioParaEscena(inputPath, outputWavPath, { atempo = 1.0, aplicarLimpiezaMicrofono = false } = {}) {
    fs.mkdirSync(path.dirname(outputWavPath), { recursive: true });
    const filters = [];
    if (aplicarLimpiezaMicrofono) {
        filters.push('highpass=f=80');
        filters.push('afftdn=nf=-25');
        filters.push('silenceremove=start_periods=1:start_silence=0.08:start_threshold=-42dB');
        filters.push('areverse');
        filters.push('silenceremove=start_periods=1:start_silence=0.14:start_threshold=-42dB');
        filters.push('areverse');
    } else {
        filters.push('silenceremove=start_periods=1:start_silence=0.08:start_threshold=-45dB');
        filters.push('areverse');
        filters.push('silenceremove=start_periods=1:start_silence=0.14:start_threshold=-45dB');
        filters.push('areverse');
    }
    const tempoNum = Number(atempo);
    if (Number.isFinite(tempoNum) && Math.abs(tempoNum - 1.0) > 0.01) {
        const clamped = Math.max(0.75, Math.min(1.35, tempoNum));
        filters.push(`atempo=${clamped.toFixed(2)}`);
    }
    filters.push('loudnorm=I=-16:TP=-1.5:LRA=11');

    const tmpOut = outputWavPath === inputPath
        ? outputWavPath.replace(/\.wav$/i, `_norm_${Date.now()}.wav`)
        : outputWavPath;

    runFfmpegSync([
        '-i', inputPath,
        '-af', filters.join(','),
        '-ar', '48000',
        '-ac', '2',
        '-c:a', 'pcm_s16le',
        tmpOut
    ]);

    if (tmpOut !== outputWavPath) {
        fs.renameSync(tmpOut, outputWavPath);
    }

    const durationSec = leerDuracionWavSeg(outputWavPath);
    return { wavPath: outputWavPath, durationSec };
}

function normalizarAudioParaMuestraClon(inputPath, outputWavPath) {
    fs.mkdirSync(path.dirname(outputWavPath), { recursive: true });
    const filters = [
        'highpass=f=75',
        'afftdn=nf=-28',
        'silenceremove=start_periods=1:start_silence=0.10:start_threshold=-45dB',
        'areverse',
        'silenceremove=start_periods=1:start_silence=0.12:start_threshold=-45dB',
        'areverse',
        'loudnorm=I=-19:TP=-3:LRA=11'
    ];

    const tmpOut = outputWavPath === inputPath
        ? outputWavPath.replace(/\.wav$/i, `_clon_${Date.now()}.wav`)
        : outputWavPath;

    runFfmpegSync([
        '-i', inputPath,
        '-af', filters.join(','),
        '-ar', '44100',
        '-ac', '1',
        '-c:a', 'pcm_s16le',
        tmpOut
    ]);

    if (tmpOut !== outputWavPath) {
        fs.renameSync(tmpOut, outputWavPath);
    }

    const durationSec = leerDuracionWavSeg(outputWavPath);
    return { wavPath: outputWavPath, durationSec };
}

function concatenarMuestraClonMp3(wavPaths, outMp3Path, pausaSeg = 0.40) {
    const validos = (Array.isArray(wavPaths) ? wavPaths : []).filter(p => p && fs.existsSync(p));
    if (validos.length === 0) {
        throw new Error('No hay fragmentos WAV válidos para armar la muestra MP3.');
    }
    fs.mkdirSync(path.dirname(outMp3Path), { recursive: true });

    const inputs = [];
    const parts = [];
    const concatLabels = [];
    validos.forEach((p, idx) => {
        inputs.push('-i', p);
        const pad = idx < validos.length - 1 ? `,apad=pad_dur=${pausaSeg.toFixed(2)}` : '';
        parts.push(`[${idx}:a]aresample=44100,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=mono${pad}[a${idx}]`);
        concatLabels.push(`[a${idx}]`);
    });
    parts.push(`${concatLabels.join('')}concat=n=${validos.length}:v=0:a=1,loudnorm=I=-19:TP=-3:LRA=11[out]`);

    runFfmpegSync([
        ...inputs,
        '-filter_complex', parts.join(';'),
        '-map', '[out]',
        '-ar', '44100',
        '-ac', '1',
        '-c:a', 'libmp3lame',
        '-b:a', '192k',
        outMp3Path
    ]);

    const durationSec = leerDuracionWavSeg(outMp3Path);
    return {
        mp3Path: outMp3Path,
        durationSec,
        totalFragmentos: validos.length
    };
}

function aplicarGlosarioPronunciacionTexto(texto) {
    let out = String(texto || '');
    for (const rule of REGLAS_PRONUNCIACION_LAMDA) {
        const re = new RegExp(`\\b${rule.string_to_replace}\\b`, 'g');
        out = out.replace(re, rule.alias);
    }
    return out;
}

async function asegurarDiccionarioPronunciacionElevenLabs(apiKey) {
    if (!apiKey) {
        throw new Error('Falta ELEVENLABS_API_KEY para registrar el diccionario de pronunciación.');
    }
    const localCfg = leerConfigVozLocal();
    if (localCfg.pronunciation_dictionary_id && localCfg.pronunciation_version_id) {
        return {
            pronunciation_dictionary_id: localCfg.pronunciation_dictionary_id,
            pronunciation_version_id: localCfg.pronunciation_version_id,
            reutilizado: true
        };
    }

    const resp = await fetch('https://api.elevenlabs.io/v1/pronunciation-dictionaries/add-from-rules', {
        method: 'POST',
        headers: {
            'xi-api-key': apiKey,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            name: 'LAMDA_Rioplatense_v1',
            description: 'Reglas de pronunciacion oficial LAMDA en espanol rioplatense.',
            rules: REGLAS_PRONUNCIACION_LAMDA.map(r => ({
                string_to_replace: r.string_to_replace,
                type: 'alias',
                alias: r.alias
            }))
        })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
        throw new Error(`ElevenLabs diccionario HTTP ${resp.status}: ${data?.detail?.message || data?.detail || 'Error al crear diccionario'}`);
    }
    const dictId = String(data.id || '').trim();
    const verId = String(data.version_id || '').trim();
    if (dictId && verId) {
        guardarConfigVozLocal({
            pronunciation_dictionary_id: dictId,
            pronunciation_version_id: verId
        });
    }
    return {
        pronunciation_dictionary_id: dictId,
        pronunciation_version_id: verId,
        reutilizado: false
    };
}

function buscarAudioGrabadoParaEscena(escenaId, { slug = '', audioDir = '', grabadaAudioDir = '' } = {}) {
    const candidatosDir = [];
    if (grabadaAudioDir) candidatosDir.push(path.resolve(grabadaAudioDir));
    if (slug) candidatosDir.push(path.join(ESTUDIO_VOZ_DIR, 'videos', slug));
    if (audioDir) candidatosDir.push(path.resolve(audioDir));

    for (const dir of candidatosDir) {
        if (!dir || !fs.existsSync(dir)) continue;
        for (const ext of EXTENSIONES_AUDIO_GRABADO) {
            const full = path.join(dir, `${escenaId}${ext}`);
            if (fs.existsSync(full) && fs.statSync(full).isFile()) {
                return { path: full, ext, desdeBackupEstudio: Boolean(slug && dir === path.join(ESTUDIO_VOZ_DIR, 'videos', slug)) };
            }
        }
    }
    return null;
}

async function sintetizarEscenaGemini({ cfg, escena, audioDir, moduloIa, detallePrefix }) {
    const rawWav = path.join(audioDir, `${escena.id}_raw.wav`);
    const cleanWav = path.join(audioDir, `${escena.id}.wav`);
    const { apiKey } = leerCredencialesGeminiEnCaliente();
    if (!apiKey) throw new Error('GEMINI_API_KEY no configurada en .env');

    const modelos = cfg?.voz?.modelos || ['gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts'];
    const voiceName = cfg?.voz?.voice_name || 'Orus';
    const stylePrompt = cfg?.voz?.style_prompt || 'Leé en español argentino rioplatense natural, pausado, cálido y sobrio.';
    const texto = `${stylePrompt}\n\n${escena.tts_text}`;

    let lastErr = null;
    for (const model of modelos) {
        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
            const resp = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: texto }] }],
                    generationConfig: {
                        responseModalities: ['AUDIO'],
                        speechConfig: {
                            voiceConfig: {
                                prebuiltVoiceConfig: { voiceName }
                            }
                        }
                    }
                })
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) {
                lastErr = new Error(`${model} HTTP ${resp.status}: ${data?.error?.message || 'Error TTS'}`);
                console.warn(`⚠️ ${lastErr.message}`);
                continue;
            }
            const part = data?.candidates?.[0]?.content?.parts?.find(p => p?.inlineData?.data);
            if (!part) {
                lastErr = new Error(`${model} no devolvió audio inlineData`);
                continue;
            }
            const mime = String(part.inlineData.mimeType || 'audio/L16;codec=pcm;rate=24000');
            const mRate = mime.match(/rate=(\d+)/i);
            const sampleRate = mRate ? Number(mRate[1]) : 24000;
            const pcmBuf = Buffer.from(part.inlineData.data, 'base64');
            fs.writeFileSync(rawWav, wrapPcmToWav(pcmBuf, sampleRate, 1, 16));

            registrarEventoIaSistema({
                modulo: moduloIa,
                detalle: `${detallePrefix} (${cfg?.slug || 'video'}:${escena.id})`,
                rawResponseData: data,
                modelo: model
            });

            const tempo = Number(cfg?.voz?.atempo || 1.18);
            const norm = normalizarAudioParaEscena(rawWav, cleanWav, {
                atempo: tempo,
                aplicarLimpiezaMicrofono: false
            });
            console.log(`🎙️  TTS [estandar:${escena.id}] (${model}/${voiceName}): ${norm.durationSec.toFixed(2)}s`);
            return { wavPath: cleanWav, durationSec: norm.durationSec, model, proveedor: 'estandar' };
        } catch (err) {
            lastErr = err;
            console.warn(`⚠️ TTS [estandar:${escena.id}] fallo en ${model}: ${err.message}`);
        }
    }
    throw lastErr || new Error(`No se pudo sintetizar audio TTS estándar para escena ${escena.id}`);
}

async function sintetizarEscenaElevenLabs({ cfg, escena, audioDir, previousText = '', nextText = '' }) {
    const cred = leerCredencialesElevenLabsEnCaliente();
    if (!cred.apiKey) {
        throw new Error('Falta ELEVENLABS_API_KEY en .env para sintetizar con la voz clonada de Martín.');
    }
    if (!cred.voiceId) {
        throw new Error('Falta el voice_id de Martín (ELEVENLABS_VOICE_ID_MARTIN en .env o configurado desde el Estudio de Voz).');
    }

    const modelId = String(cfg?.voz?.elevenlabs_model_id || cred.modelId || 'eleven_multilingual_v2').trim();
    const rawMp3 = path.join(audioDir, `${escena.id}_eleven_raw.mp3`);
    const cleanWav = path.join(audioDir, `${escena.id}.wav`);

    const usaDictRemoto = Boolean(cred.pronunciationDictId && cred.pronunciationVersionId);
    const textFinal = usaDictRemoto
        ? String(escena.tts_text || '')
        : aplicarGlosarioPronunciacionTexto(escena.tts_text || '');

    const payload = {
        text: textFinal,
        model_id: modelId,
        language_code: 'es',
        voice_settings: {
            stability: Number(cfg?.voz?.elevenlabs_stability ?? 0.50),
            similarity_boost: Number(cfg?.voz?.elevenlabs_similarity_boost ?? 0.80),
            style: Number(cfg?.voz?.elevenlabs_style ?? 0.15),
            use_speaker_boost: true
        }
    };
    if (previousText) payload.previous_text = String(previousText).slice(-500);
    if (nextText) payload.next_text = String(nextText).slice(0, 500);
    if (usaDictRemoto) {
        payload.pronunciation_dictionary_locators = [{
            pronunciation_dictionary_id: cred.pronunciationDictId,
            version_id: cred.pronunciationVersionId
        }];
    }

    const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(cred.voiceId)}?output_format=mp3_44100_128`;
    const resp = await fetch(url, {
        method: 'POST',
        headers: {
            'xi-api-key': cred.apiKey,
            'Content-Type': 'application/json',
            'Accept': 'audio/mpeg'
        },
        body: JSON.stringify(payload)
    });

    if (!resp.ok) {
        const errBody = await resp.text().catch(() => '');
        throw new Error(`ElevenLabs TTS HTTP ${resp.status}: ${errBody.slice(0, 300)}`);
    }

    const mp3Buf = Buffer.from(await resp.arrayBuffer());
    if (mp3Buf.length < 200) {
        throw new Error(`ElevenLabs devolvió un audio vacío o inválido para la escena "${escena.id}".`);
    }
    fs.writeFileSync(rawMp3, mp3Buf);

    // Importante: NO heredar el atempo 1.18–1.22 de Gemini para respetar la cadencia real de Martín
    const atempoMartin = Number(cfg?.voz?.atempo_martin ?? 1.00);
    const norm = normalizarAudioParaEscena(rawMp3, cleanWav, {
        atempo: atempoMartin,
        aplicarLimpiezaMicrofono: false
    });

    console.log(`🎙️  TTS [martin:${escena.id}] (${modelId}/${cred.voiceId}): ${norm.durationSec.toFixed(2)}s`);
    return {
        wavPath: cleanWav,
        durationSec: norm.durationSec,
        model: modelId,
        proveedor: 'martin',
        voiceId: cred.voiceId
    };
}

async function sintetizarEscenaTts({
    cfg,
    escena,
    audioDir,
    modoVoz = '',
    grabadaAudioDir = '',
    previousText = '',
    nextText = '',
    moduloIa = 'PRODUCCION_LOTES',
    detallePrefix = 'TTS Video'
}) {
    fs.mkdirSync(audioDir, { recursive: true });
    const modo = normalizarModoVoz(modoVoz || cfg?.voz?.modo || cfg?.voz?.proveedor || 'estandar');
    const cleanWav = path.join(audioDir, `${escena.id}.wav`);

    if (modo === 'martin') {
        return sintetizarEscenaElevenLabs({ cfg, escena, audioDir, previousText, nextText });
    }

    if (modo === 'grabada') {
        const encontrado = buscarAudioGrabadoParaEscena(escena.id, {
            slug: cfg?.slug || '',
            audioDir,
            grabadaAudioDir
        });
        if (!encontrado) {
            throw new Error(`Falta audio grabado para la escena "${escena.id}". Grabala desde el Estudio de Voz (/mobile/estudio-voz.html).`);
        }

        const resolvedFound = path.resolve(encontrado.path);
        const resolvedClean = path.resolve(cleanWav);
        if (resolvedFound === resolvedClean) {
            const dur = leerDuracionWavSeg(cleanWav);
            console.log(`🎙️  VOZ [grabada:${escena.id}] (existente en audioDir): ${dur.toFixed(2)}s`);
            return { wavPath: cleanWav, durationSec: dur, model: 'grabada_real', proveedor: 'grabada' };
        }

        if (encontrado.desdeBackupEstudio && encontrado.ext === '.wav') {
            fs.copyFileSync(resolvedFound, resolvedClean);
            const dur = leerDuracionWavSeg(resolvedClean);
            console.log(`🎙️  VOZ [grabada:${escena.id}] (desde Estudio de Voz): ${dur.toFixed(2)}s`);
            return { wavPath: resolvedClean, durationSec: dur, model: 'grabada_real', proveedor: 'grabada' };
        }

        const norm = normalizarAudioParaEscena(resolvedFound, resolvedClean, {
            atempo: 1.0,
            aplicarLimpiezaMicrofono: true
        });
        console.log(`🎙️  VOZ [grabada:${escena.id}] (normalizada desde ${path.basename(resolvedFound)}): ${norm.durationSec.toFixed(2)}s`);
        return { wavPath: resolvedClean, durationSec: norm.durationSec, model: 'grabada_real', proveedor: 'grabada' };
    }

    return sintetizarEscenaGemini({ cfg, escena, audioDir, moduloIa, detallePrefix });
}

async function crearOActualizarClonElevenLabs({
    mp3Path,
    nombre = 'Martin LAMDA',
    descripcion = 'Voz natural rioplatense de Martin Serrano (LAMDA)',
    actualizarExistente = false
} = {}) {
    const cred = leerCredencialesElevenLabsEnCaliente();
    if (!cred.apiKey) {
        throw new Error('Falta ELEVENLABS_API_KEY en .env para crear el clon en ElevenLabs.');
    }
    if (!mp3Path || !fs.existsSync(mp3Path)) {
        throw new Error('No se encontró el archivo de muestra MP3 para subir a ElevenLabs.');
    }

    const mp3Buf = fs.readFileSync(mp3Path);
    const form = new FormData();
    form.append('name', String(nombre || 'Martin LAMDA').trim());
    form.append('description', String(descripcion || 'Voz natural rioplatense de Martin Serrano (LAMDA)').trim());
    form.append('remove_background_noise', 'false');
    form.append('files', new Blob([mp3Buf], { type: 'audio/mpeg' }), path.basename(mp3Path));

    let endpoint = 'https://api.elevenlabs.io/v1/voices/add';
    let esActualizacion = false;
    if (actualizarExistente && cred.voiceId) {
        endpoint = `https://api.elevenlabs.io/v1/voices/${encodeURIComponent(cred.voiceId)}/edit`;
        esActualizacion = true;
    }

    const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
            'xi-api-key': cred.apiKey
        },
        body: form
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
        throw new Error(`ElevenLabs (${esActualizacion ? 'edit' : 'add'}) HTTP ${resp.status}: ${data?.detail?.message || data?.detail || JSON.stringify(data).slice(0, 260)}`);
    }

    const voiceIdFinal = String(data.voice_id || (esActualizacion ? cred.voiceId : '')).trim();
    if (!voiceIdFinal) {
        throw new Error('ElevenLabs no devolvió un voice_id válido.');
    }

    let pronunciationDictId = cred.pronunciationDictId || '';
    let pronunciationVersionId = cred.pronunciationVersionId || '';
    try {
        const dictRes = await asegurarDiccionarioPronunciacionElevenLabs(cred.apiKey);
        pronunciationDictId = dictRes.pronunciation_dictionary_id || pronunciationDictId;
        pronunciationVersionId = dictRes.pronunciation_version_id || pronunciationVersionId;
    } catch (errDict) {
        console.warn('⚠️ [VIDEO-TTS] No se pudo registrar diccionario de pronunciación (usará fallback en texto):', errDict.message);
    }

    guardarConfigVozLocal({
        voice_id: voiceIdFinal,
        voice_name: String(nombre || 'Martin LAMDA').trim(),
        model_id: cred.modelId || 'eleven_multilingual_v2',
        pronunciation_dictionary_id: pronunciationDictId,
        pronunciation_version_id: pronunciationVersionId
    });

    return {
        ok: true,
        actualizado: esActualizacion,
        voiceId: voiceIdFinal,
        voiceName: String(nombre || 'Martin LAMDA').trim(),
        pronunciationDictId
    };
}

async function consultarSuscripcionElevenLabs() {
    const cred = leerCredencialesElevenLabsEnCaliente();
    if (!cred.apiKey) {
        return { disponible: false, motivo: 'ELEVENLABS_API_KEY no configurada' };
    }
    try {
        const resp = await fetch('https://api.elevenlabs.io/v1/user/subscription', {
            headers: { 'xi-api-key': cred.apiKey },
            signal: AbortSignal.timeout(5000)
        });
        if (!resp.ok) {
            return { disponible: false, motivo: `HTTP ${resp.status}` };
        }
        const data = await resp.json().catch(() => ({}));
        const count = Number(data.character_count || 0);
        const limit = Number(data.character_limit || 0);
        return {
            disponible: true,
            tier: String(data.tier || ''),
            character_count: count,
            character_limit: limit,
            remaining: Math.max(0, limit - count)
        };
    } catch (err) {
        return { disponible: false, motivo: err.message };
    }
}

module.exports = {
    MODOS_VOZ_VALIDOS,
    REGLAS_PRONUNCIACION_LAMDA,
    CONFIG_VOZ_LOCAL_PATH,
    ESTUDIO_VOZ_DIR,
    normalizarModoVoz,
    leerConfigVozLocal,
    guardarConfigVozLocal,
    leerCredencialesElevenLabsEnCaliente,
    wrapPcmToWav,
    leerDuracionWavSeg,
    runFfmpegSync,
    normalizarAudioParaEscena,
    normalizarAudioParaMuestraClon,
    concatenarMuestraClonMp3,
    aplicarGlosarioPronunciacionTexto,
    asegurarDiccionarioPronunciacionElevenLabs,
    buscarAudioGrabadoParaEscena,
    sintetizarEscenaTts,
    crearOActualizarClonElevenLabs,
    consultarSuscripcionElevenLabs
};
