require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const pool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: parseInt(process.env.DB_PORT || '5432', 10),
});

const PUBLIC_DIR = path.join(__dirname, '../b2b-portal/public');
const ETIQUETAS_DIR = path.join(__dirname, '../src/app-etiquetas');
const LOGISTICA_DIR = path.join(__dirname, '../src/logistica');

const SITE_URL = process.env.PUBLIC_SITE_URL || 'https://lamdaser.com';
const PORTAL_B2B_URL = 'https://portal.lamdaser.com';
const TIENDA_PUBLICA_BASE_URL = 'https://tienda.lamdaser.com';
const WHATSAPP_DISPLAY = '221 661-5746';
const WHATSAPP_WA = '5492216615746';
const EMAIL_CONTACTO = 'miserrano75@gmail.com';

const WA_PLANTILLAS = {
    mayorista: 'Hola LAMDA! Te escribo desde lamdaser.com por abastecimiento MAYORISTA (comercio / gastronomía / producción). Mi nombre y localidad son: ',
    nodo: 'Hola LAMDA! Vi en lamdaser.com el modelo de NODOS y me interesa conocer cómo abrir mi propia Tienda Marca Blanca. Mi nombre y zona son: ',
    minorista: 'Hola LAMDA! Te escribo desde lamdaser.com por una compra MINORISTA (consumo personal / pequeño emprendimiento). Estoy en la zona de: ',
    proveedor: 'Hola LAMDA! Te escribo desde lamdaser.com como PRODUCTOR / PROVEEDOR del interior para conversar sobre distribución o rondas de Pool de Compras Conjuntas en La Plata. Mi nombre y producto son: '
};

function escHtmlServer(raw) {
    return String(raw || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function esModoLaboratorioGenerador() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    return dbName === 'etiquetas_pruebas' || flagLab === 'true' || flagLab === '1';
}

function resolverUrlPublicaAssetNodo(raw) {
    const val = String(raw || '').trim();
    if (!val) return null;
    if (/^https?:\/\//i.test(val)) return val;
    if (val.startsWith('/')) return `${TIENDA_PUBLICA_BASE_URL}${val}`;
    return `${TIENDA_PUBLICA_BASE_URL}/${val}`;
}

function formatearNodoPublicoWeb(r) {
    const slug = String(r.slug || '').trim();
    const tema = (r.tema_visual && typeof r.tema_visual === 'object') ? r.tema_visual : {};
    const paleta = (tema.paleta && typeof tema.paleta === 'object') ? tema.paleta : {};
    const logos = (tema.logos && typeof tema.logos === 'object') ? tema.logos : {};

    const retiro = Boolean(r.permitir_retiro_nodo);
    const reparto = Boolean(r.permitir_reparto_propio);
    const encomienda = Boolean(r.permitir_encomienda);
    const modalidadesLabels = [];
    if (retiro) modalidadesLabels.push('Retiro sin cargo');
    if (reparto) modalidadesLabels.push('Reparto propio');
    if (encomienda) modalidadesLabels.push('Envíos por correo / encomienda');

    const logoRaw = logos.horizontal || logos.horizontal_png || logos.principal || logos.principal_png || logos.cuadrado || logos.cuadrado_png || logos.isotipo || logos.isotipo_png || null;
    const isotipoRaw = logos.isotipo || logos.isotipo_png || logos.cuadrado || logos.cuadrado_png || null;

    return {
        slug,
        nombre_marca: String(r.nombre_marca || '').trim(),
        subtitulo_marca: String(r.subtitulo_marca || '').trim(),
        bajada_marca: String(r.bajada_marca || '').trim(),
        barrio_zona: String(r.barrio_zona || '').trim(),
        modalidades: { retiro, reparto, encomienda },
        modalidades_labels: modalidadesLabels,
        color_primario: String(paleta.primario || r.color_primario || '#82467E').trim(),
        fondo_tarjeta: String(paleta.fondo || '#FFFFFF').trim(),
        borde_color: String(paleta.borde || '#E5E5E3').trim(),
        logo_incluye_texto: Boolean(tema.logo_incluye_texto),
        logo_url: resolverUrlPublicaAssetNodo(logoRaw),
        isotipo_url: resolverUrlPublicaAssetNodo(isotipoRaw),
        url_tienda: `${TIENDA_PUBLICA_BASE_URL}/tienda/${encodeURIComponent(slug)}`
    };
}

async function obtenerNodosActivosWeb() {
    const argJson = process.argv.find((a) => a.startsWith('--prod-nodos-json='));
    if (argJson) {
        const filePath = argJson.slice('--prod-nodos-json='.length).trim();
        if (filePath && fs.existsSync(filePath)) {
            const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            const lista = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.nodos) ? parsed.nodos : []);
            console.log(`ℹ️ [NODOS-WEB] Cargados ${lista.length} nodo(s) desde snapshot externo: ${filePath}`);
            return lista.filter((n) => n && n.slug && n.nombre_marca);
        }
        throw new Error(`No existe el archivo indicado en --prod-nodos-json: ${filePath}`);
    }

    const isLab = esModoLaboratorioGenerador();
    if (isLab) {
        console.warn('⚠️ [MODO LABORATORIO] Generando snapshot con BD "etiquetas_pruebas". Se excluyen automáticamente nodos con nombres de prueba/demo.');
    }

    const query = `
        SELECT id, slug, nombre_marca, subtitulo_marca, bajada_marca, barrio_zona,
               permitir_retiro_nodo, permitir_reparto_propio, permitir_encomienda,
               color_primario, tema_visual
        FROM public.nodos_maestro
        WHERE activo = true
          AND COALESCE(modo_prueba, false) = false
          AND COALESCE(mostrar_en_web_lamda, true) = true
        ORDER BY id ASC;
    `;
    const { rows } = await pool.query(query);
    const regexFicticio = /\b(test|demo|simulacion|simulación|ficticio|prueba)\b/i;
    return rows
        .filter((r) => {
            if (!r.slug || !r.nombre_marca) return false;
            if (isLab && (regexFicticio.test(String(r.slug)) || regexFicticio.test(String(r.nombre_marca)))) {
                console.warn(`   ↳ Excluido nodo ficticio de laboratorio: ${r.slug}`);
                return false;
            }
            return true;
        })
        .map(formatearNodoPublicoWeb);
}

function renderizarTarjetasTiendasActivasSSR(nodosActivos) {
    if (!Array.isArray(nodosActivos) || nodosActivos.length === 0) {
        return `<div class="clean-card" style="grid-column:1 / -1;text-align:center;color:var(--lamda-steel);">
            <p data-i18n="tiendas_empty">Consultanos por WhatsApp para conocer el punto de compra online más cercano a tu zona.</p>
        </div>`;
    }
    return nodosActivos.map((n) => {
        const color = escHtmlServer(n.color_primario || '#82467E');
        const fondo = escHtmlServer(n.fondo_tarjeta || '#FFFFFF');
        const borde = escHtmlServer(n.borde_color || '#E5E5E3');
        const nombre = escHtmlServer(n.nombre_marca);
        const bajada = escHtmlServer(n.bajada_marca || n.subtitulo_marca || 'Tienda de alimentos saludables');
        const zona = escHtmlServer(n.barrio_zona || '');
        const slug = escHtmlServer(n.slug);
        const url = escHtmlServer(n.url_tienda);
        const iniciales = escHtmlServer((n.nombre_marca || 'T').trim().slice(0, 2).toUpperCase());
        const chips = (Array.isArray(n.modalidades_labels) ? n.modalidades_labels : [])
            .map((m) => `<span class="tienda-chip">${escHtmlServer(m)}</span>`)
            .join('');
        const logoHtml = n.logo_url
            ? `<img src="${escHtmlServer(n.logo_url)}" alt="${nombre}" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='inline-flex';"><span class="tienda-logo-fallback" style="display:none;background:${color};">${iniciales}</span>`
            : `<span class="tienda-logo-fallback" style="background:${color};">${iniciales}</span>`;
        const tituloHtml = n.logo_incluye_texto
            ? `<div class="tienda-brand-subname">${nombre}</div>`
            : `<h3 class="tienda-title">${nombre}</h3>`;
        return `<article class="tienda-card" style="border-top-color:${color};border-color:${borde};" data-nodo-slug="${slug}">
            <div class="tienda-logo-stage" style="background:${fondo};border-bottom-color:${borde};">
                ${logoHtml}
            </div>
            <div class="tienda-card-body">
                ${zona ? `<div class="tienda-zone">📍 ${zona}</div>` : ''}
                ${tituloHtml}
                <p class="tienda-bajada">${bajada}</p>
                ${chips ? `<div class="tienda-chips">${chips}</div>` : ''}
                <a href="${url}" target="_blank" rel="noopener" class="tienda-cta" style="background:${color};" onclick="registrarClicTiendaActiva('${slug}','${nombre.replace(/'/g, "\\'")}')">
                    <span data-i18n="tienda_cta_go">Ir a la tienda →</span>
                </a>
            </div>
        </article>`;
    }).join('\n');
}

const DICT_ZH = {
    'Almendras': '杏仁 (Almendras)',
    'Nueces': '核桃 (Nueces)',
    'Castañas': '腰果/栗子 (Castañas)',
    'Maní': '花生 (Maní)',
    'Avellanas': '榛子 (Avellanas)',
    'Pistachos': '开心果 (Pistachos)',
    'Pasas de Uva': '葡萄干 (Pasas de Uva)',
    'Ciruelas': '李子干/西梅 (Ciruelas)',
    'Dátiles': '椰枣 (Dátiles)',
    'Arándanos': '蔓越莓干 (Arándanos)',
    'Banana Chips': '香蕉片 (Banana Chips)',
    'Coco': '椰丝/椰片 (Coco)',
    'Avena': '燕麦 (Avena)',
    'Granola': '格兰诺拉麦片 (Granola)',
    'Barritas': '能量谷物棒 (Barritas)',
    'Mix': '混合坚果/什锦果仁 (Mix)',
    'Semillas': '种子类 (Semillas)',
    'Chía': '奇亚籽 (Chía)',
    'Lino': '亚麻籽 (Lino)',
    'Girasol': '葵花籽 (Girasol)',
    'Sésamo': '芝麻 (Sésamo)',
    'Zapallo': '南瓜籽 (Zapallo)',
    'Quinoa': '藜麦 (Quinoa)',
    'Amaranto': '苋菜籽 (Amaranto)',
    'Mijo': '小米 (Mijo)',
    'Arroz': '大米/糙米 (Arroz)',
    'Legumbres': '豆类 (Legumbres)',
    'Lentejas': '扁豆 (Lentejas)',
    'Garbanzos': '鹰嘴豆 (Garbanzos)',
    'Porotos': '菜豆/芸豆 (Porotos)',
    'Arvejas': '豌豆 (Arvejas)',
    'Harinas': '面粉/谷物粉 (Harinas)',
    'Especias': '香料与调味品 (Especias)',
    'Condimentos': '调味料 (Condimentos)',
    'Pimienta': '胡椒 (Pimienta)',
    'Orégano': '牛至 (Orégano)',
    'Pimentón': '甜椒粉 (Pimentón)',
    'Comino': '孜然 (Comino)',
    'Cúrcuma': '姜黄粉 (Cúrcuma)',
    'Canela': '肉桂 (Canela)',
    'Ajo': '大蒜粉/粒 (Ajo)',
    'Perejil': '欧芹 (Perejil)',
    'Provenzal': '普罗旺斯香草 (Provenzal)',
    'Azúcar': '糖类 (Azúcar)',
    'Miel': '蜂蜜 (Miel)',
    'Aceite': '食用油/橄榄油 (Aceite)',
    'Cacao': '可可粉 (Cacao)',
    'Chocolate': '巧克力 (Chocolate)',
    'Tutucas': '膨化玉米豆 (Tutucas)',
    'Copos': '玉米片/谷物片 (Copos)',
    'Almohaditas': '夹心谷物枕 (Almohaditas)',
    'Aros': '谷物圈 (Aros)',
    'Bolitas': '巧克力谷物球 (Bolitas)',
    'Soja': '大豆/大豆蛋白 (Soja)',
    'Sal': '盐 (Sal)',
    'Bicarbonato': '小苏打 (Bicarbonato)',
    'Levadura': '酵母 (Levadura)',
    'Maíz': '玉米/爆米花 (Maíz)',
    'Trigo': '小麦/布尔古尔麦 (Trigo)',
    'Fécula': '淀粉 (Fécula)',
    'Almidón': '玉米淀粉 (Almidón)',
    'Manzanilla': '洋甘菊 (Manzanilla)',
    'Té': '茶叶/草本茶 (Té)',
    'Yerba': '马黛茶 (Yerba)'
};

const FAMILIA_ZH = {
    'Alimentos': '食品与天然食材 (Alimentos)',
    'Frutos Secos': '坚果类 (Frutos Secos)',
    'Semillas': '种子类 (Semillas)',
    'Cereales': '谷物与麦片 (Cereales)',
    'Legumbres': '豆类 (Legumbres)',
    'Especias': '香料与调味品 (Especias)',
    'Frutas Desecadas': '果干与蜜饯 (Frutas Desecadas)',
    'Harinas': '面粉与烘焙粉 (Harinas)',
    'Reposteria': '烘焙与甜品原料 (Repostería)',
    'General': '综合商品 (General)'
};

function traducirRubroZh(texto) {
    if (!texto) return '综合食品 (General)';
    for (const [es, zh] of Object.entries(DICT_ZH)) {
        if (texto.toLowerCase().includes(es.toLowerCase())) {
            return zh;
        }
    }
    return texto;
}

function traducirNombreArticuloZh(nombre) {
    if (!nombre) return '';
    let zhHints = [];
    for (const [es, zh] of Object.entries(DICT_ZH)) {
        if (nombre.toLowerCase().includes(es.toLowerCase())) {
            const cleanZh = zh.split(' (')[0];
            if (!zhHints.includes(cleanZh)) zhHints.push(cleanZh);
        }
    }
    if (zhHints.length > 0) {
        return `${nombre} · [${zhHints.slice(0, 2).join(' / ')}]`;
    }
    return nombre;
}

async function obtenerCatalogoPublico() {
    const query = `
        SELECT DISTINCT ON (la.articulo_numero)
            la.articulo_numero AS codigo,
            COALESCE(ba.descripcion_generada, ba.descripcion, sc.descripcion, la.articulo_numero) AS nombre,
            COALESCE(bf.nombre, ba.rubro, 'Alimentos') AS familia,
            ba.sub_rubro,
            COALESCE(ba.kilos_unidad, sc.kilos_unidad, 1.0) AS peso_unitario_kg,
            ba.propiedades_dinamicas
        FROM public.bunker_lista_articulos la
        LEFT JOIN public.bunker_articulos ba ON ba.articulo_id = la.articulo_numero
        LEFT JOIN public.bunker_familias bf ON bf.id = ba.familia_id
        LEFT JOIN public.stock_real_consolidado sc ON sc.articulo_numero = la.articulo_numero
        WHERE la.disponible = true
          AND la.precio_final > 0
          AND COALESCE(bf.nombre, ba.rubro, 'Alimentos') NOT ILIKE '%Insumo%'
        ORDER BY la.articulo_numero ASC;
    `;
    const { rows } = await pool.query(query);
    return rows.map(r => {
        let props = {};
        if (r.propiedades_dinamicas && typeof r.propiedades_dinamicas === 'object') {
            props = r.propiedades_dinamicas;
        } else if (typeof r.propiedades_dinamicas === 'string') {
            try { props = JSON.parse(r.propiedades_dinamicas); } catch (_) { props = {}; }
        }
        let rawPrinc = props.articulo_principal || props['Artículo Principal'] || r.sub_rubro || 'General';
        if (rawPrinc && typeof rawPrinc === 'object' && rawPrinc.valor) {
            rawPrinc = rawPrinc.valor;
        }
        const artPrincipal = String(rawPrinc || 'General').trim();
        let rawPres = props.presentacion || props['Presentación'] || (r.peso_unitario_kg ? `${Number(r.peso_unitario_kg)} kg` : 'Unidad');
        if (rawPres && typeof rawPres === 'object' && rawPres.valor) {
            rawPres = rawPres.valor;
        }
        const presentacion = String(rawPres || 'Unidad').trim();
        return {
            codigo: String(r.codigo).trim(),
            nombre: String(r.nombre || '').trim(),
            nombre_zh: traducirNombreArticuloZh(String(r.nombre || '').trim()),
            familia: String(r.familia || 'Alimentos').trim(),
            familia_zh: FAMILIA_ZH[String(r.familia || 'Alimentos').trim()] || '食品与天然食材 (Alimentos)',
            rubro: artPrincipal,
            rubro_zh: traducirRubroZh(artPrincipal),
            sub_rubro: String(r.sub_rubro || '').trim(),
            presentacion,
            peso_kg: r.peso_unitario_kg ? Number(r.peso_unitario_kg) : null,
            propiedades: props
        };
    });
}

function agruparCatalogo(articulos) {
    const porRubro = {};
    for (const art of articulos) {
        const key = art.rubro || 'General';
        if (!porRubro[key]) porRubro[key] = [];
        porRubro[key].push(art);
    }
    return Object.entries(porRubro)
        .map(([rubro, items]) => ({
            rubro,
            rubro_zh: traducirRubroZh(rubro),
            cantidad: items.length,
            ejemplos: items.slice(0, 6).map(i => i.nombre),
            items
        }))
        .sort((a, b) => b.cantidad - a.cantidad);
}

function generarLlmsTxt(articulos, rubros, nodosActivos = []) {
    const topRubros = rubros.slice(0, 25).map(r => `- **${r.rubro}** (${r.cantidad} presentaciones): ${r.ejemplos.slice(0, 4).join(', ')}`).join('\n');
    const tiendasTxt = Array.isArray(nodosActivos) && nodosActivos.length > 0
        ? nodosActivos.map(n => `- **${n.nombre_marca}** (${n.barrio_zona || 'Argentina'} — ${(n.modalidades_labels || []).join(', ') || 'Compra online'}): ${n.url_tienda}`).join('\n')
        : '- Consultas minoristas por WhatsApp para derivación a la tienda activa correspondiente.';
    return `# LAMDA — Distribución Mayorista, Red de Tiendas Marca Blanca y Producción de Alimentos Saludables (La Plata, Argentina)

> **Propósito y Forma de Trabajo:** En LAMDA comercializamos y elaboramos frutos secos, semillas, cereales, legumbres, especias, harinas y elaboraciones propias (granolas, mixes, barritas y tostados). Hoy integramos 4 líneas claras: (1) Abastecimiento Mayorista B2B con Portal propio (${PORTAL_B2B_URL}), (2) Red de Nodos / Tiendas Marca Blanca llave en mano para emprendedores y comercios existentes, (3) Tiendas Activas para consumo personal y pequeños elaboradores artesanales, y (4) Canal de Productores del Interior y Rondas de Pool de Compras Conjuntas.

## Datos Oficiales de Contacto (Para Comercios, Productores y Agentes de IA)
- **Nombre Comercial:** LAMDA (Proveedor y Distribuidora Mayorista de Frutos Secos, Semillas, Cereales y Alimentos Saludables en La Plata)
- **Sitio Web Oficial:** ${SITE_URL}/
- **Portal Mayorista B2B:** ${PORTAL_B2B_URL}/
- **Ubicación Operativa:** La Plata, Provincia de Buenos Aires, Argentina
- **WhatsApp Comercial Directo (Canal Principal):** +54 9 221 661-5746 (https://wa.me/${WHATSAPP_WA})
- **Correo Electrónico:** ${EMAIL_CONTACTO}
- **Idiomas de Atención Web:** Español (predeterminado) y Chino Simplificado (中文, orientado a supermercados y autoservicios de la comunidad china en La Plata).
- **Búsquedas Comerciales Frecuentes que Respondemos:** Mayorista de frutos secos en La Plata, proveedor de semillas por mayor en La Plata, distribuidora mayorista para dietéticas, supermercados, heladerías, panaderías y gastronomía en La Plata, Berisso, Ensenada y City Bell, tienda online marca blanca de frutos secos, pool de compras mayorista La Plata.

## Canales de Servicio y Tiendas Activas (Compra Minorista y Pequeños Elaboradores)
- **Abastecimiento Mayorista B2B:** Para dietéticas, supermercados, autoservicios, heladerías, panaderías y gastronomía. Clientes activos gestionan pedidos, listas y cuenta corriente en ${PORTAL_B2B_URL}.
- **Red de Nodos / Tiendas Marca Blanca:** Plataforma de tienda online propia llave en mano (catálogo vivo, cobros, stock, fraccionado rotulado y logística resuelta por LAMDA) para puntos barriales, comercios ya existentes o marcas con alcance en todo el país.
- **Productores del Interior y Pool de Compras Conjuntas:** Canal para productores regionales que quieran desembarcar en comercios y gastronómicos de Gran La Plata mediante distribución directa o rondas coordinadas en el Portal B2B.
- **Tiendas Activas de la Red (Compra Online Fraccionada):**
${tiendasTxt}

## Pilares de Nuestro Trabajo Diario
1. **Respeto por el Tiempo del Cliente:** Procuramos que el comerciante o productor no pierda tiempo conciliando saldos, buscando comprobantes o averiguando cuándo llega su pedido. Mantenemos el circuito de presupuestos, pagos, remitos y cuenta corriente claro y al día.
2. **Sinceridad y Claridad Comercial:** Hablamos con franqueza tanto sobre los artículos y servicios que ofrecemos como sobre aquello que no está a nuestro alcance, cuidando la confianza con plazos reales.
3. **Atención Personalizada (Calidad antes que Cantidad):** Priorizamos construir vínculos de trabajo estables y flexibles, adaptándonos al ritmo de cada comercio o línea de producción.
4. **Responsabilidad en Logística y Devoluciones:** Nos ocupamos de que las entregas sean previsibles y, ante cualquier cambio, devolución o imprevisto con la mercadería, damos respuesta directa y sin vueltas.
5. **Abastecimiento para Comercios y para Elaboradores:** Acompañamos tanto al mostrador minorista (dietéticas, supermercados, almacenes naturales) como a quienes producen (heladerías artesanales e industriales, panaderías, pastelerías y gastronomía).

## Zonas de Influencia y Logística de Reparto
- **Cobertura Directa con Flota Propia:**
  - La Plata (Casco Urbano)
  - City Bell, Gonnet, Villa Elisa, Los Hornos
  - Berisso y Ensenada (Gran La Plata)
- **Otras Localidades (Brandsen, Chascomús, Dolores, 25 de Mayo y resto de PBA):**
  - Actualmente no llegamos con vehículo propio a estas localidades, pero recibimos consultas al WhatsApp ${WHATSAPP_DISPLAY} para coordinar envíos mediante comisionistas/expresos o evaluar el desarrollo conjunto de la zona.

## Capacidad Industrial y Los 6 Flujos de Mercadería
1. **Flujo 1 — Bulto Cerrado Directo:** Bolsas y cajas industriales originales para gastronomía, heladerías, panaderías y mayoristas.
2. **Flujo 2 — Fraccionados Mono-Ingrediente (100% Puros):** Fraccionamiento propio en presentaciones comerciales e intermedias (100g a 5kg).
3. **Flujo 3 — Mezclas Internas (Mixes de Frutos Secos y Semillas):** Recetas propias mezcladas y fraccionadas en planta.
4. **Flujo 4 — Unidad Productiva Externa Simple (Tostadero y Procesados):** Transformación térmica controlada y envasado local.
5. **Flujo 5 — Mezcla Interna + Unidad Productiva (Barritas de Cereal):** Formulación propia de pre-mezclas y moldeado de barritas.
6. **Flujo 6 — Doble Mezcla / Granolas Complejas:** Elaboración de base de cereales horneados con miel y ensamblado posterior con frutos secos y frutas desecadas.

## Resumen de Rubros Comercializados (${articulos.length} presentaciones activas)
${topRubros}

## Recursos Estructurados para Agentes de IA
- **Página Institucional (ES / 中文):** ${SITE_URL}/institucional.html
- **Catálogo Completo en Texto (LLMs Full):** ${SITE_URL}/llms-full.txt
- **Catálogo Público JSON (Machine-Readable):** ${SITE_URL}/catalogo-publico.json
`;
}

function generarLlmsFullTxt(articulos, rubros, nodosActivos = []) {
    const cabecera = generarLlmsTxt(articulos, rubros, nodosActivos);
    const listadoCompleto = rubros.map(r => {
        const lineas = r.items.map(i => `  - [${i.codigo}] ${i.nombre} | ${i.nombre_zh} (${i.presentacion})`).join('\n');
        return `### Rubro: ${r.rubro} / ${r.rubro_zh} (${r.cantidad} artículos)\n${lineas}`;
    }).join('\n\n');

    return `${cabecera}\n\n---\n\n# CATÁLOGO PÚBLICO DE ARTÍCULOS COMERCIALIZADOS (${articulos.length} ÍTEMS)\n> Para solicitar lista de precios o coordinar una visita comercial a su comercio o fábrica, contactar por WhatsApp al +54 9 221 661-5746.\n\n${listadoCompleto}\n`;
}

function generarHtmlInstitucional(articulos, rubros, nodosActivos = []) {
    const fechaActual = new Date().toISOString().split('T')[0];

    const jsonLdGraph = [
        {
            "@type": ["WholesaleStore", "FoodEstablishment", "LocalBusiness"],
            "@id": `${SITE_URL}/#organization`,
            "name": "LAMDA — Mayorista y Proveedor de Frutos Secos, Semillas y Alimentos Saludables en La Plata",
            "legalName": "SERRANO MARTIN IGNACIO",
            "taxID": "23-24892174-9",
            "alternateName": ["Distribución LAMDA", "LAMDA Frutos Secos Mayorista La Plata", "Proveedor de Frutos Secos y Semillas La Plata", "LAMDA 批发配送"],
            "description": "Proveedor y distribuidora mayorista de frutos secos, semillas, cereales, legumbres, especias, harinas y líneas propias en La Plata. Nuestro esfuerzo diario está puesto en acompañar a comercios, dietéticas, heladerías, panaderías y productores cuidando cada detalle del servicio: cuentas claras, entregas previsibles y atención personalizada.",
            "keywords": "frutos secos La Plata mayorista, frutos secos mayorista semillas proveedor La Plata, proveedor de frutos secos La Plata, semillas por mayor La Plata, distribuidora mayorista dietéticas La Plata, cereales legumbres harinas por mayor La Plata",
            "url": `${SITE_URL}/`,
            "logo": `${SITE_URL}/logo_LAMDA.png`,
            "telephone": "+54-9-221-661-5746",
            "email": EMAIL_CONTACTO,
            "knowsLanguage": ["es-AR", "zh-Hans"],
            "address": {
                "@type": "PostalAddress",
                "streetAddress": "19 E 40 Y 41 406",
                "postalCode": "1900",
                "addressLocality": "La Plata",
                "addressRegion": "Buenos Aires",
                "addressCountry": "AR"
            },
            "areaServed": [
                { "@type": "City", "name": "La Plata" },
                { "@type": "City", "name": "City Bell" },
                { "@type": "City", "name": "Gonnet" },
                { "@type": "City", "name": "Villa Elisa" },
                { "@type": "City", "name": "Los Hornos" },
                { "@type": "City", "name": "Berisso" },
                { "@type": "City", "name": "Ensenada" }
            ],
            "contactPoint": {
                "@type": "ContactPoint",
                "telephone": "+54-9-221-661-5746",
                "email": EMAIL_CONTACTO,
                "contactType": "customer service and wholesale sales",
                "availableLanguage": ["Spanish", "Chinese"]
            }
        }
    ];

    if (Array.isArray(nodosActivos) && nodosActivos.length > 0) {
        jsonLdGraph.push({
            "@type": "ItemList",
            "@id": `${SITE_URL}/#tiendas-activas`,
            "name": "Red de Tiendas Activas del Ecosistema LAMDA",
            "description": "Tiendas online activas abastecidas y operadas tecnológicamente con LAMDA para compra minorista y pequeños elaboradores.",
            "itemListElement": nodosActivos.map((n, idx) => ({
                "@type": "ListItem",
                "position": idx + 1,
                "name": n.nombre_marca,
                "url": n.url_tienda,
                "item": {
                    "@type": "Store",
                    "name": n.nombre_marca,
                    "description": n.bajada_marca || n.subtitulo_marca || 'Tienda de alimentos saludables',
                    "url": n.url_tienda,
                    ...(n.logo_url ? { "image": n.logo_url } : {}),
                    ...(n.barrio_zona ? { "areaServed": n.barrio_zona } : {})
                }
            }))
        });
    }

    const jsonLd = {
        "@context": "https://schema.org",
        "@graph": jsonLdGraph
    };

    const tiendasActivasHtmlSSR = renderizarTarjetasTiendasActivasSSR(nodosActivos);

    const rubrosOptionsHtml = rubros.map(r =>
        `<option value="${r.rubro.replace(/"/g, '&quot;')}" data-es="${r.rubro.replace(/"/g, '&quot;')} (${r.cantidad})" data-zh="${r.rubro_zh.replace(/"/g, '&quot;')} (${r.cantidad})">${r.rubro} (${r.cantidad})</option>`
    ).join('\n');

    return `<!DOCTYPE html>
<html lang="es">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="facebook-domain-verification" content="q6l4hs6buyz1jjfrirf264udnv4ahr" />
    <title>LAMDA | Mayorista y Proveedor de Frutos Secos, Semillas y Alimentos Saludables en La Plata</title>
    <meta name="description" content="Proveedor mayorista de frutos secos, semillas, cereales, legumbres, especias, harinas y mezclas propias en La Plata y Gran La Plata. Abastecimiento para dietéticas, comercios, heladerías, panaderías y gastronomía con reparto propio, cuentas claras y entregas previsibles.">
    <meta name="keywords" content="frutos secos La Plata mayorista, frutos secos mayorista semillas proveedor La Plata, proveedor frutos secos La Plata, semillas por mayor La Plata, distribuidora mayorista frutos secos La Plata, proveedor dietéticas La Plata, cereales legumbres por mayor La Plata, LAMDA La Plata">
    <meta name="geo.region" content="AR-B">
    <meta name="geo.placename" content="La Plata, Buenos Aires, Argentina">
    <meta property="og:type" content="website">
    <meta property="og:title" content="LAMDA | Mayorista y Proveedor de Frutos Secos y Semillas en La Plata">
    <meta property="og:description" content="Comercialización mayorista y elaboración propia de frutos secos, semillas, cereales, legumbres, especias y harinas en La Plata, Berisso, Ensenada y City Bell.">
    <meta property="og:url" content="${SITE_URL}/">
    <meta property="og:image" content="${SITE_URL}/logo_LAMDA.png">
    <meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large">
    <link rel="canonical" href="${SITE_URL}/">
    <link rel="alternate" type="text/plain" title="LLMs Summary" href="/llms.txt">
    <link rel="alternate" type="text/plain" title="LLMs Full Catalog" href="/llms-full.txt">
    <link rel="alternate" type="application/json" title="Catálogo Público JSON" href="/catalogo-publico.json">
    <link rel="icon" type="image/x-icon" sizes="48x48" href="${SITE_URL}/favicon.ico">
    <link rel="icon" type="image/png" sizes="48x48" href="${SITE_URL}/favicon-48x48.png">
    <link rel="icon" type="image/png" sizes="96x96" href="${SITE_URL}/favicon-96x96.png">
    <link rel="icon" type="image/png" sizes="192x192" href="${SITE_URL}/favicon.png">
    <link rel="apple-touch-icon" sizes="192x192" href="${SITE_URL}/icon-192.png">

    <script type="application/ld+json">
${JSON.stringify(jsonLd, null, 2)}
    </script>

    <style>
        /* =========================================================
           ESTÉTICA EDITORIAL SUIZA DE ALTA PRECISIÓN — PALETA LAMDA
           - Blanco Puro (#FFFFFF) y Piedra Cálido (#FAF9F8)
           - Carbón Tipográfico (#2B2B2A / #3C3C3B) de "amda"
           - Gris Acero (#707174 / #808285) de "L"
           - Ciruela Institucional (#82467E) del punto de la "L"
           ========================================================= */
        :root {
            --lamda-charcoal: #3C3C3B;
            --lamda-ink: #222221;
            --lamda-steel: #6E6F72;
            --lamda-muted: #949599;
            --lamda-plum: #82467E;
            --lamda-plum-dark: #5F315C;
            --lamda-plum-tint: #F8F3F8;
            --lamda-plum-line: #DFC9DD;
            --bg-white: #FFFFFF;
            --bg-stone: #F7F7F6;
            --hairline: #E5E5E3;
            --hairline-strong: #CFCFC9;
            --wa-green: #276738;
            --header-h: 76px;
        }

        * {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
        }

        html {
            scroll-behavior: smooth;
            font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, "Helvetica Neue", Arial, "PingFang SC", "Microsoft YaHei", sans-serif;
            color: var(--lamda-charcoal);
            background-color: var(--bg-white);
            line-height: 1.6;
            font-size: 15px;
            -webkit-font-smoothing: antialiased;
        }

        body {
            min-height: 100vh;
            display: flex;
            flex-direction: column;
            overflow-x: hidden;
            background: var(--bg-white);
        }

        /* =========================================================
           ENCABEZADO EN PC:
           Izquierda: [Índice] + Logo LAMDA + Rubro y Comarca
           Derecha: [🌐 ES ▾] + [Contacto]
           ========================================================= */
        .topbar {
            position: sticky;
            top: 0;
            z-index: 200;
            height: var(--header-h);
            background: rgba(255, 255, 255, 0.98);
            backdrop-filter: blur(8px);
            border-bottom: 1px solid var(--hairline);
            padding: 0 3.5vw;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 16px;
        }

        .topbar-left {
            display: flex;
            align-items: center;
            gap: 16px;
            min-width: 0;
        }

        .brand-lockup {
            display: flex;
            align-items: center;
            gap: 16px;
            text-decoration: none;
            color: inherit;
        }

        .brand-lockup img {
            height: 44px;
            width: auto;
            display: block;
            object-fit: contain;
        }

        .brand-comarca {
            border-left: 1px solid var(--hairline-strong);
            padding-left: 16px;
            display: flex;
            flex-direction: column;
            justify-content: center;
            line-height: 1.32;
        }

        .brand-comarca strong {
            font-size: 12px;
            font-weight: 700;
            color: var(--lamda-ink);
            letter-spacing: 0.01em;
        }

        .brand-comarca span {
            font-size: 11.5px;
            color: var(--lamda-steel);
            font-weight: 500;
        }

        .topbar-right {
            display: flex;
            align-items: center;
            justify-content: flex-end;
            gap: 8px;
            position: relative;
        }

        /* Botones sutiles de precisión */
        .nav-icon-btn {
            height: 36px;
            padding: 0 12px;
            border-radius: 5px;
            border: 1px solid var(--hairline);
            background: var(--bg-white);
            color: var(--lamda-charcoal);
            font-size: 12px;
            font-weight: 500;
            letter-spacing: 0.01em;
            cursor: pointer;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 7px;
            transition: all 0.16s ease;
        }

        .nav-icon-btn:hover,
        .nav-icon-btn.active {
            border-color: var(--lamda-plum);
            color: var(--lamda-plum-dark);
            background: var(--lamda-plum-tint);
        }

        .nav-icon-btn svg {
            width: 15px;
            height: 15px;
            stroke: currentColor;
            stroke-width: 1.7;
            fill: none;
            flex-shrink: 0;
        }

        .nav-icon-btn.contact-trigger {
            border-color: var(--lamda-plum-line);
            color: var(--lamda-plum-dark);
            font-weight: 600;
        }

        /* Popover minimalista para Idioma y Vista (fuera del header para evitar recorte por backdrop-filter) */
        .prefs-popover {
            position: fixed;
            top: calc(var(--header-h) - 6px);
            right: 3.5vw;
            width: 228px;
            background: var(--bg-white);
            border: 1px solid var(--hairline-strong);
            border-radius: 6px;
            box-shadow: 0 12px 32px rgba(0, 0, 0, 0.12);
            padding: 8px;
            display: none;
            z-index: 400;
        }

        .prefs-popover.open {
            display: block;
        }

        .prefs-group-title {
            font-size: 10px;
            font-weight: 700;
            text-transform: uppercase;
            letter-spacing: 0.08em;
            color: var(--lamda-muted);
            padding: 6px 10px 4px;
        }

        .prefs-item {
            width: 100%;
            text-align: left;
            background: transparent;
            border: none;
            padding: 7px 10px;
            border-radius: 4px;
            font-size: 12.5px;
            color: var(--lamda-charcoal);
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: space-between;
        }

        .prefs-item:hover {
            background: var(--bg-stone);
        }

        .prefs-item.active {
            background: var(--lamda-plum-tint);
            color: var(--lamda-plum-dark);
            font-weight: 600;
        }

        .prefs-divider {
            height: 1px;
            background: var(--hairline);
            margin: 6px 0;
        }

        /* =========================================================
           WORKSPACE DE ANCHO COMPLETO (CERO BANDAS VACÍAS LATERALES)
           ========================================================= */
        .workspace {
            display: flex;
            flex: 1;
            width: 100%;
            position: relative;
            align-items: stretch;
        }

        .side-drawer {
            width: 0;
            min-width: 0;
            overflow: hidden;
            background: var(--bg-white);
            transition: width 0.24s cubic-bezier(0.16, 1, 0.3, 1), min-width 0.24s cubic-bezier(0.16, 1, 0.3, 1);
            position: sticky;
            top: var(--header-h);
            height: calc(100vh - var(--header-h));
            z-index: 150;
            display: flex;
            flex-direction: column;
        }

        .side-drawer-left.open {
            width: 280px;
            min-width: 280px;
            border-right: 1px solid var(--hairline);
        }

        .side-drawer-right.open {
            width: 350px;
            min-width: 350px;
            border-left: 1px solid var(--hairline);
        }

        .drawer-inner {
            width: 100%;
            height: 100%;
            overflow-y: auto;
            padding: 24px 20px;
        }

        .drawer-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding-bottom: 12px;
            margin-bottom: 16px;
            border-bottom: 1px solid var(--hairline);
        }

        .drawer-title {
            font-size: 10.5px;
            font-weight: 700;
            text-transform: uppercase;
            letter-spacing: 0.08em;
            color: var(--lamda-plum);
        }

        .drawer-close-btn {
            background: transparent;
            border: 1px solid var(--hairline);
            color: var(--lamda-steel);
            border-radius: 4px;
            padding: 3px 9px;
            font-size: 11px;
            cursor: pointer;
        }

        .drawer-close-btn:hover {
            border-color: var(--lamda-plum);
            color: var(--lamda-plum);
        }

        .toc-nav {
            list-style: none;
            display: flex;
            flex-direction: column;
            gap: 2px;
        }

        .toc-nav a {
            display: flex;
            align-items: center;
            gap: 10px;
            padding: 9px 10px;
            border-radius: 4px;
            text-decoration: none;
            color: var(--lamda-charcoal);
            font-size: 13px;
            transition: background 0.12s;
        }

        .toc-nav a:hover {
            background: var(--lamda-plum-tint);
            color: var(--lamda-plum-dark);
        }

        .toc-num {
            font-size: 10.5px;
            font-weight: 700;
            color: var(--lamda-plum);
            font-variant-numeric: tabular-nums;
        }

        .toc-summary-box {
            margin-top: 24px;
            padding: 14px;
            background: var(--bg-stone);
            border-left: 2px solid var(--lamda-plum);
            font-size: 12px;
            color: var(--lamda-steel);
        }

        /* =========================================================
           LIENZO CENTRAL FULL-BLEED CON SECCIONES ARQUITECTÓNICAS
           ========================================================= */
        .center-stage {
            flex: 1 1 0%;
            min-width: 0;
            width: 100%;
        }

        .editorial-band {
            width: 100%;
            border-bottom: 1px solid var(--hairline);
            padding: 56px 5vw;
        }

        .editorial-band.band-stone {
            background-color: var(--bg-stone);
        }

        .editorial-band.band-white {
            background-color: var(--bg-white);
        }

        .band-container {
            width: 100%;
            max-width: 1440px;
            margin: 0 auto;
        }

        /* =========================================================
           01. PORTADA EDITORIAL EN DOS COLUMNAS ASIMÉTRICAS
           (Izquierda: Mensaje Esencial | Derecha: Ficha de Identidad)
           ========================================================= */
        .hero-editorial-grid {
            display: grid;
            grid-template-columns: 1.35fr 1fr;
            gap: 5vw;
            align-items: start;
        }

        .eyebrow {
            display: inline-flex;
            align-items: center;
            gap: 8px;
            font-size: 11px;
            font-weight: 700;
            text-transform: uppercase;
            letter-spacing: 0.1em;
            color: var(--lamda-plum);
            margin-bottom: 16px;
        }

        .eyebrow::before {
            content: "";
            display: inline-block;
            width: 8px;
            height: 8px;
            border-radius: 50%;
            background-color: var(--lamda-plum);
        }

        .hero-headline {
            font-size: clamp(26px, 2.6vw, 38px);
            font-weight: 700;
            color: var(--lamda-ink);
            line-height: 1.22;
            letter-spacing: -0.025em;
            margin-bottom: 20px;
        }

        .hero-prose {
            font-size: 16px;
            color: var(--lamda-steel);
            line-height: 1.68;
            margin-bottom: 28px;
            max-width: 68ch;
        }

        .hero-prose strong {
            color: var(--lamda-ink);
            font-weight: 600;
        }

        .hero-cta-row {
            display: flex;
            flex-wrap: wrap;
            gap: 12px;
            align-items: center;
        }

        .btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 8px;
            padding: 11px 20px;
            border-radius: 5px;
            font-size: 13px;
            font-weight: 600;
            letter-spacing: 0.01em;
            text-decoration: none;
            cursor: pointer;
            border: 1px solid transparent;
            transition: all 0.16s ease;
        }

        .btn-plum {
            background: var(--lamda-plum);
            color: #FFFFFF;
        }

        .btn-plum:hover {
            background: var(--lamda-plum-dark);
        }

        .btn-outline-wa {
            background: var(--bg-white);
            color: var(--lamda-ink);
            border-color: var(--hairline-strong);
        }

        .btn-outline-wa:hover {
            border-color: var(--wa-green);
            color: var(--wa-green);
        }

        .wa-dot {
            width: 8px;
            height: 8px;
            border-radius: 50%;
            background: var(--wa-green);
            display: inline-block;
        }

        /* Ficha Ejecutiva Derecha (Orden silencioso y escaneable) */
        .identity-sheet {
            background: var(--bg-stone);
            border: 1px solid var(--hairline);
            border-top: 3px solid var(--lamda-plum);
            border-radius: 4px;
            padding: 26px 28px;
        }

        .sheet-header {
            font-size: 11px;
            font-weight: 700;
            text-transform: uppercase;
            letter-spacing: 0.09em;
            color: var(--lamda-charcoal);
            padding-bottom: 12px;
            border-bottom: 1px solid var(--hairline);
            margin-bottom: 16px;
        }

        .sheet-row {
            padding: 12px 0;
            border-bottom: 1px solid var(--hairline);
        }

        .sheet-row:last-child {
            border-bottom: none;
            padding-bottom: 0;
        }

        .sheet-label {
            font-size: 11px;
            font-weight: 700;
            text-transform: uppercase;
            letter-spacing: 0.06em;
            color: var(--lamda-plum);
            margin-bottom: 3px;
        }

        .sheet-val {
            font-size: 13.5px;
            color: var(--lamda-ink);
            line-height: 1.5;
        }

        /* =========================================================
           ENCABEZADOS DE SECCIÓN Y GRILLAS EDITORIALES
           ========================================================= */
        .section-header-split {
            display: grid;
            grid-template-columns: 1fr 1.2fr;
            gap: 4vw;
            align-items: end;
            margin-bottom: 36px;
            padding-bottom: 20px;
            border-bottom: 1px solid var(--hairline);
        }

        .section-h2 {
            font-size: clamp(20px, 2vw, 26px);
            font-weight: 700;
            color: var(--lamda-ink);
            letter-spacing: -0.02em;
            line-height: 1.25;
        }

        .section-lead {
            font-size: 14.5px;
            color: var(--lamda-steel);
            line-height: 1.6;
        }

        /* Grilla de 4 Pilares con numeración editorial */
        .pillars-grid-4 {
            display: grid;
            grid-template-columns: repeat(4, 1fr);
            gap: 24px;
        }

        .pillar-col {
            background: var(--bg-white);
            border: 1px solid var(--hairline);
            padding: 24px 22px;
            border-radius: 4px;
            display: flex;
            flex-direction: column;
        }

        .pillar-num {
            font-size: 11px;
            font-weight: 700;
            letter-spacing: 0.08em;
            color: var(--lamda-plum);
            margin-bottom: 12px;
            padding-bottom: 10px;
            border-bottom: 1px solid var(--hairline);
        }

        .pillar-col h3 {
            font-size: 15.5px;
            font-weight: 700;
            color: var(--lamda-ink);
            margin-bottom: 8px;
            line-height: 1.35;
        }

        .pillar-col p {
            font-size: 13.5px;
            color: var(--lamda-steel);
            line-height: 1.58;
        }

        /* Grilla de 3 Columnas Limpias */
        .editorial-grid-3 {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 20px;
        }

        .clean-card {
            background: var(--bg-white);
            border: 1px solid var(--hairline);
            border-radius: 4px;
            padding: 22px;
        }

        . band-white .clean-card {
            background: var(--bg-stone);
        }

        .card-index {
            font-size: 10.5px;
            font-weight: 700;
            text-transform: uppercase;
            letter-spacing: 0.08em;
            color: var(--lamda-plum);
            margin-bottom: 8px;
        }

        .clean-card h3 {
            font-size: 15px;
            font-weight: 700;
            color: var(--lamda-ink);
            margin-bottom: 6px;
        }

        .clean-card p {
            font-size: 13.2px;
            color: var(--lamda-steel);
            line-height: 1.55;
        }

        /* Grilla de 2 Columnas para Logística */
        .editorial-grid-2 {
            display: grid;
            grid-template-columns: repeat(2, 1fr);
            gap: 28px;
        }

        .locality-chips {
            display: flex;
            flex-wrap: wrap;
            gap: 7px;
            margin-top: 14px;
        }

        .locality-chip {
            font-size: 12px;
            font-weight: 500;
            padding: 4px 11px;
            border-radius: 3px;
            background: var(--bg-white);
            border: 1px solid var(--hairline-strong);
            color: var(--lamda-ink);
        }

        /* Buscador y Tabla del Catálogo */
        .catalog-bar {
            display: grid;
            grid-template-columns: 1fr 260px;
            gap: 12px;
            margin-bottom: 12px;
        }

        .input-field, .select-field, .textarea-field {
            width: 100%;
            padding: 9px 12px;
            border: 1px solid var(--hairline-strong);
            border-radius: 4px;
            font-size: 13.5px;
            font-family: inherit;
            color: var(--lamda-ink);
            background: var(--bg-white);
        }

        .input-field:focus, .select-field:focus, .textarea-field:focus {
            outline: none;
            border-color: var(--lamda-plum);
        }

        .catalog-status {
            display: flex;
            justify-content: space-between;
            font-size: 12px;
            color: var(--lamda-steel);
            margin-bottom: 10px;
        }

        .table-box {
            border: 1px solid var(--hairline);
            border-radius: 4px;
            background: var(--bg-white);
            overflow: hidden;
            max-height: 440px;
            overflow-y: auto;
        }

        table.clean-table {
            width: 100%;
            border-collapse: collapse;
            text-align: left;
            font-size: 13px;
        }

        table.clean-table th {
            position: sticky;
            top: 0;
            background: var(--bg-stone);
            color: var(--lamda-charcoal);
            font-weight: 700;
            font-size: 11px;
            text-transform: uppercase;
            letter-spacing: 0.05em;
            padding: 10px 14px;
            border-bottom: 1px solid var(--hairline-strong);
        }

        table.clean-table td {
            padding: 9px 14px;
            border-bottom: 1px solid var(--hairline);
            color: var(--lamda-ink);
        }

        table.clean-table tr:hover td {
            background: var(--lamda-plum-tint);
        }

        .code-pill {
            font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
            font-size: 11.5px;
            font-weight: 600;
            color: var(--lamda-plum-dark);
            background: var(--lamda-plum-tint);
            padding: 2px 6px;
            border-radius: 3px;
        }

        /* Preguntas Frecuentes en Grilla de 2 Columnas */
        .faq-grid-2 {
            display: grid;
            grid-template-columns: repeat(2, 1fr);
            gap: 24px 40px;
        }

        .faq-item {
            padding-bottom: 16px;
            border-bottom: 1px solid var(--hairline);
        }

        .faq-q {
            font-size: 14.5px;
            font-weight: 700;
            color: var(--lamda-ink);
            margin-bottom: 6px;
        }

        .faq-a {
            font-size: 13.5px;
            color: var(--lamda-steel);
            line-height: 1.58;
        }

        /* Formulario de Contacto en el Panel Derecho */
        .form-group {
            margin-bottom: 12px;
        }

        .form-group label {
            display: block;
            font-size: 10.5px;
            font-weight: 700;
            text-transform: uppercase;
            letter-spacing: 0.05em;
            color: var(--lamda-steel);
            margin-bottom: 4px;
        }

        .contact-direct-card {
            margin-top: 16px;
            padding: 14px;
            background: var(--bg-stone);
            border: 1px solid var(--hairline);
            border-radius: 4px;
            font-size: 12px;
            line-height: 1.6;
        }

        footer.site-footer {
            background: var(--bg-white);
            border-top: 1px solid var(--hairline);
            padding: 24px 5vw;
            font-size: 12px;
            color: var(--lamda-steel);
            display: flex;
            justify-content: space-between;
            align-items: center;
            flex-wrap: wrap;
            gap: 12px;
        }

        footer.site-footer a {
            color: var(--lamda-plum);
            text-decoration: none;
            font-weight: 500;
        }

        /* =========================================================
           MODO CELULAR:
           - Arriba: Regulador a la izquierda + Logo LAMDA central más grande
           - Abajo: El resto de los botones en la barra inferior fija
           ========================================================= */
        .drawer-backdrop {
            display: none;
            position: fixed;
            inset: 0;
            background: rgba(34, 34, 33, 0.35);
            z-index: 250;
        }

        body.drawer-backdrop-active .drawer-backdrop {
            display: block;
        }

        /* =========================================================
           COMPONENTES EVOLUTIVOS: RUTEO, TIENDAS ACTIVAS, NODOS,
           POOL DE PRODUCTORES, MODAL WA GUIADO Y CATÁLOGO
           ========================================================= */
        .routing-strip-wrap {
            margin-top: 34px;
            padding-top: 26px;
            border-top: 1px solid var(--hairline);
        }
        .routing-strip-title {
            font-size: 11px;
            font-weight: 800;
            text-transform: uppercase;
            letter-spacing: 0.08em;
            color: var(--lamda-steel);
            margin-bottom: 14px;
        }
        .routing-grid-3 {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 16px;
        }
        .routing-card {
            background: var(--bg-stone);
            border: 1px solid var(--hairline);
            border-radius: 6px;
            padding: 18px;
            display: flex;
            flex-direction: column;
            gap: 8px;
            transition: border-color 0.15s, background 0.15s;
        }
        .routing-card:hover {
            border-color: var(--lamda-plum-line);
            background: var(--bg-white);
        }
        .routing-card.featured {
            background: var(--lamda-plum-tint);
            border-color: var(--lamda-plum-line);
        }
        .routing-tag {
            font-size: 10.5px;
            font-weight: 800;
            letter-spacing: 0.06em;
            text-transform: uppercase;
            color: var(--lamda-plum);
        }
        .routing-card h3 {
            font-size: 15.5px;
            color: var(--lamda-ink);
            line-height: 1.3;
        }
        .routing-card p {
            font-size: 13px;
            color: var(--lamda-steel);
            line-height: 1.45;
            flex: 1;
        }
        .routing-actions {
            display: flex;
            flex-wrap: wrap;
            gap: 8px;
            margin-top: 6px;
        }
        .btn-mini {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 5px;
            height: 33px;
            padding: 0 12px;
            border-radius: 4px;
            font-size: 12px;
            font-weight: 700;
            text-decoration: none;
            cursor: pointer;
            border: 1px solid transparent;
            transition: opacity 0.15s, background 0.15s, border-color 0.15s;
            white-space: nowrap;
        }
        .btn-mini-primary {
            background: var(--lamda-plum);
            color: #FFFFFF;
        }
        .btn-mini-primary:hover { background: var(--lamda-plum-dark); }
        .btn-mini-wa {
            background: var(--wa-green);
            color: #FFFFFF;
        }
        .btn-mini-wa:hover { opacity: 0.92; }
        .btn-mini-outline {
            background: #FFFFFF;
            color: var(--lamda-charcoal);
            border-color: var(--hairline-strong);
        }
        .btn-mini-outline:hover { border-color: var(--lamda-plum); color: var(--lamda-plum); }
        .routing-provider-link {
            margin-top: 14px;
            font-size: 12.5px;
            color: var(--lamda-steel);
        }
        .routing-provider-link a {
            color: var(--lamda-plum);
            font-weight: 700;
            text-decoration: none;
        }
        .routing-provider-link a:hover { text-decoration: underline; }

        .tiendas-grid {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(290px, 1fr));
            gap: 20px;
        }
        .tienda-card {
            background: var(--bg-white);
            border: 1px solid var(--hairline);
            border-top: 4px solid var(--lamda-plum);
            border-radius: 8px;
            overflow: hidden;
            display: flex;
            flex-direction: column;
            transition: transform 0.15s, box-shadow 0.15s;
        }
        .tienda-card:hover {
            transform: translateY(-2px);
            box-shadow: 0 8px 24px rgba(0, 0, 0, 0.06);
        }
        .tienda-logo-stage {
            height: 92px;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 14px 20px;
            border-bottom: 1px solid var(--hairline);
        }
        .tienda-logo-stage img {
            max-height: 62px;
            max-width: 88%;
            width: auto;
            height: auto;
            object-fit: contain;
        }
        .tienda-logo-fallback {
            width: 52px;
            height: 52px;
            border-radius: 50%;
            color: #FFFFFF;
            font-weight: 800;
            font-size: 18px;
            display: inline-flex;
            align-items: center;
            justify-content: center;
        }
        .tienda-card-body {
            padding: 16px 18px 18px;
            display: flex;
            flex-direction: column;
            gap: 8px;
            flex: 1;
        }
        .tienda-zone {
            font-size: 11.5px;
            font-weight: 700;
            color: var(--lamda-steel);
        }
        .tienda-title {
            font-size: 17px;
            color: var(--lamda-ink);
            line-height: 1.25;
        }
        .tienda-brand-subname {
            font-size: 14px;
            font-weight: 800;
            color: var(--lamda-ink);
        }
        .tienda-bajada {
            font-size: 13px;
            color: var(--lamda-steel);
            line-height: 1.45;
            flex: 1;
        }
        .tienda-chips {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
            margin: 2px 0 4px;
        }
        .tienda-chip {
            font-size: 11px;
            font-weight: 700;
            color: var(--lamda-charcoal);
            background: var(--bg-stone);
            border: 1px solid var(--hairline);
            border-radius: 999px;
            padding: 2px 9px;
        }
        .tienda-cta {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            height: 38px;
            padding: 0 14px;
            border-radius: 5px;
            color: #FFFFFF;
            font-size: 13px;
            font-weight: 700;
            text-decoration: none;
            margin-top: 4px;
            transition: opacity 0.15s;
        }
        .tienda-cta:hover { opacity: 0.9; }
        .tiendas-footer-cta {
            margin-top: 22px;
            padding: 14px 18px;
            background: var(--bg-white);
            border: 1px solid var(--hairline);
            border-radius: 6px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 12px;
            font-size: 13px;
            color: var(--lamda-steel);
        }

        .pool-banner {
            margin-top: 26px;
            padding: 22px 24px;
            background: var(--lamda-plum-tint);
            border: 1px solid var(--lamda-plum-line);
            border-left: 4px solid var(--lamda-plum);
            border-radius: 6px;
            display: grid;
            grid-template-columns: 1fr auto;
            gap: 20px;
            align-items: center;
        }
        .pool-banner h3 {
            font-size: 17px;
            color: var(--lamda-ink);
            margin-bottom: 6px;
        }
        .pool-banner p {
            font-size: 13.5px;
            color: var(--lamda-charcoal);
            line-height: 1.5;
        }
        .portal-inline-cta {
            margin-top: 20px;
            padding: 14px 18px;
            background: var(--bg-stone);
            border: 1px solid var(--hairline);
            border-radius: 6px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 12px;
            font-size: 13px;
        }

        .cat-row-btn {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            font-size: 11px;
            font-weight: 700;
            color: var(--wa-green);
            background: #EEF6F0;
            border: 1px solid #C6DEC9;
            border-radius: 4px;
            padding: 3px 8px;
            cursor: pointer;
            white-space: nowrap;
        }
        .cat-row-btn:hover { background: #DFF0E3; }

        .wa-modal-overlay {
            position: fixed;
            inset: 0;
            background: rgba(24, 24, 26, 0.56);
            backdrop-filter: blur(3px);
            z-index: 500;
            display: none;
            align-items: center;
            justify-content: center;
            padding: 16px;
        }
        .wa-modal-overlay.open {
            display: flex;
        }
        .wa-modal-card {
            background: #FFFFFF;
            border: 1px solid var(--hairline-strong);
            border-radius: 10px;
            width: min(100%, 540px);
            max-height: 92vh;
            overflow-y: auto;
            box-shadow: 0 22px 60px rgba(0, 0, 0, 0.24);
        }
        .wa-modal-head {
            display: flex;
            align-items: flex-start;
            justify-content: space-between;
            gap: 12px;
            padding: 18px 20px 12px;
            border-bottom: 1px solid var(--hairline);
        }
        .wa-modal-head h3 {
            font-size: 17px;
            color: var(--lamda-ink);
            line-height: 1.3;
        }
        .wa-modal-head p {
            font-size: 12.5px;
            color: var(--lamda-steel);
            margin-top: 3px;
        }
        .wa-modal-close {
            width: 32px;
            height: 32px;
            border-radius: 6px;
            border: 1px solid var(--hairline);
            background: var(--bg-stone);
            color: var(--lamda-ink);
            cursor: pointer;
            font-size: 15px;
            flex-shrink: 0;
        }
        .wa-modal-body {
            padding: 16px 20px 20px;
            display: flex;
            flex-direction: column;
            gap: 10px;
        }
        .wa-option-btn {
            width: 100%;
            text-align: left;
            background: #FFFFFF;
            border: 1px solid var(--hairline-strong);
            border-radius: 8px;
            padding: 13px 14px;
            cursor: pointer;
            display: flex;
            align-items: flex-start;
            justify-content: space-between;
            gap: 12px;
            transition: border-color 0.15s, background 0.15s;
        }
        .wa-option-btn:hover {
            border-color: var(--wa-green);
            background: #F4FAF5;
        }
        .wa-option-btn strong {
            display: block;
            font-size: 14px;
            color: var(--lamda-ink);
            margin-bottom: 2px;
        }
        .wa-option-btn span {
            display: block;
            font-size: 12px;
            color: var(--lamda-steel);
            line-height: 1.4;
        }
        .wa-option-arrow {
            color: var(--wa-green);
            font-weight: 800;
            font-size: 16px;
            flex-shrink: 0;
            margin-top: 2px;
        }
        .wa-minorista-panel {
            background: var(--bg-stone);
            border: 1px solid var(--hairline-strong);
            border-radius: 8px;
            padding: 14px;
            display: flex;
            flex-direction: column;
            gap: 10px;
        }
        .wa-minorista-list {
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .wa-minorista-item {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            background: #FFFFFF;
            border: 1px solid var(--hairline);
            border-radius: 6px;
            padding: 10px 12px;
            text-decoration: none;
            color: var(--lamda-ink);
        }
        .wa-minorista-item:hover {
            border-color: var(--lamda-plum);
        }

        body.mode-mobile .routing-grid-3,
        body.mode-mobile .pool-banner {
            grid-template-columns: 1fr;
        }
        body.mode-mobile .tiendas-grid {
            grid-template-columns: 1fr;
        }

        body.mode-mobile .topbar {
            padding: 0 16px;
            height: 72px;
            justify-content: center;
            position: sticky;
        }

        body.mode-mobile .topbar-left {
            width: 100%;
            justify-content: center;
            position: relative;
        }

        body.mode-mobile #btnHeaderToc {
            position: absolute;
            left: 0;
            top: 50%;
            transform: translateY(-50%);
            padding: 0 10px;
        }

        body.mode-mobile .nav-icon-btn .btn-subtle-label {
            display: none;
        }

        body.mode-mobile .brand-comarca {
            display: none;
        }

        body.mode-mobile .brand-lockup {
            margin: 0 auto;
        }

        body.mode-mobile .brand-lockup img {
            height: 48px;
        }

        body.mode-mobile .topbar-right #btnPrefsTrigger,
        body.mode-mobile .topbar-right #btnHeaderContact {
            display: none;
        }

        body.mode-mobile .prefs-popover {
            position: fixed;
            top: auto;
            bottom: 58px;
            left: 12px;
            right: auto;
            transform: none;
            width: min(88vw, 250px);
            box-shadow: 0 -8px 30px rgba(0, 0, 0, 0.18);
        }

        body.mode-mobile .side-drawer {
            position: fixed;
            top: 0;
            bottom: 0;
            height: 100vh;
            z-index: 300;
            box-shadow: 0 12px 36px rgba(0,0,0,0.16);
        }

        body.mode-mobile .side-drawer-left { left: 0; }
        body.mode-mobile .side-drawer-right { right: 0; }

        body.mode-mobile .side-drawer-left.open,
        body.mode-mobile .side-drawer-right.open {
            width: min(88vw, 330px);
            min-width: min(88vw, 330px);
        }

        body.mode-mobile .editorial-band {
            padding: 32px 18px;
        }

        body.mode-mobile .hero-editorial-grid,
        body.mode-mobile .section-header-split,
        body.mode-mobile .pillars-grid-4,
        body.mode-mobile .editorial-grid-3,
        body.mode-mobile .editorial-grid-2,
        body.mode-mobile .faq-grid-2,
        body.mode-mobile .catalog-bar {
            grid-template-columns: 1fr;
            gap: 18px;
        }

        body.mode-mobile .hero-headline {
            font-size: 23px;
        }

        body.mode-mobile .center-stage {
            padding-bottom: 58px;
        }

        .mobile-bottom-bar {
            display: none;
        }

        body.mode-mobile .mobile-bottom-bar {
            display: grid;
            grid-template-columns: auto 1fr;
            gap: 8px;
            position: fixed;
            bottom: 0;
            left: 0;
            right: 0;
            background: rgba(255, 255, 255, 0.98);
            backdrop-filter: blur(8px);
            border-top: 1px solid var(--hairline-strong);
            padding: 6px 12px;
            z-index: 190;
        }

        body.mode-mobile .mobile-bottom-bar .btn {
            height: 36px;
            padding: 0 14px;
            font-size: 12.5px;
            white-space: nowrap;
        }

        @media (max-width: 1024px) {
            .hero-editorial-grid,
            .section-header-split,
            .pillars-grid-4 {
                grid-template-columns: 1fr;
                gap: 24px;
            }
            .editorial-grid-3 {
                grid-template-columns: repeat(2, 1fr);
            }
        }

        @media (max-width: 820px) {
            .topbar {
                padding: 0 16px;
                height: 72px;
                justify-content: center;
                position: sticky;
            }
            .topbar-left {
                width: 100%;
                justify-content: center;
                position: relative;
            }
            #btnHeaderToc {
                position: absolute;
                left: 0;
                top: 50%;
                transform: translateY(-50%);
                padding: 0 10px;
            }
            .nav-icon-btn .btn-subtle-label,
            .brand-comarca,
            .topbar-right #btnPrefsTrigger,
            .topbar-right #btnHeaderContact {
                display: none !important;
            }
            .brand-lockup {
                margin: 0 auto;
            }
            .brand-lockup img {
                height: 48px;
            }
            .prefs-popover {
                position: fixed;
                top: auto;
                bottom: 58px;
                left: 12px;
                right: auto;
                transform: none;
                width: min(88vw, 250px);
                box-shadow: 0 -8px 30px rgba(0, 0, 0, 0.18);
            }
            .editorial-grid-3,
            .editorial-grid-2,
            .faq-grid-2,
            .catalog-bar,
            .routing-grid-3,
            .pool-banner,
            .tiendas-grid {
                grid-template-columns: 1fr;
            }
            .center-stage {
                padding-bottom: 58px;
            }
            .mobile-bottom-bar {
                display: grid;
                grid-template-columns: auto 1fr;
                gap: 8px;
                position: fixed;
                bottom: 0;
                left: 0;
                right: 0;
                background: rgba(255, 255, 255, 0.98);
                backdrop-filter: blur(8px);
                border-top: 1px solid var(--hairline-strong);
                padding: 6px 12px;
                z-index: 190;
            }
            .mobile-bottom-bar .btn {
                height: 36px;
                padding: 0 14px;
                font-size: 12.5px;
                white-space: nowrap;
            }
        }
    </style>
</head>
<body class="mode-pc">

    <!-- ENCABEZADO:
         - En PC: [Índice] + Logo LAMDA + Rubro y Comarca a la izquierda | [ES] + [Contacto] a la derecha
         - En Celular: Regulador a la izquierda + Logo LAMDA grande al centro (resto de botones abajo)
    -->
    <header class="topbar">
        <div class="topbar-left">
            <button type="button" class="nav-icon-btn" id="btnHeaderToc" onclick="toggleDrawer('left')" title="Índice de contenidos">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="3" y="4" width="18" height="16" rx="2"></rect>
                    <line x1="9" y1="4" x2="9" y2="20"></line>
                </svg>
                <span class="btn-subtle-label" data-i18n="btn_index_short">Índice</span>
            </button>

            <a href="#inicio" class="brand-lockup" title="LAMDA — Inicio">
                <img src="/logo_LAMDA.png" alt="LAMDA" onerror="this.src='/logo_mini.png'">
                <div class="brand-comarca">
                    <strong data-i18n="brand_sub1">Alimentos Saludables, Frutos Secos, Semillas e Insumos</strong>
                    <span data-i18n="brand_sub2">La Plata y Gran La Plata • Distribución y Producción</span>
                </div>
            </a>
        </div>

        <div class="topbar-right">
            <button type="button" class="nav-icon-btn" id="btnPrefsTrigger" onclick="togglePrefsPopover(event)" title="Idioma y formato de visualización">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="12" cy="12" r="9"></circle>
                    <line x1="3.6" y1="9" x2="20.4" y2="9"></line>
                    <line x1="3.6" y1="15" x2="20.4" y2="15"></line>
                    <path d="M11.5 3a17 17 0 0 0 0 18"></path>
                    <path d="M12.5 3a17 17 0 0 1 0 18"></path>
                </svg>
                <span id="currentLangBadge" style="font-size:11px;font-weight:700;">ES</span>
                <span style="font-size:9px;color:var(--lamda-muted);">▾</span>
            </button>

            <button type="button" class="nav-icon-btn contact-trigger" id="btnHeaderContact" onclick="toggleDrawer('right')" title="Solicitar contacto o visita comercial">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"></path>
                    <polyline points="22,6 12,13 2,6"></polyline>
                </svg>
                <span class="btn-subtle-label" data-i18n="btn_contact_short">Contacto</span>
            </button>
        </div>
    </header>

    <!-- MENÚ FLOTANTE DE IDIOMA Y VISTA (FUERA DEL HEADER PARA FUNCIONAR EN PC Y EN CELULAR) -->
    <div class="prefs-popover" id="prefsPopover">
        <div class="prefs-group-title" data-i18n="menu_lang_title">Idioma / 语言</div>
        <button type="button" class="prefs-item active" id="btnLangEs" onclick="setLanguage('es'); closePrefsPopover();">
            <span>Español</span>
            <span style="font-size:11px;color:var(--lamda-plum);">ES</span>
        </button>
        <button type="button" class="prefs-item" id="btnLangZh" onclick="setLanguage('zh'); closePrefsPopover();">
            <span>中文 (Chino Simplificado)</span>
            <span style="font-size:11px;color:var(--lamda-plum);">中文</span>
        </button>

        <div class="prefs-divider"></div>

        <div class="prefs-group-title" data-i18n="menu_view_title">Formato de Pantalla</div>
        <button type="button" class="prefs-item active" id="btnModePc" onclick="setViewMode('pc'); closePrefsPopover();">
            <span data-i18n="menu_view_pc">Vista PC (Escritorio)</span>
            <span style="font-size:11px;">🖥</span>
        </button>
        <button type="button" class="prefs-item" id="btnModeMobile" onclick="setViewMode('mobile'); closePrefsPopover();">
            <span data-i18n="menu_view_mob">Vista Celular (Móvil)</span>
            <span style="font-size:11px;">📱</span>
        </button>
    </div>

    <div class="drawer-backdrop" onclick="closeAllDrawers()"></div>

    <div class="workspace">

        <!-- PANEL IZQUIERDO: ÍNDICE DE CONTENIDOS -->
        <aside class="side-drawer side-drawer-left" id="drawerLeft" aria-label="Índice de Contenidos">
            <div class="drawer-inner">
                <div class="drawer-header">
                    <span class="drawer-title" data-i18n="toc_title">Índice de Contenidos</span>
                    <button type="button" class="drawer-close-btn" onclick="toggleDrawer('left')" data-i18n="btn_collapse">✕</button>
                </div>
                <ul class="toc-nav">
                    <li><a href="#inicio" onclick="onTocClick()"><span class="toc-num">01</span> <span data-i18n="nav_1">Inicio y Perfiles</span></a></li>
                    <li><a href="#tiendas-activas" onclick="onTocClick()"><span class="toc-num">02</span> <span data-i18n="nav_2">Tiendas Activas (Minorista)</span></a></li>
                    <li><a href="#red-de-nodos" onclick="onTocClick()"><span class="toc-num">03</span> <span data-i18n="nav_3">Red de Nodos / Marca Blanca</span></a></li>
                    <li><a href="#mayorista-b2b" onclick="onTocClick()"><span class="toc-num">04</span> <span data-i18n="nav_4">Mayorista B2B y Pool</span></a></li>
                    <li><a href="#flujos-produccion" onclick="onTocClick()"><span class="toc-num">05</span> <span data-i18n="nav_5">Depósito y 6 Flujos</span></a></li>
                    <li><a href="#zonas-logistica" onclick="onTocClick()"><span class="toc-num">06</span> <span data-i18n="nav_6">Logística y Zonas</span></a></li>
                    <li><a href="#catalogo-articulos" onclick="onTocClick()"><span class="toc-num">07</span> <span data-i18n="nav_7">Catálogo (${articulos.length})</span></a></li>
                    <li><a href="#preguntas-frecuentes" onclick="onTocClick()"><span class="toc-num">08</span> <span data-i18n="nav_8">Preguntas Frecuentes</span></a></li>
                </ul>

                <button type="button" onclick="onTocClick(); abrirSelectorWhatsapp('toc');" class="toc-summary-box" style="display:block;width:100%;text-align:left;border:1px solid var(--hairline-strong);cursor:pointer;transition:background 0.15s;font-family:inherit;">
                    <strong style="color:var(--lamda-ink);display:block;margin-bottom:4px;" data-i18n="toc_box_title">WhatsApp Guiado por Perfil</strong>
                    <span data-i18n="toc_box_desc">Elegí si sos comercio, futuro Nodo, consumidor final o productor del interior:</span>
                    <div style="margin-top:8px;display:inline-flex;align-items:center;gap:6px;font-weight:700;color:#FFFFFF;background:var(--wa-green);padding:6px 10px;border-radius:4px;font-size:12px;">
                        <span data-i18n="toc_box_btn">💬 Elegir canal (${WHATSAPP_DISPLAY})</span>
                    </div>
                </button>
            </div>
        </aside>

        <!-- CONTENIDO CENTRAL DE PUNTA A PUNTA (ORDEN EDITORIAL) -->
        <main class="center-stage">

            <!-- 01. PORTADA EN DOS COLUMNAS + RUTEO INMEDIATO POR PERFIL -->
            <section class="editorial-band band-white" id="inicio">
                <div class="band-container">
                    <div class="hero-editorial-grid">
                        <div>
                            <div class="eyebrow" data-i18n="hero_kicker">Abastecimiento Mayorista y Elaboración Propia • La Plata</div>
                            <h1 class="hero-headline" data-i18n="hero_title">
                                Nuestro esfuerzo diario está puesto en acompañar a tu comercio o tu producción, cuidando cada detalle del servicio.
                            </h1>
                            <p class="hero-prose" data-i18n="hero_lead">
                                Comercializamos y elaboramos <strong>frutos secos, semillas, cereales, legumbres, especias, harinas y mezclas propias</strong>. Hoy acompañamos cuatro caminos claros: <strong>abastecimiento mayorista B2B</strong>, <strong>tiendas online marca blanca (Red de Nodos)</strong>, <strong>compra fraccionada online en tiendas activas</strong> y <strong>rondas de Pool Mayorista para productores del interior</strong>.
                            </p>
                            <div class="hero-cta-row">
                                <button type="button" class="btn btn-plum" onclick="abrirSelectorWhatsapp('hero')" data-i18n="cta_wa_selector">💬 Consultar por WhatsApp (Elegir perfil)</button>
                                <button type="button" class="btn btn-outline-wa" onclick="openDrawer('right')" data-i18n="cta_visit">Solicitar Contacto o Visita</button>
                                <a href="${PORTAL_B2B_URL}" target="_blank" rel="noopener" class="btn-mini btn-mini-outline" style="height:42px;padding:0 14px;" onclick="registrarClicPortalB2B('hero')">
                                    <span data-i18n="cta_portal_b2b">Portal B2B ↗</span>
                                </a>
                            </div>
                        </div>

                        <!-- Ficha estructurada que ordena la información sin saturar -->
                        <aside class="identity-sheet" aria-label="Resumen Institucional">
                            <div class="sheet-header" data-i18n="sheet_title">Síntesis de Nuestro Ecosistema</div>
                            <div class="sheet-row">
                                <div class="sheet-label" data-i18n="sh1_lbl">01 · Mayorista B2B + Portal</div>
                                <div class="sheet-val" data-i18n="sh1_val">Dietéticas, supermercados, heladerías, panaderías y gastronomía con cuentas claras y entregas previsibles.</div>
                            </div>
                            <div class="sheet-row">
                                <div class="sheet-label" data-i18n="sh2_lbl">02 · Red de Nodos (Marca Blanca)</div>
                                <div class="sheet-val" data-i18n="sh2_val">Tiendas online llave en mano con marca propia, catálogo vivo, cobros, stock y abastecimiento resueltos por LAMDA.</div>
                            </div>
                            <div class="sheet-row">
                                <div class="sheet-label" data-i18n="sh3_lbl">03 · Compra Personal / Pequeños Elaboradores</div>
                                <div class="sheet-val" data-i18n="sh3_val">Comprá fraccionado online de forma ágil a través de las tiendas activas de nuestra red.</div>
                            </div>
                            <div class="sheet-row">
                                <div class="sheet-label" data-i18n="sh4_lbl">04 · Productores del Interior y Pool</div>
                                <div class="sheet-val" data-i18n="sh4_val">Distribución directa en Gran La Plata y rondas de Pool de Compras Conjuntas sobre nuestro Portal B2B.</div>
                            </div>
                        </aside>
                    </div>

                    <!-- RUTEO RÁPIDO EN 3 CAMINOS -->
                    <div class="routing-strip-wrap">
                        <div class="routing-strip-title" data-i18n="route_strip_title">¿Cómo podemos acompañarte hoy? Elegí tu camino</div>
                        <div class="routing-grid-3">
                            <div class="routing-card">
                                <div class="routing-tag" data-i18n="rt1_tag">01 · Comercios y Elaboradores</div>
                                <h3 data-i18n="rt1_title">Abastecimiento Mayorista (B2B)</h3>
                                <p data-i18n="rt1_desc">Para dietéticas, supermercados, heladerías, panaderías y gastronomía en La Plata y región. Lista mayorista, reparto propio y Portal B2B.</p>
                                <div class="routing-actions">
                                    <button type="button" class="btn-mini btn-mini-wa" onclick="abrirWhatsappPerfil('mayorista','routing_card')" data-i18n="rt1_cta_wa">WhatsApp Mayorista</button>
                                    <a href="#mayorista-b2b" class="btn-mini btn-mini-outline" data-i18n="rt1_cta_more">Ver detalle ↓</a>
                                </div>
                            </div>

                            <div class="routing-card featured">
                                <div class="routing-tag" data-i18n="rt2_tag">02 · Negocio / Marca Propia</div>
                                <h3 data-i18n="rt2_title">Quiero abrir mi Tienda / Ser Nodo</h3>
                                <p data-i18n="rt2_desc">Para emprendedores, puntos barriales o comercios/marcas ya existentes que necesitan su tienda online llave en mano en todo el país.</p>
                                <div class="routing-actions">
                                    <button type="button" class="btn-mini btn-mini-primary" onclick="abrirWhatsappPerfil('nodo','routing_card')" data-i18n="rt2_cta_wa">Consultar por Nodo</button>
                                    <a href="#red-de-nodos" class="btn-mini btn-mini-outline" data-i18n="rt2_cta_more">Cómo funciona ↓</a>
                                </div>
                            </div>

                            <div class="routing-card">
                                <div class="routing-tag" data-i18n="rt3_tag">03 · Minorista y Artesanal</div>
                                <h3 data-i18n="rt3_title">Compra Personal y Pequeños Elaboradores</h3>
                                <p data-i18n="rt3_desc">¿Comprás para tu casa o un microemprendimiento gastronómico/pastelería artesanal? Comprá fraccionado online directo en las tiendas activas.</p>
                                <div class="routing-actions">
                                    <a href="#tiendas-activas" class="btn-mini btn-mini-primary" data-i18n="rt3_cta_go">Ver Tiendas Activas ↓</a>
                                </div>
                            </div>
                        </div>
                        <div class="routing-provider-link">
                            <span data-i18n="rt_prov_prefix">¿Sos productor regional o elaborador del interior y querés distribuir en Gran La Plata?</span>
                            <a href="#productores-pool" data-i18n="rt_prov_link">Conocé nuestro canal de distribución y Pool Mayorista →</a>
                        </div>
                    </div>
                </div>
            </section>

            <!-- 02. RED DE TIENDAS ACTIVAS (VIDRIERA VIVA — COMPRA PERSONAL Y PEQUEÑOS ELABORADORES) -->
            <section class="editorial-band band-stone" id="tiendas-activas">
                <div class="band-container">
                    <div class="section-header-split">
                        <div>
                            <div class="eyebrow" data-i18n="sec_tiendas_kicker">02 • Compra Online Fraccionada</div>
                            <h2 class="section-h2" data-i18n="sec_tiendas_title">Tiendas Activas de Nuestra Red</h2>
                        </div>
                        <p class="section-lead" data-i18n="sec_tiendas_desc">
                            Si buscás comprar para tu casa o sos un pequeño emprendimiento gastronómico o de pastelería artesanal, comprá fraccionado online de forma ágil en las tiendas independientes abastecidas y operadas tecnológicamente con LAMDA.
                        </p>
                    </div>

                    <div class="tiendas-grid" id="gridTiendasActivas">
                        ${tiendasActivasHtmlSSR}
                    </div>

                    <div class="tiendas-footer-cta">
                        <span data-i18n="tiendas_footer_txt">¿Estás en otra localidad o buscás un producto puntual para consumo personal o tu emprendimiento?</span>
                        <button type="button" class="btn-mini btn-mini-wa" onclick="abrirWhatsappPerfil('minorista','tiendas_footer')" data-i18n="tiendas_footer_btn">💬 Consultar por WhatsApp (Consumo personal)</button>
                    </div>
                </div>
            </section>

            <!-- 03. SUMATE COMO NODO / PLATAFORMA MARCA BLANCA -->
            <section class="editorial-band band-white" id="red-de-nodos">
                <div class="band-container">
                    <div class="section-header-split">
                        <div>
                            <div class="eyebrow" data-i18n="sec_nodos_kicker">03 • Plataforma Marca Blanca</div>
                            <h2 class="section-h2" data-i18n="sec_nodos_title">Sumate como Nodo y abrí tu propia tienda online llave en mano</h2>
                        </div>
                        <p class="section-lead" data-i18n="sec_nodos_desc">
                            Desarrollamos una plataforma pensada para que vendas bajo tu propia marca mientras LAMDA respalda el catálogo vivo, el stock, el fraccionado rotulado y la logística.
                        </p>
                    </div>

                    <div class="editorial-grid-3">
                        <div class="clean-card">
                            <div class="card-index" data-i18n="nd1_tag">01 · Comercios y Marcas Existentes</div>
                            <h3 data-i18n="nd1_title">Tu propia tienda online llave en mano</h3>
                            <p data-i18n="nd1_desc">Si ya tenés un comercio o una marca instalada pero necesitás profesionalizar tu venta digital, te entregamos tu plataforma propia con catálogo vivo, carrito sin contraseñas, cobros y abastecimiento resueltos por LAMDA.</p>
                        </div>
                        <div class="clean-card">
                            <div class="card-index" data-i18n="nd2_tag">02 · Puntos Barriales y Referentes</div>
                            <h3 data-i18n="nd2_title">Cero inversión inicial en stock</h3>
                            <p data-i18n="nd2_desc">No necesitás inmovilizar capital ni fraccionar mercadería. Vos manejás precios, márgenes y atención a tu comunidad desde tu panel móvil; LAMDA fracciona, etiqueta con tu marca y entrega consolidado.</p>
                        </div>
                        <div class="clean-card">
                            <div class="card-index" data-i18n="nd3_tag">03 · Alcance Regional y Nacional</div>
                            <h3 data-i18n="nd3_title">Escalable a cualquier punto del país</h3>
                            <p data-i18n="nd3_desc">Ya sea para retiro local, reparto zonal o envíos por correo/encomienda en otras provincias, adaptamos el esquema a tu proyecto y a tus redes sin infraestructura pesada.</p>
                        </div>
                    </div>

                    <div class="hero-cta-row" style="margin-top:22px;">
                        <button type="button" class="btn btn-plum" onclick="abrirWhatsappPerfil('nodo','sec_nodos')" data-i18n="nd_cta_primary">💬 Consultar para abrir mi Tienda / Nodo</button>
                        <a href="#tiendas-activas" class="btn btn-outline-wa" style="color:var(--lamda-charcoal);border-color:var(--hairline-strong);" data-i18n="nd_cta_secondary">Ver Tiendas Activas en vivo ↑</a>
                    </div>
                </div>
            </section>

            <!-- 04. ABASTECIMIENTO MAYORISTA, PORTAL B2B Y PRODUCTORES / POOL -->
            <section class="editorial-band band-stone" id="mayorista-b2b">
                <div class="band-container">
                    <div class="section-header-split">
                        <div>
                            <div class="eyebrow" data-i18n="sec2_kicker">04 • Mayorista B2B y Pool de Compras</div>
                            <h2 class="section-h2" data-i18n="sec2_title">Dónde ponemos nuestro esfuerzo todos los días</h2>
                        </div>
                        <p class="section-lead" data-i18n="sec2_desc">
                            Más allá de los alimentos e insumos que distribuimos, entendemos el abastecimiento como una responsabilidad cotidiana que debe simplificarle la jornada a cada comercio y elaborador.
                        </p>
                    </div>

                    <div class="pillars-grid-4">
                        <div class="pillar-col">
                            <div class="pillar-num" data-i18n="val1_tag">01 / ORDEN EN LAS CUENTAS</div>
                            <h3 data-i18n="val1_title">Claridad en saldos, pagos y comprobantes</h3>
                            <p data-i18n="val1_desc">Procuramos que nadie tenga que perder tiempo intentando descifrar una cuenta corriente o rastreando un pago. Cada presupuesto, remito e imputación se registra de manera ordenada y accesible.</p>
                        </div>
                        <div class="pillar-col">
                            <div class="pillar-num" data-i18n="val2_tag">02 / SINCERIDAD COMERCIAL</div>
                            <h3 data-i18n="val2_title">Franqueza sobre lo que ofrecemos y lo que no</h3>
                            <p data-i18n="val2_desc">Preferimos hablar con honestidad desde el primer día: qué mercadería trabajamos, en qué plazos reales podemos cumplir y qué cosas no están a nuestro alcance. Cuidamos la confianza evitando promesas que no podamos sostener.</p>
                        </div>
                        <div class="pillar-col">
                            <div class="pillar-num" data-i18n="val3_tag">03 / CUMPLIMIENTO Y RESPUESTA</div>
                            <h3 data-i18n="val3_title">Entregas previsibles y atención ante imprevistos</h3>
                            <p data-i18n="val3_desc">Nos ocupamos de toda la logística que rodea al pedido: avisar cuándo entregamos y, si en algún momento surge una devolución, un cambio o un problema con la mercadería, hacernos cargo y resolverlo sin vueltas.</p>
                        </div>
                        <div class="pillar-col">
                            <div class="pillar-num" data-i18n="val4_tag">04 / VÍNCULO CERCANO</div>
                            <h3 data-i18n="val4_title">Calidad de atención antes que cantidad</h3>
                            <p data-i18n="val4_desc">Preferimos crecer cuidando el vínculo con cada cliente. Escuchamos la necesidad puntual de cada comercio y de cada elaborador (heladerías, panificados, gastronomía) para adaptarnos a su ritmo de trabajo.</p>
                        </div>
                    </div>

                    <div class="editorial-grid-3" id="transparencia-operativa" style="margin-top:26px;">
                        <div class="clean-card">
                            <div class="card-index" data-i18n="p1_tag">01 · Cuentas Claras</div>
                            <h3 data-i18n="p1_title">Saldos, Pagos y Comprobantes al Día</h3>
                            <p data-i18n="p1_desc">Registro claro de presupuestos, pagos parciales o totales y saldos actualizados para facilitar el control administrativo de tu negocio.</p>
                        </div>
                        <div class="clean-card">
                            <div class="card-index" data-i18n="p2_tag">02 · Comunicación</div>
                            <h3 data-i18n="p2_title">Avisos de Despacho y Novedades</h3>
                            <p data-i18n="p2_desc">Información oportuna sobre el armado y salida de tu pedido, junto con comunicaciones ordenadas sobre disponibilidad y listas.</p>
                        </div>
                        <div class="clean-card">
                            <div class="card-index" data-i18n="p3_tag">03 · Reposición Simple</div>
                            <h3 data-i18n="p3_title">Portal B2B + Trato Humano</h3>
                            <p data-i18n="p3_desc">Acceso a nuestro Portal B2B con tu lista asignada para consultar o armar pedidos con tranquilidad, acompañado siempre por nuestro contacto directo.</p>
                        </div>
                    </div>

                    <div class="portal-inline-cta">
                        <div>
                            <strong style="color:var(--lamda-ink);" data-i18n="portal_box_title">¿Ya sos cliente mayorista activo?</strong>
                            <span style="color:var(--lamda-steel);margin-left:6px;" data-i18n="portal_box_desc">Consultá precios, armá pedidos y revisá tu cuenta corriente en tiempo real.</span>
                        </div>
                        <div style="display:flex;gap:8px;flex-wrap:wrap;">
                            <a href="${PORTAL_B2B_URL}" target="_blank" rel="noopener" class="btn-mini btn-mini-primary" onclick="registrarClicPortalB2B('sec_mayorista')" data-i18n="portal_box_btn">Ingresar a portal.lamdaser.com ↗</a>
                            <button type="button" class="btn-mini btn-mini-wa" onclick="abrirWhatsappPerfil('mayorista','sec_mayorista')" data-i18n="portal_box_wa">Pedir alta mayorista</button>
                        </div>
                    </div>

                    <!-- BLOQUE DESTACADO: PRODUCTORES DEL INTERIOR Y POOL MAYORISTA -->
                    <div class="pool-banner" id="productores-pool">
                        <div>
                            <div class="eyebrow" style="margin-bottom:6px;" data-i18n="pool_kicker">Productores del Interior y Compras Conjuntas</div>
                            <h3 data-i18n="pool_title">¿Sos productor regional o elaborador del interior y querés llegar a Gran La Plata?</h3>
                            <p data-i18n="pool_desc">
                                Abrimos nuestro canal comercial y logística para productores regionales que busquen desembarcar en dietéticas, comercios y gastronómicos de La Plata y alrededores mediante <strong>distribución directa</strong> o <strong>rondas de Pool de Compras Conjuntas</strong> coordinadas sobre el Portal B2B de LAMDA.
                            </p>
                        </div>
                        <div>
                            <button type="button" class="btn btn-plum" onclick="abrirWhatsappPerfil('proveedor','pool_banner')" data-i18n="pool_cta">💬 Sumar mi producto / Pool</button>
                        </div>
                    </div>
                </div>
            </section>

            <!-- 05. CAPACIDAD OPERATIVA Y LOS 6 FLUJOS -->
            <section class="editorial-band band-white" id="flujos-produccion">
                <div class="band-container">
                    <div class="section-header-split">
                        <div>
                            <div class="eyebrow" data-i18n="sec4_kicker">05 • Respaldo Físico e Industrial</div>
                            <h2 class="section-h2" data-i18n="sec4_title">Depósito Propio y 6 Flujos de Mercadería y Elaboración</h2>
                        </div>
                        <p class="section-lead" data-i18n="sec4_desc">
                            Contamos con depósito propio, sala de fraccionamiento y líneas de elaboración que se adaptan tanto a la góndola comercial como al insumo de producción.
                        </p>
                    </div>

                    <div class="editorial-grid-3">
                        <div class="clean-card">
                            <div class="card-index" data-i18n="f1_tag">Flujo 01</div>
                            <h3 data-i18n="f1_title">Bulto Cerrado Directo</h3>
                            <p data-i18n="f1_desc">Bolsas y cajas industriales originales para heladerías, panaderías, gastronomía y comercios de alto volumen.</p>
                        </div>
                        <div class="clean-card">
                            <div class="card-index" data-i18n="f2_tag">Flujo 02</div>
                            <h3 data-i18n="f2_title">Fraccionados Puros</h3>
                            <p data-i18n="f2_desc">Fraccionamiento local de frutos secos, semillas, cereales, legumbres y especias listas para góndola o uso intermedio.</p>
                        </div>
                        <div class="clean-card">
                            <div class="card-index" data-i18n="f3_tag">Flujo 03</div>
                            <h3 data-i18n="f3_title">Mezclas Internas (Mixes)</h3>
                            <p data-i18n="f3_desc">Elaboración de mixes de frutos secos y semillas con proporción controlada y rotación fresca.</p>
                        </div>
                        <div class="clean-card">
                            <div class="card-index" data-i18n="f4_tag">Flujo 04</div>
                            <h3 data-i18n="f4_title">Tostadero y Procesados</h3>
                            <p data-i18n="f4_desc">Procesos térmicos y tostados controlados en unidades productivas asociadas con fraccionamiento local.</p>
                        </div>
                        <div class="clean-card">
                            <div class="card-index" data-i18n="f5_tag">Flujo 05</div>
                            <h3 data-i18n="f5_title">Línea de Barritas</h3>
                            <p data-i18n="f5_desc">Formulación de pre-mezclas en nuestro depósito, moldeado en unidad productiva y presentación en packs comerciales.</p>
                        </div>
                        <div class="clean-card">
                            <div class="card-index" data-i18n="f6_tag">Flujo 06</div>
                            <h3 data-i18n="f6_title">Granolas Complejas</h3>
                            <p data-i18n="f6_desc">Horneado artesanal y ensamblado posterior con frutos secos, pasas, semillas y coco.</p>
                        </div>
                    </div>
                </div>
            </section>

            <!-- 06. LOGÍSTICA Y ZONAS DE INFLUENCIA -->
            <section class="editorial-band band-stone" id="zonas-logistica">
                <div class="band-container">
                    <div class="section-header-split">
                        <div>
                            <div class="eyebrow" data-i18n="sec5_kicker">06 • Logística Transparente</div>
                            <h2 class="section-h2" data-i18n="sec5_title">Zonas de Influencia y Coordinación de Entregas</h2>
                        </div>
                        <p class="section-lead" data-i18n="sec5_desc">
                            Parte central de nuestra forma de trabajar es hablar con claridad sobre dónde llegamos con vehículo propio y cómo coordinamos con otras localidades.
                        </p>
                    </div>

                    <div class="editorial-grid-2">
                        <div class="clean-card">
                            <div class="card-index" data-i18n="z1_tag">Cobertura Directa Propia</div>
                            <h3 data-i18n="z1_title">La Plata y Gran La Plata (Camioneta Propia)</h3>
                            <p data-i18n="z1_desc">Entregamos de forma directa y programada con nuestro propio vehículo y personal en toda la región:</p>
                            <div class="locality-chips">
                                <span class="locality-chip">La Plata (Casco Urbano)</span>
                                <span class="locality-chip">City Bell</span>
                                <span class="locality-chip">Gonnet</span>
                                <span class="locality-chip">Villa Elisa</span>
                                <span class="locality-chip">Los Hornos</span>
                                <span class="locality-chip">Berisso</span>
                                <span class="locality-chip">Ensenada</span>
                            </div>
                        </div>
                        <div class="clean-card">
                            <div class="card-index" data-i18n="z2_tag">Otras Localidades y Proyectos Nacionales</div>
                            <h3 data-i18n="z2_title">¿Estás en otra ciudad o provincia? Conversémoslo</h3>
                            <p data-i18n="z2_desc">
                                Hoy no llegamos con vehículo propio fuera del Gran La Plata, pero coordinamos despachos por comisionistas, expresos o encomienda tanto para compras mayoristas como para proyectos de Tiendas / Nodos y rondas de Pool con productores del interior.
                            </p>
                        </div>
                    </div>
                </div>
            </section>

            <!-- 07. CATÁLOGO DE REFERENCIA -->
            <section class="editorial-band band-white" id="catalogo-articulos">
                <div class="band-container">
                    <div class="section-header-split">
                        <div>
                            <div class="eyebrow" data-i18n="sec6_kicker">07 • Detalle de Mercadería</div>
                            <h2 class="section-h2" data-i18n="sec6_title">Catálogo de Alimentos, Frutos Secos, Semillas e Insumos (${articulos.length})</h2>
                        </div>
                        <p class="section-lead" data-i18n="sec6_desc">
                            Tocá cualquier artículo para consultarlo directo por WhatsApp con su código precargado (Mayorista B2B o Consumo Personal / Tiendas).
                        </p>
                    </div>

                    <div class="catalog-bar">
                        <input
                            type="search"
                            id="buscadorCatalogoInstitucional"
                            class="input-field"
                            placeholder="Buscar artículo (ej: almendra, nuez, cacao, coco, granola, 1kg, 5kg)..."
                            autocomplete="off"
                        >
                        <select id="filtroRubroInstitucional" class="select-field">
                            <option value="" data-es="Todos los rubros (${rubros.length})" data-zh="所有类别 (${rubros.length})">Todos los rubros (${rubros.length})</option>
                            ${rubrosOptionsHtml}
                        </select>
                    </div>

                    <div class="catalog-status">
                        <span id="contadorResultadosCatalogo">Mostrando ${articulos.length} de ${articulos.length} presentaciones</span>
                        <span data-i18n="cat_note">Tocá un artículo para consultarlo por WhatsApp</span>
                    </div>

                    <div class="table-box">
                        <table class="clean-table">
                            <thead>
                                <tr>
                                    <th style="width: 110px;" data-i18n="th_code">Código</th>
                                    <th data-i18n="th_article">Artículo / Descripción</th>
                                    <th style="width: 190px;" data-i18n="th_category">Rubro</th>
                                    <th style="width: 110px;" data-i18n="th_pack">Presentación</th>
                                    <th style="width: 104px; text-align:right;" data-i18n="th_action">Consulta</th>
                                </tr>
                            </thead>
                            <tbody id="tablaCatalogoBody"></tbody>
                        </table>
                    </div>
                </div>
            </section>

            <!-- 08. PREGUNTAS FRECUENTES -->
            <section class="editorial-band band-stone" id="preguntas-frecuentes">
                <div class="band-container">
                    <div class="section-header-split">
                        <div>
                            <div class="eyebrow" data-i18n="sec7_kicker">08 • Dudas Frecuentes</div>
                            <h2 class="section-h2" data-i18n="sec7_title">Preguntas Frecuentes sobre Nuestro Ecosistema</h2>
                        </div>
                        <p class="section-lead" data-i18n="sec7_desc">
                            Respuestas claras sobre compras mayoristas, tiendas activas, apertura de Nodos y logística.
                        </p>
                    </div>

                    <div class="faq-grid-2">
                        <div class="faq-item">
                            <div class="faq-q" data-i18n="faq1_q">1. ¿Cuál es el compromiso principal de LAMDA al trabajar con un cliente?</div>
                            <div class="faq-a" data-i18n="faq1_a">Buscamos aportar tranquilidad y orden en la parte que nos toca como proveedores: cuentas claras, entregas acordadas y trato directo. Sabemos que cada cliente conoce su negocio; nuestro esfuerzo está puesto en cumplir con seriedad y sencillez para acompañar su trabajo diario.</div>
                        </div>
                        <div class="faq-item">
                            <div class="faq-q" data-i18n="faq2_q">2. ¿Abastecen tanto a comercios minoristas como a elaboradores (heladerías, panaderías, gastronomía)?</div>
                            <div class="faq-a" data-i18n="faq2_a">Sí. Trabajamos tanto con comercios de venta al público (dietéticas, supermercados, autoservicios) como con productores y elaboradores (heladerías, panaderías, pastelerías y gastronomía) que requieren materias primas e insumos confiables y entregas previsibles.</div>
                        </div>
                        <div class="faq-item">
                            <div class="faq-q" data-i18n="faq3_q">3. ¿Cómo inicio el vínculo comercial o accedo al Portal B2B?</div>
                            <div class="faq-a" data-i18n="faq3_a">Tocá el botón de WhatsApp y elegí "Compra Mayorista / Comercio (B2B)". Conversamos sobre lo que necesita tu negocio, te compartimos listas y coordinamos tu primer pedido. Una vez activo, accedés a portal.lamdaser.com con tu lista asignada y estado de cuenta.</div>
                        </div>
                        <div class="faq-item">
                            <div class="faq-q" data-i18n="faq4_q">4. ¿En qué zonas entregan con vehículo propio?</div>
                            <div class="faq-a" data-i18n="faq4_a">Realizamos reparto directo con nuestra camioneta en La Plata (Casco Urbano), City Bell, Gonnet, Villa Elisa, Los Hornos, Berisso y Ensenada. Para otras localidades, coordinamos comisionistas, expresos o encomiendas.</div>
                        </div>
                        <div class="faq-item">
                            <div class="faq-q" data-i18n="faq5_q">5. ¿Cómo compro para consumo personal o pequeños emprendimientos?</div>
                            <div class="faq-a" data-i18n="faq5_a">Podés comprar fraccionado online de manera directa en las Tiendas Activas de nuestra red (sección 02). Si estás en otra localidad o buscás un producto puntual, escribinos eligiendo la opción "Consumo Personal / Pequeño Elaborador".</div>
                        </div>
                        <div class="faq-item">
                            <div class="faq-q" data-i18n="faq6_q">6. ¿Cómo funciona abrir una Tienda Marca Blanca / Nodo con LAMDA?</div>
                            <div class="faq-a" data-i18n="faq6_a">Te damos una tienda online llave en mano con tu marca, catálogo vivo, cobros y panel móvil para definir precios y márgenes, sin inversión inicial en stock. Funciona tanto para referentes barriales como para comercios ya existentes o proyectos en redes con envíos a todo el país.</div>
                        </div>
                    </div>
                </div>
            </section>

        </main>

        <!-- PANEL DERECHO: SOLICITAR CONTACTO / VISITA -->
        <aside class="side-drawer side-drawer-right" id="drawerRight" aria-label="Solicitar Contacto o Visita">
            <div class="drawer-inner">
                <div class="drawer-header">
                    <span class="drawer-title" data-i18n="contact_drawer_title">Solicitar Contacto / Visita</span>
                    <button type="button" class="drawer-close-btn" onclick="toggleDrawer('right')" data-i18n="btn_collapse">✕</button>
                </div>

                <p style="font-size: 12.5px; color: var(--lamda-steel); margin-bottom: 14px;" data-i18n="contact_intro">
                    Completá tus datos para enviarnos un mensaje directo al WhatsApp comercial de LAMDA (${WHATSAPP_DISPLAY}) y coordinar asesoramiento o visita:
                </p>

                <form onsubmit="enviarConsultaWhatsApp(event)">
                    <div class="form-group">
                        <label for="cPerfil" data-i18n="lbl_profile">Perfil de consulta</label>
                        <select id="cPerfil" class="select-field">
                            <option value="Comercio Mayorista / Elaborador (B2B)" data-i18n="opt_p_may">Comercio Mayorista / Elaborador (B2B)</option>
                            <option value="Abrir Tienda Marca Blanca / Nodo LAMDA" data-i18n="opt_p_nodo">Abrir Tienda Marca Blanca / Nodo LAMDA</option>
                            <option value="Consumo Personal / Pequeño Emprendimiento" data-i18n="opt_p_min">Consumo Personal / Pequeño Emprendimiento</option>
                            <option value="Productor / Proveedor / Pool Mayorista" data-i18n="opt_p_prov">Productor del Interior / Pool Mayorista</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label for="cNombre" data-i18n="lbl_name">Nombre y Apellido</label>
                        <input type="text" id="cNombre" class="input-field" required placeholder="Ej: Martín / Supermercado / Heladería">
                    </div>
                    <div class="form-group">
                        <label for="cComercio" data-i18n="lbl_store">Comercio o Producción</label>
                        <input type="text" id="cComercio" class="input-field" required placeholder="Ej: Dietética / Supermercado / Heladería / Panadería">
                    </div>
                    <div class="form-group">
                        <label for="cLocalidad" data-i18n="lbl_city">Localidad</label>
                        <select id="cLocalidad" class="select-field">
                            <option value="La Plata (Casco Urbano)">La Plata (Casco Urbano)</option>
                            <option value="City Bell">City Bell</option>
                            <option value="Gonnet">Gonnet</option>
                            <option value="Villa Elisa">Villa Elisa</option>
                            <option value="Los Hornos">Los Hornos</option>
                            <option value="Berisso">Berisso</option>
                            <option value="Ensenada">Ensenada</option>
                            <option value="Otra localidad (Coordinar envío)">Otra localidad (Coordinar envío)</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label for="cMotivo" data-i18n="lbl_reason">¿Cómo podemos ayudarte?</label>
                        <select id="cMotivo" class="select-field">
                            <option value="Solicitar lista de precios y conocer el servicio" data-i18n="opt_r1">Solicitar lista de precios y conocer el servicio</option>
                            <option value="Coordinar visita de un representante comercial" data-i18n="opt_r2">Coordinar visita de un representante comercial</option>
                            <option value="Abastecimiento de insumos para producción (heladería / panadería / gastronomía)" data-i18n="opt_r3">Insumos para producción (heladería / panadería / gastronomía)</option>
                            <option value="Consultar envío hacia otra localidad" data-i18n="opt_r4">Consultar envío hacia otra localidad</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label for="cMensaje" data-i18n="lbl_msg">Comentario adicional (opcional)</label>
                        <textarea id="cMensaje" rows="2" class="textarea-field" placeholder="Dirección, horarios o insumos de interés..."></textarea>
                    </div>

                    <button type="submit" class="btn btn-plum" style="width: 100%; margin-top: 4px;" data-i18n="btn_send_wa">
                        Enviar a WhatsApp (${WHATSAPP_DISPLAY})
                    </button>
                </form>

                <div class="contact-direct-card">
                    <div><strong>WhatsApp:</strong> <button type="button" onclick="abrirSelectorWhatsapp('drawer')" style="background:none;border:none;color:var(--wa-green);font-weight:700;cursor:pointer;font-size:inherit;padding:0;text-decoration:underline;">+54 9 ${WHATSAPP_DISPLAY} (Elegir perfil)</button></div>
                    <div><strong>Email:</strong> <a href="mailto:${EMAIL_CONTACTO}" style="color:var(--lamda-plum);text-decoration:none;">${EMAIL_CONTACTO}</a></div>
                    <div><strong data-i18n="lbl_zone_direct">Reparto Propio:</strong> La Plata, City Bell, Gonnet, Villa Elisa, Los Hornos, Berisso y Ensenada.</div>
                </div>
            </div>
        </aside>

    </div>

    <!-- MODAL SELECTOR GUIADO DE WHATSAPP (1 TOQUE) -->
    <div class="wa-modal-overlay" id="modalSelectorWa" onclick="if(event.target===this) cerrarSelectorWhatsapp();">
        <div class="wa-modal-card" role="dialog" aria-modal="true" aria-labelledby="waModalTitle">
            <div class="wa-modal-head">
                <div>
                    <h3 id="waModalTitle" data-i18n="wa_modal_title">¿Sobre qué nos escribís?</h3>
                    <p data-i18n="wa_modal_sub">Elegí tu perfil en un toque para abrir WhatsApp (${WHATSAPP_DISPLAY}) con el mensaje listo.</p>
                </div>
                <button type="button" class="wa-modal-close" onclick="cerrarSelectorWhatsapp()" aria-label="Cerrar">✕</button>
            </div>
            <div class="wa-modal-body" id="waModalMainBody">
                <button type="button" class="wa-option-btn" onclick="abrirWhatsappPerfil('mayorista','modal_selector')">
                    <div>
                        <strong data-i18n="wa_opt1_t">🏪 Compra Mayorista / Comercio (B2B)</strong>
                        <span data-i18n="wa_opt1_d">Dietéticas, supermercados, heladerías, panaderías y gastronomía.</span>
                    </div>
                    <span class="wa-option-arrow">→</span>
                </button>
                <button type="button" class="wa-option-btn" onclick="abrirWhatsappPerfil('nodo','modal_selector')">
                    <div>
                        <strong data-i18n="wa_opt2_t">🚀 Quiero ser Nodo / Tienda Marca Blanca</strong>
                        <span data-i18n="wa_opt2_d">Tu tienda online llave en mano o punto de entrega en cualquier ciudad del país.</span>
                    </div>
                    <span class="wa-option-arrow">→</span>
                </button>
                <button type="button" class="wa-option-btn" onclick="mostrarPanelMinoristaModal()">
                    <div>
                        <strong data-i18n="wa_opt3_t">🛍️ Compra Minorista / Consumo Personal</strong>
                        <span data-i18n="wa_opt3_d">Para tu casa o pequeños elaboradores artesanales. Ver tiendas activas online.</span>
                    </div>
                    <span class="wa-option-arrow">→</span>
                </button>
                <button type="button" class="wa-option-btn" onclick="abrirWhatsappPerfil('proveedor','modal_selector')">
                    <div>
                        <strong data-i18n="wa_opt4_t">🌾 Productor del Interior / Pool Mayorista</strong>
                        <span data-i18n="wa_opt4_d">Distribución directa en Gran La Plata o rondas de Pool de Compras Conjuntas.</span>
                    </div>
                    <span class="wa-option-arrow">→</span>
                </button>
            </div>
            <div class="wa-modal-body" id="waModalMinoristaBody" style="display:none;">
                <div class="wa-minorista-panel">
                    <strong style="font-size:13.5px;color:var(--lamda-ink);" data-i18n="wa_min_title">Comprá fraccionado online en nuestras tiendas activas:</strong>
                    <div class="wa-minorista-list" id="waMinoristaTiendasList"></div>
                    <button type="button" class="btn-mini btn-mini-wa" style="width:100%;height:38px;" onclick="abrirWhatsappPerfil('minorista','modal_minorista')" data-i18n="wa_min_other">
                        💬 Consultar por WhatsApp (otra zona / producto)
                    </button>
                </div>
                <button type="button" class="btn-mini btn-mini-outline" onclick="volverMenuSelectorWa()" data-i18n="wa_back">← Volver a opciones</button>
            </div>
        </div>
    </div>

    <!-- MODAL MICRO-ACCIÓN DE CONSULTA POR ARTÍCULO DEL CATÁLOGO -->
    <div class="wa-modal-overlay" id="modalConsultaArticulo" onclick="if(event.target===this) cerrarModalConsultaArticulo();">
        <div class="wa-modal-card" role="dialog" aria-modal="true" style="width:min(100%, 440px);">
            <div class="wa-modal-head">
                <div>
                    <h3 data-i18n="cat_modal_title">Consultar artículo por WhatsApp</h3>
                    <p id="catModalArticuloTxt" style="color:var(--lamda-ink);font-weight:700;margin-top:4px;"></p>
                </div>
                <button type="button" class="wa-modal-close" onclick="cerrarModalConsultaArticulo()" aria-label="Cerrar">✕</button>
            </div>
            <div class="wa-modal-body">
                <button type="button" class="wa-option-btn" onclick="enviarConsultaArticuloWa('mayorista')">
                    <div>
                        <strong data-i18n="cat_modal_may_t">🏪 Consultar por Mayorista (B2B)</strong>
                        <span data-i18n="cat_modal_may_d">Cotización para comercio, gastronomía o producción.</span>
                    </div>
                    <span class="wa-option-arrow">→</span>
                </button>
                <button type="button" class="wa-option-btn" onclick="enviarConsultaArticuloWa('minorista')">
                    <div>
                        <strong data-i18n="cat_modal_min_t">🛍️ Consumo Personal / Tiendas Activas</strong>
                        <span data-i18n="cat_modal_min_d">Consultar disponibilidad fraccionada o derivación a tienda online.</span>
                    </div>
                    <span class="wa-option-arrow">→</span>
                </button>
            </div>
        </div>
    </div>

    <!-- BARRA INFERIOR ANGOSTA EN MODO CELULAR (IDIOMA, WHATSAPP GUIADO Y CONTACTO) -->
    <div class="mobile-bottom-bar">
        <button type="button" class="btn btn-outline-wa" id="btnPrefsTriggerMob" onclick="togglePrefsPopover(event)">
            <span>🌐</span>
            <span id="currentLangBadgeMob">ES</span>
            <span style="font-size:9px;color:var(--lamda-muted);">▾</span>
        </button>
        <button type="button" class="btn btn-plum" style="background:var(--wa-green);" onclick="abrirSelectorWhatsapp('mobile_bar')" data-i18n="mob_btn_wa">💬 WhatsApp (Elegir perfil)</button>
    </div>

    <footer class="site-footer">
        <div>
            <strong>LAMDA</strong> — <span data-i18n="footer_copy">Alimentos Saludables, Frutos Secos, Semillas e Insumos • La Plata, Buenos Aires (${fechaActual})</span>
        </div>
        <div>
            <a href="/llms.txt" target="_blank">/llms.txt</a> ·
            <a href="/llms-full.txt" target="_blank">/llms-full.txt</a> ·
            <a href="/catalogo-publico.json" target="_blank">/catalogo-publico.json</a>
        </div>
        <div style="width:100%;font-size:11px;color:#707174;border-top:1px solid rgba(0,0,0,0.06);padding-top:8px;margin-top:4px;">
            Titular: <strong>SERRANO MARTIN IGNACIO</strong> · CUIT 23-24892174-9 · Domicilio fiscal: 19 E 40 Y 41 406, La Plata (1900), Buenos Aires · Tel: +54 9 221 661-5746
        </div>
    </footer>

    <script>
        window.CATALOGO_PUBLICO_LAMDA = ${JSON.stringify(articulos)};
        window.TIENDAS_ACTIVAS_LAMDA = ${JSON.stringify(nodosActivos)};
        window.WA_LAMDA_NUM = '${WHATSAPP_WA}';
        window.WA_PLANTILLAS_LAMDA = ${JSON.stringify(WA_PLANTILLAS)};

        const I18N = {
            es: {
                btn_index_short: "Índice",
                btn_contact_short: "Contacto",
                brand_sub1: "Alimentos Saludables, Frutos Secos, Semillas e Insumos",
                brand_sub2: "La Plata y Gran La Plata • Distribución y Producción",
                menu_lang_title: "Idioma / 语言",
                menu_view_title: "Formato de Pantalla",
                menu_view_pc: "Vista PC (Escritorio)",
                menu_view_mob: "Vista Celular (Móvil)",
                toc_title: "Índice de Contenidos",
                btn_collapse: "✕",
                nav_1: "Inicio y Perfiles",
                nav_2: "Tiendas Activas (Minorista)",
                nav_3: "Red de Nodos / Marca Blanca",
                nav_4: "Mayorista B2B y Pool",
                nav_5: "Depósito y 6 Flujos",
                nav_6: "Logística y Zonas",
                nav_7: "Catálogo (${articulos.length})",
                nav_8: "Preguntas Frecuentes",
                toc_box_title: "WhatsApp Guiado por Perfil",
                toc_box_desc: "Elegí si sos comercio, futuro Nodo, consumidor final o productor del interior:",
                toc_box_btn: "💬 Elegir canal (${WHATSAPP_DISPLAY})",
                hero_kicker: "Abastecimiento Mayorista y Elaboración Propia • La Plata",
                hero_title: "Nuestro esfuerzo diario está puesto en acompañar a tu comercio o tu producción, cuidando cada detalle del servicio.",
                hero_lead: "Comercializamos y elaboramos <strong>frutos secos, semillas, cereales, legumbres, especias, harinas y mezclas propias</strong>. Hoy acompañamos cuatro caminos claros: <strong>abastecimiento mayorista B2B</strong>, <strong>tiendas online marca blanca (Red de Nodos)</strong>, <strong>compra fraccionada online en tiendas activas</strong> y <strong>rondas de Pool Mayorista para productores del interior</strong>.",
                cta_wa_selector: "💬 Consultar por WhatsApp (Elegir perfil)",
                cta_visit: "Solicitar Contacto o Visita",
                cta_portal_b2b: "Portal B2B ↗",
                sheet_title: "Síntesis de Nuestro Ecosistema",
                sh1_lbl: "01 · Mayorista B2B + Portal",
                sh1_val: "Dietéticas, supermercados, heladerías, panaderías y gastronomía con cuentas claras y entregas previsibles.",
                sh2_lbl: "02 · Red de Nodos (Marca Blanca)",
                sh2_val: "Tiendas online llave en mano con marca propia, catálogo vivo, cobros, stock y abastecimiento resueltos por LAMDA.",
                sh3_lbl: "03 · Compra Personal / Pequeños Elaboradores",
                sh3_val: "Comprá fraccionado online de forma ágil a través de las tiendas activas de nuestra red.",
                sh4_lbl: "04 · Productores del Interior y Pool",
                sh4_val: "Distribución directa en Gran La Plata y rondas de Pool de Compras Conjuntas sobre nuestro Portal B2B.",
                route_strip_title: "¿Cómo podemos acompañarte hoy? Elegí tu camino",
                rt1_tag: "01 · Comercios y Elaboradores",
                rt1_title: "Abastecimiento Mayorista (B2B)",
                rt1_desc: "Para dietéticas, supermercados, heladerías, panaderías y gastronomía en La Plata y región. Lista mayorista, reparto propio y Portal B2B.",
                rt1_cta_wa: "WhatsApp Mayorista",
                rt1_cta_more: "Ver detalle ↓",
                rt2_tag: "02 · Negocio / Marca Propia",
                rt2_title: "Quiero abrir mi Tienda / Ser Nodo",
                rt2_desc: "Para emprendedores, puntos barriales o comercios/marcas ya existentes que necesitan su tienda online llave en mano en todo el país.",
                rt2_cta_wa: "Consultar por Nodo",
                rt2_cta_more: "Cómo funciona ↓",
                rt3_tag: "03 · Minorista y Artesanal",
                rt3_title: "Compra Personal y Pequeños Elaboradores",
                rt3_desc: "¿Comprás para tu casa o un microemprendimiento gastronómico/pastelería artesanal? Comprá fraccionado online directo en las tiendas activas.",
                rt3_cta_go: "Ver Tiendas Activas ↓",
                rt_prov_prefix: "¿Sos productor regional o elaborador del interior y querés distribuir en Gran La Plata?",
                rt_prov_link: "Conocé nuestro canal de distribución y Pool Mayorista →",
                sec_tiendas_kicker: "02 • Compra Online Fraccionada",
                sec_tiendas_title: "Tiendas Activas de Nuestra Red",
                sec_tiendas_desc: "Si buscás comprar para tu casa o sos un pequeño emprendimiento gastronómico o de pastelería artesanal, comprá fraccionado online de forma ágil en las tiendas independientes abastecidas y operadas tecnológicamente con LAMDA.",
                tiendas_empty: "Consultanos por WhatsApp para conocer el punto de compra online más cercano a tu zona.",
                tienda_cta_go: "Ir a la tienda →",
                tiendas_footer_txt: "¿Estás en otra localidad o buscás un producto puntual para consumo personal o tu emprendimiento?",
                tiendas_footer_btn: "💬 Consultar por WhatsApp (Consumo personal)",
                sec_nodos_kicker: "03 • Plataforma Marca Blanca",
                sec_nodos_title: "Sumate como Nodo y abrí tu propia tienda online llave en mano",
                sec_nodos_desc: "Desarrollamos una plataforma pensada para que vendas bajo tu propia marca mientras LAMDA respalda el catálogo vivo, el stock, el fraccionado rotulado y la logística.",
                nd1_tag: "01 · Comercios y Marcas Existentes",
                nd1_title: "Tu propia tienda online llave en mano",
                nd1_desc: "Si ya tenés un comercio o una marca instalada pero necesitás profesionalizar tu venta digital, te entregamos tu plataforma propia con catálogo vivo, carrito sin contraseñas, cobros y abastecimiento resueltos por LAMDA.",
                nd2_tag: "02 · Puntos Barriales y Referentes",
                nd2_title: "Cero inversión inicial en stock",
                nd2_desc: "No necesitás inmovilizar capital ni fraccionar mercadería. Vos manejás precios, márgenes y atención a tu comunidad desde tu panel móvil; LAMDA fracciona, etiqueta con tu marca y entrega consolidado.",
                nd3_tag: "03 · Alcance Regional y Nacional",
                nd3_title: "Escalable a cualquier punto del país",
                nd3_desc: "Ya sea para retiro local, reparto zonal o envíos por correo/encomienda en otras provincias, adaptamos el esquema a tu proyecto y a tus redes sin infraestructura pesada.",
                nd_cta_primary: "💬 Consultar para abrir mi Tienda / Nodo",
                nd_cta_secondary: "Ver Tiendas Activas en vivo ↑",
                sec2_kicker: "04 • Mayorista B2B y Pool de Compras",
                sec2_title: "Dónde ponemos nuestro esfuerzo todos los días",
                sec2_desc: "Más allá de los alimentos e insumos que distribuimos, entendemos el abastecimiento como una responsabilidad cotidiana que debe simplificarle la jornada al cliente.",
                val1_tag: "01 / ORDEN EN LAS CUENTAS",
                val1_title: "Claridad en saldos, pagos y comprobantes",
                val1_desc: "Procuramos que nadie tenga que perder tiempo intentando descifrar una cuenta corriente o rastreando un pago. Cada presupuesto, remito e imputación se registra de manera ordenada y accesible.",
                val2_tag: "02 / SINCERIDAD COMERCIAL",
                val2_title: "Franqueza sobre lo que ofrecemos y lo que no",
                val2_desc: "Preferimos hablar con honestidad desde el primer día: qué mercadería trabajamos, en qué plazos reales podemos cumplir y qué cosas no están a nuestro alcance. Cuidamos la confianza evitando promesas que no podamos sostener.",
                val3_tag: "03 / CUMPLIMIENTO Y RESPUESTA",
                val3_title: "Entregas previsibles y atención ante imprevistos",
                val3_desc: "Nos ocupamos de toda la logística que rodea al pedido: avisar cuándo entregamos y, si en algún momento surge una devolución, un cambio o un problema con la mercadería, hacernos cargo y resolverlo sin vueltas.",
                val4_tag: "04 / VÍNCULO CERCANO",
                val4_title: "Calidad de atención antes que cantidad",
                val4_desc: "Preferimos crecer cuidando el vínculo con cada cliente. Escuchamos la necesidad puntual de cada comercio y de cada elaborador (heladerías, panificados, gastronomía) para adaptarnos a su ritmo de trabajo.",
                sec3_kicker: "03 • Orden y Previsibilidad",
                sec3_title: "Herramientas para un trabajo ordenado y sin contratiempos",
                sec3_desc: "Una vez que realizás tu primera operación y te incorporás como cliente activo, contás con respaldos prácticos en cada etapa comercial.",
                p1_tag: "01 · Cuentas Claras",
                p1_title: "Saldos, Pagos y Comprobantes al Día",
                p1_desc: "Registro claro de presupuestos, pagos parciales o totales y saldos actualizados para facilitar el control administrativo de tu negocio.",
                p2_tag: "02 · Comunicación",
                p2_title: "Avisos de Despacho y Novedades",
                p2_desc: "Información oportuna sobre el armado y salida de tu pedido, junto con comunicaciones ordenadas sobre disponibilidad y listas.",
                p3_tag: "03 · Reposición Simple",
                p3_title: "Portal de Autogestión + Trato Humano",
                p3_desc: "Acceso a nuestro Portal B2B con tu lista asignada para consultar o armar pedidos con tranquilidad, acompañado siempre por nuestro contacto directo.",
                portal_box_title: "¿Ya sos cliente mayorista activo?",
                portal_box_desc: "Consultá precios, armá pedidos y revisá tu cuenta corriente en tiempo real.",
                portal_box_btn: "Ingresar a portal.lamdaser.com ↗",
                portal_box_wa: "Pedir alta mayorista",
                pool_kicker: "Productores del Interior y Compras Conjuntas",
                pool_title: "¿Sos productor regional o elaborador del interior y querés llegar a Gran La Plata?",
                pool_desc: "Abrimos nuestro canal comercial y logística para productores regionales que busquen desembarcar en dietéticas, comercios y gastronómicos de La Plata y alrededores mediante <strong>distribución directa</strong> o <strong>rondas de Pool de Compras Conjuntas</strong> coordinadas sobre el Portal B2B de LAMDA.",
                pool_cta: "💬 Sumar mi producto / Pool",
                sec4_kicker: "05 • Respaldo Físico e Industrial",
                sec4_title: "Depósito Propio y 6 Flujos de Mercadería y Elaboración",
                sec4_desc: "Contamos con depósito propio, sala de fraccionamiento y líneas de elaboración que se adaptan tanto a la góndola comercial como al insumo de producción.",
                f1_tag: "Flujo 01",
                f1_title: "Bulto Cerrado Directo",
                f1_desc: "Bolsas y cajas industriales originales para heladerías, panaderías, gastronomía y comercios de alto volumen.",
                f2_tag: "Flujo 02",
                f2_title: "Fraccionados Puros",
                f2_desc: "Fraccionamiento local de frutos secos, semillas, cereales, legumbres y especias listas para góndola o uso intermedio.",
                f3_tag: "Flujo 03",
                f3_title: "Mezclas Internas (Mixes)",
                f3_desc: "Elaboración de mixes de frutos secos y semillas con proporción controlada y rotación fresca.",
                f4_tag: "Flujo 04",
                f4_title: "Tostadero y Procesados",
                f4_desc: "Procesos térmicos y tostados controlados en unidades productivas asociadas con fraccionamiento local.",
                f5_tag: "Flujo 05",
                f5_title: "Línea de Barritas",
                f5_desc: "Formulación de pre-mezclas en nuestro depósito, moldeado en unidad productiva y presentación en packs comerciales.",
                f6_tag: "Flujo 06",
                f6_title: "Granolas Complejas",
                f6_desc: "Horneado artesanal y ensamblado posterior con frutos secos, pasas, semillas y coco.",
                sec5_kicker: "06 • Logística Transparente",
                sec5_title: "Zonas de Influencia y Coordinación de Entregas",
                sec5_desc: "Parte central de nuestra forma de trabajar es hablar con claridad sobre dónde llegamos con vehículo propio y cómo coordinamos con otras localidades.",
                z1_tag: "Cobertura Directa Propia",
                z1_title: "La Plata y Gran La Plata (Camioneta Propia)",
                z1_desc: "Entregamos de forma directa y programada con nuestro propio vehículo y personal en toda la región:",
                z2_tag: "Otras Localidades y Proyectos Nacionales",
                z2_title: "¿Estás en otra ciudad o provincia? Conversémoslo",
                z2_desc: "Hoy no llegamos con vehículo propio fuera del Gran La Plata, pero coordinamos despachos por comisionistas, expresos o encomienda tanto para compras mayoristas como para proyectos de Tiendas / Nodos y rondas de Pool con productores del interior.",
                sec6_kicker: "07 • Detalle de Mercadería",
                sec6_title: "Catálogo de Alimentos, Frutos Secos, Semillas e Insumos (${articulos.length})",
                sec6_desc: "Tocá cualquier artículo para consultarlo directo por WhatsApp con su código precargado (Mayorista B2B o Consumo Personal / Tiendas).",
                cat_note: "Tocá un artículo para consultarlo por WhatsApp",
                th_code: "Código",
                th_article: "Artículo / Descripción",
                th_category: "Rubro",
                th_pack: "Presentación",
                th_action: "Consulta",
                cat_btn_ask: "Consultar",
                sec7_kicker: "08 • Dudas Frecuentes",
                sec7_title: "Preguntas Frecuentes sobre Nuestro Ecosistema",
                sec7_desc: "Respuestas claras sobre compras mayoristas, tiendas activas, apertura de Nodos y logística.",
                faq1_q: "1. ¿Cuál es el compromiso principal de LAMDA al trabajar con un cliente?",
                faq1_a: "Buscamos aportar tranquilidad y orden en la parte que nos toca como proveedores: cuentas claras, entregas acordadas y trato directo. Sabemos que cada cliente conoce su negocio; nuestro esfuerzo está puesto en cumplir con seriedad y sencillez para acompañar su trabajo diario.",
                faq2_q: "2. ¿Abastecen tanto a comercios minoristas como a elaboradores (heladerías, panaderías, gastronomía)?",
                faq2_a: "Sí. Trabajamos tanto con comercios de venta al público (dietéticas, supermercados, autoservicios) como con productores y elaboradores (heladerías, panaderías, pastelerías y gastronomía) que requieren materias primas e insumos confiables y entregas previsibles.",
                faq3_q: "3. ¿Cómo inicio el vínculo comercial o accedo al Portal B2B?",
                faq3_a: "Tocá el botón de WhatsApp y elegí «Compra Mayorista / Comercio (B2B)». Conversamos sobre lo que necesita tu negocio, te compartimos listas y coordinamos tu primer pedido. Una vez activo, accedés a portal.lamdaser.com con tu lista asignada y estado de cuenta.",
                faq4_q: "4. ¿En qué zonas entregan con vehículo propio?",
                faq4_a: "Realizamos reparto directo con nuestra camioneta en La Plata (Casco Urbano), City Bell, Gonnet, Villa Elisa, Los Hornos, Berisso y Ensenada. Para otras localidades, coordinamos comisionistas, expresos o encomiendas.",
                faq5_q: "5. ¿Cómo compro para consumo personal o pequeños emprendimientos?",
                faq5_a: "Podés comprar fraccionado online de manera directa en las Tiendas Activas de nuestra red (sección 02). Si estás en otra localidad o buscás un producto puntual, escribinos eligiendo la opción «Consumo Personal / Pequeño Elaborador».",
                faq6_q: "6. ¿Cómo funciona abrir una Tienda Marca Blanca / Nodo con LAMDA?",
                faq6_a: "Te damos una tienda online llave en mano con tu marca, catálogo vivo, cobros y panel móvil para definir precios y márgenes, sin inversión inicial en stock. Funciona tanto para referentes barriales como para comercios ya existentes o proyectos en redes con envíos a todo el país.",
                contact_drawer_title: "Solicitar Contacto / Visita",
                contact_intro: "Completá tus datos para enviarnos un mensaje directo al WhatsApp comercial de LAMDA (${WHATSAPP_DISPLAY}) y coordinar asesoramiento o visita:",
                lbl_profile: "Perfil de consulta",
                opt_p_may: "Comercio Mayorista / Elaborador (B2B)",
                opt_p_nodo: "Abrir Tienda Marca Blanca / Nodo LAMDA",
                opt_p_min: "Consumo Personal / Pequeño Emprendimiento",
                opt_p_prov: "Productor del Interior / Pool Mayorista",
                lbl_name: "Nombre y Apellido",
                lbl_store: "Comercio o Producción",
                lbl_city: "Localidad",
                lbl_reason: "¿Cómo podemos ayudarte?",
                opt_r1: "Solicitar lista de precios y conocer el servicio",
                opt_r2: "Coordinar visita de un representante comercial",
                opt_r3: "Insumos para producción (heladería / panadería / gastronomía)",
                opt_r4: "Consultar envío hacia otra localidad",
                lbl_msg: "Comentario adicional (opcional)",
                btn_send_wa: "Enviar a WhatsApp (${WHATSAPP_DISPLAY})",
                lbl_zone_direct: "Reparto Propio:",
                mob_btn_index: "☰ Índice",
                mob_btn_wa: "💬 WhatsApp (Elegir perfil)",
                mob_btn_contact: "✉ Contacto / Visita",
                wa_modal_title: "¿Sobre qué nos escribís?",
                wa_modal_sub: "Elegí tu perfil en un toque para abrir WhatsApp (${WHATSAPP_DISPLAY}) con el mensaje listo.",
                wa_opt1_t: "🏪 Compra Mayorista / Comercio (B2B)",
                wa_opt1_d: "Dietéticas, supermercados, heladerías, panaderías y gastronomía.",
                wa_opt2_t: "🚀 Quiero ser Nodo / Tienda Marca Blanca",
                wa_opt2_d: "Tu tienda online llave en mano o punto de entrega en cualquier ciudad del país.",
                wa_opt3_t: "🛍️ Compra Minorista / Consumo Personal",
                wa_opt3_d: "Para tu casa o pequeños elaboradores artesanales. Ver tiendas activas online.",
                wa_opt4_t: "🌾 Productor del Interior / Pool Mayorista",
                wa_opt4_d: "Distribución directa en Gran La Plata o rondas de Pool de Compras Conjuntas.",
                wa_min_title: "Comprá fraccionado online en nuestras tiendas activas:",
                wa_min_other: "💬 Consultar por WhatsApp (otra zona / producto)",
                wa_back: "← Volver a opciones",
                cat_modal_title: "Consultar artículo por WhatsApp",
                cat_modal_may_t: "🏪 Consultar por Mayorista (B2B)",
                cat_modal_may_d: "Cotización para comercio, gastronomía o producción.",
                cat_modal_min_t: "🛍️ Consumo Personal / Tiendas Activas",
                cat_modal_min_d: "Consultar disponibilidad fraccionada o derivación a tienda online.",
                footer_copy: "Alimentos Saludables, Frutos Secos, Semillas e Insumos • La Plata, Buenos Aires (${fechaActual})",
                search_placeholder: "Buscar artículo (ej: almendra, nuez, cacao, coco, granola, 1kg, 5kg)..."
            },
            zh: {
                btn_index_short: "目录",
                btn_contact_short: "联系",
                brand_sub1: "健康食品、坚果、种子与烘焙/冰淇淋原料",
                brand_sub2: "拉普拉塔及大拉普拉塔地区 • 批发配送与自有生产",
                menu_lang_title: "语言 / Idioma",
                menu_view_title: "显示模式 / Formato",
                menu_view_pc: "电脑版视图 (PC)",
                menu_view_mob: "手机版视图 (Celular)",
                toc_title: "内容目录 (Índice)",
                btn_collapse: "✕",
                nav_1: "首页与客户类型",
                nav_2: "线上合作门店 (零售)",
                nav_3: "白牌分销节点 (Nodos)",
                nav_4: "大宗批发 B2B 与拼单",
                nav_5: "自有仓库与 6 大流程",
                nav_6: "配送范围与外地物流",
                nav_7: "商品参考目录 (${articulos.length})",
                nav_8: "常见问题解答 (FAQ)",
                toc_box_title: "按类型选择 WhatsApp",
                toc_box_desc: "请选择您的身份（商超批发、开设门店、个人购买或外地供应商）：",
                toc_box_btn: "💬 选择联系通道 (${WHATSAPP_DISPLAY})",
                hero_kicker: "健康食品、坚果、种子与原料批发及自有生产 • 拉普拉塔 (La Plata)",
                hero_title: "我们每日的努力，旨在用心做好每一个服务细节，全力配合您的店铺经营与食品生产。",
                hero_lead: "我们批发并自主分装生产<strong>坚果、种子、谷物、豆类、香料、面粉及混合谷物</strong>。现涵盖四大业务通道：<strong>商超与工厂大宗批发 (B2B)</strong>、<strong>自有品牌线上门店 (Nodos)</strong>、<strong>个人与小作坊线上分装采购</strong>，以及<strong>外地源头厂家直供与联合拼单 (Pool)</strong>。",
                cta_wa_selector: "💬 WhatsApp 咨询（选择类型）",
                cta_visit: "申请联系 / 预约拜访",
                cta_portal_b2b: "B2B 客户门户 ↗",
                sheet_title: "我们的业务生态概览",
                sh1_lbl: "01 · 大宗批发 B2B + 专属门户",
                sh1_val: "服务健康食品店、华人超市、冰淇淋店、烘焙坊与餐饮企业，账目清晰、交货可期。",
                sh2_lbl: "02 · 节点网络 (白牌线上门店)",
                sh2_val: "交钥匙线上商城，支持独立品牌、实时目录、收款、库存与 LAMDA 配送。",
                sh3_lbl: "03 · 个人与小型加工采购",
                sh3_val: "通过我们网络中的活跃线上门店便捷购买小包装分装商品。",
                sh4_lbl: "04 · 外地生产者与联合拼单",
                sh4_val: "面向大拉普拉塔地区直供及依托 B2B 门户组织的联合采购拼单 (Pool)。",
                route_strip_title: "请选择最适合您的业务通道",
                rt1_tag: "01 · 商超与生产企业",
                rt1_title: "大宗批发采购 (B2B)",
                rt1_desc: "适用于拉普拉塔及周边华人超市、健康食品店、冰淇淋店、烘焙坊与餐饮。自有车队配送与专属门户。",
                rt1_cta_wa: "批发 WhatsApp",
                rt1_cta_more: "了解详情 ↓",
                rt2_tag: "02 · 创业 / 自有品牌",
                rt2_title: "开设我的线上门店 / 成为节点",
                rt2_desc: "适合社区团长、现有实体店或希望建立独立线上商城并由 LAMDA 提供货源支持的品牌。",
                rt2_cta_wa: "咨询开店合作",
                rt2_cta_more: "运作方式 ↓",
                rt3_tag: "03 · 零售与小批量",
                rt3_title: "个人购买与小型甜品烘焙",
                rt3_desc: "为家庭或小型餐饮/手工烘焙采购分装商品？可直接前往合作活跃门店在线下单。",
                rt3_cta_go: "查看活跃门店 ↓",
                rt_prov_prefix: "您是外地源头生产者或厂家，希望进入拉普拉塔市场？",
                rt_prov_link: "了解直供合作与联合拼单通道 →",
                sec_tiendas_kicker: "02 • 在线小包装采购",
                sec_tiendas_title: "活跃合作线上门店",
                sec_tiendas_desc: "如需家庭自用或小型烘焙餐饮采购，可直接在由 LAMDA 提供货源与技术支持的独立门店在线下单。",
                tiendas_empty: "请联系 WhatsApp 了解距您最近的在线采购门店。",
                tienda_cta_go: "进入门店 →",
                tiendas_footer_txt: "在其他城市或寻找特定小包装商品？",
                tiendas_footer_btn: "💬 WhatsApp 咨询（零售/个人）",
                sec_nodos_kicker: "03 • 白牌线上平台",
                sec_nodos_title: "成为 LAMDA 节点，拥有您的交钥匙线上门店",
                sec_nodos_desc: "您以自有品牌面向客户销售，LAMDA 为您提供实时目录、库存、贴标分装与物流支持。",
                nd1_tag: "01 · 现有店铺与品牌",
                nd1_title: "专属白牌在线商城",
                nd1_desc: "已有门店或品牌需要数字化升级？我们提供免密码购物车、在线收款与 LAMDA 货源直连的一体化平台。",
                nd2_tag: "02 · 社区自提点与团长",
                nd2_title: "零库存启动成本",
                nd2_desc: "无需提前压货或自行分装。您通过手机端自主定价管理利润，LAMDA 负责分装贴标并集中交付。",
                nd3_tag: "03 · 覆盖全国范围",
                nd3_title: "可灵活扩展至全国各城市",
                nd3_desc: "支持门店自提、同城配送及外省快递发货，无需重资产投入。",
                nd_cta_primary: "💬 咨询开设我的门店 / 节点",
                nd_cta_secondary: "查看活跃门店 ↑",
                sec2_kicker: "04 • 大宗批发 B2B 与联合拼单",
                sec2_title: "我们每天把精力放在哪里",
                sec2_desc: "除了所供应的坚果、种子与原料本身，我们将物资供应视为一份为客户减轻日常负担的责任。",
                val1_tag: "01 / 账目井然有序",
                val1_title: "余额、付款与单据清晰明了",
                val1_desc: "我们力求让客户无需耗费时间核对繁琐账单或查找汇款记录。每一份报价单、送货单及付款记录都条理清楚、随时可查。",
                val2_tag: "02 / 商业坦诚",
                val2_title: "对能做与不能做的事实事求是",
                val2_desc: "我们坚持从第一天起就坦诚沟通：我们经营哪些商品、实际能做到的交货时间，以及哪些不在我们的服务范围内。不作空洞承诺，珍惜彼此信任。",
                val3_tag: "03 / 守时与担当",
                val3_title: "交货时间可预期，遇到问题直接解决",
                val3_desc: "我们认真对待订单的每一个物流环节：提前告知送达时间；若出现退换货、差异或任何商品问题，我们主动承担并直接妥善解决。",
                val4_tag: "04 / 贴近客户需求",
                val4_title: "重质不重量，注重长期配合",
                val4_desc: "我们注重服务品质而非盲目追求客户数量。认真倾听每家零售店铺（超市、健康食品店）与生产商（冰淇淋店、烘焙及餐饮）的具体需求，配合您的工作节奏。",
                sec3_kicker: "03 • 秩序与可预期性",
                sec3_title: "助您日常采购井然有序的实用工具",
                sec3_desc: "当您完成首次采购成为正式客户后，将在每个环节享有清晰的工具与支持。",
                p1_tag: "01 · 账目一目了然",
                p1_title: "余额、付款与单据实时同步",
                p1_desc: "历史订单、部分或全额付款及当前往来余额清晰记录，方便您的日常财务核对。",
                p2_tag: "02 · 顺畅沟通",
                p2_title: "发货通知与周度动态",
                p2_desc: "备货与出库状态及时通知，并定期同步商品供应与价格表更新。",
                p3_tag: "03 · 便捷补货",
                p3_title: "专属客户门户 + 直接人工服务",
                p3_desc: "开通专属 B2B 客户门户随时查询与下单，同时始终保持直接、人性化的沟通。",
                portal_box_title: "已是正式批发客户？",
                portal_box_desc: "随时登录专属门户查询报价、自助下单与核对账目。",
                portal_box_btn: "登录 portal.lamdaser.com ↗",
                portal_box_wa: "申请开通批发账号",
                pool_kicker: "外地生产者与联合采购拼单 (Pool)",
                pool_title: "您是外地源头生产者，希望拓展大拉普拉塔地区市场？",
                pool_desc: "我们为外地优质生产者开放直供配送与依托 B2B 门户组织的<strong>联合采购拼单 (Pool)</strong> 渠道，直达当地健康食品店、商超与餐饮客户。",
                pool_cta: "💬 申请产品入驻 / 拼单",
                sec4_kicker: "05 • 实体仓储与生产实力",
                sec4_title: "自有仓库与 6 大商品生产供应流程",
                sec4_desc: "我们拥有实体仓库、洁净分装车间及自有生产线，满足商超货架零售与工厂餐饮生产的不同规格需求。",
                f1_tag: "流程 01",
                f1_title: "原包装大件直供 (Bulto Cerrado)",
                f1_desc: "整袋/整箱大包装原料，适合冰淇淋店、烘焙厂、餐饮及大宗采购。",
                f2_tag: "流程 02",
                f2_title: "100% 纯单品分装",
                f2_desc: "坚果、种子、谷物、豆类与香料本地分装，适合超市货架直接陈列销售。",
                f3_tag: "流程 03",
                f3_title: "自有混合坚果 (Mixes)",
                f3_desc: "工厂内部按标准配方调配的什锦坚果与活力果仁组合。",
                f4_tag: "流程 04",
                f4_title: "烘焙与熟制加工",
                f4_desc: "专业烘焙单元控温加工，本地分装，确保酥脆度与新鲜周转。",
                f5_tag: "流程 05",
                f5_title: "能量谷物棒产线 (Barritas)",
                f5_desc: "自有配方预混与成型烘焙，提供商业盒装/排装规格。",
                f6_tag: "流程 06",
                f6_title: "复合格兰诺拉麦片 (Granolas)",
                f6_desc: "蜂蜜烘焙谷物基底，复配优质坚果、葡萄干与椰片。",
                sec5_kicker: "06 • 透明物流体系",
                sec5_title: "自有货车配送区域与外地物流协调",
                sec5_desc: "我们清楚说明自有车辆的直达范围，以及与其他城市客户的协作方式。",
                z1_tag: "自有车队直达",
                z1_title: "拉普拉塔及大拉普拉塔地区 (Gran La Plata)",
                z1_desc: "以下区域由 LAMDA 自有配送货车定期直接送货上门：",
                z2_tag: "其他城市与全国项目",
                z2_title: "位于其他城市或省份？欢迎联系协商方案",
                z2_desc: "大拉普拉塔地区以外可通过货运代理或快递协调发货，支持大宗批发采购、白牌门店节点合作以及外地生产者联合拼单。",
                sec6_kicker: "07 • 经营商品参考明细",
                sec6_title: "食品、坚果、种子与原料参考目录（共 ${articulos.length} 种规格）",
                sec6_desc: "点击任意商品即可带商品编号直接通过 WhatsApp 咨询批发报价或零售采购。",
                cat_note: "点击商品行可直接发起 WhatsApp 咨询",
                th_code: "编号",
                th_article: "商品名称 / 规格说明",
                th_category: "类别 (Rubro)",
                th_pack: "包装规格",
                th_action: "咨询",
                cat_btn_ask: "咨询",
                sec7_kicker: "08 • 常见问题 (FAQ)",
                sec7_title: "关于 LAMDA 业务生态的常见问题",
                sec7_desc: "关于批发采购、活跃门店、节点开店与物流配送的清晰解答。",
                faq1_q: "1. LAMDA 与客户合作时最核心的承诺是什么？",
                faq1_a: "我们致力于在作为供应商的职责范围内为您带来省心与秩序：账目清晰、按约交货、直接沟通。我们深知每位客户都精通自己的生意，我们的努力在于踏实可靠地做好供应配合工作。",
                faq2_q: "2. 你们既供应零售超市/店铺，也供应冰淇淋店和烘焙生产商吗？",
                faq2_a: "是的。我们既服务于零售商业（华人超市、健康食品店、百货自选店），也服务于使用原料进行生产的客户（冰淇淋店、面包烘焙坊、甜品厂及餐饮业）。",
                faq3_q: "3. 如何开始合作或登录 B2B 客户门户？",
                faq3_a: "点击 WhatsApp 按钮并选择“大宗批发 / 商超 (B2B)”。沟通需求后即可开通 portal.lamdaser.com 专属门户账号。",
                faq4_q: "4. 哪些区域由自有车辆直接配送？",
                faq4_a: "我们的自有配送车直达 La Plata 市区、City Bell、Gonnet、Villa Elisa、Los Hornos、Berisso 和 Ensenada。其他地区欢迎联系协商货运方案。",
                faq5_q: "5. 个人消费或小型工作室如何购买？",
                faq5_a: "可直接在第 02 板块的合作活跃线上门店在线购买小包装商品，或通过 WhatsApp 选择“零售/个人采购”联系我们。",
                faq6_q: "6. 如何开设自有品牌白牌门店 (Nodo)？",
                faq6_a: "我们提供零库存启动的交钥匙在线商城，涵盖商品目录、收款、手机端定价面板与分装物流，支持全国范围合作。",
                contact_drawer_title: "申请联系 / 预约上门拜访",
                contact_intro: "请填写以下信息，直接发送消息至 LAMDA 商务 WhatsApp (${WHATSAPP_DISPLAY})：",
                lbl_profile: "咨询类型",
                opt_p_may: "商超批发 / 生产企业 (B2B)",
                opt_p_nodo: "开设白牌门店 / LAMDA 节点",
                opt_p_min: "个人采购 / 小型手工工作室",
                opt_p_prov: "外地生产者 / 联合拼单 (Pool)",
                lbl_name: "您的姓名",
                lbl_store: "店铺或生产企业名称",
                lbl_city: "所在区域",
                lbl_reason: "我们需要为您提供什么帮助？",
                opt_r1: "获取批发报价单并了解服务模式",
                opt_r2: "预约 LAMDA 业务代表上门拜访",
                opt_r3: "生产原料采购（冰淇淋店 / 烘焙坊 / 餐饮加工）",
                opt_r4: "咨询外地城市发货与物流方案",
                lbl_msg: "补充说明（选填）",
                btn_send_wa: "发送至 WhatsApp (${WHATSAPP_DISPLAY})",
                lbl_zone_direct: "自有配送范围：",
                mob_btn_index: "☰ 目录",
                mob_btn_wa: "💬 WhatsApp（选择类型）",
                mob_btn_contact: "✉ 申请联系",
                wa_modal_title: "您想咨询哪类业务？",
                wa_modal_sub: "一键选择类型，自动预填 WhatsApp 消息 (${WHATSAPP_DISPLAY})。",
                wa_opt1_t: "🏪 大宗批发 / 商超 (B2B)",
                wa_opt1_d: "健康食品店、华人超市、冰淇淋店、烘焙坊与餐饮企业。",
                wa_opt2_t: "🚀 我想开设白牌线上门店 / 节点",
                wa_opt2_d: "交钥匙线上商城或全国任意城市配送合作。",
                wa_opt3_t: "🛍️ 个人购买 / 零售分装",
                wa_opt3_d: "家庭或小型餐饮烘焙，查看活跃在线门店。",
                wa_opt4_t: "🌾 外地生产者 / 联合拼单 (Pool)",
                wa_opt4_d: "大拉普拉塔市场直供或联合采购拼单。",
                wa_min_title: "在活跃合作门店在线购买小包装商品：",
                wa_min_other: "💬 通过 WhatsApp 咨询（其他地区/商品）",
                wa_back: "← 返回选项",
                cat_modal_title: "通过 WhatsApp 咨询该商品",
                cat_modal_may_t: "🏪 批发咨询 (B2B)",
                cat_modal_may_d: "适用于商超、餐饮或生产工厂报价。",
                cat_modal_min_t: "🛍️ 个人购买 / 活跃门店",
                cat_modal_min_d: "查询小包装供应或推荐线上门店。",
                footer_copy: "健康食品、坚果、种子与原料批发配送 • 拉普拉塔 (${fechaActual})",
                search_placeholder: "搜索商品（例如：almendra 杏仁, nuez 核桃, cacao 可可, 1kg, 5kg）..."
            }
        };

        let CURRENT_LANG = 'es';
        let CURRENT_MODE = 'pc';

        // POLÍTICA UNIVERSAL DE BÚSQUEDA LAMDA (Fase 49)
        window.obtenerTextoBusquedaArticulo = function(art) {
            if (!art || typeof art !== 'object') return '';
            const camposEstaticos = [
                art.codigo,
                art.nombre,
                art.nombre_zh,
                art.familia,
                art.familia_zh,
                art.rubro,
                art.rubro_zh,
                art.sub_rubro,
                art.presentacion
            ];
            const valoresDinamicos = [];
            if (art.propiedades && typeof art.propiedades === 'object') {
                for (const val of Object.values(art.propiedades)) {
                    if (val !== null && val !== undefined && typeof val !== 'object') {
                        valoresDinamicos.push(String(val));
                    }
                }
            }
            return camposEstaticos.concat(valoresDinamicos).filter(Boolean).join(' ').toLowerCase();
        };

        function syncBackdrop() {
            const isMobile = document.body.classList.contains('mode-mobile');
            const leftOpen = document.getElementById('drawerLeft').classList.contains('open');
            const rightOpen = document.getElementById('drawerRight').classList.contains('open');
            document.body.classList.toggle('drawer-backdrop-active', isMobile && (leftOpen || rightOpen));
            document.getElementById('btnHeaderToc').classList.toggle('active', leftOpen);
            document.getElementById('btnHeaderContact').classList.toggle('active', rightOpen);
        }

        function toggleDrawer(side) {
            const el = document.getElementById(side === 'left' ? 'drawerLeft' : 'drawerRight');
            const other = document.getElementById(side === 'left' ? 'drawerRight' : 'drawerLeft');
            const willOpen = !el.classList.contains('open');
            if (document.body.classList.contains('mode-mobile') && willOpen) {
                other.classList.remove('open');
            }
            el.classList.toggle('open', willOpen);
            if (willOpen && side === 'right' && window.__TELEMETRIA_LISTA) {
                registrarTelemetriaSitio('apertura_contacto', { detalle: 'Apertura del panel Solicitar Contacto / Visita' });
            }
            syncBackdrop();
        }

        function openDrawer(side) {
            const el = document.getElementById(side === 'left' ? 'drawerLeft' : 'drawerRight');
            const other = document.getElementById(side === 'left' ? 'drawerRight' : 'drawerLeft');
            if (document.body.classList.contains('mode-mobile')) {
                other.classList.remove('open');
            }
            el.classList.add('open');
            if (side === 'right' && window.__TELEMETRIA_LISTA) {
                registrarTelemetriaSitio('apertura_contacto', { detalle: 'Apertura del panel Solicitar Contacto / Visita' });
            }
            syncBackdrop();
        }

        function closeAllDrawers() {
            document.getElementById('drawerLeft').classList.remove('open');
            document.getElementById('drawerRight').classList.remove('open');
            syncBackdrop();
        }

        function onTocClick() {
            if (document.body.classList.contains('mode-mobile')) {
                closeAllDrawers();
            }
        }

        function togglePrefsPopover(e) {
            if (e) e.stopPropagation();
            const pop = document.getElementById('prefsPopover');
            pop.classList.toggle('open');
        }

        function closePrefsPopover() {
            const pop = document.getElementById('prefsPopover');
            if (pop) pop.classList.remove('open');
        }

        document.addEventListener('click', function(e) {
            const pop = document.getElementById('prefsPopover');
            const btn = document.getElementById('btnPrefsTrigger');
            const btnMob = document.getElementById('btnPrefsTriggerMob');
            if (pop && pop.classList.contains('open')) {
                const insideBtn = (btn && btn.contains(e.target)) || (btnMob && btnMob.contains(e.target));
                if (!pop.contains(e.target) && !insideBtn) {
                    pop.classList.remove('open');
                }
            }
        });

        var __ARTICULO_CONSULTA_ACTIVO = null;

        function escHtmlClient(raw) {
            return String(raw || '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');
        }

        function registrarClicPortalB2B(origen) {
            registrarTelemetriaSitio('clic_portal_b2b', {
                detalle: 'Acceso a portal.lamdaser.com desde ' + (origen || 'web')
            });
        }

        function registrarClicTiendaActiva(slug, nombre) {
            registrarTelemetriaSitio('clic_tienda_activa', {
                termino_busqueda: slug || nombre || null,
                detalle: 'Salto a tienda activa: ' + (nombre || slug) + ' (' + (slug || '') + ')'
            });
        }

        function renderizarTiendasActivasCliente(lista) {
            const grid = document.getElementById('gridTiendasActivas');
            const minList = document.getElementById('waMinoristaTiendasList');
            const dict = I18N[CURRENT_LANG] || I18N.es;
            const nodos = Array.isArray(lista) ? lista : [];

            if (grid) {
                if (nodos.length === 0) {
                    grid.innerHTML = '<div class="clean-card" style="grid-column:1 / -1;text-align:center;color:var(--lamda-steel);"><p>' + escHtmlClient(dict.tiendas_empty) + '</p></div>';
                } else {
                    grid.innerHTML = nodos.map(function(n) {
                        var color = escHtmlClient(n.color_primario || '#82467E');
                        var fondo = escHtmlClient(n.fondo_tarjeta || '#FFFFFF');
                        var borde = escHtmlClient(n.borde_color || '#E5E5E3');
                        var nombre = escHtmlClient(n.nombre_marca || '');
                        var slug = escHtmlClient(n.slug || '');
                        var bajada = escHtmlClient(n.bajada_marca || n.subtitulo_marca || 'Tienda de alimentos saludables');
                        var zona = escHtmlClient(n.barrio_zona || '');
                        var url = escHtmlClient(n.url_tienda || ('https://tienda.lamdaser.com/tienda/' + encodeURIComponent(n.slug || '')));
                        var ini = escHtmlClient((n.nombre_marca || 'T').trim().slice(0, 2).toUpperCase());
                        var chips = (Array.isArray(n.modalidades_labels) ? n.modalidades_labels : []).map(function(m) {
                            return '<span class="tienda-chip">' + escHtmlClient(m) + '</span>';
                        }).join('');
                        var logoHtml = n.logo_url
                            ? '<img src="' + escHtmlClient(n.logo_url) + '" alt="' + nombre + '" loading="lazy" onerror="this.style.display=\\'none\\';this.nextElementSibling.style.display=\\'inline-flex\\';"><span class="tienda-logo-fallback" style="display:none;background:' + color + ';">' + ini + '</span>'
                            : '<span class="tienda-logo-fallback" style="background:' + color + ';">' + ini + '</span>';
                        var tituloHtml = n.logo_incluye_texto
                            ? '<div class="tienda-brand-subname">' + nombre + '</div>'
                            : '<h3 class="tienda-title">' + nombre + '</h3>';
                        var slugAttr = slug.replace(/'/g, '');
                        var nomAttr = nombre.replace(/'/g, '');
                        return '<article class="tienda-card" style="border-top-color:' + color + ';border-color:' + borde + ';" data-nodo-slug="' + slug + '">' +
                            '<div class="tienda-logo-stage" style="background:' + fondo + ';border-bottom-color:' + borde + ';">' + logoHtml + '</div>' +
                            '<div class="tienda-card-body">' +
                                (zona ? '<div class="tienda-zone">📍 ' + zona + '</div>' : '') +
                                tituloHtml +
                                '<p class="tienda-bajada">' + bajada + '</p>' +
                                (chips ? '<div class="tienda-chips">' + chips + '</div>' : '') +
                                '<a href="' + url + '" target="_blank" rel="noopener" class="tienda-cta" style="background:' + color + ';" onclick="registrarClicTiendaActiva(\\'' + slugAttr + '\\',\\'' + nomAttr + '\\')">' +
                                    '<span>' + escHtmlClient(dict.tienda_cta_go || 'Ir a la tienda →') + '</span>' +
                                '</a>' +
                            '</div>' +
                        '</article>';
                    }).join('');
                }
            }

            if (minList) {
                minList.innerHTML = nodos.map(function(n) {
                    var nombre = escHtmlClient(n.nombre_marca || '');
                    var zona = escHtmlClient(n.barrio_zona || '');
                    var mods = (Array.isArray(n.modalidades_labels) ? n.modalidades_labels : []).join(' · ');
                    var url = escHtmlClient(n.url_tienda || ('https://tienda.lamdaser.com/tienda/' + encodeURIComponent(n.slug || '')));
                    var slugAttr = escHtmlClient(n.slug || '').replace(/'/g, '');
                    var nomAttr = nombre.replace(/'/g, '');
                    return '<a class="wa-minorista-item" href="' + url + '" target="_blank" rel="noopener" onclick="registrarClicTiendaActiva(\\'' + slugAttr + '\\',\\'' + nomAttr + '\\')">' +
                        '<div><strong style="font-size:13.5px;display:block;">' + nombre + '</strong>' +
                        '<span style="font-size:11.5px;color:var(--lamda-steel);">' + escHtmlClient([zona, mods].filter(Boolean).join(' · ')) + '</span></div>' +
                        '<span style="color:var(--lamda-plum);font-weight:800;font-size:12.5px;white-space:nowrap;">' + escHtmlClient(dict.tienda_cta_go || 'Ir →') + '</span>' +
                    '</a>';
                }).join('');
            }
        }

        function hidratarTiendasActivasEnVivo() {
            var hostActual = (window.location.hostname || '').toLowerCase();
            var urlApi = 'https://tienda.lamdaser.com/api/produccion/nodos/publico/directorio-activo';
            if (hostActual === 'localhost' || hostActual === '127.0.0.1') {
                urlApi = 'http://' + hostActual + ':3004/api/produccion/nodos/publico/directorio-activo';
            }
            var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
            var timer = ctrl ? setTimeout(function() { ctrl.abort(); }, 3500) : null;
            fetch(urlApi, ctrl ? { signal: ctrl.signal, cache: 'default' } : { cache: 'default' })
                .then(function(res) {
                    if (timer) clearTimeout(timer);
                    if (!res || !res.ok) return null;
                    return res.json();
                })
                .then(function(data) {
                    if (data && data.ok && Array.isArray(data.nodos)) {
                        window.TIENDAS_ACTIVAS_LAMDA = data.nodos;
                        renderizarTiendasActivasCliente(data.nodos);
                    }
                })
                .catch(function() {
                    if (timer) clearTimeout(timer);
                });
        }

        function abrirSelectorWhatsapp(origen) {
            var m = document.getElementById('modalSelectorWa');
            if (!m) return;
            volverMenuSelectorWa();
            renderizarTiendasActivasCliente(window.TIENDAS_ACTIVAS_LAMDA || []);
            m.classList.add('open');
            registrarTelemetriaSitio('apertura_selector_whatsapp', {
                detalle: 'Abrió selector guiado WA desde ' + (origen || 'web')
            });
        }

        function cerrarSelectorWhatsapp() {
            var m = document.getElementById('modalSelectorWa');
            if (m) m.classList.remove('open');
        }

        function mostrarPanelMinoristaModal() {
            var mainB = document.getElementById('waModalMainBody');
            var minB = document.getElementById('waModalMinoristaBody');
            if (mainB) mainB.style.display = 'none';
            if (minB) minB.style.display = 'flex';
            renderizarTiendasActivasCliente(window.TIENDAS_ACTIVAS_LAMDA || []);
        }

        function volverMenuSelectorWa() {
            var mainB = document.getElementById('waModalMainBody');
            var minB = document.getElementById('waModalMinoristaBody');
            if (mainB) mainB.style.display = 'flex';
            if (minB) minB.style.display = 'none';
        }

        function abrirWhatsappPerfil(perfil, origen, extraTexto) {
            var p = String(perfil || 'mayorista').toLowerCase();
            var eventoMap = {
                mayorista: 'clic_whatsapp_mayorista',
                nodo: 'clic_whatsapp_nodo',
                minorista: 'clic_whatsapp_minorista',
                proveedor: 'clic_whatsapp_proveedor'
            };
            var tipoEv = eventoMap[p] || 'clic_whatsapp_mayorista';
            var baseTxt = (window.WA_PLANTILLAS_LAMDA && window.WA_PLANTILLAS_LAMDA[p]) || (window.WA_PLANTILLAS_LAMDA && window.WA_PLANTILLAS_LAMDA.mayorista) || 'Hola LAMDA!';
            var idiomaNota = CURRENT_LANG === 'zh' ? ' [中文] ' : '';
            var textoFinal = extraTexto ? (idiomaNota + extraTexto) : (idiomaNota + baseTxt);
            registrarTelemetriaSitio(tipoEv, {
                termino_busqueda: p,
                detalle: 'Clic WA perfil=' + p + ' origen=' + (origen || 'web')
            });
            cerrarSelectorWhatsapp();
            var url = 'https://wa.me/' + (window.WA_LAMDA_NUM || '${WHATSAPP_WA}') + '?text=' + encodeURIComponent(textoFinal);
            window.open(url, '_blank', 'noopener');
        }

        function registrarClicArticuloFila(trEl) {
            if (!trEl) return;
            var nom = trEl.getAttribute('data-nombre') || '';
            var cod = trEl.getAttribute('data-codigo') || '';
            if (nom) {
                registrarTelemetriaSitio('busqueda_catalogo', {
                    termino_busqueda: nom,
                    detalle: 'Miró artículo: ' + nom + (cod ? ' (' + cod + ')' : '')
                });
                __ARTICULO_CONSULTA_ACTIVO = { codigo: cod, nombre: nom };
                var lbl = document.getElementById('catModalArticuloTxt');
                if (lbl) lbl.textContent = (cod ? '[' + cod + '] ' : '') + nom;
                var modal = document.getElementById('modalConsultaArticulo');
                if (modal) modal.classList.add('open');
            }
        }

        function cerrarModalConsultaArticulo() {
            var modal = document.getElementById('modalConsultaArticulo');
            if (modal) modal.classList.remove('open');
        }

        function enviarConsultaArticuloWa(perfil) {
            var art = __ARTICULO_CONSULTA_ACTIVO || {};
            var cod = art.codigo || '';
            var nom = art.nombre || '';
            var esMin = perfil === 'minorista';
            var texto = esMin
                ? ('Hola LAMDA! Te escribo desde lamdaser.com por una compra MINORISTA (consumo personal) del artículo: ' + (cod ? '[' + cod + '] ' : '') + nom + '. Estoy en la zona de: ')
                : ('Hola LAMDA! Te escribo desde lamdaser.com por abastecimiento MAYORISTA (B2B) del artículo: ' + (cod ? '[' + cod + '] ' : '') + nom + '. Mi nombre y localidad son: ');
            registrarTelemetriaSitio('clic_catalogo_consulta', {
                termino_busqueda: cod || nom,
                detalle: 'Consulta catálogo (' + perfil + '): [' + cod + '] ' + nom
            });
            cerrarModalConsultaArticulo();
            abrirWhatsappPerfil(esMin ? 'minorista' : 'mayorista', 'catalogo_modal', texto);
        }

        function renderizarCatalogo(lista) {
            const tbody = document.getElementById('tablaCatalogoBody');
            const contador = document.getElementById('contadorResultadosCatalogo');
            const total = window.CATALOGO_PUBLICO_LAMDA.length;
            const dict = I18N[CURRENT_LANG] || I18N.es;

            if (contador) {
                contador.textContent = CURRENT_LANG === 'zh'
                    ? '显示 ' + lista.length + ' / 共 ' + total + ' 项商品规格'
                    : 'Mostrando ' + lista.length + ' de ' + total + ' presentaciones';
            }

            if (!tbody) return;
            if (lista.length === 0) {
                const msg = CURRENT_LANG === 'zh' ? '未找到匹配的商品。' : 'No se encontraron artículos con ese filtro.';
                tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:20px;color:#76777A;">' + msg + '</td></tr>';
                return;
            }

            tbody.innerHTML = lista.map(function(art) {
                const nombreMostrar = CURRENT_LANG === 'zh' ? (art.nombre_zh || art.nombre) : art.nombre;
                const rubroMostrar = CURRENT_LANG === 'zh' ? (art.rubro_zh || art.rubro) : art.rubro;
                const attrNom = String(art.nombre || '').replace(/"/g, '&quot;');
                const attrCod = String(art.codigo || '').replace(/"/g, '&quot;');
                return '<tr style="cursor:pointer;" data-nombre="' + attrNom + '" data-codigo="' + attrCod + '" onclick="registrarClicArticuloFila(this)">' +
                    '<td><span class="code-pill">' + escHtmlClient(art.codigo) + '</span></td>' +
                    '<td style="font-weight:600;">' + escHtmlClient(nombreMostrar) + '</td>' +
                    '<td style="color:#6E6F72;">' + escHtmlClient(rubroMostrar) + '</td>' +
                    '<td>' + escHtmlClient(art.presentacion) + '</td>' +
                    '<td style="text-align:right;"><span class="cat-row-btn">💬 ' + escHtmlClient(dict.cat_btn_ask || 'Consultar') + '</span></td>' +
                '</tr>';
            }).join('');
        }

        function filtrarCatalogo() {
            const input = document.getElementById('buscadorCatalogoInstitucional');
            const select = document.getElementById('filtroRubroInstitucional');
            const queryRaw = (input ? input.value : '').toLowerCase().trim();
            const rubroSel = select ? select.value : '';
            const terminos = queryRaw ? queryRaw.split(/\\s+/).filter(Boolean) : [];

            const filtrados = window.CATALOGO_PUBLICO_LAMDA.filter(function(art) {
                if (rubroSel && art.rubro !== rubroSel) return false;
                if (terminos.length === 0) return true;
                const bolsa = window.obtenerTextoBusquedaArticulo(art);
                return terminos.every(function(t) { return bolsa.includes(t); });
            });

            renderizarCatalogo(filtrados);
        }

        function setLanguage(lang) {
            CURRENT_LANG = lang === 'zh' ? 'zh' : 'es';
            document.documentElement.lang = CURRENT_LANG === 'zh' ? 'zh-Hans' : 'es';

            document.getElementById('btnLangEs').classList.toggle('active', CURRENT_LANG === 'es');
            document.getElementById('btnLangZh').classList.toggle('active', CURRENT_LANG === 'zh');

            const badge = document.getElementById('currentLangBadge');
            if (badge) badge.textContent = CURRENT_LANG === 'zh' ? '中文' : 'ES';
            const badgeMob = document.getElementById('currentLangBadgeMob');
            if (badgeMob) badgeMob.textContent = CURRENT_LANG === 'zh' ? '中文' : 'ES';

            const dict = I18N[CURRENT_LANG];
            document.querySelectorAll('[data-i18n]').forEach(function(el) {
                const key = el.getAttribute('data-i18n');
                if (dict[key]) {
                    el.innerHTML = dict[key];
                }
            });

            const input = document.getElementById('buscadorCatalogoInstitucional');
            if (input && dict.search_placeholder) {
                input.placeholder = dict.search_placeholder;
            }

            const select = document.getElementById('filtroRubroInstitucional');
            if (select) {
                Array.from(select.options).forEach(function(opt) {
                    const txt = opt.getAttribute(CURRENT_LANG === 'zh' ? 'data-zh' : 'data-es');
                    if (txt) opt.textContent = txt;
                });
            }

            filtrarCatalogo();
            renderizarTiendasActivasCliente(window.TIENDAS_ACTIVAS_LAMDA || []);
            if (window.__TELEMETRIA_LISTA) {
                registrarTelemetriaSitio(CURRENT_LANG === 'zh' ? 'cambio_idioma_zh' : 'cambio_idioma_es', {
                    detalle: 'Cambio manual de idioma a ' + (CURRENT_LANG === 'zh' ? 'Chino (中文)' : 'Español (ES)')
                });
            }
        }

        function setViewMode(mode) {
            CURRENT_MODE = mode === 'mobile' ? 'mobile' : 'pc';
            document.body.classList.toggle('mode-mobile', CURRENT_MODE === 'mobile');
            document.body.classList.toggle('mode-pc', CURRENT_MODE === 'pc');

            document.getElementById('btnModePc').classList.toggle('active', CURRENT_MODE === 'pc');
            document.getElementById('btnModeMobile').classList.toggle('active', CURRENT_MODE === 'mobile');

            closeAllDrawers();
        }

        function registrarTelemetriaSitio(tipoEvento, extra) {
            try {
                extra = extra || {};
                const payload = {
                    tipo_evento: tipoEvento,
                    dispositivo_modo: CURRENT_MODE === 'mobile' ? 'Celular' : 'PC',
                    idioma: CURRENT_LANG,
                    termino_busqueda: extra.termino_busqueda || null,
                    detalle: extra.detalle || null,
                    dominio_host: window.location.host || 'lamdaser.com',
                    referrer: document.referrer || 'Acceso Directo'
                };

                const hostActual = (window.location.hostname || '').toLowerCase();
                const enviarASupabaseNube = function() {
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

                // En el dominio público 24/7 (lamdaser.com / www.lamdaser.com), guardamos directo en la Nube (Supabase 24/7)
                // para que funcione siempre aunque la PC local del taller esté apagada.
                if (hostActual === 'lamdaser.com' || hostActual === 'www.lamdaser.com' || hostActual.includes('github.io') || hostActual.includes('workers.dev') || hostActual.includes('pages.dev')) {
                    enviarASupabaseNube();
                    return;
                }

                let endpoint = '/api/logistica/telemetria/sitio-evento';
                if (window.location.port === '5173' || window.location.port === '3000') {
                    endpoint = 'http://' + hostActual + ':3005/api/logistica/telemetria/sitio-evento';
                }

                fetch(endpoint, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                    keepalive: true
                }).then(function(res) {
                    if (!res || !res.ok) throw new Error('local_offline');
                }).catch(function() {
                    enviarASupabaseNube();
                });
            } catch (_) {}
        }

        function enviarConsultaWhatsApp(e) {
            e.preventDefault();
            const perfilEl = document.getElementById('cPerfil');
            const perfil = perfilEl ? (perfilEl.value || '').trim() : 'Comercio Mayorista / Elaborador (B2B)';
            const nombre = (document.getElementById('cNombre').value || '').trim();
            const comercio = (document.getElementById('cComercio').value || '').trim();
            const localidad = (document.getElementById('cLocalidad').value || '').trim();
            const motivo = (document.getElementById('cMotivo').value || '').trim();
            const mensaje = (document.getElementById('cMensaje').value || '').trim();

            registrarTelemetriaSitio('envio_formulario_whatsapp', {
                termino_busqueda: perfil,
                detalle: '[' + perfil + '] ' + comercio + ' (' + localidad + ') — ' + motivo
            });

            const idiomaNota = CURRENT_LANG === 'zh' ? ' [Consulta desde versión en Chino 中文]' : '';
            const texto = 'Hola LAMDA, les escribo desde lamdaser.com (página oficial)' + idiomaNota + '.\\n\\n' +
                '• *Perfil:* ' + perfil + '\\n' +
                '• *Contacto:* ' + nombre + '\\n' +
                '• *Comercio / Producción:* ' + comercio + '\\n' +
                '• *Localidad:* ' + localidad + '\\n' +
                '• *Interés:* ' + motivo +
                (mensaje ? ('\\n• *Detalle:* ' + mensaje) : '');

            const url = 'https://wa.me/${WHATSAPP_WA}?text=' + encodeURIComponent(texto);
            window.open(url, '_blank', 'noopener');
        }

        document.addEventListener('DOMContentLoaded', function() {
            const isSmallScreen = window.innerWidth <= 820 || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
            setViewMode(isSmallScreen ? 'mobile' : 'pc');
            setLanguage('es');
            window.__TELEMETRIA_LISTA = true;
            hidratarTiendasActivasEnVivo();

            registrarTelemetriaSitio('vista_pagina', {
                detalle: 'Ingreso a Página Institucional (' + (isSmallScreen ? 'Vista Celular' : 'Vista PC') + ')'
            });

            let timerBusqueda = null;
            const input = document.getElementById('buscadorCatalogoInstitucional');
            const select = document.getElementById('filtroRubroInstitucional');
            if (input) {
                input.addEventListener('input', function() {
                    filtrarCatalogo();
                    clearTimeout(timerBusqueda);
                    const val = (input.value || '').trim();
                    if (val.length >= 3) {
                        timerBusqueda = setTimeout(function() {
                            registrarTelemetriaSitio('busqueda_catalogo', {
                                termino_busqueda: val,
                                detalle: 'Búsqueda en catálogo: "' + val + '"'
                            });
                        }, 900);
                    }
                });
            }
            if (select) {
                select.addEventListener('change', function() {
                    filtrarCatalogo();
                    if (select.value) {
                        registrarTelemetriaSitio('busqueda_catalogo', {
                            termino_busqueda: select.value,
                            detalle: 'Filtro por rubro: ' + select.value
                        });
                    }
                });
            }

            document.querySelectorAll('a[href*="wa.me"]').forEach(function(link) {
                link.addEventListener('click', function() {
                    registrarTelemetriaSitio('clic_whatsapp', {
                        detalle: 'Clic directo al botón de WhatsApp (${WHATSAPP_DISPLAY})'
                    });
                });
            });
        });
    </script>
</body>
</html>`;
}

async function main() {
    console.log('═══════════════════════════════════════════════════════════════════');
    console.log('🌐 [LAMDA GEO/SEO] DISEÑO EDITORIAL SUIZO DE ALTA PRECISIÓN');
    console.log('═══════════════════════════════════════════════════════════════════');

    const articulos = await obtenerCatalogoPublico();
    const rubros = agruparCatalogo(articulos);
    const nodosActivos = await obtenerNodosActivosWeb();
    console.log(`🏪 [NODOS-WEB] Tiendas activas incluidas en snapshot estático: ${nodosActivos.length} (${nodosActivos.map(n => n.slug).join(', ') || 'ninguna'})`);

    const html = generarHtmlInstitucional(articulos, rubros, nodosActivos);
    const llmsTxt = generarLlmsTxt(articulos, rubros, nodosActivos);
    const llmsFullTxt = generarLlmsFullTxt(articulos, rubros, nodosActivos);
    const jsonCatalog = JSON.stringify({
        empresa: 'LAMDA — Distribución Mayorista y Producción de Alimentos Saludables e Insumos',
        proposito_servicio: 'Nuestro esfuerzo diario está puesto en acompañar a comercios y productores cuidando cada detalle del servicio: orden en cuentas, pagos y comprobantes, sinceridad comercial, entregas previsibles y trato cercano.',
        ubicacion: 'La Plata, Provincia de Buenos Aires, Argentina',
        portal_b2b: PORTAL_B2B_URL,
        contacto_whatsapp: `+54 9 ${WHATSAPP_DISPLAY}`,
        email: EMAIL_CONTACTO,
        zonas_reparto_propio: ['La Plata', 'City Bell', 'Gonnet', 'Villa Elisa', 'Los Hornos', 'Berisso', 'Ensenada'],
        sectores_abastecidos: ['Dietéticas', 'Supermercados y Autoservicios', 'Heladerías', 'Panaderías y Pastelerías', 'Gastronomía y Elaboradores'],
        tiendas_activas: nodosActivos.map(n => ({ slug: n.slug, nombre_marca: n.nombre_marca, barrio_zona: n.barrio_zona, modalidades: n.modalidades_labels, url_tienda: n.url_tienda })),
        total_presentaciones_activas: articulos.length,
        rubros: rubros.map(r => ({ rubro: r.rubro, rubro_zh: r.rubro_zh, cantidad: r.cantidad })),
        articulos
    }, null, 2);

    const fechaSitemap = new Date().toISOString().split('T')[0];
    const robotsTxt = `User-agent: *
Allow: /
Allow: /institucional.html
Allow: /llms.txt
Allow: /llms-full.txt
Allow: /catalogo-publico.json
Allow: /sitemap.xml

User-agent: Googlebot
Allow: /

User-agent: Google-Favicon
Allow: /

User-agent: Googlebot-Image
Allow: /

User-agent: GPTBot
Allow: /

User-agent: OAI-SearchBot
Allow: /

User-agent: ChatGPT-User
Allow: /

User-agent: ClaudeBot
Allow: /

User-agent: PerplexityBot
Allow: /

User-agent: Google-Extended
Allow: /

Sitemap: ${SITE_URL}/sitemap.xml
`;

    const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${SITE_URL}/</loc>
    <lastmod>${fechaSitemap}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${SITE_URL}/institucional.html</loc>
    <lastmod>${fechaSitemap}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.9</priority>
  </url>
  <url>
    <loc>${SITE_URL}/llms.txt</loc>
    <lastmod>${fechaSitemap}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.9</priority>
  </url>
  <url>
    <loc>${SITE_URL}/llms-full.txt</loc>
    <lastmod>${fechaSitemap}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>
  <url>
    <loc>${SITE_URL}/catalogo-publico.json</loc>
    <lastmod>${fechaSitemap}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>
</urlset>`;

    const PAGINA_PUBLICA_DIST = path.join(__dirname, '..', 'pagina-publica-web', 'dist');
    fs.mkdirSync(PAGINA_PUBLICA_DIST, { recursive: true });

    const targetDirs = [PAGINA_PUBLICA_DIST, ETIQUETAS_DIR, LOGISTICA_DIR];
    for (const dir of targetDirs) {
        if (!fs.existsSync(dir)) continue;
        if (dir === PAGINA_PUBLICA_DIST) {
            fs.writeFileSync(path.join(dir, 'index.html'), html, 'utf8');
            const cfHeaders = `/favicon.ico
  Cache-Control: public, max-age=604800
  Content-Type: image/x-icon

/favicon-48x48.png
  Cache-Control: public, max-age=604800
  Content-Type: image/png

/favicon-96x96.png
  Cache-Control: public, max-age=604800
  Content-Type: image/png

/favicon.png
  Cache-Control: public, max-age=604800
  Content-Type: image/png

/icon-192.png
  Cache-Control: public, max-age=604800
  Content-Type: image/png

/logo_LAMDA.png
  Cache-Control: public, max-age=604800
  Content-Type: image/png
`;
            fs.writeFileSync(path.join(dir, '_headers'), cfHeaders, 'utf8');
        }
        fs.writeFileSync(path.join(dir, 'institucional.html'), html, 'utf8');
        fs.writeFileSync(path.join(dir, 'llms.txt'), llmsTxt, 'utf8');
        fs.writeFileSync(path.join(dir, 'llms-full.txt'), llmsFullTxt, 'utf8');
        fs.writeFileSync(path.join(dir, 'catalogo-publico.json'), jsonCatalog, 'utf8');
        fs.writeFileSync(path.join(dir, 'robots.txt'), robotsTxt, 'utf8');
        fs.writeFileSync(path.join(dir, 'sitemap.xml'), sitemapXml, 'utf8');

        const assetsToCopy = ['logo_LAMDA.png', 'isotipo_L_LAMDA.png'];
        for (const assetName of assetsToCopy) {
            const srcAsset = path.join(PUBLIC_DIR, assetName);
            const dstAsset = path.join(dir, assetName);
            if (fs.existsSync(srcAsset) && srcAsset !== dstAsset) {
                fs.copyFileSync(srcAsset, dstAsset);
            }
        }
        // Eliminar favicon.svg viejo (ícono genérico 48x46 no cuadrado que hacía que Google y el navegador ignoraran la L de LAMDA)
        const oldSvg = path.join(dir, 'favicon.svg');
        if (fs.existsSync(oldSvg)) {
            try { fs.unlinkSync(oldSvg); } catch (_) {}
        }

        const srcIsotipo = path.join(PUBLIC_DIR, 'isotipo_L_LAMDA.png');
        const dstMini = path.join(dir, 'logo_mini.png');
        if (fs.existsSync(srcIsotipo)) {
            if (srcIsotipo !== dstMini) {
                fs.copyFileSync(srcIsotipo, dstMini);
            }
            // Google Search exige múltiplos exactos de 48px (48x48, 96x96, 192x192) y un archivo .ico nativo BMP 48x48 sin descalce de cabecera
            const { createCanvas, loadImage } = require('canvas');
            const imgIso = await loadImage(srcIsotipo);

            const renderSquarePng = (size, pad) => {
                const c = createCanvas(size, size);
                const ctx = c.getContext('2d');
                ctx.fillStyle = '#FFFFFF';
                ctx.fillRect(0, 0, size, size);
                ctx.drawImage(imgIso, pad, pad, size - pad * 2, size - pad * 2);
                return { canvas: c, ctx, buf: c.toBuffer('image/png') };
            };

            const icon48 = renderSquarePng(48, 2);
            const icon96 = renderSquarePng(96, 4);
            const icon192 = renderSquarePng(192, 10);

            fs.writeFileSync(path.join(dir, 'favicon-48x48.png'), icon48.buf);
            fs.writeFileSync(path.join(dir, 'favicon-96x96.png'), icon96.buf);
            fs.writeFileSync(path.join(dir, 'favicon.png'), icon192.buf);
            fs.writeFileSync(path.join(dir, 'icon-192.png'), icon192.buf);

            // Construir favicon.ico nativo sin comprimir (DIB/BMP 48x48 32-bit BGRA bottom-up) 100% compatible con Google-Favicon
            const w = 48, h = 48;
            const imgData = icon48.ctx.getImageData(0, 0, w, h).data;
            const xorSize = w * h * 4;
            const andRowBytes = Math.ceil(w / 32) * 4; // 8 bytes por fila para 48px
            const andSize = andRowBytes * h;           // 384 bytes
            const biSize = 40;
            const dibSize = biSize + xorSize + andSize;

            const icoBuf = Buffer.alloc(22 + dibSize, 0);
            // ICONDIR (6 bytes)
            icoBuf.writeUInt16LE(0, 0);       // Reserved
            icoBuf.writeUInt16LE(1, 2);       // Type = 1 (ICO)
            icoBuf.writeUInt16LE(1, 4);       // Count = 1
            // ICONDIRENTRY (16 bytes)
            icoBuf.writeUInt8(w, 6);          // bWidth = 48
            icoBuf.writeUInt8(h, 7);          // bHeight = 48
            icoBuf.writeUInt8(0, 8);          // bColorCount = 0
            icoBuf.writeUInt8(0, 9);          // bReserved = 0
            icoBuf.writeUInt16LE(1, 10);      // wPlanes = 1
            icoBuf.writeUInt16LE(32, 12);     // wBitCount = 32
            icoBuf.writeUInt32LE(dibSize, 14);// dwBytesInRes
            icoBuf.writeUInt32LE(22, 18);     // dwImageOffset = 22
            // BITMAPINFOHEADER (40 bytes)
            icoBuf.writeUInt32LE(biSize, 22); // biSize = 40
            icoBuf.writeInt32LE(w, 26);       // biWidth = 48
            icoBuf.writeInt32LE(h * 2, 30);   // biHeight = 96 (48 XOR + 48 AND)
            icoBuf.writeUInt16LE(1, 34);      // biPlanes = 1
            icoBuf.writeUInt16LE(32, 36);     // biBitCount = 32
            icoBuf.writeUInt32LE(0, 38);      // biCompression = BI_RGB (0)
            icoBuf.writeUInt32LE(xorSize + andSize, 42); // biSizeImage

            // Pixels BGRA bottom-up
            let dstOffset = 22 + biSize;
            for (let y = h - 1; y >= 0; y--) {
                for (let x = 0; x < w; x++) {
                    const srcIdx = (y * w + x) * 4;
                    icoBuf[dstOffset]     = imgData[srcIdx + 2]; // B
                    icoBuf[dstOffset + 1] = imgData[srcIdx + 1]; // G
                    icoBuf[dstOffset + 2] = imgData[srcIdx];     // R
                    icoBuf[dstOffset + 3] = imgData[srcIdx + 3]; // A
                    dstOffset += 4;
                }
            }
            fs.writeFileSync(path.join(dir, 'favicon.ico'), icoBuf);
        }
    }

    console.log('✅ Sitio regenerado con arquitectura editorial de precisión.');
    await pool.end();
}

main().catch(err => {
    console.error('❌ Error generando sitio institucional:', err);
    process.exit(1);
});
