/**
 * Generadores de CSS y JS compartidos para pagina-publica-web/dist/web-assets/
 */

const {
    PORTAL_B2B_URL,
    TIENDA_PUBLICA_BASE_URL,
    WHATSAPP_DISPLAY,
    WHATSAPP_WA,
    WA_PLANTILLAS,
    FACTOR_NETO_MARGEN
} = require('./configWeb');

function generarCssWeb() {
    return `/* LAMDA Sitio Institucional Multipágina — Estética Editorial Suiza */
:root {
  --lamda-ink: #1e2022;
  --lamda-charcoal: #3c3c3b;
  --lamda-steel: #5f6368;
  --lamda-muted: #8a8f98;
  --lamda-plum: #82467e;
  --lamda-plum-dark: #5f315c;
  --lamda-plum-tint: #f8f3f8;
  --lamda-plum-line: #dfc9dd;
  --lamda-sage: #4a6b53;
  --lamda-sage-dark: #35503d;
  --lamda-sage-tint: #f3f8f4;
  --lamda-sage-line: #c4d6c8;
  --lamda-terracotta: #c86a4b;
  --lamda-terracotta-tint: #fbf1ed;
  --lamda-cream: #faf7f2;
  --lamda-cream-line: #e5dacb;
  --lamda-dark: #0f172a;
  --lamda-wa: #1f7a44;
  --lamda-wa-dark: #165b32;
  --bg-white: #ffffff;
  --bg-stone: #f7f7f6;
  --hairline: #e6e5e2;
  --hairline-strong: #cfcfc9;
  --header-h: 72px;
  --radius-sm: 8px;
  --radius-md: 12px;
  --radius-lg: 16px;
  --container-w: 1180px;
}

*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

html {
  scroll-behavior: smooth;
  font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, "Helvetica Neue", Arial, "PingFang SC", "Microsoft YaHei", sans-serif;
  color: var(--lamda-charcoal);
  background: var(--bg-white);
  font-size: 15px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}

body {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  overflow-x: hidden;
  background: var(--bg-white);
}

img { max-width: 100%; height: auto; }
a { color: inherit; }

.container {
  width: 100%;
  max-width: var(--container-w);
  margin: 0 auto;
  padding: 0 24px;
}

/* ==================== TOPBAR ==================== */
.topbar {
  position: sticky;
  top: 0;
  z-index: 200;
  min-height: var(--header-h);
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--hairline);
}

.topbar-inner {
  max-width: var(--container-w);
  margin: 0 auto;
  padding: 0 24px;
  min-height: var(--header-h);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.brand-lockup {
  display: flex;
  align-items: center;
  gap: 12px;
  text-decoration: none;
  flex-shrink: 0;
}

.brand-lockup img {
  height: 38px;
  width: auto;
  display: block;
}

.brand-sub {
  border-left: 1px solid var(--hairline-strong);
  padding-left: 12px;
  line-height: 1.25;
}

.brand-sub strong {
  display: block;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--lamda-ink);
}

.brand-sub span {
  display: block;
  font-size: 11px;
  color: var(--lamda-steel);
}

.main-nav {
  display: flex;
  align-items: center;
  gap: 4px;
}

.nav-link {
  text-decoration: none;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--lamda-steel);
  padding: 8px 13px;
  border-radius: 999px;
  white-space: nowrap;
  transition: background 0.16s ease, color 0.16s ease;
}

.nav-link:hover {
  background: var(--bg-stone);
  color: var(--lamda-ink);
}

.nav-link[aria-current="page"] {
  background: var(--lamda-plum-tint);
  color: var(--lamda-plum-dark);
  font-weight: 700;
}

.topbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.lang-switch {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--hairline-strong);
  border-radius: 999px;
  padding: 2px;
  background: var(--bg-stone);
}

.lang-btn {
  border: none;
  background: transparent;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 700;
  color: var(--lamda-steel);
  cursor: pointer;
  transition: all 0.15s ease;
}

.lang-btn.active {
  background: #ffffff;
  color: var(--lamda-ink);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
}

.hdr-cta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  text-decoration: none;
  border: 1px solid var(--lamda-plum);
  background: var(--lamda-plum);
  color: #ffffff;
  padding: 8px 14px;
  border-radius: 999px;
  font-size: 12.8px;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease;
}

.hdr-cta:hover {
  background: var(--lamda-plum-dark);
  border-color: var(--lamda-plum-dark);
}

.hdr-cta.sage {
  background: var(--lamda-sage);
  border-color: var(--lamda-sage);
}

.hdr-cta.sage:hover {
  background: var(--lamda-sage-dark);
  border-color: var(--lamda-sage-dark);
}

.hdr-cta.outline {
  background: #ffffff;
  color: var(--lamda-plum-dark);
  border-color: var(--lamda-plum-line);
}

.hdr-cta.outline:hover {
  background: var(--lamda-plum-tint);
}

.menu-toggle-btn {
  display: none;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border-radius: 9px;
  border: 1px solid var(--hairline-strong);
  background: #ffffff;
  color: var(--lamda-ink);
  font-size: 18px;
  cursor: pointer;
}

/* Mobile drawer menu */
.mobile-nav-drawer {
  display: none;
  position: fixed;
  top: var(--header-h);
  left: 0;
  right: 0;
  background: #ffffff;
  border-bottom: 1px solid var(--hairline-strong);
  box-shadow: 0 18px 36px rgba(0, 0, 0, 0.12);
  padding: 14px 20px 20px;
  z-index: 199;
}

.mobile-nav-drawer.open { display: block; }

.mobile-nav-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.mobile-nav-list .nav-link {
  padding: 11px 14px;
  border-radius: 10px;
  font-size: 14.5px;
}

.mobile-nav-extra {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--hairline);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

/* ==================== BUTTONS & CHIPS ==================== */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  text-decoration: none;
  font-family: inherit;
  font-size: 14px;
  font-weight: 700;
  padding: 12px 20px;
  border-radius: 10px;
  border: 1px solid transparent;
  cursor: pointer;
  transition: transform 0.12s ease, background 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease;
  line-height: 1.2;
}

.btn:hover { transform: translateY(-1px); }

.btn-plum {
  background: var(--lamda-plum);
  color: #ffffff;
  box-shadow: 0 6px 18px rgba(130, 70, 126, 0.18);
}
.btn-plum:hover { background: var(--lamda-plum-dark); }

.btn-sage {
  background: var(--lamda-sage);
  color: #ffffff;
  box-shadow: 0 6px 18px rgba(74, 107, 83, 0.22);
}
.btn-sage:hover { background: var(--lamda-sage-dark); }

.btn-wa {
  background: var(--lamda-wa);
  color: #ffffff;
  box-shadow: 0 6px 18px rgba(31, 122, 68, 0.2);
}
.btn-wa:hover { background: var(--lamda-wa-dark); }

.btn-outline {
  background: #ffffff;
  color: var(--lamda-ink);
  border-color: var(--hairline-strong);
}
.btn-outline:hover { background: var(--bg-stone); border-color: #b4b4ae; }

.btn-ghost-light {
  background: rgba(255, 255, 255, 0.1);
  color: #ffffff;
  border-color: rgba(255, 255, 255, 0.25);
}
.btn-ghost-light:hover { background: rgba(255, 255, 255, 0.18); }

.btn-sm {
  padding: 8px 13px;
  font-size: 12.8px;
  border-radius: 8px;
}

.kicker {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--lamda-plum);
  margin-bottom: 10px;
}

.kicker.sage { color: var(--lamda-sage); }
.kicker.terracotta { color: var(--lamda-terracotta); }

.kicker-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 11px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  background: var(--lamda-plum-tint);
  border: 1px solid var(--lamda-plum-line);
  color: var(--lamda-plum-dark);
  margin-bottom: 14px;
}

.kicker-pill.sage {
  background: var(--lamda-sage-tint);
  border-color: var(--lamda-sage-line);
  color: var(--lamda-sage-dark);
}

.kicker-pill.terracotta {
  background: var(--lamda-terracotta-tint);
  border-color: #ebc9bc;
  color: #964429;
}

/* ==================== BANDS & TYPOGRAPHY ==================== */
main { flex: 1; }

.band {
  padding: 64px 0;
  border-bottom: 1px solid var(--hairline);
}

.band-stone { background: var(--bg-stone); }
.band-cream { background: var(--lamda-cream); }
.band-dark {
  background: var(--lamda-dark);
  color: #f8fafc;
  border-bottom: none;
}

.hero-band {
  padding: 58px 0 54px;
  background: linear-gradient(180deg, #faf9fb 0%, #ffffff 100%);
  border-bottom: 1px solid var(--hairline);
}

.hero-band.hero-sage {
  background: linear-gradient(180deg, #f6f9f6 0%, #ffffff 100%);
}

.hero-band.hero-cream {
  background: linear-gradient(180deg, #faf7f2 0%, #ffffff 100%);
}

.hero-band.hero-slate {
  background: linear-gradient(180deg, #f4f5f7 0%, #ffffff 100%);
}

.hero-grid {
  display: grid;
  grid-template-columns: 1.2fr 0.8fr;
  gap: 38px;
  align-items: center;
}

h1.hero-title {
  font-size: clamp(28px, 3.6vw, 42px);
  font-weight: 800;
  line-height: 1.12;
  letter-spacing: -0.025em;
  color: var(--lamda-ink);
  margin-bottom: 16px;
}

.hero-lead {
  font-size: 16.5px;
  line-height: 1.62;
  color: var(--lamda-steel);
  margin-bottom: 24px;
  max-width: 640px;
}

.hero-lead strong { color: var(--lamda-ink); }

.cta-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
}

.section-head {
  max-width: 720px;
  margin-bottom: 30px;
}

.section-head h2 {
  font-size: clamp(22px, 2.7vw, 31px);
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1.18;
  color: var(--lamda-ink);
  margin-bottom: 10px;
}

.section-head p {
  font-size: 15.5px;
  color: var(--lamda-steel);
  line-height: 1.6;
}

/* ==================== CARDS & GRIDS ==================== */
.sheet-card {
  background: #ffffff;
  border: 1px solid var(--hairline-strong);
  border-top: 4px solid var(--lamda-plum);
  border-radius: var(--radius-md);
  padding: 22px 24px;
  box-shadow: 0 12px 30px rgba(30, 32, 34, 0.05);
}

.sheet-card h3 {
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--lamda-steel);
  margin-bottom: 14px;
}

.sheet-row {
  padding: 10px 0;
  border-bottom: 1px solid var(--hairline);
}
.sheet-row:last-child { border-bottom: none; padding-bottom: 0; }

.sheet-lbl {
  font-size: 11.5px;
  font-weight: 800;
  color: var(--lamda-plum-dark);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.sheet-val {
  font-size: 13.5px;
  color: var(--lamda-charcoal);
  margin-top: 2px;
  line-height: 1.45;
}

.grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
}

.grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 18px;
}

.grid-4 {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px;
}

.clean-card {
  background: #ffffff;
  border: 1px solid var(--hairline);
  border-radius: var(--radius-md);
  padding: 22px;
}

.clean-card.top-plum { border-top: 3px solid var(--lamda-plum); }
.clean-card.top-sage { border-top: 3px solid var(--lamda-sage); }
.clean-card.top-terra { border-top: 3px solid var(--lamda-terracotta); }
.clean-card.top-dark { border-top: 3px solid var(--lamda-dark); }

.card-tag {
  font-size: 11px;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--lamda-plum);
  margin-bottom: 7px;
}

.card-tag.sage { color: var(--lamda-sage); }
.card-tag.terra { color: var(--lamda-terracotta); }
.card-tag.steel { color: var(--lamda-steel); }

.clean-card h3 {
  font-size: 16.5px;
  font-weight: 800;
  color: var(--lamda-ink);
  margin-bottom: 8px;
  line-height: 1.3;
}

.clean-card p {
  font-size: 14px;
  color: var(--lamda-steel);
  line-height: 1.56;
}

.portal-strip {
  margin-top: 24px;
  background: var(--lamda-dark);
  color: #f8fafc;
  border-radius: var(--radius-lg);
  padding: 26px 28px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  flex-wrap: wrap;
}

.portal-strip h3 {
  font-size: 19px;
  font-weight: 800;
  color: #ffffff;
  margin-bottom: 4px;
}

.portal-strip p {
  font-size: 14px;
  color: #cbd5e1;
}

/* ==================== CROSS-LINKS (PORTADA) ==================== */
.door-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  text-decoration: none;
  background: #ffffff;
  border: 1px solid var(--hairline-strong);
  border-radius: var(--radius-md);
  padding: 20px;
  transition: transform 0.14s ease, border-color 0.16s ease, box-shadow 0.16s ease;
}

.door-card:hover {
  transform: translateY(-2px);
  border-color: var(--lamda-plum);
  box-shadow: 0 12px 26px rgba(30, 32, 34, 0.08);
}

.door-card h3 {
  font-size: 16px;
  font-weight: 800;
  color: var(--lamda-ink);
  margin-bottom: 6px;
}

.door-card p {
  font-size: 13.5px;
  color: var(--lamda-steel);
  line-height: 1.5;
  margin-bottom: 12px;
}

.door-link {
  font-size: 13px;
  font-weight: 800;
  color: var(--lamda-plum-dark);
}

/* ==================== CATALOGO MAYORISTA ==================== */
.catalog-controls {
  display: grid;
  grid-template-columns: 1fr 240px;
  gap: 12px;
  margin-bottom: 12px;
}

.cat-input, .cat-select {
  width: 100%;
  min-height: 44px;
  padding: 10px 14px;
  border: 1px solid var(--hairline-strong);
  border-radius: 10px;
  font-family: inherit;
  font-size: 14px;
  color: var(--lamda-ink);
  background: #ffffff;
}

.cat-input:focus, .cat-select:focus {
  outline: none;
  border-color: var(--lamda-plum);
  box-shadow: 0 0 0 3px rgba(130, 70, 126, 0.12);
}

.cat-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12.8px;
  color: var(--lamda-steel);
  margin-bottom: 10px;
}

.table-scroll {
  overflow-x: auto;
  border: 1px solid var(--hairline);
  border-radius: var(--radius-md);
  background: #ffffff;
  max-height: 520px;
  overflow-y: auto;
}

table.lamda-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
}

table.lamda-table thead th {
  position: sticky;
  top: 0;
  background: #f3f2f5;
  color: var(--lamda-ink);
  font-size: 11.5px;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  text-align: left;
  padding: 12px 14px;
  border-bottom: 1px solid var(--hairline-strong);
  white-space: nowrap;
}

table.lamda-table tbody td {
  padding: 11px 14px;
  border-bottom: 1px solid var(--hairline);
  vertical-align: middle;
}

table.lamda-table tbody tr {
  cursor: pointer;
  transition: background 0.12s ease;
}

table.lamda-table tbody tr:hover {
  background: var(--lamda-plum-tint);
}

.code-pill {
  display: inline-block;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11.5px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--bg-stone);
  border: 1px solid var(--hairline-strong);
  color: var(--lamda-charcoal);
}

.cat-row-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 700;
  color: var(--lamda-plum-dark);
  padding: 4px 9px;
  border-radius: 6px;
  background: var(--lamda-plum-tint);
  border: 1px solid var(--lamda-plum-line);
  white-space: nowrap;
}

/* Zonas */
.zone-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.zone-pill {
  padding: 5px 11px;
  border-radius: 999px;
  background: var(--bg-stone);
  border: 1px solid var(--hairline-strong);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--lamda-ink);
}

/* ==================== /COMPRAR: TIENDAS ACTIVAS ==================== */
.tiendas-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
  gap: 20px;
}

.tienda-card {
  background: #ffffff;
  border: 1px solid var(--hairline);
  border-top: 4px solid var(--lamda-plum);
  border-radius: var(--radius-lg);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  box-shadow: 0 8px 24px rgba(30, 32, 34, 0.05);
  transition: transform 0.14s ease, box-shadow 0.16s ease;
}

.tienda-card:hover {
  transform: translateY(-2px);
  box-shadow: 0 14px 32px rgba(30, 32, 34, 0.1);
}

.tienda-logo-stage {
  height: 126px;
  padding: 18px 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-bottom: 1px solid var(--hairline);
}

.tienda-logo-stage img {
  max-height: 84px;
  max-width: 100%;
  object-fit: contain;
  display: block;
}

.tienda-logo-fallback {
  width: 66px;
  height: 66px;
  border-radius: 16px;
  color: #ffffff;
  font-weight: 900;
  font-size: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.tienda-card-body {
  padding: 18px 20px 20px;
  display: flex;
  flex-direction: column;
  flex: 1;
}

.tienda-zone {
  font-size: 12.2px;
  font-weight: 700;
  color: var(--lamda-steel);
  margin-bottom: 4px;
}

.tienda-title {
  font-size: 19px;
  font-weight: 800;
  color: var(--lamda-ink);
  margin-bottom: 4px;
}

.tienda-brand-subname {
  font-size: 13px;
  font-weight: 800;
  color: var(--lamda-ink);
  margin-bottom: 4px;
}

.tienda-bajada {
  font-size: 13.8px;
  color: var(--lamda-steel);
  line-height: 1.48;
  margin-bottom: 12px;
}

.tienda-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 16px;
}

.tienda-chip {
  font-size: 11.5px;
  font-weight: 700;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--bg-stone);
  border: 1px solid var(--hairline-strong);
  color: var(--lamda-ink);
}

.tienda-cta {
  margin-top: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 11px 16px;
  border-radius: 10px;
  color: #ffffff;
  text-decoration: none;
  font-size: 13.8px;
  font-weight: 800;
  transition: opacity 0.15s ease;
}

.tienda-cta:hover { opacity: 0.9; }

.step-badge {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: var(--lamda-plum-tint);
  color: var(--lamda-plum-dark);
  border: 1px solid var(--lamda-plum-line);
  font-weight: 900;
  font-size: 13.5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 10px;
}

.step-badge.sage {
  background: var(--lamda-sage-tint);
  color: var(--lamda-sage-dark);
  border-color: var(--lamda-sage-line);
}

/* ==================== /EMPRENDER: MOCKUP, ROLES, CAPTURAS & SIMULADOR ==================== */
.zero-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin-top: 26px;
}

.zero-box {
  background: var(--lamda-cream);
  border: 1px solid var(--lamda-cream-line);
  border-radius: var(--radius-md);
  padding: 16px;
  text-align: center;
}

.zero-box .zv {
  font-size: 22px;
  font-weight: 900;
  color: var(--lamda-sage-dark);
  line-height: 1.15;
}

.zero-box .zl {
  font-size: 12.5px;
  font-weight: 600;
  color: #5c5347;
  margin-top: 4px;
}

.emprender-stage {
  display: grid;
  grid-template-columns: 290px 1fr;
  gap: 32px;
  align-items: start;
}

.phone-frame {
  background: #141c17;
  border-radius: 26px;
  padding: 9px 9px 11px;
  box-shadow: 0 20px 44px rgba(32, 48, 38, 0.18);
  max-width: 290px;
  margin: 0 auto;
}

.phone-notch {
  width: 68px;
  height: 5px;
  background: #334138;
  border-radius: 999px;
  margin: 2px auto 8px;
}

.phone-screen {
  border-radius: 17px;
  overflow: hidden;
  background: var(--lamda-cream);
}

.phone-screen img {
  display: block;
  width: 100%;
  height: auto;
}

.phone-caption {
  margin-top: 10px;
  padding: 9px 12px;
  border-radius: 10px;
  background: var(--lamda-cream);
  border: 1px solid var(--lamda-cream-line);
  font-size: 12px;
  color: #5c5347;
  text-align: center;
  line-height: 1.42;
}

.roles-stack {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.role-card {
  border-radius: var(--radius-lg);
  padding: 24px 26px;
  border: 1.5px solid var(--hairline);
  background: #ffffff;
}

.role-card.owner {
  background: var(--lamda-sage-tint);
  border-color: var(--lamda-sage-line);
  border-top: 4px solid var(--lamda-sage);
}

.role-card.lamda {
  background: var(--lamda-plum-tint);
  border-color: var(--lamda-plum-line);
  border-top: 4px solid var(--lamda-plum);
}

.role-card h3 {
  font-size: 20px;
  font-weight: 800;
  color: var(--lamda-ink);
  margin: 6px 0 14px;
}

.role-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.role-list li {
  display: grid;
  grid-template-columns: 20px 1fr;
  gap: 10px;
  align-items: start;
  font-size: 14.3px;
  line-height: 1.5;
  color: var(--lamda-charcoal);
}

.role-list li strong { color: var(--lamda-ink); }

.role-dot {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  color: #ffffff;
  font-size: 11px;
  font-weight: 900;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-top: 2px;
}
.role-card.owner .role-dot { background: var(--lamda-sage); }
.role-card.lamda .role-dot { background: var(--lamda-plum); }

.cap-card {
  background: var(--lamda-cream);
  border: 1px solid var(--lamda-cream-line);
  border-radius: var(--radius-lg);
  padding: 14px;
  display: flex;
  flex-direction: column;
}

.cap-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}

.cap-num {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--lamda-sage);
  color: #ffffff;
  font-size: 12px;
  font-weight: 900;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.cap-head span {
  font-size: 14px;
  font-weight: 800;
  color: #2c3a30;
}

.cap-img-wrap {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #ffffff;
  border: 1px solid #e7e0d5;
  border-radius: 10px;
  overflow: hidden;
  padding: 6px;
}

.cap-img-wrap img {
  width: 100%;
  max-height: 440px;
  object-fit: contain;
  display: block;
  border-radius: 6px;
}

.cap-foot {
  margin-top: 10px;
  font-size: 12.8px;
  color: #5c5347;
  text-align: center;
  line-height: 1.42;
}

/* Simulador interactivo de margen */
.sim-box {
  background: var(--lamda-sage-tint);
  border: 1.5px solid var(--lamda-sage-line);
  border-radius: var(--radius-lg);
  padding: 20px 24px;
  margin-bottom: 16px;
}

.sim-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.sim-label {
  font-size: 14.5px;
  font-weight: 800;
  color: var(--lamda-sage-dark);
}

.sim-pct-badge {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  background: #ffffff;
  border: 1.5px solid var(--lamda-sage);
  color: var(--lamda-sage-dark);
  padding: 4px 14px;
  border-radius: 999px;
  font-size: 20px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
}

.sim-range {
  width: 100%;
  height: 8px;
  border-radius: 999px;
  accent-color: var(--lamda-sage);
  cursor: pointer;
}

.sim-scale {
  display: flex;
  justify-content: space-between;
  font-size: 11.5px;
  font-weight: 700;
  color: var(--lamda-steel);
  margin-top: 5px;
}

table.earnings-table {
  width: 100%;
  border-collapse: collapse;
  border: 1px solid #d5e2d8;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: #ffffff;
  font-size: 14px;
}

table.earnings-table thead th {
  background: var(--lamda-sage-dark);
  color: #ffffff;
  font-size: 11.5px;
  font-weight: 800;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  padding: 12px 14px;
  text-align: left;
  white-space: nowrap;
}

table.earnings-table th.num,
table.earnings-table td.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

table.earnings-table th.pres,
table.earnings-table td.pres {
  text-align: center;
  white-space: nowrap;
  color: var(--lamda-steel);
}

table.earnings-table tbody td {
  padding: 12px 14px;
  border-bottom: 1px solid #eef2ef;
}

table.earnings-table tbody tr:nth-child(even) td { background: #f9fbf9; }
table.earnings-table tbody tr:last-child td { border-bottom: none; }

table.earnings-table td.gain {
  background: #eef7f0 !important;
  color: #275336;
  font-weight: 900;
  font-size: 15px;
}

.tax-note {
  margin-top: 12px;
  padding: 12px 16px;
  background: #f8faf8;
  border: 1px solid #d5e2d8;
  border-left: 4px solid var(--lamda-sage);
  border-radius: 8px;
  font-size: 13px;
  color: var(--lamda-steel);
  line-height: 1.5;
}

.closing-dark-box {
  background: var(--lamda-dark);
  color: #f8fafc;
  border-radius: var(--radius-lg);
  padding: 32px;
}

.closing-dark-box h2 {
  font-size: clamp(22px, 2.5vw, 28px);
  font-weight: 800;
  color: #ffffff;
  margin-bottom: 8px;
}

.closing-dark-box .sub {
  color: #cbd5e1;
  font-size: 15px;
  margin-bottom: 22px;
}

.closing-steps {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  margin-bottom: 24px;
}

.closing-step {
  display: grid;
  grid-template-columns: 32px 1fr;
  gap: 12px;
  background: rgba(255, 255, 255, 0.065);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 12px;
  padding: 18px;
}

.closing-num {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: #8fa876;
  color: #132217;
  font-weight: 900;
  font-size: 14px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.closing-num.terra { background: var(--lamda-terracotta); color: #ffffff; }

.closing-step h3 {
  font-size: 15.5px;
  font-weight: 800;
  color: #ffffff;
  margin-bottom: 4px;
}

.closing-step p {
  font-size: 13.8px;
  color: #d1d5db;
  line-height: 1.5;
}

/* ==================== /PRODUCTORES: BROWSER MOCK & FLOW ==================== */
.browser-frame {
  background: #0f172a;
  border-radius: 16px;
  padding: 10px 10px 12px;
  box-shadow: 0 20px 44px rgba(15, 23, 42, 0.18);
}

.browser-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 6px 8px;
  font-size: 11.5px;
  color: #cbd5e1;
  font-weight: 600;
}

.browser-dots { display: inline-flex; gap: 5px; }
.browser-dots span { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }

.browser-screen {
  border-radius: 10px;
  overflow: hidden;
  background: #111827;
}

.browser-screen img { display: block; width: 100%; height: auto; }

.flow-arrow-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 18px;
}

.fiscal-card {
  background: var(--bg-stone);
  border: 1px solid var(--hairline-strong);
  border-radius: var(--radius-md);
  padding: 20px 24px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px;
}

.fiscal-card strong { color: var(--lamda-ink); }
.fiscal-card .fc-lbl {
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--lamda-steel);
  margin-bottom: 4px;
}

/* ==================== FAQ ==================== */
.faq-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

details.faq-item {
  background: #ffffff;
  border: 1px solid var(--hairline-strong);
  border-radius: 10px;
  padding: 14px 18px;
}

details.faq-item summary {
  cursor: pointer;
  font-weight: 700;
  font-size: 14.8px;
  color: var(--lamda-ink);
  list-style: none;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}

details.faq-item summary::after {
  content: "+";
  font-size: 20px;
  color: var(--lamda-plum);
  font-weight: 700;
}

details.faq-item[open] summary::after { content: "−"; }

details.faq-item p {
  margin-top: 10px;
  font-size: 14px;
  color: var(--lamda-steel);
  line-height: 1.58;
}

/* ==================== FLOATING WA & MODALS ==================== */
.wa-fab {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 220;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 12px 18px;
  border-radius: 999px;
  border: none;
  background: var(--lamda-wa);
  color: #ffffff;
  font-family: inherit;
  font-size: 14px;
  font-weight: 800;
  box-shadow: 0 10px 26px rgba(31, 122, 68, 0.34);
  cursor: pointer;
  transition: transform 0.14s ease, background 0.16s ease;
}

.wa-fab:hover {
  transform: translateY(-2px);
  background: var(--lamda-wa-dark);
}

.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.56);
  backdrop-filter: blur(3px);
  z-index: 300;
  display: none;
  align-items: center;
  justify-content: center;
  padding: 16px;
}

.modal-backdrop.open { display: flex; }

.modal-card {
  width: 100%;
  max-width: 500px;
  background: #ffffff;
  border-radius: 16px;
  padding: 22px 24px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.25);
  max-height: 90vh;
  overflow-y: auto;
}

.modal-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  margin-bottom: 14px;
}

.modal-head h3 {
  font-size: 18px;
  font-weight: 800;
  color: var(--lamda-ink);
}

.modal-close {
  border: 1px solid var(--hairline-strong);
  background: var(--bg-stone);
  width: 32px;
  height: 32px;
  border-radius: 999px;
  font-size: 16px;
  font-weight: 800;
  cursor: pointer;
  flex-shrink: 0;
}

.wa-opt-list {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.wa-opt {
  display: flex;
  flex-direction: column;
  text-align: left;
  gap: 2px;
  width: 100%;
  padding: 13px 15px;
  border-radius: 12px;
  border: 1px solid var(--hairline-strong);
  background: #ffffff;
  font-family: inherit;
  cursor: pointer;
  text-decoration: none;
  transition: border-color 0.14s ease, background 0.14s ease;
}

.wa-opt:hover, .wa-opt.is-recommended {
  border-color: var(--lamda-plum);
  background: var(--lamda-plum-tint);
}

.wa-opt strong {
  font-size: 14.5px;
  color: var(--lamda-ink);
}

.wa-opt span {
  font-size: 12.6px;
  color: var(--lamda-steel);
}

/* ==================== FOOTER ==================== */
.site-footer {
  background: #f5f5f3;
  border-top: 1px solid var(--hairline);
  padding: 36px 0 28px;
  font-size: 13px;
  color: var(--lamda-steel);
}

.footer-grid {
  display: grid;
  grid-template-columns: 1.4fr 1fr 1fr;
  gap: 28px;
  padding-bottom: 22px;
  border-bottom: 1px solid var(--hairline-strong);
}

.footer-col h4 {
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--lamda-ink);
  margin-bottom: 10px;
}

.footer-links {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.footer-links a {
  text-decoration: none;
  color: var(--lamda-steel);
}

.footer-links a:hover { color: var(--lamda-plum-dark); text-decoration: underline; }

.footer-bottom {
  padding-top: 16px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 12px;
}

/* ==================== RESPONSIVE ==================== */
@media (max-width: 1024px) {
  .brand-sub { display: none; }
  .hero-grid { grid-template-columns: 1fr; gap: 26px; }
  .emprender-stage { grid-template-columns: 1fr; gap: 24px; }
  .grid-4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@media (max-width: 860px) {
  .main-nav { display: none; }
  .topbar-right .hdr-cta { display: none; }
  .menu-toggle-btn { display: inline-flex; }
  .grid-3, .flow-arrow-grid, .footer-grid, .closing-steps { grid-template-columns: 1fr; }
  .grid-2 { grid-template-columns: 1fr; }
  .zero-strip { grid-template-columns: 1fr; }
  .catalog-controls { grid-template-columns: 1fr; }
}

@media (max-width: 560px) {
  .container, .topbar-inner { padding: 0 16px; }
  .brand-lockup img { height: 32px; }
  .band { padding: 44px 0; }
  .hero-band { padding: 36px 0 34px; }
  .grid-4 { grid-template-columns: 1fr; }
  .closing-dark-box { padding: 22px 18px; }
  .portal-strip { padding: 20px; }
  .wa-fab { right: 14px; bottom: 14px; padding: 11px 15px; font-size: 13px; }
  table.earnings-table { font-size: 12.8px; }
  table.earnings-table thead th, table.earnings-table tbody td { padding: 10px 8px; }
}
`;
}

function generarJsCoreWeb() {
    return `/* LAMDA Sitio Institucional Multipágina — Telemetría, WA Guiado, Hidratación y Simulador */
(function() {
  var WA_PHONE = '${WHATSAPP_WA}';
  var WA_PLANTILLAS = ${JSON.stringify(WA_PLANTILLAS)};
  var DIRECTORIO_PUBLICO_URL = '${TIENDA_PUBLICA_BASE_URL}/api/produccion/nodos/publico/directorio-activo';
  var PORTAL_B2B_URL = '${PORTAL_B2B_URL}';
  var FACTOR_NETO_MARGEN = ${FACTOR_NETO_MARGEN};

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtARS(v) {
    return '$' + Math.round(Number(v || 0)).toLocaleString('es-AR');
  }

  function obtenerPageId() {
    return (document.body && document.body.getAttribute('data-page-id')) || 'mayorista';
  }

  function obtenerPagePath() {
    var p = window.location.pathname || '/';
    if (p === '/institucional.html') return '/';
    return p;
  }

  function obtenerIdiomaActual() {
    return window.__LAMDA_LANG === 'zh' ? 'zh' : 'es';
  }

  function registrarTelemetriaSitio(tipoEvento, extra) {
    try {
      extra = extra || {};
      var isMobile = window.innerWidth <= 820 || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
      var payload = {
        tipo_evento: tipoEvento,
        pagina: obtenerPagePath(),
        page_id: obtenerPageId(),
        dispositivo_modo: isMobile ? 'Celular' : 'PC',
        idioma: obtenerIdiomaActual(),
        termino_busqueda: extra.termino_busqueda || null,
        detalle: extra.detalle || null,
        dominio_host: window.location.host || 'lamdaser.com',
        referrer: document.referrer || 'Acceso Directo'
      };

      var hostActual = (window.location.hostname || '').toLowerCase();
      var enviarASupabase = function() {
        var sbUrl = 'https://zysyxtbcvgswancxtpib.supabase.co/rest/v1/telemetria_accesos';
        var sbKey = 'sb_publishable_auFX1kW7JonsV5TvUYnsnQ_LekKj2si';
        return fetch(sbUrl, {
          method: 'POST',
          headers: {
            'apikey': sbKey,
            'Authorization': 'Bearer ' + sbKey,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            cliente_nombre: 'SITIO_INSTITUCIONAL_JSON',
            dispositivo: payload.dispositivo_modo + ' (' + navigator.userAgent.slice(0, 80) + ')',
            latencia_ms: 0,
            tipo_acceso: JSON.stringify(payload)
          }),
          keepalive: true
        }).catch(function() {});
      };

      if (hostActual === 'lamdaser.com' || hostActual === 'www.lamdaser.com' || hostActual.includes('workers.dev') || hostActual.includes('pages.dev')) {
        enviarASupabase();
        return;
      }

      var endpoint = '/api/logistica/telemetria/sitio-evento';
      if (window.location.port === '3000' || window.location.port === '5173') {
        endpoint = 'http://' + hostActual + ':3005/api/logistica/telemetria/sitio-evento';
      }
      fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true
      }).then(function(res) {
        if (!res || !res.ok) throw new Error('offline');
      }).catch(function() {
        enviarASupabase();
      });
    } catch (_) {}
  }

  function abrirWhatsappPerfil(perfil, origen, textoCustom) {
    var key = WA_PLANTILLAS[perfil] ? perfil : 'mayorista';
    var texto = textoCustom || WA_PLANTILLAS[key];
    registrarTelemetriaSitio('clic_whatsapp_' + key, {
      termino_busqueda: origen || obtenerPageId(),
      detalle: 'WA ' + key + ' desde ' + obtenerPagePath() + ' (' + (origen || 'cta') + ')'
    });
    var url = 'https://wa.me/' + WA_PHONE + '?text=' + encodeURIComponent(texto);
    window.open(url, '_blank', 'noopener');
  }

  function registrarClicPortalB2B(origen) {
    registrarTelemetriaSitio('clic_portal_b2b', {
      termino_busqueda: origen || obtenerPageId(),
      detalle: 'Acceso a ' + PORTAL_B2B_URL + ' desde ' + obtenerPagePath()
    });
  }

  function registrarClicTiendaActiva(slug, nombre) {
    registrarTelemetriaSitio('clic_tienda_activa', {
      termino_busqueda: slug || nombre || null,
      detalle: 'Salto a tienda activa: ' + (nombre || slug) + ' desde ' + obtenerPagePath()
    });
  }

  function abrirModalSelectorWa(origen) {
    var modal = document.getElementById('modalSelectorWa');
    if (!modal) return;
    modal.classList.add('open');
    document.body.style.overflow = 'hidden';
    var vistaOpciones = document.getElementById('waModalMainView');
    var vistaMin = document.getElementById('waModalMinoristaView');
    if (vistaOpciones) vistaOpciones.style.display = '';
    if (vistaMin) vistaMin.style.display = 'none';
    registrarTelemetriaSitio('apertura_selector_wa', {
      termino_busqueda: origen || obtenerPageId(),
      detalle: 'Apertura selector WA desde ' + obtenerPagePath()
    });
  }

  function cerrarModalSelectorWa() {
    var modal = document.getElementById('modalSelectorWa');
    if (!modal) return;
    modal.classList.remove('open');
    document.body.style.overflow = '';
  }

  function mostrarSubvistaMinoristaWa() {
    var vistaOpciones = document.getElementById('waModalMainView');
    var vistaMin = document.getElementById('waModalMinoristaView');
    if (vistaOpciones) vistaOpciones.style.display = 'none';
    if (vistaMin) vistaMin.style.display = '';
  }

  function volverOpcionesWa() {
    var vistaOpciones = document.getElementById('waModalMainView');
    var vistaMin = document.getElementById('waModalMinoristaView');
    if (vistaOpciones) vistaOpciones.style.display = '';
    if (vistaMin) vistaMin.style.display = 'none';
  }

  function toggleMobileNav() {
    var drawer = document.getElementById('mobileNavDrawer');
    if (!drawer) return;
    drawer.classList.toggle('open');
  }

  function renderizarTiendasActivasCliente(lista) {
    var grid = document.getElementById('gridTiendasActivas');
    var minList = document.getElementById('waMinoristaTiendasList');
    var nodos = Array.isArray(lista) ? lista : [];

    if (grid) {
      if (nodos.length === 0) {
        grid.innerHTML = '<div class="clean-card" style="grid-column:1 / -1;text-align:center;"><p>Consultanos por WhatsApp para conocer la tienda activa más cercana a tu zona.</p></div>';
      } else {
        grid.innerHTML = nodos.map(function(n) {
          var color = escHtml(n.color_primario || '#82467E');
          var fondo = escHtml(n.fondo_tarjeta || '#FFFFFF');
          var borde = escHtml(n.borde_color || '#E5E5E3');
          var nombre = escHtml(n.nombre_marca || '');
          var bajada = escHtml(n.bajada_marca || n.subtitulo_marca || 'Tienda de alimentos saludables');
          var zona = escHtml(n.barrio_zona || '');
          var slug = escHtml(n.slug || '');
          var url = escHtml(n.url_tienda || '#');
          var iniciales = escHtml(String(n.nombre_marca || 'T').trim().slice(0, 2).toUpperCase());
          var chips = (Array.isArray(n.modalidades_labels) ? n.modalidades_labels : [])
            .map(function(m) { return '<span class="tienda-chip">' + escHtml(m) + '</span>'; })
            .join('');
          var logoHtml = n.logo_url
            ? '<img src="' + escHtml(n.logo_url) + '" alt="' + nombre + '" loading="lazy" onerror="this.style.display=\\'none\\';this.nextElementSibling.style.display=\\'inline-flex\\';"><span class="tienda-logo-fallback" style="display:none;background:' + color + ';">' + iniciales + '</span>'
            : '<span class="tienda-logo-fallback" style="background:' + color + ';">' + iniciales + '</span>';
          var titleHtml = n.logo_incluye_texto
            ? '<div class="tienda-brand-subname">' + nombre + '</div>'
            : '<h3 class="tienda-title">' + nombre + '</h3>';
          return '<article class="tienda-card" style="border-top-color:' + color + ';border-color:' + borde + ';" data-nodo-slug="' + slug + '">' +
            '<div class="tienda-logo-stage" style="background:' + fondo + ';border-bottom-color:' + borde + ';">' + logoHtml + '</div>' +
            '<div class="tienda-card-body">' +
              (zona ? '<div class="tienda-zone">📍 ' + zona + '</div>' : '') +
              titleHtml +
              '<p class="tienda-bajada">' + bajada + '</p>' +
              (chips ? '<div class="tienda-chips">' + chips + '</div>' : '') +
              '<a href="' + url + '" target="_blank" rel="noopener" class="tienda-cta" style="background:' + color + ';" onclick="window.LAMDAWeb.registrarClicTiendaActiva(\\'' + slug + '\\',\\'' + nombre.replace(/'/g, '') + '\\')">Ir a la tienda →</a>' +
            '</div>' +
          '</article>';
        }).join('');
      }
    }

    if (minList) {
      if (nodos.length === 0) {
        minList.innerHTML = '';
      } else {
        minList.innerHTML = nodos.map(function(n) {
          var color = escHtml(n.color_primario || '#82467E');
          var nombre = escHtml(n.nombre_marca || '');
          var zona = escHtml(n.barrio_zona || '');
          var slug = escHtml(n.slug || '');
          var url = escHtml(n.url_tienda || '#');
          return '<a class="wa-opt" href="' + url + '" target="_blank" rel="noopener" style="border-left:4px solid ' + color + ';" onclick="window.LAMDAWeb.registrarClicTiendaActiva(\\'' + slug + '\\',\\'' + nombre.replace(/'/g, '') + '\\')">' +
            '<strong>' + nombre + ' →</strong>' +
            (zona ? '<span>' + zona + '</span>' : '') +
          '</a>';
        }).join('');
      }
    }
  }

  function hidratarTiendasActivasEnVivo() {
    var grid = document.getElementById('gridTiendasActivas');
    var minList = document.getElementById('waMinoristaTiendasList');
    if (!grid && !minList) return;
    fetch(DIRECTORIO_PUBLICO_URL, { method: 'GET', mode: 'cors', cache: 'default' })
      .then(function(res) { return res && res.ok ? res.json() : null; })
      .then(function(data) {
        if (!data || !data.ok || !Array.isArray(data.nodos)) return;
        window.TIENDAS_ACTIVAS_LAMDA = data.nodos;
        renderizarTiendasActivasCliente(data.nodos);
      })
      .catch(function() {});
  }

  function initSimuladorMargen() {
    var slider = document.getElementById('simuladorMargenRange');
    if (!slider) return;
    var badgeVal = document.getElementById('simuladorMargenPct');
    var colHead = document.getElementById('simColEjemploHead');
    var rows = Array.from(document.querySelectorAll('[data-sim-base]'));
    var timerTel = null;

    function recalcular(margenPct) {
      var m = Math.min(45, Math.max(20, Number(margenPct || 30)));
      if (badgeVal) badgeVal.textContent = m + '%';
      if (colHead) colHead.textContent = 'Ejemplo en tu tienda (+' + m + '%)';
      rows.forEach(function(tr) {
        var base = Number(tr.getAttribute('data-sim-base') || 0);
        var precioTienda = Math.round(base * (1 + m / 100));
        var gananciaLimpia = Math.round(Math.max(0, precioTienda - base) * FACTOR_NETO_MARGEN);
        var cellVenta = tr.querySelector('.sim-venta');
        var cellGan = tr.querySelector('.sim-ganancia');
        if (cellVenta) cellVenta.textContent = fmtARS(precioTienda);
        if (cellGan) cellGan.textContent = fmtARS(gananciaLimpia);
      });
    }

    recalcular(slider.value || 30);
    slider.addEventListener('input', function() {
      recalcular(slider.value);
      clearTimeout(timerTel);
      var mVal = slider.value;
      timerTel = setTimeout(function() {
        registrarTelemetriaSitio('uso_simulador_margen', {
          termino_busqueda: mVal + '%',
          detalle: 'Ajuste simulador de margen a ' + mVal + '% en /emprender'
        });
      }, 900);
    });
  }

  window.LAMDAWeb = {
    registrarTelemetriaSitio: registrarTelemetriaSitio,
    abrirWhatsappPerfil: abrirWhatsappPerfil,
    registrarClicPortalB2B: registrarClicPortalB2B,
    registrarClicTiendaActiva: registrarClicTiendaActiva,
    abrirModalSelectorWa: abrirModalSelectorWa,
    cerrarModalSelectorWa: cerrarModalSelectorWa,
    mostrarSubvistaMinoristaWa: mostrarSubvistaMinoristaWa,
    volverOpcionesWa: volverOpcionesWa,
    toggleMobileNav: toggleMobileNav
  };

  document.addEventListener('DOMContentLoaded', function() {
    var pageId = obtenerPageId();
    var vistaEventoMap = {
      mayorista: 'VISTA_WEB_MAYORISTA',
      comprar: 'VISTA_WEB_COMPRAR',
      emprender: 'VISTA_WEB_EMPRENDER',
      productores: 'VISTA_WEB_PRODUCTORES'
    };
    var eventoVista = vistaEventoMap[pageId] || 'VISTA_WEB_MAYORISTA';
    registrarTelemetriaSitio(eventoVista, {
      detalle: 'Ingreso a ' + obtenerPagePath() + ' (' + (window.innerWidth <= 820 ? 'Celular' : 'PC') + ')'
    });

    hidratarTiendasActivasEnVivo();
    initSimuladorMargen();

    // Cerrar modales con Escape o clic afuera
    document.querySelectorAll('.modal-backdrop').forEach(function(bd) {
      bd.addEventListener('click', function(ev) {
        if (ev.target === bd) {
          bd.classList.remove('open');
          document.body.style.overflow = '';
        }
      });
    });
    document.addEventListener('keydown', function(ev) {
      if (ev.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop.open').forEach(function(m) { m.classList.remove('open'); });
        var drawer = document.getElementById('mobileNavDrawer');
        if (drawer) drawer.classList.remove('open');
        document.body.style.overflow = '';
      }
    });
  });
})();
`;
}

module.exports = {
    generarCssWeb,
    generarJsCoreWeb
};
