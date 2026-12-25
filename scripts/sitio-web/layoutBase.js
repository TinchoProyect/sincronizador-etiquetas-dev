/**
 * Layout HTML base compartido para las 4 rutas canónicas de lamdaser.com
 * - Selector ES / 中文 se muestra ÚNICAMENTE cuando enableLangSwitcher === true (solo en /).
 */

const crypto = require('crypto');
const {
    SITE_URL,
    PORTAL_B2B_URL,
    WHATSAPP_DISPLAY,
    EMAIL_CONTACTO,
    DOMICILIO_DEPOSITO,
    TITULAR_FISCAL,
    NAV_ITEMS,
    escHtmlServer,
    obtenerFechaActualArg
} = require('./configWeb');
const { generarCssWeb, generarJsCoreWeb } = require('./assetsWeb');

function obtenerHashesAssetsWeb() {
    const cssHash = crypto.createHash('sha256').update(generarCssWeb(), 'utf8').digest('hex').slice(0, 10);
    const jsHash = crypto.createHash('sha256').update(generarJsCoreWeb(), 'utf8').digest('hex').slice(0, 10);
    return { cssHash, jsHash };
}

function renderizarTarjetasTiendasActivasSSR(nodosActivos = []) {
    if (!Array.isArray(nodosActivos) || nodosActivos.length === 0) {
        return `<div class="clean-card" style="grid-column:1 / -1;text-align:center;color:var(--lamda-steel);">
            <p>Consultanos por WhatsApp para conocer la tienda activa más cercana a tu zona.</p>
        </div>`;
    }
    return nodosActivos.map((n) => {
        const color = escHtmlServer(n.color_primario || '#82467E');
        const fondo = escHtmlServer(n.fondo_tarjeta || '#FFFFFF');
        const borde = escHtmlServer(n.borde_color || '#E5E5E3');
        const nombre = escHtmlServer(n.nombre_marca || '');
        const bajada = escHtmlServer(n.bajada_marca || n.subtitulo_marca || 'Tienda de alimentos saludables');
        const zona = escHtmlServer(n.barrio_zona || '');
        const slug = escHtmlServer(n.slug || '');
        const url = escHtmlServer(n.url_tienda || '#');
        const iniciales = escHtmlServer(String(n.nombre_marca || 'T').trim().slice(0, 2).toUpperCase());
        const chips = (Array.isArray(n.modalidades_labels) ? n.modalidades_labels : [])
            .map((m) => `<span class="tienda-chip">${escHtmlServer(m)}</span>`)
            .join('');
        const logoHtml = n.logo_url
            ? `<img src="${escHtmlServer(n.logo_url)}" alt="${nombre}" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='inline-flex';"><span class="tienda-logo-fallback" style="display:none;background:${color};">${iniciales}</span>`
            : `<span class="tienda-logo-fallback" style="background:${color};">${iniciales}</span>`;
        const titleHtml = n.logo_incluye_texto
            ? `<div class="tienda-brand-subname">${nombre}</div>`
            : `<h3 class="tienda-title">${nombre}</h3>`;
        return `<article class="tienda-card" style="border-top-color:${color};border-color:${borde};" data-nodo-slug="${slug}">
            <div class="tienda-logo-stage" style="background:${fondo};border-bottom-color:${borde};">
                ${logoHtml}
            </div>
            <div class="tienda-card-body">
                ${zona ? `<div class="tienda-zone">📍 ${zona}</div>` : ''}
                ${titleHtml}
                <p class="tienda-bajada">${bajada}</p>
                ${chips ? `<div class="tienda-chips">${chips}</div>` : ''}
                <a href="${url}" target="_blank" rel="noopener" class="tienda-cta" style="background:${color};" onclick="window.LAMDAWeb.registrarClicTiendaActiva('${slug}','${nombre.replace(/'/g, '')}')">Ir a la tienda →</a>
            </div>
        </article>`;
    }).join('\n');
}

function renderLayoutWeb({
    pageId,
    canonicalPath = '/',
    title,
    description,
    keywords = '',
    ogTitle,
    ogDescription,
    ogImage,
    jsonLd,
    enableLangSwitcher = false,
    headerCtaHtml = '',
    bodyHtml = '',
    extraScriptsHtml = '',
    nodosActivos = [],
    waFabLabel = 'WhatsApp',
    waFabPerfil = '',
    hideEmprenderInternalWords = false
}) {
    const canonicalUrl = `${SITE_URL}${canonicalPath === '/' ? '/' : canonicalPath}`;
    const fechaActual = obtenerFechaActualArg();
    const ogImgUrl = ogImage || `${SITE_URL}/logo_LAMDA.png`;
    const { cssHash, jsHash } = obtenerHashesAssetsWeb();

    const navHtml = NAV_ITEMS.map((item) => {
        const isCurrent = item.id === pageId;
        return `<a href="${item.href}" class="nav-link"${isCurrent ? ' aria-current="page"' : ''}>${escHtmlServer(item.label)}</a>`;
    }).join('\n                    ');

    const mobileNavHtml = NAV_ITEMS.map((item) => {
        const isCurrent = item.id === pageId;
        return `<a href="${item.href}" class="nav-link"${isCurrent ? ' aria-current="page"' : ''}>${escHtmlServer(item.label)}</a>`;
    }).join('\n                ');

    const langSwitcherDesktop = enableLangSwitcher ? `
                <div class="lang-switch" role="group" aria-label="Idioma">
                    <button type="button" id="btnLangEs" class="lang-btn active" onclick="window.setLanguage('es')">ES</button>
                    <button type="button" id="btnLangZh" class="lang-btn" onclick="window.setLanguage('zh')">中文</button>
                </div>` : '';

    const langSwitcherMobile = enableLangSwitcher ? `
                <div class="lang-switch" role="group" aria-label="Idioma móvil">
                    <button type="button" id="btnLangEsMob" class="lang-btn active" onclick="window.setLanguage('es')">ES</button>
                    <button type="button" id="btnLangZhMob" class="lang-btn" onclick="window.setLanguage('zh')">中文</button>
                </div>` : '';

    const defaultHeaderCta = headerCtaHtml || `<button type="button" class="hdr-cta" onclick="window.LAMDAWeb.abrirModalSelectorWa('header')">💬 Consultar</button>`;

    const minListHtml = (Array.isArray(nodosActivos) ? nodosActivos : []).map((n) => {
        const color = escHtmlServer(n.color_primario || '#82467E');
        const nombre = escHtmlServer(n.nombre_marca || '');
        const zona = escHtmlServer(n.barrio_zona || '');
        const slug = escHtmlServer(n.slug || '');
        const url = escHtmlServer(n.url_tienda || '#');
        return `<a class="wa-opt" href="${url}" target="_blank" rel="noopener" style="border-left:4px solid ${color};" onclick="window.LAMDAWeb.registrarClicTiendaActiva('${slug}','${nombre.replace(/'/g, '')}')">
            <strong>${nombre} →</strong>
            ${zona ? `<span>${zona}</span>` : ''}
        </a>`;
    }).join('\n');

    const waFabOnClick = waFabPerfil
        ? `window.LAMDAWeb.abrirModalContacto({ canal: 'whatsapp', perfil: '${waFabPerfil}', origen: 'fab' })`
        : `window.LAMDAWeb.abrirModalSelectorWa('fab')`;

    // Nota: en /emprender evitamos mostrar nombres de tiendas activas o la palabra "nodos" dentro del modal compartido
    const modalWaHtml = hideEmprenderInternalWords ? `
    <div id="modalSelectorWa" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="waModalTitle">
        <div class="modal-card">
            <div class="modal-head">
                <div>
                    <h3 id="waModalTitle">¿Sobre qué nos escribís?</h3>
                    <p style="font-size:13px;color:var(--lamda-steel);margin-top:2px;">Elegí tu motivo para abrir el formulario de contacto rápido con el mensaje prearmado.</p>
                </div>
                <button type="button" class="modal-close" aria-label="Cerrar" onclick="window.LAMDAWeb.cerrarModalSelectorWa()">✕</button>
            </div>
            <div id="waModalMainView" class="wa-opt-list">
                <button type="button" class="wa-opt is-recommended" onclick="window.LAMDAWeb.cerrarModalSelectorWa();window.LAMDAWeb.abrirModalContacto({ canal: 'whatsapp', perfil: 'emprender', origen: 'modal' })">
                    <strong>🚀 Abrir mi propia tienda online</strong>
                    <span>Tu marca, tus precios y tus horarios con respaldo completo de LAMDA.</span>
                </button>
                <a class="wa-opt" href="/">
                    <strong>🏪 Abastecimiento Mayorista (B2B)</strong>
                    <span>Para dietéticas, comercios, heladerías, panaderías y gastronomía.</span>
                </a>
                <a class="wa-opt" href="/comprar">
                    <strong>🛍️ Comprar para consumo personal</strong>
                    <span>Ver tiendas online disponibles con entrega o retiro.</span>
                </a>
                <a class="wa-opt" href="/productores">
                    <strong>🌾 Productores y Pool Mayorista</strong>
                    <span>Distribución directa y rondas programadas en Gran La Plata.</span>
                </a>
            </div>
        </div>
    </div>` : `
    <div id="modalSelectorWa" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="waModalTitle">
        <div class="modal-card">
            <div class="modal-head">
                <div>
                    <h3 id="waModalTitle">¿Sobre qué nos escribís?</h3>
                    <p style="font-size:13px;color:var(--lamda-steel);margin-top:2px;">Elegí tu motivo en un toque para escribirnos sin salir de la página (o abrir WhatsApp si estás en el celular).</p>
                </div>
                <button type="button" class="modal-close" aria-label="Cerrar" onclick="window.LAMDAWeb.cerrarModalSelectorWa()">✕</button>
            </div>
            <div id="waModalMainView" class="wa-opt-list">
                <button type="button" class="wa-opt${pageId === 'mayorista' ? ' is-recommended' : ''}" onclick="window.LAMDAWeb.cerrarModalSelectorWa();window.LAMDAWeb.abrirModalContacto({ canal: 'whatsapp', perfil: 'mayorista', origen: 'modal' })">
                    <strong>🏪 Compra Mayorista / Comercio (B2B)</strong>
                    <span>Dietéticas, supermercados, heladerías, panaderías y gastronomía.</span>
                </button>
                <button type="button" class="wa-opt${pageId === 'emprender' ? ' is-recommended' : ''}" onclick="window.LAMDAWeb.cerrarModalSelectorWa();window.LAMDAWeb.abrirModalContacto({ canal: 'whatsapp', perfil: 'emprender', origen: 'modal' })">
                    <strong>🚀 Abrir mi propia tienda online</strong>
                    <span>Tu marca, tus precios y tus horarios con respaldo de LAMDA ($0 stock inicial).</span>
                </button>
                <button type="button" class="wa-opt${pageId === 'comprar' ? ' is-recommended' : ''}" onclick="window.LAMDAWeb.mostrarSubvistaMinoristaWa()">
                    <strong>🛍️ Compra Minorista / Consumo Personal</strong>
                    <span>Para tu casa o pequeños elaboradores artesanales. Ver tiendas activas online.</span>
                </button>
                <button type="button" class="wa-opt${pageId === 'productores' ? ' is-recommended' : ''}" onclick="window.LAMDAWeb.cerrarModalSelectorWa();window.LAMDAWeb.abrirModalContacto({ canal: 'whatsapp', perfil: 'productores', origen: 'modal' })">
                    <strong>🌾 Productor de Origen / Pool Mayorista</strong>
                    <span>Distribución directa en Gran La Plata o rondas de compra conjunta programadas.</span>
                </button>
            </div>
            <div id="waModalMinoristaView" style="display:none;">
                <p style="font-size:13px;font-weight:700;color:var(--lamda-ink);margin-bottom:10px;">Comprá fraccionado online en nuestras tiendas activas:</p>
                <div id="waMinoristaTiendasList" class="wa-opt-list" style="margin-bottom:12px;">
                    ${minListHtml}
                </div>
                <button type="button" class="wa-opt" onclick="window.LAMDAWeb.cerrarModalSelectorWa();window.LAMDAWeb.abrirModalContacto({ canal: 'whatsapp', perfil: 'minorista', origen: 'modal_otra_zona' })">
                    <strong>💬 Consultar por otra zona o producto</strong>
                    <span>Te orientamos si llegamos a tu barrio o localidad.</span>
                </button>
                <button type="button" class="btn btn-outline btn-sm" style="margin-top:12px;" onclick="window.LAMDAWeb.volverOpcionesWa()">← Volver a opciones</button>
            </div>
        </div>
    </div>`;

    const modalContactoHtml = `
    <div id="modalContactoWeb" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="contactoModalTitle">
        <div class="modal-card modal-card-contacto">
            <div class="modal-head">
                <div>
                    <h3 id="contactoModalTitle">Escribinos a LAMDA</h3>
                    <p id="contactoModalSubtitle" style="font-size:13px;color:var(--lamda-steel);margin-top:2px;">Dejanos tu mensaje y te respondemos sin abrir aplicaciones externas.</p>
                </div>
                <button type="button" class="modal-close" aria-label="Cerrar" onclick="window.LAMDAWeb.cerrarModalContacto()">✕</button>
            </div>

            <div class="contacto-tabs" role="tablist" aria-label="Canal de respuesta">
                <button type="button" role="tab" id="tabContactoWa" class="contacto-tab active" aria-selected="true" onclick="window.LAMDAWeb.cambiarCanalContacto('whatsapp')">💬 Por WhatsApp</button>
                <button type="button" role="tab" id="tabContactoEmail" class="contacto-tab" aria-selected="false" onclick="window.LAMDAWeb.cambiarCanalContacto('email')">✉ Por Email</button>
            </div>

            <form id="formContactoWeb" onsubmit="return window.LAMDAWeb.enviarFormularioContacto(event)" novalidate>
                <input type="text" name="lamda_hp_x9k2" id="contactoHoneypot" tabindex="-1" autocomplete="new-password" data-lpignore="true" data-1p-ignore="true" aria-hidden="true" style="position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;">

                <div class="contacto-field">
                    <label id="lblContactoMotivo" for="contactoPerfilSelect">Motivo</label>
                    <select id="contactoPerfilSelect" class="contacto-input">
                        <option value="mayorista">Compra Mayorista / Comercio (B2B)</option>
                        <option value="emprender">Abrir mi propia tienda online</option>
                        <option value="minorista">Compra Minorista / Consumo Personal</option>
                        <option value="productores">Productor de Origen / Pool Mayorista</option>
                    </select>
                </div>

                <div id="contactoArtRefBox" class="contacto-art-ref" style="display:none;"></div>

                <div class="contacto-field">
                    <label id="lblContactoNombre" for="contactoNombre">Tu nombre *</label>
                    <input type="text" id="contactoNombre" class="contacto-input" maxlength="120" required placeholder="Ej: Ana García">
                </div>

                <div class="contacto-field" id="grpContactoTelefono">
                    <label id="lblContactoTelefono" for="contactoTelefono">Tu WhatsApp *</label>
                    <div class="contacto-tel-wrap">
                        <span class="contacto-tel-prefix" aria-hidden="true">+54 9</span>
                        <input type="tel" id="contactoTelefono" class="contacto-tel-input" inputmode="numeric" maxlength="18" autocomplete="tel-national" placeholder="221 555-1234">
                    </div>
                    <small id="hintContactoTelefono" class="contacto-hint">Sin 0 ni 15 · 10 dígitos (ej: 221 555-1234)</small>
                </div>

                <div class="contacto-field" id="grpContactoEmail" style="display:none;">
                    <label id="lblContactoEmail" for="contactoEmail">Tu Email *</label>
                    <input type="email" id="contactoEmail" class="contacto-input" maxlength="140" placeholder="Ej: compras@tucomercio.com">
                </div>

                <div class="contacto-field">
                    <label id="lblContactoMensaje" for="contactoMensaje">Tu consulta *</label>
                    <textarea id="contactoMensaje" class="contacto-input contacto-textarea" rows="4" maxlength="1500" required placeholder="Contanos qué necesitás y tu localidad..."></textarea>
                </div>

                <div id="contactoErrorBox" class="contacto-error" role="alert" style="display:none;"></div>

                <button type="submit" id="btnEnviarContactoWeb" class="btn btn-wa contacto-submit-btn">Enviar consulta</button>

                <div class="contacto-secondary" id="contactoSecWa">
                    <button type="button" class="contacto-link-btn" onclick="window.LAMDAWeb.abrirWhatsappAppExterna()">¿Estás en el celular? Abrir directamente en la app de WhatsApp ↗</button>
                </div>
                <div class="contacto-secondary" id="contactoSecEmail" style="display:none;">
                    <button type="button" id="btnCopiarEmailContacto" class="contacto-link-btn" onclick="window.LAMDAWeb.copiarEmailContacto()">📋 Copiar correo (${EMAIL_CONTACTO})</button>
                </div>
            </form>

            <div id="contactoOtpView" class="contacto-otp-box" style="display:none;">
                <h4 id="contactoOtpTitle" class="contacto-otp-title">Confirmá tu WhatsApp</h4>
                <p id="contactoOtpDesc" class="contacto-otp-desc">
                    Te enviamos un código de 4 dígitos por WhatsApp al <strong id="contactoOtpMask"></strong> desde la cuenta oficial <strong>LAMDA</strong>.
                </p>

                <form onsubmit="return window.LAMDAWeb.confirmarOtpContacto(event)" novalidate>
                    <input type="text" id="contactoOtpInput" class="contacto-otp-input" inputmode="numeric" autocomplete="one-time-code" maxlength="4" placeholder="••••" aria-label="Código de 4 dígitos">
                    <div id="contactoOtpErrorBox" class="contacto-error" role="alert" style="display:none;"></div>
                    <button type="submit" id="btnConfirmarOtpWeb" class="btn btn-wa contacto-submit-btn">Confirmar consulta</button>
                </form>

                <div class="contacto-otp-actions">
                    <button type="button" id="btnReenviarOtpWeb" class="contacto-link-btn" onclick="window.LAMDAWeb.reenviarOtpContacto()" disabled>Reenviar código (45 s)</button>
                    <button type="button" id="btnCorregirNumeroWeb" class="contacto-link-btn" onclick="window.LAMDAWeb.volverACorregirNumeroContacto()">← Corregir número</button>
                </div>
                <div class="contacto-otp-escape">
                    <button type="button" id="btnEscapeEmailDesdeOtp" class="contacto-escape-btn" onclick="window.LAMDAWeb.escaparAEmailDesdeOtp()">✉ ¿No tenés el celular a mano? Enviar por Email</button>
                </div>
            </div>

            <div id="contactoSuccessView" class="contacto-success" style="display:none;">
                <div class="contacto-success-icon">✓</div>
                <h4 id="contactoSuccessTitle">¡Consulta enviada!</h4>
                <p id="contactoSuccessMsg">Recibimos tu consulta. Te respondemos a la brevedad.</p>
                <div id="contactoSuccessCode" class="contacto-success-code"></div>
                <div style="margin-top:14px;">
                    <button type="button" id="btnCerrarContactoOk" class="btn btn-outline btn-sm" onclick="window.LAMDAWeb.cerrarModalContacto()">Cerrar</button>
                </div>
            </div>
        </div>
    </div>`;

    return `<!DOCTYPE html>
<html lang="es">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="facebook-domain-verification" content="q6l4hs6buyz1jjfrirf264udnv4ahr" />
    <title>${escHtmlServer(title)}</title>
    <meta name="description" content="${escHtmlServer(description)}">
    ${keywords ? `<meta name="keywords" content="${escHtmlServer(keywords)}">` : ''}
    <meta name="geo.region" content="AR-B">
    <meta name="geo.placename" content="La Plata, Buenos Aires, Argentina">
    <meta property="og:type" content="website">
    <meta property="og:title" content="${escHtmlServer(ogTitle || title)}">
    <meta property="og:description" content="${escHtmlServer(ogDescription || description)}">
    <meta property="og:url" content="${escHtmlServer(canonicalUrl)}">
    <meta property="og:image" content="${escHtmlServer(ogImgUrl)}">
    <meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large">
    <link rel="canonical" href="${escHtmlServer(canonicalUrl)}">
    <link rel="sitemap" type="application/xml" title="Sitemap" href="/sitemap.xml">
    <link rel="alternate" type="text/plain" title="LLMs Summary" href="/llms.txt">
    <link rel="alternate" type="text/plain" title="LLMs Full Catalog" href="/llms-full.txt">
    <link rel="alternate" type="application/json" title="Catálogo Público JSON" href="/catalogo-publico.json">
    <link rel="icon" type="image/x-icon" sizes="48x48" href="/favicon.ico">
    <link rel="icon" type="image/png" sizes="48x48" href="/favicon-48x48.png">
    <link rel="icon" type="image/png" sizes="96x96" href="/favicon-96x96.png">
    <link rel="icon" type="image/png" sizes="192x192" href="/favicon.png">
    <link rel="apple-touch-icon" sizes="192x192" href="/icon-192.png">
    <link rel="stylesheet" href="/web-assets/lamda-web.css?v=${cssHash}">
    <script type="application/ld+json">
${JSON.stringify(jsonLd, null, 2)}
    </script>
</head>
<body data-page-id="${escHtmlServer(pageId)}">
    <header class="topbar">
        <div class="topbar-inner">
            <a href="/" class="brand-lockup" aria-label="LAMDA Inicio">
                <img src="/logo_LAMDA.png" alt="LAMDA">
                <div class="brand-sub">
                    <strong>La Plata · Buenos Aires</strong>
                    <span>Alimentos Saludables</span>
                </div>
            </a>

            <nav class="main-nav" aria-label="Navegación principal">
                ${navHtml}
            </nav>

            <div class="topbar-right">
                ${langSwitcherDesktop}
                ${defaultHeaderCta}
                <button type="button" class="menu-toggle-btn" aria-label="Abrir menú" onclick="window.LAMDAWeb.toggleMobileNav()">☰</button>
            </div>
        </div>
    </header>

    <div id="mobileNavDrawer" class="mobile-nav-drawer" aria-label="Menú móvil">
        <div class="mobile-nav-list">
            ${mobileNavHtml}
        </div>
        <div class="mobile-nav-extra">
            ${langSwitcherMobile}
            ${defaultHeaderCta.replace('class="hdr-cta', 'style="display:inline-flex" class="hdr-cta')}
        </div>
    </div>

    <main>
${bodyHtml}
    </main>

    <footer class="site-footer">
        <div class="container">
            <div class="footer-grid">
                <div class="footer-col">
                    <img src="/logo_LAMDA.png" alt="LAMDA" style="height:30px;margin-bottom:10px;display:block;">
                    <p style="max-width:340px;line-height:1.55;">
                        Frutos secos, semillas, cereales, legumbres, especias, harinas y elaboraciones propias desde La Plata para comercios, hogares, emprendedores y productores.
                    </p>
                    <p style="margin-top:8px;font-size:12.2px;">
                        ${TITULAR_FISCAL}<br>
                        Depósito: ${DOMICILIO_DEPOSITO}
                    </p>
                </div>
                <div class="footer-col">
                    <h4>Ecosistema LAMDA</h4>
                    <ul class="footer-links">
                        <li><a href="/">Abastecimiento Mayorista (B2B)</a></li>
                        <li><a href="/comprar">Comprar online (consumo personal)</a></li>
                        <li><a href="/emprender">Abrí tu propia tienda online</a></li>
                        <li><a href="/productores">Productores y Pool Mayorista</a></li>
                        <li><a href="${PORTAL_B2B_URL}" target="_blank" rel="noopener" onclick="window.LAMDAWeb.registrarClicPortalB2B('footer')">Portal Mayorista B2B ↗</a></li>
                    </ul>
                </div>
                <div class="footer-col">
                    <h4>Contacto</h4>
                    <ul class="footer-links">
                        <li><button type="button" class="footer-action-link" onclick="window.LAMDAWeb.abrirModalContacto({ canal: 'whatsapp', perfil: '${pageId}', origen: 'footer_wa' })">💬 WhatsApp: ${WHATSAPP_DISPLAY}</button></li>
                        <li><button type="button" class="footer-action-link" onclick="window.LAMDAWeb.abrirModalContacto({ canal: 'email', perfil: '${pageId}', origen: 'footer_email' })">✉ ${EMAIL_CONTACTO}</button></li>
                        <li><span style="color:var(--lamda-steel);font-size:13px;">Depósito: ${DOMICILIO_DEPOSITO}</span></li>
                    </ul>
                </div>
            </div>
            <div class="footer-bottom">
                <span><strong>LAMDA</strong> · ${DOMICILIO_DEPOSITO} · <a href="/privacidad" class="footer-legal-link">Privacidad</a> · <a href="/eliminacion-datos" class="footer-legal-link">Eliminación de datos</a></span>
                <span>Actualizado ${fechaActual} · lamdaser.com</span>
            </div>
        </div>
    </footer>

    <button type="button" class="wa-fab" onclick="${waFabOnClick}">
        <span>💬</span>
        <span>${escHtmlServer(waFabLabel)}</span>
    </button>

    ${modalWaHtml}
    ${modalContactoHtml}

    <script src="/web-assets/lamda-web-core.js?v=${jsHash}" defer></script>
    ${extraScriptsHtml}
</body>
</html>`;
}

module.exports = {
    renderLayoutWeb,
    renderizarTarjetasTiendasActivasSSR
};
