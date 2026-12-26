/**
 * Generadores de CSS y JS compartidos para pagina-publica-web/dist/web-assets/
 */

const {
    PORTAL_B2B_URL,
    TIENDA_PUBLICA_BASE_URL,
    WHATSAPP_DISPLAY,
    WHATSAPP_WA,
    EMAIL_CONTACTO,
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

.btn-video {
  background: #ffffff;
  color: var(--lamda-ink);
  border: 1px solid var(--lamda-plum-line);
  padding: 9.5px 13px 9.5px 11px;
  gap: 8px;
  box-shadow: 0 2px 8px rgba(130, 70, 126, 0.07);
}
.btn-video:hover {
  background: var(--lamda-plum-tint);
  border-color: var(--lamda-plum);
}
.btn-video:hover .video-play-svg,
.inline-video-pill:hover .video-play-svg {
  color: var(--lamda-plum-dark);
  transform: scale(1.05);
}

.video-play-svg {
  display: block;
  width: 22px;
  height: 22px;
  color: var(--lamda-plum);
  flex-shrink: 0;
  transition: color 0.15s ease, transform 0.15s ease;
}
.video-play-svg.sm {
  width: 18px;
  height: 18px;
}

.video-dur-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--lamda-plum-tint);
  border: 1px solid var(--lamda-plum-line);
  color: var(--lamda-plum-dark);
  font-size: 11.5px;
  font-weight: 800;
  line-height: 1.2;
  letter-spacing: 0.01em;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.video-dur-badge.sm {
  font-size: 11px;
  padding: 1.5px 6px;
}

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

.convivencia-pool-card {
  margin-top: 16px;
}

.convivencia-pool-card .clean-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  border-color: var(--hairline-strong);
}

.convivencia-pool-card .clean-card p strong {
  color: var(--lamda-ink);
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

.sim-video-inline-row {
  margin-top: 12px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.sim-video-inline-lbl {
  font-size: 13.6px;
  color: var(--lamda-steel);
}

.inline-video-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 9px 5px 6px;
  border-radius: 999px;
  border: 1px solid var(--lamda-plum-line);
  background: #ffffff;
  color: var(--lamda-ink);
  font-family: inherit;
  font-size: 12.8px;
  font-weight: 700;
  line-height: 1.2;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, transform 0.12s ease;
}

.inline-video-pill:hover {
  background: var(--lamda-plum-tint);
  border-color: var(--lamda-plum);
  transform: translateY(-1px);
}

.video-modal-backdrop {
  background: rgba(15, 23, 42, 0.78);
  backdrop-filter: blur(4px);
  padding: 12px;
  z-index: 330;
}

.video-lightbox-shell {
  background: #111827;
  color: #f8fafc;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 18px;
  padding: 10px 12px 11px;
  box-shadow: 0 26px 64px rgba(0, 0, 0, 0.5);
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: fit-content;
  max-width: calc(100vw - 24px);
  max-height: calc(100vh - 24px);
  max-height: calc(100dvh - 24px);
  overflow: hidden;
}

.video-lightbox-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 32px;
  flex-shrink: 0;
}

.video-lightbox-title {
  display: flex;
  flex-direction: column;
  line-height: 1.2;
}

.video-lightbox-title strong {
  font-size: 13.5px;
  font-weight: 800;
  color: #ffffff;
}

.video-lightbox-title span {
  font-size: 11.3px;
  color: #cbd5e1;
  margin-top: 2px;
}

.video-lightbox-close {
  width: 30px;
  height: 30px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: rgba(255, 255, 255, 0.1);
  color: #ffffff;
  font-size: 15px;
  font-weight: 800;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: background 0.15s ease;
}

.video-lightbox-close:hover {
  background: rgba(255, 255, 255, 0.22);
}

.video-lightbox-stage {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 1;
  min-height: 0;
}

.video-lightbox-player {
  display: block;
  width: min(88vw, 336px, calc((100vh - 140px) * 9 / 16));
  width: min(88vw, 336px, calc((100dvh - 140px) * 9 / 16));
  aspect-ratio: 9 / 16;
  height: auto;
  border-radius: 12px;
  background: #0b1120;
  object-fit: contain;
}

.video-lightbox-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 2px;
  flex-shrink: 0;
}

.video-lightbox-cta-txt {
  font-size: 12px;
  color: #cbd5e1;
  white-space: nowrap;
}

.video-lightbox-cta-btn {
  padding: 7px 12px;
  font-size: 12.5px;
  border-radius: 9px;
  white-space: nowrap;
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

/* Panel 2D nativo del lote piloto en /productores */
.pool-2d-panel {
  background: #ffffff;
  border: 1px solid var(--hairline-strong);
  border-top: 4px solid var(--lamda-plum);
  border-radius: 16px;
  padding: 18px 20px;
  box-shadow: 0 20px 44px rgba(15, 23, 42, 0.09);
  min-width: 0;
  max-width: 100%;
}

.pool-2d-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--hairline);
}

.pool-2d-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.2px;
  font-weight: 800;
  letter-spacing: 0.02em;
  color: var(--lamda-ink);
  min-width: 0;
}

.pool-2d-title svg {
  color: var(--lamda-plum);
  flex-shrink: 0;
}

.pool-2d-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  background: #ecfdf5;
  border: 1px solid #a7f3d0;
  color: #065f46;
  font-size: 11px;
  font-weight: 800;
  white-space: nowrap;
}

.pool-2d-dot-ok {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #059669;
  flex-shrink: 0;
}

.pool-2d-meta {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin: 12px 0;
}

.pool-2d-meta strong {
  display: block;
  font-size: 14px;
  font-weight: 800;
  color: var(--lamda-ink);
  line-height: 1.25;
}

.pool-2d-meta span {
  display: block;
  font-size: 11.5px;
  color: var(--lamda-steel);
  margin-top: 2px;
}

.pool-2d-count {
  font-size: 18px;
  font-weight: 900;
  color: var(--lamda-plum-dark);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex-shrink: 0;
}

.pool-2d-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 6px;
  min-width: 0;
}

.pool-2d-box {
  border-radius: 8px;
  padding: 7px 4px;
  text-align: center;
  line-height: 1.15;
  min-width: 0;
  border: 1px solid transparent;
}

.pool-2d-box .p2d-num {
  display: block;
  font-size: 12px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
}

.pool-2d-box .p2d-tag {
  display: block;
  font-size: 9.5px;
  font-weight: 700;
  margin-top: 2px;
  letter-spacing: 0.01em;
}

.pool-2d-box.is-paid {
  background: #ecfdf5;
  border-color: #6ee7b7;
  color: #065f46;
}

.pool-2d-box.is-cutoff {
  box-shadow: inset 0 0 0 1.5px #047857;
}

.pool-2d-box.is-reserved {
  background: #eff6ff;
  border-color: #93c5fd;
  color: #1e40af;
}

.pool-2d-box.is-free {
  background: #f8fafc;
  border-color: #cbd5e1;
  border-style: dashed;
  color: #64748b;
}

.pool-2d-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-top: 11px;
  padding-top: 10px;
  border-top: 1px solid var(--hairline);
  font-size: 11.2px;
  font-weight: 600;
  color: var(--lamda-steel);
}

.pool-2d-legend span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}

.p2d-sw {
  width: 10px;
  height: 10px;
  border-radius: 3px;
  display: inline-block;
  border: 1px solid transparent;
}

.p2d-sw.is-paid { background: #a7f3d0; border-color: #059669; }
.p2d-sw.is-reserved { background: #bfdbfe; border-color: #2563eb; }
.p2d-sw.is-free { background: #f8fafc; border-color: #94a3b8; border-style: dashed; }

.pool-2d-steps {
  margin-top: 11px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--bg-stone);
  border: 1px solid var(--hairline);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pool-2d-step {
  display: grid;
  grid-template-columns: 18px 1fr;
  gap: 8px;
  align-items: start;
  font-size: 11.8px;
  color: var(--lamda-charcoal);
  line-height: 1.35;
}

.pool-2d-step strong { color: var(--lamda-ink); }

.p2d-step-n {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--lamda-dark);
  color: #ffffff;
  font-size: 10px;
  font-weight: 800;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-top: 1px;
}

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

.footer-action-link {
  background: none;
  border: none;
  padding: 0;
  font: inherit;
  font-size: 13.5px;
  color: var(--lamda-charcoal);
  cursor: pointer;
  text-align: left;
  transition: color .15s;
}

.footer-action-link:hover {
  color: var(--lamda-plum);
  text-decoration: underline;
}

.footer-legal-link {
  color: var(--lamda-muted);
  text-decoration: none;
  transition: color .15s;
}

.footer-legal-link:hover {
  color: var(--lamda-plum);
  text-decoration: underline;
}

/* ==================== MODAL DE CONTACTO DIRECTO ==================== */
.modal-card-contacto {
  max-width: 520px;
  max-height: 92vh;
  overflow-y: auto;
}

.contacto-tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  background: #f3f2f4;
  padding: 4px;
  border-radius: 10px;
  margin-bottom: 14px;
}

.contacto-tab {
  border: none;
  background: transparent;
  color: var(--lamda-steel);
  font-family: inherit;
  font-size: 13.5px;
  font-weight: 700;
  padding: 9px 10px;
  border-radius: 8px;
  cursor: pointer;
  transition: background .15s, color .15s, box-shadow .15s;
}

.contacto-tab.active {
  background: #ffffff;
  color: var(--lamda-ink);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.08);
}

.contacto-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 11px;
}

.contacto-field label {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--lamda-charcoal);
}

.contacto-input {
  width: 100%;
  box-sizing: border-box;
  padding: 10px 12px;
  border: 1px solid #d5d7dc;
  border-radius: 8px;
  font-family: inherit;
  font-size: 14px;
  color: var(--lamda-ink);
  background: #ffffff;
  transition: border-color .15s, box-shadow .15s;
}

.contacto-input:focus {
  outline: none;
  border-color: var(--lamda-plum);
  box-shadow: 0 0 0 3px rgba(130, 70, 126, 0.14);
}

.contacto-textarea {
  resize: vertical;
  min-height: 92px;
  line-height: 1.45;
}

.contacto-art-ref {
  margin-bottom: 11px;
  padding: 8px 11px;
  border-radius: 8px;
  background: var(--lamda-plum-tint);
  border: 1px solid var(--lamda-plum-line);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--lamda-plum-dark);
}

.contacto-error {
  margin-bottom: 10px;
  padding: 9px 12px;
  border-radius: 8px;
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #b91c1c;
  font-size: 13px;
  font-weight: 600;
}

.contacto-submit-btn {
  width: 100%;
  justify-content: center;
  padding: 12px 16px;
  font-size: 14.5px;
}

.contacto-secondary {
  margin-top: 11px;
  text-align: center;
}

.contacto-link-btn {
  background: none;
  border: none;
  padding: 4px 6px;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--lamda-steel);
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.contacto-link-btn:hover {
  color: var(--lamda-plum-dark);
}

.contacto-success {
  text-align: center;
  padding: 18px 8px 10px;
}

.contacto-success-icon {
  width: 48px;
  height: 48px;
  margin: 0 auto 12px;
  border-radius: 999px;
  background: #dcfce7;
  color: #15803d;
  font-size: 24px;
  font-weight: 800;
  display: flex;
  align-items: center;
  justify-content: center;
}

.contacto-success h4 {
  margin: 0 0 6px;
  font-size: 18px;
  color: var(--lamda-ink);
}

.contacto-success p {
  margin: 0;
  font-size: 14px;
  color: var(--lamda-steel);
  line-height: 1.5;
}

.contacto-success-code {
  margin: 12px auto 0;
  display: table;
  padding: 5px 12px;
  border-radius: 6px;
  background: #f1f5f9;
  font-family: monospace;
  font-size: 12.5px;
  color: var(--lamda-charcoal);
}

.contacto-tel-wrap {
  display: flex;
  align-items: stretch;
  border: 1px solid #d5d7dc;
  border-radius: 8px;
  background: #ffffff;
  overflow: hidden;
  transition: border-color .15s, box-shadow .15s;
}

.contacto-tel-wrap:focus-within {
  border-color: var(--lamda-plum);
  box-shadow: 0 0 0 3px rgba(130, 70, 126, 0.14);
}

.contacto-tel-prefix {
  display: inline-flex;
  align-items: center;
  padding: 0 11px;
  background: #f3f2f4;
  border-right: 1px solid #e2e4e8;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--lamda-charcoal);
  white-space: nowrap;
  user-select: none;
}

.contacto-tel-input {
  flex: 1;
  min-width: 0;
  border: none;
  padding: 10px 12px;
  font-family: inherit;
  font-size: 14.5px;
  letter-spacing: 0.02em;
  color: var(--lamda-ink);
  background: transparent;
}

.contacto-tel-input:focus {
  outline: none;
}

.contacto-hint {
  font-size: 11.5px;
  color: var(--lamda-muted);
  margin-top: 2px;
}

.contacto-otp-box {
  text-align: center;
  padding: 8px 4px 4px;
}

.contacto-otp-title {
  margin: 0 0 6px;
  font-size: 18px;
  color: var(--lamda-ink);
}

.contacto-otp-desc {
  margin: 0 0 16px;
  font-size: 13.5px;
  color: var(--lamda-steel);
  line-height: 1.5;
}

.contacto-otp-input {
  width: 100%;
  max-width: 220px;
  margin: 0 auto 14px;
  display: block;
  box-sizing: border-box;
  padding: 12px 14px;
  border: 1.5px solid #cbd5e1;
  border-radius: 10px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 28px;
  font-weight: 800;
  letter-spacing: 0.5em;
  text-indent: 0.5em;
  text-align: center;
  color: var(--lamda-ink);
  background: #fafafa;
  transition: border-color .15s, box-shadow .15s;
}

.contacto-otp-input:focus {
  outline: none;
  border-color: var(--lamda-plum);
  background: #ffffff;
  box-shadow: 0 0 0 3px rgba(130, 70, 126, 0.16);
}

.contacto-otp-actions {
  margin-top: 12px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.contacto-otp-actions button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
  text-decoration: none;
}

.contacto-otp-escape {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid #eceaef;
}

.contacto-escape-btn {
  width: 100%;
  padding: 9px 12px;
  border-radius: 8px;
  border: 1px solid var(--lamda-plum-line);
  background: var(--lamda-plum-tint);
  color: var(--lamda-plum-dark);
  font-family: inherit;
  font-size: 12.8px;
  font-weight: 700;
  cursor: pointer;
  transition: background .15s;
}

.contacto-escape-btn:hover {
  background: #f1e6f0;
}

.contacto-fallback-box {
  margin-top: 8px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.contacto-fallback-btn {
  flex: 1 1 140px;
  padding: 7px 10px;
  border-radius: 7px;
  border: 1px solid #fecaca;
  background: #ffffff;
  color: var(--lamda-ink);
  font-family: inherit;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}

.contacto-fallback-btn:hover {
  background: #fef2f2;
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
  .pool-2d-panel { padding: 14px; }
  .pool-2d-grid { gap: 4px; }
  .pool-2d-box { padding: 6px 2px; }
  .pool-2d-box .p2d-tag { font-size: 8.8px; }
}

@media (max-width: 400px) {
  .video-lightbox-cta-txt { display: none; }
  .video-lightbox-cta-btn { width: 100%; justify-content: center; }
}
`;
}

function generarJsCoreWeb() {
    return `/* LAMDA Sitio Institucional Multipágina — Telemetría, WA Guiado, Hidratación y Simulador */
(function() {
  var WA_PHONE = '${WHATSAPP_WA}';
  var EMAIL_DESTINO = '${EMAIL_CONTACTO}';
  var WA_PLANTILLAS = ${JSON.stringify(WA_PLANTILLAS)};
  var DIRECTORIO_PUBLICO_URL = '${TIENDA_PUBLICA_BASE_URL}/api/produccion/nodos/publico/directorio-activo';
  var PORTAL_B2B_URL = '${PORTAL_B2B_URL}';
  var FACTOR_NETO_MARGEN = ${FACTOR_NETO_MARGEN};

  var _CONTACTO_STATE = {
    canal: 'whatsapp',
    canalOtp: 'whatsapp',
    perfil: 'mayorista',
    submotivo: '',
    origen: '',
    articuloRef: '',
    openedAt: 0,
    enviando: false,
    codigoConsultaPendiente: '',
    telefonoMascara: '',
    destinoMascara: '',
    resendTimerId: null,
    resendSegs: 0
  };

  var I18N_MODAL_CONTACTO = {
    es: {
      title: 'Escribinos a LAMDA',
      subtitle: 'Dejanos tu mensaje y te respondemos sin abrir aplicaciones externas.',
      tab_wa: '💬 Por WhatsApp',
      tab_email: '✉ Por Email',
      lbl_motivo: 'Motivo',
      lbl_nombre: 'Tu nombre *',
      ph_nombre: 'Ej: Ana García',
      lbl_tel: 'Tu WhatsApp *',
      ph_tel: '221 555-1234',
      hint_tel: 'Sin 0 ni 15 · 10 dígitos (ej: 221 555-1234)',
      lbl_email: 'Tu Email *',
      ph_email: 'Ej: compras@tucomercio.com',
      lbl_msg: 'Tu consulta *',
      ph_msg: 'Contanos qué necesitás y tu localidad...',
      btn_send: 'Enviar consulta',
      btn_sending: 'Enviando...',
      btn_sending_otp: 'Enviando código...',
      btn_sending_otp_email: 'Enviando código al correo...',
      sec_wa: '¿Estás en el celular? Abrir directamente en la app de WhatsApp ↗',
      sec_email: '📋 Copiar correo (' + EMAIL_DESTINO + ')',
      copied_email: '✓ ¡Correo copiado!',
      err_nombre: 'Ingresá tu nombre para que podamos responderte.',
      err_tel: 'Ingresá un celular válido de 10 dígitos (sin 0 ni 15). Ej: 221 555-1234.',
      err_email: 'Ingresá una dirección de correo electrónico válida.',
      err_msg: 'Contanos brevemente tu consulta (al menos 5 caracteres).',
      err_net: 'No pudimos enviar la consulta ahora. Probá de nuevo en unos segundos.',
      err_otp_len: 'Ingresá los 4 números del código que te enviamos.',
      otp_title: 'Confirmá tu WhatsApp',
      otp_title_email: 'Confirmá tu correo electrónico',
      otp_desc_pre: 'Te enviamos un código de 4 dígitos por WhatsApp al ',
      otp_desc_post: ' desde la cuenta oficial LAMDA.',
      otp_desc_email_pre: 'Te enviamos un código de 4 dígitos a ',
      otp_desc_email_post: '. Revisá tu bandeja de entrada (o Spam).',
      otp_btn: 'Confirmar consulta',
      otp_verifying: 'Verificando...',
      otp_resend: 'Reenviar código',
      otp_resend_wait: 'Reenviar código ({s} s)',
      otp_resent_ok: 'Listo, te enviamos un nuevo código por WhatsApp.',
      otp_resent_ok_email: 'Listo, te enviamos un nuevo código a tu correo.',
      otp_fix_num: '← Corregir número',
      otp_fix_email: '← Corregir correo',
      otp_escape_email: '✉ ¿No tenés el celular a mano? Validar por Email',
      otp_escape_wa: '💬 ¿Preferís validar por WhatsApp?',
      fb_email: '✉ Validar por Email',
      fb_switch_wa: '💬 Cambiar a WhatsApp',
      fb_wa: '💬 Abrir app WhatsApp ↗',
      ok_title: '¡Consulta enviada!',
      ok_msg: 'Recibimos tu consulta. Te respondemos a la brevedad.',
      ok_msg_wa: '¡WhatsApp verificado! Recibimos tu consulta y te respondemos a la brevedad.',
      ok_msg_email: '¡Correo verificado! Recibimos tu consulta y te respondemos a la brevedad.',
      ok_ref: 'Referencia: ',
      ok_close: 'Cerrar',
      opt_mayorista: 'Compra Mayorista / Comercio (B2B)',
      opt_emprender: 'Abrir mi propia tienda online',
      opt_minorista: 'Compra Minorista / Consumo Personal',
      opt_productores: 'Productor de Origen / Pool Mayorista',
      prod_subtitle: 'Contanos qué elaboran en origen y coordinamos una charla breve.',
      prod_lbl_nombre: 'Tu nombre y establecimiento / marca *',
      prod_ph_nombre: 'Ej: Bruno · Planta Nuez Pecán (Entre Ríos)',
      prod_ph_email: 'Ej: ventas@tuplanta.com.ar',
      prod_lbl_msg: 'Producto, origen y escala de lote *',
      prod_ph_msg: 'Contanos qué producto elaboran, localidad de planta, formato de caja/bulto cerrado y volumen estimado para un lote piloto...',
      pool_inv_subtitle: 'Pedí acceso prioritario a las próximas rondas de lotes directos puestos en La Plata.',
      pool_inv_lbl_nombre: 'Tu nombre y comercio *',
      pool_inv_ph_nombre: 'Ej: Dietética / Heladería (Razón social o fantasía)',
      pool_inv_ref: 'Solicitud de invitación · Pool Mayorista (Lotes Directos de Origen)',
      pool_inv_msg_tpl: 'Tengo comercio o producción en [localidad] y quiero recibir invitación para las próximas rondas de lotes directos (Pool Mayorista).'
    },
    zh: {
      title: '联系 LAMDA',
      subtitle: '直接在网页留言，无需弹出外部应用程序，我们会尽快回复您。',
      tab_wa: '💬 WhatsApp 回复',
      tab_email: '✉ 电子邮件回复',
      lbl_motivo: '咨询类型',
      lbl_nombre: '您的姓名 *',
      ph_nombre: '例如：陈先生 / Ana García',
      lbl_tel: '您的 WhatsApp 号码 *',
      ph_tel: '221 555-1234',
      hint_tel: '不加 0 或 15 · 10 位本地号码（例如 221 555-1234）',
      lbl_email: '您的电子邮箱 *',
      ph_email: '例如：compras@tucomercio.com',
      lbl_msg: '咨询内容 *',
      ph_msg: '请简述您的需求与所在地区...',
      btn_send: '发送咨询',
      btn_sending: '发送中...',
      btn_sending_otp: '发送验证码中...',
      btn_sending_otp_email: '正在发送邮箱验证码...',
      sec_wa: '正在用手机浏览？直接打开 WhatsApp 应用 ↗',
      sec_email: '📋 复制邮箱 (' + EMAIL_DESTINO + ')',
      copied_email: '✓ 邮箱已复制！',
      err_nombre: '请输入您的姓名以便我们回复。',
      err_tel: '请输入 10 位有效手机号（不加 0 或 15），例如 221 555-1234。',
      err_email: '请输入有效的电子邮箱地址。',
      err_msg: '请填写您的咨询内容（至少 5 个字符）。',
      err_net: '暂时无法发送咨询，请稍后重试。',
      err_otp_len: '请输入我们发送给您的 4 位数字验证码。',
      otp_title: '验证您的 WhatsApp 号码',
      otp_title_email: '验证您的电子邮箱',
      otp_desc_pre: '我们已通过官方 LAMDA 账号向 ',
      otp_desc_post: ' 发送了 4 位验证码。',
      otp_desc_email_pre: '我们已向 ',
      otp_desc_email_post: ' 发送了 4 位验证码。请查收收件箱或垃圾邮件箱。',
      otp_btn: '确认提交咨询',
      otp_verifying: '验证中...',
      otp_resend: '重新发送验证码',
      otp_resend_wait: '重新发送 ({s} 秒)',
      otp_resent_ok: '已重新发送新的 4 位验证码。',
      otp_resent_ok_email: '已向您的邮箱重新发送新的 4 位验证码。',
      otp_fix_num: '← 修改手机号',
      otp_fix_email: '← 修改邮箱',
      otp_escape_email: '✉ 手机不在身边？改用邮箱验证',
      otp_escape_wa: '💬 改用 WhatsApp 验证？',
      fb_email: '✉ 改用 Email 验证',
      fb_switch_wa: '💬 改用 WhatsApp',
      fb_wa: '💬 打开 WhatsApp 应用 ↗',
      ok_title: '咨询已发送！',
      ok_msg: '我们已收到您的留言，将尽快与您联系。',
      ok_msg_wa: 'WhatsApp 验证成功！我们已收到您的留言，将尽快回复您。',
      ok_msg_email: '邮箱已验证！我们已收到您的咨询，将尽快回复您。',
      ok_ref: '编号：',
      ok_close: '关闭',
      opt_mayorista: '批发采购 / 店铺供应 (B2B)',
      opt_emprender: '开设专属线上门店',
      opt_minorista: '个人零售采购',
      opt_productores: '源头生产者 / 联合拼单 (Pool)',
      prod_subtitle: '请介绍您的源头产品与工厂情况，我们安排简短沟通。',
      prod_lbl_nombre: '您的姓名与工厂/品牌 *',
      prod_ph_nombre: '例如：工厂名称（所在省份）',
      prod_ph_email: '例如：ventas@tuplanta.com.ar',
      prod_lbl_msg: '产品、产地与批次规模 *',
      prod_ph_msg: '请简述产品类型、工厂所在地、原箱包装规格及首批试点箱数...',
      pool_inv_subtitle: '申请优先受邀参与下一批源头直发拉普拉塔拼单。',
      pool_inv_lbl_nombre: '您的姓名与店铺名称 *',
      pool_inv_ph_nombre: '例如：健康食品店 / 超市 / 餐饮名称',
      pool_inv_ref: '申请邀请 · Pool 联合拼单（源头工厂直发批次）',
      pool_inv_msg_tpl: '我的店铺/生产地点位于 [城市]，希望申请下一批源头直发联合拼单 (Pool Mayorista) 的优先邀请。'
    }
  };

  function normalizarDigitosTelAR(raw) {
    var d = String(raw || '').replace(/\\D/g, '');
    if (d.indexOf('00') === 0) d = d.slice(2);
    if (d.indexOf('549') === 0 && d.length > 10) d = d.slice(3);
    else if (d.indexOf('54') === 0 && d.length > 10) d = d.slice(2);
    if (d.indexOf('0') === 0 && d.length > 10) d = d.slice(1);
    else if (d.indexOf('0') === 0 && d.length >= 4 && d.indexOf('011') === 0) d = d.slice(1);
    else if (d.indexOf('0') === 0 && d.length >= 5) d = d.slice(1);
    // Quitar 15 local después de prefijo 2, 3 o 4 dígitos
    if (d.length === 12 && d.indexOf('1115') === 0) {
      d = '11' + d.slice(4);
    } else if (d.length === 12 && d.slice(3, 5) === '15') {
      d = d.slice(0, 3) + d.slice(5);
    } else if (d.length === 12 && d.slice(4, 6) === '15') {
      d = d.slice(0, 4) + d.slice(6);
    } else if (d.length === 11 && d.indexOf('9') === 0) {
      d = d.slice(1);
    }
    return d.slice(0, 10);
  }

  function formatearTelARDisplay(raw) {
    var d = normalizarDigitosTelAR(raw);
    if (!d) return '';
    if (d.indexOf('11') === 0) {
      if (d.length <= 2) return d;
      if (d.length <= 6) return d.slice(0, 2) + ' ' + d.slice(2);
      return d.slice(0, 2) + ' ' + d.slice(2, 6) + '-' + d.slice(6, 10);
    }
    if (d.length <= 3) return d;
    if (d.length <= 6) return d.slice(0, 3) + ' ' + d.slice(3);
    return d.slice(0, 3) + ' ' + d.slice(3, 6) + '-' + d.slice(6, 10);
  }

  function resolverBaseApiWebContacto() {
    var hostActual = window.location.hostname || '';
    if (hostActual === 'lamdaser.com' || hostActual === 'www.lamdaser.com' || hostActual.includes('workers.dev') || hostActual.includes('pages.dev')) {
      return 'https://logistica.lamdaser.com/api/public/web-contacto';
    }
    if (window.location.port === '3000' || window.location.port === '5173') {
      return 'http://' + hostActual + ':3005/api/public/web-contacto';
    }
    return '/api/public/web-contacto';
  }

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

  function dictModalActual() {
    return I18N_MODAL_CONTACTO[obtenerIdiomaActual()] || I18N_MODAL_CONTACTO.es;
  }

  function detenerTimerReenvioOtp() {
    if (_CONTACTO_STATE.resendTimerId) {
      clearInterval(_CONTACTO_STATE.resendTimerId);
      _CONTACTO_STATE.resendTimerId = null;
    }
  }

  function actualizarBotonReenvioOtp() {
    var btn = document.getElementById('btnReenviarOtpWeb');
    if (!btn) return;
    var dict = dictModalActual();
    if (_CONTACTO_STATE.resendSegs > 0) {
      btn.disabled = true;
      btn.textContent = dict.otp_resend_wait.replace('{s}', String(_CONTACTO_STATE.resendSegs));
    } else {
      btn.disabled = false;
      btn.textContent = dict.otp_resend;
    }
  }

  function iniciarTimerReenvioOtp(segundos) {
    detenerTimerReenvioOtp();
    _CONTACTO_STATE.resendSegs = Math.max(0, Math.round(Number(segundos || 45)));
    actualizarBotonReenvioOtp();
    if (_CONTACTO_STATE.resendSegs <= 0) return;
    _CONTACTO_STATE.resendTimerId = setInterval(function() {
      _CONTACTO_STATE.resendSegs = Math.max(0, _CONTACTO_STATE.resendSegs - 1);
      actualizarBotonReenvioOtp();
      if (_CONTACTO_STATE.resendSegs <= 0) detenerTimerReenvioOtp();
    }, 1000);
  }

  function aplicarIdiomaModalContacto(lang) {
    var dict = I18N_MODAL_CONTACTO[lang === 'zh' ? 'zh' : 'es'] || I18N_MODAL_CONTACTO.es;
    var setTxt = function(id, txt) { var el = document.getElementById(id); if (el) el.textContent = txt; };
    var setPh = function(id, txt) { var el = document.getElementById(id); if (el) el.placeholder = txt; };
    setTxt('contactoModalTitle', dict.title);
    setTxt('contactoModalSubtitle', dict.subtitle);
    setTxt('tabContactoWa', dict.tab_wa);
    setTxt('tabContactoEmail', dict.tab_email);
    setTxt('lblContactoMotivo', dict.lbl_motivo);
    setTxt('lblContactoNombre', dict.lbl_nombre);
    setPh('contactoNombre', dict.ph_nombre);
    setTxt('lblContactoTelefono', dict.lbl_tel);
    setPh('contactoTelefono', dict.ph_tel);
    setTxt('hintContactoTelefono', dict.hint_tel);
    setTxt('lblContactoEmail', dict.lbl_email);
    setPh('contactoEmail', dict.ph_email);
    setTxt('lblContactoMensaje', dict.lbl_msg);
    setPh('contactoMensaje', dict.ph_msg);
    if (!_CONTACTO_STATE.enviando) setTxt('btnEnviarContactoWeb', dict.btn_send);
    var secWaBtn = document.querySelector('#contactoSecWa button');
    if (secWaBtn) secWaBtn.textContent = dict.sec_wa;
    var secMailBtn = document.getElementById('btnCopiarEmailContacto');
    if (secMailBtn) secMailBtn.textContent = dict.sec_email;
    var esOtpEmail = _CONTACTO_STATE.canalOtp === 'email';
    setTxt('contactoOtpTitle', esOtpEmail ? dict.otp_title_email : dict.otp_title);
    var descEl = document.getElementById('contactoOtpDesc');
    if (descEl) {
      var pre = esOtpEmail ? dict.otp_desc_email_pre : dict.otp_desc_pre;
      var post = esOtpEmail ? dict.otp_desc_email_post : dict.otp_desc_post;
      var maskVal = _CONTACTO_STATE.destinoMascara || _CONTACTO_STATE.telefonoMascara || '';
      descEl.innerHTML = escHtml(pre) + '<strong id="contactoOtpMask">' + escHtml(maskVal) + '</strong>' + escHtml(post);
    }
    if (!_CONTACTO_STATE.enviando) setTxt('btnConfirmarOtpWeb', dict.otp_btn);
    setTxt('btnCorregirNumeroWeb', esOtpEmail ? dict.otp_fix_email : dict.otp_fix_num);
    setTxt('btnEscapeEmailDesdeOtp', esOtpEmail ? dict.otp_escape_wa : dict.otp_escape_email);
    actualizarBotonReenvioOtp();
    setTxt('contactoSuccessTitle', dict.ok_title);
    var okMsgEl = document.getElementById('contactoSuccessMsg');
    if (okMsgEl) okMsgEl.textContent = _CONTACTO_STATE.canalOtp === 'email' ? dict.ok_msg_email : dict.ok_msg_wa;
    setTxt('btnCerrarContactoOk', dict.ok_close);
    var sel = document.getElementById('contactoPerfilSelect');
    if (sel) {
      Array.from(sel.options).forEach(function(opt) {
        if (opt.value === 'mayorista') opt.textContent = dict.opt_mayorista;
        if (opt.value === 'emprender') opt.textContent = dict.opt_emprender;
        if (opt.value === 'minorista') opt.textContent = dict.opt_minorista;
        if (opt.value === 'productores') opt.textContent = dict.opt_productores;
      });
    }
    aplicarContextoPerfilModal();
  }

  function aplicarContextoPerfilModal() {
    var dict = dictModalActual();
    var sel = document.getElementById('contactoPerfilSelect');
    var perfilAct = (sel && sel.value) || _CONTACTO_STATE.perfil || 'mayorista';
    var esProd = perfilAct === 'productores';
    var esPoolInv = perfilAct === 'mayorista' && _CONTACTO_STATE.submotivo === 'pool_invitacion_mayorista';
    var setTxt = function(id, txt) { var el = document.getElementById(id); if (el) el.textContent = txt; };
    var setPh = function(id, txt) { var el = document.getElementById(id); if (el) el.placeholder = txt; };
    var artBox = document.getElementById('contactoArtRefBox');

    if (esProd) {
      setTxt('contactoModalSubtitle', dict.prod_subtitle);
      setTxt('lblContactoNombre', dict.prod_lbl_nombre);
      setPh('contactoNombre', dict.prod_ph_nombre);
      setPh('contactoEmail', dict.prod_ph_email);
      setTxt('lblContactoMensaje', dict.prod_lbl_msg);
      setPh('contactoMensaje', dict.prod_ph_msg);
    } else if (esPoolInv) {
      setTxt('contactoModalSubtitle', dict.pool_inv_subtitle);
      setTxt('lblContactoNombre', dict.pool_inv_lbl_nombre);
      setPh('contactoNombre', dict.pool_inv_ph_nombre);
      setPh('contactoEmail', dict.ph_email);
      setTxt('lblContactoMensaje', dict.lbl_msg);
      setPh('contactoMensaje', dict.ph_msg);
      if (artBox && _CONTACTO_STATE.articuloRef) {
        artBox.textContent = '📦 ' + _CONTACTO_STATE.articuloRef;
        artBox.style.display = '';
      }
    } else {
      setTxt('contactoModalSubtitle', dict.subtitle);
      setTxt('lblContactoNombre', dict.lbl_nombre);
      setPh('contactoNombre', dict.ph_nombre);
      setPh('contactoEmail', dict.ph_email);
      setTxt('lblContactoMensaje', dict.lbl_msg);
      setPh('contactoMensaje', dict.ph_msg);
    }
  }

  function mostrarVistaModalContacto(vista) {
    var form = document.getElementById('formContactoWeb');
    var otpView = document.getElementById('contactoOtpView');
    var okView = document.getElementById('contactoSuccessView');
    var tabs = document.querySelector('#modalContactoWeb .contacto-tabs');
    if (form) form.style.display = vista === 'form' ? '' : 'none';
    if (otpView) otpView.style.display = vista === 'otp' ? '' : 'none';
    if (okView) okView.style.display = vista === 'ok' ? '' : 'none';
    if (tabs) tabs.style.display = vista === 'otp' ? 'none' : '';
  }

  function cambiarCanalContacto(canal) {
    var c = canal === 'email' ? 'email' : 'whatsapp';
    _CONTACTO_STATE.canal = c;
    var tabWa = document.getElementById('tabContactoWa');
    var tabMail = document.getElementById('tabContactoEmail');
    var grpTel = document.getElementById('grpContactoTelefono');
    var grpMail = document.getElementById('grpContactoEmail');
    var secWa = document.getElementById('contactoSecWa');
    var secMail = document.getElementById('contactoSecEmail');
    var btnSend = document.getElementById('btnEnviarContactoWeb');
    if (tabWa) { tabWa.classList.toggle('active', c === 'whatsapp'); tabWa.setAttribute('aria-selected', String(c === 'whatsapp')); }
    if (tabMail) { tabMail.classList.toggle('active', c === 'email'); tabMail.setAttribute('aria-selected', String(c === 'email')); }
    if (grpTel) grpTel.style.display = c === 'whatsapp' ? '' : 'none';
    if (grpMail) grpMail.style.display = c === 'email' ? '' : 'none';
    if (secWa) secWa.style.display = c === 'whatsapp' ? '' : 'none';
    if (secMail) secMail.style.display = c === 'email' ? '' : 'none';
    if (btnSend) {
      btnSend.className = 'btn contacto-submit-btn ' + (c === 'whatsapp' ? 'btn-wa' : 'btn-plum');
    }
    var errBox = document.getElementById('contactoErrorBox');
    if (errBox) { errBox.style.display = 'none'; errBox.innerHTML = ''; }
    mostrarVistaModalContacto('form');
  }

  function abrirModalContacto(opts) {
    opts = opts || {};
    var modal = document.getElementById('modalContactoWeb');
    if (!modal) return;
    detenerTimerReenvioOtp();
    var perfil = WA_PLANTILLAS[opts.perfil] ? opts.perfil : (WA_PLANTILLAS[obtenerPageId()] ? obtenerPageId() : 'mayorista');
    var canal = opts.canal === 'email' ? 'email' : 'whatsapp';
    _CONTACTO_STATE.perfil = perfil;
    _CONTACTO_STATE.submotivo = opts.submotivo || '';
    _CONTACTO_STATE.origen = opts.origen || obtenerPageId();
    _CONTACTO_STATE.articuloRef = opts.articuloRef || '';
    _CONTACTO_STATE.openedAt = Date.now();
    _CONTACTO_STATE.enviando = false;
    _CONTACTO_STATE.codigoConsultaPendiente = '';
    _CONTACTO_STATE.telefonoMascara = '';
    _CONTACTO_STATE.destinoMascara = '';
    _CONTACTO_STATE.canalOtp = canal;

    var errBox = document.getElementById('contactoErrorBox');
    var otpErr = document.getElementById('contactoOtpErrorBox');
    var otpInp = document.getElementById('contactoOtpInput');
    var sel = document.getElementById('contactoPerfilSelect');
    var msgEl = document.getElementById('contactoMensaje');
    var artBox = document.getElementById('contactoArtRefBox');
    var hpEl = document.getElementById('contactoHoneypot');
    if (errBox) { errBox.style.display = 'none'; errBox.innerHTML = ''; }
    if (otpErr) { otpErr.style.display = 'none'; otpErr.textContent = ''; }
    if (otpInp) otpInp.value = '';
    if (sel) sel.value = perfil;
    if (hpEl) hpEl.value = '';
    if (artBox) {
      if (_CONTACTO_STATE.articuloRef) {
        artBox.textContent = '📦 ' + _CONTACTO_STATE.articuloRef;
        artBox.style.display = '';
      } else {
        artBox.style.display = 'none';
      }
    }
    if (msgEl) {
      msgEl.value = opts.mensajeInicial ? String(opts.mensajeInicial) : '';
    }
    aplicarIdiomaModalContacto(obtenerIdiomaActual());
    cambiarCanalContacto(canal);

    modal.classList.add('open');
    document.body.style.overflow = 'hidden';
    registrarTelemetriaSitio('apertura_modal_contacto_' + canal, {
      termino_busqueda: _CONTACTO_STATE.origen,
      detalle: 'Modal contacto (' + canal + ' / ' + perfil + ') desde ' + obtenerPagePath()
    });
    setTimeout(function() {
      var nom = document.getElementById('contactoNombre');
      if (nom) nom.focus();
    }, 60);
  }

  function cerrarModalContacto() {
    var modal = document.getElementById('modalContactoWeb');
    if (!modal) return;
    detenerTimerReenvioOtp();
    modal.classList.remove('open');
    document.body.style.overflow = '';
  }

  function volverACorregirNumeroContacto() {
    detenerTimerReenvioOtp();
    var targetCanal = _CONTACTO_STATE.canalOtp === 'email' ? 'email' : 'whatsapp';
    cambiarCanalContacto(targetCanal);
    setTimeout(function() {
      var el = document.getElementById(targetCanal === 'email' ? 'contactoEmail' : 'contactoTelefono');
      if (el) el.focus();
    }, 50);
  }

  function escaparAEmailDesdeOtp() {
    detenerTimerReenvioOtp();
    var nextCanal = _CONTACTO_STATE.canal === 'email' ? 'whatsapp' : 'email';
    if (document.getElementById('contactoOtpView')?.style.display !== 'none') {
      nextCanal = _CONTACTO_STATE.canalOtp === 'email' ? 'whatsapp' : 'email';
    }
    _CONTACTO_STATE.canalOtp = nextCanal;
    cambiarCanalContacto(nextCanal);
    setTimeout(function() {
      var el = document.getElementById(nextCanal === 'email' ? 'contactoEmail' : 'contactoTelefono');
      if (el) el.focus();
    }, 50);
  }

  function abrirWhatsappAppExterna() {
    var sel = document.getElementById('contactoPerfilSelect');
    var perfil = (sel && WA_PLANTILLAS[sel.value]) ? sel.value : (_CONTACTO_STATE.perfil || 'mayorista');
    var msgEl = document.getElementById('contactoMensaje');
    var nomEl = document.getElementById('contactoNombre');
    var custom = msgEl && msgEl.value.trim() ? msgEl.value.trim() : '';
    var texto = custom
      ? (WA_PLANTILLAS[perfil] + (nomEl && nomEl.value.trim() ? nomEl.value.trim() + ' — ' : '') + custom)
      : WA_PLANTILLAS[perfil];
    registrarTelemetriaSitio('clic_whatsapp_externo_' + perfil, {
      termino_busqueda: _CONTACTO_STATE.origen || obtenerPageId(),
      detalle: 'App externa WA ' + perfil + ' desde ' + obtenerPagePath()
    });
    var url = 'https://wa.me/' + WA_PHONE + '?text=' + encodeURIComponent(texto);
    window.open(url, '_blank', 'noopener');
  }

  function copiarEmailContacto() {
    var dict = dictModalActual();
    var btn = document.getElementById('btnCopiarEmailContacto');
    var marcar = function() {
      if (!btn) return;
      btn.textContent = dict.copied_email;
      setTimeout(function() { btn.textContent = dict.sec_email; }, 2200);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(EMAIL_DESTINO).then(marcar).catch(marcar);
    } else {
      var ta = document.createElement('textarea');
      ta.value = EMAIL_DESTINO;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (_) {}
      document.body.removeChild(ta);
      marcar();
    }
    registrarTelemetriaSitio('copiar_email_contacto', {
      termino_busqueda: _CONTACTO_STATE.origen || obtenerPageId(),
      detalle: 'Copió email ' + EMAIL_DESTINO + ' desde ' + obtenerPagePath()
    });
  }

  function mostrarErrorConFallback(errBox, msg, incluirFallback) {
    if (!errBox) return;
    var dict = dictModalActual();
    var esEmailAct = _CONTACTO_STATE.canal === 'email' || (_CONTACTO_STATE.canalOtp === 'email' && document.getElementById('contactoOtpView')?.style.display !== 'none');
    var altLbl = esEmailAct ? dict.fb_switch_wa : dict.fb_email;
    errBox.innerHTML = '<div>' + escHtml(msg) + '</div>' + (incluirFallback ? (
      '<div class="contacto-fallback-box">' +
        '<button type="button" class="contacto-fallback-btn" onclick="window.LAMDAWeb.escaparAEmailDesdeOtp()">' + escHtml(altLbl) + '</button>' +
        '<button type="button" class="contacto-fallback-btn" onclick="window.LAMDAWeb.abrirWhatsappAppExterna()">' + escHtml(dict.fb_wa) + '</button>' +
      '</div>'
    ) : '');
    errBox.style.display = '';
  }

  function enviarFormularioContacto(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (_CONTACTO_STATE.enviando) return false;
    var dict = dictModalActual();
    var errBox = document.getElementById('contactoErrorBox');
    if (errBox) { errBox.style.display = 'none'; errBox.innerHTML = ''; }

    var sel = document.getElementById('contactoPerfilSelect');
    var perfil = (sel && sel.value) || _CONTACTO_STATE.perfil || 'mayorista';
    var canal = _CONTACTO_STATE.canal === 'email' ? 'email' : 'whatsapp';
    var nombre = (document.getElementById('contactoNombre')?.value || '').trim();
    var telLocal = normalizarDigitosTelAR(document.getElementById('contactoTelefono')?.value || '');
    var email = (document.getElementById('contactoEmail')?.value || '').trim();
    var mensaje = (document.getElementById('contactoMensaje')?.value || '').trim();
    var hpVal = (document.getElementById('contactoHoneypot')?.value || '').trim();

    if (nombre.length < 2) { mostrarErrorConFallback(errBox, dict.err_nombre, false); return false; }
    if (canal === 'whatsapp' && telLocal.length !== 10) { mostrarErrorConFallback(errBox, dict.err_tel, false); return false; }
    if (canal === 'email' && !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}$/.test(email)) { mostrarErrorConFallback(errBox, dict.err_email, false); return false; }
    if (mensaje.length < 5) { mostrarErrorConFallback(errBox, dict.err_msg, false); return false; }

    var btnSend = document.getElementById('btnEnviarContactoWeb');
    _CONTACTO_STATE.enviando = true;
    if (btnSend) {
      btnSend.disabled = true;
      btnSend.textContent = canal === 'email' ? dict.btn_sending_otp_email : dict.btn_sending_otp;
    }

    var baseApi = resolverBaseApiWebContacto();
    var targetUrl = baseApi + '/iniciar-otp';
    var payload = {
      canal_preferido: canal,
      perfil: perfil,
      pagina_origen: obtenerPagePath(),
      origen_cta: _CONTACTO_STATE.origen || null,
      articulo_referencia: _CONTACTO_STATE.articuloRef || null,
      nombre: nombre,
      telefono: canal === 'whatsapp' ? ('549' + telLocal) : '',
      email: canal === 'email' ? email : '',
      mensaje: mensaje,
      lamda_hp_x9k2: hpVal,
      elapsed_ms: _CONTACTO_STATE.openedAt ? (Date.now() - _CONTACTO_STATE.openedAt) : 3000
    };

    fetch(targetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function(res) {
      return res.json().catch(function() { return {}; }).then(function(json) {
        if (!res.ok || !json.success) {
          var err = new Error(json.message || json.error || dict.err_net);
          err.fallback_sugerido = Boolean(json.fallback_sugerido);
          throw err;
        }
        return json;
      });
    }).then(function(json) {
      if (json.requiere_otp) {
        _CONTACTO_STATE.codigoConsultaPendiente = json.codigo_consulta || '';
        _CONTACTO_STATE.canalOtp = json.canal_otp || canal;
        var maskFallback = canal === 'email' ? email : ('+54 9 ' + formatearTelARDisplay(telLocal));
        _CONTACTO_STATE.destinoMascara = json.destino_mascara || json.email_mascara || json.telefono_mascara || maskFallback;
        _CONTACTO_STATE.telefonoMascara = _CONTACTO_STATE.destinoMascara;
        var otpInp = document.getElementById('contactoOtpInput');
        var otpErr = document.getElementById('contactoOtpErrorBox');
        if (otpInp) otpInp.value = '';
        if (otpErr) {
          otpErr.style.background = '';
          otpErr.style.borderColor = '';
          otpErr.style.color = '';
          otpErr.style.display = 'none';
          otpErr.textContent = '';
        }
        aplicarIdiomaModalContacto(obtenerIdiomaActual());
        mostrarVistaModalContacto('otp');
        iniciarTimerReenvioOtp(json.cooldown_segundos || (canal === 'email' ? 60 : 45));
        setTimeout(function() { if (otpInp) otpInp.focus(); }, 60);
        registrarTelemetriaSitio('inicio_otp_contacto_web_' + canal + '_' + perfil, {
          termino_busqueda: json.codigo_consulta || '',
          detalle: 'OTP ' + canal + ' iniciado (' + (json.codigo_consulta || '') + ') desde ' + obtenerPagePath()
        });
      } else {
        var okMsgEl = document.getElementById('contactoSuccessMsg');
        var codeEl = document.getElementById('contactoSuccessCode');
        if (okMsgEl) okMsgEl.textContent = dict.ok_msg;
        if (codeEl) codeEl.textContent = dict.ok_ref + (json.codigo_consulta || 'OK');
        mostrarVistaModalContacto('ok');
        registrarTelemetriaSitio('envio_contacto_web_' + perfil, {
          termino_busqueda: canal,
          detalle: 'Consulta enviada (' + (json.codigo_consulta || 'OK') + ') vía modal ' + canal + ' desde ' + obtenerPagePath()
        });
      }
    }).catch(function(err) {
      mostrarErrorConFallback(errBox, err.message || dict.err_net, Boolean(err.fallback_sugerido));
    }).finally(function() {
      _CONTACTO_STATE.enviando = false;
      if (btnSend) { btnSend.disabled = false; btnSend.textContent = dict.btn_send; }
    });

    return false;
  }

  function confirmarOtpContacto(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (_CONTACTO_STATE.enviando) return false;
    var dict = dictModalActual();
    var otpInp = document.getElementById('contactoOtpInput');
    var otpErr = document.getElementById('contactoOtpErrorBox');
    var btnOk = document.getElementById('btnConfirmarOtpWeb');
    var codigo = String(otpInp ? otpInp.value : '').replace(/\\D/g, '').slice(0, 4);
    if (otpErr) {
      otpErr.style.background = '';
      otpErr.style.borderColor = '';
      otpErr.style.color = '';
      otpErr.style.display = 'none';
      otpErr.textContent = '';
    }
    if (codigo.length !== 4) {
      if (otpErr) { otpErr.textContent = dict.err_otp_len; otpErr.style.display = ''; }
      return false;
    }

    _CONTACTO_STATE.enviando = true;
    if (btnOk) { btnOk.disabled = true; btnOk.textContent = dict.otp_verifying; }

    fetch(resolverBaseApiWebContacto() + '/confirmar-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        codigo_consulta: _CONTACTO_STATE.codigoConsultaPendiente,
        codigo: codigo
      })
    }).then(function(res) {
      return res.json().catch(function() { return {}; }).then(function(json) {
        if (!res.ok || !json.success) {
          throw new Error(json.message || dict.err_net);
        }
        return json;
      });
    }).then(function(json) {
      detenerTimerReenvioOtp();
      var okMsgEl = document.getElementById('contactoSuccessMsg');
      var codeEl = document.getElementById('contactoSuccessCode');
      var esEmailOk = (json.canal_preferido || _CONTACTO_STATE.canalOtp) === 'email';
      if (okMsgEl) okMsgEl.textContent = esEmailOk ? dict.ok_msg_email : dict.ok_msg_wa;
      if (codeEl) codeEl.textContent = dict.ok_ref + (json.codigo_consulta || _CONTACTO_STATE.codigoConsultaPendiente || 'OK');
      mostrarVistaModalContacto('ok');
      registrarTelemetriaSitio('envio_contacto_web_verificado_' + (_CONTACTO_STATE.perfil || 'mayorista'), {
        termino_busqueda: json.codigo_consulta || '',
        detalle: 'Consulta ' + (esEmailOk ? 'Email' : 'WA') + ' verificada OTP (' + (json.codigo_consulta || '') + ') desde ' + obtenerPagePath()
      });
    }).catch(function(err) {
      if (otpErr) {
        otpErr.textContent = err.message || dict.err_net;
        otpErr.style.display = '';
      }
      if (otpInp) { otpInp.value = ''; otpInp.focus(); }
    }).finally(function() {
      _CONTACTO_STATE.enviando = false;
      if (btnOk) { btnOk.disabled = false; btnOk.textContent = dict.otp_btn; }
    });

    return false;
  }

  function reenviarOtpContacto() {
    if (_CONTACTO_STATE.enviando || _CONTACTO_STATE.resendSegs > 0) return;
    var dict = dictModalActual();
    var otpErr = document.getElementById('contactoOtpErrorBox');
    var btn = document.getElementById('btnReenviarOtpWeb');
    if (otpErr) { otpErr.style.display = 'none'; otpErr.textContent = ''; }
    if (btn) btn.disabled = true;

    fetch(resolverBaseApiWebContacto() + '/reenviar-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codigo_consulta: _CONTACTO_STATE.codigoConsultaPendiente })
    }).then(function(res) {
      return res.json().catch(function() { return {}; }).then(function(json) {
        if (!res.ok || !json.success) {
          var err = new Error(json.message || json.error || dict.err_net);
          err.fallback_sugerido = Boolean(json.fallback_sugerido);
          throw err;
        }
        return json;
      });
    }).then(function(json) {
      var esEmailR = (json.canal_otp || _CONTACTO_STATE.canalOtp) === 'email';
      iniciarTimerReenvioOtp(json.cooldown_segundos || (esEmailR ? 60 : 45));
      if (otpErr) {
        otpErr.style.background = '#ecfdf5';
        otpErr.style.borderColor = '#6ee7b7';
        otpErr.style.color = '#065f46';
        otpErr.textContent = esEmailR ? dict.otp_resent_ok_email : dict.otp_resent_ok;
        otpErr.style.display = '';
        setTimeout(function() {
          if (otpErr) {
            otpErr.style.background = '';
            otpErr.style.borderColor = '';
            otpErr.style.color = '';
          }
        }, 3500);
      }
    }).catch(function(err) {
      mostrarErrorConFallback(otpErr, err.message || dict.err_net, Boolean(err.fallback_sugerido));
      actualizarBotonReenvioOtp();
    });
  }

  function abrirWhatsappPerfil(perfil, origen, textoCustom) {
    var key = WA_PLANTILLAS[perfil] ? perfil : 'mayorista';
    registrarTelemetriaSitio('clic_whatsapp_' + key, {
      termino_busqueda: origen || obtenerPageId(),
      detalle: 'WA ' + key + ' desde ' + obtenerPagePath() + ' (' + (origen || 'cta') + ')'
    });
    abrirModalContacto({
      canal: 'whatsapp',
      perfil: key,
      origen: origen || obtenerPageId(),
      mensajeInicial: textoCustom || ''
    });
  }

  function abrirModalInvitacionPoolMayorista(origen) {
    var dict = dictModalActual();
    registrarTelemetriaSitio('clic_invitacion_pool_mayorista', {
      termino_busqueda: origen || 'home_convivencia_pool',
      detalle: 'Solicitud invitación Pool Mayorista desde ' + obtenerPagePath()
    });
    abrirModalContacto({
      canal: 'whatsapp',
      perfil: 'mayorista',
      submotivo: 'pool_invitacion_mayorista',
      origen: origen || 'home_convivencia_pool',
      articuloRef: dict.pool_inv_ref,
      mensajeInicial: dict.pool_inv_msg_tpl
    });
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

  function pausarVideoEmprender() {
    var vid = document.getElementById('emprenderVideoExplicativo');
    if (vid) {
      try { vid.pause(); } catch (_) {}
    }
  }

  function abrirModalVideoEmprender(origen) {
    var modal = document.getElementById('modalVideoEmprender');
    if (!modal) return;
    modal.classList.add('open');
    document.body.style.overflow = 'hidden';
    var vid = document.getElementById('emprenderVideoExplicativo');
    if (vid) {
      try {
        vid.muted = false;
        var p = vid.play();
        if (p && typeof p.catch === 'function') p.catch(function() {});
      } catch (_) {}
    }
    registrarTelemetriaSitio('apertura_video_emprender', {
      termino_busqueda: origen || 'hero_emprender',
      detalle: 'Apertura lightbox video explicativo desde ' + (origen || obtenerPagePath())
    });
  }

  function cerrarModalVideoEmprender() {
    pausarVideoEmprender();
    var modal = document.getElementById('modalVideoEmprender');
    if (modal) modal.classList.remove('open');
    document.body.style.overflow = '';
  }

  function pedirPruebaDesdeVideoEmprender() {
    cerrarModalVideoEmprender();
    abrirWhatsappPerfil('emprender', 'modal_video_emprender');
  }

  window.LAMDAWeb = {
    registrarTelemetriaSitio: registrarTelemetriaSitio,
    abrirWhatsappPerfil: abrirWhatsappPerfil,
    abrirModalVideoEmprender: abrirModalVideoEmprender,
    cerrarModalVideoEmprender: cerrarModalVideoEmprender,
    pedirPruebaDesdeVideoEmprender: pedirPruebaDesdeVideoEmprender,
    abrirModalContacto: abrirModalContacto,
    abrirModalInvitacionPoolMayorista: abrirModalInvitacionPoolMayorista,
    cerrarModalContacto: cerrarModalContacto,
    cambiarCanalContacto: cambiarCanalContacto,
    copiarEmailContacto: copiarEmailContacto,
    abrirWhatsappAppExterna: abrirWhatsappAppExterna,
    enviarFormularioContacto: enviarFormularioContacto,
    confirmarOtpContacto: confirmarOtpContacto,
    reenviarOtpContacto: reenviarOtpContacto,
    volverACorregirNumeroContacto: volverACorregirNumeroContacto,
    escaparAEmailDesdeOtp: escaparAEmailDesdeOtp,
    aplicarIdiomaModalContacto: aplicarIdiomaModalContacto,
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

    // Máscara inteligente de celular argentino (+54 9)
    var selPerfil = document.getElementById('contactoPerfilSelect');
    if (selPerfil) {
      selPerfil.addEventListener('change', function() {
        _CONTACTO_STATE.perfil = selPerfil.value || 'mayorista';
        if (_CONTACTO_STATE.submotivo === 'pool_invitacion_mayorista' && selPerfil.value !== 'mayorista') {
          _CONTACTO_STATE.submotivo = '';
          _CONTACTO_STATE.articuloRef = '';
          var artBox = document.getElementById('contactoArtRefBox');
          if (artBox) { artBox.textContent = ''; artBox.style.display = 'none'; }
        }
        aplicarContextoPerfilModal();
      });
    }

    var telInput = document.getElementById('contactoTelefono');
    if (telInput) {
      var aplicarMascaraTel = function() {
        var fmt = formatearTelARDisplay(telInput.value);
        if (telInput.value !== fmt) telInput.value = fmt;
      };
      telInput.addEventListener('input', aplicarMascaraTel);
      telInput.addEventListener('paste', function() { setTimeout(aplicarMascaraTel, 0); });
    }

    // Input OTP 4 dígitos con auto-submit al completar
    var otpInput = document.getElementById('contactoOtpInput');
    if (otpInput) {
      otpInput.addEventListener('input', function() {
        var solo = String(otpInput.value || '').replace(/\\D/g, '').slice(0, 4);
        if (otpInput.value !== solo) otpInput.value = solo;
        if (solo.length === 4 && !_CONTACTO_STATE.enviando && _CONTACTO_STATE.codigoConsultaPendiente) {
          confirmarOtpContacto();
        }
      });
    }

    // Cerrar modales con Escape o clic afuera
    document.querySelectorAll('.modal-backdrop').forEach(function(bd) {
      bd.addEventListener('click', function(ev) {
        if (ev.target === bd) {
          if (bd.id === 'modalVideoEmprender') pausarVideoEmprender();
          bd.classList.remove('open');
          document.body.style.overflow = '';
        }
      });
    });
    document.addEventListener('keydown', function(ev) {
      if (ev.key === 'Escape') {
        if (document.getElementById('modalVideoEmprender')?.classList.contains('open')) {
          pausarVideoEmprender();
        }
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
