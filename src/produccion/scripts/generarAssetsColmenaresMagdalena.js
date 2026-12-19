'use strict';

/**
 * Generador Reproducible de Identidad Visual + Etiqueta Térmica Zebra 1-bit + Fotos de Frascos
 * Nodo: Colmenares Magdalena (`NODO-007`, slug `colmenares-magdalena`)
 * -------------------------------------------------------------------------------------------
 * Basado fielmente en las fotos reales de las etiquetas enviadas por el usuario:
 *   - Paleta marrón tostado/miel (#6E341F / #4E2314), ocre miel (#C4831D / #E0A52B) y crema pergamino (#F8F2E4 / #F4E9CC)
 *   - Cartela arqueada vintage con:
 *       · Caligrafía cursiva superior "miel"
 *       · Subtítulo "colmenares" en minúsculas serif
 *       · Marca principal "MAGDALENA" en serif condensada mayúscula
 *       · Detalles botánicos/florales sobrios en crema
 *   - Versión térmica 1-bit pura (`logo-termico-bn.png`, 360x168) para cabezal Zebra 203 dpi
 *   - Fotos recortadas 800x800 de los 3 frascos reales (`miel-250g.jpg`, `miel-500g.jpg`, `miel-1000g.jpg`)
 */

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ROOT_DIR = path.resolve(__dirname, '..', '..', '..');
const OUT_IMG_DIR = path.join(ROOT_DIR, 'src', 'produccion', 'img', 'nodos', 'colmenares-magdalena');

const FOTO_500_1000 = 'C:/Users/Martin/.gemini/antigravity/brain/803d07b4-6658-4430-a69c-e5a345d0fd93/.user_uploaded/media_1797700297016_041c2197.jpg';
const FOTO_250 = 'C:/Users/Martin/.gemini/antigravity/brain/803d07b4-6658-4430-a69c-e5a345d0fd93/.user_uploaded/media_1797700347208_d7dc527f.jpg';

const PALETA = {
    castano: '#6E341F',
    espresso: '#4E2314',
    ocre: '#C4831D',
    miel: '#E0A52B',
    crema: '#F8F2E4',
    cremaCalida: '#EFE4CA',
    borde: '#DECDA8',
    textoOscuro: '#3B1E12',
    blanco: '#FFFFFF',
    negro: '#000000'
};

function ensureDir(dir) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

/**
 * Pequeñas espigas/ramitas botánicas sobrias flanqueando la cartela
 */
function renderBotanicaLateral(cx, cy, dir = 1, color = PALETA.crema, scale = 1) {
    return `
      <g transform="translate(${cx},${cy}) scale(${dir * scale},${scale})" fill="${color}" stroke="${color}" stroke-width="1.2" stroke-linecap="round">
        <path d="M0,26 Q6,8 2,-18" fill="none" stroke-width="1.8"/>
        <ellipse cx="-6" cy="14" rx="5.5" ry="2.6" transform="rotate(-35 -6 14)"/>
        <ellipse cx="7" cy="10" rx="5.5" ry="2.6" transform="rotate(30 7 10)"/>
        <ellipse cx="-5" cy="0" rx="5" ry="2.4" transform="rotate(-38 -5 0)"/>
        <ellipse cx="7" cy="-4" rx="5" ry="2.4" transform="rotate(32 7 -4)"/>
        <ellipse cx="2" cy="-21" rx="3.2" ry="5.2" transform="rotate(6 2 -21)"/>
      </g>
    `;
}

/**
 * Guirnalda floral inferior minimalista inspirada en la etiqueta real
 */
function renderGuirnaldaInferior(cx, cy, color = PALETA.crema, scale = 1) {
    return `
      <g transform="translate(${cx},${cy}) scale(${scale})" fill="none" stroke="${color}" stroke-linecap="round">
        <path d="M-86,-10 Q-56,22 0,24 Q56,22 86,-10" stroke-width="2.2"/>
        <path d="M-74,-6 Q-44,14 0,15 Q44,14 74,-6" stroke-width="1.2" opacity="0.8"/>
        <!-- Flor central sobria -->
        <circle cx="0" cy="16" r="4.2" fill="${color}" stroke="none"/>
        <ellipse cx="-8" cy="12" rx="4.5" ry="2.5" transform="rotate(-25 -8 12)" fill="${color}" stroke="none"/>
        <ellipse cx="8" cy="12" rx="4.5" ry="2.5" transform="rotate(25 8 12)" fill="${color}" stroke="none"/>
        <!-- Hojitas simétricas -->
        <ellipse cx="-26" cy="15" rx="6" ry="2.8" transform="rotate(-12 -26 15)" fill="${color}" stroke="none"/>
        <ellipse cx="26" cy="15" rx="6" ry="2.8" transform="rotate(12 26 15)" fill="${color}" stroke="none"/>
        <ellipse cx="-48" cy="9" rx="6" ry="2.7" transform="rotate(-28 -48 9)" fill="${color}" stroke="none"/>
        <ellipse cx="48" cy="9" rx="6" ry="2.7" transform="rotate(28 48 9)" fill="${color}" stroke="none"/>
        <ellipse cx="-68" cy="-1" rx="5.5" ry="2.5" transform="rotate(-42 -68 -1)" fill="${color}" stroke="none"/>
        <ellipse cx="68" cy="-1" rx="5.5" ry="2.5" transform="rotate(42 68 -1)" fill="${color}" stroke="none"/>
        <!-- Puntos decorativos -->
        <circle cx="-15" cy="18" r="1.9" fill="${color}" stroke="none"/>
        <circle cx="15" cy="18" r="1.9" fill="${color}" stroke="none"/>
        <circle cx="-38" cy="14" r="1.8" fill="${color}" stroke="none"/>
        <circle cx="38" cy="14" r="1.8" fill="${color}" stroke="none"/>
        <circle cx="-59" cy="6" r="1.7" fill="${color}" stroke="none"/>
        <circle cx="59" cy="6" r="1.7" fill="${color}" stroke="none"/>
      </g>
    `;
}

/**
 * Cartela principal fiel a la etiqueta real de Colmenares Magdalena (viewBox 0 0 420 260)
 */
function renderCartelaSvg({ bg = PALETA.castano, crema = PALETA.crema, borde = PALETA.cremaCalida, ocre = PALETA.ocre, incluirMarcoExt = true } = {}) {
    return `
      ${incluirMarcoExt ? `<rect x="8" y="8" width="404" height="244" rx="28" fill="${crema}" stroke="${borde}" stroke-width="3"/>` : ''}
      <!-- Fondo castaño con cartela arqueada -->
      <path d="M26,72 Q210,12 394,72 L394,200 Q210,250 26,200 Z" fill="${bg}" stroke="${ocre}" stroke-width="2.5"/>
      <path d="M34,78 Q210,22 386,78 L386,194 Q210,240 34,194 Z" fill="none" stroke="${crema}" stroke-width="1.8" opacity="0.88"/>

      <!-- Arco superior para "miel" -->
      <path d="M78,80 Q210,36 342,80" fill="none" stroke="${crema}" stroke-width="1.3" opacity="0.65"/>
      <text x="210" y="72" text-anchor="middle"
        font-family="'Brush Script MT','Segoe Script','Snell Roundhand','Apple Chancery','Georgia',serif"
        font-style="italic" font-weight="600" font-size="34" fill="${crema}" letter-spacing="1.2">miel</text>

      <!-- Banda crema central con "colmenares" -->
      <rect x="86" y="81" width="248" height="27" rx="13" fill="${crema}"/>
      <text x="210" y="101" text-anchor="middle"
        font-family="'Georgia','Times New Roman',serif" font-weight="700" font-size="21"
        fill="${bg}" letter-spacing="1.4">colmenares</text>

      <!-- Ramitas laterales -->
      ${renderBotanicaLateral(46, 146, -1, crema, 0.85)}
      ${renderBotanicaLateral(374, 146, 1, crema, 0.85)}

      <!-- Marca principal "MAGDALENA" en serif mayúscula centrada -->
      <text x="210" y="155" text-anchor="middle"
        font-family="'Georgia','Times New Roman',serif" font-weight="700" font-size="35"
        fill="${crema}" letter-spacing="1.4">MAGDALENA</text>

      <!-- Guirnalda floral inferior -->
      ${renderGuirnaldaInferior(210, 191, crema, 1.08)}
    `;
}

function buildIsotipoSvg() {
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <rect x="0" y="0" width="512" height="512" rx="108" fill="${PALETA.castano}"/>
  <rect x="26" y="26" width="460" height="460" rx="88" fill="none" stroke="${PALETA.crema}" stroke-width="6" opacity="0.82"/>
  <rect x="40" y="40" width="432" height="432" rx="76" fill="none" stroke="${PALETA.miel}" stroke-width="2.5" opacity="0.72"/>
  <!-- "miel" cursiva -->
  <text x="256" y="156" text-anchor="middle"
    font-family="'Brush Script MT','Segoe Script','Georgia',serif"
    font-style="italic" font-weight="600" font-size="78" fill="${PALETA.crema}" letter-spacing="2">miel</text>
  <!-- Banda crema con "colmenares" -->
  <rect x="92" y="182" width="328" height="46" rx="23" fill="${PALETA.crema}"/>
  <text x="256" y="213" text-anchor="middle"
    font-family="'Georgia','Times New Roman',serif" font-weight="700" font-size="30"
    fill="${PALETA.castano}" letter-spacing="2">colmenares</text>
  <!-- Monograma M serif condensada -->
  <g transform="translate(256,348) scale(0.96,1.12)">
    <text x="0" y="0" text-anchor="middle"
      font-family="'Georgia','Times New Roman',serif" font-weight="700" font-size="136"
      fill="${PALETA.crema}">M</text>
  </g>
  ${renderGuirnaldaInferior(256, 398, PALETA.crema, 1.55)}
</svg>`;
}

function buildLogoHorizontalSvg() {
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 300" width="960" height="300">
  <rect x="0" y="0" width="960" height="300" rx="28" fill="${PALETA.crema}"/>
  <rect x="10" y="10" width="940" height="280" rx="22" fill="none" stroke="${PALETA.borde}" stroke-width="2.5"/>
  <!-- Cartela fiel a la etiqueta real -->
  <g transform="translate(26,18) scale(0.98,1.02)">
    <path d="M12,68 Q215,8 418,68 L418,196 Q215,248 12,196 Z" fill="${PALETA.castano}" stroke="${PALETA.ocre}" stroke-width="2.5"/>
    <path d="M22,74 Q215,18 408,74 L408,190 Q215,238 22,190 Z" fill="none" stroke="${PALETA.crema}" stroke-width="1.8" opacity="0.88"/>
    <text x="215" y="70" text-anchor="middle"
      font-family="'Brush Script MT','Segoe Script','Georgia',serif"
      font-style="italic" font-weight="600" font-size="34" fill="${PALETA.crema}" letter-spacing="1.2">miel</text>
    <rect x="88" y="79" width="254" height="28" rx="14" fill="${PALETA.crema}"/>
    <text x="215" y="99" text-anchor="middle"
      font-family="'Georgia','Times New Roman',serif" font-weight="700" font-size="22"
      fill="${PALETA.castano}" letter-spacing="1.4">colmenares</text>
    ${renderBotanicaLateral(40, 145, -1, PALETA.crema, 0.82)}
    ${renderBotanicaLateral(390, 145, 1, PALETA.crema, 0.82)}
    <text x="215" y="154" text-anchor="middle"
      font-family="'Georgia','Times New Roman',serif" font-weight="700" font-size="36"
      fill="${PALETA.crema}" letter-spacing="1.5">MAGDALENA</text>
    ${renderGuirnaldaInferior(215, 190, PALETA.crema, 1.08)}
  </g>

  <!-- Bloque tipográfico lateral complementario -->
  <line x1="474" y1="54" x2="474" y2="246" stroke="${PALETA.borde}" stroke-width="2"/>
  <text x="506" y="102" font-family="'Georgia','Times New Roman',serif" font-style="italic" font-size="28" fill="${PALETA.ocre}" letter-spacing="0.8">miel pura · producción propia</text>
  <text x="506" y="156" font-family="'Georgia','Times New Roman',serif" font-weight="700" font-size="44" fill="${PALETA.castano}" letter-spacing="1.4">Colmenares</text>
  <text x="506" y="204" font-family="'Georgia','Times New Roman',serif" font-weight="700" font-size="44" fill="${PALETA.espresso}" letter-spacing="2.2">MAGDALENA</text>
  <text x="506" y="242" font-family="'Plus Jakarta Sans','Segoe UI',sans-serif" font-weight="600" font-size="18" fill="#6B4A37" letter-spacing="0.4">Ruta 11 km 30 · B° Los Naranjos · Magdalena</text>
</svg>`;
}

function buildLogoCuadradoSvg() {
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800" width="800" height="800">
  <rect x="0" y="0" width="800" height="800" rx="64" fill="${PALETA.crema}"/>
  <rect x="26" y="26" width="748" height="748" rx="48" fill="none" stroke="${PALETA.borde}" stroke-width="4"/>
  <g transform="translate(65,120) scale(1.6,1.72)">
    ${renderCartelaSvg({ incluirMarcoExt: false })}
  </g>
  <text x="400" y="628" text-anchor="middle"
    font-family="'Plus Jakarta Sans','Segoe UI',sans-serif" font-weight="700" font-size="26"
    fill="${PALETA.castano}" letter-spacing="3.5">MIEL PURA · ALMACÉN NATURAL</text>
  <text x="400" y="672" text-anchor="middle"
    font-family="'Georgia','Times New Roman',serif" font-style="italic" font-size="24"
    fill="#6B4A37">Ruta 11 km 30 · B° Los Naranjos · Magdalena</text>
</svg>`;
}

function buildOgShareSvg() {
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630">
  <rect x="0" y="0" width="1200" height="630" fill="${PALETA.crema}"/>
  <rect x="24" y="24" width="1152" height="582" rx="28" fill="none" stroke="${PALETA.borde}" stroke-width="4"/>
  <g transform="translate(70,115) scale(1.22,1.32)">
    ${renderCartelaSvg({ incluirMarcoExt: false })}
  </g>
  <text x="640" y="210" font-family="'Georgia','Times New Roman',serif" font-style="italic" font-size="44" fill="${PALETA.ocre}">miel pura &amp; almacén natural</text>
  <text x="640" y="290" font-family="'Georgia','Times New Roman',serif" font-weight="700" font-size="60" fill="${PALETA.castano}" letter-spacing="1.5">Colmenares</text>
  <text x="640" y="362" font-family="'Georgia','Times New Roman',serif" font-weight="700" font-size="64" fill="${PALETA.espresso}" letter-spacing="3">MAGDALENA</text>
  <rect x="640" y="400" width="380" height="5" rx="2.5" fill="${PALETA.miel}"/>
  <text x="640" y="454" font-family="'Plus Jakarta Sans','Segoe UI',sans-serif" font-weight="700" font-size="24" fill="#6B4A37">Retiro en Magdalena · @colmenares_magdalena</text>
  <text x="640" y="492" font-family="'Plus Jakarta Sans','Segoe UI',sans-serif" font-weight="600" font-size="20" fill="#8C5B42">Ruta 11 km 30 · Barrio Los Naranjos</text>
</svg>`;
}

/**
 * Logo térmico monocromo 1-bit puro (360x168 px) para Zebra 203 dpi.
 * Trazos limpios y contrastados (>= 2px) para que no se empaste en impresión térmica.
 */
function buildLogoTermicoSvg() {
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 168" width="360" height="168">
  <rect x="0" y="0" width="360" height="168" fill="#FFFFFF"/>
  <!-- Cartela limpia negra con interior blanco de alto contraste -->
  <path d="M10,46 Q180,6 350,46 L350,132 Q180,164 10,132 Z" fill="#FFFFFF" stroke="#000000" stroke-width="4.5"/>
  <path d="M18,52 Q180,16 342,52 L342,126 Q180,154 18,126 Z" fill="none" stroke="#000000" stroke-width="2"/>

  <!-- "miel" cursiva -->
  <text x="180" y="48" text-anchor="middle"
    font-family="'Brush Script MT','Segoe Script','Georgia',serif"
    font-style="italic" font-weight="700" font-size="23" fill="#000000" letter-spacing="1">miel</text>

  <!-- Subtítulo "colmenares" -->
  <line x1="60" y1="59" x2="104" y2="59" stroke="#000000" stroke-width="2"/>
  <line x1="256" y1="59" x2="300" y2="59" stroke="#000000" stroke-width="2"/>
  <text x="180" y="66" text-anchor="middle"
    font-family="'Georgia','Times New Roman',serif" font-weight="700" font-size="18"
    fill="#000000" letter-spacing="1.6">colmenares</text>

  <!-- Banda negra sólida con "MAGDALENA" invertido en blanco -->
  <rect x="24" y="75" width="312" height="45" rx="8" fill="#000000"/>
  <text x="180" y="109" text-anchor="middle"
    font-family="'Georgia','Times New Roman',serif" font-weight="700" font-size="36"
    fill="#FFFFFF" letter-spacing="1.6">MAGDALENA</text>

  <!-- Guirnalda mínima gruesa (no se empasta) -->
  <path d="M98,132 Q180,147 262,132" fill="none" stroke="#000000" stroke-width="2.6" stroke-linecap="round"/>
  <circle cx="180" cy="140" r="4.2" fill="#000000"/>
  <ellipse cx="144" cy="138" rx="6.5" ry="2.8" transform="rotate(-12 144 138)" fill="#000000"/>
  <ellipse cx="216" cy="138" rx="6.5" ry="2.8" transform="rotate(12 216 138)" fill="#000000"/>
  <circle cx="122" cy="135" r="2.6" fill="#000000"/>
  <circle cx="238" cy="135" r="2.6" fill="#000000"/>
</svg>`;
}

/**
 * Recorta un frasco de la foto real y lo encuadra en 800x800 JPG con fondo suave blur
 * derivado de la propia foto para mantener estética editorial limpia sin cortar tapa ni etiqueta.
 */
async function generarFotoProductoCuadrada(srcPath, extractBox, outPath) {
    const fgBuf = await sharp(srcPath)
        .extract(extractBox)
        .resize(740, 740, { fit: 'inside', withoutEnlargement: false })
        .toBuffer();
    const bgBuf = await sharp(srcPath)
        .extract(extractBox)
        .resize(800, 800, { fit: 'cover' })
        .blur(26)
        .modulate({ brightness: 0.96, saturation: 0.82 })
        .toBuffer();

    await sharp(bgBuf)
        .composite([{ input: fgBuf, gravity: 'center' }])
        .jpeg({ quality: 88, mozjpeg: true })
        .toFile(outPath);
}

async function main() {
    ensureDir(OUT_IMG_DIR);

    const isotipoSvg = buildIsotipoSvg();
    const logoHorizSvg = buildLogoHorizontalSvg();
    const logoCuadSvg = buildLogoCuadradoSvg();
    const ogShareSvg = buildOgShareSvg();
    const logoTermicoSvg = buildLogoTermicoSvg();

    // SVGs
    fs.writeFileSync(path.join(OUT_IMG_DIR, 'isotipo.svg'), isotipoSvg, 'utf8');
    fs.writeFileSync(path.join(OUT_IMG_DIR, 'favicon.svg'), isotipoSvg, 'utf8');
    fs.writeFileSync(path.join(OUT_IMG_DIR, 'logo-horizontal.svg'), logoHorizSvg, 'utf8');
    fs.writeFileSync(path.join(OUT_IMG_DIR, 'logo-cuadrado.svg'), logoCuadSvg, 'utf8');

    // PNGs identidad & PWA
    await sharp(Buffer.from(isotipoSvg)).resize(512, 512).png().toFile(path.join(OUT_IMG_DIR, 'isotipo.png'));
    await sharp(Buffer.from(isotipoSvg)).resize(512, 512).png().toFile(path.join(OUT_IMG_DIR, 'icon-512.png'));
    await sharp(Buffer.from(isotipoSvg)).resize(192, 192).png().toFile(path.join(OUT_IMG_DIR, 'icon-192.png'));
    await sharp(Buffer.from(isotipoSvg)).resize(180, 180).png().toFile(path.join(OUT_IMG_DIR, 'apple-touch-icon.png'));
    await sharp(Buffer.from(isotipoSvg)).resize(32, 32).png().toFile(path.join(OUT_IMG_DIR, 'favicon-32.png'));

    await sharp(Buffer.from(logoHorizSvg)).resize(960, 300).png().toFile(path.join(OUT_IMG_DIR, 'logo-horizontal.png'));
    await sharp(Buffer.from(logoHorizSvg)).resize(960, 300).png().toFile(path.join(OUT_IMG_DIR, 'logo-principal.png'));
    await sharp(Buffer.from(logoCuadSvg)).resize(800, 800).png().toFile(path.join(OUT_IMG_DIR, 'logo-cuadrado.png'));
    await sharp(Buffer.from(ogShareSvg)).resize(1200, 630).png().toFile(path.join(OUT_IMG_DIR, 'og-share.png'));

    // Logo térmico 1-bit puro para Zebra 203 dpi
    await sharp(Buffer.from(logoTermicoSvg))
        .resize(360, 168)
        .flatten({ background: '#ffffff' })
        .greyscale()
        .threshold(150)
        .png({ colors: 2 })
        .toFile(path.join(OUT_IMG_DIR, 'logo-termico-bn.png'));

    // Recortes limpios de los 3 frascos reales (800x800 JPG q=88)
    // Foto 1 (690x850): izq 500 g, der 1000 g
    await generarFotoProductoCuadrada(
        FOTO_500_1000,
        { left: 26, top: 245, width: 288, height: 395 },
        path.join(OUT_IMG_DIR, 'miel-500g.jpg')
    );
    await generarFotoProductoCuadrada(
        FOTO_500_1000,
        { left: 300, top: 96, width: 356, height: 534 },
        path.join(OUT_IMG_DIR, 'miel-1000g.jpg')
    );
    // Foto 2 (827x784): frasco 250 g superior izquierdo limpio
    await generarFotoProductoCuadrada(
        FOTO_250,
        { left: 162, top: 48, width: 230, height: 274 },
        path.join(OUT_IMG_DIR, 'miel-250g.jpg')
    );

    const files = fs.readdirSync(OUT_IMG_DIR).sort();
    console.log('✅ Assets de Colmenares Magdalena generados en:', OUT_IMG_DIR);
    for (const f of files) {
        const st = fs.statSync(path.join(OUT_IMG_DIR, f));
        console.log(`  - ${f} (${Math.round(st.size / 1024)} KB)`);
    }
}

main().catch((err) => {
    console.error('❌ Error generando assets de Colmenares Magdalena:', err);
    process.exit(1);
});
