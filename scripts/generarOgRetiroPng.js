'use strict';

const path = require('path');
const sharp = require('sharp');

const LOGO_PATH = path.join(__dirname, '..', 'src', 'logistica', 'img', 'logo_LAMDA_grande.png');
const OUT_PATH = path.join(__dirname, '..', 'src', 'logistica', 'img', 'og-retiro-lamda.png');

async function generarOgRetiroPng(outPath = OUT_PATH) {
    const logoWidth = 440;
    const logoResized = await sharp(LOGO_PATH)
        .resize({ width: logoWidth, withoutEnlargement: false })
        .png()
        .toBuffer();

    const logoMeta = await sharp(logoResized).metadata();
    const logoH = logoMeta.height || 105;
    const logoX = Math.round((1200 - (logoMeta.width || logoWidth)) / 2);
    const logoY = 215;

    // SVG dentro de zona segura central (x: 330..870, y: 45..585) para que funcione
    // tanto en 1200x630 (1.91:1) como en recorte cuadrado 1:1 de WhatsApp.
    const svgOverlay = Buffer.from(`
<svg width="1200" height="630" viewBox="0 0 1200 630" xmlns="http://www.w3.org/2000/svg">
  <rect x="0" y="0" width="1200" height="630" fill="#ffffff" />
  <rect x="0" y="0" width="1200" height="14" fill="#c2410c" />
  <rect x="0" y="618" width="1200" height="12" fill="#f1f5f9" />

  <!-- Marco sutil en zona segura cuadrada -->
  <rect x="335" y="42" width="530" height="546" rx="28" fill="#ffffff" stroke="#e2e8f0" stroke-width="2" />

  <!-- Pill superior -->
  <rect x="465" y="102" width="270" height="44" rx="22" fill="#fff7ed" stroke="#fdba74" stroke-width="2" />
  <text x="600" y="131" text-anchor="middle" font-family="Segoe UI, Arial, Helvetica, sans-serif" font-size="20" font-weight="800" letter-spacing="1.8" fill="#c2410c">AVISO DE RETIRO</text>

  <!-- Línea divisoria debajo del logo -->
  <line x1="410" y1="${logoY + logoH + 42}" x2="790" y2="${logoY + logoH + 42}" stroke="#e2e8f0" stroke-width="2" />

  <!-- Textos principales -->
  <text x="600" y="${logoY + logoH + 98}" text-anchor="middle" font-family="Segoe UI, Arial, Helvetica, sans-serif" font-size="31" font-weight="800" fill="#0f172a">Pre-retiro de mercadería</text>
  <text x="600" y="${logoY + logoH + 144}" text-anchor="middle" font-family="Segoe UI, Arial, Helvetica, sans-serif" font-size="23" font-weight="600" fill="#64748b">Cargá los datos en 1 a 2 minutos</text>
</svg>
    `.trim());

    await sharp(svgOverlay)
        .composite([{ input: logoResized, top: logoY, left: logoX }])
        .flatten({ background: '#ffffff' })
        .png({ compressionLevel: 9 })
        .toFile(outPath);

    const meta = await sharp(outPath).metadata();
    return meta;
}

if (require.main === module) {
    generarOgRetiroPng()
        .then(meta => {
            console.log(`✅ OG Retiro PNG generado: ${OUT_PATH} (${meta.width}x${meta.height}, ${meta.format}, hasAlpha=${meta.hasAlpha})`);
        })
        .catch(err => {
            console.error('❌ Error generando OG PNG:', err);
            process.exit(1);
        });
}

module.exports = { generarOgRetiroPng };
