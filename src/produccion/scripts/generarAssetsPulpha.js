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
 * - Genera el video promocional HD `720×1280` (15s, mudo `-an`) delegando en `./generarVideoPulpha`
 *   hacia `src/produccion/assets/videos/pulpha-bienvenida-mudo.mp4`.
 *   Si ya existe, preserva los masters existentes salvo que se pase `--force-video`.
 * - 100% Marca Blanca (cero menciones a "LAMDA" en piezas públicas ni og-share/video).
 */

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { generarVideoPulphaMudo, OUT_VIDEO_MUDO_PATH } = require('./generarVideoPulpha');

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
  <text x="160" y="426" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="27" fill="${PALETA.primario}">Envío a domicilio sin cargo en tu zona</text>
  <text x="160" y="472" font-family="Arial, Helvetica, sans-serif" font-weight="600" font-size="23" fill="${PALETA.textoSecundario}">Frutos secos, granolas y mixes · Entrega programada · Transferencia</text>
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

    // Video promocional MP4 HD (720x1280, 15s, mudo -an) delegado a generarVideoPulpha.js
    const forceVideo = process.argv.includes('--force-video');
    if (fs.existsSync(OUT_VIDEO_MUDO_PATH) && !forceVideo) {
        console.log(`ℹ️ [ASSETS-PULPHA] Video mudo ya existe y se preserva intacto: ${OUT_VIDEO_MUDO_PATH} (pasá --force-video para regenerarlo).`);
    } else {
        await generarVideoPulphaMudo({ outMp4Path: OUT_VIDEO_MUDO_PATH });
    }

    if (!fs.existsSync(OUT_VIDEO_PATH) || forceVideo) {
        fs.copyFileSync(OUT_VIDEO_MUDO_PATH, OUT_VIDEO_PATH);
    }
    if (!fs.existsSync(INGEST_VIDEO_PATH) || forceVideo) {
        fs.copyFileSync(OUT_VIDEO_MUDO_PATH, INGEST_VIDEO_PATH);
    }

    const imgs = fs.readdirSync(OUT_IMG_DIR).sort().map(f => ({
        file: f,
        bytes: fs.statSync(path.join(OUT_IMG_DIR, f)).size
    }));
    const vidBytes = fs.statSync(OUT_VIDEO_MUDO_PATH).size;
    console.log(JSON.stringify({
        ok: true,
        imgDir: OUT_IMG_DIR,
        thermalStats,
        imgs,
        videoMudoPath: OUT_VIDEO_MUDO_PATH,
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
