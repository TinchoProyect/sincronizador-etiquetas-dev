'use strict';

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ROOT = path.resolve(__dirname, '..');
const VERTICAL_LOGO_PATH = path.join(ROOT, 'src', 'produccion', 'img', 'nodos', 'paraiso', 'paraiso-vertical.png');
const OUT_PATH = path.join(ROOT, 'src', 'produccion', 'img', 'nodos', 'paraiso', 'paraiso-og-share.png');

async function generarOgShareParaiso() {
    if (!fs.existsSync(VERTICAL_LOGO_PATH)) {
        throw new Error(`No existe el logo vertical de Paraíso en ${VERTICAL_LOGO_PATH}`);
    }

    const W = 1200;
    const H = 630;

    // Redimensionar logo vertical de Paraíso (784x545) manteniendo nitidez y proporción
    const logoBuffer = await sharp(VERTICAL_LOGO_PATH)
        .resize({ height: 344, fit: 'inside', withoutEnlargement: false })
        .png()
        .toBuffer();
    const logoMeta = await sharp(logoBuffer).metadata();
    const logoLeft = Math.round((W - (logoMeta.width || 495)) / 2);
    const logoTop = 76;

    // Fondo editorial cálido Paraíso (#FBF8F3) + acento superior Terracota (#D36344) + marco (#E7DCCB) + píldora
    const fondoSvg = Buffer.from(`
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#FBF8F3"/>
  <rect x="0" y="0" width="${W}" height="16" fill="#D36344"/>
  <rect x="28" y="38" width="1144" height="564" rx="22" ry="22" fill="#FFFFFF" fill-opacity="0.38" stroke="#E7DCCB" stroke-width="2.5"/>
  <line x1="390" y1="450" x2="810" y2="450" stroke="#E7DCCB" stroke-width="2"/>
  <text x="600" y="486" text-anchor="middle" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="27" font-weight="700" fill="#654B30" letter-spacing="0.4">Tienda comunitaria · Barrio Paraíso</text>
  <rect x="330" y="514" width="540" height="44" rx="22" ry="22" fill="#D36344"/>
  <text x="600" y="542" text-anchor="middle" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="18" font-weight="800" fill="#FFFFFF" letter-spacing="2.2">FRUTOS SECOS · GRANOLAS · ALMACÉN</text>
</svg>`.trim());

    await sharp(fondoSvg)
        .composite([{ input: logoBuffer, left: logoLeft, top: logoTop }])
        .png({ compressionLevel: 9, palette: true, quality: 92 })
        .toFile(OUT_PATH);

    const outMeta = await sharp(OUT_PATH).metadata();
    const stat = fs.statSync(OUT_PATH);
    return {
        path: OUT_PATH,
        width: outMeta.width,
        height: outMeta.height,
        format: outMeta.format,
        bytes: stat.size
    };
}

if (require.main === module) {
    generarOgShareParaiso()
        .then(res => {
            console.log('✅ paraiso-og-share.png generado:', res);
        })
        .catch(err => {
            console.error('❌ Error generando paraiso-og-share.png:', err);
            process.exitCode = 1;
        });
}

module.exports = { generarOgShareParaiso };
