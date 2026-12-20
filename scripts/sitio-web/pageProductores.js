/**
 * Página dedicada /productores — Productores de Origen, Acopiadores y Pool Mayorista
 * Tono sobrio, industrial y de igual a igual (SIN selector ES / 中文).
 */

const {
    SITE_URL,
    PORTAL_B2B_URL,
    WHATSAPP_DISPLAY,
    EMAIL_CONTACTO,
    DOMICILIO_DEPOSITO,
    TITULAR_FISCAL
} = require('./configWeb');
const { renderLayoutWeb } = require('./layoutBase');

function generarPaginaProductores() {
    const title = 'Productores y Pool Mayorista en Gran La Plata | LAMDA';
    const description = 'Desembarcá con tu producción en dietéticas, panaderías y gastronómicos de La Plata. Distribución directa y rondas de Pool Mayorista en un solo viaje.';

    const jsonLd = {
        '@context': 'https://schema.org',
        '@graph': [
            {
                '@type': 'Service',
                '@id': `${SITE_URL}/productores#service`,
                name: 'Canal de Productores de Origen y Pool Mayorista en Gran La Plata',
                description,
                serviceType: 'Distribución mayorista y rondas de compra conjunta B2B',
                provider: { '@id': `${SITE_URL}/#organization` },
                areaServed: [
                    { '@type': 'City', name: 'La Plata' },
                    { '@type': 'City', name: 'Berisso' },
                    { '@type': 'City', name: 'Ensenada' }
                ],
                url: `${SITE_URL}/productores`
            },
            {
                '@type': 'BreadcrumbList',
                itemListElement: [
                    { '@type': 'ListItem', position: 1, name: 'Inicio', item: `${SITE_URL}/` },
                    { '@type': 'ListItem', position: 2, name: 'Productores y Pool', item: `${SITE_URL}/productores` }
                ]
            }
        ]
    };

    const bodyHtml = `
        <section class="hero-band hero-slate">
            <div class="container">
                <div class="hero-grid">
                    <div>
                        <div class="kicker-pill">Origen → Gran La Plata · B2B</div>
                        <h1 class="hero-title">Llevá tu producción directo a dietéticas, panaderías y gastronómicos de Gran La Plata</h1>
                        <p class="hero-lead">
                            Trabajamos de igual a igual con <strong>partideros de nuez y pasas de Mendoza y Cuyo, productores de aceite de oliva, plantas de pecán del Litoral, manisleras de Córdoba, legumbreros y elaboradores regionales</strong> que buscan entrar con volumen y orden en La Plata, Berisso y Ensenada sin armar estructura comercial ni reparto propio.
                        </p>
                        <div class="cta-row">
                            <button type="button" class="btn btn-plum" onclick="window.LAMDAWeb.abrirWhatsappPerfil('productores','hero_productores')">💬 Coordinar charla (15 min)</button>
                            <a href="#como-funciona-pool" class="btn btn-outline">Ver cómo funciona el Pool ↓</a>
                        </div>
                    </div>

                    <div class="browser-frame">
                        <div class="browser-bar">
                            <span class="browser-dots">
                                <span style="background:#ef4444;"></span>
                                <span style="background:#f59e0b;"></span>
                                <span style="background:#10b981;"></span>
                            </span>
                            <span>portal.lamdaser.com · Pool Mayorista</span>
                        </div>
                        <div class="browser-screen">
                            <img src="/web-assets/pool-hero.webp" alt="Vista real de la sección Pool de Compras Conjuntas en el Portal B2B de LAMDA" loading="eager">
                        </div>
                    </div>
                </div>
            </div>
        </section>

        <section class="band">
            <div class="container">
                <div class="section-head">
                    <div class="kicker">Dos vías integradas</div>
                    <h2>Elegí el esquema que mejor acompaña tu escala y cosecha</h2>
                    <p>Podés trabajar con una modalidad o combinar ambas según el tipo de mercadería, la estacionalidad y el volumen que quieras colocar.</p>
                </div>

                <div class="grid-2">
                    <div class="clean-card top-dark">
                        <div class="card-tag steel">Vía 01 · Abastecimiento regular</div>
                        <h3>Proveedor Directo de LAMDA</h3>
                        <p>Ingresás como proveedor de nuestra distribuidora para abastecer nuestro depósito central en La Plata (<strong>${DOMICILIO_DEPOSITO}</strong>). La mercadería se integra a nuestra rotación habitual hacia dietéticas, autoservicios, heladerías, panaderías y líneas propias de fraccionado y mezclas.</p>
                        <ul class="role-list" style="margin-top:14px;">
                            <li><span class="role-dot" style="background:var(--lamda-dark);">✓</span><span>Reposición previsible y planificación por lote.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-dark);">✓</span><span>Un único punto de recepción y pago en La Plata.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-dark);">✓</span><span>Trato directo y cuentas claras de punta a punta.</span></li>
                        </ul>
                    </div>

                    <div class="clean-card top-plum">
                        <div class="card-tag">Vía 02 · Preventa agrupada</div>
                        <h3>Rondas de Pool Mayorista (Compras Conjuntas)</h3>
                        <p>Activamos una ronda programada en nuestra plataforma <strong>portal.lamdaser.com</strong> visible para toda nuestra cartera B2B. Vos definís formatos cerrados, precios y el cupo mínimo en kilos; recién cuando el volumen está asegurado bajás un único lote consolidado.</p>
                        <ul class="role-list" style="margin-top:14px;">
                            <li><span class="role-dot" style="background:var(--lamda-plum);">✓</span><span><strong>Sin fletes en falso:</strong> un solo viaje consolidado a depósito.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-plum);">✓</span><span><strong>Multi-formato:</strong> sumás bultos/baldes gastronómicos y packs para dietéticas en la misma ronda.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-plum);">✓</span><span><strong>Cero cobranzas sueltas:</strong> LAMDA absorbe la distribución capilar y la rendición ordenada.</span></li>
                        </ul>
                    </div>
                </div>
            </div>
        </section>

        <section id="como-funciona-pool" class="band band-stone">
            <div class="container">
                <div class="section-head">
                    <div class="kicker">Quién hace qué en cada ronda</div>
                    <h2>Intervención mínima en origen, operativa concentrada en LAMDA</h2>
                    <p>Diseñamos el circuito para que tu empresa no pierda tiempo gestionando ventas minoristas, consultas aisladas ni entregas puerta a puerta en la ciudad.</p>
                </div>

                <div class="flow-arrow-grid">
                    <div class="clean-card top-sage">
                        <div class="card-tag sage">01 · Origen (Tu empresa)</div>
                        <h3>Intervención mínima · 1 solo viaje</h3>
                        <ul class="role-list" style="margin-top:12px;">
                            <li><span class="role-dot" style="background:var(--lamda-sage);">1</span><span>Definís formatos habilitados, cupo mínimo en kilos y condiciones de pago.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-sage);">2</span><span>Al cerrarse el cupo, despachás un único lote consolidado a nuestro depósito en La Plata.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-sage);">3</span><span>Recibís acreditaciones directas y/o rendición íntegra de sobres cerrados.</span></li>
                        </ul>
                    </div>

                    <div class="clean-card top-plum">
                        <div class="card-tag">02 · Articulador local (LAMDA)</div>
                        <h3>Absorbemos toda la carga operativa</h3>
                        <ul class="role-list" style="margin-top:12px;">
                            <li><span class="role-dot" style="background:var(--lamda-plum);">1</span><span>Activamos y difundimos la ronda en nuestra cartera de dietéticas, panaderías y gastronómicos.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-plum);">2</span><span>Consolidamos reservas, confirmamos disponibilidad antes de salir y etiquetamos bultos.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-plum);">3</span><span>Repartimos puerta a puerta en La Plata, Berisso y Ensenada con logística propia y rendición trazable.</span></li>
                        </ul>
                    </div>

                    <div class="clean-card top-dark">
                        <div class="card-tag steel">03 · Destino (Comercios)</div>
                        <h3>Demanda agrupada y previsible</h3>
                        <ul class="role-list" style="margin-top:12px;">
                            <li><span class="role-dot" style="background:var(--lamda-dark);">1</span><span>Acceden a mercadería directa de origen por ronda programada.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-dark);">2</span><span>Eligen el formato que trabajan desde su portal mayorista habitual.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-dark);">3</span><span>Reciben en su local con respaldo y entrega local de LAMDA.</span></li>
                        </ul>
                    </div>
                </div>

                <div class="clean-card" style="margin-top:20px;text-align:center;background:#ffffff;border-color:var(--lamda-plum-line);font-size:13.8px;">
                    <strong>Todo es configurable por ronda:</strong> formatos habilitados · cupo mínimo en kilos · condiciones de pago (transferencia directa y/o sobre cerrado contra entrega) · fecha de bajada en depósito.
                </div>
            </div>
        </section>

        <section class="band">
            <div class="container">
                <div class="section-head">
                    <div class="kicker">Rubros que articulamos</div>
                    <h2>Producciones que buscan desembarcar en la región</h2>
                </div>
                <div class="grid-4">
                    <div class="clean-card">
                        <div class="card-tag">Mendoza / Cuyo</div>
                        <h3>Nueces, pasas y oliva</h3>
                        <p>Partideros de nuez Chandler, pasas de uva, aceites de oliva extra virgen y aceitunas en formatos comerciales y gastronómicos.</p>
                    </div>
                    <div class="clean-card">
                        <div class="card-tag">Litoral / Entre Ríos</div>
                        <h3>Pecán y apicultura</h3>
                        <p>Plantas de nuez pecán, productores de miel pura en baldes o packs fraccionados y derivados regionales.</p>
                    </div>
                    <div class="clean-card">
                        <div class="card-tag">Córdoba / NOA</div>
                        <h3>Maní y legumbres</h3>
                        <p>Manisleras, acopiadores de porotos, garbanzos, lentejas y chía listos para fraccionamiento o bulto cerrado.</p>
                    </div>
                    <div class="clean-card">
                        <div class="card-tag">Elaboradores</div>
                        <h3>Alimentos saludables</h3>
                        <p>Molinos, harinas especiales, deshidratados y líneas regionales con capacidad de entrega consolidada.</p>
                    </div>
                </div>
            </div>
        </section>

        <section class="band" style="border-bottom:none;padding-top:16px;">
            <div class="container">
                <div class="fiscal-card" style="margin-bottom:20px;">
                    <div>
                        <div class="fc-lbl">Identificación fiscal y depósito propio</div>
                        <div><strong>${TITULAR_FISCAL}</strong></div>
                        <div style="font-size:13.5px;color:var(--lamda-steel);margin-top:2px;">Depósito central: <strong>${DOMICILIO_DEPOSITO}</strong> · Email: <strong>${EMAIL_CONTACTO}</strong></div>
                    </div>
                    <div style="font-size:12.8px;font-weight:800;color:var(--lamda-plum-dark);">Un único responsable<br>de punta a punta</div>
                </div>

                <div class="closing-dark-box">
                    <h2>Coordinemos una charla breve para evaluar tu producto</h2>
                    <p class="sub">15 minutos por llamada o WhatsApp alcanzan para definir si conviene arrancar como proveedor directo, con una ronda piloto de Pool Mayorista o combinando ambas vías.</p>
                    <div class="cta-row">
                        <button type="button" class="btn btn-wa" onclick="window.LAMDAWeb.abrirWhatsappPerfil('productores','cierre_productores')">💬 WhatsApp directo (${WHATSAPP_DISPLAY})</button>
                        <button type="button" class="btn btn-ghost-light" onclick="window.LAMDAWeb.abrirModalContacto({ canal: 'email', perfil: 'productores', origen: 'cierre_productores_email' })">✉ Escribir por correo</button>
                        <a href="${PORTAL_B2B_URL}" target="_blank" rel="noopener" class="btn btn-ghost-light" onclick="window.LAMDAWeb.registrarClicPortalB2B('productores')">Ver Portal B2B ↗</a>
                    </div>
                </div>
            </div>
        </section>
    `;

    return renderLayoutWeb({
        pageId: 'productores',
        canonicalPath: '/productores',
        title,
        description,
        keywords: 'distribuidor nueces la plata, vender frutos secos por mayor buenos aires, pool de compras mayorista alimentos, proveedor mendoza cordoba la plata',
        jsonLd,
        enableLangSwitcher: false,
        headerCtaHtml: `<button type="button" class="hdr-cta" onclick="window.LAMDAWeb.abrirWhatsappPerfil('productores','header_productores')">Coordinar charla</button>`,
        bodyHtml,
        waFabLabel: 'Productores',
        waFabPerfil: 'productores'
    });
}

module.exports = {
    generarPaginaProductores
};
