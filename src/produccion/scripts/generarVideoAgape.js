'use strict';

/**
 * Generador HD 9:16 del Video de Bienvenida de Ágape (Mudo `-an` para editar audio)
 * -----------------------------------------------------------------------------------
 * Specs: 720x1280 · 30 fps · 15.0 s (450 frames) · H.264 High yuv420p · -an (sin audio)
 * Motor: Chromium local (Puppeteer) + fotos editoriales + identidad Ágape + ffmpeg-static
 * Destino principal requerido:
 *   data/nodos-fotos/videos-bienvenida/agape/agape-bienvenida-mudo.mp4
 * Espejo opcional de proyecto:
 *   src/produccion/assets/videos/agape-bienvenida-mudo.mp4
 *
 * Flags CLI:
 *   --keyframes-only       Solo guarda 5 PNGs clave (1.2s, 2.6s, 5.2s, 9.2s, 13.4s) para QA rápido
 *   --save-keyframes=<dir> Carpeta donde guardar PNGs clave (combinable con render completo)
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');

const ROOT_DIR = path.resolve(__dirname, '..', '..', '..');
const IMG_NODOS_DIR = path.join(ROOT_DIR, 'src', 'produccion', 'img', 'nodos', 'agape');
const SRC_FOTOS_DIR = path.join(ROOT_DIR, 'src', 'produccion', 'assets', 'videos', 'agape-src');
const OUT_VIDEO_INGEST_DIR = path.join(ROOT_DIR, 'data', 'nodos-fotos', 'videos-bienvenida', 'agape');
const OUT_VIDEO_MUDO_PATH = path.join(OUT_VIDEO_INGEST_DIR, 'agape-bienvenida-mudo.mp4');
const OUT_VIDEO_MIRROR_PATH = path.join(ROOT_DIR, 'src', 'produccion', 'assets', 'videos', 'agape-bienvenida-mudo.mp4');

const VIDEO_W = 720;
const VIDEO_H = 1280;
const FPS = 30;
const DURATION_SEC = 15.0;
const TOTAL_FRAMES = Math.round(FPS * DURATION_SEC); // 450 frames

const KEYFRAME_TIMES_SEC = [
    { file: 'kf_01_intro_1_2s.png', t: 1.2 },
    { file: 'kf_02_poster_2_6s.png', t: 2.6 },
    { file: 'kf_03_productos_5_2s.png', t: 5.2 },
    { file: 'kf_04_retiro_berisso_9_2s.png', t: 9.2 },
    { file: 'kf_05_cierre_cta_13_4s.png', t: 13.4 }
];

function leerArchivoComoDataUri(absPath, mimeType) {
    if (!fs.existsSync(absPath)) {
        throw new Error(`Falta archivo requerido para generar video de Ágape: ${absPath}`);
    }
    const buf = fs.readFileSync(absPath);
    return `data:${mimeType};base64,${buf.toString('base64')}`;
}

function leerSvgLimpio(absPath) {
    if (!fs.existsSync(absPath)) {
        throw new Error(`Falta SVG requerido de Ágape: ${absPath}`);
    }
    return fs.readFileSync(absPath, 'utf8')
        .replace(/<\?xml[\s\S]*?\?>/gi, '')
        .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
        .replace(/<metadata[^>]*\/>/gi, '')
        .replace(/<metadata[^>]*>[\s\S]*?<\/metadata>/gi, '')
        .trim();
}

function convertirSvgAColor(svgRaw, colorHex) {
    return String(svgRaw || '')
        .replace(/fill="#[0-9a-fA-F]{3,8}"/gi, `fill="${colorHex}"`)
        .replace(/stroke="#[0-9a-fA-F]{3,8}"/gi, `stroke="${colorHex}"`);
}

function construirHtmlEscena({
    horizontalSvg,
    horizontalCremaSvg,
    horizontalTermicoSvg,
    isotipoSvg,
    isotipoSalviaSvg,
    fotoProductosUri,
    fotoRetiroUri
}) {
    return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; -webkit-font-smoothing: antialiased; }
  html, body {
    width: ${VIDEO_W}px;
    height: ${VIDEO_H}px;
    overflow: hidden;
    background: #F9EBE0;
    font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif;
    color: #373435;
  }
  #stage {
    position: relative;
    width: ${VIDEO_W}px;
    height: ${VIDEO_H}px;
    overflow: hidden;
    background: #F9EBE0;
  }
  .scene {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    opacity: 0;
    pointer-events: none;
  }

  /* ===================== ESCENA 1: IDENTIDAD ÁGAPE ===================== */
  #scene1 {
    background:
      radial-gradient(circle at 18% 16%, rgba(116, 149, 138, 0.22), transparent 46%),
      radial-gradient(circle at 84% 84%, rgba(181, 116, 66, 0.14), transparent 48%),
      linear-gradient(165deg, #FFFDFB 0%, #F9EBE0 55%, #EFE0D2 100%);
  }
  .s1-bokeh-photo {
    position: absolute;
    inset: -24px;
    background-image: url('${fotoProductosUri}');
    background-size: cover;
    background-position: center;
    opacity: 0.14;
    filter: blur(11px) saturate(1.05);
    transform: scale(1.06);
  }
  .s1-frame {
    position: absolute;
    inset: 28px;
    border-radius: 36px;
    border: 2px solid rgba(116, 149, 138, 0.30);
    pointer-events: none;
    z-index: 1;
  }
  .s1-wm {
    position: absolute;
    right: -70px;
    bottom: -40px;
    width: 390px;
    opacity: 0.08;
    z-index: 1;
  }
  .s1-wm svg { width: 100%; height: auto; display: block; }
  .s1-content {
    position: relative;
    z-index: 2;
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 72px 54px 96px;
    text-align: center;
  }
  .s1-badge {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    padding: 12px 26px;
    border-radius: 999px;
    background: #74958A;
    color: #FFFFFF;
    font-size: 20px;
    font-weight: 800;
    letter-spacing: 0.16em;
    box-shadow: 0 12px 28px rgba(55, 52, 53, 0.12);
    margin-bottom: 42px;
  }
  .s1-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #F9EBE0;
  }
  .s1-logo-wrap {
    width: 500px;
    margin-bottom: 26px;
    filter: drop-shadow(0 10px 22px rgba(55, 52, 53, 0.08));
  }
  .s1-logo-wrap svg { width: 100%; height: auto; display: block; }
  .s1-rule {
    width: 156px;
    height: 6px;
    border-radius: 999px;
    background: linear-gradient(90deg, #74958A 0%, #B57442 100%);
    margin-bottom: 30px;
  }
  .s1-headline {
    font-size: 40px;
    line-height: 1.22;
    font-weight: 800;
    color: #373435;
    letter-spacing: -0.02em;
    margin-bottom: 36px;
    max-width: 560px;
  }
  .s1-pill-cats {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 18px 34px;
    border-radius: 22px;
    background: #FFFDFB;
    border: 2px solid #E3D4C7;
    color: #5B7A70;
    font-size: 23px;
    font-weight: 800;
    box-shadow: 0 16px 34px rgba(55, 52, 53, 0.08);
  }

  /* ===================== ESCENA 2: CALIDAD Y FRESCURA ===================== */
  #scene2 { background: #2D2A2B; }
  .photo-stage {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    transform-origin: center center;
  }
  .photo-stage img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .scrim-top-soft {
    position: absolute;
    left: 0; right: 0; top: 0; height: 290px;
    background: linear-gradient(180deg, rgba(40, 36, 37, 0.56) 0%, rgba(40, 36, 37, 0.16) 62%, transparent 100%);
  }
  .scrim-bottom-rich {
    position: absolute;
    left: 0; right: 0; bottom: 0; height: 615px;
    background: linear-gradient(0deg, rgba(39, 36, 37, 0.95) 0%, rgba(55, 52, 53, 0.84) 56%, rgba(55, 52, 53, 0.25) 85%, transparent 100%);
  }
  .s2-top-brand {
    position: absolute;
    top: 48px;
    left: 42px;
    display: inline-flex;
    align-items: center;
    padding: 12px 22px;
    border-radius: 18px;
    background: rgba(249, 235, 224, 0.94);
    border: 1.5px solid #E3D4C7;
    box-shadow: 0 12px 28px rgba(0, 0, 0, 0.20);
    z-index: 3;
  }
  .s2-top-brand svg { width: 172px; height: auto; display: block; }
  .s2-bottom {
    position: absolute;
    left: 40px;
    right: 40px;
    bottom: 66px;
    z-index: 3;
  }
  .kicker-sage {
    display: inline-block;
    font-size: 18px;
    font-weight: 800;
    letter-spacing: 0.14em;
    color: #B9D4CA;
    text-transform: uppercase;
    margin-bottom: 10px;
  }
  .display-white {
    font-size: 40px;
    line-height: 1.15;
    font-weight: 800;
    color: #FFFFFF;
    letter-spacing: -0.02em;
    text-shadow: 0 4px 18px rgba(0, 0, 0, 0.35);
    margin-bottom: 24px;
  }
  .chips-stack {
    display: flex;
    flex-direction: column;
    gap: 13px;
  }
  .chip-row {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 16px 22px;
    border-radius: 18px;
    background: rgba(249, 235, 224, 0.14);
    border: 1.5px solid rgba(249, 235, 224, 0.28);
    backdrop-filter: blur(8px);
    box-shadow: 0 10px 24px rgba(15, 12, 13, 0.22);
  }
  .chip-accent {
    width: 8px;
    height: 30px;
    border-radius: 999px;
    flex-shrink: 0;
  }
  .chip-text {
    font-size: 23px;
    font-weight: 700;
    color: #FFFFFF;
    letter-spacing: -0.01em;
  }

  /* ===================== ESCENA 3: RETIRO EN BERISSO ===================== */
  #scene3 { background: #373435; }
  .s3-scrim-top {
    position: absolute;
    left: 0; right: 0; top: 0; height: 420px;
    background: linear-gradient(180deg, rgba(44, 41, 42, 0.88) 0%, rgba(55, 52, 53, 0.56) 62%, transparent 100%);
    z-index: 2;
  }
  .s3-scrim-bottom {
    position: absolute;
    left: 0; right: 0; bottom: 0; height: 420px;
    background: linear-gradient(0deg, rgba(44, 41, 42, 0.96) 0%, rgba(55, 52, 53, 0.80) 64%, transparent 100%);
    z-index: 2;
  }
  /* Etiqueta térmica realista pegada sobre la bolsa papel madera */
  .kraft-thermal-sticker {
    position: absolute;
    left: 34%;
    top: 56%;
    width: 28%;
    padding: 10px 12px 10px;
    border-radius: 6px;
    background: linear-gradient(155deg, #FBF9F4 0%, #F4EFE4 58%, #EAE3D6 100%);
    box-shadow:
      0 4px 12px rgba(32, 24, 18, 0.24),
      0 1px 0 rgba(255, 255, 255, 0.70) inset;
    border: 1px solid rgba(90, 74, 56, 0.22);
    transform: rotate(-1.2deg);
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
  }
  .kraft-thermal-logo {
    width: 100%;
    padding: 2px 6px 5px;
  }
  .kraft-thermal-logo svg {
    width: 100%;
    height: auto;
    display: block;
  }
  .kraft-thermal-line {
    width: 100%;
    height: 1.5px;
    background: #373435;
    opacity: 0.72;
    margin: 4px 0 6px;
  }
  .kraft-thermal-sub {
    font-size: 11px;
    font-weight: 800;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #373435;
    line-height: 1.25;
  }
  .kraft-thermal-zone {
    font-size: 10px;
    font-weight: 700;
    color: #5B7A70;
    margin-top: 2px;
    letter-spacing: 0.04em;
  }
  .s3-top {
    position: absolute;
    top: 50px;
    left: 40px;
    right: 40px;
    z-index: 4;
  }
  .badge-salvia {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    padding: 11px 22px;
    border-radius: 999px;
    background: #74958A;
    color: #FFFFFF;
    font-size: 17px;
    font-weight: 800;
    letter-spacing: 0.11em;
    box-shadow: 0 10px 24px rgba(0, 0, 0, 0.22);
    margin-bottom: 18px;
  }
  .s3-headline {
    font-size: 40px;
    line-height: 1.14;
    font-weight: 800;
    color: #FFFFFF;
    letter-spacing: -0.02em;
    text-shadow: 0 4px 18px rgba(0, 0, 0, 0.40);
  }
  .s3-bottom-card {
    position: absolute;
    left: 36px;
    right: 36px;
    bottom: 60px;
    z-index: 4;
    padding: 22px 24px;
    border-radius: 24px;
    background: rgba(45, 42, 43, 0.90);
    border: 1.5px solid rgba(249, 235, 224, 0.28);
    backdrop-filter: blur(10px);
    box-shadow: 0 20px 44px rgba(0, 0, 0, 0.36);
    display: flex;
    align-items: center;
    gap: 18px;
  }
  .pin-orb {
    position: relative;
    width: 66px;
    height: 66px;
    border-radius: 20px;
    background: linear-gradient(135deg, #74958A 0%, #B57442 100%);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    box-shadow: 0 10px 24px rgba(0, 0, 0, 0.30);
  }
  .pin-ring {
    position: absolute;
    inset: -8px;
    border-radius: 26px;
    border: 2.5px solid rgba(249, 235, 224, 0.55);
  }
  .s3-card-title {
    font-size: 24px;
    line-height: 1.24;
    font-weight: 800;
    color: #F9EBE0;
    margin-bottom: 6px;
  }
  .s3-card-sub {
    font-size: 18px;
    line-height: 1.35;
    font-weight: 600;
    color: #DCE8E3;
  }

  /* ===================== ESCENA 4: CIERRE CTA ===================== */
  #scene4 {
    background:
      radial-gradient(circle at 80% 18%, rgba(181, 116, 66, 0.28), transparent 48%),
      radial-gradient(circle at 18% 82%, rgba(249, 235, 224, 0.14), transparent 50%),
      linear-gradient(160deg, #4B665D 0%, #74958A 55%, #5B7A70 100%);
  }
  .s4-watermark {
    position: absolute;
    right: -100px;
    top: -60px;
    width: 430px;
    height: 430px;
    opacity: 0.10;
    pointer-events: none;
  }
  .s4-watermark svg { width: 100%; height: 100%; }
  .s4-content {
    position: relative;
    z-index: 3;
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 72px 48px 96px;
    text-align: center;
  }
  .s4-medallion {
    width: 172px;
    height: 172px;
    border-radius: 42px;
    background: #F9EBE0;
    border: 3px solid rgba(255, 255, 255, 0.45);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 28px;
    box-shadow: 0 24px 48px rgba(34, 44, 40, 0.30);
    margin-bottom: 38px;
  }
  .s4-medallion svg { width: 100%; height: 100%; display: block; }
  .s4-kicker {
    font-size: 21px;
    font-weight: 800;
    letter-spacing: 0.16em;
    color: #F9EBE0;
    margin-bottom: 24px;
  }
  .s4-white-logo {
    width: 440px;
    margin-bottom: 30px;
    filter: drop-shadow(0 10px 22px rgba(25, 34, 30, 0.25));
  }
  .s4-white-logo svg { width: 100%; height: auto; display: block; }
  .s4-steps {
    font-size: 24px;
    line-height: 1.42;
    font-weight: 700;
    color: #FFFDFB;
    max-width: 560px;
    margin-bottom: 42px;
  }
  .s4-cta {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 22px 44px;
    border-radius: 24px;
    background: #F9EBE0;
    color: #373435;
    font-size: 28px;
    font-weight: 800;
    letter-spacing: -0.01em;
    border: 2px solid rgba(181, 116, 66, 0.45);
    box-shadow: 0 18px 38px rgba(25, 34, 30, 0.28);
  }

  /* ===================== BARRA DE PROGRESO ===================== */
  .progress-track {
    position: absolute;
    left: 42px;
    right: 42px;
    bottom: 28px;
    height: 7px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.24);
    z-index: 20;
    overflow: hidden;
  }
  .progress-fill {
    height: 100%;
    width: 0%;
    border-radius: 999px;
    background: linear-gradient(90deg, #74958A 0%, #B57442 100%);
  }
</style>
</head>
<body>
<div id="stage">
  <!-- ESCENA 1 -->
  <section id="scene1" class="scene">
    <div class="s1-bokeh-photo"></div>
    <div class="s1-frame"></div>
    <div class="s1-wm">${isotipoSalviaSvg}</div>
    <div class="s1-content">
      <div id="s1-badge" class="s1-badge"><span class="s1-dot"></span>BERISSO</div>
      <div id="s1-logo" class="s1-logo-wrap">${horizontalSvg}</div>
      <div id="s1-rule" class="s1-rule"></div>
      <div id="s1-headline" class="s1-headline">Frutos secos<br />Un emprendimiento familiar</div>
      <div id="s1-cats" class="s1-pill-cats">Almendras · Nueces · Pistachos · Granolas</div>
    </div>
  </section>

  <!-- ESCENA 2 -->
  <section id="scene2" class="scene">
    <div id="s2-photo" class="photo-stage">
      <img src="${fotoProductosUri}" alt="" />
    </div>
    <div class="scrim-top-soft"></div>
    <div class="scrim-bottom-rich"></div>
    <div id="s2-top" class="s2-top-brand">${horizontalSvg}</div>
    <div class="s2-bottom">
      <div id="s2-kicker" class="kicker-sage">CALIDAD Y FRESCURA DE CASA</div>
      <div id="s2-title" class="display-white">Seleccionados con dedicación y listos para vos</div>
      <div class="chips-stack">
        <div id="s2-c1" class="chip-row"><span class="chip-accent" style="background:#74958A;"></span><span class="chip-text">Frutos secos seleccionados</span></div>
        <div id="s2-c2" class="chip-row"><span class="chip-accent" style="background:#B57442;"></span><span class="chip-text">Fraccionados frescos cada semana</span></div>
        <div id="s2-c3" class="chip-row"><span class="chip-accent" style="background:#F9EBE0;"></span><span class="chip-text">Elegís directo desde tu celular</span></div>
      </div>
    </div>
  </section>

  <!-- ESCENA 3 -->
  <section id="scene3" class="scene">
    <div id="s3-photo" class="photo-stage">
      <img src="${fotoRetiroUri}" alt="" />
      <div id="s3-sticker" class="kraft-thermal-sticker">
        <div class="kraft-thermal-logo">${horizontalTermicoSvg}</div>
        <div class="kraft-thermal-line"></div>
        <div class="kraft-thermal-sub">Retiro en Berisso</div>
        <div class="kraft-thermal-zone">Gral. Paz e/ 26 y 27</div>
      </div>
    </div>
    <div class="s3-scrim-top"></div>
    <div class="s3-scrim-bottom"></div>
    <div id="s3-top" class="s3-top">
      <div class="badge-salvia">✓ RETIRO SIN CARGO EN BERISSO</div>
      <div class="s3-headline">Retirás fácil y cerca en<br />Calle Gral. Paz e/ 26 y 27</div>
    </div>
    <div id="s3-card" class="s3-bottom-card">
      <div class="pin-orb">
        <div id="s3-pin-ring" class="pin-ring"></div>
        <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
          <circle cx="12" cy="10" r="3"></circle>
        </svg>
      </div>
      <div>
        <div class="s3-card-title">Cerramos miércoles 9 hs<br />Retirás desde el jueves</div>
        <div class="s3-card-sub">Abonás fácil por transferencia · Seguimiento desde tu celu</div>
      </div>
    </div>
  </section>

  <!-- ESCENA 4 -->
  <section id="scene4" class="scene">
    <div id="s4-wm" class="s4-watermark">${isotipoSvg}</div>
    <div class="s4-content">
      <div id="s4-med" class="s4-medallion">${isotipoSvg}</div>
      <div id="s4-kick" class="s4-kicker">UN EMPRENDIMIENTO FAMILIAR · BERISSO</div>
      <div id="s4-logo" class="s4-white-logo">${horizontalCremaSvg}</div>
      <div id="s4-steps" class="s4-steps">Elegís tus frutos secos · Abonás por transferencia<br />Retirás sin cargo desde el jueves</div>
      <div id="s4-cta" class="s4-cta">Hacé tu pedido ahora</div>
    </div>
  </section>

  <div class="progress-track">
    <div id="prog-fill" class="progress-fill"></div>
  </div>
</div>

<script>
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const easeOut = (v) => 1 - Math.pow(1 - clamp01(v), 3);
  const smoothWindow = (t, start, end, fadeIn = 0.35, fadeOut = 0.35) => {
    if (t < start || t > end) return 0;
    const inP = fadeIn > 0 ? clamp01((t - start) / fadeIn) : 1;
    const outP = fadeOut > 0 ? clamp01((end - t) / fadeOut) : 1;
    return Math.min(inP, outP);
  };

  window.renderFrame = function (t) {
    const progPct = clamp01(t / ${DURATION_SEC}) * 100;
    document.getElementById('prog-fill').style.width = progPct.toFixed(2) + '%';

    // Escena 1: 0.0 -> 3.35
    const op1 = t < 3.0 ? 1 : clamp01((3.35 - t) / 0.35);
    const el1 = document.getElementById('scene1');
    el1.style.opacity = op1.toFixed(3);
    if (op1 > 0) {
      const pLogo = easeOut(t / 0.85);
      const pText = easeOut((t - 0.55) / 0.70);
      const pCats = easeOut((t - 0.90) / 0.65);
      const s1Badge = document.getElementById('s1-badge');
      const s1Logo = document.getElementById('s1-logo');
      const s1Rule = document.getElementById('s1-rule');
      const s1Head = document.getElementById('s1-headline');
      const s1Cats = document.getElementById('s1-cats');
      s1Badge.style.opacity = pLogo.toFixed(3);
      s1Badge.style.transform = 'translateY(' + ((1 - pLogo) * 18).toFixed(1) + 'px)';
      s1Logo.style.opacity = pLogo.toFixed(3);
      s1Logo.style.transform = 'scale(' + (0.88 + 0.12 * pLogo).toFixed(4) + ')';
      s1Rule.style.opacity = pText.toFixed(3);
      s1Rule.style.transform = 'scaleX(' + (0.3 + 0.7 * pText).toFixed(4) + ')';
      s1Head.style.opacity = pText.toFixed(3);
      s1Head.style.transform = 'translateY(' + ((1 - pText) * 20).toFixed(1) + 'px)';
      s1Cats.style.opacity = pCats.toFixed(3);
      s1Cats.style.transform = 'translateY(' + ((1 - pCats) * 20).toFixed(1) + 'px)';
    }

    // Escena 2: 3.00 -> 6.95
    const op2 = smoothWindow(t, 3.00, 6.95, 0.35, 0.35);
    const el2 = document.getElementById('scene2');
    el2.style.opacity = op2.toFixed(3);
    if (op2 > 0) {
      const lt = Math.max(0, t - 3.00);
      const kb2 = 1.00 + 0.08 * clamp01(lt / 3.95);
      document.getElementById('s2-photo').style.transform = 'scale(' + kb2.toFixed(4) + ')';
      const pTop = easeOut(lt / 0.55);
      const pTitle = easeOut((lt - 0.25) / 0.55);
      const pC1 = easeOut((lt - 0.55) / 0.50);
      const pC2 = easeOut((lt - 0.85) / 0.50);
      const pC3 = easeOut((lt - 1.15) / 0.50);
      document.getElementById('s2-top').style.opacity = pTop.toFixed(3);
      document.getElementById('s2-kicker').style.opacity = pTitle.toFixed(3);
      document.getElementById('s2-title').style.opacity = pTitle.toFixed(3);
      document.getElementById('s2-title').style.transform = 'translateY(' + ((1 - pTitle) * 22).toFixed(1) + 'px)';
      [ ['s2-c1', pC1], ['s2-c2', pC2], ['s2-c3', pC3] ].forEach(([id, p]) => {
        const node = document.getElementById(id);
        node.style.opacity = p.toFixed(3);
        node.style.transform = 'translateY(' + ((1 - p) * 24).toFixed(1) + 'px)';
      });
    }

    // Escena 3: 6.60 -> 11.55
    const op3 = smoothWindow(t, 6.60, 11.55, 0.35, 0.35);
    const el3 = document.getElementById('scene3');
    el3.style.opacity = op3.toFixed(3);
    if (op3 > 0) {
      const lt = Math.max(0, t - 6.60);
      const kb3 = 1.01 + 0.06 * clamp01(lt / 4.95);
      document.getElementById('s3-photo').style.transform = 'scale(' + kb3.toFixed(4) + ')';
      const pTop = easeOut((lt - 0.10) / 0.55);
      const pSticker = easeOut((lt - 0.35) / 0.50);
      const pCard = easeOut((lt - 0.55) / 0.60);
      const s3Top = document.getElementById('s3-top');
      const s3Sticker = document.getElementById('s3-sticker');
      const s3Card = document.getElementById('s3-card');
      s3Top.style.opacity = pTop.toFixed(3);
      s3Top.style.transform = 'translateY(' + ((1 - pTop) * 20).toFixed(1) + 'px)';
      s3Sticker.style.opacity = (0.88 + 0.12 * pSticker).toFixed(3);
      s3Card.style.opacity = pCard.toFixed(3);
      s3Card.style.transform = 'translateY(' + ((1 - pCard) * 26).toFixed(1) + 'px)';
      const pulse = (lt * 1.1) % 1;
      const ring = document.getElementById('s3-pin-ring');
      ring.style.transform = 'scale(' + (1 + 0.28 * pulse).toFixed(3) + ')';
      ring.style.opacity = (0.75 * (1 - pulse)).toFixed(3);
    }

    // Escena 4: 11.20 -> 15.00
    const op4 = t >= 11.20 ? clamp01((t - 11.20) / 0.35) : 0;
    const el4 = document.getElementById('scene4');
    el4.style.opacity = op4.toFixed(3);
    if (op4 > 0) {
      const lt = Math.max(0, t - 11.20);
      const p1 = easeOut(lt / 0.60);
      const p2 = easeOut((lt - 0.30) / 0.60);
      const p3 = easeOut((lt - 0.65) / 0.60);
      document.getElementById('s4-wm').style.transform = 'rotate(' + (lt * 4).toFixed(2) + 'deg)';
      const med = document.getElementById('s4-med');
      med.style.opacity = p1.toFixed(3);
      med.style.transform = 'scale(' + (0.86 + 0.14 * p1).toFixed(4) + ')';
      document.getElementById('s4-kick').style.opacity = p2.toFixed(3);
      const l4 = document.getElementById('s4-logo');
      l4.style.opacity = p2.toFixed(3);
      l4.style.transform = 'translateY(' + ((1 - p2) * 18).toFixed(1) + 'px)';
      const st4 = document.getElementById('s4-steps');
      st4.style.opacity = p3.toFixed(3);
      const cta = document.getElementById('s4-cta');
      cta.style.opacity = p3.toFixed(3);
      const ctaPulse = 1 + 0.025 * Math.sin(lt * 3.5);
      cta.style.transform = 'translateY(' + ((1 - p3) * 20).toFixed(1) + 'px) scale(' + ctaPulse.toFixed(4) + ')';
    }
  };
</script>
</body>
</html>`;
}

async function generarVideoAgapeMudo({
    outMp4Path = OUT_VIDEO_MUDO_PATH,
    mirrorMp4Path = OUT_VIDEO_MIRROR_PATH,
    keyframesOnly = false,
    saveKeyframesDir = null
} = {}) {
    const ffmpeg = require('ffmpeg-static');
    if (!keyframesOnly && (!ffmpeg || !fs.existsSync(ffmpeg))) {
        throw new Error('Binario ffmpeg-static no disponible para generar el MP4.');
    }

    const horizontalSvg = leerSvgLimpio(path.join(IMG_NODOS_DIR, 'logo-horizontal.svg'));
    const isotipoSvg = leerSvgLimpio(path.join(IMG_NODOS_DIR, 'isotipo.svg'));
    const horizontalCremaSvg = convertirSvgAColor(horizontalSvg, '#F9EBE0');
    const horizontalTermicoSvg = convertirSvgAColor(horizontalSvg, '#1B191A');
    const isotipoSalviaSvg = convertirSvgAColor(isotipoSvg, '#74958A');

    const fotoProductosUri = leerArchivoComoDataUri(path.join(SRC_FOTOS_DIR, 'escena2-productos.jpg'), 'image/jpeg');
    const fotoRetiroUri = leerArchivoComoDataUri(path.join(SRC_FOTOS_DIR, 'escena3-retiro-berisso.jpg'), 'image/jpeg');

    const html = construirHtmlEscena({
        horizontalSvg,
        horizontalCremaSvg,
        horizontalTermicoSvg,
        isotipoSvg,
        isotipoSalviaSvg,
        fotoProductosUri,
        fotoRetiroUri
    });

    const browser = await puppeteer.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    });

    try {
        const page = await browser.newPage();
        await page.setViewport({ width: VIDEO_W, height: VIDEO_H, deviceScaleFactor: 1 });
        await page.setContent(html, { waitUntil: 'load' });

        if (saveKeyframesDir) {
            fs.mkdirSync(saveKeyframesDir, { recursive: true });
            for (const kf of KEYFRAME_TIMES_SEC) {
                await page.evaluate((tSec) => window.renderFrame(tSec), kf.t);
                const shotPath = path.join(saveKeyframesDir, kf.file);
                await page.screenshot({ path: shotPath, type: 'png' });
            }
            console.log(`📸 [VIDEO-AGAPE] ${KEYFRAME_TIMES_SEC.length} keyframes guardados en ${saveKeyframesDir}`);
        }

        if (keyframesOnly) {
            return { ok: true, keyframesOnly: true, saveKeyframesDir };
        }

        fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });
        const tmpMp4Path = outMp4Path + '.tmp.mp4';
        if (fs.existsSync(tmpMp4Path)) fs.unlinkSync(tmpMp4Path);

        const ffArgs = [
            '-y',
            '-f', 'image2pipe',
            '-vcodec', 'png',
            '-framerate', String(FPS),
            '-i', 'pipe:0',
            '-an',
            '-c:v', 'libx264',
            '-preset', 'medium',
            '-profile:v', 'high',
            '-level', '4.1',
            '-pix_fmt', 'yuv420p',
            '-crf', '18',
            '-maxrate', '2400k',
            '-bufsize', '4800k',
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
                    return reject(new Error(`ffmpeg salió con código ${code}: ${stderr.slice(-600)}`));
                }
                resolve();
            });

            (async () => {
                for (let f = 0; f < TOTAL_FRAMES; f++) {
                    const tSec = f / FPS;
                    await page.evaluate((t) => window.renderFrame(t), tSec);
                    const pngBuf = await page.screenshot({ type: 'png' });
                    if (!proc.stdin.write(pngBuf)) {
                        await new Promise(res => proc.stdin.once('drain', res));
                    }
                    if ((f + 1) % 90 === 0) {
                        console.log(`🎬 [VIDEO-AGAPE] Renderizado ${f + 1}/${TOTAL_FRAMES} frames...`);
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

        if (mirrorMp4Path && mirrorMp4Path !== outMp4Path) {
            fs.mkdirSync(path.dirname(mirrorMp4Path), { recursive: true });
            fs.copyFileSync(outMp4Path, mirrorMp4Path);
        }

        const bytes = fs.statSync(outMp4Path).size;
        console.log(`✅ [VIDEO-AGAPE] MP4 mudo HD (${VIDEO_W}x${VIDEO_H}, ${FPS}fps, ${DURATION_SEC}s, -an) generado: ${outMp4Path} (${(bytes / (1024 * 1024)).toFixed(2)} MB)`);
        return { ok: true, outMp4Path, mirrorMp4Path, bytes, width: VIDEO_W, height: VIDEO_H, fps: FPS, durationSec: DURATION_SEC };
    } finally {
        await browser.close().catch(() => {});
    }
}

if (require.main === module) {
    const argv = process.argv.slice(2);
    const keyframesOnly = argv.includes('--keyframes-only');
    const dirArg = argv.find(a => a.startsWith('--save-keyframes='));
    const defaultQaDir = 'C:\\Users\\Martin\\.gemini\\antigravity\\brain\\6687bc0f-2ed5-43cd-9832-d27843696a0d\\scratch\\agape_video_qa';
    const saveKeyframesDir = dirArg
        ? dirArg.slice('--save-keyframes='.length).trim()
        : (keyframesOnly ? defaultQaDir : null);

    generarVideoAgapeMudo({
        outMp4Path: OUT_VIDEO_MUDO_PATH,
        mirrorMp4Path: OUT_VIDEO_MIRROR_PATH,
        keyframesOnly,
        saveKeyframesDir
    }).catch(err => {
        console.error('❌ [VIDEO-AGAPE] Error:', err);
        process.exit(1);
    });
}

module.exports = {
    generarVideoAgapeMudo,
    OUT_VIDEO_MUDO_PATH,
    OUT_VIDEO_MIRROR_PATH
};
