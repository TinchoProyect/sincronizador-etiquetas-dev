'use strict';

/**
 * Generador Reproducible del Manual Oficial PDF de Tienda Paraíso
 * ----------------------------------------------------------------
 * Lee el contenido directamente de `src/produccion/data/ayuda-nodos/paraiso.ayuda.js`
 * (Single Source of Truth) y las capturas de `src/produccion/assets/ayuda-nodos/paraiso/capturas/`,
 * compilando el PDF oficial en `src/produccion/assets/ayuda-nodos/paraiso/Manual_Usuario_Tienda_Paraiso.pdf`.
 *
 * Uso:
 *   node scripts/generarManualAyudaParaiso.js
 *   node scripts/generarManualAyudaParaiso.js --copiar-escritorio
 */

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');
const paraisoAyuda = require('../src/produccion/data/ayuda-nodos/paraiso.ayuda');

const ROOT_DIR = path.resolve(__dirname, '..');
const ASSETS_DIR = path.join(ROOT_DIR, 'src', 'produccion', 'assets', 'ayuda-nodos', 'paraiso');
const CAPTURAS_DIR = path.join(ASSETS_DIR, 'capturas');
const LOGOS_DIR = path.join(ROOT_DIR, 'src', 'produccion', 'img', 'nodos', 'paraiso');
const PDF_ASSETS_PATH = path.join(ASSETS_DIR, paraisoAyuda.NOMBRE_PDF);
const PDF_DESKTOP_PATH = 'C:\\Users\\Martin\\Desktop\\Manual_Usuario_Tienda_Paraiso.pdf';

function escHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function fileToDataUri(absPath, mime = 'image/png') {
    const buf = fs.readFileSync(absPath);
    return `data:${mime};base64,${buf.toString('base64')}`;
}

function renderCapturasCapitulo(capturas = []) {
    if (!Array.isArray(capturas) || capturas.length === 0) return '';
    const cards = capturas.map((cap) => {
        const abs = path.join(CAPTURAS_DIR, cap.archivo);
        if (!fs.existsSync(abs)) return '';
        const src = fileToDataUri(abs);
        const esMapaAncho = cap.archivo.includes('mapa_cobertura');
        if (esMapaAncho) {
            return `
              <div class="wide-shot-wrap">
                <div class="wide-frame">
                  <img src="${src}" alt="${escHtml(cap.pie)}" />
                </div>
                <div class="phone-cap">${escHtml(cap.pie)}</div>
              </div>
            `;
        }
        return `
          <div class="shot-card">
            <div class="phone-frame">
              <img src="${src}" alt="${escHtml(cap.pie)}" />
            </div>
            <div class="phone-cap">${escHtml(cap.pie)}</div>
          </div>
        `;
    }).filter(Boolean);

    if (cards.length === 0) return '';
    const hasWideOnly = capturas.every(c => c.archivo.includes('mapa_cobertura'));
    if (hasWideOnly) return cards.join('');
    const cols = Math.min(3, Math.max(1, cards.length));
    return `<div class="shots-grid cols-${cols}">${cards.join('')}</div>`;
}

function renderTablaHtml(tabla) {
    if (!tabla || !Array.isArray(tabla.columnas) || !Array.isArray(tabla.filas)) return '';
    return `
      <table class="clean-table">
        <thead>
          <tr>${tabla.columnas.map(c => `<th>${escHtml(c)}</th>`).join('')}</tr>
        </thead>
        <tbody>
          ${tabla.filas.map(fila => `
            <tr>${fila.map((cel, idx) => `<td>${idx === 0 ? `<strong>${escHtml(cel)}</strong>` : escHtml(cel)}</td>`).join('')}</tr>
          `).join('')}
        </tbody>
      </table>
    `;
}

function renderArticuloHtml(art) {
    const pasosHtml = (art.pasos || []).map((p, i) => `
      <div class="step-item">
        <span class="step-num">${i + 1}</span>
        <div class="step-body">
          <strong>${escHtml(p.titulo)}:</strong> ${escHtml(p.detalle)}
        </div>
      </div>
    `).join('');

    const avisosHtml = (art.avisos || []).map((av) => {
        const cls = av.tipo === 'warn' ? 'callout-warn' : 'callout-ok';
        return `
          <div class="${cls}">
            <div class="callout-title">${escHtml(av.titulo)}</div>
            <div style="font-size:8.7pt;">${escHtml(av.texto)}</div>
          </div>
        `;
    }).join('');

    const capturasHtml = renderCapturasCapitulo(art.capturas || []);
    const tablaHtml = renderTablaHtml(art.tabla);

    return `
      <div class="article-block">
        <div class="art-head">
          <span class="art-code">${escHtml(art.codigo)}</span>
          <h2 class="art-title">${escHtml(art.titulo)}</h2>
        </div>
        <p class="art-summary">${escHtml(art.resumen)}</p>
        ${pasosHtml ? `<div class="steps">${pasosHtml}</div>` : ''}
        ${tablaHtml}
        ${avisosHtml}
        ${capturasHtml}
      </div>
    `;
}

function construirHtmlDesdeFuente(guia) {
    const logoVertical = fileToDataUri(path.join(LOGOS_DIR, 'paraiso-vertical.png'));
    const logoHorizontal = fileToDataUri(path.join(LOGOS_DIR, 'paraiso-horizontal.png'));

    const capitulosHtml = (guia.capitulos || []).map((cap) => `
      <section class="page-section">
        <div class="sec-header">
          <div>
            <div class="sec-kicker">Capítulo ${escHtml(cap.numero)} · ${escHtml(cap.subtitulo)}</div>
            <h1 class="sec-title">${escHtml(cap.numero)}. ${escHtml(cap.titulo)}</h1>
          </div>
          <img src="${logoHorizontal}" alt="Paraíso" class="sec-logo" />
        </div>
        ${(cap.articulos || []).map(renderArticuloHtml).join('')}
      </section>
    `).join('');

    return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8" />
<title>${escHtml(guia.titulo)}</title>
<style>
  @page {
    size: A4;
    margin: 15mm 14mm 16mm 14mm;
  }
  @page :first {
    margin: 0;
  }
  * {
    box-sizing: border-box;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  :root {
    --fondo: #FBF8F3;
    --calido: #F5EFE6;
    --borde: #E7DCCB;
    --texto: #4E3924;
    --texto-suave: #654B30;
    --muted: #826B53;
    --terracota: #D36344;
    --terracota-oscuro: #B54F33;
    --pistacho: #9DAD5A;
    --pistacho-suave: #EFF4DF;
    --pistacho-texto: #43521D;
    --ocre: #DA9A46;
    --blanco: #FFFFFF;
  }
  body {
    margin: 0;
    padding: 0;
    font-family: 'Segoe UI', 'Nunito', system-ui, -apple-system, sans-serif;
    color: var(--texto);
    background: #ffffff;
    font-size: 9.4pt;
    line-height: 1.42;
  }
  .cover-page {
    width: 210mm;
    height: 297mm;
    background: linear-gradient(168deg, #FBF8F3 0%, #F5EFE6 55%, #EFE3D2 100%);
    padding: 16mm 18mm 21mm 18mm;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    position: relative;
    overflow: hidden;
    page-break-after: always;
  }
  .cover-accent-top {
    position: absolute;
    top: 0; left: 0; right: 0;
    height: 7mm;
    background: linear-gradient(90deg, var(--terracota) 0%, var(--ocre) 55%, var(--pistacho) 100%);
  }
  .cover-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-top: 4mm;
  }
  .cover-pill {
    display: inline-block;
    background: var(--blanco);
    border: 1px solid var(--borde);
    color: var(--terracota-oscuro);
    font-weight: 800;
    font-size: 8.5pt;
    padding: 5px 12px;
    border-radius: 999px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .cover-hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    margin: 3mm 0;
  }
  .cover-logo {
    width: 52mm;
    height: auto;
    object-fit: contain;
    margin-bottom: 4mm;
  }
  .cover-title {
    font-size: 24pt;
    font-weight: 900;
    color: var(--texto);
    margin: 0 0 3mm 0;
    letter-spacing: -0.02em;
    line-height: 1.12;
  }
  .cover-subtitle {
    font-size: 11pt;
    font-weight: 600;
    color: var(--muted);
    margin: 0;
    max-width: 148mm;
  }
  .welcome-card {
    background: var(--blanco);
    border: 1.5px solid var(--borde);
    border-left: 5px solid var(--terracota);
    border-radius: 14px;
    padding: 13px 16px;
    box-shadow: 0 6px 20px rgba(101, 75, 48, 0.06);
  }
  .welcome-card h2 {
    margin: 0 0 6px 0;
    font-size: 12.5pt;
    color: var(--terracota-oscuro);
    font-weight: 900;
  }
  .welcome-card p {
    margin: 0 0 7px 0;
    font-size: 9.2pt;
    color: var(--texto-suave);
  }
  .welcome-card p:last-child { margin-bottom: 0; }
  .cover-stats {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 8px;
    margin-top: 3mm;
  }
  .stat-box {
    background: var(--blanco);
    border: 1px solid var(--borde);
    border-radius: 10px;
    padding: 8px 9px;
    text-align: center;
  }
  .stat-num {
    font-size: 13.5pt;
    font-weight: 900;
    color: var(--terracota);
    line-height: 1.15;
  }
  .stat-lbl {
    font-size: 7.5pt;
    font-weight: 700;
    color: var(--muted);
    margin-top: 2px;
  }
  .cover-footer {
    border-top: 1px solid var(--borde);
    padding-top: 7px;
    display: flex;
    justify-content: space-between;
    font-size: 8.2pt;
    color: var(--muted);
    font-weight: 700;
  }
  .page-section {
    page-break-before: always;
  }
  .sec-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    border-bottom: 2px solid var(--borde);
    padding-bottom: 6px;
    margin-bottom: 10px;
  }
  .sec-kicker {
    font-size: 7.4pt;
    font-weight: 900;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--terracota);
    margin-bottom: 2px;
  }
  .sec-title {
    margin: 0;
    font-size: 14.5pt;
    font-weight: 900;
    color: var(--texto);
    line-height: 1.15;
  }
  .sec-logo {
    height: 26px;
    width: auto;
    object-fit: contain;
  }
  .article-block {
    background: var(--fondo);
    border: 1px solid var(--borde);
    border-radius: 12px;
    padding: 10px 12px;
    margin-bottom: 10px;
    break-inside: avoid;
  }
  .art-head {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 4px;
  }
  .art-code {
    display: inline-block;
    background: var(--terracota);
    color: #fff;
    font-weight: 900;
    font-size: 8.2pt;
    padding: 2px 8px;
    border-radius: 999px;
  }
  .art-title {
    margin: 0;
    font-size: 10.6pt;
    font-weight: 900;
    color: var(--texto);
  }
  .art-summary {
    margin: 0 0 7px 0;
    font-size: 8.8pt;
    color: var(--muted);
    font-weight: 600;
  }
  .steps {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-bottom: 7px;
  }
  .step-item {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    background: var(--blanco);
    border: 1px solid var(--borde);
    border-radius: 9px;
    padding: 6.5px 9px;
    break-inside: avoid;
  }
  .step-num {
    width: 19px;
    height: 19px;
    border-radius: 999px;
    background: var(--terracota);
    color: #ffffff;
    font-weight: 900;
    font-size: 8.2pt;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    margin-top: 1px;
  }
  .step-body {
    font-size: 8.6pt;
    color: var(--texto-suave);
    line-height: 1.38;
  }
  .step-body strong { color: var(--texto); font-weight: 900; }
  .callout-warn {
    background: #FFF8EB;
    border: 1.2px solid #F2C97D;
    border-left: 4px solid var(--ocre);
    border-radius: 9px;
    padding: 8px 11px;
    margin: 6px 0;
    break-inside: avoid;
  }
  .callout-ok {
    background: var(--pistacho-suave);
    border: 1.2px solid #C6D59B;
    border-left: 4px solid var(--pistacho);
    border-radius: 9px;
    padding: 8px 11px;
    margin: 6px 0;
    break-inside: avoid;
  }
  .callout-title {
    font-weight: 900;
    font-size: 9pt;
    margin-bottom: 2px;
    color: var(--texto);
  }
  table.clean-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 8.2pt;
    margin: 6px 0;
    break-inside: avoid;
  }
  table.clean-table th {
    background: var(--calido);
    color: var(--texto);
    font-weight: 900;
    text-align: left;
    padding: 6px 7px;
    border: 1px solid var(--borde);
  }
  table.clean-table td {
    padding: 5.5px 7px;
    border: 1px solid var(--borde);
    vertical-align: top;
    background: var(--blanco);
  }
  .shots-grid {
    display: grid;
    gap: 10px;
    margin-top: 8px;
    break-inside: avoid;
  }
  .shots-grid.cols-1 { grid-template-columns: 54mm; justify-content: center; }
  .shots-grid.cols-2 { grid-template-columns: 54mm 54mm; justify-content: center; }
  .shots-grid.cols-3 { grid-template-columns: repeat(3, 1fr); }
  .shot-card { text-align: center; break-inside: avoid; }
  .phone-frame {
    background: #1E1B18;
    border-radius: 15px;
    padding: 5px;
    box-shadow: 0 6px 14px rgba(78, 57, 36, 0.14);
  }
  .phone-frame img {
    width: 100%;
    height: auto;
    display: block;
    border-radius: 10px;
    background: #ffffff;
  }
  .wide-shot-wrap { margin-top: 8px; break-inside: avoid; }
  .wide-frame {
    background: var(--blanco);
    border: 1.5px solid var(--borde);
    border-radius: 10px;
    padding: 5px;
  }
  .wide-frame img {
    width: 100%;
    max-height: 70mm;
    object-fit: cover;
    object-position: top center;
    display: block;
    border-radius: 7px;
  }
  .phone-cap {
    margin-top: 4px;
    font-size: 7.4pt;
    font-weight: 700;
    color: var(--muted);
    text-align: center;
  }
</style>
</head>
<body>
  <section class="cover-page">
    <div class="cover-accent-top"></div>
    <div class="cover-header">
      <span class="cover-pill">Manual Oficial de Operación</span>
      <span class="cover-pill" style="background: var(--pistacho-suave); color: var(--pistacho-texto); border-color: #C6D59B;">
        ${escHtml(guia.barrio_zona)} · La Plata
      </span>
    </div>
    <div class="cover-hero">
      <img src="${logoVertical}" alt="Logo Paraíso" class="cover-logo" />
      <h1 class="cover-title">${escHtml(guia.titulo)}</h1>
      <p class="cover-subtitle">${escHtml(guia.subtitulo)}</p>
    </div>
    <div class="welcome-card">
      <h2>${escHtml(guia.bienvenida.titulo)}</h2>
      ${(guia.bienvenida.parrafos || []).map(p => `<p>${escHtml(p)}</p>`).join('')}
    </div>
    <div class="cover-stats">
      ${(guia.bienvenida.kpis || []).map(k => `
        <div class="stat-box">
          <div class="stat-num">${escHtml(k.valor)}</div>
          <div class="stat-lbl">${escHtml(k.etiqueta)}</div>
        </div>
      `).join('')}
    </div>
    <div class="cover-footer">
      <span>Gestor Titular: ${escHtml(guia.gestor_nombre)}</span>
      <span>Punto Base: Calle ${escHtml(guia.direccion_retiro)} · ${escHtml(guia.barrio_zona)}</span>
    </div>
  </section>

  ${capitulosHtml}
</body>
</html>`;
}

async function generarPdf() {
    fs.mkdirSync(ASSETS_DIR, { recursive: true });
    const guia = paraisoAyuda.construirGuiaParaiso({});
    const html = construirHtmlDesdeFuente(guia);

    const tmpHtml = path.join(ASSETS_DIR, '_manual_render_tmp.html');
    fs.writeFileSync(tmpHtml, html, 'utf8');

    const browser = await puppeteer.launch({
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    });
    try {
        const page = await browser.newPage();
        await page.goto(`file://${tmpHtml.replace(/\\/g, '/')}`, { waitUntil: 'networkidle0', timeout: 30000 });
        await page.pdf({
            path: PDF_ASSETS_PATH,
            format: 'A4',
            printBackground: true,
            preferCSSPageSize: true,
            displayHeaderFooter: true,
            headerTemplate: '<div></div>',
            footerTemplate: `
              <div style="width:100%; font-family:system-ui,sans-serif; font-size:7.5pt; color:#826B53; padding:0 14mm; display:flex; justify-content:space-between; align-items:center;">
                <span>Manual de Usuario · Tienda Paraíso</span>
                <span>Página <span class="pageNumber"></span> de <span class="totalPages"></span></span>
              </div>
            `
        });
    } finally {
        await browser.close().catch(() => {});
        try { fs.unlinkSync(tmpHtml); } catch (_) {}
    }

    const st = fs.statSync(PDF_ASSETS_PATH);
    console.log(`✅ PDF oficial generado desde Single Source of Truth: ${PDF_ASSETS_PATH} (${Math.round(st.size / 1024)} KB)`);

    if (process.argv.includes('--copiar-escritorio')) {
        fs.copyFileSync(PDF_ASSETS_PATH, PDF_DESKTOP_PATH);
        console.log(`📋 Copiado también al escritorio: ${PDF_DESKTOP_PATH}`);
    }
}

generarPdf().catch((err) => {
    console.error('❌ Error generando PDF de ayuda Paraíso:', err);
    process.exit(1);
});
