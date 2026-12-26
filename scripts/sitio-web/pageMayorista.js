/**
 * Portada principal / (y alias /institucional.html) — Abastecimiento Mayorista B2B
 * - Conserva el 100% del posicionamiento SEO histórico y el selector bilingüe ES / 中文.
 * - Incluye Política Universal de Búsqueda (Fase 49) y micro-consulta por artículo.
 */

const {
    SITE_URL,
    PORTAL_B2B_URL,
    WHATSAPP_DISPLAY,
    EMAIL_CONTACTO,
    DOMICILIO_DEPOSITO,
    TITULAR_FISCAL,
    escHtmlServer
} = require('./configWeb');
const { renderLayoutWeb } = require('./layoutBase');

function generarPaginaMayorista(articulos = [], rubros = []) {
    const title = 'LAMDA | Mayorista de Frutos Secos y Semillas en La Plata';
    const description = 'Distribuidora mayorista de frutos secos, semillas, cereales, legumbres y mixes en La Plata. Catálogo para dietéticas, gastronomía y comercios. Portal B2B.';

    const jsonLd = {
        '@context': 'https://schema.org',
        '@graph': [
            {
                '@type': 'Organization',
                '@id': `${SITE_URL}/#organization`,
                name: 'LAMDA',
                legalName: 'SERRANO MARTIN IGNACIO',
                url: `${SITE_URL}/`,
                logo: `${SITE_URL}/logo_LAMDA.png`,
                telephone: '+5492216615746',
                email: EMAIL_CONTACTO,
                address: {
                    '@type': 'PostalAddress',
                    streetAddress: 'Av. 19 N° 406',
                    addressLocality: 'La Plata',
                    addressRegion: 'Buenos Aires',
                    postalCode: '1900',
                    addressCountry: 'AR'
                }
            },
            {
                '@type': ['WholesaleStore', 'LocalBusiness'],
                '@id': `${SITE_URL}/#store`,
                name: 'LAMDA — Distribuidora Mayorista de Frutos Secos, Semillas y Alimentos Saludables',
                alternateName: ['Distribución LAMDA', 'LAMDA Frutos Secos Mayorista La Plata', 'LAMDA 批发配送'],
                description,
                url: `${SITE_URL}/`,
                image: `${SITE_URL}/logo_LAMDA.png`,
                telephone: '+5492216615746',
                email: EMAIL_CONTACTO,
                priceRange: '$$',
                address: {
                    '@type': 'PostalAddress',
                    streetAddress: 'Av. 19 N° 406',
                    addressLocality: 'La Plata',
                    addressRegion: 'Buenos Aires',
                    postalCode: '1900',
                    addressCountry: 'AR'
                },
                areaServed: ['La Plata', 'Berisso', 'Ensenada', 'City Bell', 'Gonnet', 'Villa Elisa', 'Los Hornos'],
                parentOrganization: { '@id': `${SITE_URL}/#organization` }
            },
            {
                '@type': 'WebSite',
                '@id': `${SITE_URL}/#website`,
                url: `${SITE_URL}/`,
                name: 'LAMDA',
                inLanguage: ['es-AR', 'zh-Hans'],
                publisher: { '@id': `${SITE_URL}/#organization` }
            }
        ]
    };

    const optionsRubros = rubros.map((r) => {
        const esVal = escHtmlServer(r.rubro);
        const zhVal = escHtmlServer(r.rubro_zh || r.rubro);
        return `<option value="${esVal}" data-es="${esVal} (${r.cantidad})" data-zh="${zhVal} (${r.cantidad})">${esVal} (${r.cantidad})</option>`;
    }).join('\n                        ');

    const safeCatalogJson = JSON.stringify(articulos).replace(/</g, '\\u003c');

    const bodyHtml = `
        <section class="hero-band">
            <div class="container">
                <div class="hero-grid">
                    <div>
                        <div class="kicker-pill" data-i18n="hero_kicker">Abastecimiento Mayorista y Elaboración Propia • La Plata</div>
                        <h1 class="hero-title" data-i18n="hero_title">Abastecimiento mayorista claro y previsible para tu comercio o producción</h1>
                        <p class="hero-lead" data-i18n="hero_lead">
                            Comercializamos y elaboramos <strong>frutos secos, semillas, cereales, legumbres, especias, harinas y mezclas propias</strong> para dietéticas, supermercados, autoservicios, heladerías, panaderías y gastronomía en La Plata y región.
                        </p>
                        <div class="cta-row">
                            <button type="button" class="btn btn-wa" onclick="window.LAMDAWeb.abrirWhatsappPerfil('mayorista','hero_mayorista')" data-i18n="cta_wa_may">💬 Consultar abastecimiento mayorista</button>
                            <a href="${PORTAL_B2B_URL}" target="_blank" rel="noopener" class="btn btn-outline" onclick="window.LAMDAWeb.registrarClicPortalB2B('hero_mayorista')" data-i18n="cta_portal">Ya soy cliente (Portal B2B) ↗</a>
                            <a href="#catalogo-articulos" class="btn btn-outline" data-i18n="cta_catalog">Ver catálogo ↓</a>
                        </div>
                    </div>

                    <aside class="sheet-card">
                        <h3 data-i18n="sheet_title">Ficha Operativa Mayorista</h3>
                        <div class="sheet-row">
                            <div class="sheet-lbl" data-i18n="sh1_lbl">Depósito central</div>
                            <div class="sheet-val">${DOMICILIO_DEPOSITO}</div>
                        </div>
                        <div class="sheet-row">
                            <div class="sheet-lbl" data-i18n="sh2_lbl">Sectores abastecidos</div>
                            <div class="sheet-val" data-i18n="sh2_val">Dietéticas, autoservicios, supermercados, heladerías, panaderías y gastronomía.</div>
                        </div>
                        <div class="sheet-row">
                            <div class="sheet-lbl" data-i18n="sh3_lbl">Escala y formatos</div>
                            <div class="sheet-val" data-i18n="sh3_val">Bultos cerrados, fraccionados puros, mixes, tostados, barritas y granolas (${articulos.length} presentaciones).</div>
                        </div>
                        <div class="sheet-row">
                            <div class="sheet-lbl" data-i18n="sh4_lbl">Reparto propio</div>
                            <div class="sheet-val" data-i18n="sh4_val">La Plata, City Bell, Gonnet, Villa Elisa, Los Hornos, Berisso y Ensenada.</div>
                        </div>
                    </aside>
                </div>
            </div>
        </section>

        <section class="band">
            <div class="container">
                <div class="section-head">
                    <div class="kicker" data-i18n="sec_val_kicker">01 • Cómo trabajamos</div>
                    <h2 data-i18n="sec_val_title">Dónde ponemos nuestro esfuerzo todos los días</h2>
                    <p data-i18n="sec_val_desc">Entendemos el abastecimiento como una responsabilidad cotidiana que tiene que simplificarte la jornada.</p>
                </div>
                <div class="grid-4">
                    <div class="clean-card top-plum">
                        <div class="card-tag" data-i18n="v1_tag">01 / Cuentas claras</div>
                        <h3 data-i18n="v1_title">Saldos, pagos y comprobantes al día</h3>
                        <p data-i18n="v1_desc">Presupuestos, remitos e imputaciones registrados con orden para que no pierdas tiempo conciliando cuentas.</p>
                    </div>
                    <div class="clean-card top-plum">
                        <div class="card-tag" data-i18n="v2_tag">02 / Sinceridad</div>
                        <h3 data-i18n="v2_title">Franqueza sobre plazos y stock</h3>
                        <p data-i18n="v2_desc">Hablamos claro sobre qué trabajamos y en qué plazos reales cumplimos, cuidando la confianza comercial.</p>
                    </div>
                    <div class="clean-card top-plum">
                        <div class="card-tag" data-i18n="v3_tag">03 / Cumplimiento</div>
                        <h3 data-i18n="v3_title">Entregas previsibles y respuesta directa</h3>
                        <p data-i18n="v3_desc">Avisos de salida y resolución sin vueltas ante cualquier cambio, devolución o imprevisto.</p>
                    </div>
                    <div class="clean-card top-plum">
                        <div class="card-tag" data-i18n="v4_tag">04 / Trato humano</div>
                        <h3 data-i18n="v4_title">Atención cercana antes que cantidad</h3>
                        <p data-i18n="v4_desc">Nos adaptamos al ritmo de cada mostrador o línea de elaboración gastronómica.</p>
                    </div>
                </div>

                <div class="portal-strip">
                    <div>
                        <h3 data-i18n="portal_title">¿Ya sos cliente mayorista activo?</h3>
                        <p data-i18n="portal_desc">Ingresá al Portal B2B para consultar tu lista asignada, armar pedidos y ver tu cuenta corriente en tiempo real.</p>
                    </div>
                    <div class="cta-row">
                        <a href="${PORTAL_B2B_URL}" target="_blank" rel="noopener" class="btn btn-plum" onclick="window.LAMDAWeb.registrarClicPortalB2B('portal_strip')" data-i18n="portal_btn">Ingresar a portal.lamdaser.com ↗</a>
                        <button type="button" class="btn btn-ghost-light" onclick="window.LAMDAWeb.abrirWhatsappPerfil('mayorista','portal_strip_alta')" data-i18n="portal_alta">Pedir alta mayorista</button>
                    </div>
                </div>

                <div class="convivencia-pool-card">
                    <div class="grid-2">
                        <div class="clean-card top-dark">
                            <div class="card-tag steel" data-i18n="conv_m1_tag">Modalidad 01 · Entrega inmediata</div>
                            <h3 data-i18n="conv_m1_title">Catálogo Habitual desde Stock LAMDA</h3>
                            <p data-i18n="conv_m1_desc">Reposición semanal inmediata de bultos cerrados, fraccionados puros, mixes, tostados, barritas y granolas desde nuestro depósito en La Plata.</p>
                        </div>
                        <div class="clean-card top-plum">
                            <div class="card-tag" data-i18n="conv_m2_tag">Modalidad 02 · Cupos por invitación</div>
                            <h3 data-i18n="conv_m2_title">Pool Mayorista · Lotes Directos de Origen</h3>
                            <p data-i18n="conv_m2_desc">Partidas cerradas directo de planta productora con <strong>un único precio final consolidado puesto en La Plata</strong> (flete, seguro e impuestos claros desde el inicio), beneficios por primeras cajas o volumen y recepción controlada. Hoy opera en etapa controlada por invitación prioritaria para comercios registrados.</p>
                            <button type="button" class="btn btn-outline btn-sm" style="margin-top:12px;" onclick="window.LAMDAWeb.abrirModalInvitacionPoolMayorista('home_convivencia_pool')" data-i18n="pool_inv_cta">Solicitar invitación a próximas rondas →</button>
                        </div>
                    </div>
                </div>
            </div>
        </section>

        <section class="band band-stone">
            <div class="container">
                <div class="section-head">
                    <div class="kicker" data-i18n="sec_flujos_kicker">02 • Depósito y elaboración propia</div>
                    <h2 data-i18n="sec_flujos_title">6 flujos de mercadería y producción</h2>
                    <p data-i18n="sec_flujos_desc">Infraestructura física, sala de fraccionamiento y líneas de elaboración que se adaptan tanto a la góndola como al insumo industrial.</p>
                </div>
                <div class="grid-3">
                    <div class="clean-card"><div class="card-tag" data-i18n="f1_tag">Flujo 01</div><h3 data-i18n="f1_title">Bulto Cerrado Directo</h3><p data-i18n="f1_desc">Bolsas y cajas industriales originales para heladerías, panaderías, gastronomía y alto volumen.</p></div>
                    <div class="clean-card"><div class="card-tag" data-i18n="f2_tag">Flujo 02</div><h3 data-i18n="f2_title">Fraccionados Puros</h3><p data-i18n="f2_desc">Fraccionamiento local de frutos secos, semillas, cereales, legumbres y especias listos para góndola.</p></div>
                    <div class="clean-card"><div class="card-tag" data-i18n="f3_tag">Flujo 03</div><h3 data-i18n="f3_title">Mezclas Internas (Mixes)</h3><p data-i18n="f3_desc">Elaboración propia de mixes de frutos secos y semillas con proporción controlada y rotación fresca.</p></div>
                    <div class="clean-card"><div class="card-tag" data-i18n="f4_tag">Flujo 04</div><h3 data-i18n="f4_title">Tostadero y Procesados</h3><p data-i18n="f4_desc">Procesos térmicos y tostados controlados en unidades productivas asociadas con fraccionamiento local.</p></div>
                    <div class="clean-card"><div class="card-tag" data-i18n="f5_tag">Flujo 05</div><h3 data-i18n="f5_title">Línea de Barritas</h3><p data-i18n="f5_desc">Pre-mezclas formuladas en depósito, moldeado en planta asociada y packs comerciales.</p></div>
                    <div class="clean-card"><div class="card-tag" data-i18n="f6_tag">Flujo 06</div><h3 data-i18n="f6_title">Granolas Complejas</h3><p data-i18n="f6_desc">Horneado artesanal y ensamblado posterior con frutos secos, pasas, semillas y coco.</p></div>
                </div>
            </div>
        </section>

        <section class="band">
            <div class="container">
                <div class="section-head">
                    <div class="kicker" data-i18n="sec_zonas_kicker">03 • Logística transparente</div>
                    <h2 data-i18n="sec_zonas_title">Zonas de reparto propio y despachos</h2>
                    <p data-i18n="sec_zonas_desc">Claridad total sobre dónde entregamos con camioneta propia y cómo coordinamos envíos hacia otras localidades.</p>
                </div>
                <div class="grid-2">
                    <div class="clean-card top-sage">
                        <div class="card-tag sage" data-i18n="z1_tag">Cobertura directa propia</div>
                        <h3 data-i18n="z1_title">La Plata y Gran La Plata (Vehículo propio)</h3>
                        <p data-i18n="z1_desc">Entregas programadas puerta a puerta con personal propio en:</p>
                        <div class="zone-pills">
                            <span class="zone-pill">La Plata (Casco Urbano)</span>
                            <span class="zone-pill">City Bell</span>
                            <span class="zone-pill">Gonnet</span>
                            <span class="zone-pill">Villa Elisa</span>
                            <span class="zone-pill">Los Hornos</span>
                            <span class="zone-pill">Berisso</span>
                            <span class="zone-pill">Ensenada</span>
                        </div>
                    </div>
                    <div class="clean-card top-plum">
                        <div class="card-tag" data-i18n="z2_tag">Otras localidades</div>
                        <h3 data-i18n="z2_title">¿Estás en otra ciudad o provincia?</h3>
                        <p data-i18n="z2_desc">Coordinamos despachos mayoristas mediante expresos, comisionistas o encomienda desde nuestro depósito en ${DOMICILIO_DEPOSITO}. Consultanos por tu localidad y te confirmamos la alternativa más conveniente.</p>
                    </div>
                </div>
            </div>
        </section>

        <section id="catalogo-articulos" class="band band-stone">
            <div class="container">
                <div class="section-head">
                    <div class="kicker" data-i18n="sec_cat_kicker">04 • Catálogo de referencia</div>
                    <h2 data-i18n="sec_cat_title">Artículos mayoristas disponibles (${articulos.length})</h2>
                    <p data-i18n="sec_cat_desc">Buscá por producto, familia, rubro o presentación. Tocá cualquier fila para consultarlo directo por WhatsApp con su código precargado.</p>
                </div>

                <div class="catalog-controls">
                    <input id="buscadorCatalogoInstitucional" type="text" class="cat-input" placeholder="Buscar artículo (ej: almendra, nuez, cacao, granola, 1kg, 5kg)...">
                    <select id="filtroRubroInstitucional" class="cat-select" aria-label="Filtrar por rubro">
                        <option value="" data-es="Todos los rubros" data-zh="所有类别 (Todos)">Todos los rubros</option>
                        ${optionsRubros}
                    </select>
                </div>

                <div class="cat-meta">
                    <span id="contadorResultadosCatalogo">Mostrando ${articulos.length} de ${articulos.length} presentaciones</span>
                    <span data-i18n="cat_hint">Tocá un artículo para cotizarlo por WhatsApp</span>
                </div>

                <div class="table-scroll">
                    <table class="lamda-table">
                        <thead>
                            <tr>
                                <th data-i18n="th_code">Código</th>
                                <th data-i18n="th_article">Artículo / Descripción</th>
                                <th data-i18n="th_category">Rubro</th>
                                <th data-i18n="th_pack">Presentación</th>
                                <th style="text-align:right;" data-i18n="th_action">Consulta</th>
                            </tr>
                        </thead>
                        <tbody id="tablaCatalogoBody"></tbody>
                    </table>
                </div>
            </div>
        </section>

        <section class="band">
            <div class="container">
                <div class="section-head">
                    <div class="kicker" data-i18n="sec_faq_kicker">05 • Preguntas frecuentes</div>
                    <h2 data-i18n="sec_faq_title">Dudas habituales sobre compras mayoristas</h2>
                </div>
                <div class="faq-list">
                    <details class="faq-item">
                        <summary data-i18n="faq1_q">¿Cómo solicito lista de precios y empiezo a comprar?</summary>
                        <p data-i18n="faq1_a">Escribinos por WhatsApp (${WHATSAPP_DISPLAY}) indicando tu comercio o rubro y localidad. Te compartimos condiciones vigentes y, una vez activo como cliente, accedés al Portal B2B con tu lista asignada.</p>
                    </details>
                    <details class="faq-item">
                        <summary data-i18n="faq2_q">¿Trabajan tanto con comercios minoristas como con gastronomía?</summary>
                        <p data-i18n="faq2_a">Sí. Abastecemos dietéticas, autoservicios y supermercados, así como heladerías, panaderías, pastelerías y elaboradores gastronómicos que necesitan materias primas en bulto cerrado o fraccionado.</p>
                    </details>
                    <details class="faq-item">
                        <summary data-i18n="faq3_q">¿Qué pasa si quiero comprar para mi casa y no para un comercio?</summary>
                        <p data-i18n="faq3_a">Para consumo personal o pequeños elaboradores podés ingresar a nuestra sección «Comprar online» (/comprar), donde reunimos las tiendas activas para pedir fraccionado desde el celular.</p>
                    </details>
                    <details class="faq-item">
                        <summary data-i18n="faq4_q">¿Cómo funciona el Pool Mayorista de lotes directos de origen y cómo participo?</summary>
                        <p data-i18n="faq4_a">Convive con el catálogo diario de entrega inmediata: cuando abrimos una partida directa de productor, ves un único precio final puesto en La Plata (sin sorpresas de flete en destino), con beneficios por primeras cajas o volumen y control físico al arribar a depósito. Actualmente opera en etapa piloto por cupos e invitación prioritaria para comercios con CUIT.</p>
                    </details>
                </div>
            </div>
        </section>

        <section class="band band-stone" style="border-bottom:none;">
            <div class="container">
                <div class="section-head" style="margin-bottom:20px;">
                    <div class="kicker" data-i18n="sec_doors_kicker">¿Buscabas otro camino en LAMDA?</div>
                    <h2 data-i18n="sec_doors_title">Cada perfil tiene su propio espacio</h2>
                </div>
                <div class="grid-3">
                    <a href="/comprar" class="door-card">
                        <div>
                            <div class="card-tag terra" data-i18n="d1_tag">Consumo personal</div>
                            <h3 data-i18n="d1_title">¿Comprás para tu casa?</h3>
                            <p data-i18n="d1_desc">Pedí frutos secos, mixes y cereales fraccionados directo en las tiendas online activas de tu zona.</p>
                        </div>
                        <span class="door-link" data-i18n="d1_cta">Ir a Comprar online →</span>
                    </a>
                    <a href="/emprender" class="door-card">
                        <div>
                            <div class="card-tag sage" data-i18n="d2_tag">Emprendedores</div>
                            <h3 data-i18n="d2_title">¿Querés tu propia tienda online?</h3>
                            <p data-i18n="d2_desc">Con tu marca, tus márgenes y tus horarios. $0 alta, $0 abono y $0 stock inicial con respaldo LAMDA.</p>
                        </div>
                        <span class="door-link" style="color:var(--lamda-sage-dark);" data-i18n="d2_cta">Ver Tu propia tienda →</span>
                    </a>
                    <a href="/productores" class="door-card">
                        <div>
                            <div class="card-tag" data-i18n="d3_tag">Origen y volumen</div>
                            <h3 data-i18n="d3_title">¿Sos productor del interior?</h3>
                            <p data-i18n="d3_desc">Lotes piloto con señas auditadas antes de despachar, logística multi-tramo y nodo receptor en La Plata.</p>
                        </div>
                        <span class="door-link" data-i18n="d3_cta">Ir a Productores y Pool →</span>
                    </a>
                </div>
                <p style="margin-top:20px;font-size:12.5px;color:var(--lamda-steel);text-align:center;">${TITULAR_FISCAL} · ${DOMICILIO_DEPOSITO}</p>
            </div>
        </section>

        <div id="modalConsultaArticulo" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="catModalTitle">
            <div class="modal-card">
                <div class="modal-head">
                    <div>
                        <h3 id="catModalTitle" data-i18n="cat_modal_title">Consultar artículo por WhatsApp</h3>
                        <p id="catModalArtLabel" style="font-size:13.5px;font-weight:700;color:var(--lamda-plum-dark);margin-top:4px;"></p>
                    </div>
                    <button type="button" class="modal-close" aria-label="Cerrar" onclick="window.cerrarModalConsultaArticulo()">✕</button>
                </div>
                <div class="wa-opt-list">
                    <button type="button" class="wa-opt is-recommended" onclick="window.confirmarConsultaArticulo()">
                        <strong data-i18n="cat_modal_may_t">🏪 Consultar cotización mayorista (B2B)</strong>
                        <span data-i18n="cat_modal_may_d">Se abre WhatsApp con el código y nombre del artículo precargados.</span>
                    </button>
                    <a class="wa-opt" href="/comprar">
                        <strong data-i18n="cat_modal_min_t">🛍️ ¿Es para consumo personal?</strong>
                        <span data-i18n="cat_modal_min_d">Mirá las tiendas online activas para comprar fraccionado.</span>
                    </a>
                </div>
            </div>
        </div>
    `;

    const extraScriptsHtml = `
    <script>
        window.CATALOGO_PUBLICO_LAMDA = ${safeCatalogJson};
        window.__LAMDA_LANG = 'es';
        var _ART_SEL = { codigo: '', nombre: '' };

        var I18N_MAYORISTA = {
            es: {
                hero_kicker: "Abastecimiento Mayorista y Elaboración Propia • La Plata",
                hero_title: "Abastecimiento mayorista claro y previsible para tu comercio o producción",
                hero_lead: "Comercializamos y elaboramos <strong>frutos secos, semillas, cereales, legumbres, especias, harinas y mezclas propias</strong> para dietéticas, supermercados, autoservicios, heladerías, panaderías y gastronomía en La Plata y región.",
                cta_wa_may: "💬 Consultar abastecimiento mayorista",
                hdr_portal: "Soy cliente · Portal ↗",
                cta_portal: "Ya soy cliente (Portal B2B) ↗",
                cta_catalog: "Ver catálogo ↓",
                sheet_title: "Ficha Operativa Mayorista",
                sh1_lbl: "Depósito central",
                sh2_lbl: "Sectores abastecidos",
                sh2_val: "Dietéticas, autoservicios, supermercados, heladerías, panaderías y gastronomía.",
                sh3_lbl: "Escala y formatos",
                sh3_val: "Bultos cerrados, fraccionados puros, mixes, tostados, barritas y granolas (${articulos.length} presentaciones).",
                sh4_lbl: "Reparto propio",
                sh4_val: "La Plata, City Bell, Gonnet, Villa Elisa, Los Hornos, Berisso y Ensenada.",
                sec_val_kicker: "01 • Cómo trabajamos",
                sec_val_title: "Dónde ponemos nuestro esfuerzo todos los días",
                sec_val_desc: "Entendemos el abastecimiento como una responsabilidad cotidiana que tiene que simplificarte la jornada.",
                v1_tag: "01 / Cuentas claras",
                v1_title: "Saldos, pagos y comprobantes al día",
                v1_desc: "Presupuestos, remitos e imputaciones registrados con orden para que no pierdas tiempo conciliando cuentas.",
                v2_tag: "02 / Sinceridad",
                v2_title: "Franqueza sobre plazos y stock",
                v2_desc: "Hablamos claro sobre qué trabajamos y en qué plazos reales cumplimos, cuidando la confianza comercial.",
                v3_tag: "03 / Cumplimiento",
                v3_title: "Entregas previsibles y respuesta directa",
                v3_desc: "Avisos de salida y resolución sin vueltas ante cualquier cambio, devolución o imprevisto.",
                v4_tag: "04 / Trato humano",
                v4_title: "Atención cercana antes que cantidad",
                v4_desc: "Nos adaptamos al ritmo de cada mostrador o línea de elaboración gastronómica.",
                portal_title: "¿Ya sos cliente mayorista activo?",
                portal_desc: "Ingresá al Portal B2B para consultar tu lista asignada, armar pedidos y ver tu cuenta corriente en tiempo real.",
                portal_btn: "Ingresar a portal.lamdaser.com ↗",
                portal_alta: "Pedir alta mayorista",
                conv_m1_tag: "Modalidad 01 · Entrega inmediata",
                conv_m1_title: "Catálogo Habitual desde Stock LAMDA",
                conv_m1_desc: "Reposición semanal inmediata de bultos cerrados, fraccionados puros, mixes, tostados, barritas y granolas desde nuestro depósito en La Plata.",
                conv_m2_tag: "Modalidad 02 · Cupos por invitación",
                conv_m2_title: "Pool Mayorista · Lotes Directos de Origen",
                conv_m2_desc: "Partidas cerradas directo de planta productora con <strong>un único precio final consolidado puesto en La Plata</strong> (flete, seguro e impuestos claros desde el inicio), beneficios por primeras cajas o volumen y recepción controlada. Hoy opera en etapa controlada por invitación prioritaria para comercios registrados.",
                pool_inv_cta: "Solicitar invitación a próximas rondas →",
                sec_flujos_kicker: "02 • Depósito y elaboración propia",
                sec_flujos_title: "6 flujos de mercadería y producción",
                sec_flujos_desc: "Infraestructura física, sala de fraccionamiento y líneas de elaboración que se adaptan tanto a la góndola como al insumo industrial.",
                f1_tag: "Flujo 01", f1_title: "Bulto Cerrado Directo", f1_desc: "Bolsas y cajas industriales originales para heladerías, panaderías, gastronomía y alto volumen.",
                f2_tag: "Flujo 02", f2_title: "Fraccionados Puros", f2_desc: "Fraccionamiento local de frutos secos, semillas, cereales, legumbres y especias listos para góndola.",
                f3_tag: "Flujo 03", f3_title: "Mezclas Internas (Mixes)", f3_desc: "Elaboración propia de mixes de frutos secos y semillas con proporción controlada y rotación fresca.",
                f4_tag: "Flujo 04", f4_title: "Tostadero y Procesados", f4_desc: "Procesos térmicos y tostados controlados en unidades productivas asociadas con fraccionamiento local.",
                f5_tag: "Flujo 05", f5_title: "Línea de Barritas", f5_desc: "Pre-mezclas formuladas en depósito, moldeado en planta asociada y packs comerciales.",
                f6_tag: "Flujo 06", f6_title: "Granolas Complejas", f6_desc: "Horneado artesanal y ensamblado posterior con frutos secos, pasas, semillas y coco.",
                sec_zonas_kicker: "03 • Logística transparente",
                sec_zonas_title: "Zonas de reparto propio y despachos",
                sec_zonas_desc: "Claridad total sobre dónde entregamos con camioneta propia y cómo coordinamos envíos hacia otras localidades.",
                z1_tag: "Cobertura directa propia", z1_title: "La Plata y Gran La Plata (Vehículo propio)", z1_desc: "Entregas programadas puerta a puerta con personal propio en:",
                z2_tag: "Otras localidades", z2_title: "¿Estás en otra ciudad o provincia?", z2_desc: "Coordinamos despachos mayoristas mediante expresos, comisionistas o encomienda desde nuestro depósito en ${DOMICILIO_DEPOSITO}. Consultanos por tu localidad y te confirmamos la alternativa más conveniente.",
                sec_cat_kicker: "04 • Catálogo de referencia",
                sec_cat_title: "Artículos mayoristas disponibles (${articulos.length})",
                sec_cat_desc: "Buscá por producto, familia, rubro o presentación. Tocá cualquier fila para consultarlo directo por WhatsApp con su código precargado.",
                cat_hint: "Tocá un artículo para cotizarlo por WhatsApp",
                th_code: "Código", th_article: "Artículo / Descripción", th_category: "Rubro", th_pack: "Presentación", th_action: "Consulta",
                cat_btn_ask: "Consultar",
                sec_faq_kicker: "05 • Preguntas frecuentes", sec_faq_title: "Dudas habituales sobre compras mayoristas",
                faq1_q: "¿Cómo solicito lista de precios y empiezo a comprar?",
                faq1_a: "Escribinos por WhatsApp (${WHATSAPP_DISPLAY}) indicando tu comercio o rubro y localidad. Te compartimos condiciones vigentes y, una vez activo como cliente, accedés al Portal B2B con tu lista asignada.",
                faq2_q: "¿Trabajan tanto con comercios minoristas como con gastronomía?",
                faq2_a: "Sí. Abastecemos dietéticas, autoservicios y supermercados, así como heladerías, panaderías, pastelerías y elaboradores gastronómicos que necesitan materias primas en bulto cerrado o fraccionado.",
                faq3_q: "¿Qué pasa si quiero comprar para mi casa y no para un comercio?",
                faq3_a: "Para consumo personal o pequeños elaboradores podés ingresar a nuestra sección «Comprar online» (/comprar), donde reunimos las tiendas activas para pedir fraccionado desde el celular.",
                faq4_q: "¿Cómo funciona el Pool Mayorista de lotes directos de origen y cómo participo?",
                faq4_a: "Convive con el catálogo diario de entrega inmediata: cuando abrimos una partida directa de productor, ves un único precio final puesto en La Plata (sin sorpresas de flete en destino), con beneficios por primeras cajas o volumen y control físico al arribar a depósito. Actualmente opera en etapa piloto por cupos e invitación prioritaria para comercios con CUIT.",
                sec_doors_kicker: "¿Buscabas otro camino en LAMDA?", sec_doors_title: "Cada perfil tiene su propio espacio",
                d1_tag: "Consumo personal", d1_title: "¿Comprás para tu casa?", d1_desc: "Pedí frutos secos, mixes y cereales fraccionados directo en las tiendas online activas de tu zona.", d1_cta: "Ir a Comprar online →",
                d2_tag: "Emprendedores", d2_title: "¿Querés tu propia tienda online?", d2_desc: "Con tu marca, tus márgenes y tus horarios. $0 alta, $0 abono y $0 stock inicial con respaldo LAMDA.", d2_cta: "Ver Tu propia tienda →",
                d3_tag: "Origen y volumen", d3_title: "¿Sos productor del interior?", d3_desc: "Lotes piloto con señas auditadas antes de despachar, logística multi-tramo y nodo receptor en La Plata.", d3_cta: "Ir a Productores y Pool →",
                cat_modal_title: "Consultar artículo",
                cat_modal_may_t: "🏪 Consultar cotización mayorista (B2B)",
                cat_modal_may_d: "Abre el formulario con el código y nombre del artículo precargados.",
                cat_modal_min_t: "🛍️ ¿Es para consumo personal?",
                cat_modal_min_d: "Mirá las tiendas online activas para comprar fraccionado.",
                search_placeholder: "Buscar artículo (ej: almendra, nuez, cacao, granola, 1kg, 5kg)..."
            },
            zh: {
                hero_kicker: "批发配送与自有生产 • 拉普拉塔 (La Plata)",
                hero_title: "为您的店铺与食品生产提供清晰、可预期的大宗批发供应",
                hero_lead: "我们批发并自主分装生产<strong>坚果、种子、谷物、豆类、香料、面粉及混合谷物</strong>，服务拉普拉塔及周边华人超市、健康食品店、冰淇淋店、烘焙坊与餐饮企业。",
                cta_wa_may: "💬 批发业务 WhatsApp 咨询",
                hdr_portal: "老客户入口 ↗",
                cta_portal: "已有批发账号 (登录门户) ↗",
                cta_catalog: "查看参考目录 ↓",
                sheet_title: "批发运营概览",
                sh1_lbl: "自有中心仓库",
                sh2_lbl: "服务行业",
                sh2_val: "健康食品店、华人超市、便利店、冰淇淋店、烘焙坊与餐饮业。",
                sh3_lbl: "包装规格",
                sh3_val: "原包装大件、纯单品分装、混合坚果、烘焙熟制、能量棒与麦片（共 ${articulos.length} 项）。",
                sh4_lbl: "自有车队直达",
                sh4_val: "La Plata 市区、City Bell、Gonnet、Villa Elisa、Los Hornos、Berisso 与 Ensenada。",
                sec_val_kicker: "01 • 我们的工作方式",
                sec_val_title: "我们每天把精力放在哪里",
                sec_val_desc: "我们把物资供应视为减轻客户日常负担的长期责任。",
                v1_tag: "01 / 账目清晰", v1_title: "余额、付款与单据井然有序", v1_desc: "报价单、送货单及付款记录清晰可查，省去繁琐对账时间。",
                v2_tag: "02 / 坦诚沟通", v2_title: "交期与库存实事求是", v2_desc: "清楚说明经营品类与真实交货时间，珍视长期信任。",
                v3_tag: "03 / 守时担当", v3_title: "交货可预期，问题直接解决", v3_desc: "及时通知出库，遇退换货或突发情况主动妥善处理。",
                v4_tag: "04 / 用心服务", v4_title: "重质不重量，贴近需求", v4_desc: "配合每家超市门市或生产工坊的实际采购节奏。",
                portal_title: "已是正式批发客户？",
                portal_desc: "登录专属 B2B 门户，随时查询专属报价单、自助下单与核对往来账目。",
                portal_btn: "登录 portal.lamdaser.com ↗",
                portal_alta: "申请开通批发账号",
                conv_m1_tag: "方式 01 · 现货即时配送",
                conv_m1_title: "LAMDA 常规库存目录",
                conv_m1_desc: "拉普拉塔仓库常备原包装大件、纯单品分装、混合坚果、烘焙熟制、能量棒与麦片，支持每周快速补货。",
                conv_m2_tag: "方式 02 · 定向邀请名额",
                conv_m2_title: "联合拼单 (Pool) · 源头工厂直发批次",
                conv_m2_desc: "精选源头工厂原箱直供，<strong>从一开始即显示送达拉普拉塔的单一打包最终价</strong>（运费、保险与税费透明无隐藏费用），早鸟名额与大宗采购享阶梯优惠，到仓质检。目前处于试点阶段，面向已登记商户优先邀请开放。",
                pool_inv_cta: "申请下一批拼单邀请 →",
                sec_flujos_kicker: "02 • 自有仓库与生产体系",
                sec_flujos_title: "6 大商品生产与供应流程",
                sec_flujos_desc: "拥有仓库、分装车间及多条加工产线，兼顾货架零售与生产原料需求。",
                f1_tag: "流程 01", f1_title: "原包装大件直供", f1_desc: "整袋/整箱工业原包装，适合冰淇淋店、烘焙厂、餐饮及大宗采购。",
                f2_tag: "流程 02", f2_title: "纯单品本地分装", f2_desc: "坚果、种子、谷物、豆类与香料本地分装，可直接陈列销售。",
                f3_tag: "流程 03", f3_title: "自有混合坚果 (Mixes)", f3_desc: "按标准配方内部调配什锦坚果与活力果仁组合。",
                f4_tag: "流程 04", f4_title: "烘焙与熟制加工", f4_desc: "专业控温烘焙，本地分装，确保新鲜度与酥脆口感。",
                f5_tag: "流程 05", f5_title: "能量谷物棒产线", f5_desc: "自有配方预混与成型烘焙，提供商业包装规格。",
                f6_tag: "流程 06", f6_title: "复合格兰诺拉麦片", f6_desc: "手工烘焙燕麦基底，复配优质坚果、葡萄干与椰丝。",
                sec_zonas_kicker: "03 • 透明物流配送",
                sec_zonas_title: "自有货车直达区域与外地发货",
                sec_zonas_desc: "清晰说明自有车辆直达范围以及外地城市物流协调方式。",
                z1_tag: "自有车队直达", z1_title: "拉普拉塔及大拉普拉塔地区", z1_desc: "以下区域由自有配送车辆定期送货上门：",
                z2_tag: "其他城市", z2_title: "位于其他城市或省份？", z2_desc: "可从 ${DOMICILIO_DEPOSITO} 仓库协调货运代理、专线或快递发往其他城市，欢迎联系确认最合适的物流方案。",
                sec_cat_kicker: "04 • 批发参考目录",
                sec_cat_title: "可供批发商品（共 ${articulos.length} 种规格）",
                sec_cat_desc: "支持按名称、类别或规格多词叠加搜索。点击任意商品行即可携带编号通过 WhatsApp 询价。",
                cat_hint: "点击商品行直接发起 WhatsApp 询价",
                th_code: "编号", th_article: "商品名称 / 规格", th_category: "类别", th_pack: "包装规格", th_action: "咨询",
                cat_btn_ask: "询价",
                sec_faq_kicker: "05 • 常见问题", sec_faq_title: "批发采购常见解答",
                faq1_q: "如何获取批发报价单并开始合作？",
                faq1_a: "请通过 WhatsApp (${WHATSAPP_DISPLAY}) 告诉我们您的店铺类型与所在区域，即可获取报价并在成为正式客户后开通 B2B 门户账号。",
                faq2_q: "你们同时供应零售超市和餐饮烘焙厂吗？",
                faq2_a: "是的，既服务华人超市、健康食品店，也供应冰淇淋店、面包房与餐饮加工企业。",
                faq3_q: "如果是家庭个人购买怎么办？",
                faq3_a: "请前往「在线零售购买」页面 (/comprar)，直接选择活跃合作门店下单小包装商品。",
                faq4_q: "联合拼单（Pool）源头直发批次如何运作及申请参与？",
                faq4_a: "它与日常现货目录并行：开启源头工厂直发批次时，您将看到送达拉普拉塔的单一透明最终价（无到站隐藏运费），早鸟及多箱预订享优惠，并经仓库到货质检。目前为试点阶段，仅按名额面向具备 CUIT 的商户优先邀请开放。",
                sec_doors_kicker: "需要其他 LAMDA 服务？", sec_doors_title: "不同需求专属页面",
                d1_tag: "个人零售", d1_title: "为家庭或自己购买？", d1_desc: "前往活跃合作线上门店直接下单小包装坚果与谷物。", d1_cta: "前往在线购买 →",
                d2_tag: "创业开店", d2_title: "想拥有自己的线上门店？", d2_desc: "独立品牌、自主定价、零库存启动，LAMDA 负责分装与后台物流。", d2_cta: "了解开店方案 →",
                d3_tag: "源头厂家", d3_title: "外地生产者或工厂？", d3_desc: "支持小批试点，发货前预审定金，多段干线物流统筹与拉普拉塔仓库控货接收。", d3_cta: "了解厂家合作 →",
                cat_modal_title: "咨询该商品",
                cat_modal_may_t: "🏪 批发报价咨询 (B2B)",
                cat_modal_may_d: "自动预填商品编号与名称打开联系表单。",
                cat_modal_min_t: "🛍️ 个人购买？",
                cat_modal_min_d: "查看活跃合作线上门店购买小包装。",
                search_placeholder: "搜索商品（例如：almendra 杏仁, nuez 核桃, granola, 1kg, 5kg）..."
            }
        };

        function escHtmlLocal(s) {
            return String(s == null ? '' : s)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        }

        // POLÍTICA UNIVERSAL DE BÚSQUEDA LAMDA (Fase 49)
        window.obtenerTextoBusquedaArticulo = function(art) {
            if (!art || typeof art !== 'object') return '';
            var campos = [art.codigo, art.nombre, art.nombre_zh, art.familia, art.familia_zh, art.rubro, art.rubro_zh, art.sub_rubro, art.presentacion];
            if (art.propiedades && typeof art.propiedades === 'object') {
                Object.values(art.propiedades).forEach(function(v) {
                    if (v !== null && v !== undefined && typeof v !== 'object') campos.push(String(v));
                });
            }
            return campos.filter(Boolean).join(' ').toLowerCase();
        };

        function renderizarCatalogo(lista) {
            var tbody = document.getElementById('tablaCatalogoBody');
            var contador = document.getElementById('contadorResultadosCatalogo');
            var total = window.CATALOGO_PUBLICO_LAMDA.length;
            var lang = window.__LAMDA_LANG || 'es';
            var dict = I18N_MAYORISTA[lang] || I18N_MAYORISTA.es;
            if (contador) {
                contador.textContent = lang === 'zh'
                    ? '显示 ' + lista.length + ' / 共 ' + total + ' 项商品规格'
                    : 'Mostrando ' + lista.length + ' de ' + total + ' presentaciones';
            }
            if (!tbody) return;
            if (lista.length === 0) {
                tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:24px;color:#6e6f72;">' + (lang === 'zh' ? '未找到匹配的商品。' : 'No se encontraron artículos con ese filtro.') + '</td></tr>';
                return;
            }
            tbody.innerHTML = lista.map(function(art) {
                var nom = lang === 'zh' ? (art.nombre_zh || art.nombre) : art.nombre;
                var rub = lang === 'zh' ? (art.rubro_zh || art.rubro) : art.rubro;
                return '<tr data-codigo="' + escHtmlLocal(art.codigo) + '" data-nombre="' + escHtmlLocal(art.nombre) + '" onclick="window.abrirConsultaArticulo(this)">' +
                    '<td><span class="code-pill">' + escHtmlLocal(art.codigo) + '</span></td>' +
                    '<td style="font-weight:600;">' + escHtmlLocal(nom) + '</td>' +
                    '<td style="color:#5f6368;">' + escHtmlLocal(rub) + '</td>' +
                    '<td>' + escHtmlLocal(art.presentacion) + '</td>' +
                    '<td style="text-align:right;"><span class="cat-row-btn">💬 ' + escHtmlLocal(dict.cat_btn_ask) + '</span></td>' +
                '</tr>';
            }).join('');
        }

        function filtrarCatalogo() {
            var input = document.getElementById('buscadorCatalogoInstitucional');
            var select = document.getElementById('filtroRubroInstitucional');
            var q = (input ? input.value : '').toLowerCase().trim();
            var rub = select ? select.value : '';
            var terms = q ? q.split(/\\s+/).filter(Boolean) : [];
            var filtrados = window.CATALOGO_PUBLICO_LAMDA.filter(function(art) {
                if (rub && art.rubro !== rub) return false;
                if (terms.length === 0) return true;
                var bolsa = window.obtenerTextoBusquedaArticulo(art);
                return terms.every(function(t) { return bolsa.includes(t); });
            });
            renderizarCatalogo(filtrados);
        }

        window.abrirConsultaArticulo = function(rowEl) {
            _ART_SEL.codigo = rowEl.getAttribute('data-codigo') || '';
            _ART_SEL.nombre = rowEl.getAttribute('data-nombre') || '';
            var lbl = document.getElementById('catModalArtLabel');
            if (lbl) lbl.textContent = (_ART_SEL.codigo ? '[' + _ART_SEL.codigo + '] ' : '') + _ART_SEL.nombre;
            var modal = document.getElementById('modalConsultaArticulo');
            if (modal) { modal.classList.add('open'); document.body.style.overflow = 'hidden'; }
        };

        window.cerrarModalConsultaArticulo = function() {
            var modal = document.getElementById('modalConsultaArticulo');
            if (modal) { modal.classList.remove('open'); document.body.style.overflow = ''; }
        };

        window.confirmarConsultaArticulo = function() {
            var texto = 'Hola LAMDA! Te escribo desde lamdaser.com por abastecimiento MAYORISTA (B2B) del artículo: ' +
                (_ART_SEL.codigo ? '[' + _ART_SEL.codigo + '] ' : '') + _ART_SEL.nombre + '. Mi nombre y localidad son: ';
            if (window.LAMDAWeb) {
                window.LAMDAWeb.registrarTelemetriaSitio('clic_catalogo_consulta', {
                    termino_busqueda: _ART_SEL.codigo || _ART_SEL.nombre,
                    detalle: 'Consulta mayorista catálogo: [' + _ART_SEL.codigo + '] ' + _ART_SEL.nombre
                });
                window.cerrarModalConsultaArticulo();
                window.LAMDAWeb.abrirModalContacto({
                    canal: 'whatsapp',
                    perfil: 'mayorista',
                    origen: 'catalogo_modal',
                    articuloRef: (_ART_SEL.codigo ? '[' + _ART_SEL.codigo + '] ' : '') + _ART_SEL.nombre,
                    mensajeInicial: 'Quisiera consultar precio mayorista y disponibilidad de ' + (_ART_SEL.codigo ? '[' + _ART_SEL.codigo + '] ' : '') + _ART_SEL.nombre + '.'
                });
            }
        };

        window.setLanguage = function(lang) {
            window.__LAMDA_LANG = lang === 'zh' ? 'zh' : 'es';
            document.documentElement.lang = window.__LAMDA_LANG === 'zh' ? 'zh-Hans' : 'es';
            ['btnLangEs', 'btnLangEsMob'].forEach(function(id) {
                var el = document.getElementById(id); if (el) el.classList.toggle('active', window.__LAMDA_LANG === 'es');
            });
            ['btnLangZh', 'btnLangZhMob'].forEach(function(id) {
                var el = document.getElementById(id); if (el) el.classList.toggle('active', window.__LAMDA_LANG === 'zh');
            });
            var dict = I18N_MAYORISTA[window.__LAMDA_LANG];
            document.querySelectorAll('[data-i18n]').forEach(function(el) {
                var k = el.getAttribute('data-i18n');
                if (dict[k]) el.innerHTML = dict[k];
            });
            var input = document.getElementById('buscadorCatalogoInstitucional');
            if (input && dict.search_placeholder) input.placeholder = dict.search_placeholder;
            var select = document.getElementById('filtroRubroInstitucional');
            if (select) {
                Array.from(select.options).forEach(function(opt) {
                    var txt = opt.getAttribute(window.__LAMDA_LANG === 'zh' ? 'data-zh' : 'data-es');
                    if (txt) opt.textContent = txt;
                });
            }
            if (window.LAMDAWeb && window.LAMDAWeb.aplicarIdiomaModalContacto) {
                window.LAMDAWeb.aplicarIdiomaModalContacto(window.__LAMDA_LANG);
            }
            filtrarCatalogo();
        };

        document.addEventListener('DOMContentLoaded', function() {
            window.setLanguage('es');
            var timerBusq = null;
            var input = document.getElementById('buscadorCatalogoInstitucional');
            var select = document.getElementById('filtroRubroInstitucional');
            if (input) {
                input.addEventListener('input', function() {
                    if (window.LAMDAWeb && window.LAMDAWeb.aplicarIdiomaModalContacto) {
                window.LAMDAWeb.aplicarIdiomaModalContacto(window.__LAMDA_LANG);
            }
            filtrarCatalogo();
                    clearTimeout(timerBusq);
                    var val = (input.value || '').trim();
                    if (val.length >= 3 && window.LAMDAWeb) {
                        timerBusq = setTimeout(function() {
                            window.LAMDAWeb.registrarTelemetriaSitio('busqueda_catalogo', {
                                termino_busqueda: val,
                                detalle: 'Búsqueda en catálogo: "' + val + '"'
                            });
                        }, 900);
                    }
                });
            }
            if (select) {
                select.addEventListener('change', function() {
                    if (window.LAMDAWeb && window.LAMDAWeb.aplicarIdiomaModalContacto) {
                window.LAMDAWeb.aplicarIdiomaModalContacto(window.__LAMDA_LANG);
            }
            filtrarCatalogo();
                    if (select.value && window.LAMDAWeb) {
                        window.LAMDAWeb.registrarTelemetriaSitio('busqueda_catalogo', {
                            termino_busqueda: select.value,
                            detalle: 'Filtro rubro catálogo: ' + select.value
                        });
                    }
                });
            }
        });
    </script>`;

    return renderLayoutWeb({
        pageId: 'mayorista',
        canonicalPath: '/',
        title,
        description,
        keywords: 'mayorista frutos secos la plata, proveedor dieteticas la plata, semillas por mayor la plata, distribuidora mayorista alimentos saludables, cereales legumbres por mayor la plata',
        jsonLd,
        enableLangSwitcher: true,
        headerCtaHtml: `<a href="${PORTAL_B2B_URL}" target="_blank" rel="noopener" class="hdr-cta outline" onclick="window.LAMDAWeb.registrarClicPortalB2B('header_mayorista')" data-i18n="hdr_portal">Soy cliente · Portal ↗</a>`,
        bodyHtml,
        extraScriptsHtml,
        waFabLabel: 'WhatsApp'
    });
}

module.exports = {
    generarPaginaMayorista
};
