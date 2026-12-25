/**
 * Página dedicada /emprender — Tu Propia Tienda Online con Respaldo LAMDA
 *
 * REGLAS DE HIGIENE ESTRICTAS EN ESTA PANTALLA:
 *  - Español natural cálido y cercano (trato de vos, cero usted).
 *  - CERO mención a: nodo/nodos, red, Paraíso, Karina, Barrio Jardín,
 *    bonificaciones (5%, $120.000), plazos financieros (5 días, 0% interés),
 *    jerga interna (Lista 8/5, CB-NODO, ARCA, SKUs crudos) ni "gratis y sin compromiso".
 *  - SIN selector ES / 中文.
 */

const {
    SITE_URL,
    WHATSAPP_DISPLAY,
    escHtmlServer,
    fmtARS,
    calcularEjemploMargen
} = require('./configWeb');
const { renderLayoutWeb } = require('./layoutBase');

function generarPaginaEmprender(muestraProductos = []) {
    const title = 'Abrí tu Tienda Online de Alimentos Saludables | LAMDA';
    const description = 'Lanzá tu tienda online con tu marca, tus precios y tus horarios. $0 alta, $0 abono y $0 stock inicial: LAMDA prepara los pedidos ya fraccionados y separados por cliente.';

    const faqs = [
        {
            q: '¿Necesito tener ya definido el nombre o el logo para empezar?',
            a: 'No hace falta. Podés probar tu tienda en Modo Prueba desde el celular mientras definís la identidad que más te guste; después la adaptamos a tu nombre, colores y logo.'
        },
        {
            q: '¿Tengo que invertir plata en mercadería antes de vender?',
            a: 'No. No hay stock previo obligatorio ni compra mínima inicial: primero tus clientes te hacen sus pedidos en tu tienda y recién después preparamos exactamente lo que vendiste.'
        },
        {
            q: '¿Puedo elegir entre hacer reparto a domicilio o retiro en mi casa?',
            a: 'Sí. Vos decidís si ofrecés reparto a domicilio en tu zona, punto fijo de retiro los días y horarios que te queden cómodos, o las dos modalidades combinadas.'
        },
        {
            q: '¿Cómo se calcula mi ganancia?',
            a: 'Sobre cada producto ves el costo base y elegís libremente el porcentaje o precio final de venta. La ganancia limpia mostrada ya descuenta la carga fiscal correspondiente sobre tu margen, así sabés exacto cuánto te queda en mano.'
        },
        {
            q: '¿Sirve si ya tengo un comercio o una marca en otra ciudad?',
            a: 'Sí. Funciona tanto para quien arranca un proyecto de entregas desde su casa como para comercios o marcas ya instaladas en cualquier punto del país que necesitan su propia plataforma de tienda online llave en mano.'
        }
    ];

    const jsonLd = {
        '@context': 'https://schema.org',
        '@graph': [
            {
                '@type': 'Service',
                '@id': `${SITE_URL}/emprender#service`,
                name: 'Tienda Online de Alimentos Saludables con Tu Propia Marca — LAMDA',
                description,
                serviceType: 'Plataforma de comercio electrónico llave en mano y abastecimiento fraccionado',
                provider: { '@id': `${SITE_URL}/#organization` },
                areaServed: { '@type': 'Country', name: 'Argentina' },
                url: `${SITE_URL}/emprender`
            },
            {
                '@type': 'FAQPage',
                mainEntity: faqs.map((f) => ({
                    '@type': 'Question',
                    name: f.q,
                    acceptedAnswer: { '@type': 'Answer', text: f.a }
                }))
            },
            {
                '@type': 'VideoObject',
                '@id': `${SITE_URL}/emprender#video`,
                name: 'Cómo funciona tu propia tienda online con LAMDA (45 segundos)',
                description: 'Video breve explicando cómo abrir tu tienda online de alimentos saludables sin listas de precios ni stock inicial: costos vivos integrados, márgenes configurables, combos y pedidos ya fraccionados y separados por cliente.',
                thumbnailUrl: [`${SITE_URL}/web-assets/emprender-video-poster.webp`],
                contentUrl: `${SITE_URL}/web-assets/emprender-explicativo.mp4`,
                uploadDate: '2026-12-25',
                duration: 'PT45S',
                inLanguage: 'es-AR',
                publisher: { '@id': `${SITE_URL}/#organization` }
            },
            {
                '@type': 'BreadcrumbList',
                itemListElement: [
                    { '@type': 'ListItem', position: 1, name: 'Inicio', item: `${SITE_URL}/` },
                    { '@type': 'ListItem', position: 2, name: 'Tu propia tienda', item: `${SITE_URL}/emprender` }
                ]
            }
        ]
    };

    const rowsHtml = muestraProductos.map((p) => {
        const calc = calcularEjemploMargen(p.base, 30);
        return `<tr data-sim-base="${calc.base}">
            <td><strong>${escHtmlServer(p.nombre)}</strong></td>
            <td class="pres">${escHtmlServer(p.presentacion)}</td>
            <td class="num">${fmtARS(calc.base)}</td>
            <td class="num sim-venta">${fmtARS(calc.precioTienda)}</td>
            <td class="num gain sim-ganancia">${fmtARS(calc.gananciaLimpia)}</td>
        </tr>`;
    }).join('\n                        ');

    const faqHtml = faqs.map((f) => `
        <details class="faq-item">
            <summary>${escHtmlServer(f.q)}</summary>
            <p>${escHtmlServer(f.a)}</p>
        </details>`).join('\n');

    const bodyHtml = `
        <section class="hero-band hero-sage">
            <div class="container">
                <div style="max-width:790px;">
                    <div class="kicker-pill sage">Tu proyecto, con tu identidad</div>
                    <h1 class="hero-title">Tu propia tienda online de alimentos saludables, con tu marca y tus horarios</h1>
                    <p class="hero-lead">
                        En LAMDA te respaldamos desde atrás para que vos seas protagonista frente a tus clientes. Definís tu identidad, tus márgenes y cómo entregás, mientras nosotros absorbemos la carga operativa pesada.
                    </p>
                    <div class="cta-row">
                        <button type="button" class="btn btn-sage" onclick="window.LAMDAWeb.abrirWhatsappPerfil('emprender','hero_emprender')">💬 Quiero probar mi tienda</button>
                        <a href="#video-explicativo" class="btn btn-outline">▶ Ver cómo funciona (45 s)</a>
                        <a href="#simulador-ganancias" class="btn btn-outline">Calcular mi ganancia ↓</a>
                    </div>
                </div>

                <div class="zero-strip">
                    <div class="zero-box">
                        <div class="zv">$0 Alta</div>
                        <div class="zl">Sin costo inicial de plataforma</div>
                    </div>
                    <div class="zero-box">
                        <div class="zv">$0 Abono</div>
                        <div class="zl">Sin cuota mensual fija</div>
                    </div>
                    <div class="zero-box">
                        <div class="zv">$0 Stock inicial</div>
                        <div class="zl">Sin inmovilizar mercadería antes de vender</div>
                    </div>
                </div>
            </div>
        </section>

        <section id="video-explicativo" class="band band-cream">
            <div class="container">
                <div class="emprender-video-stage">
                    <div class="video-phone-col">
                        <div class="phone-frame video-phone-frame">
                            <div class="phone-notch"></div>
                            <div class="phone-screen">
                                <video id="emprenderVideoExplicativo" controls playsinline preload="metadata" poster="/web-assets/emprender-video-poster.webp" aria-label="Video explicativo de 45 segundos sobre cómo funciona tu propia tienda online con LAMDA">
                                    <source src="/web-assets/emprender-explicativo.mp4" type="video/mp4">
                                    Tu navegador no puede reproducir el video.
                                </video>
                            </div>
                        </div>
                        <div class="phone-caption">
                            <strong>🔊 0:45 · Con audio y subtítulos</strong><br>
                            Podés mirarlo con o sin sonido desde el celular.
                        </div>
                    </div>

                    <div class="video-copy-col">
                        <div class="kicker-pill sage" style="margin-bottom:8px;">En menos de un minuto</div>
                        <h2>Entendelo en 44 segundos: sin listas de precios ni compra de stock</h2>
                        <p class="video-lead">
                            Antes de bajar al simulador, mirá en pantallas reales cómo funciona tu panel: los costos vivos ya vienen actualizados por LAMDA, así que tu único foco es elegir cuánto querés ganar, armar combos si querés y atender a tus clientes.
                        </p>
                        <ul class="video-points-list">
                            <li>
                                <span class="role-dot sage">✓</span>
                                <span><strong>Olvidate de planillas y PDFs:</strong> ajustás tu porcentaje o ganancia en pesos y ves al instante cuánto te queda limpio.</span>
                            </li>
                            <li>
                                <span class="role-dot sage">✓</span>
                                <span><strong>Pedidos ya fraccionados y separados por cliente:</strong> elegís retiro en tu lugar, reparto en tu zona o las dos opciones.</span>
                            </li>
                            <li>
                                <span class="role-dot sage">✓</span>
                                <span><strong>Probá antes de lanzar:</strong> te habilitamos una tienda en Modo Prueba aunque todavía no tengas nombre definitivo.</span>
                            </li>
                        </ul>
                        <div class="cta-row" style="margin-top:20px;">
                            <a href="#simulador-ganancias" class="btn btn-sage">Probar simulador de ganancia ↓</a>
                            <button type="button" class="btn btn-outline" onclick="window.LAMDAWeb.abrirWhatsappPerfil('emprender','video_emprender')">💬 Pedir tienda en Modo Prueba</button>
                        </div>
                    </div>
                </div>
            </div>
        </section>

        <section class="band">
            <div class="container">
                <div class="section-head">
                    <div class="kicker sage">Roles claros desde el primer día</div>
                    <h2>Vos decidís cómo trabajás; nosotros te cubrimos la espalda</h2>
                    <p>No hace falta que todavía tengas el nombre definitivo: arrancás con tu propia vista online y todo el circuito armado para vender desde el celular.</p>
                </div>

                <div class="emprender-stage">
                    <div>
                        <div class="phone-frame">
                            <div class="phone-notch"></div>
                            <div class="phone-screen">
                                <img src="/web-assets/emprender-tienda.webp" alt="Vista de muestra de tu propia tienda online de alimentos saludables" loading="eager">
                            </div>
                        </div>
                        <div class="phone-caption">
                            <strong>Vista de muestra:</strong> llevará el nombre, el logo y el estilo que vos elijas.
                        </div>
                    </div>

                    <div class="roles-stack">
                        <div class="role-card owner">
                            <span class="kicker-pill sage" style="margin-bottom:4px;">Tu autonomía</span>
                            <h3>Lo que decidís y gobernás vos</h3>
                            <ul class="role-list">
                                <li>
                                    <span class="role-dot">✓</span>
                                    <span><strong>Tu marca y tu estilo:</strong> elegís el nombre, los colores, el logo y qué productos mostrás en tu vidriera.</span>
                                </li>
                                <li>
                                    <span class="role-dot">✓</span>
                                    <span><strong>Tus márgenes de ganancia:</strong> definís libremente el porcentaje o precio final que querés cobrar en cada artículo.</span>
                                </li>
                                <li>
                                    <span class="role-dot">✓</span>
                                    <span><strong>Tu modalidad y tus horarios:</strong> elegís hacer <strong>reparto a domicilio</strong>, tener un <strong>punto fijo de retiro</strong> en tu casa los días y horarios que te queden cómodos, o combinar ambas opciones.</span>
                                </li>
                                <li>
                                    <span class="role-dot">✓</span>
                                    <span><strong>El trato con tus clientes:</strong> vos acompañás a tus compradores y construís tu propia clientela.</span>
                                </li>
                            </ul>
                        </div>

                        <div class="role-card lamda">
                            <span class="kicker-pill" style="margin-bottom:4px;">Nuestro respaldo</span>
                            <h3>La carga pesada que absorbe LAMDA desde atrás</h3>
                            <ul class="role-list">
                                <li>
                                    <span class="role-dot">✓</span>
                                    <span><strong>Plataforma lista para usar:</strong> tu tienda online funcionando en el celular, sin pagar desarrollo, hosting ni mantenimiento.</span>
                                </li>
                                <li>
                                    <span class="role-dot">✓</span>
                                    <span><strong>$0 en stock inicial:</strong> vendés primero y nosotros preparamos únicamente lo que tus clientes te pidieron.</span>
                                </li>
                                <li>
                                    <span class="role-dot">✓</span>
                                    <span><strong>Pedidos ya fraccionados:</strong> preparamos cada artículo en planta con calidad controlada, sin que tengas que envasar ni manipular mercadería.</span>
                                </li>
                                <li>
                                    <span class="role-dot">✓</span>
                                    <span><strong>Entrega semanal armada por cliente:</strong> vamos una vez por semana a llevarte todos los pedidos ya separados y listos para entregar.</span>
                                </li>
                                <li>
                                    <span class="role-dot">✓</span>
                                    <span><strong>Entregas ordenadas y cobros online:</strong> organizás tus entregas desde el celular, cobramos los pagos online y te liquidamos tu ganancia limpia.</span>
                                </li>
                            </ul>
                        </div>
                    </div>
                </div>
            </div>
        </section>

        <section class="band band-cream">
            <div class="container">
                <div class="section-head">
                    <div class="kicker sage">Así se maneja desde el celular</div>
                    <h2>Las 3 pantallas clave de tu día a día</h2>
                    <p>Todo pensado para que puedas gestionar precios, entregas y liquidaciones en minutos desde tu teléfono.</p>
                </div>

                <div class="grid-3">
                    <article class="cap-card">
                        <div class="cap-head">
                            <span class="cap-num">1</span>
                            <span>Márgenes y precios</span>
                        </div>
                        <div class="cap-img-wrap">
                            <img src="/web-assets/emprender-margenes.webp" alt="Pantalla real para ajustar márgenes y precios desde el celular" loading="eager">
                        </div>
                        <div class="cap-foot">Ajustás tu <strong>% o ganancia</strong> y ves al instante cuánto te queda limpio por unidad.</div>
                    </article>

                    <article class="cap-card">
                        <div class="cap-head">
                            <span class="cap-num">2</span>
                            <span>Clientes y orden de entregas</span>
                        </div>
                        <div class="cap-img-wrap">
                            <img src="/web-assets/emprender-ruta.webp" alt="Pantalla real de organización de entregas con paradas y GPS en La Plata" loading="eager">
                        </div>
                        <div class="cap-foot">Ejemplo con <strong>calles de La Plata</strong>, GPS y estado de cada pago en un vistazo.</div>
                    </article>

                    <article class="cap-card">
                        <div class="cap-head">
                            <span class="cap-num">3</span>
                            <span>Liquidaciones claras</span>
                        </div>
                        <div class="cap-img-wrap">
                            <img src="/web-assets/emprender-liquidacion.webp" alt="Pantalla real de resumen semanal con ganancia limpia" loading="eager">
                        </div>
                        <div class="cap-foot">Resumen semanal transparente con <strong>tu ganancia limpia</strong> lista para cobrar.</div>
                    </article>
                </div>
            </div>
        </section>

        <section id="simulador-ganancias" class="band">
            <div class="container">
                <div class="section-head">
                    <div class="kicker terracotta">Números reales de hoy</div>
                    <h2>Cómo ganás plata · Simulá tu propio margen</h2>
                    <p>Mové el deslizador para probar distintos márgenes sobre 6 productos reales fraccionados. En tu tienda vas a poder elegir el porcentaje que prefieras en cada artículo.</p>
                </div>

                <div class="sim-box">
                    <div class="sim-top">
                        <label for="simuladorMargenRange" class="sim-label">Elegí un margen de ejemplo para probar:</label>
                        <span id="simuladorMargenPct" class="sim-pct-badge">30%</span>
                    </div>
                    <input id="simuladorMargenRange" class="sim-range" type="range" min="20" max="45" step="1" value="30" aria-label="Porcentaje de margen">
                    <div class="sim-scale">
                        <span>20%</span>
                        <span>30% (referencia)</span>
                        <span>45%</span>
                    </div>
                </div>

                <div class="table-scroll" style="max-height:none;">
                    <table class="earnings-table">
                        <thead>
                            <tr>
                                <th style="width:40%;">Producto</th>
                                <th class="pres" style="width:14%;">Presentación</th>
                                <th class="num" style="width:14%;">Costo base</th>
                                <th id="simColEjemploHead" class="num" style="width:16%;">Ejemplo en tu tienda (+30%)</th>
                                <th class="num" style="width:16%;">Tu ganancia limpia en mano</th>
                            </tr>
                        </thead>
                        <tbody>
                        ${rowsHtml}
                        </tbody>
                    </table>
                </div>

                <div class="tax-note">
                    <strong>Sin letra chica:</strong> todos los valores son precios finales. Sobre la diferencia entre tu precio de venta y el costo base ya se descuenta únicamente la carga fiscal correspondiente a la operación facturada (IVA e Ingresos Brutos sobre tu margen). Por eso la última columna es <strong>la plata limpia que te queda en mano</strong> por cada unidad vendida.
                </div>
            </div>
        </section>

        <section class="band band-stone">
            <div class="container">
                <div class="section-head">
                    <div class="kicker sage">Adaptable a tu momento</div>
                    <h2>Dos formas habituales de aprovechar la plataforma</h2>
                </div>
                <div class="grid-2">
                    <div class="clean-card top-sage">
                        <div class="card-tag sage">Opción 1 · Emprendimientos locales</div>
                        <h3>Reparto barrial o punto de retiro en tu casa</h3>
                        <p>Ideal si estás empezando en tu barrio de La Plata, Berisso, Ensenada o alrededores y querés construir tu cartera de clientes sin alquilar local ni comprar stock previo.</p>
                    </div>
                    <div class="clean-card top-plum">
                        <div class="card-tag">Opción 2 · Comercios o marcas ya instaladas</div>
                        <h3>Tu propia tienda online llave en mano en todo el país</h3>
                        <p>Si ya tenés un comercio o una marca activa pero necesitás profesionalizar tu venta digital, conectamos tu catálogo, cobros y operativa para escalar sin infraestructura pesada.</p>
                    </div>
                </div>
            </div>
        </section>

        <section class="band">
            <div class="container">
                <div class="section-head">
                    <div class="kicker sage">Preguntas frecuentes</div>
                    <h2>Dudas comunes antes de arrancar</h2>
                </div>
                <div class="faq-list">
                    ${faqHtml}
                </div>
            </div>
        </section>

        <section class="band" style="border-bottom:none;padding-top:16px;">
            <div class="container">
                <div class="closing-dark-box">
                    <h2>¿Cómo damos el primer paso?</h2>
                    <p class="sub">Simple y a tu ritmo, sin necesidad de tener todo resuelto hoy.</p>
                    <div class="closing-steps">
                        <div class="closing-step">
                            <span class="closing-num">1</span>
                            <div>
                                <h3>Charla corta de 10 minutos</h3>
                                <p>Cuando te quede cómodo conversamos (o por audio) para definir cómo te conviene arrancar: reparto a domicilio, retiro en tu casa o los dos combinados.</p>
                            </div>
                        </div>
                        <div class="closing-step">
                            <span class="closing-num terra">2</span>
                            <div>
                                <h3>Probá tu tienda por dentro</h3>
                                <p>Te habilitamos una tienda en Modo Prueba: aunque todavía no tengas el nombre definitivo, entrás desde tu celular, probás configurar precios y horarios, y ves cómo funciona por dentro.</p>
                            </div>
                        </div>
                    </div>
                    <div class="cta-row">
                        <button type="button" class="btn btn-wa" onclick="window.LAMDAWeb.abrirWhatsappPerfil('emprender','cierre_emprender')">💬 Escribir por WhatsApp (${WHATSAPP_DISPLAY})</button>
                        <a href="/comprar" class="btn btn-ghost-light">Ver cómo luce una compra online →</a>
                    </div>
                </div>
            </div>
        </section>
    `;

    return renderLayoutWeb({
        pageId: 'emprender',
        canonicalPath: '/emprender',
        title,
        description,
        keywords: 'emprendimiento frutos secos sin stock, abrir tienda online alimentos saludables, vender frutos secos marca propia la plata, tienda online dietetica',
        jsonLd,
        enableLangSwitcher: false,
        headerCtaHtml: `<button type="button" class="hdr-cta sage" onclick="window.LAMDAWeb.abrirWhatsappPerfil('emprender','header_emprender')">Pedir Modo Prueba</button>`,
        bodyHtml,
        waFabLabel: 'Quiero probar',
        waFabPerfil: 'emprender',
        hideEmprenderInternalWords: true
    });
}

module.exports = {
    generarPaginaEmprender
};
