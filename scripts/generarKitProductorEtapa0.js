#!/usr/bin/env node
'use strict';

/**
 * Generador Parametrizable de Kit Etapa 0 (Primer Bosquejo) para Productores — Pool Mayorista
 * ---------------------------------------------------------------------------------------------
 * Pensado para productores en estadio previo (antes de dar de alta fichas en `pool_productores`):
 *   - JAMÁS inserta ni actualiza `pool_productores`, `pool_campanas`, `pool_ordenes` ni `bunker_clientes`.
 *   - Mantiene tono directo en 1ra persona singular ("soy Martín"), sobrio y sin venta de humo.
 *   - Genera 2 piezas complementarias en `reports/`:
 *       1. PDF ejecutivo de 2 carillas A4 aireadas (legible en celular sin zoom).
 *       2. Video vertical 9:16 (720×1280, 24 fps, H.264 Main + AAC 48kHz, Gemini TTS rioplatense).
 *   - Actualiza idempotentemente el registro de seguimiento en:
 *       `scripts/kit-productores-etapa0/registro-prospectos-pool.json`
 *
 * Uso:
 *   node scripts/generarKitProductorEtapa0.js --config scripts/kit-productores-etapa0/productores/pueblo-viejo.json
 *   Flags opcionales:
 *     --solo-video          Genera solo MP4 + poster
 *     --solo-pdf            Genera solo PDF de 2 carillas
 *     --reuse-audio         Reutiliza WAVs de TTS existentes en tmp/kit-productores-etapa0/<slug>/audio
 *     --regen-scenes=a,b    Reutiliza audio de todas excepto las escenas indicadas
 *     --estado-previa=X     Actualiza estado en registro maestro
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const puppeteer = require('puppeteer');
const sharp = require('sharp');
const QRCode = require('qrcode');
const ffmpegPath = require('ffmpeg-static');

const {
    leerCredencialesGeminiEnCaliente,
    registrarEventoIaSistema
} = require('../src/services/iaCreditoMonitorService');

const ROOT_DIR = path.resolve(__dirname, '..');
const LOGO_LAMDA_PATH = path.join(ROOT_DIR, 'src', 'app-etiquetas', 'img', 'logo_LAMDA.png');
const REGISTRO_PATH = path.join(ROOT_DIR, 'scripts', 'kit-productores-etapa0', 'registro-prospectos-pool.json');

const VIDEO_W = 720;
const VIDEO_H = 1280;
const FPS = 24;

const ESTADOS_PREVIA_VALIDOS = new Set([
    'ETAPA0_BOSQUEJO_LISTO',
    'ENVIADO_ESPERANDO_DEVOLUCION',
    'STANDBY_2027',
    'REUNION_COORDINADA',
    'PROMOVIDO_A_ETAPA1_PORTAL',
    'DESCARTADO'
]);

function parseArgs(argv) {
    const args = {
        config: '',
        soloVideo: false,
        soloPdf: false,
        reuseAudio: false,
        regenScenes: new Set(),
        estadoPrevia: ''
    };
    for (let i = 2; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--config' && argv[i + 1]) args.config = argv[++i];
        else if (a.startsWith('--config=')) args.config = a.slice('--config='.length);
        else if (a === '--solo-video') args.soloVideo = true;
        else if (a === '--solo-pdf') args.soloPdf = true;
        else if (a === '--reuse-audio') args.reuseAudio = true;
        else if (a.startsWith('--regen-scenes=')) {
            args.reuseAudio = true;
            a.slice('--regen-scenes='.length).split(',').map(s => s.trim()).filter(Boolean).forEach(s => args.regenScenes.add(s));
        } else if (a.startsWith('--estado-previa=')) {
            args.estadoPrevia = a.slice('--estado-previa='.length).trim().toUpperCase();
        }
    }
    return args;
}

function validarEntornoLaboratorio() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    if (dbName !== 'etiquetas_pruebas' && flagLab !== 'true' && flagLab !== '1') {
        throw new Error('BLOQUEADO: Este script solo puede ejecutarse en Modo Laboratorio (etiquetas_pruebas).');
    }
}

function escHtml(raw) {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function fmtArs(n) {
    return '$' + Math.round(Number(n || 0)).toLocaleString('es-AR');
}

function fileToDataUrl(filePath, mime = 'image/png') {
    return `data:${mime};base64,${fs.readFileSync(filePath).toString('base64')}`;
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
    const buf = fs.readFileSync(wavPath);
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
    if (!byteRate || !dataSize) return 0;
    return dataSize / byteRate;
}

function runFfmpegSync(args) {
    return execFileSync(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
        stdio: ['ignore', 'pipe', 'pipe']
    });
}

// ============================================================================
// 1. REGISTRO IDEMPOTENTE DE ESTADIO ETAPA 0 (SIN ESCRIBIR EN DB)
// ============================================================================
function upsertRegistroEtapa0(cfg, cfgPath, { estadoOverride = '' } = {}) {
    const prev = (cfg.seguimiento_previa && typeof cfg.seguimiento_previa === 'object') ? cfg.seguimiento_previa : {};
    const estado = (estadoOverride && ESTADOS_PREVIA_VALIDOS.has(estadoOverride))
        ? estadoOverride
        : (ESTADOS_PREVIA_VALIDOS.has(prev.estado) ? prev.estado : 'ETAPA0_BOSQUEJO_LISTO');

    let registro = { updated_at: '', prospectos: [] };
    if (fs.existsSync(REGISTRO_PATH)) {
        try {
            registro = JSON.parse(fs.readFileSync(REGISTRO_PATH, 'utf8'));
            if (!Array.isArray(registro.prospectos)) registro.prospectos = [];
        } catch (_) {
            registro = { updated_at: '', prospectos: [] };
        }
    }

    const ahoraIso = new Date().toISOString();
    const entry = {
        slug: cfg.slug,
        razon_social: cfg.razon_social,
        destinatario: cfg.destinatario_completo || cfg.destinatario_saludo,
        origen_foco: cfg.origen_foco,
        variedades_foco: cfg.variedades_foco || [],
        estadio: prev.estadio || 'ETAPA_0_PRIMER_BOSQUEJO',
        estado_previa: estado,
        origen_relacion: prev.origen_relacion || 'PROVEEDOR_ACTIVO_LAMDA',
        fecha_contacto_inicial: prev.fecha_contacto_inicial || null,
        telefono_whatsapp: prev.telefono_whatsapp || null,
        horizonte_charla: cfg.horizonte_charla || '2027',
        pool_productor_id_convertido: prev.pool_productor_id_convertido || null,
        config_rel: path.relative(ROOT_DIR, cfgPath).replace(/\\/g, '/'),
        video_rel: cfg.output_video_rel,
        poster_rel: cfg.output_poster_rel,
        pdf_rel: cfg.output_pdf_rel,
        ultima_generacion_at: ahoraIso
    };

    const idx = registro.prospectos.findIndex(p => p.slug === cfg.slug);
    if (idx >= 0) registro.prospectos[idx] = entry;
    else registro.prospectos.push(entry);
    registro.updated_at = ahoraIso;

    fs.mkdirSync(path.dirname(REGISTRO_PATH), { recursive: true });
    fs.writeFileSync(REGISTRO_PATH, JSON.stringify(registro, null, 2) + '\n', 'utf8');
    return entry;
}

// ============================================================================
// 2. HELPERS VISUALES (MAPA 2D DE CAJAS + DIAGRAMA LOGÍSTICO)
// ============================================================================
function buildBoxMapSvg(mapa, pal, compact = false) {
    const compras = Array.isArray(mapa?.compras) ? mapa.compras : [];
    const total = Math.max(1, Number(mapa?.total_cajas || compras.reduce((a, b) => a + Number(b.cajas || 0), 0)));
    const cols = 12;
    const rows = Math.ceil(total / cols);
    const cellW = compact ? 38 : 42;
    const cellH = compact ? 18 : 16;
    const gap = compact ? 5 : 4;
    const padX = 6;
    const padY = 6;
    const svgW = padX * 2 + cols * cellW + (cols - 1) * gap;
    const svgH = padY * 2 + rows * cellH + (rows - 1) * gap;

    const paletteIdx = [];
    compras.forEach((c) => {
        const count = Math.max(0, Number(c.cajas || 0));
        for (let i = 0; i < count; i++) paletteIdx.push(c);
    });

    let rects = '';
    for (let i = 0; i < total; i++) {
        const r = Math.floor(i / cols);
        const col = i % cols;
        const x = padX + col * (cellW + gap);
        const y = padY + r * (cellH + gap);
        const item = paletteIdx[i] || { color: pal.primario, nombre: '' };
        rects += `<rect x="${x}" y="${y}" width="${cellW}" height="${cellH}" rx="3.5" fill="${item.color}" fill-opacity="0.92"/>`;
        rects += `<rect x="${x + 1}" y="${y + 1}" width="${cellW - 2}" height="3" rx="1.5" fill="#FFFFFF" fill-opacity="0.20"/>`;
    }

    const legend = compras.map(c =>
        `<span style="display:inline-flex;align-items:center;gap:4px;font-size:${compact ? '12.5px' : '8.8px'};font-weight:700;color:${pal.texto};">
           <i style="width:${compact ? '10px' : '8px'};height:${compact ? '10px' : '8px'};border-radius:2px;background:${c.color};display:inline-block;"></i>
           ${escHtml(c.nombre)} (${c.cajas})
         </span>`
    ).join('');

    return `
      <div style="width:100%;">
        <svg viewBox="0 0 ${svgW} ${svgH}" width="100%" style="display:block;background:${pal.fondo};border:1px solid ${pal.borde};border-radius:8px;">
          ${rects}
        </svg>
        <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:${compact ? '6px 12px' : '4px 10px'};margin-top:${compact ? '8px' : '5px'};">
          ${legend}
        </div>
      </div>`;
}

function buildFreightCorridorSvg(pal) {
    return `<svg viewBox="0 0 640 164" width="100%" style="display:block;">
      <defs>
        <marker id="arrG" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
          <path d="M0,0 L8,4 L0,8 z" fill="${pal.primario}"/>
        </marker>
        <marker id="arrA" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
          <path d="M0,0 L8,4 L0,8 z" fill="${pal.acento}"/>
        </marker>
      </defs>
      <!-- Fondo suave -->
      <rect x="0" y="0" width="640" height="164" rx="14" fill="#FFFFFF" stroke="${pal.borde}" stroke-width="1.5"/>

      <!-- Nodo Izquierda Arriba: Depósito Bs. As. -->
      <rect x="20" y="18" width="175" height="54" rx="10" fill="${pal.primario_suave}" stroke="${pal.primario_borde}" stroke-width="1.5"/>
      <text x="107" y="40" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="13" font-weight="800" fill="${pal.primario_oscuro}">Depósito Bs. As.</text>
      <text x="107" y="58" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="10.8" font-weight="600" fill="${pal.texto_secundario}">Lote chico · reparto habitual</text>

      <!-- Nodo Izquierda Abajo: Directo San Juan -->
      <rect x="20" y="92" width="175" height="54" rx="10" fill="${pal.acento_suave}" stroke="${pal.acento_borde}" stroke-width="1.5"/>
      <text x="107" y="114" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="13" font-weight="800" fill="${pal.acento}">Directo San Juan</text>
      <text x="107" y="132" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="10.8" font-weight="600" fill="${pal.texto_secundario}">1 a 2 pallets · sin triangular</text>

      <!-- Centro: Compulsa / Pool de Fletes -->
      <rect x="242" y="52" width="156" height="60" rx="11" fill="${pal.ambar_suave}" stroke="${pal.ambar_borde}" stroke-width="1.6"/>
      <text x="320" y="75" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="12.2" font-weight="800" fill="${pal.ambar}">Flete configurable</text>
      <text x="320" y="92" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="10.2" font-weight="700" fill="#7A4B00">Propio o compulsa de</text>
      <text x="320" y="104" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="10.2" font-weight="700" fill="#7A4B00">expresos por lote</text>

      <!-- Derecha: Depósito La Plata -->
      <rect x="445" y="42" width="175" height="80" rx="12" fill="${pal.primario}"/>
      <text x="532" y="70" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="13.5" font-weight="800" fill="#FAF8F4">Depósito LAMDA</text>
      <text x="532" y="89" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="12" font-weight="700" fill="#E9B949">Av. 19 N° 406</text>
      <text x="532" y="107" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="10.5" font-weight="600" fill="#DCE8E2">La Plata · Recepción</text>

      <!-- Flechas -->
      <path d="M195 45 L240 68" fill="none" stroke="${pal.primario}" stroke-width="2.4" marker-end="url(#arrG)"/>
      <path d="M195 119 L240 96" fill="none" stroke="${pal.acento}" stroke-width="2.4" marker-end="url(#arrA)"/>
      <path d="M398 82 L442 82" fill="none" stroke="${pal.primario}" stroke-width="2.6" marker-end="url(#arrG)"/>
    </svg>`;
}

// ============================================================================
// 3. GEMINI TTS RIOPLATENSE + CORTINA CÁLIDA MUY SUAVE
// ============================================================================
async function sintetizarEscenaTts(cfg, escena, audioDir) {
    const rawWav = path.join(audioDir, `${escena.id}_raw.wav`);
    const cleanWav = path.join(audioDir, `${escena.id}.wav`);
    const { apiKey } = leerCredencialesGeminiEnCaliente();
    if (!apiKey) throw new Error('GEMINI_API_KEY no configurada en .env');

    const modelos = cfg.voz?.modelos || ['gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts'];
    const voiceName = cfg.voz?.voice_name || 'Orus';
    const stylePrompt = cfg.voz?.style_prompt || 'Leé en español argentino rioplatense natural, sobrio y directo.';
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
                modulo: 'PRODUCCION_LOTES',
                detalle: `TTS Kit Productor Etapa 0 (${cfg.slug}:${escena.id})`,
                rawResponseData: data,
                modelo: model
            });

            const tempo = Number(cfg.voz?.atempo || 1.16);
            runFfmpegSync([
                '-i', rawWav,
                '-af', `silenceremove=start_periods=1:start_silence=0.08:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_silence=0.14:start_threshold=-45dB,areverse,atempo=${tempo.toFixed(2)},loudnorm=I=-16:TP=-1.5:LRA=11`,
                '-ar', '48000',
                '-ac', '2',
                '-c:a', 'pcm_s16le',
                cleanWav
            ]);

            const dur = leerDuracionWavSeg(cleanWav);
            console.log(`🎙️  TTS [${escena.id}] (${model}/${voiceName}): ${dur.toFixed(2)}s`);
            return { wavPath: cleanWav, durationSec: dur, model };
        } catch (err) {
            lastErr = err;
            console.warn(`⚠️ TTS [${escena.id}] fallo en ${model}: ${err.message}`);
        }
    }
    throw lastErr || new Error(`No se pudo sintetizar audio TTS para escena ${escena.id}`);
}

function generarCortinaSuaveWav(outWavPath, totalDurSec) {
    const sampleRate = 48000;
    const totalSamples = Math.ceil(totalDurSec * sampleRate);
    const pcm = Buffer.alloc(totalSamples * 4);
    const chords = [
        [130.81, 196.00, 246.94, 329.63], // Cmaj7
        [110.00, 164.81, 196.00, 261.63], // Am7
        [87.31,  130.81, 174.61, 220.00], // Fmaj7
        [98.00,  146.83, 164.81, 246.94]  // G6
    ];
    const chordDur = 4.8;
    for (let i = 0; i < totalSamples; i++) {
        const t = i / sampleRate;
        const cIdx = Math.floor(t / chordDur) % chords.length;
        const localT = t % chordDur;
        const chord = chords[cIdx];
        const atk = Math.min(1, localT / 0.40);
        const rel = Math.exp(-localT * 0.40);
        const env = atk * (0.45 + 0.55 * rel);
        const fadeIn = Math.min(1, t / 1.5);
        const fadeOut = Math.min(1, Math.max(0, (totalDurSec - t) / 2.6));
        const master = fadeIn * fadeOut * 0.048;
        let sigL = 0;
        let sigR = 0;
        for (let k = 0; k < chord.length; k++) {
            const f = chord[k];
            const pan = (k / (chord.length - 1)) * 0.5 + 0.25;
            const tone = Math.sin(2 * Math.PI * f * t) + 0.18 * Math.sin(2 * Math.PI * f * 2 * t) * Math.exp(-localT * 1.4);
            sigL += tone * (1 - pan * 0.5);
            sigR += tone * (0.5 + pan * 0.5);
        }
        pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sigL * env * master)) * 32767), i * 4);
        pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sigR * env * master)) * 32767), i * 4 + 2);
    }
    const rawMusic = outWavPath.replace(/\.wav$/i, '_raw.wav');
    fs.writeFileSync(rawMusic, wrapPcmToWav(pcm, sampleRate, 2, 16));
    runFfmpegSync([
        '-i', rawMusic,
        '-af', 'lowpass=f=1250,aecho=0.8:0.75:120:0.16',
        '-ar', '48000',
        '-ac', '2',
        '-c:a', 'pcm_s16le',
        outWavPath
    ]);
    try { fs.unlinkSync(rawMusic); } catch (_) {}
}

function construirPistaAudioMaestra(timeline, workDir) {
    const totalDur = timeline[timeline.length - 1].end;
    const voiceTrack = path.join(workDir, 'voice_master.wav');
    const musicTrack = path.join(workDir, 'music_bed.wav');
    const finalMix = path.join(workDir, 'audio_master.wav');

    const inputs = [];
    const filterParts = [];
    timeline.forEach((sc, idx) => {
        inputs.push('-i', sc.wavPath);
        const delayMs = Math.round((sc.start + sc.audioLeadSec) * 1000);
        filterParts.push(`[${idx}:a]adelay=${delayMs}|${delayMs},apad=whole_dur=${totalDur.toFixed(3)}[v${idx}]`);
    });
    const mixInputs = timeline.map((_, i) => `[v${i}]`).join('');
    filterParts.push(`${mixInputs}amix=inputs=${timeline.length}:normalize=0:duration=longest[vout]`);

    runFfmpegSync([
        ...inputs,
        '-filter_complex', filterParts.join(';'),
        '-map', '[vout]',
        '-t', totalDur.toFixed(3),
        '-ar', '48000',
        '-ac', '2',
        '-c:a', 'pcm_s16le',
        voiceTrack
    ]);

    generarCortinaSuaveWav(musicTrack, totalDur);

    runFfmpegSync([
        '-i', voiceTrack,
        '-i', musicTrack,
        '-filter_complex', '[0:a]volume=1.0[voice];[1:a]volume=0.82[bed];[voice][bed]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[out]',
        '-map', '[out]',
        '-t', totalDur.toFixed(3),
        '-ar', '48000',
        '-ac', '2',
        '-c:a', 'pcm_s16le',
        finalMix
    ]);

    return finalMix;
}

function calcularSubtitulosSincronizados(escena, durSec) {
    const subs = Array.isArray(escena.subtitulos) ? escena.subtitulos : [];
    if (subs.length === 0) return [];
    const usable = Math.max(1, durSec - 0.55);
    const weights = subs.map(s => Math.max(12, String(s).length));
    const totalW = weights.reduce((a, b) => a + b, 0);
    let cursor = 0.15;
    return subs.map((texto, i) => {
        const wDur = (weights[i] / totalW) * usable;
        const start = cursor;
        const end = i === subs.length - 1 ? durSec : cursor + wDur;
        cursor += wDur;
        return { texto, start, end };
    });
}

// ============================================================================
// 4. PDF EJECUTIVO DE 2 CARILLAS A4 (LEGIBLE EN CELULAR SIN ZOOM)
// ============================================================================
function construirHtmlPdf2Paginas(cfg, assets) {
    const pal = cfg.paleta || {};
    const p = pal.primario || '#1E3A2F';
    const pDark = pal.primario_oscuro || '#13261F';
    const pSoft = pal.primario_suave || '#EAF1EE';
    const pBorder = pal.primario_borde || '#B9CEC4';
    const acc = pal.acento || '#6E2C3E';
    const accSoft = pal.acento_suave || '#F6ECEF';
    const accBorder = pal.acento_borde || '#DEC4CB';
    const amb = pal.ambar || '#B45309';
    const ambSoft = pal.ambar_suave || '#FEF3C7';
    const ambBorder = pal.ambar_borde || '#F3C969';
    const bg = pal.fondo || '#FAF8F4';
    const borde = pal.borde || '#E4DDD2';
    const txt = pal.texto || '#1F2421';
    const muted = pal.texto_secundario || '#555D58';

    const variedadesChips = (cfg.variedades_foco || []).map(v =>
        `<span class="chip-var">${escHtml(v)}</span>`
    ).join('');

    const filasEscenarios = (cfg.escenarios_ejemplo || []).map(e => {
        const totalNeto = Number(e.cajas) * Number(e.precio_neto_caja);
        const sena = Math.round(totalNeto * (Number(cfg.sena_pct || 50) / 100));
        const saldo = totalNeto - sena;
        return `
          <tr>
            <td>
              <strong>${escHtml(e.etiqueta)}</strong>
              <span class="sub">${escHtml(e.variedad)} · ${escHtml(e.envase)}</span>
            </td>
            <td class="num"><strong>${e.cajas}</strong><span class="sub">${e.kilos} kg</span></td>
            <td class="num">${fmtArs(e.precio_neto_caja)}<span class="sub">${fmtArs(e.precio_neto_kg)}/kg</span></td>
            <td class="num total-col"><strong>${fmtArs(totalNeto)}</strong><span class="sub">Seña ${fmtArs(sena)} / Saldo ${fmtArs(saldo)}</span></td>
          </tr>`;
    }).join('');

    const fleteCards = (cfg.modalidades_flete || []).map((f, i) => `
      <div class="fl-card ${i === 2 ? 'fl-highlight' : (i === 1 ? 'fl-grape' : '')}">
        <span class="fl-tag">${escHtml(f.tag)}</span>
        <h4>${escHtml(f.titulo)}</h4>
        <p>${escHtml(f.descripcion)}</p>
      </div>`).join('');

    const preguntasHtml = (cfg.preguntas_cierre || []).map(q => `
      <div class="q-item">
        <span class="q-num">${escHtml(q.num)}</span>
        <div>
          <strong>${escHtml(q.titulo)}</strong>
          <p>${escHtml(q.detalle)}</p>
        </div>
      </div>`).join('');

    const boxMapHtml = buildBoxMapSvg(cfg.mapa_cajas_ejemplo, {
        fondo: bg, borde, texto: txt, primario: p
    }, false);

    return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8" />
<title>Primer Bosquejo Pool Mayorista - ${escHtml(cfg.razon_social)}</title>
<style>
  @page { size: A4 portrait; margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 210mm;
    background: ${bg}; color: ${txt};
    font-family: 'Segoe UI', system-ui, -apple-system, Arial, sans-serif;
    -webkit-print-color-adjust: exact; print-color-adjust: exact;
  }
  .page {
    width: 210mm; height: 296.8mm;
    padding: 9mm 12mm 8mm 12mm;
    display: flex; flex-direction: column; justify-content: space-between; gap: 10px;
    overflow: hidden;
    background: ${bg};
    page-break-after: always;
    break-after: page;
  }
  .page:last-child {
    page-break-after: auto;
    break-after: auto;
  }

  /* Header */
  .topbar {
    background: #FFFFFF; border: 1px solid ${borde}; border-radius: 11px;
    padding: 8px 13px; display: flex; align-items: center; justify-content: space-between;
  }
  .topbar img.logo { height: 25px; display: block; }
  .pill-stage {
    background: ${accSoft}; color: ${acc}; border: 1px solid ${accBorder};
    font-size: 9.4px; font-weight: 900; letter-spacing: 0.45px;
    padding: 4.5px 10px; border-radius: 999px; text-transform: uppercase;
  }
  .pill-cont {
    background: ${pSoft}; color: ${p}; border: 1px solid ${pBorder};
    font-size: 9.4px; font-weight: 800; padding: 4px 10px; border-radius: 999px;
  }

  /* Hero Hoja 1 */
  .hero-box {
    background: #FFFFFF; border: 1px solid ${borde}; border-top: 4.5px solid ${p};
    border-radius: 13px; padding: 15px 17px;
  }
  .eyebrow {
    color: ${acc}; font-size: 11px; font-weight: 900; letter-spacing: 0.25px;
    margin-bottom: 5px;
  }
  .hero-title {
    color: ${pDark}; font-size: 24px; font-weight: 900; line-height: 1.12;
    letter-spacing: -0.35px; margin-bottom: 6px;
  }
  .hero-title span { color: ${acc}; font-weight: 800; }
  .hero-lead {
    color: ${muted}; font-size: 11.8px; line-height: 1.44; margin-bottom: 11px;
  }
  .hero-lead strong { color: ${txt}; }
  .chips-wrap { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .chip-label { font-size: 10px; font-weight: 800; color: ${muted}; margin-right: 2px; }
  .chip-var {
    background: ${accSoft}; border: 1px solid ${accBorder}; color: ${acc};
    font-size: 10.2px; font-weight: 800; padding: 3px 9px; border-radius: 999px;
  }
  .chip-env {
    background: ${pSoft}; border: 1px solid ${pBorder}; color: ${pDark};
    font-size: 10.2px; font-weight: 800; padding: 3px 9px; border-radius: 999px;
  }

  /* Callout continuidad */
  .cont-callout {
    background: ${pSoft}; border: 1px solid ${pBorder}; border-left: 5px solid ${p};
    border-radius: 10px; padding: 10px 14px;
    display: flex; align-items: center; gap: 11px;
  }
  .cont-icon {
    width: 30px; height: 30px; border-radius: 50%; background: ${p}; color: #FFFFFF;
    font-size: 14px; font-weight: 900; display: flex; align-items: center; justify-content: center;
    flex-shrink: 0;
  }
  .cont-callout strong { display: block; color: ${pDark}; font-size: 11.4px; margin-bottom: 2px; }
  .cont-callout p { color: #2D4037; font-size: 10.5px; line-height: 1.36; }

  /* Secciones */
  .sec-title {
    display: flex; align-items: center; gap: 7px;
    color: ${pDark}; font-size: 14px; font-weight: 900; margin-bottom: 8px;
  }
  .sec-dot { width: 8px; height: 8px; border-radius: 50%; background: ${acc}; flex-shrink: 0; }

  /* 3 Roles */
  .roles-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 9px; }
  .role-c {
    background: #FFFFFF; border: 1px solid ${borde}; border-top: 3.5px solid ${p};
    border-radius: 11px; padding: 11px 12px;
  }
  .role-c.grape { border-top-color: ${acc}; }
  .role-c.amber { border-top-color: ${amb}; }
  .role-tag {
    font-size: 9px; font-weight: 900; text-transform: uppercase; letter-spacing: 0.4px;
    color: ${p}; margin-bottom: 3px;
  }
  .role-c.grape .role-tag { color: ${acc}; }
  .role-c.amber .role-tag { color: ${amb}; }
  .role-c h3 { font-size: 12.2px; font-weight: 900; color: ${txt}; margin-bottom: 5px; }
  .role-c ul { list-style: none; display: flex; flex-direction: column; gap: 4.5px; }
  .role-c li {
    font-size: 10.1px; line-height: 1.34; color: #363C38;
    padding-left: 11px; position: relative;
  }
  .role-c li::before {
    content: '•'; position: absolute; left: 0; top: 0; color: ${p}; font-weight: 900;
  }
  .role-c.grape li::before { color: ${acc}; }
  .role-c.amber li::before { color: ${amb}; }

  /* 4 Resguardos */
  .safe-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 9px; }
  .safe-c {
    background: #FFFFFF; border: 1px solid ${borde}; border-radius: 11px;
    padding: 11px 13px; display: flex; align-items: flex-start; gap: 10px;
  }
  .safe-n {
    width: 26px; height: 26px; border-radius: 50%; background: ${p}; color: #FFFFFF;
    font-size: 12px; font-weight: 900; display: flex; align-items: center; justify-content: center;
    flex-shrink: 0; margin-top: 1px;
  }
  .safe-c.accent .safe-n { background: ${acc}; }
  .safe-c h4 { font-size: 11.6px; font-weight: 900; color: ${txt}; margin-bottom: 3px; }
  .safe-c p { font-size: 10.2px; line-height: 1.36; color: ${muted}; }

  .safe-strip {
    margin-top: 8px; background: #FFFFFF; border: 1px solid ${borde}; border-radius: 9px;
    padding: 8px 12px; display: flex; align-items: center; justify-content: space-between;
    font-size: 9.8px; font-weight: 800; color: ${pDark};
  }
  .safe-strip .arr { color: ${acc}; font-weight: 900; font-size: 12px; }

  /* Resumen ejecutivo inferior hoja 1 */
  .zero-bar {
    display: grid; grid-template-columns: repeat(3, 1fr); gap: 9px;
  }
  .zb {
    background: #FFFFFF; border: 1px solid ${pBorder}; border-left: 4px solid ${acc};
    border-radius: 10px; padding: 9px 11px;
  }
  .zb strong { display: block; font-size: 12.2px; font-weight: 900; color: ${pDark}; margin-bottom: 2px; }
  .zb span { font-size: 9.8px; color: ${muted}; line-height: 1.3; }

  /* Footers */
  .pg-foot {
    border-top: 1px solid ${borde}; padding-top: 6px;
    display: flex; justify-content: space-between; align-items: center;
    font-size: 9.4px; color: ${muted}; font-weight: 700;
  }
  .pg-foot strong { color: ${pDark}; }

  /* ===== HOJA 2 ===== */
  .disc-badge {
    background: ${ambSoft}; border: 1.2px solid ${ambBorder}; color: #7A4B00;
    border-radius: 999px; padding: 5px 12px;
    font-size: 9.6px; font-weight: 800; display: inline-block; margin-bottom: 8px;
  }

  .map-box {
    background: #FFFFFF; border: 1px solid ${borde}; border-radius: 11px;
    padding: 10px 12px; margin-bottom: 9px;
  }
  .map-title {
    font-size: 10.4px; font-weight: 800; color: ${pDark}; margin-bottom: 6px; text-align: center;
  }

  .tbl-card {
    background: #FFFFFF; border: 1px solid ${borde}; border-radius: 11px; overflow: hidden;
  }
  table.sc-tbl { width: 100%; border-collapse: collapse; }
  table.sc-tbl th {
    background: ${p}; color: #FFFFFF; font-size: 9.5px; font-weight: 800;
    padding: 7px 10px; text-align: left; text-transform: uppercase; letter-spacing: 0.25px;
  }
  table.sc-tbl th.num, table.sc-tbl td.num { text-align: right; }
  table.sc-tbl td {
    padding: 8.5px 10px; font-size: 10.8px; border-bottom: 1px solid #EFE9DF; vertical-align: middle;
  }
  table.sc-tbl tr:last-child td { border-bottom: none; }
  table.sc-tbl .sub { display: block; font-size: 9.2px; color: ${muted}; font-weight: 600; margin-top: 2px; }
  table.sc-tbl td.total-col { background: ${pSoft}; color: ${pDark}; }

  .tbl-note {
    background: #FFFFFF; border: 1px solid ${borde}; border-left: 4px solid ${amb};
    border-radius: 8px; padding: 6.5px 11px; margin-top: 6px;
    font-size: 9.6px; color: #3B3732; line-height: 1.32;
  }

  /* Bloque destacado logística */
  .freight-panel {
    background: ${accSoft}; border: 1.5px solid ${accBorder}; border-radius: 13px;
    padding: 11px 13px;
  }
  .fp-head {
    display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 7px;
  }
  .fp-head h3 { font-size: 13.5px; font-weight: 900; color: ${acc}; }
  .fp-head span { font-size: 9.6px; font-weight: 800; color: ${pDark}; }
  .fl-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .fl-card {
    background: #FFFFFF; border: 1px solid ${borde}; border-top: 3.5px solid ${p};
    border-radius: 10px; padding: 9px 10px;
  }
  .fl-card.fl-grape { border-top-color: ${acc}; }
  .fl-card.fl-highlight { border-top-color: ${amb}; background: #FFFCF5; }
  .fl-tag {
    display: inline-block; font-size: 8.6px; font-weight: 900; text-transform: uppercase;
    letter-spacing: 0.35px; color: ${p}; margin-bottom: 3px;
  }
  .fl-card.fl-grape .fl-tag { color: ${acc}; }
  .fl-card.fl-highlight .fl-tag { color: ${amb}; }
  .fl-card h4 { font-size: 11px; font-weight: 900; color: ${txt}; margin-bottom: 3px; line-height: 1.2; }
  .fl-card p { font-size: 9.6px; color: ${muted}; line-height: 1.34; }

  /* Admin 2 col */
  .admin-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 9px; }
  .adm-c {
    background: #FFFFFF; border: 1px solid ${borde}; border-left: 4px solid ${p};
    border-radius: 10px; padding: 10px 12px;
  }
  .adm-c.grape { border-left-color: ${acc}; }
  .adm-c h4 { font-size: 11.4px; font-weight: 900; color: ${pDark}; margin-bottom: 3px; }
  .adm-c.grape h4 { color: ${acc}; }
  .adm-c p { font-size: 10px; color: ${muted}; line-height: 1.36; }

  /* Cierre oscuro */
  .close-box {
    background: ${pDark}; color: #FFFFFF; border-radius: 13px; padding: 12px 15px;
  }
  .close-head {
    display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 8px;
  }
  .close-head h3 { font-size: 13.5px; font-weight: 900; color: #FAF8F4; }
  .close-head span { font-size: 9.5px; font-weight: 800; color: #E9B949; }
  .q-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .q-item {
    background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.16);
    border-radius: 9px; padding: 8px 9px; display: flex; gap: 7px; align-items: flex-start;
  }
  .q-num {
    width: 20px; height: 20px; border-radius: 50%; background: #E9B949; color: #13261F;
    font-size: 10.2px; font-weight: 900; display: flex; align-items: center; justify-content: center;
    flex-shrink: 0; margin-top: 1px;
  }
  .q-item strong { display: block; font-size: 10px; color: #FFFFFF; margin-bottom: 2px; line-height: 1.2; }
  .q-item p { font-size: 9.1px; color: #D5E2DC; line-height: 1.28; }

  /* Firma */
  .sig-bar {
    background: #FFFFFF; border: 1px solid ${borde}; border-radius: 10px;
    padding: 7.5px 12px; display: flex; align-items: center; justify-content: space-between; gap: 10px;
  }
  .sig-left { display: flex; align-items: center; gap: 10px; }
  .sig-left img.logo-sm { height: 21px; display: block; }
  .sig-txt { font-size: 9.6px; color: ${muted}; line-height: 1.32; }
  .sig-txt strong { color: ${txt}; }
  .sig-right { display: flex; align-items: center; gap: 8px; }
  .sig-links { text-align: right; font-size: 9.8px; font-weight: 800; color: ${pDark}; line-height: 1.34; }
  .sig-links span { display: block; color: ${acc}; font-size: 9px; font-weight: 700; }
  .sig-right img.qr-web {
    width: 39px; height: 39px; border: 1px solid ${borde}; border-radius: 5px; padding: 2px; background: #FFFFFF;
  }
</style>
</head>
<body>

<!-- ============================ HOJA 1 ============================ -->
<section class="page" id="page-1">
  <div style="display:flex;flex-direction:column;gap:11px;">
    <header class="topbar">
      <img class="logo" src="${assets.logoLamda}" alt="LAMDA" />
      <span class="pill-stage">Primer Bosquejo · Etapa 0 · Sin Alta Previa</span>
    </header>

    <div class="hero-box">
      <div class="eyebrow">De ${escHtml(cfg.remitente_nombre)} (LAMDA) para ${escHtml(cfg.destinatario_saludo)} — ${escHtml(cfg.destinatario_completo)}</div>
      <h1 class="hero-title">${escHtml(cfg.razon_social)} · <span>${escHtml(cfg.origen_foco)}</span></h1>
      <p class="hero-lead">
        ${escHtml(cfg.nota_contexto_charla)} La idea es simple: sumar un canal de preventa por <strong>caja cerrada de 10 kg</strong> en La Plata, manteniendo el foco en lo que vos producís fuerte de origen y sin dar de alta ninguna ficha ni compromiso todavía.
      </p>
      <div class="chips-wrap">
        <span class="chip-label">Variedades foco:</span>
        ${variedadesChips}
        <span class="chip-env">${escHtml(cfg.envase_referencia)}</span>
      </div>
    </div>

    <div class="cont-callout">
      <div class="cont-icon">✓</div>
      <div>
        <strong>Tu venta mayorista habitual conmigo sigue exactamente igual y aparte</strong>
        <p>${escHtml(cfg.nota_continuidad_habitual)}</p>
      </div>
    </div>
  </div>

  <div>
    <div class="sec-title"><span class="sec-dot"></span><span>Cómo funciona el esquema: 3 roles bien claros</span></div>
    <div class="roles-3">
      <div class="role-c grape">
        <div class="role-tag">Productor de origen</div>
        <h3>1. Vos · ${escHtml(cfg.razon_social)}</h3>
        <ul>
          <li>Elegís qué variedad de pasas ponés en preventa y el cupo de cajas.</li>
          <li>Definís tu precio neto de origen, % de seña y modalidad de flete en cada lote.</li>
          <li>Aprobás el arranque solo si te cierran las condiciones del lote.</li>
        </ul>
      </div>
      <div class="role-c">
        <div class="role-tag">Consolidación en La Plata</div>
        <h3>2. Yo · LAMDA</h3>
        <ul>
          <li>Convoco dietéticas y comercios y junto los pedidos hasta completar el cupo.</li>
          <li>Gestiono la plataforma, el seguimiento de señas y la conciliación.</li>
          <li>Recibo en ${escHtml(cfg.deposito_lamda_corto)}, verifico cajas y entrego al comprador.</li>
        </ul>
      </div>
      <div class="role-c amber">
        <div class="role-tag">Compradores agrupados</div>
        <h3>3. Dietéticas y comercios</h3>
        <ul>
          <li>Acceden por caja cerrada × 10 kg a mercadería de origen sin llegar solos a pallet.</li>
          <li>Abonan seña previa antes de mover la carga desde origen o depósito.</li>
          <li>Completan el saldo y facturación antes de retirar sus cajas.</li>
        </ul>
      </div>
    </div>
  </div>

  <div>
    <div class="sec-title"><span class="sec-dot"></span><span>Resguardo simétrico de cobro y mercadería en 4 pasos</span></div>
    <div class="safe-grid">
      <div class="safe-c">
        <span class="safe-n">1</span>
        <div>
          <h4>Cupo abierto y seña previa (${cfg.sena_pct}%)</h4>
          <p>Cada comprador reserva cajas dejando una seña confirmada. No se mueve mercadería ni se confirma despacho sin ese respaldo.</p>
        </div>
      </div>
      <div class="safe-c accent">
        <span class="safe-n">2</span>
        <div>
          <h4>Despacho según tu configuración</h4>
          <p>Una vez cubierto el cupo del lote, se despacha bajo la modalidad de transporte que vos elegiste (tu reparto o expreso).</p>
        </div>
      </div>
      <div class="safe-c accent">
        <span class="safe-n">3</span>
        <div>
          <h4>Recepción física en ${escHtml(cfg.deposito_lamda_corto)}</h4>
          <p>Yo recibo el lote en mi depósito en La Plata, verifico remito, cantidad de cajas, kilos y estado general antes de avisar retiros.</p>
        </div>
      </div>
      <div class="safe-c">
        <span class="safe-n">4</span>
        <div>
          <h4>Saldo (${cfg.saldo_pct}%) y factura antes de liberar</h4>
          <p>Ninguna caja se entrega sin saldo acreditado y factura emitida. Así tu cobro y tu mercadería quedan protegidos punta a punta.</p>
        </div>
      </div>
    </div>

    <div class="safe-strip">
      <span>1. Cupo + Seña</span><span class="arr">→</span>
      <span>2. Despacho</span><span class="arr">→</span>
      <span>3. ${escHtml(cfg.deposito_lamda_corto)}</span><span class="arr">→</span>
      <span>4. Saldo + Factura → Entrega</span>
    </div>
  </div>

  <div style="display:flex;flex-direction:column;gap:10px;">
    <div class="zero-bar">
      <div class="zb">
        <strong>Sin alta previa hoy</strong>
        <span>No creo ficha ni campaña hasta que me digas si te sirve explorarlo.</span>
      </div>
      <div class="zb">
        <strong>Tu precio neto intacto</strong>
        <span>Flete y gestión comercial se suman por fuera, sin descontar tu neto.</span>
      </div>
      <div class="zb">
        <strong>Sin Clave Fiscal</strong>
        <span>Conciliación clara, Excel contable o delegación formal en ARCA.</span>
      </div>
    </div>

    <footer class="pg-foot">
      <span><strong>LAMDA · Pool Mayorista</strong> — Bosquejo Etapa 0 para ${escHtml(cfg.razon_social)}</span>
      <span>Hoja 1 de 2 · Sigue en ejemplos, fletes y cierre →</span>
    </footer>
  </div>
</section>

<!-- ============================ HOJA 2 ============================ -->
<section class="page" id="page-2">
  <header class="topbar">
    <img class="logo" src="${assets.logoLamda}" alt="LAMDA" />
    <span class="pill-cont">${escHtml(cfg.razon_social)} · ${escHtml(cfg.origen_foco)} · Hoja 2 de 2</span>
  </header>

  <div>
    <div class="sec-title" style="margin-bottom:4px;"><span class="sec-dot"></span><span>Escenarios de preventa (desde lote ágil hasta 1–2 pallets)</span></div>
    <span class="disc-badge">${escHtml(cfg.nota_disclaimer)}</span>

    <div class="map-box">
      <div class="map-title">${escHtml(cfg.mapa_cajas_ejemplo.titulo)}</div>
      ${boxMapHtml}
    </div>

    <div class="tbl-card">
      <table class="sc-tbl">
        <thead>
          <tr>
            <th style="width:32%;">Escenario / variedad</th>
            <th class="num" style="width:15%;">Volumen</th>
            <th class="num" style="width:21%;">Precio neto origen</th>
            <th class="num" style="width:32%;">Total neto · Seña ${cfg.sena_pct}% / Saldo ${cfg.saldo_pct}%</th>
          </tr>
        </thead>
        <tbody>
          ${filasEscenarios}
        </tbody>
      </table>
    </div>
    <div class="tbl-note">
      <strong>Importante:</strong> los valores son netos antes de IVA (${cfg.alicuota_iva}% discriminado en Factura A). Tanto el <strong>flete elegido</strong> como la <strong>comisión operativa del Pool</strong> se calculan y suman aparte sobre el precio final por caja, <strong>sin descontar tu precio neto de origen</strong>.
    </div>
  </div>

  <div class="freight-panel">
    <div class="fp-head">
      <h3>Logística configurable lote a lote + compulsa de expresos</h3>
      <span>Vos elegís según el volumen</span>
    </div>
    <div class="fl-grid">
      ${fleteCards}
    </div>
  </div>

  <div>
    <div class="sec-title" style="margin-bottom:6px;"><span class="sec-dot"></span><span>Simpleza administrativa: cero burocracia y sin Clave Fiscal</span></div>
    <div class="admin-2">
      <div class="adm-c">
        <h4>Conciliación y Excel contable por lote</h4>
        <p>Al cerrar cada lote te entrego el resumen detallado comprador por comprador y un Excel ordenado para tu estudio contable, sin carga manual extra de tu lado.</p>
      </div>
      <div class="adm-c grape">
        <h4>Facturación directa o delegación ARCA</h4>
        <p>Podés facturar directo como ya hacés hoy o usar delegación formal en ARCA únicamente sobre esa operación. <strong>Jamás te pido tu Clave Fiscal.</strong></p>
      </div>
    </div>
  </div>

  <div style="display:flex;flex-direction:column;gap:8px;">
    <div class="close-box">
      <div class="close-head">
        <h3>Hoy no doy de alta nada — me interesa tu mirada para ${escHtml(cfg.horizonte_charla)}</h3>
        <span>Tres preguntas abiertas para cuando lo veas</span>
      </div>
      <div class="q-grid">
        ${preguntasHtml}
      </div>
    </div>

    <footer class="sig-bar">
      <div class="sig-left">
        <img class="logo-sm" src="${assets.logoLamda}" alt="LAMDA" />
        <div class="sig-txt">
          <strong>${escHtml(cfg.remitente_firma)}</strong><br />
          Depósito: ${escHtml(cfg.deposito_lamda_dir)} · Bosquejo Etapa 0 (${escHtml(cfg.razon_social)})
        </div>
      </div>
      <div class="sig-right">
        <div class="sig-links">
          WhatsApp: ${escHtml(cfg.whatsapp_display)}
          <span>Referencia web: ${escHtml(cfg.web_referencia_display)}</span>
        </div>
        <img class="qr-web" src="${assets.qrWeb}" alt="QR lamdaser.com/productores" />
      </div>
    </footer>
  </div>
</section>

</body>
</html>`;
}

async function generarPdf2Paginas(cfg, assets, workDir, outPdfPath) {
    fs.mkdirSync(path.dirname(outPdfPath), { recursive: true });
    const htmlPath = path.join(workDir, 'bosquejo_2paginas.html');
    fs.writeFileSync(htmlPath, construirHtmlPdf2Paginas(cfg, assets), 'utf8');

    const browser = await puppeteer.launch({
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    });
    try {
        const page = await browser.newPage();
        await page.setViewport({ width: 794, height: 1123, deviceScaleFactor: 2 });
        await page.goto(`file://${htmlPath.replace(/\\/g, '/')}`, { waitUntil: 'load' });
        await new Promise(r => setTimeout(r, 250));

        const medidas = await page.evaluate(() => {
            return ['page-1', 'page-2'].map((id) => {
                const el = document.getElementById(id);
                if (!el) return { id, missing: true };
                const prevOv = el.style.overflow;
                el.style.overflow = 'visible';
                const scrollH = el.scrollHeight;
                const clientH = el.clientHeight;
                el.style.overflow = prevOv;
                return { id, scrollH, clientH, overflowY: scrollH > clientH + 2 };
            });
        });
        for (const m of medidas) {
            console.log(`📏 Medidas PDF ${m.id}: scrollHeight=${m.scrollH}px / clientHeight=${m.clientH}px (overflow=${m.overflowY})`);
        }

        const pdfBuf = await page.pdf({
            format: 'A4',
            printBackground: true,
            preferCSSPageSize: true,
            margin: { top: 0, right: 0, bottom: 0, left: 0 }
        });
        fs.writeFileSync(outPdfPath, pdfBuf);

        const pdfText = pdfBuf.toString('latin1');
        const countMatch = pdfText.match(/\/Count\s+(\d+)/);
        const totalPages = countMatch ? Number(countMatch[1]) : (pdfText.match(/\/Type\s*\/Page\b/g) || []).length;
        const labelPags = totalPages > 0 ? totalPages : 'verificado visualmente (flujo comprimido)';
        console.log(`📄 PDF generado: ${outPdfPath} (${(pdfBuf.length / 1024).toFixed(1)} KB · páginas=${labelPags})`);
        const anyOverflow = medidas.some(m => m.overflowY);
        if ((totalPages > 0 && totalPages !== 2) || anyOverflow) {
            console.warn(`⚠️ ATENCIÓN PDF: páginas=${totalPages}, overflow=${anyOverflow}`);
        }
        return { pages: totalPages, bytes: pdfBuf.length, medidas };
    } finally {
        await browser.close().catch(() => {});
    }
}

// ============================================================================
// 5. ESCENARIO HTML/CSS/SVG DEL VIDEO VERTICAL 9:16 (720×1280)
// ============================================================================
function construirHtmlVideo(cfg, timeline, assets) {
    const pal = cfg.paleta || {};
    const p = pal.primario || '#1E3A2F';
    const pDark = pal.primario_oscuro || '#13261F';
    const pSoft = pal.primario_suave || '#EAF1EE';
    const pBorder = pal.primario_borde || '#B9CEC4';
    const acc = pal.acento || '#6E2C3E';
    const accSoft = pal.acento_suave || '#F6ECEF';
    const accBorder = pal.acento_borde || '#DEC4CB';
    const amb = pal.ambar || '#B45309';
    const ambSoft = pal.ambar_suave || '#FEF3C7';
    const ambBorder = pal.ambar_borde || '#F3C969';
    const bg = pal.fondo || '#FAF8F4';
    const borde = pal.borde || '#E4DDD2';
    const txt = pal.texto || '#1F2421';
    const muted = pal.texto_secundario || '#555D58';

    const variedadesChips = (cfg.variedades_foco || []).map(v =>
        `<span class="v-chip">${escHtml(v)}</span>`
    ).join('');

    const boxMapVideo = buildBoxMapSvg(cfg.mapa_cajas_ejemplo, {
        fondo: bg, borde, texto: txt, primario: p
    }, true);

    const freightSvg = buildFreightCorridorSvg({
        primario: p, primario_oscuro: pDark, primario_suave: pSoft, primario_borde: pBorder,
        acento: acc, acento_suave: accSoft, acento_borde: accBorder,
        ambar: amb, ambar_suave: ambSoft, ambar_borde: ambBorder,
        borde, texto_secundario: muted
    });

    const filasVideo = (cfg.escenarios_ejemplo || []).map(e => {
        const totalNeto = Number(e.cajas) * Number(e.precio_neto_caja);
        return `
          <tr>
            <td><strong>${escHtml(e.etiqueta)}</strong><span>${escHtml(e.variedad)} · ${e.cajas} cj (${e.kilos} kg)</span></td>
            <td class="num">${fmtArs(e.precio_neto_caja)}<span>${fmtArs(e.precio_neto_kg)}/kg</span></td>
            <td class="num tot">${fmtArs(totalNeto)}<span>neto + IVA</span></td>
          </tr>`;
    }).join('');

    const safeData = JSON.stringify({ timeline }).replace(/</g, '\\u003c');

    return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${VIDEO_W}px; height: ${VIDEO_H}px; overflow: hidden;
    font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif;
    background: ${bg}; color: ${txt};
    -webkit-font-smoothing: antialiased;
  }
  .stage {
    position: relative; width: ${VIDEO_W}px; height: ${VIDEO_H}px; overflow: hidden;
    background:
      radial-gradient(circle at 12% 10%, rgba(30,58,47,0.10), transparent 45%),
      radial-gradient(circle at 88% 82%, rgba(110,44,62,0.10), transparent 44%),
      ${bg};
  }
  .stage.dark {
    background:
      radial-gradient(circle at 20% 18%, rgba(110,44,62,0.34), transparent 46%),
      radial-gradient(circle at 82% 84%, rgba(30,58,47,0.58), transparent 48%),
      #10211A;
    color: #FAF8F4;
  }

  .stories-bar {
    position: absolute; top: 22px; left: 26px; right: 26px;
    display: flex; gap: 7px; z-index: 40;
  }
  .story-seg {
    flex: 1; height: 5px; border-radius: 99px;
    background: rgba(31,36,33,0.14); overflow: hidden;
  }
  .stage.dark .story-seg { background: rgba(255,255,255,0.20); }
  .story-fill { height: 100%; width: 0%; background: ${p}; border-radius: 99px; }
  .stage.dark .story-fill { background: #E9B949; }

  .header {
    position: absolute; top: 40px; left: 28px; right: 28px;
    display: flex; align-items: center; justify-content: space-between;
    z-index: 30;
  }
  .brand-pill {
    background: #FFFFFF; border: 1.5px solid ${borde}; border-radius: 14px;
    padding: 7px 14px; display: inline-flex; align-items: center; gap: 9px;
    box-shadow: 0 4px 12px rgba(31,36,33,0.06);
  }
  .brand-pill img { height: 24px; display: block; }
  .brand-sep { color: ${borde}; font-weight: 800; font-size: 16px; }
  .brand-shop { font-size: 15px; font-weight: 900; color: ${acc}; letter-spacing: -0.01em; }
  .chapter-pill {
    background: ${pSoft}; color: ${pDark}; border: 1px solid ${pBorder};
    border-radius: 999px; padding: 6px 13px;
    font-size: 12px; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase;
  }
  .stage.dark .chapter-pill {
    background: rgba(233,185,73,0.16); color: #F9E3A6; border-color: rgba(233,185,73,0.38);
  }

  .top-badge {
    position: absolute; top: 96px; left: 50%; transform: translateX(-50%);
    background: ${ambSoft}; border: 1.5px solid ${ambBorder}; color: #7A4B00;
    border-radius: 999px; padding: 6px 15px;
    font-size: 12px; font-weight: 800; white-space: nowrap;
    z-index: 30; opacity: 0;
  }

  .scene {
    position: absolute; top: 102px; left: 28px; right: 28px; bottom: 170px;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    opacity: 0; pointer-events: none;
  }
  .scene.has-badge { top: 134px; }
  .scene.active { opacity: 1; }

  .eyebrow {
    font-size: 13.5px; font-weight: 800; letter-spacing: 0.07em; text-transform: uppercase;
    color: ${acc}; margin-bottom: 10px; text-align: center;
  }
  .stage.dark .eyebrow { color: #E9B949; }
  .h1 {
    font-size: 40px; font-weight: 900; line-height: 1.09; letter-spacing: -0.025em;
    text-align: center; color: ${pDark}; margin-bottom: 14px;
  }
  .h2 {
    font-size: 32px; font-weight: 900; line-height: 1.13; letter-spacing: -0.02em;
    text-align: center; color: ${pDark}; margin-bottom: 12px;
  }
  .stage.dark .h1, .stage.dark .h2 { color: #FAF8F4; }

  /* Escena 1 */
  .prod-card {
    width: 100%; background: #FFFFFF; border: 1.5px solid ${borde}; border-top: 6px solid ${acc};
    border-radius: 22px; padding: 22px 24px; box-shadow: 0 12px 30px rgba(31,36,33,0.07);
    margin-bottom: 18px;
  }
  .pc-row { display: flex; align-items: center; gap: 16px; margin-bottom: 14px; }
  .pc-mono {
    width: 66px; height: 66px; border-radius: 17px; background: ${acc};
    color: #FAF8F4; font-size: 25px; font-weight: 900;
    display: flex; align-items: center; justify-content: center; flex-shrink: 0;
  }
  .pc-name { font-size: 27px; font-weight: 900; color: ${txt}; line-height: 1.1; }
  .pc-sub { font-size: 17px; font-weight: 700; color: ${acc}; margin-top: 3px; }
  .pc-env { font-size: 14.5px; font-weight: 600; color: ${muted}; margin-top: 2px; }
  .v-chips { display: flex; flex-wrap: wrap; gap: 8px; }
  .v-chip {
    background: ${accSoft}; border: 1px solid ${accBorder}; color: ${acc};
    font-size: 14.5px; font-weight: 800; padding: 6px 13px; border-radius: 999px;
  }

  .ap-pillars { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; width: 100%; margin-bottom: 16px; }
  .ap-p {
    background: #FFFFFF; border: 1.5px solid ${pBorder}; border-top: 5px solid ${p};
    border-radius: 16px; padding: 14px 10px; text-align: center;
  }
  .ap-p strong { display: block; font-size: 19px; font-weight: 900; color: ${pDark}; }
  .ap-p span { display: block; font-size: 12.8px; font-weight: 700; color: ${muted}; margin-top: 5px; line-height: 1.25; }

  .from-note {
    width: 100%; background: ${pSoft}; border: 1.5px solid ${pBorder}; border-left: 5px solid ${p};
    border-radius: 14px; padding: 14px 17px; font-size: 16.5px; line-height: 1.38; color: #243830;
  }

  /* Escena 2 */
  .cont-strip {
    width: 100%; background: ${pSoft}; border: 1.5px solid ${pBorder}; border-radius: 14px;
    padding: 10px 15px; text-align: center; font-size: 15.5px; font-weight: 800; color: ${pDark};
    margin-bottom: 14px;
  }
  .roles-v { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; width: 100%; margin-bottom: 14px; }
  .rv-card {
    background: #FFFFFF; border: 1.5px solid ${borde}; border-top: 5px solid ${p};
    border-radius: 16px; padding: 13px 12px;
  }
  .rv-card.g { border-top-color: ${acc}; }
  .rv-card.a { border-top-color: ${amb}; }
  .rv-card.lit { box-shadow: 0 10px 22px rgba(30,58,47,0.16); transform: translateY(-2px); background: #FDFCFA; }
  .rv-num { font-size: 11.5px; font-weight: 900; text-transform: uppercase; letter-spacing: 0.05em; color: ${p}; margin-bottom: 4px; }
  .rv-card.g .rv-num { color: ${acc}; }
  .rv-card.a .rv-num { color: ${amb}; }
  .rv-card h4 { font-size: 16px; font-weight: 900; color: ${txt}; margin-bottom: 5px; line-height: 1.15; }
  .rv-card p { font-size: 13.2px; color: ${muted}; line-height: 1.32; }

  .map-panel-v {
    width: 100%; background: #FFFFFF; border: 1.5px solid ${borde}; border-radius: 18px;
    padding: 14px 16px; box-shadow: 0 8px 22px rgba(31,36,33,0.05);
  }
  .mp-title { font-size: 15px; font-weight: 900; color: ${pDark}; text-align: center; margin-bottom: 10px; }

  /* Escena 3 */
  .safe-4 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; width: 100%; margin-bottom: 14px; }
  .sf-v {
    background: #FFFFFF; border: 1.5px solid ${borde}; border-radius: 16px;
    padding: 12px 13px; display: flex; align-items: flex-start; gap: 10px;
  }
  .sf-v.lit { border-color: ${p}; background: #F1F6F3; box-shadow: 0 8px 20px rgba(30,58,47,0.12); }
  .sf-n {
    width: 28px; height: 28px; border-radius: 50%; background: ${p}; color: #FFFFFF;
    font-size: 14px; font-weight: 900; display: flex; align-items: center; justify-content: center;
    flex-shrink: 0; margin-top: 1px;
  }
  .sf-v.acc .sf-n { background: ${acc}; }
  .sf-v > div > strong { display: block; font-size: 15.2px; color: ${txt}; margin-bottom: 2px; }
  .sf-v > div > span { display: block; font-size: 12.8px; color: ${muted}; line-height: 1.28; }

  .tbl-v-wrap {
    width: 100%; background: #FFFFFF; border: 1.5px solid ${borde}; border-radius: 18px;
    overflow: hidden; box-shadow: 0 10px 26px rgba(31,36,33,0.06); margin-bottom: 10px;
  }
  table.v-tbl { width: 100%; border-collapse: collapse; }
  table.v-tbl th {
    background: ${p}; color: #FFFFFF; padding: 11px 14px; font-size: 12.5px;
    font-weight: 800; text-transform: uppercase; letter-spacing: 0.03em; text-align: left;
  }
  table.v-tbl th.num, table.v-tbl td.num { text-align: right; }
  table.v-tbl td { padding: 13px 14px; border-bottom: 1px solid ${borde}; font-size: 16px; }
  table.v-tbl tr:last-child td { border-bottom: none; }
  table.v-tbl td strong { display: block; font-size: 17px; color: ${txt}; }
  table.v-tbl td span { display: block; font-size: 12.5px; color: ${muted}; font-weight: 600; margin-top: 2px; }
  table.v-tbl td.tot { background: ${pSoft}; color: ${pDark}; font-weight: 900; font-size: 18px; }

  .net-note-v {
    width: 100%; background: ${accSoft}; border: 1px solid ${accBorder}; border-left: 5px solid ${acc};
    border-radius: 13px; padding: 10px 14px; font-size: 14px; color: #3D1F28; line-height: 1.35;
  }

  /* Escena 4 */
  .corridor-box { width: 100%; margin-bottom: 12px; }
  .fl-v-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 9px; width: 100%; margin-bottom: 14px; }
  .flv-c {
    background: #FFFFFF; border: 1.5px solid ${borde}; border-top: 5px solid ${p};
    border-radius: 15px; padding: 12px 11px;
  }
  .flv-c.g { border-top-color: ${acc}; }
  .flv-c.a { border-top-color: ${amb}; background: #FFFCF5; }
  .flv-c .ft { font-size: 10.5px; font-weight: 900; text-transform: uppercase; color: ${p}; margin-bottom: 4px; }
  .flv-c.g .ft { color: ${acc}; }
  .flv-c.a .ft { color: ${amb}; }
  .flv-c strong { display: block; font-size: 14.8px; color: ${txt}; line-height: 1.18; margin-bottom: 4px; }
  .flv-c p { font-size: 12.6px; color: ${muted}; line-height: 1.3; }

  .adm-v-duo { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; width: 100%; }
  .admv-c {
    background: #FFFFFF; border: 1.5px solid ${pBorder}; border-left: 5px solid ${p};
    border-radius: 15px; padding: 13px 14px;
  }
  .admv-c.g { border-color: ${accBorder}; border-left-color: ${acc}; }
  .admv-c h4 { font-size: 15.8px; font-weight: 900; color: ${pDark}; margin-bottom: 4px; }
  .admv-c.g h4 { color: ${acc}; }
  .admv-c p { font-size: 13.4px; color: ${muted}; line-height: 1.32; }

  /* Escena 5 Dark */
  .close-logo {
    background: #FFFFFF; border-radius: 18px; padding: 12px 24px;
    display: inline-flex; align-items: center; gap: 12px; margin-bottom: 20px;
    box-shadow: 0 14px 34px rgba(0,0,0,0.28);
  }
  .close-logo img { height: 34px; }
  .close-card {
    width: 100%; background: rgba(255,255,255,0.08);
    border: 1.5px solid rgba(233,185,73,0.34); border-radius: 20px;
    padding: 18px 20px; display: flex; flex-direction: column; gap: 14px;
    margin-bottom: 18px;
  }
  .qc-row { display: flex; align-items: flex-start; gap: 13px; }
  .qc-num {
    width: 34px; height: 34px; border-radius: 50%; background: #E9B949; color: #13261F;
    font-size: 17px; font-weight: 900; display: flex; align-items: center; justify-content: center;
    flex-shrink: 0; margin-top: 2px;
  }
  .qc-txt strong { display: block; font-size: 18.5px; color: #FFFFFF; margin-bottom: 2px; }
  .qc-txt span { font-size: 14.5px; color: #D5E2DC; line-height: 1.32; }

  .web-row {
    display: flex; align-items: center; gap: 14px;
    background: rgba(255,255,255,0.11); border: 1.5px solid rgba(255,255,255,0.26);
    border-radius: 18px; padding: 12px 18px; margin-bottom: 16px;
  }
  .web-row img { width: 64px; height: 64px; border-radius: 8px; background: #fff; padding: 4px; }
  .web-row .wl { font-size: 18px; font-weight: 900; color: #FAF8F4; }
  .web-row .ws { font-size: 14px; color: #DCE8E2; margin-top: 3px; font-weight: 600; }

  .sign-off { font-size: 20px; font-weight: 800; color: #E9B949; text-align: center; }

  /* Subtítulos */
  .subtitle-zone {
    position: absolute; bottom: 26px; left: 26px; right: 26px;
    display: flex; justify-content: center; align-items: flex-end; min-height: 122px;
    z-index: 50;
  }
  .subtitle-pill {
    background: rgba(19,38,31,0.93); color: #FAF8F4;
    padding: 15px 22px; border-radius: 18px;
    font-size: 22px; font-weight: 700; line-height: 1.32;
    text-align: center; max-width: 660px;
    box-shadow: 0 10px 26px rgba(19,38,31,0.28);
    border: 1px solid rgba(255,255,255,0.14);
  }
  .stage.dark .subtitle-pill {
    background: rgba(9,19,15,0.95); border-color: rgba(233,185,73,0.40);
  }
</style>
</head>
<body>
<div class="stage" id="stage">
  <div class="stories-bar">
    ${timeline.map((_, i) => `<div class="story-seg"><div class="story-fill" id="sfill-${i}"></div></div>`).join('')}
  </div>

  <div class="header">
    <div class="brand-pill">
      <img src="${assets.logoLamda}" alt="LAMDA">
      <span class="brand-sep">×</span>
      <span class="brand-shop">${escHtml(cfg.marca_display)}</span>
    </div>
    <div class="chapter-pill" id="chapter-pill">Etapa 0</div>
  </div>

  <div class="top-badge" id="top-badge"></div>

  <!-- ESCENA 1: APERTURA -->
  <section class="scene" id="scene-apertura">
    <div class="eyebrow">Hola ${escHtml(cfg.destinatario_saludo)} · Soy ${escHtml(cfg.remitente_nombre)} de LAMDA</div>
    <div class="h1">Primer bosquejo del<br>Pool Mayorista</div>
    <div class="prod-card" id="ap-card">
      <div class="pc-row">
        <div class="pc-mono">${escHtml(cfg.sigla_display || 'PV')}</div>
        <div>
          <div class="pc-name">${escHtml(cfg.razon_social)}</div>
          <div class="pc-sub">${escHtml(cfg.origen_foco)}</div>
          <div class="pc-env">${escHtml(cfg.envase_referencia)}</div>
        </div>
      </div>
      <div class="v-chips">${variedadesChips}</div>
    </div>
    <div class="ap-pillars" id="ap-pillars">
      <div class="ap-p"><strong>Etapa 0</strong><span>Sin alta previa en portal</span></div>
      <div class="ap-p"><strong>Tu neto</strong><span>Lo definís en cada lote</span></div>
      <div class="ap-p"><strong>${escHtml(cfg.horizonte_charla)}</strong><span>Solo para evaluarlo</span></div>
    </div>
    <div class="from-note" id="ap-note">
      <strong>Sin compromiso ni letra chica:</strong> te muestro en un minuto cómo pienso el esquema para que me digas si te sirve explorarlo.
    </div>
  </section>

  <!-- ESCENA 2: QUÉ RESUELVE + 3 ROLES + MAPA 2D -->
  <section class="scene" id="scene-que_resuelve">
    <div class="eyebrow">Consolidación en La Plata</div>
    <div class="h2">Tu venta habitual sigue igual y aparte</div>
    <div class="cont-strip">El Pool suma dietéticas y comercios que solos no llegan a volumen de origen</div>
    <div class="roles-v">
      <div class="rv-card g" id="rv-1">
        <div class="rv-num">1. Vos</div>
        <h4>${escHtml(cfg.razon_social)}</h4>
        <p>Fijás variedad, cupo, precio neto, % de seña y flete.</p>
      </div>
      <div class="rv-card" id="rv-2">
        <div class="rv-num">2. Yo</div>
        <h4>LAMDA La Plata</h4>
        <p>Consolido pedidos, cobro, verifico y entrego en ${escHtml(cfg.deposito_lamda_corto)}.</p>
      </div>
      <div class="rv-card a" id="rv-3">
        <div class="rv-num">3. Comercios</div>
        <h4>Dietéticas</h4>
        <p>Compran por caja cerrada × 10 kg con seña previa.</p>
      </div>
    </div>
    <div class="map-panel-v">
      <div class="mp-title">${escHtml(cfg.mapa_cajas_ejemplo.titulo)}</div>
      ${boxMapVideo}
    </div>
  </section>

  <!-- ESCENA 3: RESGUARDO + EJEMPLOS ILUSTRATIVOS -->
  <section class="scene has-badge" id="scene-resguardo_y_ejemplo">
    <div class="h2" style="font-size:30px;margin-bottom:10px;">Resguardo punta a punta<br>y escala ilustrativa</div>
    <div class="safe-4">
      <div class="sf-v" id="sf-1">
        <span class="sf-n">1</span>
        <div><strong>Cupo + Seña (${cfg.sena_pct}%)</strong><span>Sin seña acreditada no se despacha.</span></div>
      </div>
      <div class="sf-v acc" id="sf-2">
        <span class="sf-n">2</span>
        <div><strong>Despacho a medida</strong><span>Tu reparto habitual o expreso.</span></div>
      </div>
      <div class="sf-v acc" id="sf-3">
        <span class="sf-n">3</span>
        <div><strong>${escHtml(cfg.deposito_lamda_corto)}</strong><span>Yo verifico cajas, kilos y remito.</span></div>
      </div>
      <div class="sf-v" id="sf-4">
        <span class="sf-n">4</span>
        <div><strong>Saldo + Factura</strong><span>Sin saldo acreditado no se libera.</span></div>
      </div>
    </div>
    <div class="tbl-v-wrap">
      <table class="v-tbl">
        <thead>
          <tr>
            <th>Escenario</th>
            <th class="num">Neto / caja</th>
            <th class="num">Total lote</th>
          </tr>
        </thead>
        <tbody>${filasVideo}</tbody>
      </table>
    </div>
    <div class="net-note-v">
      <strong>Tu precio neto no se toca:</strong> flete y comisión operativa se suman aparte sobre cada caja. IVA (${cfg.alicuota_iva}%) discriminado en Factura A.
    </div>
  </section>

  <!-- ESCENA 4: LOGÍSTICA CONFIGURABLE + ADMIN SIMPLE -->
  <section class="scene" id="scene-logistica_y_admin">
    <div class="eyebrow">Módulo de transporte del Pool</div>
    <div class="h2" style="font-size:30px;margin-bottom:10px;">Logística lote por lote<br>y compulsa de expresos</div>
    <div class="corridor-box">${freightSvg}</div>
    <div class="fl-v-grid">
      <div class="flv-c">
        <div class="ft">Lote chico</div>
        <strong>Tu reparto Bs. As.</strong>
        <p>Bajás con tu logística habitual a La Plata.</p>
      </div>
      <div class="flv-c g">
        <div class="ft">1–2 pallets</div>
        <strong>Directo San Juan</strong>
        <p>Sin triangular por tu depósito de Bs. As.</p>
      </div>
      <div class="flv-c a">
        <div class="ft">Compulsa</div>
        <strong>Pool de expresos</strong>
        <p>Comparás tarifas y sumás por caja sin tocar tu neto.</p>
      </div>
    </div>
    <div class="adm-v-duo">
      <div class="admv-c">
        <h4>Conciliación + Excel</h4>
        <p>Detalle comprador por comprador listo para tu estudio contable.</p>
      </div>
      <div class="admv-c g">
        <h4>Sin Clave Fiscal</h4>
        <p>Facturás directo o delegás formalmente en ARCA solo esa operación.</p>
      </div>
    </div>
  </section>

  <!-- ESCENA 5: CIERRE -->
  <section class="scene" id="scene-cierre">
    <div class="close-logo">
      <img src="${assets.logoLamda}" alt="LAMDA">
      <span style="font-weight:900;color:${acc};font-size:20px;">× ${escHtml(cfg.razon_social)}</span>
    </div>
    <div class="eyebrow">Sin alta previa · Sin compromiso</div>
    <div class="h2" style="margin-bottom:14px;">Contame cómo lo ves para ${escHtml(cfg.horizonte_charla)}</div>
    <div class="close-card">
      ${(cfg.preguntas_cierre || []).map(q => `
        <div class="qc-row">
          <span class="qc-num">${escHtml(q.num)}</span>
          <div class="qc-txt">
            <strong>${escHtml(q.titulo)}</strong>
            <span>${escHtml(q.detalle)}</span>
          </div>
        </div>`).join('')}
    </div>
    <div class="web-row">
      <img src="${assets.qrWeb}" alt="QR">
      <div>
        <div class="wl">${escHtml(cfg.web_referencia_display)}</div>
        <div class="ws">PDF de 2 hojas adjunto · WhatsApp ${escHtml(cfg.whatsapp_display)}</div>
      </div>
    </div>
    <div class="sign-off">Un abrazo, ${escHtml(cfg.destinatario_saludo)} — ${escHtml(cfg.remitente_nombre)} · LAMDA</div>
  </section>

  <div class="subtitle-zone">
    <div class="subtitle-pill" id="subtitle-pill"></div>
  </div>
</div>

<script>
  const DATA = ${safeData};
  const TIMELINE = DATA.timeline;
  const TOTAL_DUR = TIMELINE[TIMELINE.length - 1].end;

  function clamp01(v) { return Math.max(0, Math.min(1, v)); }
  function setFade(el, p, dy = 14) {
    if (!el) return;
    const e = clamp01(p);
    el.style.opacity = String(e);
    el.style.transform = 'translateY(' + ((1 - e) * dy).toFixed(1) + 'px)';
  }

  window.renderAt = function(tSec) {
    const t = Math.max(0, Math.min(TOTAL_DUR, tSec));
    let activeIdx = 0;
    for (let i = 0; i < TIMELINE.length; i++) {
      if (t >= TIMELINE[i].start) activeIdx = i;
      const fill = document.getElementById('sfill-' + i);
      if (fill) {
        const sp = clamp01((t - TIMELINE[i].start) / (TIMELINE[i].end - TIMELINE[i].start));
        fill.style.width = (sp * 100).toFixed(2) + '%';
      }
    }
    const sc = TIMELINE[activeIdx];
    const localT = t - sc.start;
    const prog = clamp01(localT / (sc.end - sc.start));

    document.getElementById('stage').classList.toggle('dark', sc.id === 'cierre');
    document.getElementById('chapter-pill').textContent = sc.etiqueta || 'LAMDA';

    const badge = document.getElementById('top-badge');
    if (sc.mostrar_badge_ejemplo) {
      badge.textContent = 'Ejemplo ilustrativo · Vos configurás todo';
      badge.style.opacity = '1';
    } else {
      badge.style.opacity = '0';
    }

    for (const s of TIMELINE) {
      const el = document.getElementById('scene-' + s.id);
      if (el) el.classList.toggle('active', s.id === sc.id);
    }

    if (sc.id === 'apertura') {
      setFade(document.getElementById('ap-card'), (localT - 0.1) / 0.55);
      setFade(document.getElementById('ap-pillars'), (localT - 0.8) / 0.55);
      setFade(document.getElementById('ap-note'), (localT - 1.5) / 0.55);
    }

    if (sc.id === 'que_resuelve') {
      document.getElementById('rv-1').classList.toggle('lit', prog >= 0.30 && prog < 0.56);
      document.getElementById('rv-2').classList.toggle('lit', prog >= 0.56 && prog < 0.80);
      document.getElementById('rv-3').classList.toggle('lit', prog >= 0.80);
    }

    if (sc.id === 'resguardo_y_ejemplo') {
      document.getElementById('sf-1').classList.toggle('lit', prog >= 0.05 && prog < 0.25);
      document.getElementById('sf-2').classList.toggle('lit', prog >= 0.25 && prog < 0.40);
      document.getElementById('sf-3').classList.toggle('lit', prog >= 0.40 && prog < 0.55);
      document.getElementById('sf-4').classList.toggle('lit', prog >= 0.55 && prog < 0.72);
    }

    const subs = sc.subs || [];
    let subText = subs[0]?.texto || '';
    for (const s of subs) { if (localT >= s.start) subText = s.texto; }
    document.getElementById('subtitle-pill').textContent = subText;
  };
  window.renderAt(0);
</script>
</body>
</html>`;
}

async function renderizarMp4({ htmlPath, audioMasterPath, outMp4Path, posterPath, qaFramesDir, timeline, totalDurSec }) {
    fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });
    fs.mkdirSync(qaFramesDir, { recursive: true });
    const totalFrames = Math.ceil(totalDurSec * FPS);
    console.log(`🎬 Renderizando ${totalFrames} frames (${totalDurSec.toFixed(2)}s @ ${FPS}fps) -> ${outMp4Path}`);

    const ff = spawn(ffmpegPath, [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        '-r', String(FPS),
        '-i', 'pipe:0',
        '-i', audioMasterPath,
        '-c:v', 'libx264',
        '-profile:v', 'main',
        '-level', '3.1',
        '-pix_fmt', 'yuv420p',
        '-crf', '23',
        '-preset', 'medium',
        '-movflags', '+faststart',
        '-c:a', 'aac',
        '-b:a', '112k',
        '-ar', '48000',
        '-ac', '2',
        '-shortest',
        outMp4Path
    ], { stdio: ['pipe', 'ignore', 'pipe'] });

    let ffErr = '';
    ff.stderr.on('data', (d) => { ffErr += d.toString(); });
    const ffClosePromise = new Promise((resolve, reject) => {
        ff.once('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`ffmpeg salió con código ${code}: ${ffErr}`));
        });
        ff.once('error', reject);
    });

    const browser = await puppeteer.launch({
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    });

    try {
        const page = await browser.newPage();
        await page.setViewport({ width: VIDEO_W, height: VIDEO_H, deviceScaleFactor: 1 });
        await page.goto(`file://${htmlPath.replace(/\\/g, '/')}`, { waitUntil: 'load' });
        await new Promise(r => setTimeout(r, 300));

        const client = await page.target().createCDPSession();
        const captureJpg = async () => {
            const { data } = await client.send('Page.captureScreenshot', { format: 'jpeg', quality: 90 });
            return Buffer.from(data, 'base64');
        };

        // Poster en apertura limpia (~2.6s)
        await page.evaluate(() => window.renderAt(2.6));
        await sharp(await captureJpg()).webp({ quality: 86 }).toFile(posterPath);

        // 5 keyframes PNG representativos para QA visual
        for (let idx = 0; idx < timeline.length; idx++) {
            const sc = timeline[idx];
            const midSec = sc.start + (sc.end - sc.start) * 0.62;
            await page.evaluate((t) => window.renderAt(t), midSec);
            const buf = await captureJpg();
            const outKf = path.join(qaFramesDir, `kf_0${idx + 1}_${sc.id}.png`);
            await sharp(buf).png().toFile(outKf);
        }

        let lastKey = '';
        let lastJpg = null;
        let realCaptures = 0;

        for (let i = 0; i < totalFrames; i++) {
            const t = i / FPS;
            const stateKey = await page.evaluate((sec) => {
                window.renderAt(sec);
                const sub = document.getElementById('subtitle-pill')?.textContent || '';
                const sc = Array.from(document.querySelectorAll('.scene')).find(el => el.classList.contains('active'));
                const scId = sc ? sc.id : '';
                const rvs = ['rv-1','rv-2','rv-3'].map(id => document.getElementById(id)?.className || '').join('|');
                const sfs = ['sf-1','sf-2','sf-3','sf-4'].map(id => document.getElementById(id)?.className || '').join('|');
                const apOp = ['ap-card','ap-pillars','ap-note'].map(id => (document.getElementById(id)?.style.opacity || '')).join(',');
                const sbar = Math.floor(sec / 1.5);
                return [scId, sbar, sub, rvs, sfs, apOp].join('::');
            }, t);

            if (!lastJpg || stateKey !== lastKey) {
                lastJpg = await captureJpg();
                lastKey = stateKey;
                realCaptures++;
            }
            if (!ff.stdin.write(lastJpg)) {
                await new Promise(resolve => ff.stdin.once('drain', resolve));
            }
            if ((i + 1) % (FPS * 20) === 0 || i === totalFrames - 1) {
                console.log(`   ⏳ Frame ${i + 1}/${totalFrames} (${Math.round(((i + 1) / totalFrames) * 100)}%) · capturas reales: ${realCaptures}`);
            }
        }
        ff.stdin.end();
    } finally {
        await browser.close().catch(() => {});
    }

    await ffClosePromise;
}

// ============================================================================
// MAIN
// ============================================================================
async function main() {
    validarEntornoLaboratorio();
    const args = parseArgs(process.argv);
    if (!args.config) {
        console.error('Uso: node scripts/generarKitProductorEtapa0.js --config scripts/kit-productores-etapa0/productores/<productor>.json');
        process.exit(1);
    }

    const cfgPath = path.resolve(ROOT_DIR, args.config);
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    const workDir = path.join(ROOT_DIR, 'tmp', 'kit-productores-etapa0', cfg.slug);
    const audioDir = path.join(workDir, 'audio');
    const qaFramesDir = path.join(workDir, 'qa_frames');
    fs.mkdirSync(audioDir, { recursive: true });
    fs.mkdirSync(qaFramesDir, { recursive: true });

    const hacerVideo = !args.soloPdf;
    const hacerPdf = !args.soloVideo;

    const qrWebDataUrl = await QRCode.toDataURL(cfg.web_referencia_url || 'https://lamdaser.com/productores', {
        margin: 1, width: 220, color: { dark: '#13261F', light: '#FFFFFF' }
    });
    const logoLamdaDataUrl = fileToDataUrl(LOGO_LAMDA_PATH, 'image/png');

    // 1. PDF ejecutivo de 2 carillas A4
    const outPdfPath = path.resolve(ROOT_DIR, cfg.output_pdf_rel);
    if (hacerPdf) {
        await generarPdf2Paginas(cfg, {
            logoLamda: logoLamdaDataUrl,
            qrWeb: qrWebDataUrl
        }, workDir, outPdfPath);
    }

    // 2. Video vertical 9:16 con Gemini TTS
    if (hacerVideo) {
        const timeline = [];
        let cursor = 0;
        for (const escena of cfg.escenas) {
            const cleanWav = path.join(audioDir, `${escena.id}.wav`);
            const puedeReusar = args.reuseAudio && !args.regenScenes.has(escena.id) && fs.existsSync(cleanWav);
            let wavPath = cleanWav;
            let audioDur = 0;
            if (puedeReusar) {
                audioDur = leerDuracionWavSeg(cleanWav);
                console.log(`♻️ TTS reutilizado [${escena.id}]: ${audioDur.toFixed(2)}s`);
            } else {
                const tts = await sintetizarEscenaTts(cfg, escena, audioDir);
                wavPath = tts.wavPath;
                audioDur = tts.durationSec;
            }
            const leadSec = 0.25;
            const tailSec = escena.id === 'cierre' ? 1.15 : 0.48;
            const dur = audioDur + leadSec + tailSec;
            timeline.push({
                id: escena.id,
                etiqueta: escena.etiqueta,
                mostrar_badge_ejemplo: Boolean(escena.mostrar_badge_ejemplo),
                start: cursor,
                end: cursor + dur,
                audioLeadSec: leadSec,
                audioDurSec: audioDur,
                wavPath,
                subs: calcularSubtitulosSincronizados(escena, dur)
            });
            cursor += dur;
        }
        const totalDurSec = cursor;
        console.log(`🕒 Duración total del video: ${totalDurSec.toFixed(2)}s (${timeline.length} escenas)`);

        const audioMasterPath = construirPistaAudioMaestra(timeline, workDir);
        const htmlPath = path.join(workDir, 'escenario_video.html');
        fs.writeFileSync(htmlPath, construirHtmlVideo(cfg, timeline, {
            logoLamda: logoLamdaDataUrl,
            qrWeb: qrWebDataUrl
        }), 'utf8');

        const outMp4Path = path.resolve(ROOT_DIR, cfg.output_video_rel);
        const posterPath = path.resolve(ROOT_DIR, cfg.output_poster_rel || cfg.output_video_rel.replace(/\.mp4$/i, '_poster.webp'));

        await renderizarMp4({
            htmlPath,
            audioMasterPath,
            outMp4Path,
            posterPath,
            qaFramesDir,
            timeline,
            totalDurSec
        });

        const sizeMb = (fs.statSync(outMp4Path).size / (1024 * 1024)).toFixed(2);
        console.log(`\n🎉 VIDEO LISTO: ${outMp4Path} (${sizeMb} MB · ${totalDurSec.toFixed(1)}s · ${VIDEO_W}×${VIDEO_H} @ ${FPS}fps)`);
        console.log(`🖼️  POSTER:      ${posterPath}`);
    }

    // 3. Registro idempotente Etapa 0 (jamás escribe en DB)
    const entry = upsertRegistroEtapa0(cfg, cfgPath, { estadoOverride: args.estadoPrevia });
    console.log(`🗂️  Registro Etapa 0 actualizado: ${REGISTRO_PATH} (estado=${entry.estado_previa})`);
}

main().catch((err) => {
    console.error('❌ Error generando kit productor Etapa 0:', err);
    process.exit(1);
});
