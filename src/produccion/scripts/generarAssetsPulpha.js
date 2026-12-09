'use strict';

/**
 * Generador Reproducible de Identidad Visual + Etiqueta Térmica 1-Bit + Video Base MP4
 * Nodo: Pulpha (`NODO-005`, slug `pulpha`)
 * -------------------------------------------------------------------------------------
 * - Conserva intactos los 3 SVGs oficiales en `src/produccion/img/nodos/pulpha/`:
 *     * `isotipo.svg`
 *     * `logo-principal.svg`
 *     * `logo-horizontal.svg`
 * - Genera todos los derivados raster/vectoriales (`favicon.svg`, `favicon-32.png`,
 *   `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `logo-cuadrado.svg/.png`,
 *   `isotipo.png`, `logo-principal.png`, `logo-horizontal.png`, `og-share.png`).
 * - Normaliza `logo-termico-bn.png` a **1-bit puro 614×128** (#000000 y #FFFFFF únicamente,
 *   cero píxeles grises y cero transparencias) desde `logo-horizontal.svg` para máxima
 *   nitidez térmica en Zebra ZD220 (203 dpi).
 * - Genera el video promocional base `pulpha-bienvenida-master.mp4` (480×854, 14s, AAC)
 *   en `src/produccion/assets/videos/` y `data/nodos-fotos/videos-bienvenida/pulpha/`.
 *   Si ya existe, lo preserva intacto salvo que se pase `--force-video`.
 * - 100% Marca Blanca (cero menciones a "LAMDA" en piezas públicas ni og-share/video).
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const sharp = require('sharp');

const ROOT_DIR = path.resolve(__dirname, '..', '..', '..');
const OUT_IMG_DIR = path.join(ROOT_DIR, 'src', 'produccion', 'img', 'nodos', 'pulpha');
const OUT_VIDEO_DIR = path.join(ROOT_DIR, 'src', 'produccion', 'assets', 'videos');
const OUT_VIDEO_PATH = path.join(OUT_VIDEO_DIR, 'pulpha-bienvenida-master.mp4');
const INGEST_VIDEO_DIR = path.join(ROOT_DIR, 'data', 'nodos-fotos', 'videos-bienvenida', 'pulpha');
const INGEST_VIDEO_PATH = path.join(INGEST_VIDEO_DIR, 'pulpha-bienvenida-master.mp4');

// Paleta oficial extraída directamente de los 3 SVGs de Pulpha
const PALETA = {
    primario: '#6E4D8B',
    primarioOscuro: '#4E3466',
    coral: '#ED2F59',
    naranja: '#F58634',
    malva: '#A8929E',
    pistacho: '#2F855A',
    pistachoTexto: '#22543D',
    pistachoSuave: '#EDF7F1',
    fondo: '#FAF7FB',
    superficie: '#F3ECF6',
    tarjeta: '#FFFFFF',
    texto: '#23192D',
    textoSecundario: '#5E4E6E',
    borde: '#E4D9EA',
    blanco: '#FFFFFF',
    negro: '#000000'
};

function leerSvgOficial(nombreArchivo) {
    const p = path.join(OUT_IMG_DIR, nombreArchivo);
    if (!fs.existsSync(p)) {
        throw new Error(`Falta SVG oficial de Pulpha en ${p}`);
    }
    return fs.readFileSync(p, 'utf8');
}

function extraerCapaInternaSvg(svgContent) {
    const vbMatch = svgContent.match(/viewBox="([^"]+)"/i);
    const viewBox = vbMatch ? vbMatch[1].trim() : '0 0 100 100';
    const gMatch = svgContent.match(/<g[^>]*id="Capa_x0020_1"[^>]*>([\s\S]*?)<\/g>/i)
        || svgContent.match(/<g[^>]*>([\s\S]*?)<\/g>/i);
    const inner = (gMatch ? gMatch[1] : svgContent)
        .replace(/<metadata[^>]*\/>/gi, '')
        .replace(/<metadata[^>]*>[\s\S]*?<\/metadata>/gi, '')
        .trim();
    return { viewBox, inner };
}

function buildFaviconSvg(isotipoData) {
    const [, , vbW, vbH] = isotipoData.viewBox.split(/\s+/).map(Number);
    const box = 100;
    const pad = 16;
    const scale = Math.min((box - pad * 2) / vbW, (box - pad * 2) / vbH);
    const tx = ((box - vbW * scale) / 2).toFixed(3);
    const ty = ((box - vbH * scale) / 2).toFixed(3);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 100 100" fill-rule="evenodd" clip-rule="evenodd" shape-rendering="geometricPrecision">
  <rect x="0" y="0" width="100" height="100" rx="22" fill="${PALETA.fondo}"/>
  <g transform="translate(${tx}, ${ty}) scale(${scale.toFixed(4)})">
    ${isotipoData.inner}
  </g>
</svg>`;
}

function buildLogoCuadradoSvg(principalData) {
    const [, , vbW, vbH] = principalData.viewBox.split(/\s+/).map(Number);
    const box = 512;
    const padX = 56;
    const scale = (box - padX * 2) / vbW;
    const drawW = vbW * scale;
    const drawH = vbH * scale;
    const tx = ((box - drawW) / 2).toFixed(2);
    const ty = ((box - drawH) / 2).toFixed(2);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 512 512" fill-rule="evenodd" clip-rule="evenodd" shape-rendering="geometricPrecision">
  <rect x="0" y="0" width="512" height="512" fill="${PALETA.fondo}"/>
  <g transform="translate(${tx}, ${ty}) scale(${scale.toFixed(4)})">
    ${principalData.inner}
  </g>
</svg>`;
}

function buildOgShareSvg(horizontalData, isotipoData) {
    const [, , hW, hH] = horizontalData.viewBox.split(/\s+/).map(Number);
    const hScale = 520 / hW;
    const hY = 128;
    const hX = 122;

    const [, , iW, iH] = isotipoData.viewBox.split(/\s+/).map(Number);
    const wmScale = 12 / iW;

    return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" fill-rule="evenodd" clip-rule="evenodd" shape-rendering="geometricPrecision">
  <rect x="0" y="0" width="1200" height="630" fill="${PALETA.primario}"/>
  <rect x="0" y="0" width="1200" height="14" fill="${PALETA.coral}"/>
  <rect x="0" y="616" width="1200" height="14" fill="${PALETA.naranja}"/>
  <rect x="52" y="52" width="1096" height="526" rx="36" fill="${PALETA.fondo}"/>
  <rect x="52" y="52" width="1096" height="14" fill="${PALETA.naranja}" clip-path="inset(0 round 36px 36px 0 0)"/>
  <g transform="translate(${hX}, ${hY}) scale(${hScale.toFixed(4)})">
    ${horizontalData.inner}
  </g>
  <rect x="122" y="${Math.round(hY + hH * hScale + 28)}" width="140" height="7" rx="3.5" fill="${PALETA.coral}"/>
  <text x="122" y="332" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="33" fill="${PALETA.texto}">Alimentos Saludables · Envíos en Gran La Plata</text>
  <rect x="122" y="368" width="956" height="148" rx="22" fill="${PALETA.superficie}" stroke="${PALETA.borde}" stroke-width="2"/>
  <rect x="122" y="388" width="10" height="108" rx="5" fill="${PALETA.primario}"/>
  <text x="160" y="426" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="27" fill="${PALETA.primario}">Entrega programada todos los Jueves · Sin cargo</text>
  <text x="160" y="472" font-family="Arial, Helvetica, sans-serif" font-weight="600" font-size="23" fill="${PALETA.textoSecundario}">Frutos secos, granolas y mixes · Cierre Miércoles 10:00 hs · Transferencia</text>
  <g opacity="0.10" transform="translate(880, 96) scale(${(wmScale * 18).toFixed(4)})">
    ${isotipoData.inner}
  </g>
</svg>`;
}

async function generarLogoTermico1Bit(horizontalSvgRaw, outPath) {
    // Reemplazar todos los fills de color de logo-horizontal.svg a negro puro #000000 sobre blanco #FFFFFF
    const svgMono = horizontalSvgRaw
        .replace(/fill="#[0-9a-fA-F]{3,8}"/g, 'fill="#000000"');

    // Etapa 1: rasterizar a alta densidad sobre fondo blanco, recortar margen y escalar a caja interior 586x112
    const trimmedRaster = await sharp(Buffer.from(svgMono), { density: 300 })
        .flatten({ background: '#FFFFFF' })
        .trim({ background: '#FFFFFF', threshold: 10 })
        .png()
        .toBuffer();

    const resizedLogo = await sharp(trimmedRaster)
        .resize(586, 112, { fit: 'inside', kernel: 'lanczos3' })
        .flatten({ background: '#FFFFFF' })
        .png()
        .toBuffer();

    // Etapa 2: componer centrado en lienzo exacto 614x128 blanco y binarizar 1-bit puro
    const composited = await sharp({
        create: {
            width: 614,
            height: 128,
            channels: 3,
            background: { r: 255, g: 255, b: 255 }
        }
    })
        .composite([{ input: resizedLogo, gravity: 'center' }])
        .png()
        .toBuffer();

    const { data: gray1Ch, info } = await sharp(composited)
        .flatten({ background: '#FFFFFF' })
        .removeAlpha()
        .greyscale()
        .threshold(165)
        .raw()
        .toBuffer({ resolveWithObject: true });

    const rgbaData = Buffer.alloc(614 * 128 * 4);
    let pureBlack = 0;
    let pureWhite = 0;
    let gray = 0;
    const transparent = 0;

    for (let p = 0; p < 614 * 128; p++) {
        const lum = gray1Ch[p * info.channels];
        const v = lum < 128 ? 0 : 255;
        if (lum !== 0 && lum !== 255) gray++;
        else if (v === 0) pureBlack++;
        else pureWhite++;
        const o = p * 4;
        rgbaData[o] = v;
        rgbaData[o + 1] = v;
        rgbaData[o + 2] = v;
        rgbaData[o + 3] = 255;
    }

    if (info.width !== 614 || info.height !== 128 || gray !== 0 || transparent !== 0 || pureBlack === 0 || pureWhite === 0) {
        throw new Error(`Validación 1-bit de logo-termico-bn.png falló: ${JSON.stringify({ width: info.width, height: info.height, pureBlack, pureWhite, gray, transparent })}`);
    }

    await sharp(rgbaData, { raw: { width: 614, height: 128, channels: 4 } })
        .png({ compressionLevel: 9, palette: false })
        .toFile(outPath);

    return { width: info.width, height: info.height, pureBlack, pureWhite, gray, transparent };
}

async function svgToPngFile(svgStr, outPath, { width, height, background = null, flattenBg = null } = {}) {
    let pipe = sharp(Buffer.from(svgStr), { density: 260 });
    if (width && height) {
        pipe = pipe.resize(width, height, {
            fit: 'contain',
            background: background || { r: 0, g: 0, b: 0, alpha: 0 }
        });
    }
    if (flattenBg) {
        pipe = pipe.flatten({ background: flattenBg });
    }
    await pipe.png().toFile(outPath);
}

function easeOutCubic(t) {
    const x = Math.max(0, Math.min(1, t));
    return 1 - Math.pow(1 - x, 3);
}

function clamp01(v) {
    return Math.max(0, Math.min(1, v));
}

function buildVideoFrameSvg(frameIdx, totalFrames, principalData, horizontalData, isotipoData, W = 480, H = 854) {
    const t = frameIdx / 30;
    const progW = (((W - 72) * clamp01(frameIdx / Math.max(1, totalFrames - 1)))).toFixed(1);

    const [, , pW] = principalData.viewBox.split(/\s+/).map(Number);
    const [, , hW] = horizontalData.viewBox.split(/\s+/).map(Number);
    const [, , iW] = isotipoData.viewBox.split(/\s+/).map(Number);

    const pScale = 270 / pW;
    const pX = ((W - 270) / 2).toFixed(1);
    const hSmallScale = 178 / hW;
    const isoScale = 110 / iW;

    const horizontalBlancoInner = horizontalData.inner
        .replace(/fill="#6E4D8B"/gi, 'fill="#FFFFFF"');

    let body = '';
    if (t < 3.6) {
        const p = easeOutCubic(clamp01(t / 0.85));
        const pSub = easeOutCubic(clamp01((t - 0.75) / 0.75));
        const logoY = (195 + (1 - p) * 28).toFixed(1);

        body = `
          <rect x="0" y="0" width="${W}" height="${H}" fill="${PALETA.fondo}"/>
          <rect x="0" y="0" width="${W}" height="18" fill="${PALETA.primario}"/>
          <rect x="0" y="${H - 18}" width="${W}" height="18" fill="${PALETA.primario}"/>
          <rect x="0" y="18" width="${W}" height="6" fill="${PALETA.coral}"/>
          <g opacity="${p.toFixed(3)}" transform="translate(${pX}, ${logoY}) scale(${pScale.toFixed(4)})">
            ${principalData.inner}
          </g>
          <g opacity="${pSub.toFixed(3)}">
            <rect x="175" y="424" width="130" height="5" rx="2.5" fill="${PALETA.naranja}"/>
            <text x="${W / 2}" y="476" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="24" fill="${PALETA.texto}">Alimentos Saludables</text>
            <text x="${W / 2}" y="510" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="600" font-size="20" fill="${PALETA.textoSecundario}">La Plata · Berisso · Ensenada</text>
            <rect x="48" y="556" width="${W - 96}" height="60" rx="18" fill="${PALETA.superficie}" stroke="${PALETA.borde}" stroke-width="2"/>
            <text x="${W / 2}" y="594" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="19" fill="${PALETA.primario}">Frutos secos · Granolas · Mixes</text>
          </g>
        `;
    } else if (t < 7.6) {
        const lt = t - 3.6;
        const pH = easeOutCubic(clamp01(lt / 0.55));
        const p1 = easeOutCubic(clamp01((lt - 0.30) / 0.60));
        const p2 = easeOutCubic(clamp01((lt - 0.85) / 0.60));
        const p3 = easeOutCubic(clamp01((lt - 1.40) / 0.60));
        const cards = [
            { a: p1, y: 256, badge: 'SURTIDO FRESCO', accent: PALETA.primario, title: 'Frutos secos y mixes reales', sub: 'Fraccionados y listos para disfrutar' },
            { a: p2, y: 394, badge: 'ENVÍO SIN CARGO', accent: PALETA.coral, title: 'Te llega los Jueves a tu puerta', sub: 'Cierre de pedidos los Miércoles 10:00 hs' },
            { a: p3, y: 532, badge: '100% SIMPLE', accent: PALETA.naranja, title: 'Pagás fácil por Transferencia', sub: 'Confirmás desde el celu sin efectivo' }
        ];
        const cardsSvg = cards.map(c => {
            const cy = (c.y + (1 - c.a) * 26).toFixed(1);
            return `
              <g opacity="${c.a.toFixed(3)}" transform="translate(0, ${cy})">
                <rect x="34" y="0" width="${W - 68}" height="114" rx="20" fill="#FFFFFF" stroke="${PALETA.borde}" stroke-width="2"/>
                <rect x="34" y="22" width="8" height="70" rx="4" fill="${c.accent}"/>
                <text x="58" y="34" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="14" fill="${c.accent}">${c.badge}</text>
                <text x="58" y="66" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="21" fill="${PALETA.texto}">${c.title}</text>
                <text x="58" y="94" font-family="Arial, Helvetica, sans-serif" font-weight="400" font-size="16.5" fill="${PALETA.textoSecundario}">${c.sub}</text>
              </g>
            `;
        }).join('');

        body = `
          <rect x="0" y="0" width="${W}" height="${H}" fill="${PALETA.fondo}"/>
          <rect x="0" y="0" width="${W}" height="18" fill="${PALETA.primario}"/>
          <rect x="0" y="${H - 18}" width="${W}" height="18" fill="${PALETA.primario}"/>
          <rect x="0" y="18" width="${W}" height="6" fill="${PALETA.coral}"/>
          <g transform="translate(34, 48) scale(${hSmallScale.toFixed(4)})">${horizontalData.inner}</g>
          <g opacity="${pH.toFixed(3)}">
            <text x="${W / 2}" y="158" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="17" fill="${PALETA.coral}">COMPRA ONLINE SIN VUELTAS</text>
            <text x="${W / 2}" y="204" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="32" fill="${PALETA.primario}">1. Elegí tus favoritos</text>
          </g>
          ${cardsSvg}
        `;
    } else if (t < 11.2) {
        const lt = t - 7.6;
        const pH = easeOutCubic(clamp01(lt / 0.55));
        const pC = easeOutCubic(clamp01((lt - 0.30) / 0.65));
        const pQ = easeOutCubic(clamp01((lt - 0.85) / 0.65));

        body = `
          <rect x="0" y="0" width="${W}" height="${H}" fill="${PALETA.fondo}"/>
          <rect x="0" y="0" width="${W}" height="18" fill="${PALETA.primario}"/>
          <rect x="0" y="${H - 18}" width="${W}" height="18" fill="${PALETA.primario}"/>
          <rect x="0" y="18" width="${W}" height="6" fill="${PALETA.naranja}"/>
          <g transform="translate(34, 48) scale(${hSmallScale.toFixed(4)})">${horizontalData.inner}</g>
          <g opacity="${pH.toFixed(3)}">
            <text x="${W / 2}" y="158" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="17" fill="${PALETA.naranja}">REPARTO SEMANAL PROGRAMADO</text>
            <text x="${W / 2}" y="204" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="31" fill="${PALETA.primario}">2. Recibís en tu casa</text>
          </g>
          <g opacity="${pC.toFixed(3)}">
            <rect x="34" y="252" width="${W - 68}" height="224" rx="24" fill="${PALETA.primario}"/>
            <text x="${W / 2}" y="298" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="16" fill="#FDE047">ENVÍO LOCAL SIN CARGO</text>
            <text x="${W / 2}" y="344" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="28" fill="#FFFFFF">Todos los Jueves</text>
            <text x="${W / 2}" y="378" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="20" fill="#EAE0F2">de 09:00 a 16:00 hs</text>
            <rect x="96" y="402" width="${W - 192}" height="3" fill="${PALETA.coral}"/>
            <text x="${W / 2}" y="440" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="19" fill="#FFFFFF">Ensenada · Berisso · Av. 72 y Casco</text>
          </g>
          <g opacity="${pQ.toFixed(3)}">
            <rect x="34" y="510" width="${W - 68}" height="176" rx="22" fill="#FFFFFF" stroke="${PALETA.borde}" stroke-width="2"/>
            <g transform="translate(58, 548) scale(${(84 / iW).toFixed(4)})">${isotipoData.inner}</g>
            <text x="166" y="582" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="22" fill="${PALETA.primario}">Seguimiento en vivo</text>
            <text x="166" y="616" font-family="Arial, Helvetica, sans-serif" font-weight="400" font-size="18" fill="${PALETA.textoSecundario}">Te avisamos cuando salimos</text>
            <text x="166" y="642" font-family="Arial, Helvetica, sans-serif" font-weight="400" font-size="18" fill="${PALETA.textoSecundario}">para entregarte tu compra fresca</text>
          </g>
        `;
    } else {
        const lt = t - 11.2;
        const p = easeOutCubic(clamp01(lt / 0.65));
        const wScale = 270 / hW;
        const wX = ((W - 270) / 2).toFixed(1);

        body = `
          <rect x="0" y="0" width="${W}" height="${H}" fill="${PALETA.primario}"/>
          <rect x="0" y="0" width="${W}" height="14" fill="${PALETA.coral}"/>
          <rect x="0" y="${H - 14}" width="${W}" height="14" fill="${PALETA.naranja}"/>
          <g opacity="${p.toFixed(3)}">
            <rect x="${((W - 144) / 2).toFixed(1)}" y="156" width="144" height="144" rx="34" fill="${PALETA.fondo}"/>
            <g transform="translate(${((W - 110) / 2).toFixed(1)}, 181) scale(${isoScale.toFixed(4)})">${isotipoData.inner}</g>
            <text x="${W / 2}" y="358" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="20" fill="#FDBA74">PEDÍ ONLINE HOY</text>
            <g transform="translate(${wX}, 386) scale(${wScale.toFixed(4)})">${horizontalBlancoInner}</g>
            <text x="${W / 2}" y="512" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="20" fill="#F3ECF6">Cierre Miércoles 10:00 hs · Entrega Jueves</text>
            <rect x="44" y="558" width="${W - 88}" height="74" rx="20" fill="${PALETA.coral}"/>
            <text x="${W / 2}" y="603" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="23" fill="#FFFFFF">Envío sin cargo en tu zona</text>
          </g>
        `;
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill-rule="evenodd" clip-rule="evenodd" shape-rendering="geometricPrecision">
  ${body}
  <rect x="36" y="${H - 46}" width="${W - 72}" height="6" rx="3" fill="rgba(245, 134, 52, 0.25)"/>
  <rect x="36" y="${H - 46}" width="${progW}" height="6" rx="3" fill="${PALETA.naranja}"/>
</svg>`;
}

async function generarVideoPromocionalMp4(outMp4Path, principalData, horizontalData, isotipoData) {
    const ffmpeg = require('ffmpeg-static');
    if (!ffmpeg || !fs.existsSync(ffmpeg)) {
        throw new Error('Binario ffmpeg-static no disponible para generar video MP4.');
    }
    fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });
    const tmpMp4Path = outMp4Path + '.tmp.mp4';
    if (fs.existsSync(tmpMp4Path)) fs.unlinkSync(tmpMp4Path);

    const W = 480;
    const H = 854;
    const FPS = 30;
    const DURATION_SEC = 14;
    const TOTAL_FRAMES = FPS * DURATION_SEC;

    const audioExpr = '0.035*(sin(2*PI*261.63*t)+0.8*sin(2*PI*329.63*t)+0.65*sin(2*PI*392.00*t))*sin(PI*min(t,0.8)/1.6)';
    const ffArgs = [
        '-y',
        '-f', 'rawvideo',
        '-pix_fmt', 'rgba',
        '-s', `${W}x${H}`,
        '-r', String(FPS),
        '-i', 'pipe:0',
        '-f', 'lavfi',
        '-i', `aevalsrc='${audioExpr}|${audioExpr}':s=48000:d=${DURATION_SEC}`,
        '-filter_complex', `[1:a]afade=t=in:st=0:d=0.6,afade=t=out:st=${DURATION_SEC - 1.0}:d=1.0[aud]`,
        '-map', '0:v',
        '-map', '[aud]',
        '-c:v', 'libx264',
        '-preset', 'medium',
        '-profile:v', 'high',
        '-pix_fmt', 'yuv420p',
        '-crf', '22',
        '-maxrate', '1800k',
        '-bufsize', '3600k',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-ac', '2',
        '-ar', '48000',
        '-shortest',
        '-movflags', '+faststart',
        tmpMp4Path
    ];

    await new Promise((resolve, reject) => {
        const proc = spawn(ffmpeg, ffArgs, { windowsHide: true });
        let stderr = '';
        proc.stderr.on('data', d => { stderr += d.toString(); });
        proc.on('error', reject);
        proc.on('close', code => {
            if (code !== 0) {
                return reject(new Error(`ffmpeg salió con código ${code}: ${stderr.slice(-500)}`));
            }
            resolve();
        });

        (async () => {
            for (let f = 0; f < TOTAL_FRAMES; f++) {
                const svg = buildVideoFrameSvg(f, TOTAL_FRAMES, principalData, horizontalData, isotipoData, W, H);
                const rawBuf = await sharp(Buffer.from(svg)).resize(W, H).ensureAlpha().raw().toBuffer();
                if (!proc.stdin.write(rawBuf)) {
                    await new Promise(res => proc.stdin.once('drain', res));
                }
            }
            proc.stdin.end();
        })().catch(err => {
            try { proc.kill('SIGKILL'); } catch (_) {}
            reject(err);
        });
    });

    if (fs.existsSync(outMp4Path)) fs.unlinkSync(outMp4Path);
    fs.renameSync(tmpMp4Path, outMp4Path);
}

async function main() {
    fs.mkdirSync(OUT_IMG_DIR, { recursive: true });
    fs.mkdirSync(OUT_VIDEO_DIR, { recursive: true });
    fs.mkdirSync(INGEST_VIDEO_DIR, { recursive: true });

    // Leer SVGs oficiales intactos
    const isotipoSvgRaw = leerSvgOficial('isotipo.svg');
    const principalSvgRaw = leerSvgOficial('logo-principal.svg');
    const horizontalSvgRaw = leerSvgOficial('logo-horizontal.svg');

    const isotipoData = extraerCapaInternaSvg(isotipoSvgRaw);
    const principalData = extraerCapaInternaSvg(principalSvgRaw);
    const horizontalData = extraerCapaInternaSvg(horizontalSvgRaw);

    // Generar SVGs derivados (sin tocar los 3 SVGs originales)
    const faviconSvg = buildFaviconSvg(isotipoData);
    const cuadradoSvg = buildLogoCuadradoSvg(principalData);
    const ogShareSvg = buildOgShareSvg(horizontalData, isotipoData);

    fs.writeFileSync(path.join(OUT_IMG_DIR, 'favicon.svg'), faviconSvg);
    fs.writeFileSync(path.join(OUT_IMG_DIR, 'logo-cuadrado.svg'), cuadradoSvg);

    // Rasterizar suite PNG oficial
    await svgToPngFile(isotipoSvgRaw, path.join(OUT_IMG_DIR, 'isotipo.png'), { width: 512, height: 512 });
    await svgToPngFile(faviconSvg, path.join(OUT_IMG_DIR, 'favicon-32.png'), { width: 32, height: 32, flattenBg: PALETA.fondo });
    await svgToPngFile(faviconSvg, path.join(OUT_IMG_DIR, 'apple-touch-icon.png'), { width: 180, height: 180, flattenBg: PALETA.fondo });
    await svgToPngFile(faviconSvg, path.join(OUT_IMG_DIR, 'icon-192.png'), { width: 192, height: 192, flattenBg: PALETA.fondo });
    await svgToPngFile(faviconSvg, path.join(OUT_IMG_DIR, 'icon-512.png'), { width: 512, height: 512, flattenBg: PALETA.fondo });

    await svgToPngFile(horizontalSvgRaw, path.join(OUT_IMG_DIR, 'logo-horizontal.png'), { width: 1200, height: 275 });
    await svgToPngFile(principalSvgRaw, path.join(OUT_IMG_DIR, 'logo-principal.png'), { width: 1200, height: 777 });
    await svgToPngFile(cuadradoSvg, path.join(OUT_IMG_DIR, 'logo-cuadrado.png'), { width: 1024, height: 1024, flattenBg: PALETA.fondo });
    await svgToPngFile(ogShareSvg, path.join(OUT_IMG_DIR, 'og-share.png'), { width: 1200, height: 630, flattenBg: PALETA.primario });

    // Normalizar logo térmico 1-bit puro 614x128 sin grises ni transparencias
    const thermalStats = await generarLogoTermico1Bit(
        horizontalSvgRaw,
        path.join(OUT_IMG_DIR, 'logo-termico-bn.png')
    );

    // Video promocional MP4 base (480x854, 14s, AAC) + copia en carpeta de ingesta
    const forceVideo = process.argv.includes('--force-video');
    if (fs.existsSync(OUT_VIDEO_PATH) && !forceVideo) {
        console.log(`ℹ️ [ASSETS-PULPHA] Video master ya existe y se preserva intacto: ${OUT_VIDEO_PATH} (pasá --force-video para regenerarlo).`);
    } else {
        await generarVideoPromocionalMp4(OUT_VIDEO_PATH, principalData, horizontalData, isotipoData);
    }

    if (!fs.existsSync(INGEST_VIDEO_PATH) || forceVideo) {
        fs.copyFileSync(OUT_VIDEO_PATH, INGEST_VIDEO_PATH);
    }

    const imgs = fs.readdirSync(OUT_IMG_DIR).sort().map(f => ({
        file: f,
        bytes: fs.statSync(path.join(OUT_IMG_DIR, f)).size
    }));
    const vidBytes = fs.statSync(OUT_VIDEO_PATH).size;
    console.log(JSON.stringify({
        ok: true,
        imgDir: OUT_IMG_DIR,
        thermalStats,
        imgs,
        videoPath: OUT_VIDEO_PATH,
        ingestVideoPath: INGEST_VIDEO_PATH,
        videoBytes: vidBytes
    }, null, 2));
}

if (require.main === module) {
    main().catch(err => {
        console.error('❌ [ASSETS-PULPHA] Error:', err);
        process.exit(1);
    });
}

module.exports = { PALETA };
