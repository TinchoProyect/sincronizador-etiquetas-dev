'use strict';

/**
 * Generador Reproducible de Identidad Visual + Etiqueta Térmica ZPL + Video Promocional MP4
 * Nodo: Kiosco Avenida (`NODO-004`, slug `kiosco-avenida`)
 * -----------------------------------------------------------------------------------------
 * - Dirección de arte ("menos es más"): diseño flat-vector 2D geométrico, sin degradados,
 *   sin clipart y con <path> vectoriales puros para máxima nitidez en Chrome, iOS, Android y Zebra.
 * - Renderiza todos los raster (PNG, OG Share, Térmico B/N y frames MP4) vía SVG + `sharp` + `ffmpeg-static`.
 * - Paleta oficial:
 *     Verde Avenida Profundo (#1B4332) · Crema Urbano (#F9F6F0) · Ocre Toldo (#C87D28) · Ámbar (#E9B949)
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const sharp = require('sharp');

const ROOT_DIR = path.resolve(__dirname, '..', '..', '..');
const OUT_IMG_DIR = path.join(ROOT_DIR, 'src', 'produccion', 'img', 'nodos', 'kiosco-avenida');
const OUT_VIDEO_DIR = path.join(ROOT_DIR, 'src', 'produccion', 'assets', 'videos');
const OUT_VIDEO_PATH = path.join(OUT_VIDEO_DIR, 'kiosco-avenida-bienvenida-master.mp4');

const PALETA = {
    primario: '#1B4332',
    primarioOscuro: '#122D21',
    ocre: '#C87D28',
    ambar: '#E9B949',
    pistacho: '#40916C',
    fondo: '#F9F6F0',
    superficie: '#F0EAE0',
    texto: '#172820',
    textoSecundario: '#4F6358',
    borde: '#DCD4C6',
    blanco: '#FFFFFF',
    negro: '#000000'
};

// Glifos geométricos neo-grotesk puros (altura estándar = 100u, independientes de fuentes del sistema)
const GLYPHS = {
    K: {
        w: 68,
        d: 'M0,0 H19 V43 L49,0 H68 L36,46 L68,100 H48 L24,58 L19,65 V100 H0 Z'
    },
    I: {
        w: 20,
        d: 'M0,0 H20 V100 H0 Z'
    },
    O: {
        w: 76,
        d: 'M38,0 C60,0 76,16 76,38 V62 C76,84 60,100 38,100 C16,100 0,84 0,62 V38 C0,16 16,0 38,0 Z M38,18 C26,18 19,26 19,38 V62 C19,74 26,82 38,82 C50,82 57,74 57,62 V38 C57,26 50,18 38,18 Z'
    },
    S: {
        w: 66,
        d: 'M61,24 L44,29 C42,20 36,16 29,16 C22,16 18,20 18,26 C18,32 23,36 35,40 C54,46 65,54 65,71 C65,89 51,100 32,100 C14,100 2,90 0,74 L18,69 C20,79 25,84 33,84 C41,84 46,79 46,72 C46,65 41,61 28,57 C11,51 1,43 1,27 C1,10 13,0 31,0 C47,0 58,9 61,24 Z'
    },
    C: {
        w: 68,
        d: 'M67,29 L49,34 C46,23 41,18 33,18 C24,18 19,26 19,39 V61 C19,74 24,82 33,82 C42,82 47,76 50,65 L68,70 C64,89 51,100 33,100 C13,100 0,85 0,62 V38 C0,15 13,0 33,0 C51,0 63,11 67,29 Z'
    },
    A: {
        w: 76,
        d: 'M28,0 H48 L76,100 H56 L50,77 H26 L20,100 H0 Z M30,60 H46 L38,24 Z'
    },
    V: {
        w: 74,
        d: 'M0,0 H20 L37,71 L54,0 H74 L47,100 H27 Z'
    },
    E: {
        w: 60,
        d: 'M0,0 H58 V18 H19 V40 H52 V58 H19 V82 H60 V100 H0 Z'
    },
    N: {
        w: 72,
        d: 'M0,0 H19 L53,64 V0 H72 V100 H54 L19,35 V100 H0 Z'
    },
    D: {
        w: 72,
        d: 'M0,0 H34 C57,0 72,15 72,40 V60 C72,85 57,100 34,100 H0 Z M19,18 V82 H33 C45,82 53,74 53,59 V41 C53,26 45,18 33,18 Z'
    }
};

function renderWordmarkPaths(text, { color = PALETA.primario, tracking = 10 } = {}) {
    const chars = String(text || '').toUpperCase().split('');
    let cursorX = 0;
    const paths = [];
    for (let i = 0; i < chars.length; i++) {
        const ch = chars[i];
        if (ch === ' ') {
            cursorX += 28;
            continue;
        }
        const g = GLYPHS[ch];
        if (!g) continue;
        paths.push(`<path fill="${color}" fill-rule="evenodd" d="${g.d}" transform="translate(${cursorX}, 0)"/>`);
        cursorX += g.w + (i < chars.length - 1 && chars[i + 1] !== ' ' ? tracking : 0);
    }
    return { width: Math.max(1, cursorX), svg: paths.join('') };
}

/**
 * Isotipo geométrico 100x100:
 * Emblema squircle + toldo minimalista de 3 módulos + pórtico/avenida "A" sólido con calzada cálida.
 */
function renderIsotipoInner({
    bg = PALETA.primario,
    toldo1 = PALETA.ambar,
    toldo2 = PALETA.fondo,
    toldo3 = PALETA.ocre,
    arco = PALETA.fondo,
    calzada = PALETA.ambar
} = {}) {
    return `
      <rect x="0" y="0" width="100" height="100" rx="22" fill="${bg}"/>
      <path fill="${toldo1}" d="M16,26 C16,20.5 20.5,16 26,16 H38 V32 C38,36.5 33,39 27,39 C21,39 16,36.5 16,32 Z"/>
      <path fill="${toldo2}" d="M39,16 H61 V32 C61,36.5 56,39 50,39 C44,39 39,36.5 39,32 Z"/>
      <path fill="${toldo3}" d="M62,16 H74 C79.5,16 84,20.5 84,26 V32 C84,36.5 79,39 73,39 C67,39 62,36.5 62,32 Z"/>
      <path fill="${arco}" fill-rule="evenodd" d="M41,44 H59 L80,84 H62 L55,68 H45 L38,84 H20 Z M46.5,58 H53.5 L50,49 Z"/>
      <rect x="33" y="75" width="34" height="9" rx="4.5" fill="${calzada}"/>
    `;
}

function renderIsotipoMonoInner() {
    return `
      <rect x="0" y="0" width="100" height="100" rx="20" fill="#000000"/>
      <rect x="16" y="16" width="20" height="16" rx="4" fill="#FFFFFF"/>
      <rect x="40" y="16" width="20" height="16" rx="4" fill="#FFFFFF"/>
      <rect x="64" y="16" width="20" height="16" rx="4" fill="#FFFFFF"/>
      <path fill="#FFFFFF" fill-rule="evenodd" d="M40,42 H60 L82,84 H62 L55,67 H45 L38,84 H18 Z"/>
    `;
}

function buildIsotipoSvg(widthPx = 512, heightPx = 512) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}px" height="${heightPx}px" viewBox="0 0 100 100" shape-rendering="geometricPrecision">
  ${renderIsotipoInner()}
</svg>`;
}

function buildLogoHorizontalSvg() {
    const wmKiosco = renderWordmarkPaths('KIOSCO', { color: PALETA.ocre, tracking: 16 });
    const wmAvenida = renderWordmarkPaths('AVENIDA', { color: PALETA.primario, tracking: 12 });
    const scaleK = 0.25;
    const scaleA = 0.48;
    const totalA = wmAvenida.width * scaleA;
    const rightEnd = 130 + totalA;
    const vw = Math.ceil(rightEnd + 16);
    const targetH = Math.max(220, Math.round((1200 * 120) / vw));
    return `<svg xmlns="http://www.w3.org/2000/svg" width="1200px" height="${targetH}px" viewBox="0 0 ${vw} 120" shape-rendering="geometricPrecision">
  <g transform="translate(10, 10) scale(1)">
    ${renderIsotipoInner()}
  </g>
  <g transform="translate(132, 20) scale(${scaleK})">
    ${wmKiosco.svg}
  </g>
  <g transform="translate(130, 52) scale(${scaleA})">
    ${wmAvenida.svg}
  </g>
  <rect x="132" y="106" width="96" height="4" rx="2" fill="${PALETA.ambar}"/>
</svg>`;
}

function buildLogoFajaSvg() {
    const wmKiosco = renderWordmarkPaths('KIOSCO', { color: PALETA.ocre, tracking: 18 });
    const wmAvenida = renderWordmarkPaths('AVENIDA', { color: PALETA.primario, tracking: 14 });
    const scaleK = 0.30;
    const scaleA = 0.56;
    const wK = wmKiosco.width * scaleK;
    const wA = wmAvenida.width * scaleA;
    const xK = ((600 - wK) / 2).toFixed(2);
    const xA = ((600 - wA) / 2).toFixed(2);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="1200px" height="578px" viewBox="0 0 600 289" shape-rendering="geometricPrecision">
  <g transform="translate(230, 14) scale(1.40)">
    ${renderIsotipoInner()}
  </g>
  <g transform="translate(${xK}, 172) scale(${scaleK})">
    ${wmKiosco.svg}
  </g>
  <g transform="translate(${xA}, 212) scale(${scaleA})">
    ${wmAvenida.svg}
  </g>
  <rect x="245" y="276" width="110" height="4" rx="2" fill="${PALETA.ambar}"/>
</svg>`;
}

function buildLogoCuadradoSvg() {
    const wmKiosco = renderWordmarkPaths('KIOSCO', { color: PALETA.ocre, tracking: 18 });
    const wmAvenida = renderWordmarkPaths('AVENIDA', { color: PALETA.primario, tracking: 14 });
    const scaleK = 0.30;
    const scaleA = 0.60;
    const xK = ((512 - wmKiosco.width * scaleK) / 2).toFixed(2);
    const xA = ((512 - wmAvenida.width * scaleA) / 2).toFixed(2);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="1024px" height="1024px" viewBox="0 0 512 512" shape-rendering="geometricPrecision">
  <rect x="0" y="0" width="512" height="512" fill="${PALETA.fondo}"/>
  <g transform="translate(151, 86) scale(2.10)">
    ${renderIsotipoInner()}
  </g>
  <g transform="translate(${xK}, 324) scale(${scaleK})">
    ${wmKiosco.svg}
  </g>
  <g transform="translate(${xA}, 366) scale(${scaleA})">
    ${wmAvenida.svg}
  </g>
  <rect x="201" y="440" width="110" height="6" rx="3" fill="${PALETA.ambar}"/>
</svg>`;
}

function buildLogoTermicoSvg() {
    const wmKiosco = renderWordmarkPaths('KIOSCO', { color: '#000000', tracking: 18 });
    const wmAvenida = renderWordmarkPaths('AVENIDA', { color: '#000000', tracking: 14 });
    const scaleK = 0.32;
    const scaleA = 0.62;
    const maxW = Math.ceil(132 + wmAvenida.width * scaleA + 14);
    const vw = Math.max(520, maxW);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="614px" height="128px" viewBox="0 0 ${vw} 118" shape-rendering="geometricPrecision">
  <rect x="0" y="0" width="${vw}" height="118" fill="#FFFFFF"/>
  <g transform="translate(8, 7) scale(1.04)">
    ${renderIsotipoMonoInner()}
  </g>
  <g transform="translate(132, 11) scale(${scaleK})">
    ${wmKiosco.svg}
  </g>
  <g transform="translate(130, 48) scale(${scaleA})">
    ${wmAvenida.svg}
  </g>
</svg>`;
}

function buildOgShareSvg() {
    const wmKiosco = renderWordmarkPaths('KIOSCO', { color: PALETA.ocre, tracking: 16 });
    const wmAvenida = renderWordmarkPaths('AVENIDA', { color: PALETA.primario, tracking: 12 });
    return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" shape-rendering="geometricPrecision">
  <rect x="0" y="0" width="1200" height="630" fill="${PALETA.primario}"/>
  <rect x="0" y="0" width="1200" height="16" fill="${PALETA.ambar}"/>
  <rect x="56" y="56" width="1088" height="518" rx="36" fill="${PALETA.fondo}"/>
  <g transform="translate(116, 165) scale(2.60)">
    ${renderIsotipoInner()}
  </g>
  <g transform="translate(426, 152) scale(0.36)">
    ${wmKiosco.svg}
  </g>
  <g transform="translate(424, 202) scale(0.84)">
    ${wmAvenida.svg}
  </g>
  <rect x="426" y="306" width="150" height="6" rx="3" fill="${PALETA.ambar}"/>
  <text x="426" y="358" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="31" fill="${PALETA.texto}">Alimentos Saludables · Retiro sin cargo</text>
  <rect x="426" y="392" width="676" height="116" rx="20" fill="#E8F4EE" stroke="#9BC8B0" stroke-width="2"/>
  <text x="454" y="440" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="25" fill="${PALETA.primario}">Av. 19 N° 426 (e/ 40 y 41) · B1902 La Plata</text>
  <text x="454" y="482" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="21" fill="${PALETA.ocre}">Todos los días 09:00 a 21:00 hs · Pago por Transferencia</text>
</svg>`;
}

async function svgToPngFile(svgStr, outPath, { width, height, background = null, flattenBg = null } = {}) {
    let pipe = sharp(Buffer.from(svgStr), { density: 220 });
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

function buildVideoFrameSvg(frameIdx, totalFrames, W = 480, H = 854) {
    const t = frameIdx / 30;
    const wmKiosco = renderWordmarkPaths('KIOSCO', { color: PALETA.ocre, tracking: 16 });
    const wmAvenida = renderWordmarkPaths('AVENIDA', { color: PALETA.primario, tracking: 12 });
    const wmKioscoBlanco = renderWordmarkPaths('KIOSCO', { color: PALETA.ambar, tracking: 16 });
    const wmAvenidaBlanco = renderWordmarkPaths('AVENIDA', { color: '#FFFFFF', tracking: 12 });

    let body = '';
    const progW = (((W - 72) * clamp01(frameIdx / Math.max(1, totalFrames - 1)))).toFixed(1);

    if (t < 3.6) {
        const p = easeOutCubic(clamp01(t / 0.85));
        const pTxt = easeOutCubic(clamp01((t - 0.45) / 0.75));
        const pSub = easeOutCubic(clamp01((t - 0.95) / 0.75));
        const isoScale = (1.72 + 0.24 * p).toFixed(3);
        const isoSize = 100 * Number(isoScale);
        const isoX = ((W - isoSize) / 2).toFixed(1);
        const isoY = (165 + (1 - p) * 28).toFixed(1);

        const sK = 0.27;
        const sA = 0.56;
        const xK = ((W - wmKiosco.width * sK) / 2).toFixed(1);
        const xA = ((W - wmAvenida.width * sA) / 2).toFixed(1);

        body = `
          <rect x="0" y="0" width="${W}" height="${H}" fill="${PALETA.fondo}"/>
          <rect x="0" y="0" width="${W}" height="18" fill="${PALETA.primario}"/>
          <rect x="0" y="${H - 18}" width="${W}" height="18" fill="${PALETA.primario}"/>
          <rect x="0" y="18" width="${W}" height="6" fill="${PALETA.ambar}"/>
          <g opacity="${p.toFixed(3)}" transform="translate(${isoX}, ${isoY}) scale(${isoScale})">
            ${renderIsotipoInner()}
          </g>
          <g opacity="${pTxt.toFixed(3)}">
            <text x="${W / 2}" y="405" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="18" letter-spacing="4" fill="${PALETA.ocre}">PUNTO DE RETIRO</text>
            <g transform="translate(${xK}, 424) scale(${sK})">${wmKiosco.svg}</g>
            <g transform="translate(${xA}, 460) scale(${sA})">${wmAvenida.svg}</g>
            <rect x="190" y="532" width="100" height="5" rx="2.5" fill="${PALETA.ambar}"/>
          </g>
          <g opacity="${pSub.toFixed(3)}">
            <text x="${W / 2}" y="576" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="22" fill="${PALETA.textoSecundario}">Alimentos Saludables · La Plata</text>
            <rect x="52" y="610" width="${W - 104}" height="58" rx="16" fill="#E8F4EE" stroke="#9BC8B0" stroke-width="2"/>
            <text x="${W / 2}" y="646" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="19" fill="${PALETA.primario}">Frutos secos · Granolas · Snacks</text>
          </g>
        `;
    } else if (t < 7.6) {
        const lt = t - 3.6;
        const pH = easeOutCubic(clamp01(lt / 0.55));
        const p1 = easeOutCubic(clamp01((lt - 0.30) / 0.60));
        const p2 = easeOutCubic(clamp01((lt - 0.85) / 0.60));
        const p3 = easeOutCubic(clamp01((lt - 1.40) / 0.60));
        const cards = [
            { a: p1, y: 256, badge: 'SURTIDO COMPLETO', title: 'Frutos secos y mixes frescos', sub: 'Fraccionados al vacío y listos para vos' },
            { a: p2, y: 394, badge: 'PRECIO DIRECTO', title: 'Granolas, barritas y semillas', sub: 'Elegís cantidades y ves el total al instante' },
            { a: p3, y: 532, badge: '100% DIGITAL', title: 'Pagás fácil por Transferencia', sub: 'Confirmás online sin manejar efectivo' }
        ];
        const cardsSvg = cards.map(c => {
            const cy = (c.y + (1 - c.a) * 26).toFixed(1);
            return `
              <g opacity="${c.a.toFixed(3)}" transform="translate(0, ${cy})">
                <rect x="34" y="0" width="${W - 68}" height="114" rx="20" fill="#FFFFFF" stroke="${PALETA.borde}" stroke-width="2"/>
                <rect x="34" y="22" width="8" height="70" rx="4" fill="${PALETA.primario}"/>
                <text x="58" y="34" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="14" fill="${PALETA.ocre}">${c.badge}</text>
                <text x="58" y="66" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="21" fill="${PALETA.texto}">${c.title}</text>
                <text x="58" y="94" font-family="Arial, Helvetica, sans-serif" font-weight="400" font-size="16.5" fill="${PALETA.textoSecundario}">${c.sub}</text>
              </g>
            `;
        }).join('');

        body = `
          <rect x="0" y="0" width="${W}" height="${H}" fill="${PALETA.fondo}"/>
          <rect x="0" y="0" width="${W}" height="18" fill="${PALETA.primario}"/>
          <rect x="0" y="${H - 18}" width="${W}" height="18" fill="${PALETA.primario}"/>
          <rect x="0" y="18" width="${W}" height="6" fill="${PALETA.ambar}"/>
          <g transform="translate(34, 48) scale(0.52)">${renderIsotipoInner()}</g>
          <g transform="translate(100, 62) scale(0.28)">${wmAvenida.svg}</g>
          <g opacity="${pH.toFixed(3)}">
            <text x="${W / 2}" y="158" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="18" fill="${PALETA.ocre}">COMPRA SIMPLE DESDE TU CELU</text>
            <text x="${W / 2}" y="204" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="33" fill="${PALETA.primario}">1. Elegí tus favoritos</text>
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
          <rect x="0" y="18" width="${W}" height="6" fill="${PALETA.ambar}"/>
          <g transform="translate(34, 48) scale(0.52)">${renderIsotipoInner()}</g>
          <g transform="translate(100, 62) scale(0.28)">${wmAvenida.svg}</g>
          <g opacity="${pH.toFixed(3)}">
            <text x="${W / 2}" y="158" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="18" fill="${PALETA.ocre}">RETIRO SIN CARGO EN MOSTRADOR</text>
            <text x="${W / 2}" y="204" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="32" fill="${PALETA.primario}">2. Pasás a retirar fácil</text>
          </g>
          <g opacity="${pC.toFixed(3)}">
            <rect x="34" y="252" width="${W - 68}" height="224" rx="24" fill="${PALETA.primario}"/>
            <text x="${W / 2}" y="296" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="16" fill="${PALETA.ambar}">DIRECCIÓN VERIFICADA</text>
            <text x="${W / 2}" y="340" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="27" fill="#FFFFFF">Av. 19 N° 426 (e/ 40 y 41)</text>
            <text x="${W / 2}" y="374" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="19" fill="#D8EFE2">B1902 La Plata · Punto Oficial</text>
            <rect x="96" y="398" width="${W - 192}" height="3" fill="${PALETA.ambar}"/>
            <text x="${W / 2}" y="438" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="21" fill="#FFFFFF">Todos los días · 09:00 a 21:00 hs</text>
          </g>
          <g opacity="${pQ.toFixed(3)}">
            <rect x="34" y="510" width="${W - 68}" height="176" rx="22" fill="#FFFFFF" stroke="#9BC8B0" stroke-width="2"/>
            <rect x="58" y="544" width="42" height="42" rx="6" fill="${PALETA.primario}"/>
            <rect x="108" y="544" width="42" height="42" rx="6" fill="${PALETA.primario}"/>
            <rect x="58" y="594" width="42" height="42" rx="6" fill="${PALETA.primario}"/>
            <rect x="108" y="594" width="18" height="18" rx="3" fill="${PALETA.primario}"/>
            <rect x="132" y="618" width="18" height="18" rx="3" fill="${PALETA.primario}"/>
            <rect x="68" y="554" width="22" height="22" rx="3" fill="#FFFFFF"/>
            <rect x="118" y="554" width="22" height="22" rx="3" fill="#FFFFFF"/>
            <rect x="68" y="604" width="22" height="22" rx="3" fill="#FFFFFF"/>
            <rect x="74" y="560" width="10" height="10" fill="${PALETA.ocre}"/>
            <rect x="124" y="560" width="10" height="10" fill="${PALETA.ocre}"/>
            <rect x="74" y="610" width="10" height="10" fill="${PALETA.ocre}"/>
            <text x="174" y="582" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="22" fill="${PALETA.primario}">Mostrás tu QR de retiro</text>
            <text x="174" y="616" font-family="Arial, Helvetica, sans-serif" font-weight="400" font-size="18" fill="${PALETA.textoSecundario}">Te entregamos tu bolsa armada</text>
            <text x="174" y="642" font-family="Arial, Helvetica, sans-serif" font-weight="400" font-size="18" fill="${PALETA.textoSecundario}">en el mostrador sin esperas</text>
          </g>
        `;
    } else {
        const lt = t - 11.2;
        const p = easeOutCubic(clamp01(lt / 0.65));
        const sK = 0.27;
        const sA = 0.56;
        const xK = ((W - wmKioscoBlanco.width * sK) / 2).toFixed(1);
        const xA = ((W - wmAvenidaBlanco.width * sA) / 2).toFixed(1);

        body = `
          <rect x="0" y="0" width="${W}" height="${H}" fill="${PALETA.primario}"/>
          <rect x="0" y="0" width="${W}" height="14" fill="${PALETA.ambar}"/>
          <rect x="0" y="${H - 14}" width="${W}" height="14" fill="${PALETA.ambar}"/>
          <g opacity="${p.toFixed(3)}">
            <g transform="translate(${(W - 170) / 2}, 158) scale(1.70)">${renderIsotipoInner()}</g>
            <text x="${W / 2}" y="380" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="20" fill="${PALETA.ambar}">PEDÍ ONLINE HOY</text>
            <g transform="translate(${xK}, 402) scale(${sK})">${wmKioscoBlanco.svg}</g>
            <g transform="translate(${xA}, 438) scale(${sA})">${wmAvenidaBlanco.svg}</g>
            <text x="${W / 2}" y="534" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="19" fill="#D8EFE2">Av. 19 N° 426 · Todos los días 9 a 21 hs</text>
            <rect x="30" y="574" width="${W - 60}" height="74" rx="18" fill="${PALETA.ambar}"/>
            <text x="${W / 2}" y="617" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="17" fill="${PALETA.primarioOscuro}">tienda.lamdaser.com/tienda/kiosco-avenida</text>
          </g>
        `;
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" shape-rendering="geometricPrecision">
  ${body}
  <rect x="36" y="${H - 46}" width="${W - 72}" height="6" rx="3" fill="rgba(200, 125, 40, 0.25)"/>
  <rect x="36" y="${H - 46}" width="${progW}" height="6" rx="3" fill="${PALETA.ocre}"/>
</svg>`;
}

async function generarVideoPromocionalMp4(outMp4Path) {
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
                const svg = buildVideoFrameSvg(f, TOTAL_FRAMES, W, H);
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

    const isotipoSvg = buildIsotipoSvg(512, 512);
    const faviconSvg = buildIsotipoSvg(512, 512);
    const horizontalSvg = buildLogoHorizontalSvg();
    const fajaSvg = buildLogoFajaSvg();
    const cuadradoSvg = buildLogoCuadradoSvg();
    const termicoSvg = buildLogoTermicoSvg();
    const ogShareSvg = buildOgShareSvg();

    fs.writeFileSync(path.join(OUT_IMG_DIR, 'isotipo.svg'), isotipoSvg);
    fs.writeFileSync(path.join(OUT_IMG_DIR, 'favicon.svg'), faviconSvg);
    fs.writeFileSync(path.join(OUT_IMG_DIR, 'logo-horizontal.svg'), horizontalSvg);
    fs.writeFileSync(path.join(OUT_IMG_DIR, 'logo-faja.svg'), fajaSvg);
    fs.writeFileSync(path.join(OUT_IMG_DIR, 'logo-cuadrado.svg'), cuadradoSvg);

    await svgToPngFile(isotipoSvg, path.join(OUT_IMG_DIR, 'isotipo.png'), { width: 512, height: 512 });
    await svgToPngFile(isotipoSvg, path.join(OUT_IMG_DIR, 'favicon-32.png'), { width: 32, height: 32 });
    await svgToPngFile(isotipoSvg, path.join(OUT_IMG_DIR, 'apple-touch-icon.png'), { width: 180, height: 180, flattenBg: PALETA.fondo });
    await svgToPngFile(isotipoSvg, path.join(OUT_IMG_DIR, 'icon-192.png'), { width: 192, height: 192, flattenBg: PALETA.fondo });
    await svgToPngFile(isotipoSvg, path.join(OUT_IMG_DIR, 'icon-512.png'), { width: 512, height: 512, flattenBg: PALETA.fondo });

    await svgToPngFile(horizontalSvg, path.join(OUT_IMG_DIR, 'logo-horizontal.png'), { width: 1200, height: 320 });
    await svgToPngFile(fajaSvg, path.join(OUT_IMG_DIR, 'logo-principal.png'), { width: 1200, height: 578 });
    await svgToPngFile(cuadradoSvg, path.join(OUT_IMG_DIR, 'logo-cuadrado.png'), { width: 1024, height: 1024, flattenBg: PALETA.fondo });
    await svgToPngFile(termicoSvg, path.join(OUT_IMG_DIR, 'logo-termico-bn.png'), { width: 614, height: 128, flattenBg: '#FFFFFF' });
    await svgToPngFile(ogShareSvg, path.join(OUT_IMG_DIR, 'og-share.png'), { width: 1200, height: 630, flattenBg: PALETA.primario });

    const forceVideo = process.argv.includes('--force-video');
    if (fs.existsSync(OUT_VIDEO_PATH) && !forceVideo) {
        console.log(`ℹ️ [ASSETS-KIOSCO-AVENIDA] Video master ya existe y se preserva intacto: ${OUT_VIDEO_PATH} (pasá --force-video para regenerarlo).`);
    } else {
        await generarVideoPromocionalMp4(OUT_VIDEO_PATH);
    }

    const imgs = fs.readdirSync(OUT_IMG_DIR).sort().map(f => ({
        file: f,
        bytes: fs.statSync(path.join(OUT_IMG_DIR, f)).size
    }));
    const vidBytes = fs.statSync(OUT_VIDEO_PATH).size;
    console.log(JSON.stringify({ ok: true, imgDir: OUT_IMG_DIR, imgs, videoPath: OUT_VIDEO_PATH, videoBytes: vidBytes }, null, 2));
}

if (require.main === module) {
    main().catch(err => {
        console.error('❌ [ASSETS-KIOSCO-AVENIDA] Error:', err);
        process.exit(1);
    });
}

module.exports = { PALETA };
