'use strict';

/**
 * Generador Reproducible de Identidad Visual + Etiqueta Térmica 1-Bit
 * Nodo: Ágape (`NODO-006`, slug `agape`)
 * -------------------------------------------------------------------------------------
 * - Conserva intactos los 4 archivos maestros depositados en `src/produccion/img/nodos/agape/`:
 *     * `Agape-isotipo.svg` (conserva la "A" limpia SIN tilde para íconos/avatares)
 *     * `Agape-logo-horizontal.svg`
 *     * `Agape-logo-termico-bn.png`
 *     * `Agape-paleta-referencia.png`
 * - Paleta oficial muestreada píxel a píxel de `Agape-paleta-referencia.png`:
 *     * Verde salvia `#74958A`
 *     * Crema cálido `#F9EBE0`
 *     * Tinta oscura `#373435`
 *     * Acento madera/almendra secundario `#B57442`
 * - Genera todos los derivados vectoriales/raster (`logo-horizontal.svg/.png`, `isotipo.svg/.png`,
 *   `logo-cuadrado.svg/.png`, `favicon.svg`, `favicon-32.png`, `apple-touch-icon.png`,
 *   `icon-192.png`, `icon-512.png`, `og-share.png`) y normaliza `logo-termico-bn.png` a
 *   **1-bit puro 614×128** (#000000 / #FFFFFF únicamente, 0 píxeles grises, 0 canal alpha).
 * - 100% Marca Blanca (0 menciones a "LAMDA").
 */

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ROOT_DIR = path.resolve(__dirname, '..', '..', '..');
const OUT_IMG_DIR = path.join(ROOT_DIR, 'src', 'produccion', 'img', 'nodos', 'agape');

const PALETA = {
    primario: '#74958A',
    primarioOscuro: '#5B7A70',
    primarioSuave: '#E4EFEA',
    crema: '#F9EBE0',
    superficie: '#F2DFD0',
    tarjeta: '#FFFDFB',
    tinta: '#373435',
    tintaSecundaria: '#5F5A5B',
    madera: '#B57442',
    maderaOscuro: '#945B30',
    borde: '#E3D4C7',
    blanco: '#FFFFFF',
    negro: '#000000'
};

function leerMasterSvg(nombreArchivo) {
    const p = path.join(OUT_IMG_DIR, nombreArchivo);
    if (!fs.existsSync(p)) {
        throw new Error(`Falta archivo maestro de Ágape en ${p}`);
    }
    return fs.readFileSync(p, 'utf8');
}

function recolorearTintaSvg(svgContent, colorHex = PALETA.tinta) {
    return String(svgContent || '')
        .replace(/#282829/gi, colorHex);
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

function buildCleanSvg({ viewBox, inner, widthPx, heightPx }) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="${viewBox}" fill-rule="evenodd" clip-rule="evenodd" shape-rendering="geometricPrecision">
  ${inner}
</svg>`;
}

function buildFaviconSvg(isotipoData) {
    const [, , vbW, vbH] = isotipoData.viewBox.split(/\s+/).map(Number);
    const box = 100;
    const pad = 18;
    const scale = Math.min((box - pad * 2) / vbW, (box - pad * 2) / vbH);
    const tx = ((box - vbW * scale) / 2).toFixed(3);
    const ty = ((box - vbH * scale) / 2).toFixed(3);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 100 100" fill-rule="evenodd" clip-rule="evenodd" shape-rendering="geometricPrecision">
  <rect x="0" y="0" width="100" height="100" rx="22" fill="${PALETA.crema}"/>
  <rect x="4" y="4" width="92" height="92" rx="18" fill="none" stroke="${PALETA.primario}" stroke-width="3.2" stroke-opacity="0.45"/>
  <g transform="translate(${tx}, ${ty}) scale(${scale.toFixed(4)})">
    ${isotipoData.inner}
  </g>
</svg>`;
}

function buildLogoCuadradoSvg(isotipoData) {
    const [, , vbW, vbH] = isotipoData.viewBox.split(/\s+/).map(Number);
    const box = 800;
    const pad = 165;
    const scale = Math.min((box - pad * 2) / vbW, (box - pad * 2) / vbH);
    const drawW = vbW * scale;
    const drawH = vbH * scale;
    const tx = ((box - drawW) / 2).toFixed(2);
    const ty = ((box - drawH) / 2).toFixed(2);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 800 800" fill-rule="evenodd" clip-rule="evenodd" shape-rendering="geometricPrecision">
  <rect x="0" y="0" width="800" height="800" fill="${PALETA.crema}"/>
  <rect x="34" y="34" width="732" height="732" rx="72" fill="none" stroke="${PALETA.primario}" stroke-width="10" stroke-opacity="0.35"/>
  <g transform="translate(${tx}, ${ty}) scale(${scale.toFixed(4)})">
    ${isotipoData.inner}
  </g>
</svg>`;
}

function buildOgShareSvg(horizontalData, isotipoData) {
    const [, , hW, hH] = horizontalData.viewBox.split(/\s+/).map(Number);
    const hScale = 530 / hW;
    const hX = 118;
    const hY = 120;

    const [, , iW] = isotipoData.viewBox.split(/\s+/).map(Number);
    const wmScale = (280 / iW);

    return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" fill-rule="evenodd" clip-rule="evenodd" shape-rendering="geometricPrecision">
  <rect x="0" y="0" width="1200" height="630" fill="${PALETA.primario}"/>
  <rect x="0" y="0" width="1200" height="14" fill="${PALETA.madera}"/>
  <rect x="0" y="616" width="1200" height="14" fill="${PALETA.primarioOscuro}"/>
  <rect x="48" y="48" width="1104" height="534" rx="34" fill="${PALETA.crema}"/>
  <rect x="118" y="92" width="134" height="32" rx="16" fill="${PALETA.primario}"/>
  <text x="185" y="114" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="16" letter-spacing="2" fill="${PALETA.blanco}">BERISSO</text>
  <g transform="translate(${hX}, ${hY + 28}) scale(${hScale.toFixed(4)})">
    ${horizontalData.inner}
  </g>
  <rect x="118" y="${Math.round(hY + 28 + hH * hScale + 22)}" width="136" height="6" rx="3" fill="${PALETA.madera}"/>
  <text x="118" y="366" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="33" fill="${PALETA.tinta}">Frutos secos · Un emprendimiento familiar</text>
  <rect x="118" y="400" width="964" height="132" rx="22" fill="${PALETA.tarjeta}" stroke="${PALETA.borde}" stroke-width="2.5"/>
  <rect x="118" y="420" width="10" height="92" rx="5" fill="${PALETA.primario}"/>
  <text x="156" y="456" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="27" fill="${PALETA.primarioOscuro}">Retiro sin cargo en Berisso · Calle Gral. Paz e/ 26 y 27</text>
  <text x="156" y="498" font-family="Arial, Helvetica, sans-serif" font-weight="600" font-size="22" fill="${PALETA.tintaSecundaria}">Pedidos hasta el miércoles 09:00 hs · Retirás desde el jueves · Transferencia</text>
  <g opacity="0.11" transform="translate(835, 118) scale(${wmScale.toFixed(4)})">
    ${isotipoData.inner}
  </g>
</svg>`;
}

async function generarLogoTermico1Bit(masterThermalPath, outPath) {
    if (!fs.existsSync(masterThermalPath)) {
        throw new Error(`Falta master térmico de Ágape en ${masterThermalPath}`);
    }

    const trimmedRaster = await sharp(masterThermalPath)
        .flatten({ background: '#FFFFFF' })
        .trim({ background: '#FFFFFF', threshold: 12 })
        .png()
        .toBuffer();

    const resizedLogo = await sharp(trimmedRaster)
        .resize(586, 112, { fit: 'inside', kernel: 'lanczos3' })
        .flatten({ background: '#FFFFFF' })
        .png()
        .toBuffer();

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
        .threshold(150)
        .raw()
        .toBuffer({ resolveWithObject: true });

    const rgbData = Buffer.alloc(614 * 128 * 3);
    let pureBlack = 0;
    let pureWhite = 0;
    let gray = 0;

    for (let p = 0; p < 614 * 128; p++) {
        const lum = gray1Ch[p * info.channels];
        const v = lum < 128 ? 0 : 255;
        if (lum !== 0 && lum !== 255) gray++;
        else if (v === 0) pureBlack++;
        else pureWhite++;
        const o = p * 3;
        rgbData[o] = v;
        rgbData[o + 1] = v;
        rgbData[o + 2] = v;
    }

    if (info.width !== 614 || info.height !== 128 || gray !== 0 || pureBlack === 0 || pureWhite === 0) {
        throw new Error(`Validación 1-bit de logo-termico-bn.png falló: ${JSON.stringify({ width: info.width, height: info.height, pureBlack, pureWhite, gray })}`);
    }

    await sharp(rgbData, { raw: { width: 614, height: 128, channels: 3 } })
        .png({ compressionLevel: 9, palette: false })
        .toFile(outPath);

    // Re-leer archivo escrito para verificar histograma real de píxeles en disco
    const verify = await sharp(outPath).raw().toBuffer({ resolveWithObject: true });
    let vGray = 0;
    const ch = verify.info.channels;
    for (let i = 0; i < verify.info.width * verify.info.height; i++) {
        const idx = i * ch;
        const r = verify.data[idx];
        const g = verify.data[idx + 1];
        const b = verify.data[idx + 2];
        if (!((r === 0 && g === 0 && b === 0) || (r === 255 && g === 255 && b === 255))) {
            vGray++;
        }
    }
    if (verify.info.channels !== 3 || vGray !== 0) {
        throw new Error(`Validación post-escritura 1-bit falló: channels=${verify.info.channels}, gray=${vGray}`);
    }

    return { width: info.width, height: info.height, channels: verify.info.channels, pureBlack, pureWhite, gray: vGray };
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

    // Leer masters intactos (nunca se sobrescriben los archivos Agape-*)
    const isotipoMasterRaw = leerMasterSvg('Agape-isotipo.svg');
    const horizontalMasterRaw = leerMasterSvg('Agape-logo-horizontal.svg');
    const masterThermalPath = path.join(OUT_IMG_DIR, 'Agape-logo-termico-bn.png');

    const isotipoData = extraerCapaInternaSvg(recolorearTintaSvg(isotipoMasterRaw, PALETA.tinta));
    const horizontalData = extraerCapaInternaSvg(recolorearTintaSvg(horizontalMasterRaw, PALETA.tinta));

    const isotipoSvg = buildCleanSvg({
        viewBox: isotipoData.viewBox,
        inner: isotipoData.inner,
        widthPx: 512,
        heightPx: 409
    });
    const horizontalSvg = buildCleanSvg({
        viewBox: horizontalData.viewBox,
        inner: horizontalData.inner,
        widthPx: 1030,
        heightPx: 319
    });
    const faviconSvg = buildFaviconSvg(isotipoData);
    const cuadradoSvg = buildLogoCuadradoSvg(isotipoData);
    const ogShareSvg = buildOgShareSvg(horizontalData, isotipoData);

    fs.writeFileSync(path.join(OUT_IMG_DIR, 'isotipo.svg'), isotipoSvg);
    fs.writeFileSync(path.join(OUT_IMG_DIR, 'logo-horizontal.svg'), horizontalSvg);
    fs.writeFileSync(path.join(OUT_IMG_DIR, 'favicon.svg'), faviconSvg);
    fs.writeFileSync(path.join(OUT_IMG_DIR, 'logo-cuadrado.svg'), cuadradoSvg);

    await svgToPngFile(isotipoSvg, path.join(OUT_IMG_DIR, 'isotipo.png'), { width: 512, height: 512 });
    await svgToPngFile(horizontalSvg, path.join(OUT_IMG_DIR, 'logo-horizontal.png'), { width: 960, height: 298 });
    await svgToPngFile(cuadradoSvg, path.join(OUT_IMG_DIR, 'logo-cuadrado.png'), { width: 800, height: 800, flattenBg: PALETA.crema });
    await svgToPngFile(faviconSvg, path.join(OUT_IMG_DIR, 'favicon-32.png'), { width: 32, height: 32, flattenBg: PALETA.crema });
    await svgToPngFile(faviconSvg, path.join(OUT_IMG_DIR, 'apple-touch-icon.png'), { width: 180, height: 180, flattenBg: PALETA.crema });
    await svgToPngFile(faviconSvg, path.join(OUT_IMG_DIR, 'icon-192.png'), { width: 192, height: 192, flattenBg: PALETA.crema });
    await svgToPngFile(faviconSvg, path.join(OUT_IMG_DIR, 'icon-512.png'), { width: 512, height: 512, flattenBg: PALETA.crema });
    await svgToPngFile(ogShareSvg, path.join(OUT_IMG_DIR, 'og-share.png'), { width: 1200, height: 630, flattenBg: PALETA.primario });

    const thermalStats = await generarLogoTermico1Bit(
        masterThermalPath,
        path.join(OUT_IMG_DIR, 'logo-termico-bn.png')
    );

    const imgs = fs.readdirSync(OUT_IMG_DIR).sort().map(f => ({
        file: f,
        bytes: fs.statSync(path.join(OUT_IMG_DIR, f)).size
    }));
    console.log(JSON.stringify({ ok: true, imgDir: OUT_IMG_DIR, thermalStats, imgs }, null, 2));
}

if (require.main === module) {
    main().catch(err => {
        console.error('❌ [ASSETS-AGAPE] Error:', err);
        process.exit(1);
    });
}

module.exports = { PALETA };
