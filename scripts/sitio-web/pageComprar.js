/**
 * Página dedicada /comprar — Consumo Personal y Pequeños Elaboradores (B2C)
 * Español natural limpio (SIN selector ES / 中文, SIN jerga mayorista).
 */

const { SITE_URL, WHATSAPP_DISPLAY } = require('./configWeb');
const { renderLayoutWeb, renderizarTarjetasTiendasActivasSSR } = require('./layoutBase');

function generarPaginaComprar(nodosActivos = []) {
    const title = 'Comprar Frutos Secos Online en La Plata | Tiendas LAMDA';
    const description = 'Comprá frutos secos, mixes, semillas y cereales fraccionados con envío a domicilio o retiro en tiendas activas de La Plata y Berisso.';

    const jsonLd = {
        '@context': 'https://schema.org',
        '@graph': [
            {
                '@type': 'CollectionPage',
                '@id': `${SITE_URL}/comprar#page`,
                url: `${SITE_URL}/comprar`,
                name: title,
                description,
                inLanguage: 'es-AR',
                isPartOf: { '@id': `${SITE_URL}/#website` }
            },
            {
                '@type': 'ItemList',
                name: 'Tiendas online activas de alimentos saludables LAMDA',
                itemListElement: nodosActivos.map((n, idx) => ({
                    '@type': 'ListItem',
                    position: idx + 1,
                    name: n.nombre_marca,
                    url: n.url_tienda
                }))
            },
            {
                '@type': 'BreadcrumbList',
                itemListElement: [
                    { '@type': 'ListItem', position: 1, name: 'Inicio', item: `${SITE_URL}/` },
                    { '@type': 'ListItem', position: 2, name: 'Comprar online', item: `${SITE_URL}/comprar` }
                ]
            }
        ]
    };

    const bodyHtml = `
        <section class="hero-band hero-cream">
            <div class="container">
                <div style="max-width:740px;">
                    <div class="kicker-pill terracotta">Compra directa online · Consumo personal y pequeños elaboradores</div>
                    <h1 class="hero-title">Comprá frutos secos, mixes y cereales online con entrega en tu zona</h1>
                    <p class="hero-lead">
                        Si buscás comprar para tu casa o para un pequeño emprendimiento de pastelería o cocina artesanal, elegí una de las <strong>tiendas online activas</strong> abastecidas con productos frescos y fraccionados en el momento.
                    </p>
                    <div class="cta-row">
                        <a href="#tiendas-activas" class="btn btn-plum">Ver tiendas disponibles ↓</a>
                        <button type="button" class="btn btn-outline" onclick="window.LAMDAWeb.abrirWhatsappPerfil('minorista','hero_comprar')">💬 Consultar por otra zona</button>
                    </div>
                </div>
            </div>
        </section>

        <section id="tiendas-activas" class="band">
            <div class="container">
                <div class="section-head">
                    <div class="kicker">Tiendas activas hoy</div>
                    <h2>Elegí tu tienda más cercana y pedí desde el celular</h2>
                    <p>Cada tienda tiene su propio catálogo actualizado, fotos reales, precios claros y opción de retiro sin cargo o reparto a domicilio según tu zona.</p>
                </div>

                <div id="gridTiendasActivas" class="tiendas-grid">
                    ${renderizarTarjetasTiendasActivasSSR(nodosActivos)}
                </div>

                <div class="clean-card" style="margin-top:28px;display:flex;justify-content:space-between;align-items:center;gap:18px;flex-wrap:wrap;background:var(--lamda-cream);border-color:var(--lamda-cream-line);">
                    <div style="max-width:620px;">
                        <h3 style="margin-bottom:4px;">¿Estás en otra localidad o buscás un producto puntual?</h3>
                        <p>Escribinos por WhatsApp (${WHATSAPP_DISPLAY}) indicándonos tu barrio o ciudad y te orientamos sobre la opción más práctica para recibir tu pedido.</p>
                    </div>
                    <button type="button" class="btn btn-wa" onclick="window.LAMDAWeb.abrirWhatsappPerfil('minorista','pie_tiendas')">💬 Consultar por WhatsApp</button>
                </div>
            </div>
        </section>

        <section class="band band-stone">
            <div class="container">
                <div class="section-head">
                    <div class="kicker">Simple y sin vueltas</div>
                    <h2>¿Cómo funciona comprar en las tiendas online?</h2>
                </div>
                <div class="grid-3">
                    <div class="clean-card top-plum">
                        <span class="step-badge">1</span>
                        <h3>Elegís tu tienda según tu zona</h3>
                        <p>Ingresás directo desde el celular, sin necesidad de crear contraseñas ni bajar aplicaciones.</p>
                    </div>
                    <div class="clean-card top-plum">
                        <span class="step-badge">2</span>
                        <h3>Armás tu pedido fraccionado</h3>
                        <p>Sumás almendras, nueces, castañas, mixes, semillas o cereales en las presentaciones que necesitás para tu semana.</p>
                    </div>
                    <div class="clean-card top-plum">
                        <span class="step-badge">3</span>
                        <h3>Retirás o recibís en tu puerta</h3>
                        <p>Coordinás retiro en el punto del barrio o entrega a domicilio en los días disponibles de cada tienda.</p>
                    </div>
                </div>
            </div>
        </section>

        <section class="band">
            <div class="container">
                <div class="grid-2">
                    <a href="/" class="door-card">
                        <div>
                            <div class="card-tag">Comercios y gastronomía</div>
                            <h3>¿Comprás por volumen para tu local o cocina?</h3>
                            <p>Conocé nuestro abastecimiento mayorista en La Plata, Berisso y Ensenada con acceso al Portal B2B.</p>
                        </div>
                        <span class="door-link">Ir a Mayorista →</span>
                    </a>
                    <a href="/emprender" class="door-card">
                        <div>
                            <div class="card-tag sage">Emprendedores</div>
                            <h3>¿Te gustaría tener tu propia tienda online?</h3>
                            <p>Con tu marca, tus precios y tus horarios, con $0 stock inicial y toda la operativa pesada resuelta desde atrás.</p>
                        </div>
                        <span class="door-link" style="color:var(--lamda-sage-dark);">Ver cómo emprender →</span>
                    </a>
                </div>
            </div>
        </section>
    `;

    return renderLayoutWeb({
        pageId: 'comprar',
        canonicalPath: '/comprar',
        title,
        description,
        keywords: 'comprar frutos secos online la plata, mix frutos secos domicilio la plata, almendras nueces online berisso, dietetica online la plata',
        jsonLd,
        enableLangSwitcher: false,
        headerCtaHtml: `<a href="#tiendas-activas" class="hdr-cta">Ver tiendas</a>`,
        bodyHtml,
        nodosActivos,
        waFabLabel: 'Consultar zona',
        waFabPerfil: 'minorista'
    });
}

module.exports = {
    generarPaginaComprar
};
