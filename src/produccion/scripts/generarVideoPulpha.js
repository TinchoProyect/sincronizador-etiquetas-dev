'use strict';

/**
 * Generador HD 9:16 del Video de Bienvenida de Pulpha (Mudo `-an` para CapCut)
 * -----------------------------------------------------------------------------
 * Specs: 720x1280 · 30 fps · 15.0 s (450 frames) · H.264 High yuv420p · -an (sin audio)
 * Motor: Chromium local (Puppeteer) + composición híbrida con fotos editoriales + ffmpeg-static
 * Salida principal:
 *   src/produccion/assets/videos/pulpha-bienvenida-mudo.mp4
 *
 * Flags CLI:
 *   --keyframes-only       Solo guarda 5 PNGs clave (1.2s, 2.6s, 5.2s, 9.2s, 13.4s) para QA rápido
 *   --save-keyframes=<dir> Carpeta donde guardar PNGs clave (también combinable con render completo)
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');

const ROOT_DIR = path.resolve(__dirname, '..', '..', '..');
const IMG_NODOS_DIR = path.join(ROOT_DIR, 'src', 'produccion', 'img', 'nodos', 'pulpha');
const SRC_FOTOS_DIR = path.join(ROOT_DIR, 'src', 'produccion', 'assets', 'videos', 'pulpha-src');
const OUT_VIDEO_DIR = path.join(ROOT_DIR, 'src', 'produccion', 'assets', 'videos');
const OUT_VIDEO_MUDO_PATH = path.join(OUT_VIDEO_DIR, 'pulpha-bienvenida-mudo.mp4');

const VIDEO_W = 720;
const VIDEO_H = 1280;
const FPS = 30;
const DURATION_SEC = 15.0;
const TOTAL_FRAMES = Math.round(FPS * DURATION_SEC); // 450 frames

const KEYFRAME_TIMES_SEC = [
    { file: 'kf_01_intro_1_2s.png', t: 1.2 },
    { file: 'kf_02_poster_2_6s.png', t: 2.6 },
    { file: 'kf_03_productos_5_2s.png', t: 5.2 },
    { file: 'kf_04_entrega_paquete_9_2s.png', t: 9.2 },
    { file: 'kf_05_cierre_cta_13_4s.png', t: 13.4 }
];

function leerArchivoComoDataUri(absPath, mimeType) {
    if (!fs.existsSync(absPath)) {
        throw new Error(`Falta archivo requerido para generar video de Pulpha: ${absPath}`);
    }
    const buf = fs.readFileSync(absPath);
    return `data:${mimeType};base64,${buf.toString('base64')}`;
}

function leerSvgLimpio(absPath) {
    if (!fs.existsSync(absPath)) {
        throw new Error(`Falta SVG requerido de Pulpha: ${absPath}`);
    }
    return fs.readFileSync(absPath, 'utf8')
        .replace(/<\?xml[\s\S]*?\?>/gi, '')
        .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
        .replace(/<metadata[^>]*\/>/gi, '')
        .replace(/<metadata[^>]*>[\s\S]*?<\/metadata>/gi, '')
        .trim();
}

function convertirLogoHorizontalBlanco(svgRaw) {
    // Mantiene vibrantes los 3 gajos coral/naranja/malva, vuelve luminoso el gajo ciruela y pasa las letras a blanco puro
    return svgRaw
        .replace(/<path fill="#6E4D8B" d="/g, '<path fill="#E7D8F2" d="')
        .replace(/fill="#6E4D8B"/gi, 'fill="#FFFFFF"');
}

function convertirLogoHorizontalTermico(svgRaw) {
    return svgRaw.replace(/fill="#[0-9a-fA-F]{3,8}"/gi, 'fill="#18131E"');
}

function construirHtmlEscena({
    principalSvg,
    horizontalSvg,
    horizontalBlancoSvg,
    horizontalTermicoSvg,
    isotipoSvg,
    fotoProductosUri,
    fotoPaqueteUri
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
    background: #FAF7FB;
    font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif;
    color: #23192D;
  }
  #stage {
    position: relative;
    width: ${VIDEO_W}px;
    height: ${VIDEO_H}px;
    overflow: hidden;
    background: #FAF7FB;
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

  /* ===================== ESCENA 1: IDENTIDAD ===================== */
  #scene1 {
    background: radial-gradient(circle at 20% 15%, rgba(237, 47, 89, 0.12), transparent 46%),
                radial-gradient(circle at 82% 84%, rgba(245, 134, 52, 0.14), transparent 48%),
                radial-gradient(circle at 50% 48%, #FFFFFF 0%, #FAF7FB 68%, #F1E8F6 100%);
  }
  .s1-bokeh-photo {
    position: absolute;
    inset: -20px;
    background-image: url('${fotoProductosUri}');
    background-size: cover;
    background-position: center;
    opacity: 0.13;
    filter: blur(12px) saturate(1.15);
    transform: scale(1.06);
  }
  .s1-gajo-corner {
    position: absolute;
    border-radius: 42px;
    opacity: 0.16;
  }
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
    background: rgba(255, 255, 255, 0.92);
    border: 2px solid #E4D9EA;
    color: #6E4D8B;
    font-size: 20px;
    font-weight: 800;
    letter-spacing: 0.14em;
    box-shadow: 0 12px 28px rgba(110, 77, 139, 0.10);
    margin-bottom: 42px;
  }
  .s1-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #ED2F59;
  }
  .s1-logo-wrap {
    width: 410px;
    margin-bottom: 28px;
    filter: drop-shadow(0 14px 28px rgba(78, 52, 102, 0.10));
  }
  .s1-logo-wrap svg { width: 100%; height: auto; display: block; }
  .s1-rule {
    width: 148px;
    height: 6px;
    border-radius: 999px;
    background: linear-gradient(90deg, #ED2F59 0%, #F58634 100%);
    margin-bottom: 30px;
  }
  .s1-headline {
    font-size: 40px;
    line-height: 1.18;
    font-weight: 800;
    color: #23192D;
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
    background: #FFFFFF;
    border: 2px solid #E4D9EA;
    color: #6E4D8B;
    font-size: 24px;
    font-weight: 800;
    box-shadow: 0 16px 36px rgba(78, 52, 102, 0.10);
  }

  /* ===================== ESCENA 2: PRODUCTO ===================== */
  #scene2 { background: #23192D; }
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
    left: 0; right: 0; top: 0; height: 320px;
    background: linear-gradient(180deg, rgba(35, 25, 45, 0.62) 0%, rgba(35, 25, 45, 0.24) 58%, transparent 100%);
  }
  .scrim-bottom-rich {
    position: absolute;
    left: 0; right: 0; bottom: 0; height: 610px;
    background: linear-gradient(0deg, rgba(30, 19, 41, 0.94) 0%, rgba(43, 27, 58, 0.84) 56%, rgba(43, 27, 58, 0.28) 84%, transparent 100%);
  }
  .s2-top-brand {
    position: absolute;
    top: 48px;
    left: 42px;
    display: inline-flex;
    align-items: center;
    padding: 13px 22px;
    border-radius: 18px;
    background: rgba(250, 247, 251, 0.93);
    box-shadow: 0 12px 28px rgba(0, 0, 0, 0.22);
    z-index: 3;
  }
  .s2-top-brand svg { width: 176px; height: auto; display: block; }
  .s2-bottom {
    position: absolute;
    left: 40px;
    right: 40px;
    bottom: 66px;
    z-index: 3;
  }
  .kicker-amber {
    display: inline-block;
    font-size: 18px;
    font-weight: 800;
    letter-spacing: 0.14em;
    color: #FDBA74;
    text-transform: uppercase;
    margin-bottom: 10px;
  }
  .display-white {
    font-size: 40px;
    line-height: 1.14;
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
    background: rgba(255, 255, 255, 0.14);
    border: 1.5px solid rgba(255, 255, 255, 0.24);
    backdrop-filter: blur(8px);
    box-shadow: 0 10px 24px rgba(15, 8, 22, 0.25);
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

  /* ===================== ESCENA 3: PAQUETE + ENTREGA ATEMPORAL ===================== */
  #scene3 { background: #2A1D35; }
  .s3-scrim-top {
    position: absolute;
    left: 0; right: 0; top: 0; height: 470px;
    background: linear-gradient(180deg, rgba(31, 20, 42, 0.86) 0%, rgba(39, 25, 52, 0.62) 60%, transparent 100%);
    z-index: 2;
  }
  .s3-scrim-bottom {
    position: absolute;
    left: 0; right: 0; bottom: 0; height: 390px;
    background: linear-gradient(0deg, rgba(31, 20, 42, 0.95) 0%, rgba(39, 25, 52, 0.78) 62%, transparent 100%);
    z-index: 2;
  }
  /* Etiqueta térmica realista pegada sobre la cara frontal de la caja kraft */
  .kraft-thermal-sticker {
    position: absolute;
    left: 14.5%;
    top: 58.6%;
    width: 28.5%;
    padding: 10px 11px 9px;
    border-radius: 5px;
    background: linear-gradient(155deg, #FBF9F4 0%, #F3EFE5 58%, #E9E3D7 100%);
    box-shadow:
      0 3px 9px rgba(32, 20, 12, 0.26),
      0 1px 0 rgba(255, 255, 255, 0.65) inset;
    border: 1px solid rgba(90, 68, 48, 0.20);
    transform: rotate(-0.4deg);
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
  }
  .kraft-thermal-logo {
    width: 100%;
    padding: 1px 4px 5px;
  }
  .kraft-thermal-logo svg {
    width: 100%;
    height: auto;
    display: block;
  }
  .kraft-thermal-line {
    width: 100%;
    height: 1.5px;
    background: #23192D;
    opacity: 0.75;
    margin: 4px 0 6px;
  }
  .kraft-thermal-sub {
    font-size: 11px;
    font-weight: 800;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #1B1521;
    line-height: 1.25;
  }
  .kraft-thermal-zone {
    font-size: 9.5px;
    font-weight: 700;
    color: #362C42;
    margin-top: 2px;
    letter-spacing: 0.04em;
  }
  .kraft-thermal-bars {
    margin-top: 6px;
    width: 82%;
    height: 13px;
    background: repeating-linear-gradient(
      90deg,
      #18131E 0px, #18131E 2px,
      transparent 2px, transparent 4px,
      #18131E 4px, #18131E 5px,
      transparent 5px, transparent 8px,
      #18131E 8px, #18131E 11px,
      transparent 11px, transparent 13px
    );
    opacity: 0.88;
  }

  .s3-top {
    position: absolute;
    top: 52px;
    left: 40px;
    right: 40px;
    z-index: 4;
  }
  .badge-pistacho {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    padding: 11px 22px;
    border-radius: 999px;
    background: #2F855A;
    color: #FFFFFF;
    font-size: 17px;
    font-weight: 800;
    letter-spacing: 0.11em;
    box-shadow: 0 10px 24px rgba(0, 0, 0, 0.25);
    margin-bottom: 18px;
  }
  .s3-headline {
    font-size: 40px;
    line-height: 1.13;
    font-weight: 800;
    color: #FFFFFF;
    letter-spacing: -0.02em;
    text-shadow: 0 4px 18px rgba(0, 0, 0, 0.42);
  }
  .s3-bottom-card {
    position: absolute;
    left: 36px;
    right: 36px;
    bottom: 62px;
    z-index: 4;
    padding: 24px 26px;
    border-radius: 26px;
    background: rgba(35, 22, 48, 0.88);
    border: 1.5px solid rgba(255, 255, 255, 0.22);
    backdrop-filter: blur(10px);
    box-shadow: 0 20px 44px rgba(0, 0, 0, 0.42);
    display: flex;
    align-items: center;
    gap: 20px;
  }
  .pin-orb {
    position: relative;
    width: 66px;
    height: 66px;
    border-radius: 20px;
    background: linear-gradient(135deg, #ED2F59 0%, #F58634 100%);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    box-shadow: 0 10px 24px rgba(237, 47, 89, 0.42);
  }
  .pin-ring {
    position: absolute;
    inset: -8px;
    border-radius: 26px;
    border: 2.5px solid rgba(253, 186, 116, 0.65);
  }
  .s3-card-title {
    font-size: 25px;
    line-height: 1.22;
    font-weight: 800;
    color: #FFFFFF;
    margin-bottom: 6px;
  }
  .s3-card-sub {
    font-size: 19px;
    line-height: 1.3;
    font-weight: 600;
    color: #E9DDF2;
  }

  /* ===================== ESCENA 4: CIERRE CTA ===================== */
  #scene4 {
    background:
      radial-gradient(circle at 80% 18%, rgba(237, 47, 89, 0.34), transparent 48%),
      radial-gradient(circle at 18% 82%, rgba(245, 134, 52, 0.28), transparent 50%),
      linear-gradient(160deg, #3D2553 0%, #5A3B76 52%, #482D61 100%);
  }
  .s4-watermark {
    position: absolute;
    right: -110px;
    top: -70px;
    width: 440px;
    height: 440px;
    opacity: 0.08;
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
    width: 168px;
    height: 168px;
    border-radius: 42px;
    background: #FAF7FB;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 28px;
    box-shadow: 0 24px 48px rgba(19, 8, 31, 0.38);
    margin-bottom: 40px;
  }
  .s4-medallion svg { width: 100%; height: 100%; display: block; }
  .s4-kicker {
    font-size: 22px;
    font-weight: 800;
    letter-spacing: 0.16em;
    color: #FDBA74;
    margin-bottom: 24px;
  }
  .s4-white-logo {
    width: 410px;
    margin-bottom: 34px;
    filter: drop-shadow(0 12px 26px rgba(15, 6, 26, 0.28));
  }
  .s4-white-logo svg { width: 100%; height: auto; display: block; }
  .s4-steps {
    font-size: 24px;
    line-height: 1.4;
    font-weight: 600;
    color: #F3ECF6;
    max-width: 560px;
    margin-bottom: 44px;
  }
  .s4-cta {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 24px 44px;
    border-radius: 26px;
    background: linear-gradient(90deg, #ED2F59 0%, #F58634 100%);
    color: #FFFFFF;
    font-size: 29px;
    font-weight: 800;
    letter-spacing: -0.01em;
    box-shadow: 0 20px 42px rgba(237, 47, 89, 0.42);
  }

  /* ===================== BARRA DE PROGRESO ===================== */
  .progress-track {
    position: absolute;
    left: 42px;
    right: 42px;
    bottom: 28px;
    height: 7px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.22);
    z-index: 20;
    overflow: hidden;
  }
  .progress-fill {
    height: 100%;
    width: 0%;
    border-radius: 999px;
    background: linear-gradient(90deg, #ED2F59 0%, #F58634 100%);
  }
</style>
</head>
<body>
<div id="stage">
  <!-- ESCENA 1 -->
  <section id="scene1" class="scene">
    <div class="s1-bokeh-photo"></div>
    <div class="s1-gajo-corner" style="left:-60px; top:-60px; width:240px; height:240px; background:#F58634;"></div>
    <div class="s1-gajo-corner" style="right:-70px; bottom:110px; width:260px; height:260px; background:#ED2F59;"></div>
    <div class="s1-content">
      <div id="s1-badge" class="s1-badge"><span class="s1-dot"></span>GRAN LA PLATA</div>
      <div id="s1-logo" class="s1-logo-wrap">${principalSvg}</div>
      <div id="s1-rule" class="s1-rule"></div>
      <div id="s1-headline" class="s1-headline">Alimentos saludables<br />a tu mesa</div>
      <div id="s1-cats" class="s1-pill-cats">Frutos secos · Granolas · Mixes · Snacks</div>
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
      <div id="s2-kicker" class="kicker-amber">CALIDAD QUE SE NOTA</div>
      <div id="s2-title" class="display-white">Frescos, seleccionados y listos para disfrutar</div>
      <div class="chips-stack">
        <div id="s2-c1" class="chip-row"><span class="chip-accent" style="background:#ED2F59;"></span><span class="chip-text">Pedís online desde el celu</span></div>
        <div id="s2-c2" class="chip-row"><span class="chip-accent" style="background:#F58634;"></span><span class="chip-text">Fraccionados y sellados</span></div>
        <div id="s2-c3" class="chip-row"><span class="chip-accent" style="background:#E9DDF2;"></span><span class="chip-text">Pagás fácil por Transferencia</span></div>
      </div>
    </div>
  </section>

  <!-- ESCENA 3 -->
  <section id="scene3" class="scene">
    <div id="s3-photo" class="photo-stage">
      <img src="${fotoPaqueteUri}" alt="" />
      <div id="s3-sticker" class="kraft-thermal-sticker">
        <div class="kraft-thermal-logo">${horizontalTermicoSvg}</div>
        <div class="kraft-thermal-line"></div>
        <div class="kraft-thermal-sub">Envío a domicilio</div>
        <div class="kraft-thermal-zone">Gran La Plata</div>
        <div class="kraft-thermal-bars"></div>
      </div>
    </div>
    <div class="s3-scrim-top"></div>
    <div class="s3-scrim-bottom"></div>
    <div id="s3-top" class="s3-top">
      <div class="badge-pistacho">✓ ENVÍO A DOMICILIO · SIN CARGO</div>
      <div class="s3-headline">Marcás tu ubicación y te lo llevamos a tu puerta</div>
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
        <div class="s3-card-title">Coordinamos el día de entrega<br />según tu zona</div>
        <div class="s3-card-sub">Seguimiento en vivo hasta que recibís tu paquete</div>
      </div>
    </div>
  </section>

  <!-- ESCENA 4 -->
  <section id="scene4" class="scene">
    <div id="s4-wm" class="s4-watermark">${isotipoSvg}</div>
    <div class="s4-content">
      <div id="s4-med" class="s4-medallion">${isotipoSvg}</div>
      <div id="s4-kick" class="s4-kicker">PEDÍ HOY DESDE TU CELULAR</div>
      <div id="s4-logo" class="s4-white-logo">${horizontalBlancoSvg}</div>
      <div id="s4-steps" class="s4-steps">Elegís tus favoritos · Marcás tu punto<br />Recibís en tu casa</div>
      <div id="s4-cta" class="s4-cta">Envío a domicilio sin cargo</div>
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

    // Escena 1: 0.0 -> 3.35 (hero settled by t=1.8s, ideal poster at t=2.6s)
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
      s3Sticker.style.opacity = (0.85 + 0.15 * pSticker).toFixed(3);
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

async function generarVideoPulphaMudo({
    outMp4Path = OUT_VIDEO_MUDO_PATH,
    keyframesOnly = false,
    saveKeyframesDir = null
} = {}) {
    const ffmpeg = require('ffmpeg-static');
    if (!keyframesOnly && (!ffmpeg || !fs.existsSync(ffmpeg))) {
        throw new Error('Binario ffmpeg-static no disponible para generar el MP4.');
    }

    const principalSvg = leerSvgLimpio(path.join(IMG_NODOS_DIR, 'logo-principal.svg'));
    const horizontalSvg = leerSvgLimpio(path.join(IMG_NODOS_DIR, 'logo-horizontal.svg'));
    const isotipoSvg = leerSvgLimpio(path.join(IMG_NODOS_DIR, 'isotipo.svg'));
    const horizontalBlancoSvg = convertirLogoHorizontalBlanco(horizontalSvg);
    const horizontalTermicoSvg = convertirLogoHorizontalTermico(horizontalSvg);

    const fotoProductosUri = leerArchivoComoDataUri(path.join(SRC_FOTOS_DIR, 'escena2-productos.png'), 'image/png');
    const fotoPaqueteUri = leerArchivoComoDataUri(path.join(SRC_FOTOS_DIR, 'escena3-entrega-paquete.png'), 'image/png');

    const html = construirHtmlEscena({
        principalSvg,
        horizontalSvg,
        horizontalBlancoSvg,
        horizontalTermicoSvg,
        isotipoSvg,
        fotoProductosUri,
        fotoPaqueteUri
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
            console.log(`📸 [VIDEO-PULPHA] ${KEYFRAME_TIMES_SEC.length} keyframes guardados en ${saveKeyframesDir}`);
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
                        console.log(`🎬 [VIDEO-PULPHA] Renderizado ${f + 1}/${TOTAL_FRAMES} frames...`);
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

        const bytes = fs.statSync(outMp4Path).size;
        console.log(`✅ [VIDEO-PULPHA] MP4 mudo HD (${VIDEO_W}x${VIDEO_H}, ${FPS}fps, ${DURATION_SEC}s, -an) generado: ${outMp4Path} (${(bytes / (1024 * 1024)).toFixed(2)} MB)`);
        return { ok: true, outMp4Path, bytes, width: VIDEO_W, height: VIDEO_H, fps: FPS, durationSec: DURATION_SEC };
    } finally {
        await browser.close().catch(() => {});
    }
}

if (require.main === module) {
    const argv = process.argv.slice(2);
    const keyframesOnly = argv.includes('--keyframes-only');
    const dirArg = argv.find(a => a.startsWith('--save-keyframes='));
    const defaultQaDir = 'C:\\Users\\Martin\\.gemini\\antigravity\\brain\\6687bc0f-2ed5-43cd-9832-d27843696a0d\\scratch\\pulpha_video_qa';
    const saveKeyframesDir = dirArg
        ? dirArg.slice('--save-keyframes='.length).trim()
        : (keyframesOnly ? defaultQaDir : null);

    generarVideoPulphaMudo({
        outMp4Path: OUT_VIDEO_MUDO_PATH,
        keyframesOnly,
        saveKeyframesDir
    }).catch(err => {
        console.error('❌ [VIDEO-PULPHA] Error:', err);
        process.exit(1);
    });
}

module.exports = {
    generarVideoPulphaMudo,
    OUT_VIDEO_MUDO_PATH
};
