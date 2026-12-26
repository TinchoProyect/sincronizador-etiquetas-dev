/**
 * Página dedicada /productores — Productores de Origen, Acopiadores y Pool Mayorista
 * Tono sobrio, industrial y de igual a igual (SIN selector ES / 中文).
 */

const {
    SITE_URL,
    WHATSAPP_DISPLAY,
    EMAIL_CONTACTO,
    DOMICILIO_DEPOSITO,
    TITULAR_FISCAL
} = require('./configWeb');
const { renderLayoutWeb } = require('./layoutBase');

function generarMapaLote2DHtml() {
    const cajas = [];
    for (let n = 1; n <= 15; n++) {
        const num = String(n).padStart(2, '0');
        if (n <= 4) {
            cajas.push(`<div class="pool-2d-box is-paid"><span class="p2d-num">${num}</span><span class="p2d-tag">Prev.</span></div>`);
        } else if (n === 10) {
            cajas.push(`<div class="pool-2d-box is-paid is-cutoff"><span class="p2d-num">${num}</span><span class="p2d-tag">Cupo</span></div>`);
        } else if (n <= 9) {
            cajas.push(`<div class="pool-2d-box is-paid"><span class="p2d-num">${num}</span><span class="p2d-tag">Seña</span></div>`);
        } else if (n <= 12) {
            cajas.push(`<div class="pool-2d-box is-reserved"><span class="p2d-num">${num}</span><span class="p2d-tag">CUIT</span></div>`);
        } else {
            cajas.push(`<div class="pool-2d-box is-free"><span class="p2d-num">${num}</span><span class="p2d-tag">Libre</span></div>`);
        }
    }

    return `
        <div class="pool-2d-panel" role="img" aria-label="Esquema ilustrativo del lote piloto en el Portal del Productor: 15 cajas cerradas con 10 señas auditadas por LAMDA, 2 reservas con CUIT y 3 cajas libres">
            <div class="pool-2d-top">
                <div class="pool-2d-title">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>
                    <span>Portal del Productor · Vista de Lote</span>
                </div>
                <span class="pool-2d-status">
                    <span class="pool-2d-dot-ok" aria-hidden="true"></span>
                    Despacho garantizado
                </span>
            </div>

            <div class="pool-2d-meta">
                <div>
                    <strong>Partida Piloto · 15 cajas cerradas × 10 kg</strong>
                    <span>RNE / RNPA vigentes · Lote de referencia ilustrativo</span>
                </div>
                <div class="pool-2d-count">12 / 15</div>
            </div>

            <div class="pool-2d-grid">
                ${cajas.join('\n                ')}
            </div>

            <div class="pool-2d-legend">
                <span><i class="p2d-sw is-paid"></i>Seña auditada (10)</span>
                <span><i class="p2d-sw is-reserved"></i>Reserva CUIT (2)</span>
                <span><i class="p2d-sw is-free"></i>Libre (3)</span>
            </div>

            <div class="pool-2d-steps">
                <div class="pool-2d-step">
                    <span class="p2d-step-n">1</span>
                    <span>Cupo mínimo + <strong>100% señas pre-auditadas</strong> por LAMDA</span>
                </div>
                <div class="pool-2d-step">
                    <span class="p2d-step-n">2</span>
                    <span>Logística directa o <strong>compulsa multi-tramo</strong> a La Plata</span>
                </div>
                <div class="pool-2d-step">
                    <span class="p2d-step-n">3</span>
                    <span>Entrega bloqueada hasta <strong>saldo 100% conciliado</strong> y facturado</span>
                </div>
            </div>
        </div>
    `;
}

function generarPaginaProductores() {
    const title = 'Productores y Pool Mayorista en Gran La Plata | LAMDA';
    const description = 'Conectá tu producción con comercios de Gran La Plata mediante lotes piloto y Pool Mayorista: señas pre-auditadas antes de despachar, logística multi-tramo y nodo receptor propio.';

    const jsonLd = {
        '@context': 'https://schema.org',
        '@graph': [
            {
                '@type': 'Service',
                '@id': `${SITE_URL}/productores#service`,
                name: 'Canal de Productores de Origen y Pool Mayorista en Gran La Plata',
                description,
                serviceType: 'Pool mayorista B2B con garantías previas al despacho, compulsa logística y recepción controlada',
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
                        <div class="kicker-pill">Origen → Nodo La Plata · B2B Directo</div>
                        <h1 class="hero-title">Conectá tu producción con comercios de Gran La Plata, con garantías reales y cero desgaste administrativo</h1>
                        <p class="hero-lead">
                            Trabajamos de igual a igual con <strong>plantas peladoras de pecán del Litoral, partideros de nuez y pasas de Cuyo, aceiteras, apicultores, manisleras de Córdoba, legumbreros y elaboradores en origen</strong> que buscan colocar lotes cerrados en dietéticas, gastronomía y comercios de la región sin perseguir cobranzas sueltas ni lidiar con redespachos inciertos.
                        </p>
                        <div class="cta-row">
                            <button type="button" class="btn btn-plum" onclick="window.LAMDAWeb.abrirWhatsappPerfil('productores','hero_productores')">💬 Evaluar un lote piloto (15 min)</button>
                            <a href="#como-funciona-pool" class="btn btn-outline">Ver garantías y circuito ↓</a>
                        </div>
                    </div>

                    ${generarMapaLote2DHtml()}
                </div>
            </div>
        </section>

        <section class="band">
            <div class="container">
                <div class="section-head">
                    <div class="kicker">Dos vías integradas</div>
                    <h2>Empezá con un lote piloto y escalá según tu cosecha</h2>
                    <p>Podés validar la demanda regional con un lote acotado o combinar rondas directas con abastecimiento regular hacia nuestro depósito en La Plata.</p>
                </div>

                <div class="grid-2">
                    <div class="clean-card top-plum">
                        <div class="card-tag">Vía 01 · Conexión directa B2B</div>
                        <h3>Rondas de Pool Mayorista (Desde un lote piloto)</h3>
                        <p>Activamos una partida de <strong>cajas o bultos cerrados</strong> en entorno controlado. Podés iniciar con un <strong>lote piloto acotado (ej. 10 a 15 cajas)</strong> antes de escalar a pallets completos.</p>
                        <ul class="role-list" style="margin-top:14px;">
                            <li><span class="role-dot" style="background:var(--lamda-plum);">✓</span><span><strong>Vidriera institucional propia:</strong> tu marca, planta, maquinaria, videos y certificaciones (RNE, RNPA, Sin TACC) visibles junto al lote real.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-plum);">✓</span><span><strong>Garantía previa al despacho:</strong> reservas firmes con CUIT y 100% de señas bancarias pre-auditadas por LAMDA antes de mover la carga.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-plum);">✓</span><span><strong>Planilla limpia, cero persecución:</strong> recibís las transferencias ya imputadas por razón social y CUIT para facturar sin atender consultas ni cobros sueltos.</span></li>
                        </ul>
                    </div>

                    <div class="clean-card top-dark">
                        <div class="card-tag steel">Vía 02 · Escala continua</div>
                        <h3>Abastecimiento Regular y Nodo Regional en La Plata</h3>
                        <p>Ingresás como proveedor directo de nuestro depósito central en La Plata (<strong>${DOMICILIO_DEPOSITO}</strong>) para rotación continua y líneas de elaboración propias, con proyección para productores recurrentes de operar un <strong>pulmón de stock regional en La Plata</strong> que acorte entregas y permita planificar fletes troncales con anticipación.</p>
                        <ul class="role-list" style="margin-top:14px;">
                            <li><span class="role-dot" style="background:var(--lamda-dark);">✓</span><span>Único punto de recepción y control físico en La Plata.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-dark);">✓</span><span>Planificación previsible de transporte por pallet y reposición ordenada.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-dark);">✓</span><span>Trato directo y cuentas claras de punta a punta.</span></li>
                        </ul>
                    </div>
                </div>
            </div>
        </section>

        <section id="como-funciona-pool" class="band band-stone">
            <div class="container">
                <div class="section-head">
                    <div class="kicker">Quién hace qué en cada ronda</div>
                    <h2>Intervención mínima en planta, control y logística resueltos por LAMDA</h2>
                    <p>El circuito está pensado para que ni tu planta despache sin respaldo ni el comprador transfiera al vacío.</p>
                </div>

                <div class="flow-arrow-grid">
                    <div class="clean-card top-sage">
                        <div class="card-tag sage">01 · Origen (Tu planta)</div>
                        <h3>Vidriera, condiciones y 1 solo despacho</h3>
                        <ul class="role-list" style="margin-top:12px;">
                            <li><span class="role-dot" style="background:var(--lamda-sage);">1</span><span>Definís producto, calibre, caja cerrada, precio salida de planta, porcentaje de seña y cupo mínimo (con opción de ensayo privado previo).</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-sage);">2</span><span>Mostrás tu establecimiento, procesos y certificaciones junto a las fotos reales del lote.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-sage);">3</span><span>Despachás un único envío consolidado recién cuando recibís la autorización garantizada de LAMDA.</span></li>
                        </ul>
                    </div>

                    <div class="clean-card top-plum">
                        <div class="card-tag">02 · Garantía y Logística (LAMDA)</div>
                        <h3>Auditoría de señas y ruta resuelta</h3>
                        <ul class="role-list" style="margin-top:12px;">
                            <li><span class="role-dot" style="background:var(--lamda-plum);">1</span><span>Validamos las reservas con CUIT y auditamos el 100% de las señas bancarias antes de habilitar la salida.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-plum);">2</span><span>Resolvemos el traslado: tu expreso habitual o <strong>compulsa entre transportes</strong>, incluyendo empalme desde cabeceras en CABA (ej. Villa Soldati) hasta nuestro depósito en La Plata.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-plum);">3</span><span>Te entregamos la planilla ordenada por razón social, CUIT y comprobante para facturar sin desgaste.</span></li>
                        </ul>
                    </div>

                    <div class="clean-card top-dark">
                        <div class="card-tag steel">03 · Nodo Receptor La Plata</div>
                        <h3>Control físico y candado de saldo</h3>
                        <ul class="role-list" style="margin-top:12px;">
                            <li><span class="role-dot" style="background:var(--lamda-dark);">1</span><span>Recibimos el lote en depósito La Plata y verificamos cantidad y estado físico de cada caja.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-dark);">2</span><span>Habilitamos la cancelación del saldo restante y el registro de facturación formal contra mercadería ya arribada.</span></li>
                            <li><span class="role-dot" style="background:var(--lamda-dark);">3</span><span>Ninguna caja se entrega al comprador sin el 100% del saldo conciliado y liberado.</span></li>
                        </ul>
                    </div>
                </div>

                <div class="clean-card" style="margin-top:20px;text-align:center;background:#ffffff;border-color:var(--lamda-plum-line);font-size:13.8px;">
                    <strong>Reglas claras de punta a punta:</strong> cajas cerradas de origen · comercios con CUIT verificado · señas y saldos bancarios conciliados antes de entregar · logística directa o multi-tramo resuelta hasta La Plata.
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
                        <p>Partideros de nuez Chandler, pasas de uva, aceites de oliva extra virgen y aceitunas en cajas o bultos cerrados de origen.</p>
                    </div>
                    <div class="clean-card">
                        <div class="card-tag">Litoral / Entre Ríos</div>
                        <h3>Pecán y apicultura</h3>
                        <p>Plantas peladoras de nuez pecán, productores de miel pura y derivados regionales con trazabilidad de lote.</p>
                    </div>
                    <div class="clean-card">
                        <div class="card-tag">Córdoba / NOA</div>
                        <h3>Maní y legumbres</h3>
                        <p>Manisleras, acopiadores de porotos, garbanzos, lentejas y chía en bulto cerrado de planta.</p>
                    </div>
                    <div class="clean-card">
                        <div class="card-tag">Elaboradores</div>
                        <h3>Alimentos saludables</h3>
                        <p>Molinos, harinas especiales, deshidratados y líneas regionales con capacidad de despacho consolidado.</p>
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
                    <h2>Coordinemos 15 minutos para evaluar un primer lote piloto</h2>
                    <p class="sub">Revisamos tu producto, el formato de caja cerrada, las condiciones de seña y la mejor alternativa logística hasta nuestro nodo en La Plata.</p>
                    <div class="cta-row">
                        <button type="button" class="btn btn-wa" onclick="window.LAMDAWeb.abrirWhatsappPerfil('productores','cierre_productores')">💬 Coordinar por WhatsApp (${WHATSAPP_DISPLAY})</button>
                        <button type="button" class="btn btn-ghost-light" onclick="window.LAMDAWeb.abrirModalContacto({ canal: 'email', perfil: 'productores', origen: 'cierre_productores_email' })">✉ Enviar propuesta por correo</button>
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
        keywords: 'distribuidor frutos secos la plata, vender nueces pecan por mayor buenos aires, pool mayorista alimentos origen, nodo logistico alimentos la plata',
        jsonLd,
        enableLangSwitcher: false,
        headerCtaHtml: `<button type="button" class="hdr-cta" onclick="window.LAMDAWeb.abrirWhatsappPerfil('productores','header_productores')">Evaluar lote piloto</button>`,
        bodyHtml,
        waFabLabel: 'Productores',
        waFabPerfil: 'productores'
    });
}

module.exports = {
    generarPaginaProductores
};
